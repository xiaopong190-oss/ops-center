export const costKeys = ['purchase','freight','storage','agedStorage','platform','ads','returns','other'];
const money = n => Math.round((n + Number.EPSILON) * 1e6) / 1e6;
export function summarize(lines) {
  if (new Set(lines.map(x => x.currency)).size > 1) throw new Error('财务汇总需要选定一种币种');
  const missing = [...new Set(lines.flatMap(x => x.missing || []))];
  const sum = (key, rows = lines) => money(rows.reduce((s,x) => s + (Number(x[key]) || 0),0));
  const covered = (key,rows) => rows.length && rows.every(x => Number.isFinite(x[key])) ? sum(key,rows) : null;
  const costs = Object.fromEntries(costKeys.map(key => [key,sum(key)]));
  const costTotal = money(Object.values(costs).reduce((a,b) => a+b,0));
  const sales = sum('sales'), netSales = money(sales - sum('refund')), units = sum('units');
  const contribution = money(netSales-costs.purchase-costs.freight-costs.platform-costs.returns);
  const lastMonth = lines.reduce((m,x) => x.month > m ? x.month : m,'');
  const closing = lines.filter(x => x.month === lastMonth);
  const returnUnits = covered('returnUnits',lines);
  return {sales,netSales,contribution,profit:money(netSales-costTotal),costTotal,units,returnUnits,
    returnRate:units && returnUnits != null ? returnUnits/units : null,
    cashPurchase:covered('cashPurchase',lines),cashFreight:covered('cashFreight',lines),
    inventoryValue:covered('inventoryValue',closing),costs,provisional:!lines.length || !!missing.length,missing};
}


export const requiredSaleCosts = {purchase:'采购成本',head:'头程'};
export function criticalCostIssues(line) {
  const costsBySale = new Map();
  for (const cost of line.costSources || []) {
    if (!Object.hasOwn(requiredSaleCosts,cost.type) || !cost.order || !cost.reference) continue;
    costsBySale.set(JSON.stringify([cost.type,cost.order,cost.reference.split(' · ')[0]]),cost.amount);
  }
  const issues = [];
  for (const sale of line.incomeSources || []) {
    if (sale.type!=='sales' || !(sale.amount>0) || !sale.order) continue;
    for (const type of Object.keys(requiredSaleCosts)) {
      const amount=costsBySale.get(JSON.stringify([type,sale.order,sale.reference]));
      const status=!Number.isFinite(amount) ? '缺失待补' : amount===0 ? '零值待核' : '';
      if (status) issues.push({...sale,type,status,amount:Number.isFinite(amount)?amount:null});
    }
  }
  return issues;
}

export const financePriorityNames = {P0:'优先处置',P1:'安排核查',P2:'继续观察'};
export function financeAlertGroups(lines) {
  const groups={P0:[],P1:[],P2:[]};
  for (const line of lines) {
    const identity={sid:line.sid,sku:line.sku,asin:line.asin};
    const byItem=new Map();
    for (const issue of line.costIssues || []) {
      const item=JSON.stringify([issue.order,issue.reference]);
      if (!byItem.has(item)) byItem.set(item,[]);
      byItem.get(item).push({...identity,...issue});
    }
    for (const rows of byItem.values()) {
      const priority=new Set(rows.map(row=>row.type)).size>1 ? 'P0' : 'P1';
      groups[priority].push(rows);
    }
    const gaps=(line.missing || []).filter(item=>!['已售采购','头程'].includes(item) &&
      !Object.values(requiredSaleCosts).some(label=>item.startsWith(label+' ')));
    if (gaps.length) groups.P2.push([{...identity,date:line.month,type:'coverage',status:'覆盖待核',
      amount:null,reference:gaps.join('、')}]);
  }
  return groups;
}


export function financeTableNumber(value) {
  const text=String(value??'').trim().replaceAll(',','').replaceAll('−','-');
  const amount=text.match(/^([+-]?)\s*(?:[A-Z]{3}\s+|[A-Z]{1,3}[$¥]|[$£€¥])?\s*(\d+(?:\.\d+)?)/);
  return amount ? Number(amount[1]+amount[2]) : null;
}

export function financeTableFilter(value,query,numeric) {
  const term=query.trim();
  if (!term) return true;
  if (numeric) {
    const match=term.match(/^(<=|>=|<|>|=)\s*([+-]?\d+(?:\.\d+)?)\s*%?$/);
    if (match) {
      const left=financeTableNumber(value),right=Number(match[2]);
      if (left==null) return false;
      return {'<=':left<=right,'>=':left>=right,'<':left<right,'>':left>right,'=':left===right}[match[1]];
    }
  }
  return String(value??'').normalize('NFKC').toLocaleLowerCase().includes(term.normalize('NFKC').toLocaleLowerCase());
}

