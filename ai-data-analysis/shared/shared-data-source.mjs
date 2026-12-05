import {hourlyPath, performancePath, reportRequest} from './tracker-reports.mjs';

const minute = 60000;
const productReport = 'ad_campaign_product_report';
const sharedReads = new Set(['/erp/sc/data/seller/lists', '/erp/sc/data/mws/orders']);
function reportArgs(tool, args) {
  if (tool === productReport) return {sort_field:'spends', sort_type:'desc', ...args};
  return args;
}
function goodReport(tool, value) {
  if (value == null || value.success === false || value.code != null && !['0','1','200'].includes(String(value.code))) return false;
  if (tool === productReport || tool === 'ad_campaign_keyword_report')
    return Array.isArray(value.data) && (value.recordsFiltered == null || Number.isSafeInteger(Number(value.recordsFiltered)));
  if (tool === 'ad_auth_shops') return Array.isArray(value) || Array.isArray(value.data);
  return true;
}

function matchingProductPage(store, args) {
  if (typeof args.search_text !== 'string' || !args.search_text.trim() || args.length !== 100 ||
      Object.keys(args).some(key => !['profile_id','search_text','report_date','page','length','sort_field','sort_type'].includes(key))) return;
  const rows = store.peek('lingxing-publication',productReport,[String(args.profile_id),args.report_date]);
  if (!rows) return;
  const offset = (args.page - 1) * args.length;
  // Existing tracker calculations also apply their exact ASIN or SKU check.
  const matches = rows.filter(row => row.asin === args.search_text || row.sku === args.search_text);
  return {data: matches.slice(offset,offset+args.length), recordsFiltered: matches.length};
}

export function sharedLingxingSource(client, store) {
  const originalReport = client.business?.bind(client) ?? client.report?.bind(client);
  const originalTracker = client.trackerTool?.bind(client) ?? originalReport;
  const source = {...client};
  source.rememberProducts = (profile,period,rows) =>
    store.remember('lingxing-publication',productReport,[String(profile),period],30*minute,rows);
  if (originalReport) {
    source.report = async (tool, args) => {
      const input = reportArgs(tool, args);
      const ttl = /^(ad_|advertising_)/.test(tool) ? 30*minute : 10*minute;
      return store.read('lingxing',tool,input,ttl,()=>originalReport(tool,input),{valid:value=>goodReport(tool,value)});
    };
    if (client.business) source.business = source.report;
  }
  if (originalTracker) source.trackerTool = async (tool, args) => {
    const input = reportArgs(tool,args);
    if (tool === productReport && !store.refreshing()) {
      const local = matchingProductPage(store,input);
      if (local) {
        store.note('lingxing',tool,'derived');
        return local;
      }
    }
    const ttl = /^(ad_|advertising_)/.test(tool) ? 30*minute : 10*minute;
    return store.read('lingxing',tool,input,ttl,()=>originalTracker(tool,input),{valid:value=>goodReport(tool,value)});
  };
  if (client.trackerRead || client.read) source.trackerRead = async (path,args) => {
    const {tool,args:input} = reportRequest(path,args);
    const read = client.trackerRead ?? client.read;
    if (path !== hourlyPath && path !== performancePath) return read.call(client,path,args);
    return store.read('lingxing',tool,input,10*minute,()=>read.call(client,path,args),
      {valid:value=>Array.isArray(value?.data?.list)});
  };
  if (client.read) source.read = (path,args) => sharedReads.has(path)
    ? store.read('lingxing',path,args,5*minute,()=>client.read(path,args),{valid:value=>Array.isArray(value?.data)})
    : client.read(path,args);
  return source;
}

export function sharedXiyouSource(xiyou, store) {
  return (tool,args) => store.read('xiyou',tool,args,24*60*minute,()=>xiyou(tool,args),{valid: value => typeof value === 'object' && value !== null});
}
