import {transportEvents} from './transport-events.mjs';

export function latestTrackingEvent(records){
  let latest=null;
  for(const r of records){
    const location=String(r.last_location_name||'').trim();
    const at=String(r.last_stayed_at||'').trim().replace('T',' ');
    if(!location||['-','--'].includes(location)||!/^\d{4}-\d\d-\d\d(?: \d\d:\d\d(?::\d\d)?)?$/.test(at)||at.startsWith('0000-'))continue;
    if(!latest||latest.at<at)latest={location,at};
  }
  return latest;
}

export async function collectTracking(client,store){
  const rows=store.db.prepare(`SELECT sid,fba_shipment_id id FROM shipments
    WHERE source_status IN ('IN_TRANSIT','SHIPPED') AND data_mode='live'`).all();
  const byId=new Map();
  for(const r of rows)byId.set(r.id,byId.has(r.id)?null:r.sid);
  const ids=[...byId.keys()],events=[],ports=[],checked=new Set();
  for(let i=0;i<ids.length;i+=40){
    const batch=ids.slice(i,i+40);
    let offset=0,total,expected;
    do{
      const {data}=await client.report('logistics_logistics_reconciliation_list',{offset,length:100,
        business_code_arr:['1'],seniorSearchList:[{search_field:'shipment_id',search_value:batch}]});
      total=Number(data?.total);
      if(data?.total==null||!Number.isSafeInteger(total)||total<0||!Array.isArray(data.list)||
        (expected!=null && expected!==total)||offset+data.list.length>total||(!data.list.length&&offset<total))throw Error('领星头程关联分页异常');
      expected=total;
      for(const row of data.list){
        const hits=(row.shipments||[]).filter(id=>batch.includes(id)&&byId.get(id));
        if(!hits.length||!row.order_no||!row.ref_order_no||checked.has(row.order_no+'|'+hits.join(',')))continue;
        checked.add(row.order_no+'|'+hits.join(','));
        const res=await client.report('logistics_head_order_detail',{order_no:row.order_no});
        const d=res.data;
        if(d?.head_logistics_info?.order_no!==row.order_no||d.head_logistics_info.ref_order_no!==row.ref_order_no)throw Error('领星物流单关联不一致');
        const event=latestTrackingEvent(d.head_logistics_tracking_info||[]);
        const port=transportEvents(d.head_logistics_info).find(entry=>entry.label==='到港');
        for(const id of hits){
          if(event)events.push([byId.get(id),id,event.location,event.at,row.order_no]);
          if(port)ports.push([byId.get(id),id,port.at]);
        }
      }
      offset+=data.list.length;
    }while(offset<total);
  }
  store.transaction(()=>{
    const save=store.db.prepare(`INSERT INTO source_tracking SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shipments WHERE sid=? AND fba_shipment_id=?)
      ON CONFLICT(sid,fba_shipment_id) DO UPDATE SET location=excluded.location,event_at=excluded.event_at,order_no=excluded.order_no
      WHERE excluded.event_at>=source_tracking.event_at`);
    for(const e of events)save.run(...e,e[0],e[1]);
    const savePort=store.db.prepare(`INSERT INTO source_port_arrivals SELECT ?,?,?
      WHERE EXISTS(SELECT 1 FROM shipments WHERE sid=? AND fba_shipment_id=?)
      ON CONFLICT(sid,fba_shipment_id) DO UPDATE SET arrived_at=MIN(arrived_at,excluded.arrived_at)`);
    for(const port of ports)savePort.run(...port,port[0],port[1]);
    store.saveCursor('all','source-tracking',{lastOffset:checked.size,completed:true});
  });
}
