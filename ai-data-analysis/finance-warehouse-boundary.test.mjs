import assert from 'node:assert/strict';
import test from 'node:test';
import {financeProjection} from './shared/finance-projection.mjs';
import {warehouseProjection} from './shared/warehouse-projection.mjs';
import {summarize} from './finance-ledger.mjs';
import {summarizeWarehouse} from './warehouse-model.mjs';
import {verifyRecommendation} from './finance-ai.mjs';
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
