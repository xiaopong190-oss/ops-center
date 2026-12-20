import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {mapLingxingShipment} from './domain.mjs';
import {fulfillmentBoard} from './board.mjs';

test('Europe and UK customs are included in freight; local drafts never replace unsynced spend', () => {
  const dir=mkdtempSync(join(tmpdir(),'shipment-expense-'));
  const store=openLogisticsStore(dir);
  try {
    for(const sid of ['1','2']){
      store.upsertShipmentsPage([mapLingxingShipment({sid, shipment_id:'FBA1',
        orig_ship_to_address:{ship_to_country_code:'DE'}},null,{sid})]);
    }
    const input={sid:'1',fbaShipmentId:'FBA1',currency:'CNY',unit:'kg',unitPrice:'2.345'};
    const read=()=>store.listShipments({sid:'1'}).items[0].expense;
    const pending=()=>store.listShipments({sid:'1',pendingExpense:true}).total;
    store.saveShipmentExpense({...input,expectedVersion:0});
    assert.deepEqual(read().missing,['发货单待同步']);
    assert.equal(read().localTotal,null);
    assert.equal(pending(),1);
    assert.throws(()=>store.saveShipmentExpense({...input,expectedVersion:0}),/更新/);
    store.saveShipmentExpense({...input,expectedVersion:1,manualWeight:'10.1',otherFee:'1.20'});
    assert.deepEqual(read().missing,['发货单待同步']);
    assert.equal(read().localTotal,'24.88');
    assert.equal(pending(),1);

    // A legacy separate fee is preserved in storage but excluded from totals and future edits.
    store.db.prepare("UPDATE shipment_expenses SET customs_minor='500' WHERE sid='1'").run();
    const setCountry=store.db.prepare("UPDATE shipments SET dest_country=? WHERE sid='1'");
    for(const country of ['DE','GB','UK','US',null]){
      setCountry.run(country);
      assert.equal(read().localTotal,'24.88',country);
      assert.equal(pending(),1,country);
    }
    const board=fulfillmentBoard(store);
    assert.deepEqual(board.expenses,[]);
    assert.equal(board.rows.filter(row=>row.missing.length>0).length,2);
    assert.equal(store.listShipments({pendingExpense:true}).total,2);

    setCountry.run('GB');
    store.saveShipmentExpense({...input,expectedVersion:2,customsFee:'99.00',otherFee:'1.20'});
    assert.equal(store.db.prepare("SELECT customs_minor FROM shipment_expenses WHERE sid='1'").get().customs_minor,'500');
    store.db.prepare("UPDATE shipments SET weight_scaled='12000000',weight_unit='kg', settlement_blocked=0 WHERE sid='1'").run();
    assert.equal(read().localTotal,'29.34');
    store.db.prepare("UPDATE shipments SET weight_unit='lb' WHERE sid='1'").run();
    assert.equal(read().localTotal,null);
    assert.equal(pending(),1);
    store.saveShipmentExpense({...input,expectedVersion:3,unitPrice:'',directFreight:'120.50',otherFee:'1.20'});
    assert.deepEqual(read().missing,['发货单待同步']);
    assert.equal(read().localTotal,'121.70');
    assert.equal(pending(),1);
    store.saveShipmentExpense({...input,expectedVersion:4,directFreight:'0'});
    assert.equal(read().localTotal,'0.00');
    store.saveShipmentExpense({...input,expectedVersion:5,directFreight:'',manualWeight:'10'});
    assert.equal(read().localTotal,'23.45');
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
