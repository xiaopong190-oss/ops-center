import {AGE_BUCKETS, AGE_BUCKET_META, aggregateMoneyByCurrency, computeStorageFeeRatio, shiftMonth} from './warehouse-model.mjs';

// Settlement codes are kept separate from voucher display categories.
const voucherCategories = [
  ['FBAStorageFee', '常规仓储费', ['FBAStorageFee']],
  ['FBALongTermStorageFee', '长期库存费', ['FBALongTermStorageFee']],
  ['LowInventoryLevelFee', '低库存水平费', [
    'LowInventoryLevelFee', 'FBALowInventoryLevelFee', 'Low-inventory-level fee',
    'LowInventoryLevelFeeReimbursement', 'LowInventoryLevelFeeAdjustment'
  ]],
  ['FBAStorageUtilizationSurcharge', '库存利用率附加费', ['FBAStorageUtilizationSurcharge', 'StorageUtilizationSurcharge']],
  ['FBAOverageFee', '超量仓储费', ['FBAOverageFee', 'FBAStorageOverageFee']],
  ['FBARemovalFee', 'FBA 移除费', ['FBARemovalFee']],
  ['FBADisposalFee', 'FBA 弃置费', ['FBADisposalFee']],
  ['FBALiquidationFee', '移除货件费用（含清算）', ['FBALiquidationFee', 'LiquidationProcessingFee', 'LiquidationReferralFee']],
  ['FBAInboundConvenienceFee', 'FBA 入库配置费', ['FBAInboundConvenienceFee', 'FBAInventoryPlacementServiceFee']],
  ['FBAInboundTransportationFee', 'FBA 合作承运费', ['FBAInboundTransportationFee', 'AmazonPartneredCarrierShipmentFee']],
  ['FBAInboundDefectFee', 'FBA 入库缺陷费', ['FBAInboundDefectFee']],
  ['FBAInboundTransportationProgramFee', 'FBA 入仓手续费', ['FBAInboundTransportationProgramFee']],
  ['AWDStorageFee', 'AWD 仓储费', ['AWDStorageFee']],
  ['AmazonUpstreamProcessingFee', 'AWD 处理费', ['AmazonUpstreamProcessingFee', 'AWDProcessingFee']],
  ['AmazonUpstreamStorageTransportationFee', 'AWD 运输费', ['AmazonUpstreamStorageTransportationFee', 'AWDTransportationFee']],
  ['STARStorageFee', 'STAR 卫星仓仓储费', ['STARStorageFee', 'STARStorageBilling']],
  ['CapacityReservationBilling', '仓容预留费', ['CapacityReservationBilling']],
  ['FBACustomerReturnPerUnitFee', 'FBA 退货处理费', ['FBACustomerReturnPerUnitFee', 'CustomerReturnHRRUnitFee']],
  ['ReCommerceGradingAndListingFee', '退货分级与重新上架费', ['ReCommerceGradingAndListingFee']],
];
export const voucherLabels = new Map(voucherCategories.map(([id,label])=>[id,label]));
const voucherByCode = new Map(voucherCategories.flatMap(([id,,codes])=>codes.map(code=>[code.toLowerCase(),id])));
export const storageVoucherTypes = new Set(['FBAStorageFee','FBALongTermStorageFee']);
export const otherInventoryVoucherType = 'otherInventory';
export const removalFeeAmountCodes = new Set(['FeeAmount','feeAmount']);
const removalEvents = new Set(['RemovalShipment','RemovalShipmentAdjustment','RemovalShipmentEventList','RemovalShipmentAdjustmentEventList']);

export function voucherCategory(type, eventType) {
  if (removalFeeAmountCodes.has(type)) {
    return removalEvents.has(eventType) ? 'FBALiquidationFee' : undefined;
  }
  return voucherByCode.get(String(type??'').toLowerCase());
}

export const voucherBillType = row => voucherCategory(row.type,row.eventType) ?? row.type;
export const voucherAmount = value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value))
  ? null : Number(value);

const detailRequests = new Map();
export async function readWarehouseDetails(snapshot) {
  if (!detailRequests.has(snapshot)) {
    const endpoint = new URL('./annual-details.json',import.meta.url);
    if (snapshot) endpoint.searchParams.set('snapshot',snapshot);
    detailRequests.set(snapshot,fetch(endpoint).then(async response=>{
      if (!response.ok) throw Object.assign(new Error('仓库明细读取失败'),{status:response.status});
      return response.json();
    }).catch(error=>{
      detailRequests.delete(snapshot);
      throw error;
    }));
  }
  return detailRequests.get(snapshot);
}

export function filterWarehouseBills(bills, {sid='ALL',warehouseId='ALL',month='',currency=''}={}) {
  return bills.filter(row=>(!sid || sid==='ALL' || String(row.sid)===sid) &&
    (!warehouseId || warehouseId==='ALL' || warehouseId==='FBA-'+row.sid) &&
    row.postedDateLocale.startsWith(month) && (!currency || row.currencyCode===currency));
}

