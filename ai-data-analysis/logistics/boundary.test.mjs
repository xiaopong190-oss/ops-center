import {queryCarrierRatings} from './rating.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLogisticsStore } from './store.mjs';
import { computeCarrierRatings } from './domain.mjs';
import { syncShopShipments, FBA_SHIPMENT_LIST_PATH, FBA_DISPATCH_LIST_PATH, FBA_SHIPMENT_DETAIL_PATH } from './sync.mjs';

const windowKey = '2026-06-01..2026-06-30';

async function openTestStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'shipment-boundaries-'));
  const store = openLogisticsStore(dir);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return store;
}

function shipment(i, sid = '101') {
  return {
    sid,
    shipment_id: 'FBA-' + i,
    shipment_sn: 'SN-' + i,
    carrier_id: 'C-' + sid,
    carrier_name: 'Carrier ' + sid,
    weight: '1.000',
    weight_unit: 'kg',
    source_version: 1,
    last_update_time: '2026-06-04T00:00:00Z'
  };
}

function sync(store, read, pageSize = 1) {
  return syncShopShipments({
    client: { read }, store, sid: '101', startDate: '2026-06-01', endDate: '2026-06-30',
    pageSize, pause: async () => {}
  });
}

test('提前空页保留最后成功游标，恢复后两票均入库', async t => {
  const store = await openTestStore(t);
  const rows = [shipment(1), shipment(2)];
  let interrupted = true;
  const read = (path, params) => {
    if (path === FBA_SHIPMENT_DETAIL_PATH) return { data: { shipment_sn: params.shipment_sn } };
    assert.equal(path, FBA_SHIPMENT_LIST_PATH);
    const list = interrupted && params.offset === 1 ? [] : rows.slice(params.offset, params.offset + 1);
    return { data: { total: rows.length, list } };
  };
  await assert.rejects(sync(store, read), /分页/);
  const cursor = store.getCursor('101', windowKey);
  assert.equal(cursor.last_offset, 1);
  assert.equal(cursor.completed, 0);
  interrupted = false;
  const resumed = await sync(store, read);
  assert.equal(resumed.resumedFromOffset, 1);
  assert.equal(store.getStats().shipmentCount, 2);
});

for (const pageCount of [200, 201]) {
  test('第 ' + pageCount + ' 页的发货单保留与货件、承运商的关联', async t => {
    const store = await openTestStore(t);
    const target = shipment(pageCount);
    delete target.shipment_sn;
    const read = (path, params) => {
      if (path === FBA_SHIPMENT_LIST_PATH) return { data: { list: [target], total: 1 } };
      if (path === FBA_DISPATCH_LIST_PATH) {
        const i = params.offset + 1;
        return { total: pageCount, data: [{ shipment_sn: 'SN-' + i, shipment_id: 'FBA-' + i }] };
      }
      assert.equal(path, FBA_SHIPMENT_DETAIL_PATH);
      return { data: { shipment_sn: params.shipment_sn, shipment_id: target.shipment_id } };
    };
    await sync(store, read);
    const row = store.db.prepare('SELECT shipment_sn FROM shipments WHERE sid = ? AND fba_shipment_id = ?')
      .get('101', target.shipment_id);
    assert.equal(row.shipment_sn, 'SN-' + pageCount);
    assert.deepEqual(store.listCarriers().map(c => c.id), ['C-101']);
  });
}

test('1025 行混合店铺分页：仅同步当前店铺，游标按源行数推进', async t => {
  const store = await openTestStore(t);
  const rows = Array.from({ length: 1025 }, (_, i) => shipment(i, i % 2 ? '202' : '101'));
  const offsets = [];
  const detailSns = new Set();
  const read = (path, params) => {
    if (path === FBA_SHIPMENT_DETAIL_PATH) {
      detailSns.add(params.shipment_sn);
      return { data: { shipment_sn: params.shipment_sn } };
    }
    assert.equal(path, FBA_SHIPMENT_LIST_PATH);
    offsets.push(params.offset);
    return { data: { total: rows.length, list: rows.slice(params.offset, params.offset + params.length) } };
  };
  await sync(store, read, 256);
  assert.deepEqual(offsets, [0, 256, 512, 768, 1024]);
  assert.deepEqual(detailSns, new Set(rows.filter(r => r.sid === '101').map(r => r.shipment_sn)));
  assert.equal(store.getStats().shipmentCount, 513);
  assert.deepEqual(store.listCarriers().map(c => c.id), ['C-101']);
  assert.equal(store.getCursor('101', windowKey).last_offset, 1025);
});

