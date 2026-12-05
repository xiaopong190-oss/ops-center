import {adFacts,summarizeDiagnosisTerms} from '../advertising-diagnosis.mjs';
import {ratio,totals} from '../advertising-metrics.mjs';
import {matureThrough} from '../advertising-alert-rules.mjs';
import {performancePath,trackerReads} from './tracker-reports.mjs';
import {abaTermsPath} from './lingxing.mjs';
import {xiyouAbaTool,xiyouTermsTool,xiyouTrendTool} from './xiyou-market-mcp.mjs';

const shopTool='ad_auth_shops',productTool='ad_campaign_product_report',listingTool='erp_listing';
const performanceTool='query_product_performance_asin_lists',termTool='ad_campaign_search_term_report';
const linkTermTool='advertising_ad_analyze_keyword';
const day=86400000;
const date=ms=>new Date(ms).toISOString().slice(0,10);
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value??'')&&new Date(value+'T00:00:00Z').toJSON()?.slice(0,10)===value;
const positiveId=value=>/^\d{1,16}$/.test(value??'')&&Number(value)>0&&Number.isSafeInteger(Number(value));
const asinFormat=/^[A-Z0-9]{10}$/;
const failure=(status,message)=>Object.assign(Error(message),{status});
const num=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;
const text=(value,max=200)=>typeof value==='string'?value.trim().slice(0,max):'';
const metrics=row=>({impressions:num(row.impressions),clicks:num(row.clicks),orders:num(row.orders),
  spend:num(row.spends),sales:num(row.sales)});
const activeRow=(row,q)=>String(row.profile_id)===q.profile&&String(row.campaign_id)===q.campaign&&
  (!q.group||String(row.ad_group_id)===q.group);
const sourceTool=(id,channel='MCP')=>({id,channel});
const range=q=>({start:q.start,end:q.end});
const xiyouSource=id=>({id,channel:'MCP',provider:'西柚洞察'});
const fraction=value=>{const n=num(value);return n!==null&&n<=1?n*100:null;};
const wordKey=value=>text(value,500).normalize('NFKC').toLowerCase().replace(/\s+/g,' ');

export function fullAbaWeek(start,end){
  const before=new Date(end+'T00:00:00Z');
  const last=before.valueOf()-(before.getUTCDay()+1)%7*day,first=date(last-6*day);
  return first>=start?{start:first,end:date(last)}:null;
}

function readScope(params){
  const q=Object.fromEntries(['sid','start','end','basis','profile','campaign','group','keyword','asin','sku']
    .map(key=>[key,params.get(key)??'']));
  if(![q.sid,q.profile,q.campaign].every(positiveId)||q.group&&!positiveId(q.group)||
    q.keyword&&(!q.group||!positiveId(q.keyword)||q.basis!=='keyword')||!['keyword','product'].includes(q.basis))
    throw failure(400,'请从广告活动、广告组或关键词选择有效的报表对象');
  if(!validDate(q.start)||!validDate(q.end)||q.start>q.end||Date.parse(q.end)-Date.parse(q.start)>90*day)
    throw failure(400,'请核对报表日期，单次最多 91 天');
  if(q.asin&&!asinFormat.test(q.asin)||q.sku.length>200||!q.asin&&q.sku)
    throw failure(400,'请选择当前投放范围内的商品');
  return q;
}

async function adPages(call,tool,params,scope,keyOf){
  const rows=[],seen=new Set();
  let expected=null;
  for(let page=1;page<=40;page++){
    const reply=await call(tool,{...params,page});
    if(!Array.isArray(reply?.data))throw Error('领星未返回报表明细');
    const detail=reply.data.filter(row=>row.profile_id!=null);
    const count=num(reply.recordsFiltered);
    if(page===1)expected=count;
    if(count!==expected||detail.some(row=>!activeRow(row,scope)))throw Error('领星报表分页或对象范围不一致');
    for(const row of detail){
      const key=keyOf(row);
      if(seen.has(key))throw Error('领星报表分页存在重复明细');
      seen.add(key);rows.push(row);
    }
    if(expected!==null&&rows.length>expected)throw Error('领星报表返回的明细超过统计条数');
    if(expected!==null ? rows.length===expected : detail.length<params.length)return rows;
    if(!detail.length)break;
  }
  throw Error('领星未完整返回报表，请缩短日期或下钻广告组');
}

