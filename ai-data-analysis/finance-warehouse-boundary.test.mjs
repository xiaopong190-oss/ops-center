import assert from 'node:assert/strict';
import test from 'node:test';
import {financeProjection} from './shared/finance-projection.mjs';
import {warehouseProjection} from './shared/warehouse-projection.mjs';
import {summarize,criticalCostIssues,financeAlertGroups,financeTableNumber,financeTableFilter} from './finance-ledger.mjs';
import {summarizeWarehouse} from './warehouse-model.mjs';
import {buildAnalysisSnapshot,requestFinanceAnalysis,verifyRecommendation} from './finance-ai.mjs';
import {verifyWarehouseRecommendations} from './warehouse-ai.mjs';

function salesFixture(currency, rowCount, refund, fee) {
  const sid = '101';
  const shop = {sid, site:'US', currency, name:'Synthetic store'};
  const product = {sid, id:'P1', sku:'SKU-1', asin:'B000000001', currency, cogs:2, head:1};
  const rows = Array.from({length:rowCount}, (_, i) => ({
    sid, sku:product.sku, asin:product.asin, orderId:'ORDER-1', itemId:String(i + 1),
    date:'2026-10-12', refundDate:'2026-10-15', orderCurrency:currency, quantity:1,
    sales:10, refundTotal:refund, purchase:-2, firstLeg:-1, commission:-1, fba:0,
    status:'shipped'
  }));
  return {mode:'demo', from:'2026-10-01', to:'2026-11-06', syncedAt:'2026-11-07',
    shops:[shop], products:[product], rows, performance:[],
    fees:{'101:ORDER-1':{amount:fee,currency}}};
}

for (const [currency, refund, fee] of [['USD',1.01,0.03], ['JPY',101,3], ['BHD',1.001,0.003]]) {
  test(`finance conserves order-wide refund and fee across 4096 item lines in ${currency}`, () => {
    const count = 4096;
    const master = salesFixture(currency,count,refund,fee);
    const result = summarize(financeProjection(master,{feeEntries:[],returnEvents:[]}).lines);
    assert.equal(result.units,count);
    assert.equal(result.netSales,count*10-refund);
    assert.equal(result.costs.other,fee);
    assert.equal(result.costs.purchase,count*2);
  });
}

test('income and deduction sources reconcile without booking logistics or refunds twice', () => {
  const master = salesFixture('USD',2,9,1);
  master.rows[0].fba=-4;
  master.rows[1].fba=null;
  const warehouse={
    financeAfterSalesCoverage:[{from:master.from,to:master.to}],
    feeEntries:[{sid:'101',sku:'SKU-1',period:'2026-10',currency:'USD',amount:3,sourceDetailId:'BILL-1',feeType:'regular_storage'}],
    returnEvents:[{returnId:'RETURN-1',orderId:'ORDER-1',sid:'101',sku:'SKU-1',currency:'USD',eventDate:'2026-10-15',
      refundAmount:9,qty:1,processingFee:2,recoveryValue:1}]
  };
  const {lines}=financeProjection(master,warehouse);
  const summary=summarize(lines);
  const evidence=lines.flatMap(line=>line.costSources);
  const total=type=>evidence.filter(row=>row.type===type).reduce((n,row)=>n+(row.amount??0),0);
  assert.equal(summary.costs.freight,total('head')+total('fulfillment'));
  assert.equal(total('fulfillment'),4);
  assert.ok(evidence.some(row=>row.type==='fulfillment' && row.amount===null));
  assert.equal(summary.costTotal,evidence.reduce((n,row)=>n+(row.amount??0),0));
  assert.equal(summary.netSales,11);
  assert.deepEqual(lines.flatMap(line=>line.incomeSources).filter(row=>row.type==='refund').map(row=>[row.date,row.amount]),[['2026-10-15',-9]]);
});

test('zero and missing purchase or first-leg costs are flagged per sales item', () => {
  const master=salesFixture('USD',3,0,0);
  Object.assign(master.rows[0],{firstLeg:0,purchase:null});
  Object.assign(master.rows[1],{firstLeg:null,purchase:0});
  Object.assign(master.rows[2],{sales:0,firstLeg:0,purchase:0});
  const {lines}=financeProjection(master,{feeEntries:[],returnEvents:[]});
  assert.deepEqual(lines.flatMap(criticalCostIssues).map(row=>[row.reference,row.type,row.status]),[
    ['订单 ORDER-1 / 1','purchase','缺失待补'],['订单 ORDER-1 / 1','head','零值待核'],
    ['订单 ORDER-1 / 2','purchase','零值待核'],['订单 ORDER-1 / 2','head','缺失待补']
  ]);
});

