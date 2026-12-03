import test from 'node:test';
import assert from 'node:assert/strict';
import {freightUpdate,freightWriter} from './write-freight.mjs';
const input={id:'FBA1',sid:'1',sn:'SP1',amount:'23.45',currency:'CNY',version:1};
function fixture(){
  return {shipment_sn:'SP1',items:[{sid:1,shipment_id:'FBA1'}],status:1,logistics_list_type:1,
    head_logistics_list:{track_list:[{tracking_no:'T1'}],estimate_expenses_list:{other_fee_arr:[],price:'2'},
      actual_expenses_list:{other_fee_arr:[{fee_type_id:'12345678901234567890'}],tax_fee:'3',logistics_fee:'9.99',logistics_fee_currency:'CNY'}}};
}
test('只改实际运费，保留轨迹、税费、预估费用和长 ID',()=>{
  const d=fixture(),{order}=freightUpdate(d,input);
  const head=order.head_logistics_list;
  assert.deepEqual(head.tracking_list,d.head_logistics_list.track_list);
  assert.deepEqual(head.estimate_expenses_list,d.head_logistics_list.estimate_expenses_list);
  assert.deepEqual(head.actual_expenses_list,{...d.head_logistics_list.actual_expenses_list,logistics_fee:'23.45'});
  d.items.push({sid:1,shipment_id:'FBA2'});assert.throws(()=>freightUpdate(d,input),/多个货件/);
});
test('按保存版本回写，回读后确认，重试同金额不重复提交',async()=>{
  const d=fixture();let writes=0;
  const store={listShipments:()=>({items:[{sid:'1',fbaShipmentId:'FBA1',legs:[{shipmentSn:'SP1'}],expense:{version:1,freight:'23.45',currency:'CNY',unitPrice:'2.345',weight:'10'}}]})};
  const write=freightWriter(store,{freightApi:()=>({read:async()=>({data:d}),writeFreight:async o=>{writes++;d.head_logistics_list=o.head_logistics_list;}})});
  assert.ok((await write(input)).verified);assert.ok((await write(input)).verified);assert.equal(writes,1);
  await assert.rejects(write({...input,version:0}),/费用已变化/);
});
