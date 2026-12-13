import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {mapLingxingShipment} from './domain.mjs';
import {collectSourceFreight} from './source-freight.mjs';
import {fulfillmentBoard} from './board.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'source-freight-')),store=openLogisticsStore(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  for(const sid of ['1','2']){
    store.upsertShipmentsPage(['FBA1','FBA2'].map(shipment_id=>mapLingxingShipment(
      {sid,shipment_id,create_date:'2026-10-01',orig_ship_to_address:{ship_to_country_code:'US'}},null,{sid})));
  }
  const item={sid:1,shipment_id:'FBA1',shipment_sn:'SP1',shipment_time:'2026-10-10',cost_source:'实际费用',logistics_cost_source:'实际费用'};
  const lines=[{...item,id:1,calculate_transportation_cost:'5.19'},{...item,id:2,calculate_transportation_cost:'8.81'},
    {...item,id:3,logistics_cost_source:'预估费用',calculate_transportation_cost:'99.00'}];
  const deliveries=[],charges=[];
  function add(sid,id,sn,value,currency='CNY'){
    deliveries.push({shipment_sn:sn,status:1,shipment_id_list:[{sid,shipment_id:id}],actual_total_fee:'9999.99'});
    charges.push({order_no:'FL'+sn,ref_order_no:sn,shipments:[id],fees:[
      {fee_type:1,logistics_fee:'777.00',logistics_fee_currency_list:[currency]},
      {fee_type:2,logistics_fee:value,logistics_fee_currency_list:[currency],other_fee:'123.00'}]});
  }
  const client={async report(name,args){
    if(name==='fba_head_freight_allocation_list')return {total:lines.length,list:lines};
    assert.deepEqual(args.seniorSearchList[0].search_value,['FBA1','FBA2']);
    const rows={get_delivery_order_list:deliveries,logistics_logistics_reconciliation_list:charges}[name];
    return {data:{total:rows.length,list:rows.slice(args.offset,args.offset+1)}};
  }};
  const run=()=>collectSourceFreight(client,store,Date.parse('2026-12-02'));
  const read=(sid='1',id='FBA1')=>store.listShipments({sid}).items.find(r=>r.fbaShipmentId===id).expense;
  return {store,lines,deliveries,charges,add,run,read};
}

test('发货单实付运费、商品分摊和本机草稿互相独立，同号不同店不串单',async t=>{
  const {store,add,run,read,lines,charges,deliveries}=fixture(t);
  add(1,'FBA1','SP1','15.01');
  add(1,'FBA2','SP2','0.00','');
  add(2,'FBA1','SP3','1409.40');
  lines.push({...lines[0],id:4,sid:2,shipment_sn:'SP3',calculate_transportation_cost:'0'});
  const sync=run();
  assert.equal(run(),sync);
  await sync;
  assert.equal(read().sourceFreight,'14.00');
  assert.equal(read().sourceRefs,'SP1');
  assert.equal(read().dispatchStatus,'已录入已分摊');
  assert.equal(read('1','FBA2').dispatchStatus,'未录入运费');
  assert.equal(read('2','FBA2').dispatchStatus,'未关联发货单');
  assert.equal(read('2').sourceFreight,'0.00');
  assert.equal(read('2').dispatchStatus,'已录入未分摊');
  assert.deepEqual(read('2').missing,[]);
  assert.equal(read('2').total,'1409.40');
  assert.equal(store.listShipments({pendingExpense:true}).total,2);
  assert.equal(store.listShipments({search:'SP3'}).total,1);
  store.saveShipmentExpense({sid:'1',fbaShipmentId:'FBA1',currency:'USD',unit:'kg',directFreight:'9',expectedVersion:0});
  assert.equal(read().localTotal,'9.00');
  assert.equal(read().total,'15.01');
  assert.deepEqual(fulfillmentBoard(store).expenses,['CNY 1424.41']);
  lines.push(lines[0]);await assert.rejects(run,/重复/);lines.pop();
  lines[0].calculate_transportation_cost='22.11';
  charges[0].fees[1].logistics_fee='99.99';
  deliveries.push(deliveries[0]);await assert.rejects(run,/重复/);
  assert.equal(read().total,'15.01');
  assert.equal(read().sourceFreight,'14.00');
});

test('多张发货单按币种相加，合并发货和混币待核，取消发货不回退到商品分摊',async t=>{
  const {add,run,read,deliveries,charges,store}=fixture(t);
  add(1,'FBA1','SP1','10.11','USD');
  add(1,'FBA1','SP2','0.22','USD');
  add(2,'FBA1','SP3','55.00');
  deliveries[2].shipment_id_list.push({sid:2,shipment_id:'FBA2'});
  await run();
  assert.deepEqual(fulfillmentBoard(store).expenses,['USD 10.33']);
  for(const id of ['FBA1','FBA2'])assert.equal(read('2',id).dispatchStatus,'合并发货待核');
  charges[1].fees[1].logistics_fee_currency_list=['CNY'];
  await run();
  assert.equal(read().dispatchStatus,'运费币种待核');
  assert.deepEqual(fulfillmentBoard(store).expenses,[]);
  deliveries[0].status=deliveries[1].status=3;
  await run();
  assert.equal(read().dispatchStatus,'未关联发货单');
  assert.equal(read().sourceFreight,'14.00');
  assert.equal(read().total,null);
});
