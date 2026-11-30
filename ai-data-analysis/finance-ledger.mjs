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
