import {trackerWeeks} from './tracker-reports.mjs';
import {keywordRankPath} from './lingxing.mjs';
import {quotaExceeded} from './mcp-errors.mjs';
import {loadSellerSpriteRanks} from './sellersprite-keyword-rank.mjs';
import {xiyouKeywordRankTool} from './xiyou-market-mcp.mjs';

const maxDays=92, dailyDays=30, pageSize=100, dayMs=86_400_000;
export const trackerKeywordWindowStart=end=>new Date(Date.parse(end)-(dailyDays-1)*dayMs).toISOString().slice(0,10);
const id=value=>/^\d+$/.test(String(value??''))?String(value):null;
const term=value=>typeof value==='string'?value.trim().slice(0,500):'';
const fields={orders:'direct_orders',impressions:'impressions',clicks:'clicks',spend:'spends',sales:'direct_sales'};
const reportDate=({from,to})=>from+' - '+to;
const matches=(row,scope)=>row.asin===scope.asin&&(scope.byAsin||(row.sku??row.msku)===scope.msku);
const sponsoredProduct=row=>String(row.sponsored_type??'').toLowerCase()==='sp';
const keywordKey=text=>text.toLowerCase();
const rankSourceWeight=row=>row.source==='sellersprite'?0:row.source==='xiyou'?1:2;
const marketNames={US:'美国',UK:'英国',CA:'加拿大',MX:'墨西哥',DE:'德国',FR:'法国',IT:'意大利',ES:'西班牙',JP:'日本',AU:'澳大利亚',IN:'印度',NL:'荷兰',SE:'瑞典',PL:'波兰',BE:'比利时',BR:'巴西',AE:'阿联酋',SA:'沙特阿拉伯',TR:'土耳其',SG:'新加坡',IE:'爱尔兰'};
const adReaders=new WeakMap();
const sellerDays=new Map();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function pacedKeywordReader(call){
  if(adReaders.has(call))return adReaders.get(call);
  const lanes=new Map(),settledDays=new Map();
  const read=(tool,args)=>{
    const key=JSON.stringify([tool,args]);
    const date=args.report_date?.slice(0,10);
    const stableDay=date&&date===args.report_date.slice(-10)&&Date.now()-Date.parse(date)>16*dayMs;
    if(stableDay&&settledDays.has(key))return settledDays.get(key);
    const lane=lanes.get(tool)||{tail:Promise.resolve(),after:0};
    lanes.set(tool,lane);
    const result=lane.tail.then(async()=>{
      for(let attempt=0;;attempt++){
        if(lane.after>Date.now())await delay(lane.after-Date.now());
        lane.after=Date.now()+1150;
        try{return await call(tool,args);}
        catch(error){
          if(attempt>=2||!(error.code==='MCP_QUOTA'||quotaExceeded(error)||error.cause?.code==='MCP_QUOTA'))throw error;
          lane.after=Date.now()+1600*(attempt+1);
        }
      }
    });
    lane.tail=result.catch(()=>{});
    if(stableDay){
      if(settledDays.size>=1500)settledDays.delete(settledDays.keys().next().value);
      settledDays.set(key,result);
      result.catch(()=>settledDays.delete(key));
    }
    return result;
  };
  adReaders.set(call,read);return read;
}

export async function trackerAdRows(call,tool,profile,args){
  const result=[];
  for(let page=1;page<=100;page++){
    const reply=await call(tool,{...args,page,length:pageSize,sort_field:'spends',sort_type:'desc'});
    if(!Array.isArray(reply?.data))throw Error('领星未返回广告明细');
    const rows=reply.data.filter(row=>row.profile_id!=null);
    if(rows.some(row=>String(row.profile_id)!==profile))throw Error('广告账户与查询范围不一致');
    result.push(...rows);
    const total=reply.recordsFiltered==null?null:Number(reply.recordsFiltered);
    if(total!==null&&(!Number.isSafeInteger(total)||total<result.length))throw Error('广告明细条数异常');
    if(total===null?rows.length<pageSize:result.length===total)return result;
    if(!rows.length)break;
  }
  throw Error('广告报表分页未完成');
}

