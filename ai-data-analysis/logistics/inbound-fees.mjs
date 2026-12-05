import {retentionWindow} from './retention.mjs';
import {parseCurrencyToMinor, currencyDecimals, formatMinor} from './decimal.mjs';

function addDays(day, days) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0,10);
}

const defect = {table:'inbound_defect_transactions',type:'FBAInboundDefectFee',cursor:'inbound-defect-transactions',label:'缺陷费'};
const placement = {table:'inbound_placement_transactions',type:'FBAInboundConvenienceFee',cursor:'inbound-placement-transactions',label:'入库配置服务费'};

export const collectInboundFees = (client,store,now) => collectTransactions(client,store,defect,now);
export const collectPlacementFees = (client,store,now) => collectTransactions(client,store,placement,now);

async function collectTransactions(client, store, kind, now = Date.now()) {
  const window = retentionWindow(now), lines = new Map();
  for (let start = window.start; start <= window.end;) {
    const end = [addDays(start,59),window.end].sort()[0];
    let offset = 0, expected;
    do {
      const {data} = await client.report('settlement_sc_transaction_list',{
        startDate:start,endDate:end,offset,length:200,type:kind.type
      });
      const total = Number(data?.total);
      if (data?.total == null || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.records) ||
          (expected != null && total !== expected) || (!data.records.length && offset < total))
        throw Error('领星'+kind.label+'账单分页不完整');
      expected = total;
      for (const r of data.records) {
        const day = String(r.postedDateLocale).slice(0,10);
        if (r.type !== kind.type || !r.id || !r.sid || !r.settlementId || day < start || day > end)
          throw Error('领星'+kind.label+'账单缺少可核对的凭据');
        const amount = parseCurrencyToMinor(r.currencyAmount,r.currencyCode,{allowNegative:true});
        const key = String(r.sid)+'|'+r.id;
        if (lines.has(key)) throw Error('领星'+kind.label+'分页重复，稍后重试');
        lines.set(key,[String(r.sid),String(r.id),String(r.settlementId),String(r.amazonOrderId || ''),r.storeName || String(r.sid),
          r.postedDateLocale,r.currencyCode,formatMinor(amount,currencyDecimals(r.currencyCode))]);
      }
      offset += data.records.length;
      if (offset > total) throw Error('领星'+kind.label+'账单行数变化');
    } while (offset < expected);
    start = addDays(end,1);
  }
  store.transaction(() => {
    store.db.exec('DELETE FROM '+kind.table);
    const write = store.db.prepare('INSERT INTO '+kind.table+' VALUES (?,?,?,?,?,?,?,?)');
    for (const line of lines.values()) write.run(...line);
    store.saveCursor('all',kind.cursor,{lastOffset:lines.size,completed:true});
  });
}

export function listPlacementFees(store) {return listTransactions(store,placement);}
export function listInboundFees(store) {return listTransactions(store,defect);}

function listTransactions(store,kind) {
  return store.db.prepare(`SELECT t.*, COALESCE(a.account_id, 'sid-' || t.sid) AS account_id, (s.sid IS NOT NULL) AS matched FROM ${kind.table} t
    LEFT JOIN logistics_accounts a ON t.sid=a.sid
    LEFT JOIN shipments s ON t.sid=s.sid AND t.source_ref=s.fba_shipment_id
    WHERE ${kind===defect?"NOT EXISTS (SELECT 1 FROM cancelled_shipments c WHERE c.sid=t.sid AND c.fba_shipment_id=t.source_ref) AND":""} substr(t.posted_at,1,10) BETWEEN ? AND ? ORDER BY t.posted_at DESC,t.sid,t.line_id`).all(...Object.values(retentionWindow()));
}
