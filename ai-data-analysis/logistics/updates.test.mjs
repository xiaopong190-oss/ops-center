import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {retentionWindow} from './retention.mjs';
import {applyDueUpdates, modifiedTime, startShipmentUpdates} from './updates.mjs';

test('delay tracks each source revision and account filtering precedes pagination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shipment-updates-'));
  const store = openLogisticsStore(dir);
  const rows = ['1','2','3'].map(sid => ({
    sid, shipment_status:sid==='2'?'IN_TRANSIT':'CLOSED', gmt_create:'2026-06-01 10:00', shipment_id:'FBA'+sid, shipment_sn:'SP'+sid, gmt_modified:'2026-12-01 16:00:00'
  }));
  const client = {async read(path, args) {
    if (path.endsWith('shipmentList')) return {data:{total:rows.length,list:rows}};
    return {data:{shipment_sn:args.shipment_sn}};
  }};
  try {
    const due = modifiedTime(rows[0].gmt_modified) + 1800000;
    assert.equal(await applyDueUpdates({client, store, now:due-1}), 0);
    assert.equal(await applyDueUpdates({client, store, now:due}), 3);
    assert.equal(await applyDueUpdates({client, store, now:due}), 0);
    const cursor=()=>store.getCursor('all','shipment-modified-v4');
    const success=cursor();
    const before=store.listShipments({sid:'1'}).items[0];
    rows[0].item_list=[{msku:'test',quantity_received:3,quantity_shipped_local:3,quantity_shipped:3}];
    const broken={read:async (_path,args)=>({data:{total:2,list:args.offset?[]:[rows[0]]}})};
    await assert.rejects(applyDueUpdates({client:broken,store,now:due+60000}),/分页异常/);
    for(const second of [{total:1,list:[]},{total:2,list:[rows[0]]},{total:null,list:[]}]){
      const unstable={read:async (_path,args)=>({data:args.offset?second:{total:2,list:[rows[0]]}})};
      await assert.rejects(applyDueUpdates({client:unstable,store,now:due+60000}),/分页/);
    }
    assert.deepEqual(cursor(),success);
    assert.deepEqual(store.listShipments({sid:'1'}).items[0].receipt,before.receipt);
    await applyDueUpdates({client,store,now:due+60000});
    assert.equal(store.listShipments({sid:'1'}).items[0].receipt.received,3);
    assert.equal(Number(cursor().last_source_updated_at),due+60000-1800000);
    rows[0].gmt_modified='2026-12-01 16:29:00';
    assert.equal(await applyDueUpdates({client, store, now:due+28*60000}), 0);
    assert.equal(await applyDueUpdates({client, store, now:due+29*60000}), 1);
    store.replaceAccounts([{store_list:[{store_id:1,seller_id:'A',store_name:'US'},
      {store_id:2,seller_id:'A',store_name:'CA'}, {store_id:3,seller_id:'B',store_name:'UK'}]}]);
    const page = store.listShipments({account:'A',limit:1,offset:1});
    assert.equal(page.total,2);
    const transit = store.listShipments({account:'A',sourceStatus:'IN_TRANSIT',limit:1});
    assert.equal(transit.total,1);
    assert.equal(transit.items[0].fbaShipmentId,'FBA2');
    assert.equal(transit.items[0].arrival.status,'unknown');
    assert.equal(store.listShipments({account:'B',sourceStatus:'IN_TRANSIT'}).total,0);
    assert.equal(store.listShipments({account:'A',sourceStatus:'IN_TRANSIT',offset:1}).total,1);
    assert.equal(store.listShipments({account:'A',status:'unknown',search:'fba2',limit:1}).total,1);
    store.db.exec("UPDATE shipments SET source_status=NULL WHERE sid='1'");
    await applyDueUpdates({client,store,now:due+29*60000});
    assert.equal(store.listShipments({sid:'1'}).items[0].sourceStatus,'CLOSED');
    assert.equal(page.items.length,1);
    assert.equal(store.listShipments({account:'B'}).items[0].sid,'3');
    assert.equal(store.listShipments({account:'missing'}).total,0);
    assert.equal(store.pruneBefore('2026-06-01'),0);
    assert.equal(store.pruneBefore('2026-06-02'),3);
    assert.equal(store.getStats().legCount,0);
    rows[0].gmt_modified='2026-12-02 15:00:00';
    assert.equal(await applyDueUpdates({client, store, now:modifiedTime('2026-12-02 16:00:00')}),0);
    assert.equal(store.getStats().shipmentCount,0);
    assert.deepEqual(retentionWindow(Date.parse('2026-08-31T08:00:00Z')), {start:'2026-02-28', end:'2026-08-31'});
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('服务重启后，从持久化的成功游标读取货件同步时间', async () => {
  const dir = mkdtempSync(join(tmpdir(),'logistics-last-success-'));
  const store = openLogisticsStore(dir);
  store.saveCursor('all','shipment-modified-v4',{lastOffset:0,completed:true});
  const saved = store.getCursor('all','shipment-modified-v4');
  const updates = startShipmentUpdates({store,client:{report(){}},busy:()=>true});
  try {
    assert.equal(updates.status.lastCheckedAt,saved.updated_at);
  } finally {
    await updates.stop();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