test('同页详情返回错误结构时，货件与游标均不落库', async t => {
  const store = await openTestStore(t);
  const read = (path, params) => {
    if (path === FBA_SHIPMENT_LIST_PATH) return { data: { total: 2, list: [shipment(1), shipment(2)] } };
    assert.equal(path, FBA_SHIPMENT_DETAIL_PATH);
    return { data: params.shipment_sn === 'SN-2' ? [] : { shipment_sn: 'SN-1' } };
  };
  await assert.rejects(sync(store, read, 2), /详情响应结构无效/);
  assert.equal(store.getStats().shipmentCount, 0);
  assert.ok(!store.getCursor('101', windowKey));
});

test('同一票的五个运输段仅贡献一个妥投样本，运费按全部运输段加权', () => {
  const legs = [1, 2, 3, 4, 5].map(weight => ({
    shipmentKey: '101:FBA-1',
    carrierId: 'C-101',
    routeLane: 'CN-US',
    serviceLevel: 'SEA',
    currency: 'USD',
    weightUnit: 'kg',
    arrivalStatus: 'on_time',
    weightNum: weight,
    effectiveFreightNum: weight * 2,
    hasVerifiedLiableDefect: true
  }));
  const [rating] = computeCarrierRatings(legs);
  assert.equal(rating.weightedUnitPrice, 2);
  assert.equal(rating.defectShipmentCount, 1);
  assert.equal(rating.totalShipments, 1);
  assert.equal(rating.denominator, 1);
  assert.equal(rating.sufficientSample, false);
});
test('取消同步清除当前履约数据，旧版本不能恢复，后续明确恢复时重新纳入', async t => {
  const store = await openTestStore(t);
  const row = {...shipment(1), shipment_status:'READY_TO_SHIP'};
  const read = (path, args) => path === FBA_SHIPMENT_LIST_PATH
    ? {data:{total:1,list:[row]}} : {data:{shipment_sn:args.shipment_sn}};
  await sync(store,read);
  assert.equal(store.getStats().shipmentCount,1);
  row.shipment_status='CANCELLED';
  row.source_version=2;
  await sync(store,read);
  assert.equal(store.getStats().shipmentCount,0);
  assert.equal(store.getStats().legCount,0);
  row.source_version=1;
  row.shipment_status='READY_TO_SHIP';
  await sync(store,read);
  assert.equal(store.getStats().shipmentCount,0);
  row.source_version=3;
  await sync(store,read);
  assert.equal(store.getStats().shipmentCount,1);
});

test('评级按结算时区处理三个月月末边界，并按服务商名录归并无编号承运段', async t => {
  const store = await openTestStore(t);
  const days = ['2024-02-28','2024-02-29','2024-05-31','2024-06-01'];
  const rows = days.map((day,index)=>({...shipment(index),gmt_create:day,carrier_name:'测试承运商',carrier_id:'UNASSIGNED'}));
  const read = (path,args) => path === FBA_SHIPMENT_LIST_PATH
    ? {data:{total:rows.length,list:rows.slice(args.offset,args.offset+args.length)}}
    : {data:{shipment_sn:args.shipment_sn}};
  await syncShopShipments({client:{read},store,sid:'101',startDate:'2024-02-01',endDate:'2024-06-01',pageSize:10,pause:async()=>{}});
  const {carrier} = store.createCarrier({name:'测试承运商',operator:'test'});
  const result = queryCarrierRatings(store,{now:'2024-05-30T16:00:00Z'});
  assert.equal(result.samplePeriod,'2024-02-29 至 2024-05-31');
  assert.equal(result.ratings.length,1);
  assert.equal(result.ratings[0].carrierId,carrier.id);
  assert.equal(result.ratings[0].totalShipments,2);
});