async function exclusiveGroups(call,profile,scope,products){
  const candidates=new Map();
  for(const row of products){
    const group=id(row.ad_group_id),campaign=id(row.campaign_id);
    if(!group||!campaign||!matches(row,scope)||!sponsoredProduct(row))continue;
    const groups=candidates.get(campaign)??new Set();
    groups.add(group);candidates.set(campaign,groups);
  }
  const verified=new Map();
  let excluded=0;
  for(const [campaign,groups] of candidates){
    try{
      const rows=await trackerAdRows(call,'ad_campaign_product_report',profile,{
        profile_id:Number(profile),campaign_id:campaign,report_date:reportDate({from:scope.start,to:scope.end})
      });
      if(rows.some(row=>id(row.campaign_id)!==campaign||!id(row.ad_group_id)))throw Error('广告商品返回范围不一致');
      const memberships=new Map();
      for(const row of rows){
        const group=id(row.ad_group_id);
        if(!groups.has(group))continue;
        memberships.set(group,(memberships.get(group)??true)&&sponsoredProduct(row)&&matches(row,scope));
      }
      for(const group of groups){
        if(memberships.get(group))verified.set(group,campaign);
        else excluded++;
      }
    }catch{excluded+=groups.size;}
  }
  return {verified,excluded};
}

async function readSearches(call,profile,scope,groups,period){
  const rows=[];
  let incomplete=false;
  for(const [group,campaign] of groups){
    try{
      const detail=await trackerAdRows(call,'ad_campaign_search_term_report',profile,{profile_ids:[Number(profile)],
        ad_group_id:group,...(scope.byAsin?{asin:scope.asin}:{sku:scope.msku}),sponsored_type:['sp'],group_type:'query',report_date:reportDate(period)});
      const seen=new Set(),queries=[];
      for(const row of detail){
        const text=term(row.query),key=keywordKey(text);
        if(!text||!sponsoredProduct(row)||seen.has(key)||(row.ad_group_id!=null&&id(row.ad_group_id)!==group)||
          (row.campaign_id!=null&&id(row.campaign_id)!==campaign))throw Error('商品搜索词明细不完整或归属不一致');
        seen.add(key);queries.push({text,row});
      }
      rows.push(...queries);
    }catch{incomplete=true;}
  }
  return {rows,incomplete};
}

async function readExact(call,profile,groups,period){
  const rows=await trackerAdRows(call,'ad_campaign_keyword_report',profile,{profile_ids:[Number(profile)],ad_group_id:[...groups.keys()],
    sponsored_type:['sp'],match_type:['exact'],group_type:'keyword_id',report_date:reportDate(period)});
  const seen=new Set(),exact=[];
  for(const row of rows){
    const group=id(row.ad_group_id),keyword=id(row.keyword_id),text=term(row.keyword_text);
    if(groups.get(group)!==id(row.campaign_id)||!group||!keyword)throw Error('精确投放词归属不一致');
    if(String(row.match_type??'').toLowerCase()!=='exact'||!text)continue;
    const key=group+'/'+keyword;
    if(seen.has(key))throw Error('精确投放词明细重复');
    seen.add(key);exact.push({text,row});
  }
  return exact;
}

function number(value){
  if(typeof value!=='number'&&(typeof value!=='string'||!value.trim()))return null;
  const n=Number(value);return Number.isFinite(n)&&n>=0?n:null;
}

function rank(value){
  const n=number(value);return Number.isSafeInteger(n)&&n>0?n:null;
}

async function readNaturalRank(read,call,scope){
  const markets=new Set([scope.site,marketNames[scope.site],scope.country].filter(Boolean).map(value=>String(value).toUpperCase()));
  if(!markets.size)return {status:'unavailable',rows:[]};
  const rows=[];
  try{
    for(let offset=0;offset<20_000;offset+=200){
      const reply=await read(keywordRankPath,{start_date:scope.start,end_date:scope.end,offset,length:200});
      const total=number(reply?.total);
      if(!Array.isArray(reply?.data))throw Error('领星未返回排名监控数据');
      for(const row of reply.data){
        if(row.asin!==scope.asin||!markets.has(String(row.country).toUpperCase())||
          number(row.is_sponsored)!==0||number(row.type)!==1)continue;
        const day=String(row.monitor_time??'').slice(0,10),text=term(row.key_word),position=rank(row.rank);
        if(text&&position&&position!==1000&&number(row.current_page_rank)!==1000&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&day>=scope.start&&day<=scope.end)
          rows.push({text,day,rank:position,source:'lingxing'});
      }
      if(total===null?reply.data.length<200:offset+reply.data.length>=total)return {status:rows.length?'ok':'empty',rows};
      if(!reply.data.length)break;
    }
  }catch{
    try{
      const result=await call('query_erp_keyword_ranking_asin',{search_value:scope.asin,is_parent:0,offset:0,length:20});
      const report=result?.data?.list?result.data:result;
      if(Number(report?.total)===0&&Array.isArray(report?.list)&&!report.list.length)return {status:'empty',rows:[]};
    }catch{}
  }
  return {status:'unavailable',rows:[]};
}

