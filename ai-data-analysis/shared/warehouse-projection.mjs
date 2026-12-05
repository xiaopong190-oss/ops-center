import {buildWarehouseFacts, summarizeWarehouse, SCHEMA_VERSION} from '../warehouse-model.mjs';

// refundTotal belongs to the order; allocate it once across its product lines.
function warehouseOrders(rows) {
  const groups = Map.groupBy(rows, row => JSON.stringify([row.sid, row.orderId]));
  return [...groups.values()].flatMap(lines => {
    const total = lines.reduce((sum, row) => sum + Number(row.sales || 0), 0);
    const refund = Math.abs(Number(lines.find(row => row.refundTotal != null)?.refundTotal || 0));
    const digits = new Intl.NumberFormat('en', {style:'currency', currency:lines[0].orderCurrency || 'USD'})
      .resolvedOptions().maximumFractionDigits;
    const scale = 10 ** digits;
    let cumulative = 0, allocated = 0;
    return lines.map((row, index) => {
      cumulative += Number(row.sales || 0);
      const target = index === lines.length - 1 ? Math.round(refund * scale) :
        Math.round(refund * scale * (total ? cumulative / total : (index + 1) / lines.length));
      const deduction = (target - allocated) / scale;
      allocated = target;
      return {...row, lineId:row.itemId || String(index), orderDate:row.date, currency:row.orderCurrency,
        netSales:row.sales == null ? null : Number(row.sales) - deduction};
    });
  });
}

export function projectWarehouseOrders(rows) {
  return warehouseOrders(rows).map(row=>({...row,warehouseId:row.channel==='AFN'?'FBA-'+row.sid:null}));
}

export function warehouseProjection(master, {includeHighlights=true}={}) {
  let facts = master.warehouse?.schemaVersion === SCHEMA_VERSION ? master.warehouse : null;
  if (facts && master.mode === 'live' && Array.isArray(master.rows)) {
    const orders = projectWarehouseOrders(master.rows);
    facts = {...facts, orders};
  }
  if (!facts && master.mode === 'demo' && master.shops?.length && master.products?.length && master.to) {
    const orders = warehouseOrders(master.rows);
    facts = buildWarehouseFacts({...master, isDemo: true, sourceMode: 'demo', orders,
      asOf: master.to, returnEvents: master.returnEvents || []});
    facts.orderCoverage = {from: master.from, to: master.to};
    facts.sourceVersion = master.syncedAt;
  }
  const highlights = {};
  if (facts && includeHighlights) {
    for (const sid of ['ALL', ...master.shops.map(shop => String(shop.sid))]) {
      const {homeHighlight} = summarizeWarehouse(facts, {sid});
      highlights[sid] = homeHighlight;
    }
  }
  return {facts, highlights};
}
