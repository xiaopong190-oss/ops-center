import {validAsin,validSid,validSku} from '../product-scope.mjs';

const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const safe=(_key,value)=>{
  if(['__proto__','prototype','constructor'].includes(_key))throw Error('登记字段无效');
  return value;
};
const pathPattern=/^(links|ships|perf)\/[a-z0-9_-]{1,160}$/i;
const identity=link=>JSON.stringify([link.sid,link.asin,link.sku]);
const validLink=link=>validSid(link.sid)&&validAsin(link.asin)&&validSku(link.sku);
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

export function trackerSelection(value){
  const {range,from,to}=value??{};
  if(['4w','12w','all'].includes(range))return {range};
  if(range==='custom'&&validDate(from)&&validDate(to)&&from<=to&&Date.parse(to)-Date.parse(from)<=91*86_400_000)
    return {range,from,to};
  return null;
}

export function trackerSnapshot(link){
  const report=link?.lingxingUpdate;
  return report&&report.scope===identity(link)&&report.metrics?.asin===link.asin&&Number.isFinite(Date.parse(report.syncedAt))
    ?report:null;
}
function merge(base,patch){
  const result={...base};
  for(const [key,value] of Object.entries(patch))result[key]=key!=='lingxingUpdate'&&plain(value)&&plain(base[key])?merge(base[key],value):value;
  return result;
}

// Store operator documents separately from the periodically replaced warehouse facts.
export function trackerDocuments(db){
  db.exec('CREATE TABLE IF NOT EXISTS tracker_documents(path TEXT PRIMARY KEY, payload TEXT, seeded INTEGER NOT NULL DEFAULT 0)');
  const all=db.prepare('SELECT path,payload,seeded FROM tracker_documents');
  const find=db.prepare('SELECT payload,seeded FROM tracker_documents WHERE path=?');
  const findProduct=db.prepare(`SELECT payload FROM tracker_documents WHERE path LIKE 'links/%'
    AND json_extract(payload,'$.sid')=? AND json_extract(payload,'$.asin')=? AND json_extract(payload,'$.sku')=? LIMIT 1`);
  const put=db.prepare('INSERT OR REPLACE INTO tracker_documents(path,payload,seeded) VALUES(?,?,?)');
  const insert=db.prepare('INSERT OR IGNORE INTO tracker_documents(path,payload,seeded) VALUES(?,?,1)');
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const value=fn();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}
  }
  function seed(schedule){
    transaction(()=>{
      if(find.get('@initialized'))return;
      for(const links of Object.values(schedule?.boards??{}))for(const link of links){
        if(!validLink(link)||!pathPattern.test('links/'+link.id))continue;
        const {sid,sku,asin}=link;
        insert.run('links/'+link.id,JSON.stringify({sid,sku,asin,byAsin:sku===asin}));
      }
      insert.run('@initialized',null);
    });
  }
  function list(shops){
    const entries=all.all().filter(row=>row.payload).map(row=>[row.path,JSON.parse(row.payload)]);
    if(!shops)return Object.fromEntries(entries);
    const parents=new Set(entries.filter(([path,doc])=>path.startsWith('links/')&&shops.has(doc.sid)).map(([path])=>path));
    return Object.fromEntries(entries.filter(([path,doc])=>parents.has(path)||!path.startsWith('links/')&&parents.has('links/'+doc.linkId)));
  }
  function mutate(input,shops){
    return transaction(()=>{
      const requests=input.op==='migrate'?Object.entries(input.docs??{}).sort(([a],[b])=>a.localeCompare(b)).map(([path,value])=>({op:'migrate',path,value})):[input];
      const registered=new Map(Object.entries(list()).filter(([path])=>path.startsWith('links/')));
      for(const {path,op,value} of requests){
        if(!pathPattern.test(path)||!['set','update','delete','migrate'].includes(op))throw Error('登记操作无效');
        const old=find.get(path),previous=old?.payload&&JSON.parse(old.payload);
        if(op==='migrate'&&old&&!old.seeded)continue;
        if(op==='delete'){
          if(path.startsWith('links/')){
            for(const row of all.all())if(row.payload&&!row.path.startsWith('links/')&&JSON.parse(row.payload).linkId===path.slice(6))put.run(row.path,null,0);
          }
          registered.delete(path);
          put.run(path,null,0);continue;
        }
        if(!plain(value)||op==='update'&&!previous)throw Error('共享记录不存在或格式有误');
        const next=merge(previous||{},value);
        if(path.startsWith('links/')){
          if(!validLink(next)||!shops.has(next.sid)){if(op==='migrate')continue;throw Error('请选择有效店铺和 ASIN');}
          if(previous&&op==='migrate'&&identity(previous)!==identity(next))throw Error('旧记录和共享名单冲突');
          if((!previous||identity(previous)!==identity(next))&&[...registered].some(([other,link])=>other!==path&&identity(link)===identity(next))){
            if(op==='migrate')continue;
            throw Error('该店铺、ASIN 和 SKU 已登记');
          }
          const incoming=trackerSnapshot(next),current=previous&&trackerSnapshot(previous);
          if(value.lingxingUpdate&&!incoming){
            if(op!=='migrate')throw Error('快照与跟踪款不匹配');
            delete next.lingxingUpdate;
          }else if(current&&incoming&&current.scope===incoming.scope&&Date.parse(current.syncedAt)>Date.parse(incoming.syncedAt)){
            next.lingxingUpdate=current;
          }
          registered.set(path,next);
        }else if(!find.get('links/'+next.linkId)?.payload){if(op==='migrate')continue;throw Error('跟踪链接已移除');}
        put.run(path,JSON.stringify(next),0);
      }
    });
  }
  function snapshotFor(sid,asin,sku){
    const match=findProduct.get(sid,asin,sku);
    return match?.payload?trackerSnapshot(JSON.parse(match.payload)):null;
  }
  return {seed,list,mutate,snapshotFor,initialized:()=>Boolean(find.get('@initialized'))};
}

export async function readTrackerMutation(req){
  if(req.headers['content-type']!=='application/json'||req.headers['sec-fetch-site']==='cross-site')throw Error('请从新品跟踪页登记');
  const parts=[];let size=0;
  for await(const part of req){size+=part.length;if(size>16*1024*1024)throw Error('登记内容过大');parts.push(part);}
  return JSON.parse(Buffer.concat(parts).toString(),safe);
}