test('finance alerts prioritize affected sale items and send verified counts without order IDs', async () => {
  const issue={order:'PRIVATE-ORDER-ID',reference:'ORDER/ITEM-1',amount:0,status:'零值待核'};
  const groups=financeAlertGroups([
    {sid:'101',sku:'A',costIssues:[{...issue,type:'purchase'},{...issue,type:'head'},{...issue,reference:'ORDER/ITEM-2',type:'head'}],
      missing:['头程 零值待核','销售批次待匹配']}
  ]);
  const alertCounts=Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,rows.length]));
  assert.deepEqual(alertCounts,{P0:1,P1:1,P2:1});
  assert.equal(groups.P0[0].length,2);
  const snapshot=buildAnalysisSnapshot({scope:{currency:'USD'},alertCounts});
  const result=await requestFinanceAnalysis(snapshot,{extraContext:'按财务预警分级解释',fetchImpl:async (url,options)=>{
    assert.equal(url,'/api/llm/responses');
    const packet=JSON.parse(JSON.parse(options.body).input);
    for (const key of ['P0','P1','P2']) assert.equal(packet.totals['FIN.ALERT.'+key],1);
    assert.ok(!options.body.includes(issue.order));
    return {ok:true,json:async()=>({model:'test',text:JSON.stringify({summary:'测试异常归因',recommendations:[]})})};
  }});
  assert.equal(result.ok,true);
  assert.equal(result.verification.summary,'测试异常归因');
});

test('table numeric filters handle currency, signed amounts, percentages and gaps', () => {
  assert.equal(financeTableNumber('−£1,234.56'),-1234.56);
  assert.equal(financeTableNumber('MXN 125.60'),125.6);
  assert.equal(financeTableNumber('待补'),null);
  assert.equal(financeTableFilter('45.74%','>=40%',true),true);
  assert.equal(financeTableFilter('£0.00','<0',true),false);
  assert.equal(financeTableFilter('待补','>=0',true),false);
  assert.equal(financeTableFilter('领星仓库 · SKU-Ab1','sku-ab1',false),true);
});

test('warehouse and finance agree on shipped units and net sales with cancelled orders present', () => {
  const master = salesFixture('USD', 256, 12.37, 0.01);
  master.rows.push({...master.rows[0], orderId:'OTHER', status:'cancelled', sales:2000});
  const {facts} = warehouseProjection(master);
  const warehouse = summarizeWarehouse(facts,{sid:'101',month:'2026-10'}).kpis;
  const finance = summarize(financeProjection(master,facts).lines);
  assert.equal(warehouse.monthlySalesUnits,256);
  assert.equal(warehouse.monthlySalesUnits,finance.units);
  assert.equal(warehouse.netSales.byCurrency.USD,2547.63);
  assert.equal(warehouse.netSales.byCurrency.USD,finance.netSales);
});

const advice = {judgment:'Review fee', action:'Review SKU', uncertainty:'Demand may change',
  reviewDate:'2026-11-20'};

test('warehouse flags an AI recommendation for a SKU absent from a nonempty snapshot', () => {
  const summary = {stores:[{sid:'101'}], warehouses:[{warehouseId:'WH'}],
    skuRows:[{sid:'101',warehouseId:'WH',sku:'SKU-1',rowKey:'101|WH|SKU-1'}],
    metricIndex:{WH_ENDING_UNITS:{value:8}}};
  const item = {...advice, scope:{sku:'UNKNOWN-SKU'}, citedMetricIds:['WH_ENDING_UNITS'],
    citedNumbers:[{metricId:'WH_ENDING_UNITS',value:8}],expectedEffect:{summary:'Lower fee'}};
  const {items} = verifyWarehouseRecommendations([item],summary);
  assert.equal(items[0].verificationStatus,'pending_verification');
});

test('finance flags an AI recommendation lacking the required expected effect', () => {
  const snapshot = {metrics:{'FIN.PROFIT':{value:123,missing:false}}};
  const item = {...advice, scope:'101 / SKU-1', metricRefs:['FIN.PROFIT'],
    citedValues:{'FIN.PROFIT':123}};
  assert.equal(verifyRecommendation(item,snapshot).verificationStatus,'pending_verification');
});
