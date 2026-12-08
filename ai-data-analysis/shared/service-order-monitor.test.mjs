import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOrderMonitor,expiresAt} from './service-order-monitor.mjs';

const orderId='111-1234567-1234567';
const registration={sid:'1',orderId,provider:'服务商甲',amount:'5.00',currency:'USD'};
async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'service-orders-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  let time=new Date('2026-11-29T12:00:00Z'),refund=0,returned=false,profit=20,fail=false,calls=0;
  const client={orderDetails:async()=>{calls++;if(fail)throw Error('network');return {data:[{sid:1,amazon_order_id:orderId,currency:'USD',financial_source:'领星订单维度利润交易明细',purchase_date_local:'2026-10-01',item_list:[{seller_sku:'SKU',asin:'B012345678',quantity_ordered:1,sales_price_amount:30,cg_price:-5,cg_transport_costs:-2,commission_amount:-3,fba_shipment_amount:0,source_custom_fee:0,profit}]}]};},
    read:async()=>({data:refund||returned?[{sid:1,amazon_order_id:orderId,total_refund_amount_number:String(refund),total_refund_cost_number:'0.3',item_list:[{after_type:returned?'退货':'退款'}]}]:[]})};
  const options={directory,client,getMaster:async()=>({shops:[{sid:'1'}]}),now:()=>time,pause:async()=>{}};
  return {monitor:createOrderMonitor(options),options,change:v=>{if(v.time)time=new Date(v.time);if('refund'in v)refund=v.refund;if('returned'in v)returned=v.returned;if('profit'in v)profit=v.profit;if('fail'in v)fail=v.fail;},calls:()=>calls};
}
test('manual enrollment only, immediate sync, 7-day scan, refund replaces snapshot without double deduction',async t=>{
  const f=await fixture(t);assert.deepEqual(await f.monitor.list(),[]);await f.monitor.runDue();assert.equal(f.calls(),0);
  let r=await f.monitor.register(registration);assert.equal(r.syncStatus,'synced');assert.equal(r.nextCheckAt,'2026-12-06T12:00:00.000Z');assert.equal(r.lines[0].profit,20);assert.equal(r.hasReturn,false);
  await assert.rejects(()=>f.monitor.register(registration),/已在监测/);
  f.change({time:'2026-12-05T12:00:00Z'});await f.monitor.runDue();assert.equal(f.calls(),1);
  f.change({time:'2026-12-06T12:00:00Z',refund:-30,returned:true,profit:-10});await f.monitor.runDue();r=(await f.monitor.list())[0];
  assert.equal(f.calls(),2);assert.equal(r.hasReturn,true);assert.equal(r.hasRefund,true);assert.equal(r.lines[0].refundTotal,-30);assert.equal(r.lines[0].profit,-10);assert.equal(r.amount,'5.00');assert.equal(r.afterSaleCost,.3);
  const restarted=createOrderMonitor(f.options);await restarted.runDue();assert.equal(f.calls(),2);
  f.change({time:'2026-12-13T12:00:00Z',refund:-35});await restarted.runDue();assert.equal((await restarted.list())[0].lines[0].refundTotal,-35);
});
test('calendar deadline, no scans or retries after 3 months; preserve historical rows',async t=>{
  assert.equal(expiresAt('2026-01-31T12:30:00Z'),'2026-04-30T12:30:00.000Z');
  const f=await fixture(t);await f.monitor.register(registration);f.change({time:'2027-02-28T12:00:00Z'});await f.monitor.runDue();
  const r=(await f.monitor.list())[0];assert.equal(r.monitorStatus,'completed');assert.equal(r.nextCheckAt,null);assert.equal(r.lines.length,1);assert.equal(f.calls(),1);await assert.rejects(()=>f.monitor.retry('1',orderId),/停止监测/);
});
test('missing order or unavailable API explicitly fails and stays visible without fabricated costs',async t=>{
  const f=await fixture(t);f.change({fail:true});const r=await f.monitor.register(registration);assert.equal(r.syncStatus,'error');assert(r.error.includes('领星同步失败'));assert.equal(r.lines.length,0);assert.equal((await f.monitor.list()).length,1);
  await assert.rejects(()=>f.monitor.register({...registration,provider:''}),/必须选择/);
});
test('failed later scans retain historical snapshot but report error and do not count as success',async t=>{
  const f=await fixture(t);const r=await f.monitor.register(registration);f.change({time:'2026-12-06T12:00:00Z',fail:true});await f.monitor.runDue();const failed=(await f.monitor.list())[0];assert.equal(failed.syncStatus,'error');assert.equal(failed.lastSuccessAt,r.lastSuccessAt);assert.equal(failed.lines[0].profit,20);assert.equal(failed.history.length,2);
});


