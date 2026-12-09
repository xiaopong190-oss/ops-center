import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {cloudTrackerRoute,trackerCloudSchema} from './tracker-cloud-operations.mjs';
import {trackerLocalSync} from './tracker-local-sync.mjs';
function fixture(){
  const sql=new DatabaseSync(':memory:');for(const ddl of trackerCloudSchema)sql.exec(ddl);
  sql.prepare('INSERT INTO ai_tracker_local_seed VALUES(1,0,?,?)').run('{}','2026-12-07T00:00:00Z');
  const statement=(s,args=[])=>({bind:(...a)=>statement(s,a),first:async()=>sql.prepare(s).get(...args)??null,all:async()=>({results:sql.prepare(s).all(...args)}),run:async()=>({meta:{changes:Number(sql.prepare(s).run(...args).changes)}})});
  const db={prepare:statement};
  const base={shops:[{sid:'8074'}],products:[{sid:'8074',asin:'B0FMRNZ9X6',sku:'SKU1'}],rows:[{sid:'8074',asin:'B0FMRNZ9X6',sku:'SKU1',sales:15.99}],performance:[]};
  const origin='https://existing.example';let number=0;
  const get=async(path='/api/tracker/documents')=>cloudTrackerRoute(new Request(origin+path),db,{base});
  const post=async(value,headers={})=>cloudTrackerRoute(new Request(origin+'/api/tracker/documents',{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify({id:'00000000-0000-4000-8000-'+String(++number).padStart(12,'0'),...value})}),db,{base});
  const register={op:'set',path:'links/operations',revision:0,value:{sid:'8074',asin:'B0FMRNZ9X6',sku:'B0FMRNZ9X6',byAsin:true,issue:'运营补填'}};
  return {sql,db,get,post,register,query:async(s,args=[])=>{const statement=sql.prepare(s);return /^SELECT/.test(s)?statement.all(...args):(statement.run(...args),[]);}};
}
test('online operator edits are durable, scoped, conflict checked and never modify source data',async()=>{
  const f=fixture();try{
    assert.equal((await f.post(f.register,{origin:'https://unrelated.example'})).status,403);
    assert.equal((await f.post({...f.register,value:{...f.register.value,lingxingUpdate:{profit:999}}})).status,400);
    const response=await f.post(f.register);assert.equal(response.status,200);
    const state=await response.json();assert.equal(state.sync.pending,1);assert.equal(state.docs['links/operations'].issue,'运营补填');
    assert.equal((await f.post({...f.register,path:'links/other'})).status,409);
    assert.equal((await f.post({...f.register,path:'links/other',revision:state.revision})).status,400);
    const cached=await (await f.get('/api/tracker/product?sid=8074&asin=B0FMRNZ9X6&sku=B0FMRNZ9X6&byAsin=1')).json();assert.equal(cached.rows[0].sales,15.99);
    assert.equal((await f.get('/api/tracker/product?sid=8080&asin=B0FMRNZ9X6&sku=B0FMRNZ9X6&byAsin=1')).status,404);
  }finally{f.sql.close();}
});
test('online edits arrive in local SQLite, survive restart, and acknowledgement can recover',async()=>{
  const f=fixture(),dir=await mkdtemp(join(tmpdir(),'tracker-sync-')),filename=join(dir,'local.sqlite');let sync;
  try{
    const local=new DatabaseSync(filename);local.exec("CREATE TABLE snapshots(name TEXT PRIMARY KEY,payload TEXT); CREATE TABLE workspace_facts(kind TEXT,sid TEXT); INSERT INTO workspace_facts VALUES('products','8074');");local.close();
    const first=await (await f.post(f.register)).json();
    const second=await f.post({op:'update',path:f.register.path,revision:first.revision,value:{content:{note:'不能写回领星的备注'},promo:{goal:'下次继续'}}});assert.equal(second.status,200);
    sync=trackerLocalSync({filename,query:f.query});await sync.tick();sync.close();sync=null;
    const after=await (await f.get()).json();assert.equal(after.sync.pending,0);assert.equal(after.docs[f.register.path].content.note,'不能写回领星的备注');
    const inspect=new DatabaseSync(filename);assert.equal(JSON.parse(inspect.prepare('SELECT payload FROM tracker_documents WHERE path=?').get(f.register.path).payload).promo.goal,'下次继续');inspect.close();
    f.sql.exec('UPDATE ai_tracker_edits SET applied_at=NULL');
    sync=trackerLocalSync({filename,query:f.query});await sync.tick();
    assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM ai_tracker_edits WHERE applied_at IS NULL').get().n,0);
  }finally{sync?.close();f.sql.close();await rm(dir,{recursive:true,force:true});}
});
test('a local storage failure remains pending and never reports a successful local save',async()=>{
  const f=fixture(),dir=await mkdtemp(join(tmpdir(),'tracker-sync-failure-')),filename=join(dir,'local.sqlite');let sync;
  try{
    await f.post(f.register);
    const local=new DatabaseSync(filename);local.exec("CREATE TABLE snapshots(name TEXT PRIMARY KEY,payload TEXT);CREATE TABLE workspace_facts(kind TEXT,sid TEXT);");local.close();
    sync=trackerLocalSync({filename,query:f.query});await assert.rejects(sync.tick(),/本机保存失败/);
    const state=await (await f.get()).json();assert.equal(state.sync.pending,1);assert.match(state.sync.error,/本机保存失败/);
    assert.equal(f.sql.prepare('SELECT applied_at FROM ai_tracker_edits').get().applied_at,null);
  }finally{sync?.close();f.sql.close();await rm(dir,{recursive:true,force:true});}
});