export function voucherProductMatch(inventory, query='') {
  const term = query.trim().toLowerCase();
  if (!term) return () => true;
  const identity = (sid,value) => JSON.stringify([String(sid),String(value).toLowerCase()]);
  const matched = new Set();
  for (const row of inventory) {
    if (!matchesStockProduct([row.asin,row.seller_sku,row.fnsku,row.product_name],term)) continue;
    for (const value of [row.seller_sku,row.fnsku]) {
      if (value) matched.add(identity(row.sid,value));
    }
  }
  return row => [row.sellerSku,row.fnsku,row.localSku].some(value=>
    value && (String(value).toLowerCase().includes(term) || matched.has(identity(row.sid,value))));
}

export function summarizeVoucherFees(details, {sid,warehouseId,skuQuery}={}) {
  const productMatch = voucherProductMatch(details.inventory,skuQuery);
  const months = new Map(details.reportingMonths.map(month=>[month,new Map()]));
  const currencies = new Set();
  for (const bill of filterWarehouseBills(details.bills,{sid,warehouseId}).filter(productMatch)) {
    const currenciesInMonth = months.get(bill.postedDateLocale.slice(0,7));
    if (!currenciesInMonth || !bill.currencyCode) continue;
    const currency = bill.currencyCode;
    currencies.add(currency);
    if (!currenciesInMonth.has(currency)) currenciesInMonth.set(currency,{
      closedCents:null,closedCount:0,unsettledCount:0,missingAmountCount:0,byType:new Map()
    });
    const totals = currenciesInMonth.get(currency);
    if (bill.processingStatus!=='Closed') {
      totals.unsettledCount++;
      continue;
    }
    totals.closedCount++;
    const type = voucherBillType(bill);
    if (!totals.byType.has(type)) totals.byType.set(type,null);
    const amount = voucherAmount(bill.currencyAmount);
    if (amount == null) {
      totals.missingAmountCount++;
      continue;
    }
    const cents = -Math.round(amount*100);
    totals.closedCents = (totals.closedCents ?? 0) + cents;
    totals.byType.set(type,(totals.byType.get(type) ?? 0) + cents);
  }
  return {months,currencies:[...currencies].sort()};
}

export const lingxingAgeFields = ['inv_age_0_to_90_days','inv_age_91_to_180_days','inv_age_181_to_270_days',
  'inv_age_271_to_365_days','inv_age_365_plus_days'];
export const inventoryQuantity = value => (typeof value==='number' || typeof value==='string' && /^\d+$/.test(value.trim())) &&
  Number.isSafeInteger(Number(value)) && Number(value)>=0 ? Number(value) : null;
export const matchesStockProduct = (fields, query) => fields.some(value=>String(value??'').toLowerCase().includes(query));

export function currentInventoryView(snapshot, {sid='ALL',warehouseId='ALL',ageBucket='ALL',skuQuery=''}={}) {
  const term = skuQuery.trim().toLowerCase();
  const rows = snapshot.inventory.filter(row=>(sid==='ALL'||String(row.sid)===sid) &&
    (warehouseId==='ALL'||warehouseId==='FBA-'+row.sid) &&
    matchesStockProduct([row.asin,row.seller_sku,row.fnsku,row.product_name],term));
  const groups = Map.groupBy(rows,row=>String(row.sid));
  const shops = new Map(snapshot.shops.map(shop=>[String(shop.sid),shop.name]));
  const activeBuckets = AGE_BUCKETS.filter(bucket=>ageBucket==='ALL'||bucket===ageBucket);
  const zones = [];
  const ageDistribution = [];
  let pending = 0;
  const availablePartial=rows.some(row=>inventoryQuantity(row.afn_fulfillable_quantity)==null);
  const available = rows.reduce((sum,row)=>sum+(inventoryQuantity(row.afn_fulfillable_quantity)??0),0);
  for (const row of rows) {
    if (lingxingAgeFields.slice(2).some(field=>inventoryQuantity(row[field])>0) &&
        [row.afn_fulfillable_quantity,row.afn_reserved_quantity,row.afn_unsellable_quantity].every(q=>inventoryQuantity(q)===0)) pending++;
  }
  for (const [bucketIndex,bucket] of AGE_BUCKETS.entries()) {
    const field = lingxingAgeFields[bucketIndex];
    const meta = AGE_BUCKET_META[bucket];
    const units = rows.reduce((sum,row)=>sum+(inventoryQuantity(row[field])??0),0);
    const known = Boolean(snapshot.cut) && (rows.length===0 || rows.some(row=>inventoryQuantity(row[field])!=null));
    const partial=rows.some(row=>inventoryQuantity(row[field])==null);
    ageDistribution.push({ageBucket:bucket,label:meta.label,color:meta.color,isAged:meta.isAged,units,known,partial});
  }
  const activeGroups=[...groups].filter(([,items])=>activeBuckets.some(bucket=>{
    const field=lingxingAgeFields[AGE_BUCKETS.indexOf(bucket)];
    return items.some(item=>inventoryQuantity(item[field])>0);
  }));
  for (const [gridZ,[storeId,items]] of activeGroups.entries()) {
    for (const [gridX,bucket] of activeBuckets.entries()) {
      const field=lingxingAgeFields[AGE_BUCKETS.indexOf(bucket)], meta=AGE_BUCKET_META[bucket];
      const quantities=items.map(item=>({sid:storeId,sku:item.seller_sku,qty:inventoryQuantity(item[field])}))
        .filter(item=>item.qty>0);
      if (!quantities.length) continue;
      zones.push({blockId:'FBA-'+storeId+'::'+bucket,warehouseId:'FBA-'+storeId,
        warehouseName:shops.get(storeId) || 'FBA-'+storeId,warehouseType:'FBA',ageBucket:bucket,ageLabel:meta.label,
        color:meta.color,isAged:meta.isAged,gridX,gridZ,units:quantities.reduce((sum,item)=>sum+item.qty,0),
        skuCount:new Set(quantities.map(item=>item.sku)).size,
        topSkus:quantities.sort((a,b)=>b.qty-a.qty).slice(0,3)});
    }
  }
  const total=ageDistribution.reduce((sum,row)=>sum+row.units,0);
  for (const row of ageDistribution) row.unitSharePct=total ? Math.round(row.units/total*1000)/10 : 0;
  const hasAvailable=snapshot.cut&&(rows.length===0||rows.some(row=>inventoryQuantity(row.afn_fulfillable_quantity)!=null));
  const hasAged=ageDistribution.some(row=>row.isAged&&row.known);
  return {date:snapshot.cut,available:hasAvailable?available:null,
    availablePartial,agedPartial:ageDistribution.some(row=>row.isAged&&row.partial),
    aged:hasAged?ageDistribution.reduce((sum,row)=>sum+(row.isAged?row.units:0),0):null,pending,zones,ageDistribution,total};
}