export function financeSourceEntries(lines, collection) {
  return lines.flatMap(line=>(line[collection] || []).map(row=>({
    ...row, sid:line.sid, sku:line.sku, month:line.month, currency:line.currency,
    asin:row.asin || line.asin || '',
  })));
}

export function financeOriginUrl(value, origin) {
  if (typeof value!=='string' || !value) return null;
  let url;
  try { url=new URL(value,origin); } catch { return null; }
  return url.origin===origin && !url.username && !url.password && !url.hash &&
    url.pathname==='/api/finance/source' && ['kind','sid','id'].every(key=>url.searchParams.get(key))
    ? url : null;
}

export function publishedFinanceEntryKey(row) {
  const asin=row.asin==='待归属' ? '' : row.asin || '';
  return JSON.stringify([row.month,row.currency,row.sku,asin,row.type,row.date,row.reference]);
}

const adviceAccounts = {
  purchase:/采购|进货|商品成本|COGS/i,
  head:/头程|首程|物流|运费|运输/,
  fulfillment:/尾程|末程|配送|履约|物流|运费|运输/,
  storage:/仓储|存储费|库存持有|库存积压|储存费/,
  agedStorage:/仓储|存储费|库存持有|库存积压|储存费/,
  platform:/平台费|佣金/,
  ads:/广告|推广费|投放|ACOS|ROAS/i,
  refund:/退款|退货/,
  returns:/退货|退件|售后/,
  other:/其他费用/,
  sales:/销售额|销售数据|销售收入|净销|销量|销售表现/,
};

export function publishedFinanceAdviceEvidence(entry, lines, scope) {
  const scoped=lines.filter(row=>row.currency===scope.currency &&
    (scope.month==='ALL'||row.month===scope.month) &&
    (scope.sid==='ALL'||String(row.sid)===String(scope.sid)));
  const action=String(entry.action || '');
  const assessment=String(entry.assessment || '');
  const advice=action+' '+assessment;
  const tokens=new Set(advice.toUpperCase().match(/[A-Z0-9][A-Z0-9._/-]*/g) || []);
  const explicitAsins=new Set([...tokens].filter(token=>/^B[A-Z0-9]{9}$/.test(token)));
  const explicitSkus=new Set(scoped.map(row=>String(row.sku || '').toUpperCase())
    .filter(sku=>sku.length>=3&&tokens.has(sku)));
  const mentionedAccounts=text=>{
    const fees=Object.entries(adviceAccounts).filter(([,pattern])=>pattern.test(text)).map(([fee])=>fee);
    const specificHead=/头程|首程/.test(text), specificTail=/尾程|末程|配送|履约/.test(text);
    const specificAged=/长期仓储/.test(text), specificRegular=/常规仓储/.test(text);
    return fees.filter(fee=>!(fee==='head'&&specificTail&&!specificHead) &&
      !(fee==='fulfillment'&&specificHead&&!specificTail) &&
      !(fee==='storage'&&specificAged&&!specificRegular) && !(fee==='agedStorage'&&specificRegular&&!specificAged));
  };
  const actionFees=mentionedAccounts(action);
  const fees=actionFees.length ? actionFees : mentionedAccounts(assessment);
  const sources=[
    ...financeSourceEntries(scoped,'costSources'),
    ...financeSourceEntries(scoped,'incomeSources').filter(row=>row.type==='sales'||row.type==='refund'),
  ].filter(row=>(!explicitAsins.size||explicitAsins.has(String(row.asin).toUpperCase())) &&
    (!explicitSkus.size||explicitSkus.has(String(row.sku).toUpperCase())) &&
    (fees.length ? fees.includes(row.type) : row.type!=='sales') &&
    (row.order || row.sourceId || row.reference));
  const groups=Map.groupBy(sources,row=>JSON.stringify([String(row.sid),row.asin,row.type]));
  const candidates=[...groups.values()].map(rows=>{
    const [{sid,asin,type:fee}]=rows;
    const amounts=rows.filter(row=>Number.isFinite(row.amount));
    const amount=amounts.length ? money(amounts.reduce((sum,row)=>sum+(fee==='refund' ? -row.amount : row.amount),0)) : null;
    return {sid:String(sid),asin,fee,amount,missing:rows.length-amounts.length,rows};
  });
  candidates.sort((left,right)=>Number(Boolean(right.asin))-Number(Boolean(left.asin)) ||
    Math.abs(right.amount ?? 0)-Math.abs(left.amount ?? 0) || right.missing-left.missing);
  const takeRelevant=entries=>{
    const relevant=entries.filter(entry=>entry.missing || entry.rows.some(row=>row.amount!==0));
    return (relevant.length ? relevant : entries).slice(0,3);
  };
  const ranked=fees.length ? fees.flatMap(fee=>takeRelevant(candidates.filter(row=>row.fee===fee))) : takeRelevant(candidates);
  return {basis:fees.length ? 'mentioned-accounts' : 'ledger-context', entries:ranked};
}
