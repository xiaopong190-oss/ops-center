import {listInboundFees} from './inbound-fees.mjs';
import {currencyDecimals,formatMinor,parseCurrencyToMinor} from './decimal.mjs';

function amounts(rows, currency, amount, sign=1n) {
  const sums=new Map();
  for (const r of rows) {
    const c=currency(r);
    sums.set(c,(sums.get(c)||0n)+sign*parseCurrencyToMinor(amount(r),c,{allowNegative:true}));
  }
  return [...sums].map(([c,n])=>c+' '+formatMinor(n,currencyDecimals(c)));
}

export function fulfillmentBoard(store, account) {
  const {items}=store.listShipments({account,limit:-1});
  const notes=new Map(store.db.prepare('SELECT * FROM shipment_followups').all().map(n=>[n.sid+':'+n.fba_shipment_id,n]));
  const fees=listInboundFees(store).filter(f=>!account || account==='all' || f.account_id===account);
  const shops=new Map(store.db.prepare('SELECT sid,shop_name,account_id FROM logistics_accounts').all().map(s=>[s.sid,s]));
  const shipmentKey=(sid,id)=>JSON.stringify([String(sid),id]);
  const ports=new Map(store.db.prepare('SELECT * FROM source_port_arrivals').all()
    .map(row=>[shipmentKey(row.sid,row.fba_shipment_id),row.arrived_at]));
  for(const cached of store.db.prepare('SELECT sid,fba_shipment_id,events_json FROM transport_event_cache').all()){
    const key=shipmentKey(cached.sid,cached.fba_shipment_id);
    const actual=JSON.parse(cached.events_json).filter(e=>e.label==='到港').map(e=>e.at).sort()[0];
    if(actual && (!ports.has(key) || actual<ports.get(key)))ports.set(key,actual);
  }
  const rows=items.map(s=>{
    const note=notes.get(s.sid+':'+s.fbaShipmentId);
    return {sid:s.sid,shop:shops.get(s.sid)?.shop_name,accountId:shops.get(s.sid)?.account_id??'sid-'+s.sid,id:s.fbaShipmentId,
      status:s.sourceStatus,createdDay:s.createdDay,shippedAt:s.shippedAt,portArrivedAt:ports.get(shipmentKey(s.sid,s.fbaShipmentId))??null,
      arrivalStatus:s.arrival.status,deviationDays:s.arrival.deviationDays,arrivalDay:s.arrival.actualLocalDay,
      promisedEnd:s.arrival.promisedEnd,fc:s.destFc,updated:s.sourceUpdatedAt,anomaly:['delayed','overdue'].includes(s.arrival?.status),blocked:s.settlementBlocked,receipt:s.receipt?.status||'数量待核',
      declared:s.receipt?.declared,received:s.receipt?.received,shipped:s.receipt?.shipped,short:s.receipt?.short,excess:s.receipt?.excess,
      expense:s.expense,currency:s.expense.dispatchCurrency,total:s.expense.total,missing:s.expense.missing,
      legs:s.legs.map(l=>({id:l.id,shipmentSn:l.shipmentSn,source:l.sourceCarrierName||l.sourceCarrierId,
        carrier:l.carrierName,tracking:l.trackingNo,binding:l.carrierBinding && {
          carrierId:l.carrierBinding.carrierId,manualTrackingNo:l.carrierBinding.manualTrackingNo,note:l.carrierBinding.note
        }})),
      carriers:[...new Set(s.legs.map(l=>l.carrierName).filter(Boolean))].join(' / '),
      tracking:[...new Set(s.legs.map(l=>l.trackingNo).filter(Boolean))].join(' / '),
      location:s.followup.location||'',eventAt:s.followup.eventAt||'',locationSource:s.followup.source,response:note?.response||'未登记',memo:note?.memo||'',version:note?.version||0};
  });
  return {rows,dispatchSyncedAt:store.getCursor('all','dispatch-freight')?.updated_at||null,freightSyncedAt:store.getCursor('all','source-freight')?.updated_at||null,expenses:amounts(rows.filter(r=>r.total!=null),r=>r.currency,r=>r.total),defects:amounts(fees,r=>r.currency,r=>r.amount,-1n)};
}
export function saveFollowup(store,body) {
  const {sid,id,location='',eventAt='',response,memo='',version}=body;
  if (!['未登记','待回复','已回复','需升级'].includes(response) || typeof location!=='string' || location.length>160 ||
      typeof memo!=='string' || memo.length>500 || typeof eventAt!=='string' ||
      (eventAt && !/^\d{4}-\d{2}-\d{2}$/.test(eventAt)) || (!!location.trim()!==!!eventAt)) throw Error('请核对跟进状态、地点及轨迹日期');
  return store.transaction(()=>{
    const previous=store.db.prepare('SELECT version FROM shipment_followups WHERE sid=? AND fba_shipment_id=?').get(sid,id);
    if ((previous?.version||0)!==version) throw Error('记录已更新，请刷新后重试');
    store.db.prepare(`INSERT INTO shipment_followups VALUES (?,?,?,?,?,?,1) ON CONFLICT(sid,fba_shipment_id)
      DO UPDATE SET location=excluded.location,event_at=excluded.event_at,response=excluded.response,memo=excluded.memo,version=shipment_followups.version+1`)
      .run(sid,id,location.trim(),eventAt,response,memo.trim());
    return {ok:true};
  });
}
