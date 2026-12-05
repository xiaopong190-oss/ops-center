import {matureThrough} from '../advertising-alert-rules.mjs';

const dayMs=86400000;
const date=ms=>new Date(ms).toISOString().slice(0,10);
const isDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  new Date(value+'T00:00:00Z').toJSON()?.slice(0,10)===value;
const id=value=>/^\d{1,16}$/.test(String(value))&&Number(value)>0&&Number.isSafeInteger(Number(value))?String(value):'';
const num=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;
const error=(status,message)=>Object.assign(Error(message),{status});
const sameCampaign=(row,query)=>id(row.profile_id)===query.profile&&id(row.campaign_id)===query.campaign;

function eventAt(value){
  const match=typeof value==='string'&&value.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if(!match||!isDate(match[1])||+match[2]>23||+match[3]>59||+match[4]>59)return null;
  // This report provides a wall time without an advertised timezone.
  return {date:match[1],time:value,minuteOfDay:Number(match[2])*60+Number(match[3])};
}

function campaignConfig(row){
  const availability=num(row.campaign_budget_suggestion_percent_time_in_budget);
  const start=row.campaign_budget_suggestion_start_date,end=row.campaign_budget_suggestion_end_date;
  return {
    dailyBudget:row.budget_type==='daily'?num(row.budget??row.daily_budget):null,
    event:eventAt(row.last_over_budget_at),servingStatus:row.serving_status??row.service_status??null,
    region:row.store_country??null,
    availability:availability!=null&&availability<=1&&isDate(start)&&isDate(end)&&start<=end?{start,end,fraction:availability}:null
  };
}

function term(row){
  const source=String(row.ads_object??'').toLowerCase();
  const match=String(row.target_match_type??row.match_type??'').toLowerCase();
  const keyword=(source==='keyword'||['exact','broad','phrase'].includes(match))?id(row.keyword_id):'';
  const query=row.query?.trim();
  if(!query)return null;
  return {profile:id(row.profile_id),campaign:id(row.campaign_id),group:id(row.ad_group_id),keyword,
    isKeyword:Boolean(keyword),source,match,query:query.slice(0,500),
    targetText:String(row.target_text??row.keyword_text??row.targeting_text??'').slice(0,500),
    isAsin:row.is_asin===true||Number(row.is_asin)===1||/^b0[a-z0-9]{8}$/i.test(query),
    clicks:num(row.clicks),orders:num(row.orders),spend:num(row.spends),sales:num(row.sales)};
}