function dateSlices(q,days){
  const result=[];
  for(let start=Date.parse(q.start),end=Date.parse(q.end);start<=end;start+=days*day)
    result.push({start:date(start),end:date(Math.min(start+(days-1)*day,end))});
  return result;
}

function matchKey(row,q){
  if(!q.keyword)return true;
  const isTarget=/^target/i.test(String(row.ads_object??''));
  return String(isTarget?row.target_id:row.keyword_id??row.target_id)===q.keyword;
}

function bsr(row){
  const ranks=[{level:'主类目',category:text(row.rank_category),rank:num(row.cate_rank)},
    ...(Array.isArray(row.small_cate_rank)?row.small_cate_rank:[]).map(item=>({level:'子类目',
      category:text(item.category),rank:num(item.rank)}))].filter(item=>item.category&&Number.isInteger(item.rank)&&item.rank>0);
  return ranks.length?{ranks,rankedAt:text(String(row.ranking_update_time??''))||null}:null;
}

function performanceRow(reply,q){
  const payload=reply?.data?.list?reply.data:reply;
  if(!Array.isArray(payload?.list)||Number(payload.total)>payload.list.length)throw Error('领星未完整返回 ASIN 产品表现');
  if(!payload.list.length)return null;
  const matches=payload.list.filter(row=>Array.isArray(row.asins)&&row.asins.length&&
    row.asins.every(item=>String(item.sid)===q.sid&&item.asin===q.asin)&&
    (!Array.isArray(row.sids)||row.sids.every(sid=>String(sid)===q.sid)));
  if(matches.length!==1)throw Error('产品表现未返回唯一的同店铺 ASIN 汇总');
  return matches[0];
}

