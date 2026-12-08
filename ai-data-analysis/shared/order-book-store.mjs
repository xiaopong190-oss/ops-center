import {readFile,writeFile,mkdir,rename,readdir,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

export function validateOrderBook(book){
  if(book?.version!==1||!Array.isArray(book.orders))throw Error('监测记录格式异常');
  const seen=new Set();
  for(const r of book.orders){
    const key=r.sid+':'+r.orderId;
    if(!/^\d+$/.test(String(r.sid))||!/^\d{3}-\d{7}-\d{7}$/.test(r.orderId)||!r.provider?.trim()||!/^\d{1,6}(\.\d{1,2})?$/.test(r.amount)||!Number.isFinite(Date.parse(r.expiresAt))||seen.has(key))throw Error('监测记录身份、费用、期限或唯一性异常');
    seen.add(key);
  }
  return book;
}
export function orderBookStore(directory){
  const file=join(directory,'service-orders.json'),backups=join(directory,'order-backups');
  const decode=raw=>validateOrderBook(JSON.parse(raw));
  async function backup(raw){
    await mkdir(backups,{recursive:true,mode:0o700});
    const name=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+'.json';
    await writeFile(join(backups,name),raw,{mode:0o600,flag:'wx',flush:true});
    const files=(await readdir(backups)).filter(n=>/^\d{4}-.*\.json$/.test(n)).sort();
    for(const old of files.slice(0,-30))await unlink(join(backups,old));
    return join(backups,name);
  }
  return {
    async read(){return decode(await readFile(file,'utf8'));},
    async save(book){
      validateOrderBook(book);await mkdir(directory,{recursive:true,mode:0o700});
      try{const raw=await readFile(file,'utf8');decode(raw);await backup(raw);}catch(e){if(e.code!=='ENOENT')throw e;}
      const tmp=join(directory,randomUUID()+'.tmp');
      try{await writeFile(tmp,JSON.stringify(book),{mode:0o600,flag:'wx',flush:true});await rename(tmp,file);}
      finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    },
    async restore(path){
      if(resolve(path)===resolve(file))throw Error('请选择备份文件');
      const raw=await readFile(path,'utf8'),book=decode(raw);
      await mkdir(directory,{recursive:true,mode:0o700});
      try{await backup(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
      const tmp=join(directory,randomUUID()+'.tmp');
      await writeFile(tmp,JSON.stringify(book),{mode:0o600,flag:'wx',flush:true});await rename(tmp,file);
      return book;
    }
  };
}
