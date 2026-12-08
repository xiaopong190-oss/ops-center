import {reconcileServiceOrders} from '../order-safety.mjs';
const pick=(r,keys)=>Object.fromEntries(keys.filter(k=>r?.[k]!==undefined).map(k=>[k,r[k]]));

// Enrich only already-redacted rows; never publish the original order's nested lines or errors.
export function projectPublishedOrderHealth(projected,workspace,alias){
  const originals=new Map((workspace.trackedOrders||[]).map(r=>[String(r.sid)+':'+alias(r.sid,r.orderId),r]));
  const trackedOrders=projected.trackedOrders.map(r=>{
    const original=originals.get(String(r.sid)+':'+r.orderId)||{};
    return {...r,lines:projected.serviceOrderRows.filter(l=>String(l.sid)===String(r.sid)&&l.orderId===r.orderId),
      ...pick(original,['consecutiveFailures','needsAttention']),
      ...(original.latestAfterSales?{latestAfterSales:pick(original.latestAfterSales,['fetchedAt','hasReturn','hasRefund','afterSaleCost'])}:{}),
      feeHistory:(original.feeHistory||[]).map(h=>({...pick(h,['at','version']),before:pick(h.before,['provider','amount','currency']),after:pick(h.after,['provider','amount','currency'])}))};
  });
  return {...projected,trackedOrders,orderReconciliation:reconcileServiceOrders(trackedOrders,projected.fees,projected.serviceOrderRows)};
}
