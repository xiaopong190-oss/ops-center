import {LOGISTICS_DAY_MS} from './cadence.mjs';

export function transportEvents(info) {
  const events = [];
  const fields = [
    ['transportation_arrival_time', /海运|海派|海卡/.test(info.method_name || '') ? '到港' : '干线抵达'],
    ['pick_cabinet_time', '提柜'],
    ['delivery_date', '到仓（妥投）']
  ];
  for (const [field,label] of fields) {
    const at = String(info[field] || '').trim();
    if (/^[1-9]\d{3}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(at)) {
      events.push({label,at,order:info.order_no});
    }
  }
  return events;
}

export function shipmentTransportReader(store,client) {
  const pending = new Map();
  return async function read(sid,id) {
    const shipment = store.db.prepare('SELECT data_mode FROM shipments WHERE sid=? AND fba_shipment_id=?').get(sid,id);
    if (!shipment) throw Error('货件不存在');
    if (shipment.data_mode !== 'live' || !client?.report) return [];
    const cache = store.db.prepare('SELECT * FROM transport_event_cache WHERE sid=? AND fba_shipment_id=?').get(sid,id);
    if (cache && Date.now()-cache.checked_at < LOGISTICS_DAY_MS) return JSON.parse(cache.events_json);
    const key = JSON.stringify([sid,id]);
    if (!pending.has(key)) pending.set(key,collect().finally(()=>pending.delete(key)));
    return pending.get(key);
    async function collect() {
      const events = [], seen = new Set();
      let offset=0,total;
      do {
        const {data} = await client.report('logistics_logistics_reconciliation_list',{
          offset,length:100,business_code_arr:['1'],sids_arr:[sid],
          seniorSearchList:[{search_field:'shipment_id',search_value:[id]}]
        });
        total=Number(data?.total);
        if(data?.total==null || !Number.isSafeInteger(total) || total<0 || !Array.isArray(data.list) ||
            (!data.list.length && offset<total)) throw Error('头程单分页不完整');
        for(const row of data.list) {
          if (!row.shipments?.includes(id) || !row.order_no || !row.ref_order_no || seen.has(row.order_no)) continue;
          const {data:detail} = await client.report('logistics_head_order_detail',{order_no:row.order_no});
          const info = detail?.head_logistics_info;
          if(info?.order_no!==row.order_no || info.ref_order_no!==row.ref_order_no) throw Error('头程单关联不一致');
          seen.add(row.order_no);
          events.push(...transportEvents(info));
        }
        offset+=data.list.length;
      } while(offset<total);
      store.db.prepare(`INSERT OR REPLACE INTO transport_event_cache SELECT ?,?,?,?
        WHERE EXISTS(SELECT 1 FROM shipments WHERE sid=? AND fba_shipment_id=?)`).run(sid,id,Date.now(),JSON.stringify(events),sid,id);
      return events;
    }
  };
}
