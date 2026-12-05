import {matureThrough as attributionCutoff} from '../advertising-alert-rules.mjs';

const dayMs=86400000;
const positiveId=value=>typeof value==='string'&&/^\d{1,16}$/.test(value)&&Number(value)>0&&Number.isSafeInteger(Number(value));
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toJSON()?.slice(0,10)===value;
const date=value=>new Date(value).toISOString().slice(0,10);
const num=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;
const error=(status,message)=>Object.assign(Error(message),{status});
const metrics=row=>({impressions:num(row.impressions),clicks:num(row.clicks),spend:num(row.spends??row.cost),
  sales:num(row.sales),orders:num(row.orders)});
const recentWindow=61;
const attributionDays=14;

function sameScope(row,query,groupField,keywordField){
  return String(row.profile_id)===query.profile&&String(row.campaign_id)===query.campaign&&
    String(row[groupField])===query.group&&String(row[keywordField])===query.keyword;
}

export function keywordEvidence({client,demo,now=Date.now}){
  const call=client?.business?.bind(client)??client?.report?.bind(client);
  let accountsCache;
  const hourCache=new Map();
  function cached(map,key,read,size,ttl){
    const old=map.get(key);
    if(old&&old.until>now())return old.pending;
    if(map.size>=size)map.delete(map.keys().next().value);
    const entry={until:now()+ttl};
    entry.pending=Promise.resolve().then(read).catch(e=>{if(map.get(key)===entry)map.delete(key);throw e;});
    map.set(key,entry);
    return entry.pending;
  }
  async function shops(){
    const id='ad_auth_shops';
    if(accountsCache?.until>now())return accountsCache.promise;
    const record={until:now()+120000};
    record.promise=call(id,{}).then(result=>{
      const rows=Array.isArray(result)?result:result?.data;
      if(!Array.isArray(rows))throw error(502,'广告账户目录读取失败');
      return rows;
    }).catch(e=>{if(accountsCache===record)accountsCache=null;throw e;});
    accountsCache=record;
    return record.promise;
  }
  async function terms(query,end){
    const rows=[];
    if(end<query.start)return rows;
    const length=200;
    for(let start=Date.parse(query.start);start<=Date.parse(end);start+=30*dayMs){
      const range=date(start)+' - '+date(Math.min(start+29*dayMs,Date.parse(end)));
      let count=0;
      const seen=new Set();
      for(let page=1;page<=40;page++){
        const result=await call('ad_campaign_search_term_report',{
          profile_ids:[Number(query.profile)],campaign_id:query.campaign,ad_group_id:query.group,report_date:range,
          // The vendor's exact text search can filter out query variants. Bind to the source ID below.
          ads_object:'keyword',sponsored_type:['sp'],page,length,sort_field:'spends',sort_type:'desc'
        });
        if(!Array.isArray(result?.data))throw error(502,'领星未返回搜索词明细');
        const detail=result.data.filter(r=>r.profile_id!=null);
        count+=detail.length;
        for(const row of detail){
          if(!sameScope(row,query,'ad_group_id','keyword_id')||typeof row.query!=='string'||!row.query.trim())continue;
          const key=JSON.stringify([row.query,row.target_match_type??row.match_type,row.record_id??null]);
          if(seen.has(key))throw error(502,'搜索词分页出现重复，无法可靠汇总');
          seen.add(key);
          rows.push({query:row.query,match:row.target_match_type??row.match_type,
            isAsin:row.is_asin===true||row.is_asin===1||row.is_asin==='1',...metrics(row)});
        }
        if(result.recordsFiltered!=null ? count>=Number(result.recordsFiltered) : detail.length<length)break;
        if(!detail.length||page===40)throw error(502,'搜索词明细未完整返回，请缩短周期');
      }
    }
    return rows;
  }
  async function hours(query){
    const payload=await cached(hourCache,query.profile+'|'+query.campaign+'|'+query.date,
      async()=>{
        const result=await call('get_sp_target_hour_data',{campaign_id:Number(query.campaign),report_date:query.date,agg_dimension:'target'});
        if(String(result?.code??'0')!=='0'||!Array.isArray(result?.data)||
          result.total!=null&&Number(result.total)>result.data.length||result.next_token)
          throw error(502,'领星未完整返回该日期的投放小时数据');
        return result.data.filter(row=>String(row.profile_id)===query.profile&&String(row.campaign_id)===query.campaign);
      },96,10*60*1000);
    const seen=new Set(),rows=[];
    for(const row of payload){
      if(!sameScope(row,query,'group_id','targeting_id')||row.report_date!==query.date)continue;
      const hour=num(row.hour);
      if(!Number.isInteger(hour)||hour<0||hour>23||seen.has(hour))throw error(502,'小时记录缺少有效时间或存在重复');
      seen.add(hour);
      rows.push({hour,...metrics(row)});
    }
    return {date:query.date,rows};
  }
  return {
    async handle(req,url,send,master){
      const match=url.pathname.match(/^\/api\/advertising\/keyword-evidence(?:\/(terms|hours))?$/);
      if(!match)return false;
      const respond=(status,body)=>{send(status,body);return true;};
      if(req.method!=='GET')return respond(405,{error:'关键词依据使用只读查询'});
      if(req.headers['sec-fetch-site']==='cross-site')return respond(403,{error:'需要系统同源访问'});
      try{
        if(demo||!call)throw error(503,'当前数据源未接入领星 SP 搜索词和小时报告');
        const query=Object.fromEntries(url.searchParams);
        if(!['sid','profile','campaign','group','keyword'].every(key=>positiveId(query[key])))
          throw error(400,'请从关键词行选择报表对象');
        if(!validDate(query.start)||!validDate(query.end)||query.start>query.end||
          Date.parse(query.end)-Date.parse(query.start)>90*dayMs)
          throw error(400,'请核对关键词报表日期');
        const shop=master.shops?.find(row=>String(row.sid)===query.sid);
        if(!shop||!(await shops()).some(row=>String(row.sid)===query.sid&&String(row.profile_id)===query.profile))
          throw error(403,'广告账户与当前店铺不匹配');
        const matureThrough=attributionCutoff(now());
        const oldest=date(now()-recentWindow*dayMs),latest=date(now()-dayMs);
        const hourlyStart=query.start>oldest?query.start:oldest;
        const hourlyEnd=query.end<latest?query.end:latest;
        const termsThrough=query.end<matureThrough?query.end:matureThrough;
        if(match[1]==='terms'){
          if(!query.name?.trim()||query.name.length>500)throw error(400,'缺少报表关键词文本');
          return respond(200,{start:query.start,end:termsThrough,rows:await terms(query,termsThrough)});
        }
        if(match[1]==='hours'){
          if(!validDate(query.date)||query.date<hourlyStart||query.date>hourlyEnd)throw error(400,'日期不在可读取的小时报表范围');
          return respond(200,await hours(query));
        }
        return respond(200,{currency:shop.currency,site:shop.site,attributionDays,matureThrough,hourlyStart,hourlyEnd,termsThrough});
      }catch(e){return respond(e.status||502,{error:e.status?e.message:'领星关键词报表暂不可用'});}
    }
  };
}