test('timestamps describe completion; incomplete and failed reads preserve the last complete data version',async t=>{
  const f=await fixture(t),base=f.options.client.orderDetails;
  f.options.client.orderDetails=async(...args)=>{const reply=await base(...args);f.change({time:'2026-11-29T12:02:00Z'});return reply;};
  const first=await f.monitor.register(registration);assert.equal(first.lastAttemptAt,'2026-11-29T12:00:00.000Z');assert.equal(first.lastSuccessAt,'2026-11-29T12:02:00.000Z');assert.equal(first.lastCompletedAt,first.lastSuccessAt);assert.equal(first.nextCheckAt,'2026-12-06T12:02:00.000Z');
  f.options.client.orderDetails=base;f.change({time:'2026-12-06T12:02:00Z',profit:null});await f.monitor.runDue();let r=(await f.monitor.list())[0];
  assert.equal(r.syncStatus,'incomplete');assert.equal(r.lastSuccessAt,first.lastSuccessAt);assert.equal(r.dataVersion,first.dataVersion);assert.equal(r.lines[0].profit,20);assert.equal(r.lastCompletedAt,'2026-12-06T12:02:00.000Z');
  f.change({time:'2026-12-13T12:02:00Z',profit:7});await f.monitor.runDue();r=(await f.monitor.list())[0];assert.equal(r.syncStatus,'synced');assert.notEqual(r.dataVersion,first.dataVersion);assert.equal(r.lastSuccessAt,'2026-12-13T12:02:00.000Z');assert.equal(r.lines[0].profit,7);
});

test('partially missing refund amounts and conflicting duplicate records cannot publish a complete snapshot',async t=>{
  const f=await fixture(t);const first=await f.monitor.register(registration);
  f.options.client.read=async()=>({data:[{sid:1,amazon_order_id:orderId,id:'a',total_refund_amount_number:-10},{sid:1,amazon_order_id:orderId,id:'b',total_refund_amount_number:null}]});
  f.change({time:'2026-12-06T12:00:00Z'});await f.monitor.runDue();let r=(await f.monitor.list())[0];assert.equal(r.syncStatus,'incomplete');assert.equal(r.lastSuccessAt,first.lastSuccessAt);assert.equal(r.lines[0].refundTotal,0);
  f.options.client.read=async()=>({data:[{sid:1,amazon_order_id:orderId,id:'a',total_refund_amount_number:-10},{sid:1,amazon_order_id:orderId,id:'a',total_refund_amount_number:-20}]});
  await f.monitor.retry('1',orderId);r=(await f.monitor.list())[0];assert.equal(r.syncStatus,'error');assert.equal(r.dataVersion,first.dataVersion);
});

