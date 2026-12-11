import {publicTrackerDiagnosis} from '../tracker-intelligence.mjs';

export const scheduledTrackerLinks=(schedule,excludedBoard)=>Object.entries(schedule?.boards??{})
  .flatMap(([board,links])=>board!==excludedBoard&&Array.isArray(links)?links:[]);

const minute=60_000,day=24*60*minute,beijing=8*60*minute;
const retryDelay=10*minute;
const trackedMarkets={WSC01:{asin:'B0HHNCKGZW',market:'UK',timeZone:'Europe/London'},
  FB100:{asin:'B0GH78L65N',market:'US',timeZone:'America/Los_Angeles'}};

export function trackerMarket(link,shop){
  const plan=trackedMarkets[link.sku];
  return plan?.asin===link.asin&&plan.market===String(shop?.site??'').toUpperCase()?plan.market:null;
}

export function trackerMarketDay(time,market){
  const plan=Object.values(trackedMarkets).find(entry=>entry.market===market);
  if(!plan)return null;
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:plan.timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
  const parts=Object.fromEntries(formatter.formatToParts(time).map(({type,value})=>[type,value]));
  return new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day))-day).toISOString().slice(0,10);
}

export function trackerDailyWindow(now){
  const boundary=Math.floor((now+beijing)/day)*day-beijing+990*minute;
  return now<boundary?{latest:boundary-day,next:boundary}:{latest:boundary,next:boundary+day};
}

export function trackerWindows(now){
  const midnight=Math.floor((now+beijing)/day)*day-beijing;
  const first=midnight+330*minute,second=midnight+990*minute;
  if(now<first)return {latest:second-day,next:first};
  return now<second?{latest:first,next:second}:{latest:second,next:first+day};
}

const date=t=>t?new Date(t).toISOString():null;
const jobKey=({sid,sku,asin,range,from,to,marketDaily})=>JSON.stringify(marketDaily?[sid,sku,asin,marketDaily,'daily']:[sid,sku,asin,range,from,to]);
const learningKey=({sid,sku,asin})=>JSON.stringify([sid,sku,asin]);
const automatic=(query,now)=>Boolean(query.marketDaily)||query.range!=='custom'||query.to>=new Date(now).toISOString().slice(0,10);

export function createTrackerSchedule({load,save,collect,summarize,enrich,now=Date.now}){
  let state={boards:{},jobs:{},learning:{}},writes=Promise.resolve(),running,analyzing,ready;
  const active=new Set();
  function loadState(){
    return ready??=Promise.resolve().then(load).then(saved=>{if(saved)state=saved;}).catch(error=>{ready=null;throw error;});
  }
  function change(apply){
    const work=writes.catch(()=>{}).then(async()=>{
      await loadState();
      const next=apply(state);
      if(next!==state){await save(next);state=next;}
    });
    writes=work;
    return work;
  }
  async function configure(board,links,exclusive=false){
    await change(current=>{
      if((!exclusive||Object.keys(current.boards).every(key=>key===board))&&JSON.stringify(current.boards[board]??[])===JSON.stringify(links))return current;
      const boards={...(exclusive?{}:current.boards),[board]:links},jobs={},learning=exclusive?{...current.learning}:{};
      if(!links.length)delete boards[board];
      for(const list of Object.values(boards))for(const query of list){
        const key=jobKey(query);
        jobs[key]??=current.jobs[key]||current.archive?.[key]||{query,
          next:query.marketDaily?trackerDailyWindow(now()).latest:trackerWindows(now()).next};
        const product=learningKey(query);
        if(current.learning?.[product])learning[product]=current.learning[product];
      }
      const archive={...current.archive};
      if(exclusive)for(const [key,job] of Object.entries(current.jobs))if(!jobs[key])archive[key]=job;
      return {...current,boards,jobs,learning,...(Object.keys(archive).length?{archive}:{})};
    });
    return links.map(({id,since,...query})=>{
      const key=jobKey(query),job=state.jobs[key],enabled=automatic(query,now());
      if(!job)return {id};
      const next=date(enabled?job.next:null);
      return {id,next,running:active.has(key),lastAttempt:date(job.lastAttempt),
        ...(job.query.marketDaily?{market:job.query.marketDaily,closedThrough:job.report?.closedThrough??null}:{}),
        error:job.error||'',candidates:job.candidates,report:Date.parse(job.report?.syncedAt)>(Date.parse(since)||0)?job.report:null,
        diagnosis:publicTrackerDiagnosis(job.diagnosis)};
    });
  }
  async function run(){
    await loadState();
    for(const [key,job] of Object.entries(state.jobs)){
      const started=now();
      if(!/^[A-Z0-9]{10}$/.test(job.query.asin)||state.jobs[key]!==job||!automatic(job.query,started)||job.next>started)continue;
      active.add(key);
      try{
        let report,candidates,error='';
        const cadence=job.query.marketDaily?trackerDailyWindow(started):trackerWindows(started);
        const marketDay=job.query.marketDaily&&trackerMarketDay(cadence.latest,job.query.marketDaily);
        try{report=await collect(marketDay?{...job.query,range:'4w',to:marketDay,from:undefined}:job.query,job.report);}
        catch(e){error=e.message||'领星取数失败';candidates=e.candidates;}
        const result={...job,lastAttempt:started,error,candidates,
          next:error?now()+retryDelay:cadence.next};
        if(!error)result.report=report;
        try{
          await change(current=>current.jobs[key]===job?{...current,jobs:{...current.jobs,[key]:result}}:current);
        }catch{
          if(state.jobs[key]===job)state={...state,jobs:{...state.jobs,[key]:{...job,lastAttempt:started,
            error:'更新结果保存失败',next:now()+retryDelay}}};
        }
      }finally{active.delete(key);}
    }
  }
  function tick(){
    running??=run().finally(()=>{running=null;});
    return running;
  }
  async function runAnalysis(){
    await loadState();
    if(!summarize)return;
    for(const key of Object.keys(state.jobs)){
      const job=state.jobs[key];
      if(!job?.report)continue;
      let diagnosis=job.diagnosis;
      if(diagnosis?.sourceSyncedAt!==job.report.syncedAt){
        const product=learningKey(job.query),learned=state.learning?.[product];
        diagnosis=summarize(job.report,{...diagnosis,...learned},date(now()));
        await change(current=>current.jobs[key]?.report===job.report?
          {...current,jobs:{...current.jobs,[key]:{...current.jobs[key],diagnosis}},
            learning:{...current.learning,[product]:{evolution:diagnosis.evolution,cycles:diagnosis.cycles}}}:current);
      }
      if(!enrich||diagnosis.model.status!=='queued'||state.jobs[key]?.diagnosis!==diagnosis)continue;
      const model=await enrich(job.report);
      await change(current=>current.jobs[key]?.diagnosis===diagnosis&&current.jobs[key].report===job.report?
        {...current,jobs:{...current.jobs,[key]:{...current.jobs[key],diagnosis:{...diagnosis,model}}}}:current);
    }
  }
  function analyze(){
    analyzing??=runAnalysis().finally(()=>{analyzing=null;});
    return analyzing;
  }
  return {configure,tick,analyze};
}
