import {retentionWindow} from './retention.mjs';
import {parseCurrencyToMinor, currencyDecimals, formatMinor} from './decimal.mjs';

function addDays(day, days) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0,10);
}

export async function collectInboundFees(client, store, now = Date.now()) {
  const window = retentionWindow(now), lines = new Map();
  for (let start = window.start; start <= window.end;) {
    const end = [addDays(start,59),window.end].sort()[0];
    let offset = 0, expected;
    do {
      const {data} = await client.report('settlement_sc_transaction_list',{
        startDate:start,endDate:end,offset,length:200,type:'FBAInboundDefectFee'
      });
      const total = Number(data?.total);
      if (data?.total == null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.records) ||
          (expected != null && total !== expected) || (!data.records.length && offset < total))
        throw Error('领星缺陷费账单分页不完整');
      expected = total;
      for (const r of data.records) {
        const day = String(r.postedDateLocale).slice(0,10);
        if (r.type !== 'FBAInboundDefectFee' || !r.id || !r.sid || !r.settlementId || day < start || day > end)
          throw Error('领星缺陷费账单缺少可核对的凭据');
        const amount = parseCurrencyToMinor(r.currencyAmount,r.currencyCode,{allowNegative:true});
        const key = String(r.sid)+'|'+r.id;
        if (lines.has(key)) throw Error('领星缺陷费分页重复，稍后重试');
        lines.set(key,[String(r.sid),String(r.id),String(r.settlementId),String(r.amazonOrderId || ''),r.storeName || String(r.sid),
          r.postedDateLocale,r.currencyCode,formatMinor(amount,currencyDecimals(r.currencyCode))]);
      }
      offset += data.records.length;
      if (offset > total) throw Error('领星缺陷费账单行数变化');
    } while (offset < expected);
    start = addDays(end,1);
  }
  store.transaction(() => {
    store.db.exec('DELETE FROM inbound_defect_transactions');
    const write = store.db.prepare('INSERT INTO inbound_defect_transactions VALUES (?,?,?,?,?,?,?,?)');
    for (const line of lines.values()) write.run(...line);
    store.saveCursor('all','inbound-defect-transactions',{lastOffset:lines.size,completed:true});
  });
}

export function listInboundFees(store) {
  return store.db.prepare(`SELECT t.*, COALESCE(a.account_id, 'sid-' || t.sid) AS account_id, (s.sid IS NOT NULL) AS matched FROM inbound_defect_transactions t
    LEFT JOIN logistics_accounts a ON t.sid=a.sid
    LEFT JOIN shipments s ON t.sid=s.sid AND t.source_ref=s.fba_shipment_id
    WHERE NOT EXISTS (SELECT 1 FROM cancelled_shipments c WHERE c.sid=t.sid AND c.fba_shipment_id=t.source_ref)
    AND substr(t.posted_at,1,10) BETWEEN ? AND ? ORDER BY t.posted_at DESC,t.sid,t.line_id`).all(...Object.values(retentionWindow()));
}
