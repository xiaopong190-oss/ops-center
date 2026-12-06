import {createHash} from 'node:crypto';
import {costKeys,summarize} from '../finance-ledger.mjs';

const key = (...parts) => JSON.stringify(parts);
const monthOf = date => String(date || '').slice(0,7);
const known = value => value != null && value !== '' && Number.isFinite(Number(value));
const dayMs = 86400000;
const scaleFor = currency => 10 ** new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;

// One synthetic paid replenishment lot per active product in the shared demo.
// Payments are cash facts; they never enter recognized costs a second time.
export function workspacePayments(master) {
  if(Array.isArray(master.payments)) return master.payments;
  if(master.mode!=='demo' || !master.to) return undefined;
  const payments=[];
  for(const p of master.products || []) {
    for(const [type,unit] of [['purchase',p.cogs],['freight',p.head]]) {
      if(!known(unit) || !p.currency) continue;
      const qty=24, scale=scaleFor(p.currency);
      payments.push({id:['DEMO-PAY',master.to,p.sid,p.sku,type].join('/'),paidAt:master.to,
        sid:String(p.sid),sku:p.sku,currency:p.currency,type,amount:Math.round(qty*Number(unit)*scale)/scale,
        qty,source:'共享演示补货付款 · 24件/批'});
    }
  }
  return payments;
}

function splitAmount(amount,weights,currency) {
  const scale=scaleFor(currency), minor=Math.round(amount*scale);
  const total=weights.reduce((a,b)=>a+b,0);
  let consumed=0, allocated=0;
  return weights.map((weight,i)=>{
    consumed+=weight;
    const next=Math.round(minor*(total ? consumed/total : (i+1)/weights.length));
    const part=(next-allocated)/scale;
    allocated=next;
    return part;
  });
}