export function closedLedgerBuckets(bills) {
  const groups=new Map();
  for (const bill of bills) {
    if (bill.processingStatus!=='Closed'||!storageVoucherTypes.has(bill.type)) continue;
    const period=bill.postedDateLocale.slice(0,7), sid=String(bill.sid), currency=bill.currencyCode;
    const key=JSON.stringify([period,sid,currency,bill.type]);
    const item=groups.get(key)||{period,sid,currency,type:bill.type,cents:0};
    item.cents-=Math.round(Number(bill.currencyAmount)*100);
    groups.set(key,item);
  }
  return [...groups.values()];
}

export function overviewSettledFees(snapshot, summary, query) {
  if (!snapshot?.ledger || query.trim() || summary.filters.ageBucket!=='ALL') return null;
  const {sid, warehouseId}=summary.filters;
  if (warehouseId!=='ALL'&&!warehouseId.startsWith('FBA-')) return null;
  const rows=snapshot.ledger.filter(row=>(sid==='ALL'||row.sid===sid) &&
    (warehouseId==='ALL'||'FBA-'+row.sid===warehouseId));
  const month=summary.period.month;
  const scoped=rows.filter(row=>row.period===month);
  const fx=summary.fx;
  const money=rows=>aggregateMoneyByCurrency(rows.map(row=>({amount:row.cents/100,currency:row.currency})),fx);
  const regularStorageFee=money(scoped.filter(row=>row.type==='FBAStorageFee'));
  const aged=money(scoped.filter(row=>row.type==='FBALongTermStorageFee'));
  const totalStorageFee=money(scoped);
  const previous=money(rows.filter(row=>row.period===shiftMonth(month,-1)&&row.type==='FBALongTermStorageFee'));
  const currencies=[...new Set([...Object.keys(totalStorageFee.byCurrency),...Object.keys(summary.kpis.netSales.byCurrency)])];
  const currency=currencies.length===1?currencies[0]:fx.baseCurrency;
  const value=item=>currencies.length===1?(item.byCurrency[currency]??(item.hasData?0:null)):item.baseAmount;
  const regular=regularStorageFee.hasData?value(regularStorageFee):scoped.length?0:null;
  const longTerm=aged.hasData?value(aged):scoped.length?0:null;
  const total=value(totalStorageFee), net=value(summary.kpis.netSales);
  const last=value(previous);
  const momPct=last>0&&longTerm!=null?Math.round((longTerm-last)/last*10000)/100:null;
  const storageFeeRatio=computeStorageFeeRatio({regularFee:regular,longTermFee:longTerm,netSales:net,
    hasFeeData:total!=null&&(regular!=null||!regularStorageFee.hasData)&&(longTerm!=null||!aged.hasData),hasSalesData:net!=null});
  return {currency,regularStorageFee,totalStorageFee,storageFeeRatio,regular,longTerm,net,total,rows:scoped,
    longTermStorageFee:{...aged,primaryAmount:longTerm,previousPrimaryAmount:last,momPct},through:snapshot.counts.find(row=>row.period===month)?.end};
}

export function settledFeesInBase(ledgerFees, currency) {
  const known=ledgerFees.rows.length>0;
  const baseValue=item=>item.hasData?item.baseAmount:known?0:null;
  return {currency,regularStorageFee:baseValue(ledgerFees.regularStorageFee),
    longTermStorageFee:baseValue(ledgerFees.longTermStorageFee),totalStorageFee:baseValue(ledgerFees.totalStorageFee)};
}
