import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const tuple = (...parts) => JSON.stringify(parts);
const same = (a,b) => String(a) === String(b);
const labels = {regular_storage:'常规仓储费',long_term_storage:'长期仓储费',return_processing:'退货处理费'};

async function archive(directory,file) {
  if (!directory) return null;
  try { return JSON.parse(await readFile(join(directory,file),'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function settlementRecord(row) {
  return {'凭证号':row.id,'结算批次':row.settlementId,'入账日期':row.postedDateLocale,'费用代码':row.type,
    '账单原币':row.currencyCode,'原始签名金额':row.currencyAmount,'结算状态':row.processingStatus};
}

export async function financeOrigin(master, directory, {kind,sid,id}) {
  if (!/^\d{1,12}$/.test(sid) || !id || id.length>512) return null;
  if (kind==='order') {
    const lines = (master.rows || []).filter(row=>same(row.sid,sid) && row.orderId===id);
    if (!lines.length) return null;
    const originals = await archive(directory,'orders-'+sid+'.json');
    const order = originals?.find(row=>same(row.sid,sid) && row.amazonOrderId===id);
    return {title:'原始订单', id, sid, sections:[
      {title:'领星销售订单',records:[{'订单号':id,'下单时间':order?.purchaseDateLocal??lines[0].date,
        '配送方式':order?.fulfillmentChannel??lines[0].channel,'订单状态':order?.orderStatus??lines[0].status}]},
      {title:'订单商品及领星交易金额',records:lines.map(row=>({'商品行':row.itemId,'ASIN':row.asin,'SKU':row.sku,'数量':row.quantity,
        '币种':row.orderCurrency,'销售额':row.sales,'采购':row.purchase,'头程':row.firstLeg,'尾程':row.fba,'平台费':row.commission}))}
    ]};
  }
  if (kind==='refund') {
    const event = master.warehouse?.returnEvents?.find(row=>same(row.sid,sid) && row.returnId===id);
    if (!event) return null;
    const originals = await archive(directory,'returns-'+sid+'.json');
    const item = originals?.flatMap(row=>row.amazonOrderId===event.orderId ? row.itemList || [] : []).find(row=>
      tuple(sid,event.orderId,row.md5New||row.md5||tuple(row.msku,row.afterType,row.afterTime,row.fid))===id);
    return {title:'原始退款和售后记录',id,sid,order:event.orderId,sections:[
      {title:'领星售后商品凭证',records:[{'类型':item?.afterType??event.eventKind??(event.refundAmount==null?'退货':'退款'),
        '售后时间':item?.afterTime??event.eventDate,'ASIN':item?.asin??event.asin,'SKU':item?.msku??event.sku,
        '币种':item?.currencyCode??event.currency,'原报表退款金额':item?.refundAmount??event.refundAmount,
        '实际退回件数':event.qty,'退货处理费':event.processingFee}]}
    ]};
  }
  if (kind==='settlement') {
    const annual=await archive(directory,'annual-details.json');
    const settlement=(annual?.bills || []).find(row=>same(row.sid,sid) && same(row.id,id));
    return settlement ? {title:'原始仓储结算账单',id,sid,sections:[{title:'仓库模块结算流水',records:[settlementRecord(settlement)]}]} : null;
  }
  if (kind!=='warehouse') return null;
  const bill = master.warehouse?.feeEntries?.find(row=>same(row.sid,sid) && String(row.sourceDetailId)===id);
  if (!bill) return null;
  const annual = await archive(directory,'annual-details.json');
  const settlements = (annual?.bills || []).filter(row=>same(row.sid,sid) && bill.settlementIds?.includes(String(row.id)));
  const sections = [{title:bill.settlementIds?.length?'财务账单与 MSKU 分摊差额':'仓库模块费用凭证',
    records:[{'账期':bill.period,'费用科目':labels[bill.feeType]??bill.feeType,'SKU':bill.sku,'币种':bill.currency,
      '记账金额':bill.amount,'账单来源':bill.allocationBasis??bill.source}]}];
  if (settlements.length) sections.push({title:'关联的原始仓储结算账单',records:settlements.map(settlementRecord)});
  const field = {regular_storage:'fba_storage_fee',long_term_storage:'long_term_storage_fee',return_processing:'shared_fba_transaction_customer_return_fee'}[bill.feeType];
  if (field && bill.sku) {
    const closed = annual?.msku?.[bill.period];
    const report = closed ? await archive(directory,'fees-'+sid+'.json') : null;
    const matches = (report || []).filter(row=>row.currency_code===bill.currency && row[field]!=null &&
      row.price_list?.some(p=>same(p.sid,sid) && p.seller_sku===bill.sku));
    const original = matches.filter(row=>Number(row[field])===-Number(bill.amount));
    if (original.length===1) {
      sections.push({title:'领星 MSKU 原报表字段',records:[{'SKU':bill.sku,'字段':field,'原始签名金额':original[0][field],'币种':bill.currency}]});
    }
  }
  return {title:'原始仓储或费用账单',id,sid,sections};
}
