import test from 'node:test';
import assert from 'node:assert/strict';
import {warehouseProjection} from './warehouse-projection.mjs';
import {summarizeWarehouse} from '../warehouse-model.mjs';

const shop = {sid:'101', site:'US', name:'A', currency:'USD'};
const product = {...shop, sku:'A', asin:'B000000000', cogs:3};
const row = {sid:shop.sid, sku:'A', orderId:'1', date:'2026-10-30', orderCurrency:'USD', refundTotal:20, quantity:1};
const master = {mode:'demo', shops:[shop], products:[product], rows:[{...row,sales:60},{...row,sales:40}],
  from:'2026-10-01',to:'2026-11-06',syncedAt:'2026-11-07T12:00:00Z'};

test('仓库引用共享订单行、SKU成本和退款，待归属销量只计一次', () => {
  const {facts,highlights} = warehouseProjection(master);
  const {kpis} = summarizeWarehouse(facts,{sid:shop.sid,month:'2026-10'});
  assert.equal(kpis.netSales.byCurrency.USD,80);
  assert.equal(kpis.monthlySalesUnits,2);
  assert.equal(kpis.unassignedSalesUnits,2);
  assert.equal(facts.products[0].unitCost,3);
  assert.equal(highlights.ALL.periodMonth,'2026-10');
  assert.deepEqual(warehouseProjection(master).facts.feeEntries,facts.feeEntries);
});
test('空订单保持为空，真实数据缺少仓储来源时不合成库存或费用', () => {
  assert.equal(warehouseProjection({...master,rows:[]}).facts.orders.length,0);
  assert.deepEqual(warehouseProjection({...master,mode:'live'}),{facts:null,highlights:{}});
});
test('真实订单按销售额分摊整单退款，仅 AFN 行归属对应 FBA 仓', () => {
  const {facts: warehouse} = warehouseProjection(master);
  const rows = master.rows.map((line, i) => ({...line, channel:i ? 'MFN' : 'AFN'}));
  const {facts} = warehouseProjection({...master, mode:'live', rows, warehouse});
  assert.deepEqual(facts.orders.map(line => [line.netSales, line.warehouseId]), [[48,'FBA-101'],[32,null]]);
});
