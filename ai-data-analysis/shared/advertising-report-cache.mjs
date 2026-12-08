import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {advertisingShop,readAdvertising} from './advertising-report.mjs';

export const advertisingRefreshInterval=15*60_000;
const retryInterval=60_000;
const day=86_400_000;
const maxTracked=4;
const dataSource='领星 MCP 广告报表';
function failure(error){
  if(/超时|timeout|timed out|aborted/i.test(error.message))return '领星报表请求超时';
  if(/限流|429|rate.?limit/i.test(error.message))return '领星报表请求被限流';
  if(/分页|账户|报表未返回明细|全局数据连接/.test(error.message)&&error.message.length<60)return error.message;
  return '领星广告报表暂不可用，请检查本机数据连接';
}

export function createAdvertisingReports({directory,client,now=Date.now,read=readAdvertising}){
  const folder=join(directory,'advertising-reports');
  const inflight=new Map();
  const tracked=new Map();
  let refreshing=false;
  const age=time=>now()-Date.parse(time);
  const iso=()=>new Date(now()).toISOString();

  async function get(master,scope,{force=false,background=false}={}){
    const shop=advertisingShop(master,scope);
    if(master.mode==='demo')return read(master,client,scope,now);
    const key=createHash('sha256').update(JSON.stringify([scope.sid,scope.start,scope.end,scope.basis,shop.currency])).digest('hex');
    if(!background&&Date.parse(scope.end)>=now()-2*day){
      tracked.delete(key);
      tracked.set(key,{scope:{sid:scope.sid,start:scope.start,end:scope.end,basis:scope.basis},seenAt:now()});
      if(tracked.size>maxTracked)tracked.delete(tracked.keys().next().value);
    }
    if(inflight.has(key))return inflight.get(key);
    const work=load(master,scope,key,force);
    inflight.set(key,work);
    try{return await work;}finally{inflight.delete(key);}
  }

  async function load(master,scope,key,force){
    const file=join(folder,key+'.json');
    let saved;
    try{saved=JSON.parse(await readFile(file,'utf8'));}
    catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
    const previous=saved?.report;
    const result=(report,log,fromCache)=>({...report,sync:{source:dataSource,fromCache,lastAttemptAt:log?.lastAttemptAt,
      lastSuccessAt:report.retrievedAt,stale:age(report.retrievedAt)>=advertisingRefreshInterval,error:log?.error||''}});
    if(previous&&!force&&age(previous.retrievedAt??saved.lastAttemptAt)<advertisingRefreshInterval)return result(previous,saved,true);
    if(saved?.error&&!force&&age(saved.lastAttemptAt)<retryInterval){
      if(previous)return result(previous,saved,true);
      throw Object.assign(Error(saved.error),{status:502});
    }

    const lastAttemptAt=iso();
    const save=async value=>{
      await mkdir(folder,{recursive:true,mode:0o700});
      const temp=join(folder,randomUUID()+'.tmp');
      await writeFile(temp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
      await rename(temp,file);
    };
    let report;
    try{report=await read(master,client,scope,now);}
    catch(error){
      const log={report:previous,lastAttemptAt,error:failure(error)};
      await save(log);
      if(previous)return result(previous,log,true);
      throw Object.assign(Error(log.error),{status:502});
    }
    // An explicit unlink revokes access to the previous cached rows for this scope.
    const log={lastAttemptAt,report};
    await save(log);
    return result(report,log,false);
  }
  async function refreshRecent(master){
    if(refreshing||!master?.shops?.length)return;
    refreshing=true;
    try{
      for(const [key,entry] of [...tracked].reverse()){
        if(now()-entry.seenAt>=day||Date.parse(entry.scope.end)<now()-2*day){tracked.delete(key);continue;}
        await get(master,entry.scope,{background:true}).catch(()=>{});
      }
    }finally{refreshing=false;}
  }
  return {get,refreshRecent};
}