export function productDiagnosisEvidence({client,providers,demo,xiyou,now=Date.now}){
  const call=client?.business?.bind(client)??client?.report?.bind(client);
  const cache=trackerReads();
  const memo=async(key,refresh,read)=>(await cache(JSON.stringify(key),refresh,async()=>({status:200,value:await read()}))).value;
  function step(id,source,period,status,data,reason='',retrievedAt=new Date(now()).toISOString()){
    return {id,source,period,status,data,reason,retrievedAt};
  }
  async function readStep(id,source,period,read){
    try{
      const result=await read();
      return step(id,source,period,result?'ok':'missing',result,result?'':'领星在该范围未返回可用记录');
    }catch(error){
      // Local connector status codes and our scoped messages are safe to display, not raw provider replies.
      const message=error.message??'';
      const explained=/^领星(?:授权|业务) (?:HTTP \d{3}|返回错误码 [\w-]+)$|^(?:领星授权网络请求失败|领星业务网络请求失败|领星授权失败，请检查应用权限及 IP 白名单|领星报表分页或对象范围不一致|领星报表分页存在重复明细|领星报表返回的明细超过统计条数|领星未完整返回报表，请缩短日期或下钻广告组|产品表现未返回唯一的同店铺 ASIN 汇总|西柚 MCP 查询失败，请检查本机连接、额度或可用日期)$/.test(message);
      return step(id,source,period,'unavailable',null,explained?message:'数据源暂不可用或响应范围无法验证');
    }
  }
  async function products(q){
    const params={profile_id:Number(q.profile),campaign_id:q.campaign,...(q.group?{ad_group_id:q.group}:{}),
      length:100,sort_field:'spends',sort_type:'desc'};
    const products=new Map();
    for(const period of dateSlices(q,30)){
      const rows=await adPages(call,productTool,{...params,report_date:period.start+' - '+period.end},q,
        r=>JSON.stringify([r.campaign_id,r.ad_group_id,r.asin,r.sku,r.ad_id??r.record_id??null]));
      for(const row of rows){
        if(!asinFormat.test(row.asin??''))continue;
        const sku=text(row.sku),key=JSON.stringify([row.asin,sku]);
        if(!products.has(key))products.set(key,{asin:row.asin,sku,title:text(row.title??row.product_name),rows:[]});
        products.get(key).rows.push(metrics(row));
      }
    }
    return [...products.values()].map(({rows,...product})=>({...product,facts:adFacts(totals(rows))}));
  }
  async function listing(q){
    const result=await call(listingTool,{sids:q.sid,search_field:'asin',search_value:[q.asin],exact_search:'1',pvi_ids:'',offset:0,length:100});
    const payload=result?.data?.list?result.data:result;
    if(!Array.isArray(payload?.list)||Number(payload.total)>payload.list.length)throw Error('领星 Listing 返回不完整');
    const rows=payload.list.filter(row=>String(row.store_id)===q.sid&&row.asin===q.asin&&(!q.sku||row.msku===q.sku));
    if(rows.length!==1)return null;
    const row=rows[0];
    return {title:text(row.item_name),parentAsin:text(row.parent_asin),sku:text(row.msku),brand:text(row.product_brand_text||row.seller_brand),
      category:text(row.category_text||row.seller_category),price:num(row.listing_price),currency:text(row.listing_price_currency_code,8),
      status:text(row.status_text),fulfillment:text(row.fulfillment_channel_type),stars:num(row.stars),reviews:num(row.reviews_num)};
  }
  async function performance(q,currency,region){
    const args={summary_field:'asin',search_field:'asin',search_value:[q.asin],start_date:q.start,end_date:q.end,
      offset:0,length:20,sort_field:'volume',sort_type:'desc',...(['USD','CNY'].includes(currency)?{currency_code:currency}:{})};
    const source=sourceTool(performanceTool);
    let card=await readStep('3',source,range(q),async()=>performanceRow(await call(performanceTool,{...args,sids:q.sid}),q));
    if(card.status==='unavailable')card=await readStep('3',sourceTool(performancePath,'API'),range(q),
      async()=>performanceRow(await providers.freightApi().read(performancePath,{...args,sid:q.sid}),q));
    const row=card.data;
    const rank=step('4',card.source,null,row&&bsr(row)?'ok':card.status==='unavailable'?'unavailable':'missing',
      row?bsr(row):null,row?'':card.reason,card.retrievedAt);
    if(!row)return [card,rank];
    const sessions=num(row.sessions_total),orderItems=num(row.order_items);
    const data={sessions,views:num(row.page_views_total),orderItems,units:num(row.volume),
      sales:num(row.amount),currency:text(row.currency_code,8),orderRate:ratio(orderItems,sessions,100),region};
    if(sessions===null&&data.views===null&&orderItems===null&&data.units===null&&data.sales===null)
      Object.assign(card,{status:'missing',reason:'领星该范围未提供流量或订单指标',data:null});
    else card.data=data;
    return [card,rank];
  }
  async function activeTerms(q){
    const rows=[];
    for(const period of dateSlices(q,30)){
      const batch=await adPages(call,termTool,{profile_ids:[Number(q.profile)],campaign_id:q.campaign,
        ...(q.group?{ad_group_id:q.group}:{}),report_date:period.start+' - '+period.end,
        sponsored_type:['sp'],length:200,sort_field:'clicks',sort_type:'desc'},q,r=>
        JSON.stringify([r.record_id,r.ad_group_id,r.keyword_id,r.target_id,r.query,r.target_match_type]));
      for(const row of batch)if(matchKey(row,q))rows.push({query:text(row.query,500),isAsin:row.is_asin===true||Number(row.is_asin)===1,...metrics(row)});
    }
    const result=summarizeDiagnosisTerms(rows);
    return result.count?result:null;
  }
  async function linkTerms(q){
    const rows=[];
    for(const period of dateSlices(q,30)){
      let count=0;
      const seen=new Set();
      for(let page=1;page<=20;page++){
        const reply=await call(linkTermTool,{profile_id:Number(q.profile),sid:q.sid,asin:[q.asin],sponsored_type:'sp',
          start_date:period.start,end_date:period.end,page,limit:50});
        const payload=reply?.data?.list?reply.data:reply;
        if(!Array.isArray(payload?.list)||!Number.isInteger(num(payload.total)))throw Error('商品付费搜索词返回不完整');
        for(const row of payload.list){
          const query=text(row.keyword_text??row.key,500);
          if(!query||seen.has(query))throw Error('商品付费搜索词存在重复明细');
          seen.add(query);rows.push({query,...metrics(row)});
        }
        count+=payload.list.length;
        if(count===Number(payload.total))break;
        if(count>Number(payload.total)||!payload.list.length||page===20)throw Error('商品付费搜索词返回不完整');
      }
    }
    const result=summarizeDiagnosisTerms(rows);
    return result.count?result:null;
  }
  async function market(q,region){
    const week=fullAbaWeek(q.start,q.end),source=sourceTool(abaTermsPath,'API');
    if(!week||!region)return step('7',source,week,'missing',null,!week?'所选期间未覆盖完整的周日至周六':'未核对到 ABA 站点');
    return readStep('7',source,week,async()=>{
      const country=region==='UK'?'GB':region;
      const reply=await providers.freightApi().read(abaTermsPath,{country,report_period:'WEEK',start_date:week.start,
        asin:q.asin,offset:0,length:30});
      if(!Array.isArray(reply?.data)||reply.data.some(row=>!['GB','UK'].includes(country)&&row.country!==country||
        ['GB','UK'].includes(country)&&!['GB','UK'].includes(row.country)||row.report_period!=='WEEK'||
        String(row.data_start_time).slice(0,10)!==week.start||String(row.data_end_time).slice(0,10)!==week.end))
        throw Error('ABA 报表站点或周范围无法验证');
      const share=value=>{const n=num(value);return n!==null&&n<=100?n:null;};
      const rows=reply.data.flatMap(row=>(Array.isArray(row.asins)?row.asins:[]).filter(item=>item.asin===q.asin).map(item=>({
        query:text(row.search_term,500),rank:num(row.search_rank),clickShare:share(item.click_share),conversionShare:share(item.cvr_share)})))
        .filter(row=>row.query).slice(0,30);
      return rows.length?{rows,total:num(reply.total)}:null;
    });
  }
  async function marketFallback(q,region,primary,terms,paidTerms,refresh){
    if(!xiyou||primary.status!=='unavailable'||!primary.period)return primary;
    const period=primary.period,site=region==='GB'?'UK':region;
    const keywords=[...new Set([...(terms.data?.words??[]),...(paidTerms.data?.words??[])]
      .map(word=>wordKey(word.query)).filter(Boolean))].slice(0,5);
    if(!keywords.length)return primary;
    const source=xiyouSource(xiyouAbaTool);
    const fallback=await readStep('7',source,period,async()=>{
      const raw=await memo([xiyouAbaTool,site,period,[...keywords].sort()],refresh,()=>xiyou(xiyouAbaTool,
        {country:site,keywords,start_week:period.start,end_week:period.end}));
      if(!Array.isArray(raw.entities))throw Error('西柚周份额报告格式有变');
      const rows=[];
      for(const entity of raw.entities){
        const query=wordKey(entity.searchTerm);
        if(entity.country!==site||!keywords.includes(query))continue;
        const matches=entity.trends?.filter(item=>item.reportFromDate===period.start&&item.reportToDate===period.end)??[];
        if(matches.length!==1)continue;
        const record=matches[0],leaders=(record.topAsins??[]).filter(item=>asinFormat.test(item.asin)).map(item=>({
          asin:item.asin,clickShare:fraction(item.clickShare),conversionShare:fraction(item.conversionShare)}));
        const selected=leaders.find(item=>item.asin===q.asin);
        rows.push({query,rank:num(record.searchFrequencyRank),searchVolume:num(record.weeklySearchVolume),
          clickShare:selected?.clickShare??null,conversionShare:selected?.conversionShare??null,
          reportedAsin:Boolean(selected),leaders});
      }
      return rows.length?{rows,requested:keywords.length,coverage:'top-asins'}:null;
    });
    if(fallback.status==='ok')fallback.reason='领星 ABA API '+primary.reason+'。已采用西柚 ABA 周报的头部 ASIN 数据。';
    fallback.upstream=primary;
    return fallback;
  }
  async function organic(q,region,refresh){
    const available=['US','CA','MX','BR','UK','GB','DE','FR','IT','ES','JP','AU','AE','SA'];
    if(!xiyou||!available.includes(region))return null;
    const source={...xiyouSource(xiyouTermsTool),related:[xiyouTrendTool]};
    const period=range(q),site=region==='GB'?'UK':region;
    return readStep('8a',source,period,()=>memo([xiyouTermsTool,site,q.asin,period],refresh,async()=>{
      const params={country:site,asin:q.asin,start_date:q.start,end_date:q.end};
      const [terms,trend]=await Promise.all([
        xiyou(xiyouTermsTool,{...params,page:1,page_size:12,sort_field:'organicTraffic',sort_order:'desc'}),xiyou(xiyouTrendTool,params)]);
      const dates=new Set(trend.trends?.map(row=>row.date));
      if(terms.queryPeriod?.startDate!==q.start||terms.queryPeriod?.endDate!==q.end||trend.asin!==q.asin||trend.country!==site||
        !Array.isArray(terms.list)||!Array.isArray(trend.trends)||dates.size!==trend.trends.length||
        dates.size!==(Date.parse(q.end)-Date.parse(q.start))/day+1||
        trend.trends.some(row=>!validDate(row.date)||row.date<q.start||row.date>q.end||num(row.summaryTraffic?.organic)===null))
        throw Error('西柚自然流量日期或商品范围无法验证');
      const organicScore=trend.trends.reduce((sum,row)=>sum+num(row.summaryTraffic.organic),0);
      const rows=terms.list.filter(row=>row.country===site&&text(row.searchTerm)).map(row=>{
        const score=num(row.trafficSummary?.traffic?.organic);
        const expected=fraction(row.trafficSummary?.trafficRatio?.organic);
        const share=ratio(score,organicScore,100);
        return {query:text(row.searchTerm,500),score,share:share!==null&&expected!==null&&Math.abs(share-expected)<0.01?share:null};
      }).filter(row=>row.score>0);
      return rows.length?{organicScore,organicCount:num(terms.searchTermCount?.find(item=>item.type==='organic')?.count),rows}:null;
    }));
  }
  return {async handle(req,url,send,master){
    if(url.pathname!=='/api/advertising/product-diagnosis')return false;
    const respond=(status,body)=>{send(status,body);return true;};
    if(req.method!=='GET')return respond(405,{error:'诊断证据使用只读查询'});
    if(req.headers['sec-fetch-site']==='cross-site')return respond(403,{error:'需要系统同源访问'});
    try{
      if(demo||!call)throw failure(503,'当前数据源未连接真实领星广告报表');
      const q=readScope(url.searchParams),refresh=url.searchParams.get('refresh')==='1';
      const shop=master.shops?.find(row=>String(row.sid)===q.sid);
      if(!shop)throw failure(403,'店铺不在全局连接中');
      const accounts=await memo([shopTool],false,async()=>{
        const reply=await call(shopTool,{}),rows=Array.isArray(reply)?reply:reply?.data;
        if(!Array.isArray(rows))throw Error('广告账户目录读取失败');
        return rows;
      });
      const account=accounts.find(row=>String(row.sid)===q.sid&&String(row.profile_id)===q.profile);
      if(!account)throw failure(403,'广告账户与当前店铺不匹配');
      const rawRegion=text(account.store_country||shop.site,12).toUpperCase();
      const region=/^[A-Z]{2}$/.test(rawRegion)?rawRegion:'';
      const association=await (async()=>{
        const read=()=>readStep('1',sourceTool(productTool),range(q),async()=>{
          const candidates=await products(q);
          return candidates.length?{candidates}:null;
        });
        // Cache successful reads only. Partial availability remains retryable.
        const entry=await cache(JSON.stringify([productTool,q.sid,q.profile,q.campaign,q.group,q.start,q.end]),refresh,async()=>{
          const result=await read();return {status:result.status==='ok'?200:502,result};
        });
        return entry.result;
      })();
      const context={sid:q.sid,start:q.start,end:q.end,basis:q.basis,profile:q.profile,campaign:q.campaign,group:q.group,keyword:q.keyword};
      const response={context,region,currency:shop.currency??null,matureThrough:matureThrough(now()),association,product:null,steps:[]};
      if(!q.asin)return respond(200,response);
      const candidates=association.data?.candidates;
      if(!candidates)throw failure(409,'投放商品证据暂不可用，请重新读取当前范围');
      const product=candidates.find(item=>item.asin===q.asin&&item.sku===q.sku);
      if(!product)throw failure(409,'该商品不属于当前报告的活动或广告组');
      const [attribute,productSteps,terms,paidTerms,primary,natural]=await Promise.all([
        readStep('2',sourceTool(listingTool),null,()=>listing(q)),performance(q,shop.currency,region),
        readStep('5',sourceTool(termTool),range(q),()=>activeTerms(q)),
        readStep('6',sourceTool(linkTermTool),range(q),()=>linkTerms(q)),market(q,region),organic(q,region,refresh)
      ]);
      const aba=await marketFallback(q,region,primary,terms,paidTerms,refresh);
      return respond(200,{...response,product,steps:[attribute,...productSteps,terms,paidTerms,aba,
        step('8',{id:'整类目转化与自然词分布',channel:'待接入'},range(q),'missing',null,
          '整类目缺少同站点、同期间的点击与购买总量。领星已接入的报表未提供按词拆分的真实自然点击。'),...(natural?[natural]:[])]});
    }catch(error){return respond(error.status||502,{error:error.status?error.message:'领星广告诊断暂不可用，请重试'});}
  }};
}
