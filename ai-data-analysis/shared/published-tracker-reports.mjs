import {createHash,createHmac} from 'node:crypto';
import {publishedTrackerStages} from './published-tracker-stages.mjs';
import {trackerKeywordWindowStart} from './tracker-keyword-tracking.mjs';

const pick=(object,keys)=>Object.fromEntries(keys.split(' ')
  .filter(key=>object?.[key]!==undefined).map(key=>[key,object[key]]));
const scalar=value=>typeof value==='string'?value.slice(0,4000):typeof value==='number'&&Number.isFinite(value)?value:null;
const numericFields='orders units sales profit sessions adSpend adSales adOrders returns';
const reportFields='item_name product_create_time parent_asin buy_box_percentage page_views_total afn_fulfillable_quantity afn_total_inbound afn_inbound_shipped_quantity afn_inbound_receiving_quantity afn_inbound_working_quantity afn_reserved_quantity afn_unsellable_quantity fbm_quantity stock_up_num avg_star reviews_count prev_star comment_rate volume order_items amount gross_profit sessions_total spend ad_sales_amount ad_order_quantity promotion_volume promotion_order_items promotion_discount return_goods_count impressions clicks';
const dailyFields='date volume order_items sessions_total amount net_amount nature_order_items ad_order_quantity spend ad_sales_amount ads_sales_volume_quantity impressions clicks gross_profit b2b_amount b2b_volume b2b_order_items promotion_amount promotion_volume promotion_order_items promotion_discount return_amount return_count return_goods_count';
const columns={shipments:12,dispatch:4,warehouses:7,stockAge:7,afterSales:6,reviews:4,campaigns:5,keywords:5,fees:5,settlement:3,logs:2};
const safeKeys=(value,keys)=>Object.fromEntries(Object.entries(pick(value,keys)).map(([key,entry])=>[key,scalar(entry)]));
const cap=(value,max)=>Array.isArray(value)?value.slice(0,max):[];
const scopeOf=({sid,asin,sku})=>JSON.stringify([String(sid),asin,sku]);
const currencyCode=value=>typeof value==='string'&&/^[A-Z]{3}$/.test(value);
function publishedTrialCosts(value){
  const rows=cap(value.rows,30).filter(row=>Array.isArray(row)&&row.length===5&&
    ['cogs','head','fba'].includes(row[0])&&currencyCode(row[2])&&Number.isFinite(row[1])&&row[1]>=0&&
    Number.isSafeInteger(row[3])&&row[3]>0&&Number.isSafeInteger(row[4])&&row[4]>=row[3]);
  return {rows,...(value.error?{error:'本次领星试算成本未完整更新'}:{})};
}
function publishedKeywordPeriods(value,source){
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
  const date=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day);
  const terms=(rows,period)=>cap(rows,10000).filter(row=>typeof row?.text==='string'&&row.text.trim()).map(row=>{
    const result={text:row.text.slice(0,500),...Object.fromEntries(['orders','clicks','spend','sales'].map(key=>
      [key,Number.isFinite(row[key])&&row[key]>=0?row[key]:null]))};
    if(![2,3].includes(value.version))return result;
    const rankDate=date(row.rankDate)&&row.rankDate>=period.from&&row.rankDate<=period.to?row.rankDate:null;
    return {...result,impressions:Number.isSafeInteger(row.impressions)&&row.impressions>=0?row.impressions:null,
      abaRank:count(row.abaRank)||null,naturalRank:rankDate?count(row.naturalRank)||null:null,rankDate,
      ...(rankDate&&['sellersprite','xiyou'].includes(row.naturalRankSource)?{naturalRankSource:row.naturalRankSource}:{})};
  });
  const windowStart=Number.isFinite(Date.parse(source.to))?trackerKeywordWindowStart(source.to):source.from;
  const extended=value.version===3&&value.windowFrom===windowStart&&windowStart<source.from;
  const bounds=extended?windowStart:source.from;
  const dailyStart=bounds<windowStart?windowStart:bounds;
  const periods=(rows,max,daily=false)=>cap(rows,max).filter(row=>date(row?.from)&&date(row?.to)&&row.from>=(daily?dailyStart:bounds)&&row.to<=source.to&&row.from<=row.to&&(!daily||row.from===row.to))
    .map(row=>({from:row.from,to:row.to,searches:terms(row.searches,row),exact:terms(row.exact,row),
      searchIncomplete:row.searchIncomplete===true,exactIncomplete:row.exactIncomplete===true}));
  const listingDays=cap(value.listingDays,30).filter(row=>extended&&date(row?.date)&&row.date>=windowStart&&row.date<source.from)
    .map(row=>({...safeKeys(row,'date nature_order_items sessions_total'),bsr:cap(row.bsr,40).map(item=>safeKeys(item,'level category rank'))}));
  return {...(['range','unavailable','unlinked'].includes(value.status)?{status:value.status}:{}),
    ...(['ok','empty','unavailable','quota','unsupported','not_used','not_needed'].includes(value.rankSupplement)?{rankSupplement:value.rankSupplement}:{}),
    ...(['ok','empty','partial','waiting','unavailable'].includes(value.xiyouRankStatus)?{xiyouRankStatus:value.xiyouRankStatus,
      xiyouRankThrough:date(value.xiyouRankThrough)?value.xiyouRankThrough:null,
      xiyouUpdatedAt:Number.isFinite(Date.parse(value.xiyouUpdatedAt))?value.xiyouUpdatedAt:null}:{}),
    ...([2,3].includes(value.version)?{version:value.version,naturalRankStatus:['ok','empty','unavailable'].includes(value.naturalRankStatus)?value.naturalRankStatus:'unavailable'}:{}),
    currency:currencyCode(value.currency)?value.currency:null,excludedGroups:count(value.excludedGroups),unavailableProfiles:count(value.unavailableProfiles),
    rows:periods(value.rows,14),...(value.version===3?{daily:periods(value.daily,30,true),...(extended?{windowFrom:windowStart,listingDays}:{})}:{})};
}
function imageUrl(value){
  try{
    const url=new URL(value);
    if(url.origin==='https://image.distributetop.com'&&!url.username&&!url.password)return url.href;
  }catch{}
}
export const trackerStageKey=(sid,asin)=>createHash('sha256').update(JSON.stringify([String(sid),asin])).digest('hex');

