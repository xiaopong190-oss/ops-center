import test from 'node:test';
import assert from 'node:assert/strict';
import {addDays} from './warehouse-model.mjs';
import {createWarehouseNativeReview, evolveWarehouseRanking, reviewCycles} from './warehouse-native-review.mjs';

test('日、周、月报按洛杉矶时间八点切换，同一天开账前保留上个周期', () => {
  assert.deepEqual(reviewCycles(Date.parse('2026-12-03T15:59:00Z')),{
    daily:'2026-12-02',weekly:'2026-11-30',monthly:'2026-10'
  });
  assert.deepEqual(reviewCycles(Date.parse('2026-12-03T16:00:00Z')),{
    daily:'2026-12-03',weekly:'2026-11-30',monthly:'2026-11'
  });
  assert.equal(reviewCycles(Date.parse('2026-07-06T15:00:00Z')).weekly,'2026-07-06');
});

function makeWorkspace(date) {
  const orders = ['critical','watch'].flatMap(sku => Array.from({length:28},(_,i) => ({
    sid:'12', sku, orderId:sku+i, lineId:'1', orderDate:addDays(date,-(i%7)), quantity:1, status:'shipped'
  })));
  const inventorySnapshots=[
    {sid:'12',sku:'critical',date,warehouseId:'FBA-12',availableQty:0},
    {sid:'12',sku:'watch',date,warehouseId:'FBA-12',availableQty:160}
  ];
  return {
    warehouse:{dataAsOf:date,currentInventoryAsOf:date,orderCoverage:{from:addDays(date,-13),to:date},
      stores:[{sid:'12',name:'S'}],products:[],orders,inventorySnapshots},
    warehouseTabs:{
      cut:date,shops:[{sid:'12',name:'S'}],
      counts:[{period:'2026-11',end:'2026-11-30'}],
      inventory:inventorySnapshots.map(row=>({sid:row.sid,seller_sku:row.sku,afn_fulfillable_quantity:row.availableQty})),
      ledger:[
        {sid:'12',currency:'USD',type:'FBAStorageFee',period:'2026-10',cents:1000},
        {sid:'12',currency:'USD',type:'FBAStorageFee',period:'2026-11',cents:1300}
      ]
    }
  };
}

test('后台生成日报、周报和月报一次，实时预警在新快照后更新，失败时模型按十分钟重试', async () => {
  const day='2026-12-03', workspace=makeWorkspace(day);
  let now=Date.parse(day+'T16:00:00Z'),version=1,stored,modelCalls=0,writes=0,ready=false;
  const init=()=>createWarehouseNativeReview({
    now:()=>now,
    load:async()=>({workspace,sourceVersion:version,aged:null}),
    read:async()=>stored,save:async report=>{stored=report;writes++;},
    modelAvailable:()=>true,generate:async()=>{
      modelCalls++;
      if (!ready) throw Error('timeout');
      return {text:'{"refs":[1]}',model:'test'};
    }
  });
  let review=init();
  await Promise.all([review.runDue(),review.runDue()]);
  const first=await review.status();
  assert.deepEqual(first.live.counts,{P0:1,P1:2});
  assert.equal(first.live.alerts[0].target.panel,'fast');
  assert.deepEqual(first.reports.monthly.counts,{P0:0,P1:1});
  assert.equal(first.reports.daily.modelState,'模型摘要待重试');
  review=init();
  await review.runDue();
  assert.equal(writes,1);
  version++;
  await review.runDue();
  assert.equal(writes,2);
  assert.equal(modelCalls,3);
  ready=true;
  now+=600_000;
  await review.runDue();
  assert.equal((await review.status()).reports.daily.mode,'model');
  assert.equal(modelCalls,6);
  const refreshed=await review.status();
  assert.equal(refreshed.reports.weekly.compare,null);
  assert.equal(refreshed.reports.monthly.focus.length,1);
  assert.equal(refreshed.reports.weekly.generatedAt,first.reports.weekly.generatedAt);
});

test('数据过期不能生成缺货红色告警，也不会被当作零库存', async () => {
  let workspace=makeWorkspace('2026-12-02');
  const review=createWarehouseNativeReview({
    now:()=>Date.parse('2026-12-03T16:00:00Z'),load:async()=>({workspace,sourceVersion:1}),
    read:async()=>null,save:async()=>{}
  });
  await review.runDue();
  const status=await review.status();
  assert.equal(status.live.source.stockRiskFresh,false);
  assert.equal(status.live.counts.P0,0);
  assert.equal(status.reports.daily.provisional,true);
  workspace=makeWorkspace('2026-12-03');
  await review.runDue();
  assert.equal((await review.status()).reports.daily.counts.P0,1);
});

function observations(firstDate, betterForDemand) {
  return Object.fromEntries(Array.from({length:50},(_,index) => {
    const date=addDays(firstDate,index);
    const shortages=Array.from({length:10},(_,i) => ({
      id:'x'+i,key:'x'+i,kind:'shortage',priority:'P0',riskDays:i<5?2:7,demand:i<5?1:10_000
    }));
    return [date,{shortages,stock:Object.fromEntries(shortages.map((row,i)=>[row.key,(i>=5)===betterForDemand?0:10]))}];
  }));
}

test('有隔离训练与验证期、命中率改善才上线，两个不重叠退化窗口触发回退', () => {
  const baseline={active:'coverage'};
  const good=observations('2026-07-01',true);
  assert.equal(evolveWarehouseRanking(Object.fromEntries(Object.entries(good).slice(0,12)),baseline,'2026-07-12').active,'coverage');
  const improved=evolveWarehouseRanking(good,baseline,'2026-08-20');
  assert.equal(improved.active,'demand');
  assert.equal(improved.previous,'coverage');
  const later={...observations('2026-08-21',false),...observations('2026-09-29',false)};
  const first=evolveWarehouseRanking(Object.fromEntries(Object.entries(later).slice(0,35)),improved,'2026-09-25');
  assert.equal(first.misses,1);
  const same=evolveWarehouseRanking(Object.fromEntries(Object.entries(later).slice(0,37)),first,'2026-09-27');
  assert.equal(same.active,'demand');
  const rolledBack=evolveWarehouseRanking(Object.fromEntries(Object.entries(later).slice(0,53)),same,'2026-10-15');
  assert.equal(rolledBack.active,'coverage');
  assert.equal(rolledBack.result,'已自动回退');
});
