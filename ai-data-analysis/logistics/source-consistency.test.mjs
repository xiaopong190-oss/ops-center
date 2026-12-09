import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {collectInboundFees,collectPlacementFees} from './inbound-fees.mjs';
import {collectTracking} from './source-tracking.mjs';
import {mapLingxingShipment} from './domain.mjs';
import {fulfillmentBoard} from './board.mjs';

test('缺陷费和轨迹分页失败后保留上次成功时间和明细，重试发布新数据',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'logistics-sources-'));
  const store=openLogisticsStore(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const now=Date.parse('2026-12-03T04:00Z');
  store.upsertShipmentsPage([mapLingxingShipment({sid:1,shipment_id:'F1',shipment_status:'IN_TRANSIT',create_date:'2026-12-01'},null,{sid:'1'})]);
  let fail=false,version=1;
  const client={async report(tool,args){
    if(tool==='settlement_sc_transaction_list'){
      if(args.startDate>'2026-06-03')return {data:{total:0,records:[]}};
      const record={type:args.type,id:'1',sid:1,settlementId:'S1',amazonOrderId:'F1',
        postedDateLocale:args.startDate,currencyAmount:String(-version),currencyCode:'USD'};
      return {data:{total:fail?2:1,records:args.offset?[]:[record]}};
    }
    if(tool==='logistics_logistics_reconciliation_list')return {data:{total:fail?2:1,
      list:args.offset?[]:[{shipments:['F1'],order_no:'O',ref_order_no:'R'}]}};
    return {data:{head_logistics_info:{order_no:'O',ref_order_no:'R',method_name:'海运',transportation_arrival_time:'2026-11-0'+(3-version)},head_logistics_tracking_info:[
      {last_location_name:'站点'+version,last_stayed_at:'2026-12-0'+version}]}};
  }};
  for(const [collect,key,query] of [
    [collectInboundFees,'inbound-defect-transactions','SELECT amount FROM inbound_defect_transactions'],
    [collectPlacementFees,'inbound-placement-transactions','SELECT amount FROM inbound_placement_transactions'],
    [collectTracking,'source-tracking','SELECT location FROM source_tracking']
  ]){
    version=1;fail=false;
    await collect(client,store,now);
    const rows=()=>store.db.prepare(query).all();
    const original=rows(),cursor=store.getCursor('all',key);
    assert.equal(original.length,1);
    assert.equal(cursor.completed,1);
    if(collect===collectTracking)assert.equal(fulfillmentBoard(store).rows[0].portArrivedAt,'2026-11-02');
    version=2;fail=true;
    await assert.rejects(collect(client,store,now),/分页/);
    assert.deepEqual(rows(),original);
    assert.deepEqual(store.getCursor('all',key),cursor);
    if(collect===collectTracking)assert.equal(fulfillmentBoard(store).rows[0].portArrivedAt,'2026-11-02');
    fail=false;
    await collect(client,store,now);
    assert.notDeepEqual(rows(),original);
    assert.ok(store.getCursor('all',key).updated_at>=cursor.updated_at);
    if(collect===collectTracking)assert.equal(fulfillmentBoard(store).rows[0].portArrivedAt,'2026-11-01');
  }
});
