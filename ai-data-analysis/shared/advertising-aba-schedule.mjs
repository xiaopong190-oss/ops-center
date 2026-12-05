import {abaCountry,abaDate,abaKeyword,abaWeekFromStart,fullAbaWeek,xiyouMarketSites} from './advertising-aba-keywords.mjs';
import {xiyouAbaTool} from './xiyou-market-mcp.mjs';

const day=86_400_000,retry=6*60*60_000,maxRange=91*day;
const stateFile='advertising-aba-schedule.json';
const timeZones={US:'America/Los_Angeles',CA:'America/Toronto',MX:'America/Mexico_City',BR:'America/Sao_Paulo',
  UK:'Europe/London',DE:'Europe/Berlin',FR:'Europe/Paris',IT:'Europe/Rome',ES:'Europe/Madrid',JP:'Asia/Tokyo',
  AU:'Australia/Sydney',AE:'Asia/Dubai',SA:'Asia/Riyadh'};
const wallDays=new Map(Object.entries(timeZones).map(([site,timeZone])=>[site,new Intl.DateTimeFormat('sv-SE',{timeZone})]));
const date=ms=>new Date(ms).toISOString().slice(0,10);
const iso=ms=>new Date(ms).toISOString();
const back=week=>abaWeekFromStart(date(Date.parse(week.start)-7*day));
const marketSource={provider:'西柚洞察',tool:xiyouAbaTool};

export function recentAbaWeek(country,now){
  const today=wallDays.get(country)?.format(now);
  return today?fullAbaWeek('0000-01-01',date(Date.parse(today)-day)):null;
}