test('an empty latest financial response retains locked FX and exposes the independent aftersales check',async t=>{
  const f=await fixture(t),original=f.options.client.orderDetails;
  f.options.client.convertServiceFee=async()=>({amount:'25.30',currency:'USD',fx:{originalAmount:'181.00',originalCurrency:'CNY',period:'2026-12',rate:.13979366455}});
  const first=await f.monitor.register({...registration,amount:'181.00',currency:'CNY'});
  f.options.client.orderDetails=async(...args)=>{const result=await original(...args);result.data[0].financial_record_count=0;result.data[0].item_list[0].profit=null;return result;};
  f.change({time:'2026-12-06T12:00:00Z',refund:-30,returned:true});
  const failed=await f.monitor.retry('1',orderId);assert.equal(failed.syncStatus,'incomplete');assert.match(failed.error,/返回 0 条/);
  assert.equal(failed.lastSuccessAt,first.lastSuccessAt);assert.equal(failed.dataVersion,first.dataVersion);assert.equal(JSON.stringify(failed.lines),JSON.stringify(first.lines));assert.deepEqual(failed.convertedFee,first.convertedFee);
  assert.equal(failed.latestAfterSales.hasReturn,true);assert.equal(failed.latestAfterSales.hasRefund,true);assert.equal(failed.latestAfterSales.fetchedAt,'2026-12-06T12:00:00.000Z');
  assert.equal(failed.hasRefund,false);assert.equal(failed.amount,'181.00');assert.equal((await createOrderMonitor(f.options).list())[0].convertedFee.amount,'25.30');
});

test('unverified API fields and cross-shop aftersales fail closed instead of changing financial basis',async t=>{
  const f=await fixture(t),read=f.options.client.orderDetails;
  f.options.client.orderDetails=async(...args)=>{const r=await read(...args);delete r.data[0].financial_source;return r;};
  let r=await f.monitor.register(registration);assert.equal(r.syncStatus,'error');assert.equal(r.lastSuccessAt,undefined);assert.match(r.error,/口径/);
  f.options.client.orderDetails=read;f.options.client.read=async()=>({data:[{sid:2,amazon_order_id:orderId,total_refund_amount_number:0}]});r=await f.monitor.retry('1',orderId);assert.equal(r.syncStatus,'error');assert.match(r.error,/跨店铺/);
});

