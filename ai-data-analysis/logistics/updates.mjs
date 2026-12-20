import {startDailyReads} from './cadence.mjs';
import { fetchDispatchIndex, FBA_SHIPMENT_LIST_PATH, normalizeShipmentRows } from './sync.mjs';

import {collectTracking} from './source-tracking.mjs';
import {collectSourceFreight} from './source-freight.mjs';
import {collectInboundFees,collectPlacementFees} from './inbound-fees.mjs';
import {isCancelledShipment, retentionWindow, shipmentCreatedDay} from './retention.mjs';

import {shipmentReceipt} from './receipt.mjs';
import {shipmentDestination} from './domain.mjs';

const MINUTE = 60_000;
const progressKey = 'shipment-modified-v4';

// Lingxing MCP returns Beijing civil time, usually to the minute.
export function modifiedTime(value) {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(:\d\d)?$/.exec(String(value));
  if (!match) throw Error('无法识别领星货件更新时间');
  return Date.parse(match[1] + 'T' + match[2] + (match[3] || ':59') + '+08:00');
}

export async function applyDueUpdates({client, store, now = Date.now(), stopped = () => false}) {
  const window = retentionWindow(now);
  const cutoff = now - 30 * MINUTE;
  const previous = Number(store.getCursor('all', progressKey)?.last_source_updated_at || 0);
  // Re-read overlapping minutes to cover equal timestamps and pagination movement.
  const floor = Math.max(0, previous - 5 * MINUTE);
  const existing = store.db.prepare('SELECT source_updated_at FROM shipments WHERE sid=? AND fba_shipment_id=?');
  const fillStatus = store.db.prepare('UPDATE shipments SET source_status=?, collected_at=? WHERE sid=? AND fba_shipment_id=? AND source_updated_at=? AND source_status IS NOT ?');
  const fillReceipt = store.db.prepare('UPDATE shipments SET receipt_json=?,collected_at=? WHERE sid=? AND fba_shipment_id=? AND receipt_json IS NOT ?');
  const fillCountry = store.db.prepare('UPDATE shipments SET dest_country=?, collected_at=? WHERE sid=? AND fba_shipment_id=? AND dest_country IS NULL');
  const groups = new Map();
  const unchanged = [];
  let offset = 0, lastTime = Infinity, expected;
  const seen = new Set();
  while (!stopped()) {
    const {data} = await client.read(FBA_SHIPMENT_LIST_PATH, {
      sid:'', start_date:window.start, end_date:window.end, offset, length:50, sort_field:'gmt_modified', sort_type:'desc'
    });
    const total = Number(data?.total);
    if (data?.total==null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.list) ||
        (expected!=null && total!==expected) || offset+data.list.length>total || (!data.list.length && offset < total))
      throw Error('领星货件更新分页异常');
    expected=total;
    for (const row of data.list) {
      const key=JSON.stringify([String(row.sid),row.shipment_id]);
      if(seen.has(key)) throw Error('领星货件更新分页重复');
      seen.add(key);
      const created = shipmentCreatedDay(row);
      if (!created) throw Error('领星货件缺少创建日期');
      if (created < window.start || created > window.end) continue;
      const time = modifiedTime(row.gmt_modified);
      if (!Number.isFinite(time) || time > lastTime) throw Error('领星货件更新时间顺序异常');
      lastTime = time;
      if (time > cutoff) continue;
      const sid = String(row.sid);
      if (!/^\d+$/.test(sid) || !row.shipment_id) throw Error('领星货件缺少店铺或货件编号');
      const version = row.last_update_time ?? row.update_time ?? row.gmt_modified;
      if (!isCancelledShipment(row.shipment_status) && existing.get(sid, row.shipment_id)?.source_updated_at === version) {
        const receipt = shipmentReceipt(row);
        unchanged.push({sid,id:row.shipment_id,version,receipt:receipt && JSON.stringify(receipt),
          country:time>=floor && shipmentDestination(row),
          status:time>=floor && String(row.shipment_status ?? '').trim().toUpperCase()});
        continue;
      }
      if (time < floor) continue;
      if (!groups.has(sid)) groups.set(sid, []);
      groups.get(sid).push(row);
    }
    offset += data.list.length;
    if (offset >= total) break;
  }
  const shipments = [];
  for (const [shopSid, rows] of groups) {
    if (stopped()) return 0;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const dispatchIndex = rows.some(row => !row.shipment_sn && !isCancelledShipment(row.shipment_status))
      ? await fetchDispatchIndex({client, shopSid, startDate:window.start, endDate:window.end, pageSize:100, pause}) : null;
    const normalized = await normalizeShipmentRows({client, shopSid, rows, dispatchIndex, pause});
    for (const shipment of normalized) shipments.push(shipment);
  }
  if (stopped()) return 0;
  return store.transaction(() => {
    store.pruneBefore(window.start);
    const collectedAt=new Date().toISOString();
    for (const {sid,id,version,receipt,country,status} of unchanged) {
      if(existing.get(sid,id)?.source_updated_at !== version) continue;
      if(receipt) fillReceipt.run(receipt,collectedAt,sid,id,receipt);
      if(country) fillCountry.run(country,collectedAt,sid,id);
      if(status) fillStatus.run(status,collectedAt,sid,id,version,status);
    }
    return store.upsertShipmentsPage(shipments,{cursor:{sid:'all',windowKey:progressKey,
      lastOffset:0,lastSourceUpdatedAt:String(cutoff),completed:true}}).insertedOrUpdated;
  });
}

export function startShipmentUpdates({client, store, busy, syncApi, configured = () => true}) {
  const shipmentCursor = store.getCursor('all', client.report ? progressKey : 'gateway-success');
  const status = {intervalHours:24, lastCheckedAt:shipmentCursor?.completed ? shipmentCursor.updated_at : null, error:null};
  const stopping = {value:false};
  const jobs = client.report ? [
    ['accounts', null, 'accountsError', async () => {
      const result = await client.report('amazon_marketplace_store_options', {});
      store.replaceAccounts(result.data.marketplace_store_list);
    }],
    ['shipments', progressKey, 'error', () => applyDueUpdates({client, store, stopped:() => stopping.value})],
    ['tracking', 'source-tracking', 'trackingError', () => collectTracking(client,store)],
    ['dispatch-freight', 'dispatch-freight', 'freightError', () => collectSourceFreight(client,store)],
    ['fees', 'inbound-defect-transactions', 'feeError', () => collectInboundFees(client,store)],
    ['placement', 'inbound-placement-transactions', 'placementError', () => collectPlacementFees(client,store)]
  ] : [['shipments', 'gateway-success', 'error', syncApi]];
  return startDailyReads({store, busy, configured, jobs, status, stopping});
}
