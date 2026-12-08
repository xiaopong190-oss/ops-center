import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {service} from './server.mjs';
import {orderIntegration} from './order-monitor-integration.mjs';

const orderId='999-1111111-1111111';
const registration={sid:'1',orderId,provider:'服务商A',amount:'5.00',currency:'USD'};
const model={shops:[{sid:'1',name:'Synthetic-US',currency:'USD'}],rows:[],products:[],from:'2026-11-01',to:'2026-12-04'};
function clientFixture(){
  let failed=false,incomplete=false;
  const client={orderDetails:async()=>{if(failed)throw Error('network');return {data:[{sid:'1',amazon_order_id:orderId,financial_source:'领星订单维度利润交易明细',currency:'USD',purchase_date_local:'2026-11-01',item_list:[{seller_sku:'SYNTHETIC',asin:'B000000001',quantity_ordered:1,sales_price_amount:40,cg_price:-8,cg_transport_costs:-2,commission_amount:-6,fba_shipment_amount:-4,source_custom_fee:0,profit:incomplete?null:20,profit_before_refund:20,refund_profit_impact:0,is_settled:1}]}]};},read:async()=>({data:[]})};
  return {client,change:v=>{if('failed'in v)failed=v.failed;if('incomplete'in v)incomplete=v.incomplete;}};
}
async function start(t){
  const directory=await mkdtemp(join(tmpdir(),'order-contract-')),f=clientFixture();let clock=new Date('2026-12-04T00:00:00Z');
  const masterSource=structuredClone(model);
  const server=service({directory,client:f.client,loadModel:async()=>structuredClone(masterSource),orderClock:()=>clock,orderPause:async()=>{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const send=(path,body,method='POST',headers={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const get=async(path='/api/service-orders/workspace')=>{const res=await fetch(base+path);assert.equal(res.status,200);return res.json();};
  return {...f,masterSource,directory,base,send,get,time:value=>{clock=new Date(value);}};
}

test('order bootstrap, shared workspace and narrow workspace expose identical fees, versions and timestamps',async t=>{
  const f=await start(t);let res=await f.send('/api/service-orders',registration);assert.equal(res.status,200);
  const narrow=await f.get(),shared=await f.get('/api/workspace');
  assert.deepEqual(narrow.trackedOrders,shared.trackedOrders);assert.deepEqual(narrow.fees,shared.fees);assert.deepEqual(narrow.serviceOrderRows,shared.serviceOrderRows);
  assert.deepEqual(narrow.orderReconciliation,shared.orderReconciliation);assert.equal(narrow.orderReconciliation.balanced,true);assert.equal(narrow.orderReconciliation.groups.USD.net,15);
  const page=await (await fetch(f.base+'/system/Main.dc.html')).text();const payload=JSON.parse(page.match(/window.systemData=([\s\S]*?);window.trackerSourceMode/)[1]);
  assert.deepEqual(payload.trackedOrders,narrow.trackedOrders);assert.deepEqual(payload.fees,narrow.fees);
  const before=narrow.trackedOrders[0];f.time('2026-12-05T02:00:00Z');await f.get();assert.deepEqual((await f.get()).trackedOrders[0],before);
  f.change({failed:true});res=await f.send('/api/service-orders/retry',{sid:'1',orderId});assert.equal(res.status,502);
  const failed=(await f.get()).trackedOrders[0];assert.equal(failed.lastSuccessAt,before.lastSuccessAt);assert.equal(failed.dataVersion,before.dataVersion);assert.equal(failed.lines[0].profit,20);assert.equal(failed.lastAttemptAt,'2026-12-05T02:00:00.000Z');
  f.change({failed:false,incomplete:true});f.time('2026-12-06T02:00:00Z');res=await f.send('/api/service-orders/retry',{sid:'1',orderId});assert.equal(res.status,422);assert.equal((await f.get()).trackedOrders[0].lastSuccessAt,before.lastSuccessAt);
  f.change({incomplete:false});res=await f.send('/api/service-orders/retry',{sid:'1',orderId});assert.equal(res.status,200);assert.notEqual((await f.get()).trackedOrders[0].dataVersion,before.dataVersion);
});

test('provider and fee updates persist, reject stale versions and keep synchronization success time unchanged',async t=>{
  const f=await start(t);await f.send('/api/service-orders',registration);const before=(await f.get()).trackedOrders[0];
  let res=await f.send('/api/service-orders',{sid:'1',orderId,provider:'服务商B',version:1},'PATCH');assert.equal(res.status,200);
  res=await f.send('/api/order-fee',{sid:'1',orderId,amount:'6.00',currency:'USD',version:1});assert.equal(res.status,409);
  res=await f.send('/api/order-fee',{sid:'1',orderId,amount:'6.00',currency:'USD',version:2});assert.equal(res.status,200);
  const master=await f.get();assert.equal(master.fees['1:'+orderId].amount,'6.00');assert.equal(master.trackedOrders[0].amount,'6.00');assert.equal(master.trackedOrders[0].provider,'服务商B');assert.equal(master.trackedOrders[0].lastSuccessAt,before.lastSuccessAt);
  // A stale old-format ledger must not override canonical registered order fees after restart.
  await writeFile(join(f.directory,'order-fees.json'),JSON.stringify({['1:'+orderId]:{amount:'999.00',currency:'CNY',version:99}}));
  assert.equal((await f.get()).fees['1:'+orderId].amount,'6.00');
});

test('invalid requests, cross-origin writes and oversized payloads cannot enroll or modify orders',async t=>{
  const f=await start(t);
  assert.equal((await f.send('/api/service-orders',null)).status,400);
  assert.equal((await f.send('/api/service-orders',{...registration,sid:'999'})).status,400);
  assert.equal((await f.send('/api/service-orders',registration,'POST',{Origin:'https://foreign.invalid'})).status,403);
  assert.equal((await f.send('/api/service-orders',registration,'POST',{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await f.send('/api/service-orders',{...registration,provider:'x'.repeat(5000)})).status,413);
  assert.equal((await f.get()).trackedOrders.length,0);
  assert.equal((await f.send('/api/service-orders',registration)).status,200);
  assert.equal((await f.send('/api/service-orders',registration)).status,400);assert.equal((await f.get()).trackedOrders.length,1);
});

test('automatic recovery publishes converted fees over a stale ledger without manual retry',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'order-projection-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const f=clientFixture();let fail=true,clock=new Date('2026-12-04T00:00:00Z');
  f.client.convertServiceFee=async()=>{if(fail)throw Error('领星缺少汇率');return {amount:'25.30',currency:'USD',fx:{originalAmount:'181.00',originalCurrency:'CNY',rate:.13979366}};};
  const options={directory,client:f.client,getMaster:async()=>model,getFees:async()=>({}),now:()=>clock,pause:async()=>{}},orders=orderIntegration(options);
  let r=await orders.monitor.register({...registration,amount:'181.00',currency:'CNY'});assert.equal(r.syncStatus,'error');
  fail=false;clock=new Date('2026-12-11T00:00:00Z');await orders.monitor.runDue();
  let projected=await orders.project(model,{['1:'+orderId]:{amount:'181.00',currency:'CNY',version:44}});assert.equal(projected.trackedOrders[0].syncStatus,'synced');assert.equal(projected.fees['1:'+orderId].currency,'USD');assert.equal(projected.fees['1:'+orderId].amount,'25.30');assert.equal(projected.fees['1:'+orderId].originalCurrency,'CNY');
  projected=await orderIntegration(options).project(model,{});assert.equal(projected.fees['1:'+orderId].amount,'25.30');
  await assert.rejects(()=>orders.monitor.update({sid:'1',orderId,amount:'2.00',currency:'USD',version:1}),/锁定汇率/);
});

test('legacy registry migrates saved same-currency service fees once without changing success timestamps',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'order-migration-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const f=clientFixture(),options={directory,client:f.client,getMaster:async()=>model,getFees:async()=>({['1:'+orderId]:{amount:'6.00',currency:'USD',version:3}}),now:()=>new Date('2026-12-04T00:00:00Z'),pause:async()=>{}};
  let orders=orderIntegration(options);const before=await orders.monitor.register(registration);delete before.feeVersion;await writeFile(join(directory,'service-orders.json'),JSON.stringify({version:1,orders:[before]}));
  orders=orderIntegration(options);let p=await orders.project(model,{});assert.equal(p.fees['1:'+orderId].amount,'6.00');assert.equal(p.fees['1:'+orderId].version,3);assert.equal(p.trackedOrders[0].lastSuccessAt,before.lastSuccessAt);
  options.getFees=async()=>({['1:'+orderId]:{amount:'999.00',currency:'USD',version:99}});p=await orderIntegration(options).project(model,{});assert.equal(p.fees['1:'+orderId].amount,'6.00');
});


test('legacy snapshot fee writes for enrolled orders use the canonical fee record',async t=>{
  const f=await start(t);await f.send('/api/service-orders',registration);const row=(await f.get()).serviceOrderRows[0];f.masterSource.rows=[row];
  assert.equal((await f.send('/api/workspace/sync',{})).status,200);
  const res=await f.send('/api/sync',{sid:'1',asin:row.asin,from:'2026-11-01',to:'2026-11-30'});assert.equal(res.status,200);const {id}=await res.json();
  const saved=await f.send('/api/order-fee',{id,orderId,amount:'8.00',currency:'USD',version:1});assert.equal(saved.status,200);assert.equal((await saved.json()).amount,'8.00');assert.equal((await f.get()).fees['1:'+orderId].amount,'8.00');
});