test('fee and provider versions serialize concurrent updates and survive a restart',async t=>{
  const f=await fixture(t),first=await f.monitor.register(registration);
  const results=await Promise.allSettled([f.monitor.update({sid:'1',orderId,provider:'新服务商',version:1}),f.monitor.update({sid:'1',orderId,amount:'9.00',currency:'USD',version:1})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected')[0].reason.status,409);
  let r=(await createOrderMonitor(f.options).list())[0];assert.equal(r.provider,'新服务商');assert.equal(r.amount,'5.00');assert.equal(r.lastSuccessAt,first.lastSuccessAt);
  r=await f.monitor.update({sid:'1',orderId,amount:'9.00',currency:'USD',version:2});assert.equal(r.amount,'9.00');assert.equal(r.feeVersion,3);assert.equal(r.lastSuccessAt,first.lastSuccessAt);
});

test('weekly automatic recovery locks FX once and known purchase date survives the rolling search window',async t=>{
  const f=await fixture(t);let fail=true,rateCalls=0,lastDate;
  f.options.client.convertServiceFee=async()=>{rateCalls++;if(fail)throw Error('领星缺少汇率');return {amount:'25.30',currency:'USD',fx:{rate:.13979366,originalAmount:'181.00',originalCurrency:'CNY'}};};
  const detail=f.options.client.orderDetails;f.options.client.orderDetails=async(ids,args)=>{lastDate=args.purchaseDate;return detail(ids,args);};
  let r=await f.monitor.register({...registration,amount:'181.00',currency:'CNY'});assert.equal(r.syncStatus,'error');fail=false;
  f.change({time:'2026-12-06T12:00:00Z'});await f.monitor.runDue();r=(await f.monitor.list())[0];assert.equal(r.convertedFee.amount,'25.30');assert.equal(r.syncStatus,'synced');assert.equal(r.purchaseDate,'2026-10-01');
  f.change({time:'2026-12-13T12:00:00Z'});await f.monitor.runDue();assert.equal(rateCalls,2);assert.equal(lastDate,'2026-10-01');
  await assert.rejects(()=>f.monitor.update({sid:'1',orderId,amount:'2.00',currency:'USD',version:1}),/锁定汇率/);
});

test('month-end, leap-year, year-end and exact expiry boundaries use UTC calendar months',async t=>{
  assert.equal(expiresAt('2023-11-30T23:59:59Z'),'2024-02-29T23:59:59.000Z');assert.equal(expiresAt('2026-12-31T01:02:03Z'),'2027-03-31T01:02:03.000Z');
  const f=await fixture(t);await f.monitor.register(registration);f.change({time:'2027-02-28T11:59:59Z'});await f.monitor.retry('1',orderId);const calls=f.calls();f.change({time:'2027-02-28T12:00:00Z'});await f.monitor.runDue();assert.equal(f.calls(),calls);assert.equal((await f.monitor.list())[0].monitorStatus,'completed');
});


test('unknown aftersales type stays unknown rather than claiming no return',async t=>{
  const f=await fixture(t);f.options.client.read=async()=>({data:[{id:'a',sid:1,amazon_order_id:orderId,total_refund_amount_number:0,total_refund_cost_number:0}]});
  const r=await f.monitor.register(registration);assert.equal(r.syncStatus,'synced');assert.equal(r.hasReturn,null);
});

test('failed scans retry at 15 minutes then 1 hour, escalate, and recover to weekly cadence',async t=>{
  const f=await fixture(t);const first=await f.monitor.register(registration);f.change({fail:true,time:'2026-12-06T12:00:00Z'});
  await f.monitor.runDue();let r=(await f.monitor.list())[0];assert.equal(r.consecutiveFailures,1);assert.equal(r.nextCheckAt,'2026-12-06T12:15:00.000Z');
  f.change({time:r.nextCheckAt});await f.monitor.runDue();r=(await f.monitor.list())[0];assert.equal(r.nextCheckAt,'2026-12-06T13:15:00.000Z');
  f.change({time:r.nextCheckAt});await f.monitor.runDue();r=(await f.monitor.list())[0];assert.equal(r.needsAttention,true);assert.equal(r.lastSuccessAt,first.lastSuccessAt);assert.equal(r.lines[0].profit,20);
  f.change({fail:false,time:r.nextCheckAt});await f.monitor.runDue();r=(await f.monitor.list())[0];assert.equal(r.consecutiveFailures,0);assert.equal(r.needsAttention,false);assert.equal(Date.parse(r.nextCheckAt)-Date.parse(r.lastSuccessAt),7*86400000);
});
test('a hanging source times out, releases the write queue and preserves successful data',async t=>{
  const f=await fixture(t),first=await f.monitor.register(registration);
  f.options.client.orderDetails=()=>new Promise(()=>{});
  const monitor=createOrderMonitor({...f.options,timeoutMs:10}),r=await monitor.retry('1',orderId);
  assert.equal(r.syncStatus,'error');assert.match(r.error,/超时/);assert.equal(r.lastSuccessAt,first.lastSuccessAt);assert.equal((await monitor.list())[0].lines[0].profit,20);
});
test('fee history is durable and rejected combined updates cannot partially change provider',async t=>{
  const f=await fixture(t);await f.monitor.register(registration);
  await assert.rejects(()=>f.monitor.update({sid:'1',orderId,version:1,provider:'不应保存',amount:'bad',currency:'USD'}));
  assert.equal((await f.monitor.list())[0].provider,registration.provider);
  await f.monitor.update({sid:'1',orderId,version:1,provider:'服务商乙',amount:'8.00',currency:'USD'});
  const r=(await createOrderMonitor(f.options).list())[0];assert.equal(r.feeHistory[0].before.amount,'5.00');assert.equal(r.feeHistory[0].after.amount,'8.00');assert.equal(r.feeHistory[0].before.provider,registration.provider);
});

test('invalid converted amounts cannot become a successful financial snapshot',async t=>{
  const f=await fixture(t);f.options.client.convertServiceFee=async()=>({amount:'NaN',currency:'USD'});
  const r=await f.monitor.register({...registration,amount:'181.00',currency:'CNY'});assert.equal(r.syncStatus,'error');assert.match(r.error,/折算金额/);assert.equal(r.lines.length,0);assert.equal(r.amount,'181.00');assert.equal(r.convertedFee,undefined);
});
