import {criticalCostIssues, summarize} from './finance-ledger.mjs';

const key = (...parts) => JSON.stringify(parts);
const amount = value => Number.isFinite(value) ? value || 0 : null;
const round = value => Number(value.toFixed(6));
const purchaseFees = ['purchase','head'];
const originalKinds = new Set(['warehouse','refund']);

export const financeReviewKey = (month,sid,currency) => key(month,String(sid),currency);

function orderItem(source) {
  const reference = String(source.reference || '').split(' · ')[0];
  return source.order && reference.startsWith('订单 '+source.order+' / ') ? reference : '';
}

function bookLine(line) {
  const sources = [];
  for (const [direction,entries] of [[1,line.incomeSources],[-1,line.costSources]]) {
    for (const row of entries || []) {
      const item = orderItem(row);
      const original = originalKinds.has(row.sourceKind) && row.sourceId;
      if (!original && !item) continue;
      const identity = original ? key(row.sourceKind,row.sourceId,row.reference) : key(row.order,item);
      sources.push({id:key(row.asin || line.asin || '',row.type,identity),asin:row.asin || line.asin || '',
        type:row.type,date:row.date,order:row.order,sourceKind:original ? row.sourceKind : undefined,
        sourceId:original ? row.sourceId : undefined,reference:row.reference,amount:amount(row.amount),direction});
    }
  }
  sources.sort((a,b)=>a.id.localeCompare(b.id));
  const candidates = new Set(sources.map(row=>row.asin).filter(Boolean));
  const asin = line.asin || (candidates.size===1 ? [...candidates][0] : '');
  const {netSales,profit} = summarize([line]);
  return {sku:line.sku,asin,productName:line.productName,netSales,profit,sources};
}

function coverageStart(coverage,month) {
  return (coverage || []).filter(span=>span.from?.slice(0,7)<=month && span.to?.slice(0,7)>=month)
    .map(span=>span.from.slice(0,7)<month ? month+'-01' : span.from).sort()[0] || '';
}

function revisionBook(finance,lines,month) {
  return {id:finance.snapshotId,asOf:finance.asOf,from:coverageStart(finance.orderCoverage,month),
    lines:lines.map(bookLine).sort((a,b)=>String(a.sku).localeCompare(String(b.sku)))};
}

function financialSignature(lines) {
  return JSON.stringify(lines.filter(line=>line.netSales || line.profit || line.sources.some(source=>source.amount))
    .map(line=>[line.sku,line.asin,line.netSales,line.profit,line.sources.filter(source=>source.amount)
      .map(source=>[source.id,source.amount,source.direction])]));
}

export function recordFinanceRevisions(saved,finance) {
  const result = {};
  const groups = Map.groupBy(finance.lines,line=>financeReviewKey(line.month,line.sid,line.currency));
  for (const [id,lines] of groups) {
    const [month] = JSON.parse(id);
    const current = revisionBook(finance,lines,month);
    const prior = saved?.[id];
    const comparable = current.from && current.from===prior?.current.from && current.asOf>=prior.current.asOf;
    const changed = comparable && financialSignature(current.lines)!==financialSignature(prior.current.lines);
    result[id] = {current,previous:comparable ? changed ? prior.current : prior.previous : undefined};
  }
  return result;
}

function sumBook(lines) {
  const netSales = round(lines.reduce((total,line)=>total+line.netSales,0));
  const profit = round(lines.reduce((total,line)=>total+line.profit,0));
  return {netSales,profit,margin:netSales>0 ? profit/netSales : null};
}

function compareSources(current,previous) {
  const old = Map.groupBy(previous?.sources || [],source=>source.id);
  const rows = [];
  for (const sources of Map.groupBy(current.sources,source=>source.id).values()) {
    const [source] = sources;
    const before = old.get(source.id) || [];
    if (sources.length!==1 || before.length>1 || source.amount===null) continue;
    const change = round((source.amount-(before[0]?.amount ?? 0))*source.direction);
    if (!change) continue;
    const unbooked = before[0]?.amount===null || before[0]?.amount===0 && purchaseFees.includes(source.type);
    const kind = before.length ? unbooked ? 'backfill' : 'correction' : 'new';
    rows.push({...source,sku:current.sku,before:before[0]?.amount ?? null,after:source.amount,amount:change,kind});
  }
  return rows;
}