export function projectPublishedTrackerReports(docs,roster,allowed,key){
  const scopes=new Set(roster.map(scopeOf)),approved=new Set(allowed);
  const alias=value=>typeof value==='string'&&value&&Buffer.isBuffer(key)
    ?'SN-'+createHmac('sha256',key).update(value).digest('hex').slice(0,20):null;
  return Object.entries(docs).flatMap(([path,link])=>{
    if(!path.startsWith('links/')||!link||!scopes.has(scopeOf(link))||!approved.has(trackerStageKey(link.sid,link.asin)))return [];
    const source=link.lingxingUpdate;
    if(!source?.metrics?.report||source.scope!==scopeOf(link)||source.metrics.asin!==link.asin||!Number.isFinite(Date.parse(source.syncedAt)))return [];
    const metrics={...safeKeys(source.metrics,numericFields+' asin resolvedSku currency'),report:safeKeys(source.metrics.report,reportFields)};
    if(currencyCode(source.metrics.report.currency_code))metrics.report.currency_code=source.metrics.report.currency_code;
    metrics.report.principal_names=cap(source.metrics.report.principal_names,50).map(scalar).filter(Boolean);
    for(const key of ['brands','categories'])metrics.report[key]=cap(source.metrics.report[key],50).map(scalar).filter(Boolean);
    metrics.report.small_image_url=imageUrl(source.metrics.report.small_image_url);
    metrics.report.price_list=cap(source.metrics.report.price_list,100).filter(row=>String(row?.sid)===String(link.sid))
      .map(row=>safeKeys(row,'sid local_sku seller_sku'));
    metrics.report.parent_asins=cap(source.metrics.report.parent_asins,50).filter(row=>String(row?.sid)===String(link.sid))
      .map(row=>safeKeys(row,'sid parent_asin'));
    metrics.report.asins=cap(source.metrics.report.asins,50).filter(row=>String(row?.sid)===String(link.sid)&&row.asin===link.asin)
      .map(row=>safeKeys(row,'sid asin amazon_url'));
    const modules={};
    for(const [name,entry] of Object.entries(source.modules??{})){
      if(!entry||!['daily','dailyCny','weekly','listingOwners',...Object.keys(columns)].includes(name))continue;
      if(entry.error){modules[name]={error:'本次领星数据未更新'};continue;}
      if(!Array.isArray(entry.rows))continue;
      const rows=cap(entry.rows,2000).map(row=>{
        if(name==='daily')return {...safeKeys(row,dailyFields),bsr:cap(row?.bsr,40).map(item=>safeKeys(item,'level category rank'))};
        if(name==='dailyCny')return safeKeys(row,'date amount spend ad_sales_amount');
        if(name==='weekly')return safeKeys(row,'from to '+numericFields);
        if(name==='listingOwners')return scalar(row);
        const values=cap(row,columns[name]).map(scalar);
        if(name==='afterSales')values[0]=alias(values[0]);
        if(name==='logs')values[1]=null;
        return values;
      });
      modules[name]={rows};
    }
    if(source.modules?.trialCosts)modules.trialCosts=publishedTrialCosts(source.modules.trialCosts);
    if(source.modules?.keywordTracking)modules.keywordTracking=publishedKeywordPeriods(source.modules.keywordTracking,source);
    const trialMetrics=source.trialMetrics?{...safeKeys(source.trialMetrics,numericFields+' currency'),
      report:currencyCode(source.trialMetrics.report?.currency_code)?{currency_code:source.trialMetrics.report.currency_code}:{}}:undefined;
    return [{...safeKeys(source,'from to range scope syncedAt currency closedThrough'),metrics,modules,stages:publishedTrackerStages(link),
      ...(trialMetrics?{trialMetrics}:{}),
      warning:source.warning?'部分领星报表未更新':'',hours:cap(source.hours,24).map(row=>safeKeys(row,'hour orders units sales'))}];
  });
}
