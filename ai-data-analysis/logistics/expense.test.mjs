import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {mapLingxingShipment} from './domain.mjs';

test('per-shipment expense drafts, zero fees, weight changes, account isolation and optimistic writes', () => {
  const dir=mkdtempSync(join(tmpdir(),'shipment-expense-'));
  const store=openLogisticsStore(dir);
  try {
    for(const sid of ['1','2']) store.upsertShipmentsPage([mapLingxingShipment({sid, shipment_id:'FBA1',orig_ship_to_address:{ship_to_country_code:'DE'}},null,{sid})]);
    const input={sid:'1',fbaShipmentId:'FBA1',currency:'CNY',unit:'kg',unitPrice:'2.345',expectedVersion:0};
    const read=() => store.listShipments({sid:'1'}).items[0].expense;
    store.saveShipmentExpense(input);
    assert.deepEqual(read().missing,['代报关费','计费重量']);
    assert.equal(read().total,null);
    assert.throws(()=>store.saveShipmentExpense(input),/更新/);
    store.saveShipmentExpense({...input,expectedVersion:1,manualWeight:'10.1',customsFee:'0',otherFee:'1.20'});
    store.db.prepare("UPDATE shipments SET dest_country='US' WHERE sid='1'").run();
    store.saveShipmentExpense({...input,expectedVersion:2,manualWeight:'10.1',otherFee:'1.20'});
    assert.deepEqual(read().missing,[]);
    assert.equal(read().total,'24.88');
    assert.equal(store.listShipments({sid:'1',pendingExpense:true}).total,0);
    assert.throws(()=>store.saveShipmentExpense({...input,expectedVersion:3,customsFee:'5'}),/非欧洲/);
    store.db.prepare("UPDATE shipments SET dest_country='GB' WHERE sid='1'").run();
    assert.deepEqual(read().missing,['代报关费']);
    store.saveShipmentExpense({...input,expectedVersion:3,manualWeight:'10.1',customsFee:'0',otherFee:'1.20'});
    assert.equal(read().freight,'23.68');
    assert.equal(read().total,'24.88');
    assert.equal(store.listShipments({pendingExpense:true,limit:1}).total,1);
    assert.equal(store.listShipments({pendingExpense:true}).items[0].sid,'2');
    store.saveShipmentExpense({...input,expectedVersion:4,customsFee:'5'});
    store.db.prepare("UPDATE shipments SET weight_scaled='12000000',weight_unit='kg', settlement_blocked=0 WHERE sid='1'").run();
    assert.equal(read().total,'33.14');
    store.db.prepare("UPDATE shipments SET weight_unit='lb' WHERE sid='1'").run();
    assert.equal(read().total,null);
    assert.equal(store.listShipments({pendingExpense:true}).total,2);
    store.saveShipmentExpense({...input,expectedVersion:5,unitPrice:'',directFreight:'120.50',customsFee:'5',otherFee:'1.20'});
    assert.deepEqual(read().missing,[]);
    assert.equal(read().total,'126.70');
    assert.equal(store.listShipments({sid:'1',pendingExpense:true}).total,0);
    store.saveShipmentExpense({...input,expectedVersion:6,directFreight:'0',customsFee:'0'});
    assert.equal(read().total,'0.00');
    store.saveShipmentExpense({...input,expectedVersion:7,directFreight:'',manualWeight:'10',customsFee:'0'});
    assert.equal(read().total,'23.45');
  } finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
});
