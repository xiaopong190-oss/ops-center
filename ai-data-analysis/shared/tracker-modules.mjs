// Each query is restricted to the operator's shop and resolved product.
async function pages(call,tool,args,kind){
  const result=[];
  for(let offset=0;;){
    const size=100;
    const page=kind==='ship'?{offset:String(offset),length:String(size)}:kind==='log'?{offset,page_size:size}:{offset,length:size};
    const reply=await call(tool,{...args,...page});
    const data=reply?.list?reply:reply?.data;
    const rows=Array.isArray(data)?data:data?.list??data?.data;
    if(!Array.isArray(rows))throw Error('领星返回格式异常');
    result.push(...rows);offset+=rows.length;
    const total=Number(data?.total??reply.total);
    if(Number.isFinite(total)?offset>=total:rows.length<size)return result;
    if(!rows.length || offset>=10000)throw Error('领星明细分页未完成');
  }
}
export async function loadTrackerModules(call,{sid,asin,msku,byAsin,start,end}){
  const field=byAsin?'asin':'msku',value=byAsin?asin:msku;
  const subjects={};
  async function load(key,fn){
    try{if(!call)throw Error('当前连接未提供按商品读取明细的能力');subjects[key]={rows:await fn()};}
    catch(e){subjects[key]={error:e.message};}
  }
  await Promise.all([
    load('shipments',async()=>{
      const from=new Date(Date.parse(end)-89*86400000).toISOString().slice(0,10);
      const rows=await pages(call,'get_fba_shipment_list',{sids:sid,mids:'',start_date:from,end_date:end,
        search_field_time:'create_date',search_field:field,'seniorSearchList[]':JSON.stringify({name:field,search_field:field,search_value:[value]}),
        'shipment_status[]':'',is_sta:'',is_closed:'',application_diff:'',received_diff:'',application_received_diff:'',
        is_relate_packing_task_sn:'',has_shipto_address:'',is_shipto_diff:'',is_add_tracking:'',is_update_shipment_tracking_no:'',
        is_relate_shipment:'',is_uploaded_box:'',sort_field:'create_date',sort_type:'desc'},'ship');
      return rows.filter(r=>String(r.sid)===sid).flatMap(r=>(r.item_list||[]).filter(i=>i[field]===value).map(i=>[
        r.shipment_id,r.shipment_status,r.destination_fulfillment_center_id,i.msku,i.quantity_shipped,i.quantity_received,r.gmt_create]));
    }),
    load('dispatch',async()=>{
      const rows=await pages(call,'get_delivery_order_list',{sids:sid,seniorSearchList:[{search_field:field,search_value:[value]}]},'dispatch');
      return rows.filter(r=>!r.sid||String(r.sid)===sid).map(r=>[r.shipment_sn,r.shipment_id,r.tracking_number,r.status]);
    }),
    load('reviews',async()=>{
      if(!asin)throw Error('领星尚未返回 ASIN');
      const rows=await pages(call,'customer_review_detail_list',{sids:sid,search_field:'asin',search_value:asin},'review');
      return rows.filter(r=>(!r.asin||r.asin===asin)&&(!r.sid||String(r.sid)===sid)).map(r=>[
        r.review_time??r.review_date,r.star??r.rating??r.last_star,r.last_title??r.title,r.last_content??r.content??r.review_content]);
    }),
    load('logs',async()=>{
      if(!asin)throw Error('领星尚未返回 ASIN');
      const rows=await pages(call,'analytics_log_list_v2',{sids:[sid],summary_type:'asin',search_field:'asin',search_value:[asin],start_date:start,end_date:end},'log');
      return rows.filter(r=>r.product_info?.asin===asin).flatMap(r=>Object.entries(r.log_data||{}).flatMap(([date,day])=>
        (Array.isArray(day.log_data)?day.log_data:day.log_data?[day.log_data]:[]).map(log=>[date,typeof log==='string'?log:JSON.stringify(log)])));
    })
  ]);
  return subjects;
}
