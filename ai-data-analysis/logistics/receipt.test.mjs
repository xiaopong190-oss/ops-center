import test from 'node:test';
import assert from 'node:assert/strict';
import {shipmentReceipt} from './receipt.mjs';
const receipt=(local,declared,received)=>shipmentReceipt({item_list:[{msku:'GGJ01',quantity_shipped_local:local,quantity_shipped:declared,quantity_received:received}]});
test('领星实发为零而有接收时不认定超收，保留申报与实发两个原值',()=>{
  const first=receipt(0,34,34);
  assert.equal(first.status,'收货相符（实发待核）');
  assert.deepEqual([first.shipped,first.declared,first.received,first.excess],[0,34,34,null]);
  assert.equal(receipt(108,108,108).status,'已收齐');
  assert.equal(receipt(0,20,34).status,'数量待核');
  assert.equal(receipt(30,34,34).excess,4);
});