export function compareFinanceRevision(baseline,lines,scope,{skuMatch='',exactSku='',asin=''} = {}) {
  if (!baseline || !lines.length) return null;
  const needle = skuMatch.trim().toLowerCase();
  const current = lines.map(bookLine);
  const nowBySku = new Map(current.map(line=>[line.sku,line]));
  const previous = baseline.lines.filter(line=>
    (!exactSku || line.sku===exactSku) &&
    (!asin || (line.asin || nowBySku.get(line.sku)?.asin)===asin) &&
    (!needle || `${line.sku || ''} ${line.asin || ''} ${line.productName || nowBySku.get(line.sku)?.productName || ''}`.toLowerCase().includes(needle)));
  const oldBySku = new Map(previous.map(line=>[line.sku,line]));
  const rows = current.flatMap(line=>compareSources(line,oldBySku.get(line.sku)))
    .map(row=>({...row,sid:String(scope.sid)}));
  const before = sumBook(previous), after = sumBook(current);
  const groups = new Map();
  for (const line of [...current,...previous]) {
    const id = line.asin || nowBySku.get(line.sku)?.asin || '';
    groups.set(line.sku,id);
  }
  const products = [...new Set(groups.values())].map(asin=>{
    const left = sumBook(previous.filter(line=>groups.get(line.sku)===asin));
    const right = sumBook(current.filter(line=>groups.get(line.sku)===asin));
    const backfill = rows.filter(row=>row.asin===asin && row.kind==='backfill').reduce((total,row)=>total+row.amount,0);
    return {asin,before:left,after:right,profitDelta:round(right.profit-left.profit),backfill:round(backfill)};
  }).filter(row=>row.before.netSales || row.after.netSales || row.before.profit || row.after.profit);
  const profitDelta = round(after.profit-before.profit);
  const backfill = round(rows.reduce((total,row)=>total+(row.kind==='backfill' ? row.amount : 0),0));
  const reconciled = round(rows.reduce((total,row)=>total+row.amount,0));
  return {baselineId:baseline.id,asOf:baseline.asOf,before,after,profitDelta,backfill,reconciled,
    unattributed:round(profitDelta-reconciled),products,rows};
}

export function financeReviewCostGaps(lines) {
  const result = {purchase:[],head:[]};
  for (const line of lines) {
    const critical = criticalCostIssues(line);
    const known = new Set(critical.map(row=>key(row.type,row.reference)));
    for (const row of critical) {
      result[row.type].push({...row,sid:String(line.sid),sku:line.sku,asin:row.asin || line.asin,recognizedSale:true});
    }
    for (const row of line.costSources || []) {
      const item = orderItem(row);
      if (!purchaseFees.includes(row.type) || amount(row.amount)!==null || !item || known.has(key(row.type,item))) continue;
      result[row.type].push({...row,sid:String(line.sid),sku:line.sku,asin:row.asin || line.asin,
        status:'金额待补',recognizedSale:false});
    }
  }
  return result;
}

export function financeReviewModelFacts(reconciliation,costGaps) {
  const pendingCosts = Object.fromEntries(purchaseFees.map(type=>{
    const rows = costGaps?.[type] || [];
    const zero = rows.filter(row=>row.status==='零值待核').length;
    return [type,{zero,missing:rows.length-zero,recognizedSale:rows.filter(row=>row.recognizedSale).length}];
  }));
  if (!reconciliation) return {comparison:'缺少同范围的可比快照，不推断变化原因',pendingCosts};
  const {before,after,profitDelta,backfill,reconciled,unattributed,rows} = reconciliation;
  const bookedRows = rows.filter(row=>row.kind==='backfill');
  const bookingByAccount = {};
  for (const row of bookedRows) bookingByAccount[row.type] = round((bookingByAccount[row.type] || 0)+row.amount);
  const vouchers = [...Map.groupBy(bookedRows,row=>row.sourceKind
    ? key(row.sid,row.sourceKind,row.sourceId) : key(row.sid,'order',row.order)).values()];
  const backfillOrders = vouchers.filter(([row])=>!row.sourceKind && row.order).length;
  const backfillOther = vouchers.length-backfillOrders;
  // The model gets short, response-local references. Original order and voucher IDs stay local.
  const backfillEvidence = Object.fromEntries(vouchers.slice(0,3).map((records,index)=>[
    'V'+(index+1),round(records.reduce((total,row)=>total+row.amount,0)),
  ]));
  return {comparison:'同范围账本凭证对比',before,after,profitDelta,backfill,bookingByAccount,
    backfillOrders,backfillOther,backfillEvidence,reconciled,unattributed,pendingCosts};
}