function periodNaturalRanks(period,rows){
  const ranks=new Map();
  for(const row of rows){
    if(row.day<period.from||row.day>period.to)continue;
    const key=keywordKey(row.text),last=ranks.get(key);
    if(!last||row.day>last.day||row.day===last.day&&row.rank<last.rank)ranks.set(key,row);
  }
  return ranks;
}

function keywordRankHistory(history,observed,tracked,end){
  const periods=rows=>Array.isArray(rows)?rows:[];
  const preserved=Array.isArray(history?.rankHistory)?history.rankHistory:[...periods(history?.rows),...periods(history?.daily)].flatMap(period=>
    [...(period.searches||[]),...(period.exact||[])].filter(row=>row.rankDate&&row.naturalRank)
      .map(row=>({text:row.text,day:row.rankDate,rank:row.naturalRank,source:row.naturalRankSource})));
  const observedRanks=new Map();
  const latest=preserved.reduce((value,row)=>Math.max(value,Date.parse(row?.day)||0),Date.parse(end));
  const cutoff=new Date(latest-91*dayMs).toISOString().slice(0,10);
  for(const source of [preserved,observed]){
    const current=new Map();
    for(const row of source){
      if(!term(row?.text)||!rank(row.rank)||!Number.isFinite(Date.parse(row.day))||row.day<cutoff||
        source===observed&&!tracked.has(keywordKey(row.text)))continue;
      const key=JSON.stringify([keywordKey(row.text),row.day]);
      const prior=current.get(key);
      if(!prior||rankSourceWeight(row)>rankSourceWeight(prior)||rankSourceWeight(row)===rankSourceWeight(prior)&&row.rank<prior.rank)current.set(key,row);
    }
    for(const [key,row] of current){
      if(observedRanks.has(key)&&rankSourceWeight(row)<rankSourceWeight(observedRanks.get(key)))continue;
      observedRanks.set(key,row);
    }
  }
  return [...observedRanks.values()];
}

