import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {service} from './server.mjs';

test('manual registration API: no auto enrollment, persisted success/errors, historical fee update',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'order-monitor-http-'));
  const id='111-1234567-1234567';
  const model={shops:[{sid:'1',name:'店铺A',currency:'USD'}],products:[],rows:[{sid:'1',orderId:id,sku:'SKU',asin:'B012345678',orderCurrency:'USD',date:'2026-10-01',quantity:1,sales:30,purchase:-5,firstLeg:-2,commission:-3,fba:0,profit:20,refundTotal:0}],from:'2026-10-01',to:'2026-10-31'};
  const server=service({directory,demo:true,loadModel:async()=>structuredClone(model)});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const workspace=async()=>{const r=await fetch(base+'/api/workspace');assert.equal(r.status,200);return r.json();};
  assert.equal((await workspace()).trackedOrders.length,0);assert.equal((await workspace()).rows.length,1);
  const prior=await post('/api/order-fee',{sid:'1',orderId:id,amount:'10.00',currency:'USD',version:0});assert.equal(prior.status,200);
  let res=await post('/api/service-orders',{sid:'1',orderId:id,provider:'服务商甲',amount:'5.00',currency:'USD'});assert.equal(res.status,200);
  let body=await res.json();assert.equal(body.order.syncStatus,'synced');assert(body.order.nextCheckAt);assert(body.order.expiresAt);
  let master=await workspace();assert.equal(master.trackedOrders.length,1);assert.equal(master.serviceOrderRows.length,1);assert.equal(master.fees['1:'+id].amount,'5.00');
  res=await post('/api/order-fee',{sid:'1',orderId:id,amount:'6.00',currency:'USD',version:master.fees['1:'+id].version});assert.equal(res.status,200);assert.equal((await workspace()).fees['1:'+id].amount,'6.00');
  res=await post('/api/service-orders',{sid:'1',orderId:'111-0000000-0000000',provider:'服务商乙',amount:'3.00',currency:'USD'});assert.equal(res.status,502);body=await res.json();assert(body.error.includes('未找到'));assert.equal(body.order.lines.length,0);
  master=await workspace();assert.equal(master.trackedOrders.length,2);assert.equal(master.trackedOrders[1].syncStatus,'error');assert.equal(master.serviceOrderRows.length,1);
  res=await post('/api/service-orders',{sid:'1',orderId:id,provider:'服务商甲',amount:'5.00',currency:'USD'});assert.equal(res.status,400);
  res=await post('/api/service-orders/retry',{sid:'1',orderId:id});assert.equal(res.status,200);assert.equal((await workspace()).serviceOrderRows.length,1);
});
