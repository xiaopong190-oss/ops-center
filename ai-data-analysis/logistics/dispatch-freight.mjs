import {normalizeCurrency, parseCurrencyToMinor} from './decimal.mjs';

const shipmentKey = (sid, id) => JSON.stringify([String(sid), id]);

async function readOrders(client, tool, ids, referenceField, extra = {}) {
  const records = new Map();
  let total;
  do {
    const {data} = await client.report(tool, {
      offset: records.size, length: 100, ...extra,
      seniorSearchList: [{search_field: 'shipment_id', search_value: ids}]
    });
    const count = Number(data?.total);
    if (data?.total == null || !Number.isSafeInteger(count) || count < 0 ||
        !Array.isArray(data.list) || (total != null && total !== count) ||
        records.size + data.list.length > count || (!data.list.length && records.size < count)) {
      throw Error('领星发货单运费分页不完整');
    }
    total = count;
    for (const row of data.list) {
      const reference = row[referenceField];
      if (!reference || records.has(reference)) throw Error('领星发货单或物流单编号缺失或重复');
      records.set(reference, row);
    }
  } while (records.size < total);
  return records;
}

// Only actual logistics fees belong here. SP totals also contain duties and other charges.
function actualFreight(orders) {
  let currency;
  let minor = 0n;
  for (const order of orders) {
    const fees = order.fees.filter(fee => Number(fee.fee_type) === 2);
    if (!fees.length) return {issue: '未录入运费'};
    let recorded = false;
    for (const fee of fees) {
      const amount = fee.logistics_fee;
      if (amount == null || amount === '' || Number(amount) === 0) continue;
      const codes = fee.logistics_fee_currency_list;
      const code = Array.isArray(codes) && codes.length === 1 && normalizeCurrency(codes[0]);
      if (!code || (currency && currency !== code)) return {issue: '运费币种待核'};
      recorded = true;
      currency = code;
      minor += parseCurrencyToMinor(amount, currency, {allowNegative:true});
    }
    if (!recorded) return {issue: '未录入运费'};
  }
  if (minor < 0n) return {issue: '运费调整待核'};
  return minor ? {minor, currency} : {issue: '未录入运费'};
}

export async function readDispatchFreight(client, store, window) {
  const shipments = store.db.prepare(`
    SELECT sid, fba_shipment_id AS id FROM shipments
    WHERE created_day BETWEEN ? AND ? ORDER BY sid, fba_shipment_id
  `).all(window.start, window.end);
  const ids = [...new Set(shipments.map(row => row.id))];
  const expenses = new Map(shipments.map(({sid,id}) => [shipmentKey(sid,id), {sid,id,refs:[]}]));
  for (let index = 0; index < ids.length; index += 80) {
    const batch = ids.slice(index, index + 80);
    const deliveries = await readOrders(client, 'get_delivery_order_list', batch, 'shipment_sn');
    const charges = await readOrders(client, 'logistics_logistics_reconciliation_list', batch, 'order_no', {business_code_arr:['1']});
    // The list exposes actual_total_fee including non-freight costs. Read its actual freight component by SP reference.
    const byDispatch = new Map();
    for (const order of charges.values()) {
      if (!order.ref_order_no || !Array.isArray(order.fees) || !Array.isArray(order.shipments)) {
        throw Error('领星物流对账缺少发货单关联或费用行');
      }
      if (!byDispatch.has(order.ref_order_no)) byDispatch.set(order.ref_order_no, []);
      byDispatch.get(order.ref_order_no).push(order);
    }
    for (const [sn, delivery] of deliveries) {
      if (Number(delivery.status) === 3) continue;
      if (!delivery.shipment_id_list?.length) throw Error('领星发货单缺少关联货件');
      const links = new Set();
      for (const link of delivery.shipment_id_list) {
        if (!link.sid || !link.shipment_id) throw Error('领星发货单关联缺少店铺或货件编号');
        links.add(shipmentKey(link.sid, link.shipment_id));
      }
      const orders = byDispatch.get(sn) || [];
      for (const key of links) {
        const expense = expenses.get(key);
        if (!expense || !batch.includes(expense.id)) continue;
        expense.refs.push(sn);
        if (links.size > 1 || orders.some(order => order.shipments.some(id => id !== expense.id))) {
          expense.issue = '合并发货待核';
          continue;
        }
        if (!orders.length || orders.some(order => !order.shipments.includes(expense.id))) {
          expense.issue = '发货单运费待核';
          continue;
        }
        const freight = actualFreight(orders);
        if (freight.issue) expense.issue = freight.issue;
        else if (expense.currency && expense.currency !== freight.currency) expense.issue = '运费币种待核';
        else {
          expense.currency = freight.currency;
          expense.minor = (expense.minor ?? 0n) + freight.minor;
        }
      }
    }
  }
  return [...expenses.values()];
}

export function replaceDispatchFreight(store, expenses) {
  store.db.exec('DELETE FROM dispatch_freight');
  const insert = store.db.prepare(`
    INSERT INTO dispatch_freight (sid,fba_shipment_id,refs,minor,currency,issue)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shipments WHERE sid=? AND fba_shipment_id=?)
  `);
  for (const {sid,id,refs,minor,currency,issue} of expenses) {
    const reason = refs.length ? issue : '未关联发货单';
    insert.run(sid,id,refs.join(','),reason ? null : minor,currency ?? null,reason ?? null,sid,id);
  }
}