export async function applyXiyouKeywordRanks(tracking,scope,call,generatedAt=new Date().toISOString()){
  const start=Date.parse(scope.start),end=Date.parse(scope.end);
  if(tracking?.version!==3||!Array.isArray(tracking.rows)||!Array.isArray(tracking.daily)||!call||!['UK','US'].includes(scope.site)||!/^B[A-Z0-9]{9}$/.test(scope.asin)||
    !Number.isFinite(start)||!Number.isFinite(end)||end<start)return tracking;
  const dates=Array.from({length:Math.min(5,(end-start)/dayMs+1)},(_,i)=>new Date(end-i*dayMs).toISOString().slice(0,10)).reverse();
  const kinds=['searches','exact'];
  const words=Object.fromEntries(kinds.map(kind=>[kind,new Map([...tracking.rows,...tracking.daily].flatMap(period=>
    (period[kind]||[]).filter(row=>term(row?.text)).map(row=>[keywordKey(row.text),row.text])))]));
  const tracked=new Map([...words.searches,...words.exact]);
  if(!tracked.size)return tracking;
  const cutoff=new Date(end-91*dayMs).toISOString().slice(0,10);
  const checked=new Map();
  const kept=value=>Array.isArray(value)?value:[];
  for(const {day,terms} of [...kept(scope.keywordHistory?.xiyouChecked),...kept(tracking.xiyouChecked)]){
    if(day>=cutoff&&Array.isArray(terms))checked.set(day,new Set([...(checked.get(day)||[]),...terms]));
  }
  const covered=new Set(kept(tracking.rankHistory).filter(row=>term(row?.text)&&rankSourceWeight(row)>0).map(row=>JSON.stringify([keywordKey(row.text),row.day])));
  const observed=[];
  let requested=0,failures=0,pending=false;
  for(const [key,text] of tracked){
    const missing=dates.filter(day=>!checked.get(day)?.has(key)&&!covered.has(JSON.stringify([key,day])));
    if(!missing.length)continue;
    const from=missing[0],to=missing.at(-1);
    requested++;
    try{
      const report=await call(xiyouKeywordRankTool,{asin:scope.asin,country:scope.site,keyword:text,start_date:from,end_date:to,
        user_task:'可以套用西柚的MCP 查到关键词的排名',intent_summary:'补齐指定商品已跟踪关键词的日自然排名。'});
      if(report.asin!==scope.asin||report.country!==scope.site||typeof report.searchTerm!=='string'||keywordKey(report.searchTerm)!==key||!Array.isArray(report.trends))
        throw Error('西柚关键词日排名范围不匹配');
      const returned=new Set();
      for(const row of report.trends){
        if(typeof row?.date!=='string'||row.date<from||row.date>to||!Number.isFinite(Date.parse(row.date))||
          new Date(row.date).toISOString().slice(0,10)!==row.date||!Array.isArray(row.displayPositions))continue;
        returned.add(row.date);
        if(!checked.has(row.date))checked.set(row.date,new Set());
        checked.get(row.date).add(key);
        const positions=row.displayPositions.filter(position=>position?.displayPosition==='or'&&rank(position.totalRank));
        if(positions.length)observed.push({text,day:row.date,rank:Math.min(...positions.map(position=>Number(position.totalRank))),source:'xiyou'});
      }
      pending||=missing.some(day=>!returned.has(day));
    }catch{failures++;}
  }
  const rankHistory=keywordRankHistory(tracking,observed,new Set(tracked.keys()),scope.end);
  const latest=rankHistory.filter(row=>row.source==='xiyou'&&row.day>=scope.start&&row.day<=scope.end).map(row=>row.day).sort().at(-1);
  function project(period,byDay){
    const ranks=periodNaturalRanks(period,rankHistory);
    const result={...period};
    for(const kind of kinds){
      const seen=new Set(),rows=(period[kind]||[]).map(row=>{
        const key=keywordKey(row.text),position=ranks.get(key);seen.add(key);
        if(!position)return row;
        const {naturalRankSource,...metrics}=row;
        return {...metrics,naturalRank:position.rank,rankDate:position.day,
          ...(rankSourceWeight(position)<2?{naturalRankSource:position.source}:{})};
      });
      if(byDay)for(const [key,position] of ranks){
        if(position.source==='xiyou'&&words[kind].has(key)&&!seen.has(key))rows.push({text:words[kind].get(key),naturalRank:position.rank,
          rankDate:position.day,naturalRankSource:'xiyou'});
      }
      result[kind]=rows;
    }
    return result;
  }
  return {...tracking,rankHistory,rows:tracking.rows.map(period=>project(period,false)),daily:tracking.daily.map(period=>project(period,true)),
    xiyouChecked:[...checked].map(([day,terms])=>({day,terms:[...terms]})),xiyouRankStatus:latest?(failures||pending?'partial':'ok'):
      (requested&&failures===requested?'unavailable':pending?'waiting':'empty'),xiyouRankThrough:latest??null,
    xiyouUpdatedAt:requested?generatedAt:tracking.xiyouUpdatedAt??null};
}

async function supplementRanks(scope,natural,tracked){
  if(!scope.sellerRank||!tracked.size)return {status:'not_used',rows:[]};
  const observed=new Set(natural.rows.filter(row=>row.day===scope.end).map(row=>keywordKey(row.text)));
  const missing=[...tracked].filter(word=>!observed.has(word));
  if(!missing.length)return {status:'not_needed',rows:[]};
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:scope.site==='UK'?'Europe/London':'America/Los_Angeles',
    year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const product=JSON.stringify([scope.site,scope.asin]);
  const previous=sellerDays.get(product);
  if(previous?.date===date)return previous.result;
  const result=loadSellerSpriteRanks(scope.sellerRank,scope,missing).then(rows=>({status:rows.length?'ok':'empty',rows}),
    error=>({status:{NO_QUOTA:'quota',TOOL_UNAVAILABLE:'unsupported'}[error.code]||'unavailable',rows:[]}));
  if(sellerDays.size>=50)sellerDays.delete(sellerDays.keys().next().value);
  sellerDays.set(product,{date,result});
  return result;
}