export function alertEvidence({client,demo,now=Date.now}){
  const business=client?.business?.bind(client)??client?.report?.bind(client);
  let inFlight=Promise.resolve();
  function call(tool,params){
    const next=inFlight.then(()=>business(tool,params));
    inFlight=next.catch(()=>{});
    return next;
  }
  let auth;
  const hoursCache=new Map(), evidenceCache=new Map();
  function cached(map,key,read,capacity,ttl){
    const old=map.get(key);
    if(old?.expires>now())return old.pending;
    if(map.size>=capacity)map.delete(map.keys().next().value);
    const entry={expires:now()+ttl};
    entry.pending=Promise.resolve().then(read).catch(e=>{if(map.get(key)===entry)map.delete(key);throw e;});
    map.set(key,entry);
    return entry.pending;
  }
  async function accounts(){
    if(auth?.expires>now())return auth.pending;
    const entry={expires:now()+120000};
    entry.pending=call('ad_auth_shops',{}).then(result=>{
      const rows=Array.isArray(result)?result:result?.data;
      if(!Array.isArray(rows))throw Error('Advertiser directory unavailable');
      return rows;
    }).catch(e=>{if(auth===entry)auth=null;throw e;});
    auth=entry;
    return entry.pending;
  }
  async function config(query){
    if(!query.name)return null;
    const result=await call('ad_campaign_report',{
      report_date:query.start+' - '+query.end,profile_ids:[Number(query.profile)],ads_type:[['sp']],
      search_type:'campaign_name',search_text:query.name,page:1,length:100,sort_field:'spends',sort_type:'desc'
    });
    if(!Array.isArray(result?.data))throw Error('Campaign report unavailable');
    const row=result.data.find(r=>sameCampaign(r,query));
    return row?campaignConfig(row):null;
  }
  async function terms(query,end){
    const combined=new Map();
    for(let day=Date.parse(query.start);day<=Date.parse(end);day+=30*dayMs){
      const range=date(day)+' - '+date(Math.min(day+29*dayMs,Date.parse(end)));
      let count=0;
      const seen=new Set();
      for(let page=1;page<=8;page++){
        const result=await call('ad_campaign_search_term_report',{
          profile_ids:[Number(query.profile)],campaign_id:query.campaign,report_date:range,
          sponsored_type:['sp'],page,length:200,sort_field:'spends',sort_type:'desc'
        });
        if(!Array.isArray(result?.data))throw Error('Search report unavailable');
        const rows=result.data.filter(r=>r.profile_id!=null);
        const expected=num(result.recordsFiltered);
        count+=rows.length;
        for(const raw of rows){
          if(!sameCampaign(raw,query))throw Error('Search report scope mismatch');
          const row=term(raw);
          if(!row)continue;
          const key=JSON.stringify([row.group,row.keyword||id(raw.target_id),row.source,row.match,row.targetText,row.query]);
          const record=JSON.stringify([key,raw.record_id??null]);
          if(seen.has(record))throw Error('Search report contains repeated records');
          seen.add(record);
          const current=combined.get(key);
          if(!current){combined.set(key,row);continue;}
          for(const metric of ['spend','sales','orders','clicks'])
            current[metric]=current[metric]!=null&&row[metric]!=null?current[metric]+row[metric]:null;
        }
        if(expected!=null?count>=expected:rows.length<200)break;
        if(!rows.length||page===8)throw Error('Search report exceeds the bounded page limit');
      }
    }
    return [...combined.values()];
  }
  function hours(query,reportDate){
    const key=[query.profile,query.campaign,reportDate].join('|');
    return cached(hoursCache,key,async()=>{
      const result=await call('get_sp_campaign_hour_data',{campaign_id:Number(query.campaign),report_date:reportDate});
      if(String(result?.code??'0')!=='0'||!Array.isArray(result?.data)||result.next_token||
        result.total!=null&&Number(result.total)>result.data.length)throw Error('Campaign hours unavailable');
      const rows=[],seen=new Set();
      for(const row of result.data){
        const hour=num(row.hour),orders=num(row.orders);
        if(!sameCampaign(row,query)||row.report_date!==reportDate||!Number.isInteger(hour)||hour>23||orders==null||seen.has(hour))
          throw Error('Campaign hours scope or metric mismatch');
        seen.add(hour);rows.push({hour,orders});
      }
      return {date:reportDate,rows};
    },140,10*60*1000);
  }
  async function details(query){
    const cutoff=matureThrough(now()),end=query.end<cutoff?query.end:cutoff;
    const [cfg,primary,peer]=await Promise.allSettled([
      config(query),terms(query,end),query.peer?terms({...query,campaign:query.peer},end):[]
    ]);
    const settings=cfg.status==='fulfilled'?cfg.value:null;
    const eventDate=settings?.event?.date;
    const latest=Math.min(Date.parse(end),eventDate&&eventDate>=query.start&&eventDate<=query.end?Date.parse(eventDate)-dayMs:Infinity);
    // A recent alert may need a baseline before the selected report interval. Label the sampled dates in the UI.
    const first=Math.max(now()-59*dayMs,latest-6*dayMs);
    const dates=[];
    for(let time=latest;time>=Date.parse(date(first));time-=dayMs)dates.push(date(time));
    const hourDays=[],hourErrors=[];
    for(let index=0;index<dates.length;index+=2){
      const batch=dates.slice(index,index+2);
      const results=await Promise.allSettled(batch.map(reportDate=>hours(query,reportDate)));
      results.forEach((result,i)=>result.status==='fulfilled'?hourDays.push(result.value):hourErrors.push(batch[i]));
    }
    return {termsStart:query.start,termsEnd:end,config:settings,hourDays,hourErrors,
      terms:primary.status==='fulfilled'?primary.value:null,peerTerms:peer.status==='fulfilled'?peer.value:null};
  }
  return {
    async handle(req,url,send,master){
      if(url.pathname!=='/api/advertising/alert-evidence')return false;
      const respond=(status,body)=>{send(status,body);return true;};
      if(req.method!=='GET')return respond(405,{error:'预警依据仅供查询'});
      if(req.headers['sec-fetch-site']==='cross-site')return respond(403,{error:'需要系统同源访问'});
      try{
        if(demo||!business)throw error(503,'当前数据源未接入领星预警依据');
        const query=Object.fromEntries(url.searchParams);
        if(!['sid','profile','campaign'].every(key=>id(query[key]))||
          query.peer&&(!id(query.peer)||query.peer===query.campaign)||!query.name?.trim()||query.name.length>500||
          !isDate(query.start)||!isDate(query.end)||query.start>query.end||Date.parse(query.end)-Date.parse(query.start)>90*dayMs)
          throw error(400,'请选择当前报表中的 SP 活动与有效日期');
        if(!master.shops?.some(row=>String(row.sid)===query.sid)||
          !(await accounts()).some(row=>String(row.sid)===query.sid&&id(row.profile_id)===query.profile))
          throw error(403,'广告账户与当前店铺不匹配');
        const key=JSON.stringify(['sid','profile','campaign','name','peer','start','end'].map(field=>query[field]??''));
        const report=await cached(evidenceCache,key,()=>details(query),30,2*60*1000);
        if(report.hourErrors.length||report.terms==null||report.peerTerms==null||!report.config)evidenceCache.delete(key);
        return respond(200,report);
      }catch(e){return respond(e.status||502,{error:e.status?e.message:'领星预警依据暂不可用'});}
    }
  };
}
