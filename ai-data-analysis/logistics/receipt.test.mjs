import test from 'node:test';
import assert from 'node:assert/strict';
import {shipmentReceipt} from './receipt.mjs';

test('货件商品保留领星 ASIN 和品名，SKU 对应多个 ASIN 时标记待核',()=>{
  const rows=[{msku:'sku-1',asin:'b012345678',product_name:'测试商品',quantity_shipped:2}];
  assert.equal(shipmentReceipt({item_list:rows}).items[0].asin,'B012345678');
  assert.equal(shipmentReceipt({item_list:rows}).items[0].name,'测试商品');
  const conflicting=shipmentReceipt({item_list:[...rows,{...rows[0],asin:'B012345679'}]}).items[0];
  assert.equal(conflicting.productConflict,true);
  assert.equal(conflicting.asin,undefined);
  assert.equal(conflicting.name,undefined);
});
const receipt=(local,declared,received)=>shipmentReceipt({item_list:[{msku:'GGJ01',quantity_shipped_local:local,quantity_shipped:declared,quantity_received:received}]});
test('领星实发为零而有接收时不认定超收，保留申报与实发两个原值',()=>{
  const first=receipt(0,34,34);
  assert.equal(first.status,'收货相符（实发待核）');
  assert.deepEqual([first.shipped,first.declared,first.received,first.excess],[0,34,34,null]);
  assert.equal(receipt(108,108,108).status,'已收齐');
  assert.equal(receipt(0,20,34).status,'数量待核');
  assert.equal(receipt(30,34,34).excess,4);
});