function summarize(rows,convertingOnly){
  const terms=new Map();
  for(const {text,row} of rows){
    if(!text||convertingOnly&&(/^B0[A-Z0-9]{8}$/i.test(text)||Number(row.is_asin)===1))continue;
    const key=keywordKey(text);
    if(!terms.has(key))terms.set(key,{text,orders:0,impressions:0,clicks:0,spend:0,sales:0});
    const entry=terms.get(key);
    for(const [metric,field] of Object.entries(fields)){
      const n=number(row[field]);
      entry[metric]=n===null||entry[metric]===null?null:entry[metric]+n;
    }
  }
  return [...terms.values()].filter(row=>!convertingOnly||row.orders>0)
    .map(row=>({...row,spend:row.spend===null?null:Math.round(row.spend*100)/100,sales:row.sales===null?null:Math.round(row.sales*100)/100}))
    .sort((a,b)=>(b.orders??-1)-(a.orders??-1)||(b.spend??-1)-(a.spend??-1)||a.text.localeCompare(b.text));
}

export async function loadTrackerKeywordPeriods(call,scope,accounts,productRows,read){
  const span=(Date.parse(scope.end)-Date.parse(scope.start))/dayMs+1;
  if(!scope.asin||!Number.isInteger(span)||span<1||span>maxDays)return {rows:[],status:'range'};
  let profiles;
  try{
    const reply=await accounts();
    const rows=Array.isArray(reply)?reply:reply?.data;
    if(!Array.isArray(rows))throw Error('广告账户未返回');
    profiles=[...new Set(rows.filter(row=>String(row.sid)===scope.sid).map(row=>id(row.profile_id)))];
    if(profiles.some(profile=>!profile||!Number.isSafeInteger(Number(profile))))throw Error('广告账户标识无效');
  }catch{return {rows:[],status:'unavailable'};}
  if(!profiles.length)return {rows:[],status:'unlinked'};
  const fromMs=Date.parse(scope.start),toMs=Date.parse(scope.end),dailyStart=Math.max(fromMs,toMs-(dailyDays-1)*dayMs);
  const day=t=>new Date(t).toISOString().slice(0,10);
  const block=(from,to)=>({from,to,searches:[],exact:[],searchIncomplete:false,exactIncomplete:false});
  const periods=trackerWeeks([],scope).map(({from,to})=>block(from,to));
  const daily=Array.from({length:(toMs-dailyStart)/dayMs+1},(_,i)=>{
    const date=day(dailyStart+dayMs*i);return block(date,date);
  });
  const earlier=periods.filter(period=>period.from<daily[0].from)
    .map(({from,to})=>block(from,to<daily[0].from?to:day(dailyStart-dayMs)));
  const blocks=[...earlier,...daily];
  const ads=scope.keywordPacing&&call?pacedKeywordReader(call):call;
  const weekParts=new Map(periods.map(period=>[period.from,[]]));
  function merge(target,parts){
    for(const part of parts){
      target.searches.push(...part.searches);target.exact.push(...part.exact);
      target.searchIncomplete||=part.searchIncomplete;target.exactIncomplete||=part.exactIncomplete;
    }
  }
  let excludedGroups=0,unavailableProfiles=0;
  for(const profile of profiles){
    let verified;
    try{
      const groups=await exclusiveGroups(call,profile,scope,await productRows(profile));
      verified=groups.verified;excludedGroups+=groups.excluded;
    }catch{unavailableProfiles++;continue;}
    if(!verified.size)continue;
    async function collect(period){
      const [search,exact]=await Promise.allSettled([readSearches(ads,profile,scope,verified,period),readExact(ads,profile,verified,period)]);
      if(search.status==='fulfilled'){
        period.searches.push(...search.value.rows);period.searchIncomplete||=search.value.incomplete;
      }else period.searchIncomplete=true;
      if(exact.status==='fulfilled')period.exact.push(...exact.value);else period.exactIncomplete=true;
    }
    const profileBlocks=blocks.map(period=>block(period.from,period.to));
    let next=0;
    const worker=async()=>{while(next<profileBlocks.length)await collect(profileBlocks[next++]);};
    await Promise.all([worker(),worker(),worker()]);
    for(const [index,part] of profileBlocks.entries())merge(blocks[index],[part]);
    for(const week of periods){
      const parts=profileBlocks.filter(part=>part.from>=week.from&&part.to<=week.to);
      const combined=block(week.from,week.to);merge(combined,parts);
      if(scope.keywordPacing&&parts.length>1&&(combined.exactIncomplete||combined.searchIncomplete)){
        const aggregate=block(week.from,week.to);await collect(aggregate);
        for(const [kind,flag] of [['searches','searchIncomplete'],['exact','exactIncomplete']]){
          if(combined[flag]&&!aggregate[flag]){combined[kind]=aggregate[kind];combined[flag]=false;}
        }
      }
      weekParts.get(week.from).push(combined);
    }
  }
  const latestRanks=new Map();
  const converting=new Set(),targeted=new Set();
  for(const period of [...blocks].reverse().concat(...weekParts.values()))for(const {text,row} of [...period.searches,...period.exact]){
    const value=rank(row.searchrank),key=keywordKey(text);
    if(value&&!latestRanks.has(key))latestRanks.set(key,value);
  }
  for(const period of [...blocks,...[...weekParts.values()].flat()]){
    for(const row of summarize(period.searches,true))converting.add(keywordKey(row.text));
    for(const {text} of period.exact)targeted.add(keywordKey(text));
  }
  const natural=blocks.some(period=>period.searches.length||period.exact.length)?await readNaturalRank(read,call,scope):{status:'empty',rows:[]};
  const tracked=new Set([...converting,...targeted]);
  const supplemental=scope.xiyou?{status:'not_used',rows:[]}:await supplementRanks(scope,natural,tracked);
  const primaryKeys=new Set(natural.rows.map(row=>JSON.stringify([keywordKey(row.text),row.day])));
  const adjusted=[...natural.rows,...supplemental.rows.filter(row=>!primaryKeys.has(JSON.stringify([keywordKey(row.text),row.day])))];
  const rankHistory=keywordRankHistory(scope.keywordHistory,adjusted,tracked,scope.end);
  function project(period,parts,byDay){
    const ranks=periodNaturalRanks(period,rankHistory);
    function metrics(kind){
      const raw=parts.flatMap(part=>part[kind]);
      const selected=kind==='searches'&&byDay?raw.filter(({text})=>converting.has(keywordKey(text))):raw;
      const rows=summarize(selected,kind==='searches'&&!byDay),seen=new Set(rows.map(row=>keywordKey(row.text)));
      if(byDay)for(const [key,position] of ranks){
        if((kind==='searches'?converting:targeted).has(key)&&!seen.has(key))rows.push({text:position.text});
      }
      return rows.map(row=>{
        const key=keywordKey(row.text),position=ranks.get(key);
        return {...row,abaRank:latestRanks.get(key)??null,naturalRank:position?.rank??null,rankDate:position?.day??null,
          ...(position&&rankSourceWeight(position)<2?{naturalRankSource:position.source}:{})};
      });
    }
    return {from:period.from,to:period.to,searches:metrics('searches'),exact:metrics('exact'),
      searchIncomplete:parts.some(part=>part.searchIncomplete),exactIncomplete:parts.some(part=>part.exactIncomplete)};
  }
  const tracking={version:3,currency:/^[A-Z]{3}$/.test(scope.currency??'')?scope.currency:null,excludedGroups,unavailableProfiles,naturalRankStatus:natural.status,
    ...(scope.sellerRank?{rankSupplement:supplemental.status}:{}),rankHistory,
    rows:periods.reverse().map(period=>project(period,weekParts.get(period.from),false)),
    daily:daily.map(period=>project(period,[period],true))};
  return scope.xiyou?applyXiyouKeywordRanks(tracking,scope,scope.xiyou):tracking;
}