export function createAbaSchedule({store,read,write,now=Date.now}){
  let state={version:1,sites:{}},initializing,writes=Promise.resolve(),running;
  const inFlight=new Map();
  function initialize(){
    return initializing??=read(stateFile).then(saved=>{
      if(saved?.version!==1||!saved.sites||typeof saved.sites!=='object'||Array.isArray(saved.sites))throw Error('ABA 同步状态文件无效');
      state=saved;
    }).catch(error=>{if(error.code!=='ENOENT'){initializing=null;throw error;}});
  }
  function change(country,modify){
    const job=writes.catch(()=>{}).then(async()=>{
      await initialize();
      const next={...state,sites:{...state.sites,[country]:modify(state.sites[country]??{keywords:[],manual:{}})}};
      await write(stateFile,next);state=next;
    });
    writes=job;
    return job;
  }
  function recordStatus(previous,attempt,week,error,savedAt){
    return {week,lastAttempt:attempt,lastSuccess:savedAt??previous?.lastSuccess??null,
      lastSuccessWeek:savedAt?week:previous?.lastSuccessWeek??null,error};
  }
  async function syncWeek(country,week,queries,refresh){
    const key=JSON.stringify([country,week.start,[...queries].sort(),refresh]);
    if(inFlight.has(key))return inFlight.get(key);
    const task=(async()=>{
      let synced=0,returned=0,error='';
      for(let start=0;start<queries.length;start+=100){
        const batch=queries.slice(start,start+100);
        try{
          const result=await store({country,period:week,keywords:batch,refresh});
          synced+=result.storage.syncedCount;
          const count=refresh?result.storage.syncedCount:result.records.length;
          returned+=count;
          if(result.syncError)error=result.syncError;
        }catch(e){error=e.message==='本机 ABA 关键词库写入失败'?e.message:'本机 ABA 关键词库读取失败';}
      }
      if(returned<queries.length)error=[error,`${queries.length-returned} 个关键词未取得本周记录`].filter(Boolean).join('。');
      return {synced,error};
    })();
    inFlight.set(key,task);
    try{return await task;}finally{if(inFlight.get(key)===task)inFlight.delete(key);}
  }
  async function manual(country,week,query){
    await change(country,current=>({...current,keywords:[...new Set([...current.keywords,query])]}));
    const at=iso(now()),result=await syncWeek(country,week,[query],true);
    await change(country,current=>({...current,manual:{...current.manual,[week.start]:{...current.manual[week.start],
      [query]:recordStatus(current.manual[week.start]?.[query],at,week,result.error,result.error?null:iso(now()))}}}));
    return {week,...result};
  }
  async function run(){
    await initialize();
    const sites=await store.knownKeywords();
    for(const [country,job] of Object.entries(state.sites)){
      if(!xiyouMarketSites.has(country)||!job.keywords?.length)continue;
      if(!sites.has(country))sites.set(country,new Set());
      for(const word of job.keywords)sites.get(country).add(word);
    }
    for(const [country,keywords] of sites){
      if(!keywords.size)continue;
      const at=now(),week=recentAbaWeek(country,at),previous=state.sites[country]?.auto;
      if(previous?.week.start===week.start&&previous.error&&at-Date.parse(previous.lastAttempt)<retry)continue;
      let existing,missing,result;
      try{
        existing=await store.readWeek(country,week);
        missing=[...keywords].filter(query=>!existing.has(query));
        if(!missing.length&&previous?.week.start===week.start&&!previous.error)continue;
        result=missing.length?await syncWeek(country,week,missing,false):{synced:0,error:''};
      }catch{result={synced:0,error:'本机 ABA 关键词库读取失败'};}
      const savedAt=result.error?null:missing?.length?iso(now()):[...keywords].map(query=>existing.get(query).retrievedAt).sort().at(-1);
      await change(country,current=>({...current,auto:recordStatus(current.auto,iso(at),week,result.error,savedAt)}));
    }
  }
  function tick(){
    return running??=run().finally(()=>{running=null;});
  }
  async function evidence(country,query,start,end){
    await initialize();
    const latest=recentAbaWeek(country,now());
    const requested=query?fullAbaWeek(start,end<latest.end?end:latest.end):null;
    const site=state.sites[country];
    let record=null,period=null;
    if(requested){
      for(let week=requested;week.start>=start;week=back(week)){
        record=(await store.readWeek(country,week)).get(query);
        if(record){period=week;break;}
      }
    }
    return {country,keyword:query,source:marketSource,latest,requested,period,record:record??null,
      weekly:site?.auto??null,manual:requested?site?.manual?.[requested.start]?.[query]??null:null};
  }
  return {tick,async handle(req,url,send,master){
    if(url.pathname!=='/api/advertising/aba')return false;
    const reply=(status,body)=>{send(status,body);return true;};
    if(req.headers['sec-fetch-site']==='cross-site')return reply(403,{error:'需要系统同源访问'});
    if(!['GET','POST'].includes(req.method))return reply(405,{error:'需要 GET 或 POST'});
    try{
      let args=Object.fromEntries(url.searchParams);
      if(req.method==='POST'){
        if(!req.headers['content-type']?.startsWith('application/json'))return reply(403,{error:'需要同源 JSON 请求'});
        let size=0;const chunks=[];
        for await(const chunk of req){size+=chunk.length;if(size>8192)return reply(413,{error:'请求过长'});chunks.push(chunk);}
        try{args=JSON.parse(Buffer.concat(chunks).toString());}catch{return reply(400,{error:'JSON 无效'});}
      }
      const sid=String(args?.sid??''),shop=master.shops?.find(row=>String(row.sid)===sid);
      const country=abaCountry(shop?.site??shop?.country),keyword=abaKeyword(args?.keyword);
      if(!shop||!xiyouMarketSites.has(country))return reply(400,{error:'当前店铺站点未接入西柚 ABA 周报'});
      if(req.method==='POST'){
        if(!keyword||args.keyword.length>500)return reply(400,{error:'请选择要同步的关键词'});
        const latest=recentAbaWeek(country,now()),week=args.week?abaWeekFromStart(args.week):latest;
        if(!week||week.start>latest.start)return reply(400,{error:'请选择已结束的周日到周六报告周'});
        return reply(200,await manual(country,week,keyword));
      }
      if(keyword&&(!abaDate(args.start)||!abaDate(args.end)||args.start>args.end||Date.parse(args.end)-Date.parse(args.start)>maxRange))
        return reply(400,{error:'请核对所选投放报表日期'});
      return reply(200,await evidence(country,keyword,args.start,args.end));
    }catch{return reply(502,{error:'本机 ABA 数据或同步状态读取失败'});}
  }};
}
