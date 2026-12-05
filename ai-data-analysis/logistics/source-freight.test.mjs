import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {mapLingxingShipment} from './domain.mjs';
import {collectSourceFreight} from './source-freight.mjs';

test('实际头程按店铺和货件分摊；预估排除、人工覆盖、异常分页保留原快照',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'source-freight-')),store=openLogisticsStore(dir);
  try{
    for(const sid of ['1','2'])store.upsertShipmentsPage([mapLingxingShipment({sid,shipment_id:'FBA1',create_date:'2026-10-01',orig_ship_to_address:{ship_to_country_code:'US'}},null,{sid})]);
    const item={sid:1,shipment_id:'FBA1',shipment_sn:'SP1',shipment_time:'2026-10-10',cost_source:'实际费用',logistics_cost_source:'实际费用'};
    const lines=[{...item,id:1,calculate_transportation_cost:'5.19'},{...item,id:2,calculate_transportation_cost:'8.81'},
      {...item,id:3,logistics_cost_source:'预估费用',calculate_transportation_cost:'99.00'}];
    const run=()=>collectSourceFreight({report:async()=>({total:lines.length,list:lines})},store,Date.parse('2026-12-02'));
    await run();
    const read=()=>store.listShipments({sid:'1'}).items[0].expense;
    assert.equal(read().total,'14.00');assert.equal(read().sourceRefs,'SP1');
    assert.equal(store.listShipments({pendingExpense:true}).total,1);
    lines.push(lines[0]);await assert.rejects(run,/重复/);assert.equal(read().total,'14.00');
    store.saveShipmentExpense({sid:'1',fbaShipmentId:'FBA1',currency:'CNY',unit:'kg',directFreight:'9',expectedVersion:0});
    assert.equal(read().total,'9.00');assert.equal(read().sourceFreight,'14.00');
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
