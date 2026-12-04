export const hourlyPath='/basicOpen/salesAnalysis/productPerformance/performanceTrendByHour';
export const performancePath='/bd/productPerformance/openApi/asinList';

export function trackerReads(){
  const active=new Map(),recent=new Map();
  return function readOnce(key,refresh,read){
    if(active.has(key))return active.get(key);
    const now=Date.now();
    for(const [id,entry] of recent)if(entry.expires<=now)recent.delete(id);
    if(!refresh&&recent.has(key))return recent.get(key).result;
    const run=Promise.resolve().then(read).then(result=>{
      if(result.status===200){
        recent.delete(key);
        recent.set(key,{result,expires:Date.now()+300000});
        if(recent.size>64)recent.delete(recent.keys().next().value);
      }
      return result;
    }).finally(()=>active.delete(key));
    active.set(key,run);
    return run;
  };
}

export async function readTrackerReport(read,path,params,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  try{return await read(path,params);}
  catch(error){
    if(!/网络请求失败|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(error.message))throw error;
    await pause(750);
    return read(path,params);
  }
}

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
export async function loadTrackerDays(read,{sid,asin,msku,byAsin,start,end,currency,requireCny=false}){
  const field=byAsin?'asin':'msku',value=byAsin?asin:msku;
  const reply=await read(performancePath,{sid,summary_field:field,search_field:field,search_value:[value],
    start_date:start,end_date:end,date_view_type:'day',date_view_order_type:1,offset:0,length:100,
    ...(currency?{currency_code:currency}:{})});
  const data=reply?.data;
  if(!Array.isArray(data?.list)||Number(data.total)>data.list.length)throw Error('每日产品表现未完整返回');
  const keys=['volume','order_items','sessions_total','amount','net_amount','nature_order_items','ad_order_quantity','spend','ad_sales_amount',
    'ads_sales_volume_quantity','impressions','clicks','gross_profit','b2b_amount','b2b_volume','b2b_order_items',
    'promotion_amount','promotion_volume','promotion_order_items','promotion_discount','return_amount','return_count','return_goods_count'];
  const seen=new Set();
  return data.list.map(row=>{
    const ids=byAsin?row.asins:row.price_list;
    if(!Array.isArray(ids)||!ids.length||ids.some(x=>String(x.sid)!==sid||(byAsin?x.asin:x.seller_sku)!==value)
      ||!/^\d{4}-\d{2}-\d{2}$/.test(row.rdate)||row.rdate<start||row.rdate>end||seen.has(row.rdate))throw Error('每日报表日期或商品范围不匹配');
    if(requireCny && !['CNY','RMB','¥','￥','CN¥'].includes(row.currency_code||row.currency_icon))throw Error('每日产品表现未确认人民币币种');
    seen.add(row.rdate);
    const values=Object.fromEntries(keys.map(k=>[k,row[k]==null||String(row[k]).trim()===''||!Number.isFinite(Number(row[k]))?null:Number(row[k])]));
    const rank=(level,category,value)=>{
      const rank=typeof value==='string'&&/^\d+$/.test(value.trim())?Number(value):value;
      if(typeof category!=='string'||!category.trim()||!Number.isSafeInteger(rank)||rank<1)return [];
      return [{level,category:category.trim().slice(0,120),rank}];
    };
    const small=Array.isArray(row.small_cate_rank)?row.small_cate_rank:[];
    const bsr=[...rank('major',row.rank_category,row.cate_rank),...small.flatMap(x=>rank('minor',x?.category,x?.rank))];
    return {date:row.rdate,...values,bsr};
  }).sort((a,b)=>a.date.localeCompare(b.date));
}

export async function loadTrackerWeeks(read,scope){
  const days=await loadTrackerDays(read,{...scope,currency:'CNY',requireCny:true});
  return trackerWeeks(days,scope);
}

export function trackerWeeks(days,scope){
  const byDate=new Map(days.map(row=>[row.date,row]));
  const fields={orders:'order_items',sessions:'sessions_total',units:'volume',sales:'amount',adSpend:'spend',
    adSales:'ad_sales_amount',adOrders:'ad_order_quantity',returns:'return_goods_count'};
  const weeks=[];
  for(let time=Date.parse(scope.start);time<=Date.parse(scope.end);time+=86400000){
    const day=new Date(time),date=day.toISOString().slice(0,10);
    if(!weeks.length||day.getUTCDay()===1)weeks.push({from:date,...Object.fromEntries(Object.keys(fields).map(k=>[k,0]))});
    const week=weeks[weeks.length-1],row=byDate.get(date);
    week.to=date;
    for(const [key,field] of Object.entries(fields)){
      const value=row?.[field];
      if(value==null)week[key]=null;
      else if(week[key]!=null)week[key]=Math.round((week[key]+(key==='adSpend'?Math.abs(value):value))*100)/100;
    }
  }
  return weeks;
}
