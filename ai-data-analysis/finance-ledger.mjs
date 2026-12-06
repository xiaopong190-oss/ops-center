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
