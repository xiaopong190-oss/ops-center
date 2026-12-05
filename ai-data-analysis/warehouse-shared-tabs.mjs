import {AGE_BUCKETS, AGE_BUCKET_META, aggregateMoneyByCurrency, computeStorageFeeRatio, shiftMonth} from './warehouse-model.mjs';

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
    if (bill.processingStatus!=='Closed'||!['FBAStorageFee','FBALongTermStorageFee'].includes(bill.type)) continue;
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
