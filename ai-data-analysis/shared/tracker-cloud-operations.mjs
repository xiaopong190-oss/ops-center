// Operator records only. Lingxing reports and financial source fields are never writable here.
export const trackerCloudSchema=[
  'CREATE TABLE IF NOT EXISTS ai_tracker_local_seed(slot INTEGER PRIMARY KEY,seq INTEGER NOT NULL,payload TEXT NOT NULL,saved_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ai_tracker_edits(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,op TEXT NOT NULL,path TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,applied_at TEXT,error TEXT)'
];
const trackerJson=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});
const trackerPlain=x=>x&&typeof x==='object'&&!Array.isArray(x);
export function trackerMerge(base,patch){
  const result={...base};
  for(const [key,value] of Object.entries(patch)){
    if(['__proto__','prototype','constructor'].includes(key))throw Error('字段无效');
    result[key]=trackerPlain(value)&&trackerPlain(base?.[key])?trackerMerge(base[key],value):value;
  }
  return result;
}
export function trackerOperatorDocs(docs){
  return Object.fromEntries(Object.entries(docs).map(([path,doc])=>{
    const {lingxingUpdate,sharedRoster,sharedSections,...owned}=doc;
    return [path,owned];
  }));
}
export function trackerApplyEdit(docs,{op,path,value},shops){
  if(!/^(links|ships|perf)\/[a-z0-9_-]{1,160}$/i.test(path||'')||!['set','update','delete'].includes(op))throw Error('登记操作无效');
  const previous=docs[path];
  if(op==='delete'){
    const next={...docs};delete next[path];
    if(path.startsWith('links/'))for(const [key,doc] of Object.entries(next))if(doc.linkId===path.slice(6))delete next[key];
    return next;
  }
  if(!trackerPlain(value)||op==='update'&&!previous)throw Error('共享记录不存在');
  const allowed=new Set(path.startsWith('links/')?['sid','sku','asin','byAsin','productUrl','name','account','store','site','owner','syncedOwner','ownerSelected','launchDate','issue','updatedAt','createdAt','content','promo','reviews','logistics','econ']:['linkId','no','shipment','mode','qty','cartons','route','etaPlanned','etaLatest','headFreight','createdAt','updatedAt','steps','checks','logs','from','to','sessions','units','sales','adSpend','adSales','adOrders','returns','orders','impressions','clicks','spend']);
  if(Object.keys(value).some(key=>!allowed.has(key)))throw Error('只能保存运营填写字段，不能改写领星数据');
  const next=trackerMerge(previous||{},value);
  // Validate nested JSON too, including arrays; reject prototype pollution keys anywhere.
  JSON.parse(JSON.stringify(next),(key,item)=>{if(['__proto__','prototype','constructor'].includes(key))throw Error('字段无效');return item;});
  if(path.startsWith('links/')){
    if(!/^[1-9]\d*$/.test(next.sid)||!shops.has(next.sid)||!/^[A-Z0-9]{10}$/.test(next.asin)||typeof next.sku!=='string'||!next.sku.trim()||next.sku.length>200)throw Error('请选择有效店铺、ASIN 和 SKU');
    if(Object.entries(docs).some(([key,doc])=>key!==path&&key.startsWith('links/')&&doc.sid===next.sid&&doc.asin===next.asin&&(doc.sku===next.sku||doc.byAsin||next.byAsin)))throw Error('该店铺 ASIN 已登记，请编辑现有记录');
  }else if(!docs['links/'+next.linkId])throw Error('跟踪链接不存在');
  return {...docs,[path]:next};
}
export async function cloudTrackerState(db,base,tracker){
  const seed=await db.prepare('SELECT seq,payload,saved_at FROM ai_tracker_local_seed WHERE slot=1').first();
  if(!seed)throw Error('本机登记尚未初始化');
  const {results}=await db.prepare('SELECT * FROM ai_tracker_edits WHERE seq>? ORDER BY seq LIMIT 10001').bind(seed.seq).all();
  if(results.length>10000)throw Error('本机待同步记录过多，请先恢复同步');
  const shops=new Set(base.shops.map(row=>String(row.sid)));
  let docs=JSON.parse(seed.payload);
  for(const row of results)docs=trackerApplyEdit(docs,{op:row.op,path:row.path,value:JSON.parse(row.payload)},shops);
  const revision=results.at(-1)?.seq??seed.seq;
  const pending=results.filter(row=>!row.applied_at);
  for(const doc of Object.values(docs)){
    const scope=JSON.stringify([doc.sid,doc.asin,doc.sku]);
    const snapshot=tracker?.snapshots?.find(report=>report.scope===scope);
    if(snapshot)doc.lingxingUpdate=snapshot;
  }
  return {docs,status:[],revision,trackerReports:[],sync:{pending:pending.length,localSavedAt:seed.saved_at,error:pending.find(row=>row.error)?.error||null}};
}
export async function cloudTrackerRoute(request,db,{base,tracker}){
  const url=new URL(request.url);
  if(!['/api/tracker/documents','/api/tracker/product'].includes(url.pathname))return null;
  if(request.method==='GET'){
    const state=await cloudTrackerState(db,base,tracker);
    if(url.pathname.endsWith('/documents'))return trackerJson(state);
    const {sid,asin,sku,byAsin}=Object.fromEntries(url.searchParams);
    const registered=Object.values(state.docs).some(doc=>doc.sid===sid&&doc.asin===asin&&(doc.sku===sku||doc.byAsin));
    if(!registered)return trackerJson({error:'该店铺 ASIN 尚未登记'},404);
    const matches=row=>String(row.sid)===sid&&row.asin===asin&&(byAsin==='1'||row.sku===sku);
    return trackerJson({products:(base.products||[]).filter(matches),rows:(base.rows||[]).filter(matches),performance:(base.performance||[]).filter(matches)});
  }
  if(request.method!=='POST'||!url.pathname.endsWith('/documents'))return trackerJson({error:'请求方式无效'},405);
  if(request.headers.get('origin')!==url.origin||request.headers.get('sec-fetch-site')==='cross-site'||!request.headers.get('content-type')?.startsWith('application/json'))return trackerJson({error:'需要同源 JSON 请求'},403);
  if(Number(request.headers.get('content-length'))>1024*1024)return trackerJson({error:'登记内容过大'},413);
  const body=await request.text();if(body.length>1024*1024)return trackerJson({error:'登记内容过大'},413);
  let input;try{input=JSON.parse(body);}catch{return trackerJson({error:'JSON 无效'},400);}
  if(!/^[a-f0-9-]{36}$/.test(input?.id||''))return trackerJson({error:'缺少请求编号'},400);
  const state=await cloudTrackerState(db,base,tracker);
  const prior=await db.prepare('SELECT seq FROM ai_tracker_edits WHERE id=?').bind(input.id).first();
  if(prior)return trackerJson(state);
  if(input.revision!==state.revision)return trackerJson({error:'记录已更新，请重新读取后保存'},409);
  try{trackerApplyEdit(trackerOperatorDocs(state.docs),input,new Set(base.shops.map(row=>String(row.sid))));}catch(error){return trackerJson({error:error.message},400);}
  const result=await db.prepare('INSERT INTO ai_tracker_edits(id,op,path,payload,created_at) SELECT ?,?,?,?,? WHERE COALESCE((SELECT MAX(seq) FROM ai_tracker_edits),0)=?')
    .bind(input.id,input.op,input.path,JSON.stringify(input.value??{}),new Date().toISOString(),state.revision).run();
  if(!result.meta?.changes)return trackerJson({error:'记录已更新，请重新读取后保存'},409);
  return trackerJson(await cloudTrackerState(db,base,tracker));
}
