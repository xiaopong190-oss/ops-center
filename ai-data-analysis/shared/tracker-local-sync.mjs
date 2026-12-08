import {DatabaseSync} from 'node:sqlite';
import {trackerDocuments} from './tracker-documents.mjs';
import {trackerOperatorDocs,trackerCloudSchema} from './tracker-cloud-operations.mjs';
// The computer pulls operator edits outward through the existing private D1 API.
// No inbound port, Lingxing credentials or Lingxing write API is exposed to the browser.
export function trackerLocalSync({filename,query,now=()=>new Date().toISOString()}){
  const db=new DatabaseSync(filename);db.exec('PRAGMA busy_timeout=5000');
  const store=trackerDocuments(db);
  const checkpoint=db.prepare("SELECT payload FROM snapshots WHERE name='tracker-cloud-receipt'");
  const save=db.prepare("INSERT OR REPLACE INTO snapshots(name,payload) VALUES('tracker-cloud-receipt',?)");
  let busy=false,lastPublished;
  async function tick(){
    if(busy)return;busy=true;
    try{
      const prior=JSON.parse(checkpoint.get()?.payload||'{"seq":0}');
      // Recover an acknowledgement lost after SQLite committed successfully.
      await query('UPDATE ai_tracker_edits SET applied_at=COALESCE(applied_at,?),error=NULL WHERE seq<=?',[now(),prior.seq]);
      const rows=await query('SELECT * FROM ai_tracker_edits WHERE seq>? ORDER BY seq LIMIT 100',[prior.seq]);
      let seq=prior.seq;
      const workspace=JSON.parse(db.prepare("SELECT payload FROM snapshots WHERE name='workspace'").get()?.payload||'{}');
      const shops=new Set([...(workspace.meta?.shops||[]).map(row=>String(row.sid)),...db.prepare("SELECT DISTINCT sid FROM workspace_facts WHERE kind IN ('products','rows')").all().map(row=>row.sid)]);
      for(const row of rows){
        try{store.mutate({op:row.op,path:row.path,value:JSON.parse(row.payload)},shops);}
        catch{await query('UPDATE ai_tracker_edits SET error=? WHERE seq=?',['本机保存失败，请检查记录归属或本机存储',row.seq]);throw Error('本机保存失败，后续记录尚未执行');}
        seq=row.seq;save.run(JSON.stringify({seq}));
        await query('UPDATE ai_tracker_edits SET applied_at=?,error=NULL WHERE seq=?',[now(),seq]);
      }
      const docs=trackerOperatorDocs(store.list());
      const payload=JSON.stringify(docs),signature=JSON.stringify([seq,payload]);
      if(signature!==lastPublished){
        await query('INSERT INTO ai_tracker_local_seed(slot,seq,payload,saved_at) VALUES(1,?,?,?) ON CONFLICT(slot) DO UPDATE SET seq=excluded.seq,payload=excluded.payload,saved_at=excluded.saved_at WHERE excluded.seq>=ai_tracker_local_seed.seq',[seq,payload,now()]);
        lastPublished=signature;
      }
      return {seq,documents:Object.keys(docs).length};
    }finally{busy=false;}
  }
  return {tick,close:()=>db.close(),schema:trackerCloudSchema};
}
