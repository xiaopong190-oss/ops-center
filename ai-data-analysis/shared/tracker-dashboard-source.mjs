import {trackerSnapshot} from './tracker-documents.mjs';

const fields=['order_items','volume','amount','sessions_total','spend'];
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value));

const measure=value=>{
  if(typeof value==='string'&&value.trim()!=='')value=Number(value);
  return Number.isFinite(value)?value:null;
};
function stageSummary(report){
  const {metrics,modules={}}=report,source=metrics?.report??{};
  const count=key=>Array.isArray(modules[key]?.rows)&&!modules[key].error?modules[key].rows.length:null;
  const freight=modules.shipments?.rows;
  const sum=idx=>Array.isArray(freight)&&!modules.shipments.error&&freight.every(row=>measure(row[idx])!=null)
    ?freight.reduce((total,row)=>total+measure(row[idx]),0):null;
  const weeks=Array.isArray(modules.weekly?.rows)&&!modules.weekly.error?modules.weekly.rows
    .filter(row=>validDate(row.from)&&validDate(row.to)).map(({from,to,...row})=>({from,to,
      ...Object.fromEntries(['orders','sessions','units','sales','adSpend','adSales','adOrders','returns'].map(key=>[key,measure(row[key])]))})):null;
  return {from:report.from,to:report.to,syncedAt:report.syncedAt,currency:metrics?.currency,weeks,
    views:measure(source.page_views_total),buyBox:measure(source.buy_box_percentage),impressions:measure(source.impressions),
    clicks:measure(source.clicks),grossProfit:measure(metrics?.profit),priorRating:measure(source.prev_star),
    available:measure(source.afn_fulfillable_quantity),inbound:measure(source.afn_total_inbound),
    shipped:sum(4),received:sum(5),rating:measure(source.avg_star),ratings:measure(source.reviews_count),
    reviews:count('reviews'),campaigns:count('campaigns'),keywords:count('keywords'),weekly:count('weekly'),
    adSpend:measure(metrics?.adSpend),adSales:measure(metrics?.adSales),adOrders:measure(metrics?.adOrders),
    returns:measure(metrics?.returns),orders:measure(metrics?.orders),units:measure(metrics?.units),
    sessions:measure(metrics?.sessions),sales:measure(metrics?.sales)};
}

export function projectTrackerDashboard(docs,shops){
  const currencies=new Map(shops.map(shop=>[String(shop.sid),shop.currency]));
  return Object.entries(docs).filter(([path])=>path.startsWith('links/')).flatMap(([,link])=>{
    const report=trackerSnapshot(link);
    if(!report)return [];
    const {sid,asin,sku}=link;
    const {syncedAt,from,to,metrics,modules={}}=report;
    const currency=currencies.get(sid);
    const symbol=/^[A-Z]{3}$/.test(currency??'')?new Intl.NumberFormat('en',{style:'currency',currency,currencyDisplay:'narrowSymbol'})
      .formatToParts(0).find(part=>part.type==='currency')?.value:null;
    const moneyMatches=Boolean(symbol)&&[currency,symbol].includes(String(metrics.currency??'').normalize('NFKC'));
    const entries=Array.isArray(modules.daily?.rows)&&!modules.daily.error?modules.daily.rows:[];
    const days=entries.filter(row=>validDate(row?.date)&&row.date>=from&&row.date<=to).map(row=>{
      const data=Object.fromEntries(fields.map(field=>{
        const value=row[field],money=field==='amount'||field==='spend';
        return [field,!Number.isFinite(value)||(money?!moneyMatches:value<0)?null:field==='spend'?Math.abs(value):value];
      }));
      return {date:row.date,...data};
    });
    const owners=modules.listingOwners?.rows;
    const shipments=modules.shipments?.rows;
    const progress=['copy','image','video'].flatMap(key=>Array.isArray(link.content?.[key])?link.content[key]:[]);
    return [{sid,asin,sku,currency,syncedAt,days,stage:stageSummary(report),
      owners:Array.isArray(owners)?[...new Set(owners.filter(value=>typeof value==='string'&&value.trim()).map(value=>value.trim()))]:undefined,
      shipmentCount:Array.isArray(shipments)?new Set(shipments.map(entry=>entry?.[0]).filter(Boolean)).size:undefined,
      manual:{contentDone:progress.length?progress.filter(state=>state==='done').length:undefined,promo:link.promo?.status}}];
  });
}