export function financeProjection(master,warehouse) {
  const shops=master.shops || [], rows=new Map(), products=master.products || [];
  const shopsById=new Map(shops.map(x=>[String(x.sid),x]));
  const byId=new Map(products.map(x=>[x.id,x]));
  const bySku=new Map(products.map(x=>[key(String(x.sid),x.sku),x]));
  const afterSalesCoverage=warehouse?.financeAfterSalesCoverage;
  const coveredDay=date=>afterSalesCoverage?.some(span=>date>=span.from && date<=span.to);
  const coveredMonth=m=>coveredDay(m+'-01') && coveredDay([new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).toISOString().slice(0,10),master.to].sort()[0]);
  function line(date,sid,sku,currency) {
    sid=String(sid); sku=sku || '待分摊'; currency=currency || shopsById.get(sid)?.currency || 'XXX';
    const month=monthOf(date), id=key(month,sid,sku,currency);
    if (!rows.has(id)) rows.set(id,{month,sid,sku,currency,units:0,sales:0,refund:0,
      ...Object.fromEntries(costKeys.map(k=>[k,0])),cashPurchase:null,cashFreight:null,inventoryValue:null,
      returnUnits:(afterSalesCoverage ? coveredMonth(month) : warehouse?.returnEvents) ? 0 : null,refs:[],missing:[]});
    return rows.get(id);
  }
  function add(row,field,value,label) {
    if (!known(value)) row.missing.push(label);
    else row[field]=(row[field] || 0)+Number(value);
  }
  function recordCost(row,type,amount,{date,order,reference,asin,sourceKind,sourceId}) {
    (row.costSources ??= []).push({type,date:String(date).slice(0,10),order,reference,asin,sourceKind,sourceId,amount:known(amount)?Number(amount):null});
  }
  const orderRows=(master.rows || []).filter(x=>!['cancelled','canceled','void','invalid','pending_payment','failed'].includes(String(x.status).toLowerCase()));
  const orderLines=new Map();
  for (const lines of Map.groupBy(orderRows,x=>key(String(x.sid),x.orderId)).values()) {
    const first=lines[0], sid=String(first.sid), currency=first.orderCurrency || shopsById.get(sid)?.currency || 'XXX';
    const weights=lines.map(x=>Math.max(0,Number(x.sales)||0));
    const refund=afterSalesCoverage && coveredDay(String(first.refundDate || first.date).slice(0,10)) ? 0 : lines.find(x=>known(x.refundTotal))?.refundTotal;
    const parts=splitAmount(Math.abs(Number(refund)||0),weights,currency);
    const fee=master.fees?.[sid+':'+first.orderId];
    const fees=fee ? splitAmount(Number(fee.amount),weights,fee.currency) : [];
    lines.forEach((x,i)=>{
      const r=line(x.date,sid,x.sku,currency);
      const ref='订单 '+x.orderId+' / '+(x.itemId ?? i+1);
      const display=value=>known(value)?String(value):'待补';
      if (Date.parse(master.to)-Date.parse(String(x.date).slice(0,10))<30*dayMs) r.immatureBatch=true;
      r.batchObservedUntil=master.to;
      r.refs.push(ref+' · '+currency+' 销售 '+display(x.sales)+'；来源签名金额：采购 '+display(x.purchase)+
        '，头程 '+display(x.firstLeg)+'，履约 '+display(x.fba)+'，平台 '+display(x.commission));
      (r.incomeSources ??= []).push({type:'sales',date:String(x.date).slice(0,10),order:x.orderId,
        reference:ref,asin:x.asin,quantity:x.quantity,amount:known(x.sales)?Number(x.sales):null});
      add(r,'units',x.quantity,'售出件数');add(r,'sales',x.sales,'销售金额');
      for(const [field,source,label] of [['purchase','purchase','已售采购'],['head','firstLeg','头程'],
        ['fulfillment','fba','履约'],['platform','commission','平台费']]) {
        const amount=known(x[source]) ? -Number(x[source]) : null;
        const logistics=field==='head'||field==='fulfillment';
        add(r,logistics?'freight':field,amount,label);
        if (logistics && amount!=null) add(r,field,amount);
        recordCost(r,field,amount,{date:x.date,order:x.orderId,reference:ref+' · '+label,asin:x.asin});
      }
      if (refund == null) r.missing.push('退款金额');
      if (parts[i]) {
        const dest=line(x.refundDate || x.date,sid,x.sku,currency);
        (dest.incomeSources ??= []).push({type:'refund',date:String(x.refundDate || x.date).slice(0,10),order:x.orderId,
          reference:ref+' · 订单退款分摊'+(!x.refundDate?'（暂按订单日）':''),asin:x.asin,amount:-parts[i]});
        add(dest,'refund',parts[i]);dest.refs.push(ref+' 退款分摊 '+parts[i]);
        if (!x.refundDate) dest.missing.push('退款入账日待核，暂按订单月');
      }
      if (fee) {
        const dest=line(x.date,sid,x.sku,fee.currency);add(dest,'other',fees[i]);
        dest.refs.push(ref+' 服务费按销售额分摊 '+fees[i]);
        recordCost(dest,'other',fees[i],{date:x.date,order:x.orderId,reference:ref+' · 服务费按销售额分摊',asin:x.asin});
      }
      orderLines.set(key(sid,x.orderId,x.sku),r);
    });
  }
  for (const f of new Map((warehouse?.feeEntries || []).map(x=>[x.sourceDetailId,x])).values()) {
    const r=line(f.period,f.sid,f.sku,f.currency);
    const field={regular_storage:'storage',long_term_storage:'agedStorage',return_processing:'returns'}[f.feeType] || 'other';
    recordCost(r,field,f.amount,{date:f.period,reference:f.sourceDetailId+' · '+(f.allocationBasis || '账单直归'),asin:f.asin,sourceKind:'warehouse',sourceId:String(f.sourceDetailId)});
    add(r,field,f.amount,'账单金额');r.refs.push(f.sourceDetailId+' · '+f.amount+' · '+(f.allocationBasis || '账单直归'));
  }
  for(const a of new Map((master.performance || []).map(x=>[x.id || key(x.linkId,x.from,x.to),x])).values()){
    const p=byId.get(a.linkId); if (!p || !a.from || !a.to) continue;
    const months=[],days=[];
    const start=Date.parse(a.from),end=Date.parse(a.to);
    for(let t=start;t<=end;){
      const d=new Date(t), boundary=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);
      months.push(d.toISOString().slice(0,7));days.push((Math.min(end+dayMs,boundary)-t)/dayMs);t=boundary;
    }
    const parts=splitAmount(Number(a.adSpend)||0,days,p.currency);
    months.forEach((m,i)=>{
      const r=line(m,p.sid,p.sku,p.currency);
      recordCost(r,'ads',known(a.adSpend)?parts[i]:null,{date:m,reference:'广告 '+a.id+' · '+a.from+' 至 '+a.to+' · 按覆盖天数 '+days[i]+' 分摊',asin:p.asin});
      add(r,'ads',known(a.adSpend)?parts[i]:null,'广告费');r.refs.push('广告 '+a.id+' · '+a.from+' 至 '+a.to+' · 按覆盖天数 '+days[i]+' 分摊 '+parts[i]);
    });
  }
  const snapshots=warehouse?.inventorySnapshots || [];
  const last=new Map();
  for(const s of snapshots){
    const id=key(monthOf(s.date),s.sid,s.sku,s.warehouseId);
    if(!last.has(id)||s.date>last.get(id)) last.set(id,s.date);
  }
  const unknownInventory=new Set();
  for(const s of snapshots){
    if(last.get(key(monthOf(s.date),s.sid,s.sku,s.warehouseId))!==s.date) continue;
    const p=bySku.get(key(String(s.sid),s.sku)), r=line(s.date,s.sid,s.sku,p?.currency);
    if(!known(p?.cogs)||!known(p?.head)||!known(s.availableQty)){unknownInventory.add(r);continue;}
    add(r,'inventoryValue',Number(s.availableQty)*(Number(p.cogs)+Number(p.head)));
    const ref='库存 '+s.date+' '+s.warehouseId+' · 采购成本加头程';
    if(!r.refs.includes(ref)) r.refs.push(ref);
  }
  for(const r of unknownInventory) r.inventoryValue=null;
  for(const p of new Map((master.payments || []).map(x=>[x.id,x])).values()){
    if(!p.paidAt || !['purchase','freight'].includes(p.type)) continue;
    const r=line(p.paidAt,p.sid,p.sku,p.currency);
    add(r,p.type==='purchase'?'cashPurchase':'cashFreight',p.amount,'实付金额');r.refs.push('实付 '+p.id+' · '+p.amount+' '+p.currency+(p.source?' · '+p.source:''));
  }
  for(const e of new Map((warehouse?.returnEvents || []).map(x=>[x.returnId,x])).values()){
    const cohort=orderLines.get(key(String(e.sid),e.orderId,e.sku));
    if(cohort) add(cohort,'returnUnits',e.qty,'退回件数');
    const r=line(e.eventDate,e.sid,e.sku,e.currency);
    if (afterSalesCoverage && coveredDay(e.eventDate)) {
      if (known(e.refundAmount) || e.eventKind==='退款') (r.incomeSources ??= []).push({type:'refund',date:e.eventDate,
        order:e.orderId,reference:'售后 '+e.returnId,sourceKind:'refund',sourceId:String(e.returnId),asin:e.asin,amount:known(e.refundAmount)?-Number(e.refundAmount):null});
      if (known(e.refundAmount)) add(r,'refund',e.refundAmount,'退款金额');
      else if (e.eventKind==='退款') r.missing.push('退款金额');
      r.periodReturnUnits=(r.periodReturnUnits || 0)+(Number(e.qty)||0);
      r.refs.push('领星售后 '+e.eventDate+' '+e.orderId+' · '+e.sku+' · 退款 '+(e.refundAmount??'—')+' · 退回 '+(e.qty??'待补')+' 件');
    }
    r.refs.push('退货 '+e.returnId+' · '+(e.qty??'待补')+'件');
    for(const field of ['processingFee','writeOff','recoveryValue']) {
      if(!known(e[field])) continue;
      const amount=Number(e[field])*(field==='recoveryValue'?-1:1);
      const label={processingFee:'处理费',writeOff:'报废损失',recoveryValue:'可回收价值冲回'}[field];
      recordCost(r,'returns',amount,{date:e.eventDate,order:e.orderId,reference:'售后 '+e.returnId+' · '+label,asin:e.asin,sourceKind:'refund',sourceId:String(e.returnId)});
      add(r,'returns',amount);
    }
    if(!known(e.processingFee) && !r.refs.some(ref=>ref.includes('shared_fba_transaction_customer_return_fee'))) r.missing.push('退货处理费');
    if(!cohort) r.missing.push('销售批次待匹配');
  }
  const lines=[...rows.values()].filter(x=>/^\d{4}-\d{2}$/.test(x.month));
  for(const r of lines) {
    if (master.mode==='demo' && r.month===monthOf(master.to) && Array.isArray(master.payments)) {
      r.cashPurchase ??= 0; r.cashFreight ??= 0;
    }
    if(afterSalesCoverage && coveredMonth(r.month)) r.periodReturnUnits ??= 0;
    if(afterSalesCoverage && !coveredMonth(r.month)) r.missing.push('售后期间覆盖不足');
    if(!warehouse?.feeEntries) r.missing.push('仓储账单');
    if(!master.performance) r.missing.push('广告账单');
    if(r.month<monthOf(master.from)||r.month>monthOf(master.to)||
      (r.month===monthOf(master.from)&&String(master.from).slice(8,10)!=='01')) r.missing.push('订单期间覆盖不足');
    if(r.returnUnits==null) r.missing.push('实物退货记录');
    r.missing=[...new Set(r.missing)];r.refs=[...new Set(r.refs)];
  }
  const orderCoverage=master.financeOrderCoverage || (master.from && master.to ? [{from:master.from,to:master.to}] : []);
  const snapshotId='FIN-'+createHash('sha256').update(JSON.stringify([master.syncedAt,lines])).digest('hex').slice(0,16);
  return {months:[...new Set(lines.map(x=>x.month))].sort(),sourceMode:master.mode,shops,lines,orderCoverage,afterSalesCoverage,asOf:master.to,snapshotId};
}

export function financeHighlights(finance) {
  const labels={purchase:'已售采购',freight:'物流履约',storage:'常规仓储',agedStorage:'长期库存费',platform:'平台费',ads:'广告',returns:'退货',other:'其他费用'};
  return Object.fromEntries(['all',...finance.shops.map(x=>String(x.sid))].map(sid=>{
    const rows=finance.lines.filter(x=>sid==='all' || x.sid===sid);
    const month=rows.filter(x=>x.units>0).map(x=>x.month).sort().at(-1) || rows.map(x=>x.month).sort().at(-1);
    const groups=Map.groupBy(rows.filter(x=>x.month===month),x=>x.currency);
    return [sid,[...groups].map(([currency,lines])=>{
      const {profit,provisional,costs}=summarize(lines);
      const largest=Object.entries(costs).sort((a,b)=>b[1]-a[1])[0];
      return {currency,month,profit,provisional,largest:largest[1]>0?labels[largest[0]]:'—'};
    })];
  }));
}
