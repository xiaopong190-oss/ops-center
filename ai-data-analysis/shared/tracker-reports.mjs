export const hourlyPath='/basicOpen/salesAnalysis/productPerformance/performanceTrendByHour';
export const performancePath='/bd/productPerformance/openApi/asinList';

export function reportRequest(path,args){
  if(path===hourlyPath)return {tool:'analytics_trend_hour_info',args:{...args,[args.summary_field]:args.summary_field_value}};
  const {sid,...rest}=args;
  return {tool:'query_product_performance_asin_lists',args:{...rest,sids:String(sid),query_order_profit:true}};
}

export async function loadTrackerPerformance(read,{sid,sku,asin,start,end,currency,includeReport=false}){
  const dimension=asin?'asin':'msku',value=asin||sku;
  const args={sid,start_date:start,end_date:end,summary_field:dimension,search_field:dimension,
    search_value:[value],offset:0,length:20,sort_field:'volume',sort_type:'desc',...(currency?{currency_code:currency}:{})};
  const result=await read(performancePath,args);
  const list=result?.data?.list;
  if(!Array.isArray(list))throw Error('领星产品表现响应缺少列表');
  let matches=list.filter(r=>{
    const ids=dimension==='asin'?r.asins:r.price_list;
    if(Array.isArray(r.sids) && r.sids.some(s=>String(s)!==sid))return false;
    if(Array.isArray(ids) && ids.length)return ids.some(x=>String(x.sid)===sid && (dimension==='asin'?x.asin:x.seller_sku)===value);
    return r[dimension]===value;
  });
  let resolvedSku=sku;
  if(!asin && !matches.length){
    const local=await read(performancePath,{...args,search_field:'local_sku'});
    const data=local?.data;
    if(!Array.isArray(data?.list) || Number(data.total)>data.list.length)throw Error('本地 SKU 候选不完整，请填写商品链接');
    matches=data.list.filter(row=>row.price_list?.some(v=>String(v.sid)===sid && v.local_sku===sku && v.seller_sku));
    if(matches.length===1){
      const variants=matches[0].price_list.filter(v=>String(v.sid)===sid && v.local_sku===sku);
      if(new Set(variants.map(v=>v.seller_sku)).size!==1)throw Error('本地 SKU 对应多个 MSKU，请填写商品链接');
      resolvedSku=variants[0].seller_sku;
    }
  }
  if(matches.length!==1)throw Error('领星产品表现未返回唯一匹配的店铺商品');
  const row=matches[0];
  const fields={orders:'order_items',units:'volume',sales:'amount',profit:'gross_profit',sessions:'sessions_total',
    adSpend:'spend',adSales:'ad_sales_amount',adOrders:'ad_order_quantity',returns:'return_goods_count'};
  const metrics={};
  for(const [key,field] of Object.entries(fields)){
    const v=row[field];
    metrics[key]=v!=null && String(v).trim()!=='' && Number.isFinite(Number(v))?Number(v):null;
  }
  if(metrics.adSpend!=null)metrics.adSpend=Math.abs(metrics.adSpend);
  if(Object.values(metrics).every(v=>v===null))throw Error('领星产品表现未返回可用指标');
  return {...metrics,...(includeReport?{report:row}:{}),resolvedSku,asin:asin||row.asin||null,currency:row.currency_icon||currency||''};
}
