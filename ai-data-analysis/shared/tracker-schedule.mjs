import {publicTrackerDiagnosis} from '../tracker-intelligence.mjs';

export const scheduledTrackerLinks=(schedule,excludedBoard)=>Object.entries(schedule?.boards??{})
  .flatMap(([board,links])=>board!==excludedBoard&&Array.isArray(links)?links:[]);

const minute=60_000,day=24*60*minute,beijing=8*60*minute;
const retryDelay=10*minute;

export function trackerWindows(now){
  const midnight=Math.floor((now+beijing)/day)*day-beijing;
  const first=midnight+330*minute,second=midnight+990*minute;
  if(now<first)return {latest:second-day,next:first};
  return now<second?{latest:first,next:second}:{latest:second,next:first+day};
}

const date=t=>t?new Date(t).toISOString():null;
const jobKey=({sid,sku,asin,range,from,to})=>JSON.stringify([sid,sku,asin,range,from,to]);
const learningKey=({sid,sku,asin})=>JSON.stringify([sid,sku,asin]);
const automatic=(query,now)=>query.range!=='custom'||query.to>=new Date(now).toISOString().slice(0,10);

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
        jobs[key]??=current.jobs[key]||current.archive?.[key]||{query,next:trackerWindows(now()).next};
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
        try{report=await collect(job.query);}
        catch(e){error=e.message||'领星取数失败';candidates=e.candidates;}
        const result={...job,lastAttempt:started,error,candidates,
          next:error?now()+retryDelay:trackerWindows(started).next};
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
