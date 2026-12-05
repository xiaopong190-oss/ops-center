import test from 'node:test';
import assert from 'node:assert/strict';
import {transportEvents} from './transport-events.mjs';

test('头程节点区分海运和卡航，排除计划时间与空值',()=>{
  const info={order_no:'FL1',method_name:'海运',transportation_arrival_time:'2026-10-07',
    pick_cabinet_time:'2026-10-08 12:30',delivery_date:'2026-10-12',expected_arrival_date:'2026-10-01'};
  assert.deepEqual(transportEvents(info).map(e=>e.label),['到港','提柜','到仓（妥投）']);
  assert.equal(transportEvents({...info,method_name:'卡航'})[0].label,'干线抵达');
  assert.deepEqual(transportEvents({delivery_date:'0000-00-00',expected_arrival_date:'2026-10-01'}),[]);
});
