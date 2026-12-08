import {open,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

export async function claimAdvertisingDispatch(path){
  try{
    const marker=await open(path+'.dispatch','wx',0o600);
    await marker.close();
    return true;
  }catch(error){if(error.code!=='EEXIST')throw error;return false;}
}

export function createAdvertisingOutbox(root,{now,process,canReconcile}){
  let running=false;
  const readbackAfter=new Map();
  const list=path=>readdir(path,{withFileTypes:true}).catch(error=>{
    if(error.code==='ENOENT')return [];throw error;
  });
  return async function tick(master){
    if(running||!master?.shops?.length)return;
    running=true;
    try{
      const queued=[],waiting=[];
      for(const folder of (await list(root)).filter(item=>item.isDirectory())){
        const directory=join(root,folder.name);
        for(const entry of (await list(directory)).filter(item=>item.isFile()&&/^[a-f\d-]{36}\.json$/.test(item.name))){
          let record;
          try{record=JSON.parse(await readFile(join(directory,entry.name),'utf8'));}
          catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)continue;throw error;}
          if(!record?.target||record.id+'.json'!==entry.name)continue;
          if(record.status==='queued'&&!(Date.parse(record.nextAttemptAt)>now()))queued.push(record);
          else if(canReconcile(record)&&!(readbackAfter.get(record.id)>now()))waiting.push(record);
        }
      }
      for(const record of queued.sort((a,b)=>a.confirmedAt.localeCompare(b.confirmedAt)).slice(0,12))
        await process(master,record).catch(error=>{if(error.status!==409)console.error('广告本地同步记录暂不可处理',error.code||error.status||'unexpected');});
      for(const record of waiting.slice(0,12)){
        readbackAfter.set(record.id,now()+60_000);
        await process(master,record).catch(error=>{if(error.status!==409)console.error('广告同步回读暂不可用',error.code||error.status||'unexpected');});
      }
      for(const [id,after] of readbackAfter)if(after<=now())readbackAfter.delete(id);
    }finally{running=false;}
  };
}
