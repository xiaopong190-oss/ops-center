const finite=v=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v));
export function hasOrderSnapshot(r){
  // Current synced records retain compatibility with older saved field sets.
  return r.syncStatus==='synced'||Number.isFinite(Date.parse(r.lastSuccessAt))&&Array.isArray(r.lines)&&r.lines.length>0&&r.lines.every(line=>/^[A-Z]{3}$/.test(line.orderCurrency||'')&&Number(line.quantity)>0&&['sales','purchase','firstLeg','commission','fba','profit','refundTotal','sourceCustomFee'].every(k=>finite(line[k])));
}
export function reconcileServiceOrders(orders,fees,rows){
  const groups={},issues=[];let counted=0,stale=0;
  for(const r of orders){
    const key=r.sid+':'+r.orderId;
    if(r.syncStatus!=='synced')issues.push({key,code:'sync_pending',message:r.error||'订单同步待核'});
    if(!hasOrderSnapshot(r))continue;
    const lines=rows.filter(l=>String(l.sid)===String(r.sid)&&l.orderId===r.orderId),fee=fees[key],currency=lines[0]?.orderCurrency;
    if(!lines.length||!lines.every(l=>l.orderCurrency===currency&&finite(l.profit))||!fee||fee.currency!==currency||!finite(fee.amount)){
      issues.push({key,code:'money_invalid',message:'快照、币种或服务费不完整，金额待核'});continue;
    }
    if(JSON.stringify(lines.map(({productName,operatorName,...l})=>l))!==JSON.stringify((r.lines||[]).map(({productName,operatorName,...l})=>l))){
      issues.push({key,code:'projection_mismatch',message:'订单明细与成功快照不一致'});
    }
    const gross=lines.reduce((s,l)=>s+Number(l.profit),0),service=Number(fee.amount);
    const g=groups[currency]??={orders:0,gross:0,service:0,net:0};g.orders++;g.gross+=gross;g.service+=service;g.net+=gross-service;
    counted++;if(r.syncStatus!=='synced')stale++;
  }
  for(const group of Object.values(groups))for(const k of ['gross','service','net'])group[k]=Math.round((group[k]+Number.EPSILON)*100)/100;
  return {registered:orders.length,counted,stale,groups,issues,balanced:!issues.some(i=>i.code!=='sync_pending')};
}
