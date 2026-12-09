function count(value) {
  if (value == null || !/^\d+$/.test(String(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function sum(values) {
  return values.every(v=>v !== null) ? values.reduce((a,b)=>a+b,0) : null;
}

export function shipmentReceipt(row) {
  if (!Array.isArray(row.item_list) || !row.item_list.length) return null;
  const groups = new Map();
  for (const item of row.item_list) {
    const sku = String(item.msku || item.fnsku || item.sku || '').trim();
    const asin = String(item.asin ?? '').trim().toUpperCase();
    const name = String(item.product_name || item.local_name || item.item_name || item.title || '').trim();
    const key = sku || Symbol();
    const part = {sku:sku || '未提供',shipped:count(item.quantity_shipped_local),declared:count(item.quantity_shipped),received:count(item.quantity_received)};
    const prior = groups.get(key);
    if (/^[A-Z0-9]{10}$/.test(asin)) part.asin=asin;
    if (name) part.name=name;
    if (prior) {
      if (prior.asin && part.asin && prior.asin!==part.asin) {
        delete part.asin;
        delete part.name;
        part.productConflict=true;
      } else if (prior.productConflict) {
        delete part.asin;
        delete part.name;
        part.productConflict=true;
      } else {
        if (prior.asin && !part.asin) part.asin=prior.asin;
        if (prior.name && !part.name) part.name=prior.name;
      }
      part.shipped=sum([prior.shipped,part.shipped]);
      part.received=sum([prior.received,part.received]);
    }
    groups.set(key,part);
  }
  const items=[...groups.values()];
  const shipped=sum(items.map(i=>i.shipped)), received=sum(items.map(i=>i.received));
  const declared=sum(items.map(i=>i.declared));
  const unknownDispatch=items.filter(i=>(i.shipped===0 || i.shipped===null) && i.received>0);
  const known=shipped !== null && received !== null && !unknownDispatch.length;
  const short=known ? items.reduce((n,i)=>n+Math.max(0,i.shipped-i.received),0) : null;
  const excess=known ? items.reduce((n,i)=>n+Math.max(0,i.received-i.shipped),0) : null;
  let status='数量待核';
  if (unknownDispatch.length && items.every(i=>i.received!=null && i.received===(i.shipped>0 ? i.shipped : i.declared))) {
    status='收货相符（实发待核）';
  } else if (known) {
    if (short && excess) status='SKU 收货差异';
    else if (excess) status='超收';
    else if (received === 0) status=(shipped || declared) ? '尚未接收' : '尚未发货';
    else status=short ? '部分接收' : '已收齐';
  }
  const receivingSince = row.receiving_time || (Array.isArray(row.date_info) ? row.date_info
    .filter(e=>e.status_name==='RECEIVING' && e.status_time).map(e=>e.status_time).sort()[0] : null);
  return {items,declared,shipped,received,short,excess,status,receivingSince:receivingSince || null};
}
