import test from 'node:test';
import assert from 'node:assert/strict';
import {addDays, compareClearanceAndDisposal, warehouseStoragePressure} from './warehouse-model.mjs';
import {createWarehouseNativeReview, evolveWarehouseRanking, reviewCycles} from './warehouse-native-review.mjs';
import {groupWarehouseReviewAlerts} from './warehouse-native-review.js';

test('日、周、月报按洛杉矶时间八点切换，同一天开账前保留上个周期', () => {
  assert.deepEqual(reviewCycles(Date.parse('2026-12-03T15:59:00Z')),{
    daily:'2026-12-02',weekly:'2026-11-30',monthly:'2026-10'
  });
  assert.deepEqual(reviewCycles(Date.parse('2026-12-03T16:00:00Z')),{
    daily:'2026-12-03',weekly:'2026-11-30',monthly:'2026-11'
  });
  assert.equal(reviewCycles(Date.parse('2026-07-06T15:00:00Z')).weekly,'2026-07-06');
});

test('大屏固定两类四张卡，仓储压力和缺货等级分别计数',()=>{
  const shortage={kind:'shortage',priority:'P0'};
  const pressure={kind:'pressure',priority:'P0'};
  const aged={kind:'aged',priority:'P1'};
  const fees={kind:'fee',priority:'P1'};
  assert.deepEqual(groupWarehouseReviewAlerts([shortage,pressure,aged,fees]),{
    shortage:{P0:[shortage],P1:[]},storage:{P0:[pressure],P1:[aged,fees]}
  });
  assert.deepEqual(groupWarehouseReviewAlerts([]),{shortage:{P0:[],P1:[]},storage:{P0:[],P1:[]}});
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

function pressureFacts() {
  const parts=(sid,sku,regular,aged,currency='USD')=>[
    {sid,sku,currency,feeType:'regular_storage',period:'2026-11',amount:regular},
    {sid,sku,currency,feeType:'long_term_storage',period:'2026-11',amount:aged}
  ];
  const sales=(sid,sku,netSales,currency='USD',status='shipped')=>({
    sid,sku,currency,netSales,status,orderId:sid+'-'+sku,lineId:'1',orderDate:'2026-11-15',quantity:1
  });
  const near=sales('12','pressure',8);
  return {dataAsOf:'2026-12-03',orderCoverage:{from:'2026-11-01',to:'2026-11-30'},
    stores:[{sid:'12',name:'S'},{sid:'13',name:'T'}],products:[],warehouses:[],inventorySnapshots:[],
    fxRates:{baseCurrency:'USD',rates:{USD:1}},
    orders:[near,near,sales('12','pressure',100,'USD','cancelled'),sales('13','pressure',100),
      sales('12','tie',10),sales('12','missing-income',null),sales('12','other-currency',1,'GBP')],
    feeEntries:[...parts('12','pressure',7,2),...parts('13','pressure',2,2),...parts('12','tie',7,3),
      ...parts('12','zero-sales',1,0),...parts('12','missing-income',7,2),...parts('12','other-currency',7,2),
      ...parts('12','missing-fee',null,2),...parts('12','refund-only',-5,1)]};
}

test('仓储压力严格按同店铺、同 MSKU、同月同币种比较，缺失与真实零分开',()=>{
  const facts=pressureFacts();
  const result=warehouseStoragePressure(facts,'2026-11');
  const alerts=result.comparisons.filter(row=>row.triggered);
  assert.deepEqual(alerts.map(row=>[row.sid,row.sku,row.excess]),[['12','pressure',1],['12','zero-sales',1]]);
  assert.equal(result.pending,3);
  assert.equal(result.comparisons.find(row=>row.sku==='tie').triggered,false);
  assert.equal(result.comparisons.find(row=>row.sku==='pressure'&&row.sid==='12').orders,1);
  facts.orderCoverage.to='2026-11-29';
  assert.deepEqual(warehouseStoragePressure(facts,'2026-11'),{covered:false,comparisons:[],pending:0});
});

test('仓储压力 P0 在月报和实时可见，库存未更新时仍可查看费用证据',async()=>{
  const workspace=makeWorkspace('2026-12-02');
  workspace.warehouse=pressureFacts();
  workspace.warehouseTabs.inventory=[];
  const review=createWarehouseNativeReview({
    now:()=>Date.parse('2026-12-03T17:00:00Z'),
    load:async()=>({workspace,sourceVersion:'same-release'}),
    read:async()=>null,save:async()=>{}
  });
  await review.runDue();
  const state=await review.status();
  assert.equal(state.live.source.stockRiskFresh,false);
  assert.equal(state.live.source.pressure.pending,3);
  assert.equal(state.live.counts.P0,2);
  assert.equal(state.reports.monthly.counts.P0,2);
  const tied=state.live.alerts.find(row=>row.kind==='pressure'&&row.product==='pressure');
  assert.deepEqual(tied.target,{view:'metric-data',metric:'pressure',month:'2026-11',sid:'12',sku:'pressure',currency:'USD',snapshot:'same-release'});
});

test('月报等待商品费用及整月订单，迟到数据补齐同一周期',async()=>{
  const workspace=makeWorkspace('2026-12-03');
  workspace.warehouse=pressureFacts();
  const fees=workspace.warehouse.feeEntries;
  workspace.warehouse.feeEntries=[];
  workspace.warehouse.orderCoverage.to='2026-11-29';
  let moment=Date.parse('2026-12-03T17:00:00Z'), version='only-ledger';
  const review=createWarehouseNativeReview({
    now:()=>moment,load:async()=>({workspace,sourceVersion:version}),
    read:async()=>null,save:async()=>{}
  });
  await review.runDue();
  const monthly=async()=>(await review.status()).reports.monthly;
  assert.equal((await monthly()).provisional,true);
  assert.equal((await monthly()).counts.P0,0);

  moment+=60_000;
  version='ledger-with-fees';
  workspace.warehouse.feeEntries=fees;
  await review.runDue();
  assert.equal((await monthly()).provisional,true);

  moment+=60_000;
  version='ready';
  workspace.warehouse.orderCoverage.to='2026-11-30';
  await review.runDue();
  const repaired=await monthly();
  assert.equal(repaired.cycle,'2026-11');
  assert.equal(repaired.provisional,false);
  assert.equal(repaired.counts.P0,2);
  assert.equal((await review.status()).history.filter(row=>row.type==='monthly').length,1);
});

test('后台生成日报、周报和月报一次，实时预警在新快照后更新，失败时模型按十分钟重试', async () => {
  const day='2026-12-03', workspace=makeWorkspace(day);
  workspace.warehouse.orderCoverage.from='2026-11-01';
  workspace.warehouse.warehouses=[];
  workspace.warehouse.fxRates={baseCurrency:'USD',rates:{USD:1}};
  workspace.warehouse.feeEntries=['regular_storage','long_term_storage'].map(feeType=>({
    sid:'12',sku:'critical',currency:'USD',period:'2026-11',feeType,amount:0
  }));
  let now=Date.parse(day+'T16:00:00Z'),version=1,stored,modelCalls=0,writes=0,ready=false;
  const init=()=>createWarehouseNativeReview({
    now:()=>now,
    load:async()=>({workspace,sourceVersion:version,aged:null}),
    read:async()=>stored,save:async report=>{stored=report;writes++;},
    modelAvailable:()=>true,generate:async()=>{
      modelCalls++;
      if (!ready) throw Error('timeout');
      return {text:'{"shortage":[{"ref":"S1","action":"inbound"}],"storage":[{"ref":"W1","action":"bill"}]}',model:'test'};
    }
  });
  let review=init();
  await Promise.all([review.runDue(),review.runDue()]);
  const first=await review.status();
  assert.deepEqual(first.live.counts,{P0:1,P1:2});
  assert.equal(first.live.alerts[0].target.panel,'fast');
  assert.deepEqual(first.live.alerts.find(row=>row.kind==='fee').target,
    {panel:'vouchers',sid:'12',month:'2026-11',currency:'USD',feeType:'FBAStorageFee'});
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

test('模型分开引用两组告警，混组或同款缺货时不允许返回清货动作',async()=>{
  const workspace=makeWorkspace('2026-12-03');
  const facts=workspace.warehouse;
  facts.orderCoverage.from='2026-11-01';
  facts.warehouses=[];
  facts.fxRates={baseCurrency:'USD',rates:{USD:1}};
  facts.orders=facts.orders.map(row=>({...row,currency:'USD',netSales:1}));
  facts.feeEntries=['regular_storage','long_term_storage'].map(feeType=>({
    sid:'12',sku:'critical',currency:'USD',period:'2026-11',feeType,amount:30
  }));
  let sample;
  const review=createWarehouseNativeReview({
    now:()=>Date.parse('2026-12-03T16:00:00Z'),
    load:async()=>({workspace,sourceVersion:'release'}),
    read:async()=>null,save:async()=>{},
    modelAvailable:()=>true,
    generate:async prompt=>{
      sample??=prompt;
      return {text:'{"shortage":[{"ref":"S1","action":"transfer"}],"storage":[{"ref":"S1","action":"clearance"}]}',model:'test'};
    }
  });
  await review.runDue();
  const {live,reports}=await review.status();
  assert.match(sample,/"ref":"W1"[^}]*"actions":\["protect"\]/);
  assert.equal(reports.daily.analysis.shortage.mode,'model');
  assert.match(live.analysis.shortage.points[0].action,/调拨/);
  assert.equal(reports.daily.analysis.storage.mode,'rules');
  assert.match(live.analysis.storage.points[0].action,/保留安全库存/);
  assert.equal(reports.daily.modelState,'模型摘要待重试');
});

test('清货测算计入剩余货弃置和两种等待成本，亏本卖也能少亏',()=>{
  const partial={quantity:100,sold:80,netPerUnit:3,disposalPerUnit:5,clearanceStorage:60,disposalStorage:0};
  assert.deepEqual(compareClearanceAndDisposal(partial,'USD'),{clearance:80,disposal:-500,difference:580,floor:-4.25});
  const loss={quantity:1,sold:1,netPerUnit:-1,disposalPerUnit:5,clearanceStorage:0,disposalStorage:0};
  assert.equal(compareClearanceAndDisposal(loss,'USD').difference,4);
  assert.equal(compareClearanceAndDisposal({...partial,sold:0},'USD').floor,null);
  assert.equal(compareClearanceAndDisposal({...partial,sold:101},'USD'),null);
  assert.equal(compareClearanceAndDisposal({...partial,netPerUnit:NaN},'USD'),null);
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
