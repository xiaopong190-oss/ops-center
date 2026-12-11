import {loadTrackerKeywordPeriods,trackerAdRows} from './tracker-keyword-tracking.mjs';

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
export async function loadTrackerShipments(call,{sid,field,value,end}){
  const from=new Date(Date.parse(end)-89*86400000).toISOString().slice(0,10);
  const rows=await pages(call,'get_fba_shipment_list',{sids:sid,mids:'',start_date:from,end_date:end,
    search_field_time:'create_date',search_field:field,'seniorSearchList[]':JSON.stringify({name:field,search_field:field,search_value:[value]}),
    'shipment_status[]':'',is_sta:'',is_closed:'',application_diff:'',received_diff:'',application_received_diff:'',
    is_relate_packing_task_sn:'',has_shipto_address:'',is_shipto_diff:'',is_add_tracking:'',is_update_shipment_tracking_no:'',
    is_relate_shipment:'',is_uploaded_box:'',sort_field:'create_date',sort_type:'desc'},'ship');
  return rows.filter(r=>String(r.sid)===sid && !/^(CANCELLED|CANCELED|DELETED|VOIDED|已取消|已删除)$/i.test(String(r.shipment_status).trim())).flatMap(r=>{
    const dates=Array.isArray(r.date_info)?r.date_info:[];
    const timeFor=status=>dates.find(e=>e.status_name===status && e.status_time)?.status_time;
    return (r.item_list||[]).filter(i=>i[field]===value).map(i=>[
      r.shipment_id,r.shipment_status,r.destination_fulfillment_center_id,i.msku,i.quantity_shipped,i.quantity_received,
      r.gmt_create,r.shipped_at||timeFor('SHIPPED'),r.expected_arrival_date||r.promised_arrival_end||r.sta_delivery_end_date,
      r.actual_delivered_at||r.signed_at||timeFor('DELIVERED'),r.first_received_at||timeFor('RECEIVING'),r.putaway_at]);
  });
}
async function loadTrialCosts(call,{sid,asin,msku,byAsin,start,end,currency}){
  const fields={cogs:'purchaseCostsTotal',head:'logisticsCostsTotal',fba:'fbaFees'};
  const fees=Object.fromEntries(Object.keys(fields).map(key=>[key,{amount:0,units:0}]));
  const seen=new Set();
  let orderUnits=0;
  for(let offset=0;;){
    const reply=await call('finance_order_transcation_list',{sids:[Number(sid)],searchField:byAsin?'asin':'seller_sku',searchValue:[byAsin?asin:msku],
      startDate:start,endDate:end,searchDateField:'order_datetime_locale',orderStatus:'All',eventSource:['Order'],fulfillment:['FBA'],currencyCode:currency,offset,length:200});
    const result=reply.data??reply,page=result.data??result;
    if(!Array.isArray(page.records))throw Error('领星未返回试算订单费用');
    for(const row of page.records){
      const date=String(row.orderDatetimeLocale??'').slice(0,10);
      if(String(row.sid)!==sid||(byAsin?row.asin:row.sellerSku??row.msku)!==(byAsin?asin:msku)||
        row.eventSource!=='Order'||row.fulfillment!=='FBA'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<start||date>end)continue;
      if(row.currencyCode!==currency)throw Error('试算订单费用币种不一致');
      const id=row.id??row.fid;
      if(id==null||String(id).trim()==='')throw Error('领星未返回交易明细标识');
      if(seen.has(String(id)))continue;
      seen.add(String(id));
      const quantity=Number(row.quantity);
      if(!Number.isSafeInteger(quantity)||quantity<=0)continue;
      orderUnits+=quantity;
      for(const [key,field] of Object.entries(fields)){
        const units=key==='fba'?quantity:Math.abs(Number(row.costQuantity));
        const amount=Number(row[field]);
        if(!Number.isFinite(amount)||amount>=0||!Number.isSafeInteger(units)||units<=0||units>quantity)continue;
        fees[key].amount-=amount;
        fees[key].units+=units;
      }
    }
    offset+=page.records.length;
    const total=page.total==null?NaN:Number(page.total);
    if(Number.isFinite(total)?offset>=total:page.records.length<200)break;
    if(!page.records.length||offset>=10000)throw Error('领星试算订单费用分页未完成');
  }
  return Object.entries(fees).filter(([,fee])=>fee.units>0).map(([key,{amount,units}])=>[key,amount/units,currency,units,orderUnits]);
}

export async function loadTrackerModules(call,scope,read){
  const {sid,asin,msku,byAsin,start,end,currency}=scope;
  const field=byAsin?'asin':'msku',value=byAsin?asin:msku;
  let accountsRequest;
  const adAccounts=()=>accountsRequest??=call('ad_auth_shops',{});
  const productReads=new Map();
  const productAds=(profile,from=start,to=end)=>{
    const key=JSON.stringify([profile,from,to]);
    if(!productReads.has(key))productReads.set(key,trackerAdRows(call,'ad_campaign_product_report',profile,{
      profile_id:Number(profile),search_text:value,report_date:from+' - '+to
    }));
    return productReads.get(key);
  };
  const subjects={};
  function load(key,fn){
    return async()=>{
      try{if(!call)throw Error('当前连接未提供按商品读取明细的能力');subjects[key]={rows:await fn()};}
      catch(e){subjects[key]={error:e.message};}
    };
  }
  const dashboard={sids:[Number(sid)],searchField:field,searchValue:[value],currencyCode:currency,principalUids:[],mids:[],bids:[],cids:[],listingTagIds:[]};
  const jobs=[
    load('listingOwners',async()=>{
      const names=new Set();
      for(let offset=0;;){
        const reply=await call('erp_listing',{sids:sid,search_field:field,search_value:[value],exact_search:'1',pvi_ids:'',offset,length:100});
        const data=reply.data?.list?reply.data:reply;
        if(!Array.isArray(data.list))throw Error('Listing 负责人读取失败');
        for(const row of data.list){
          if(String(row.store_id)!==sid||row[field]!==value||asin&&row.asin!==asin||Number(row.is_delete)===1)continue;
          const name=row.principal_realname;
          if(typeof name==='string'&&name.trim())names.add(name.trim());
        }
        offset+=data.list.length;
        if(data.total!=null?offset>=Number(data.total):data.list.length<100)break;
        if(!data.list.length||offset>=10000)throw Error('Listing 负责人分页未完成');
      }
      return [...names];
    }),
    load('warehouses',async()=>{
      const reply=await call('business_dashboard_stock_distribution',dashboard);
      const data=reply.data??reply;
      if(!Object.hasOwn(data,'totalNum'))throw Error('领星未返回分仓库存');
      return Object.entries({fbaStockInfo:'FBA',localStockInfo:'本地仓',fbmStockInfo:'FBM',awdStockInfo:'AWD'}).filter(([k])=>data[k]).map(([k,label])=>{
        const r=data[k];return [label,r.totalNum,r.availableNum??r.goodNum,r.inTransitNum??r.transitNum,r.reservedNum,r.totalCost,data.currencyIcon];
      });
    }),
    load('fees',async()=>{
      const fields={productSales:'商品销售',shippingCredits:'运费收入',promotionalRebates:'促销折扣',sellingFees:'平台费',fbaFees:'FBA 费用',
        purchaseCostsTotal:'采购成本',logisticsCostsTotal:'物流成本',otherTransactionFees:'其他交易费',otherCostsTotal:'其他成本'};
      const totals=new Map(),counts=new Map();
      let matched=0;
      for(let offset=0;;){
        const reply=await call('finance_order_transcation_list',{sids:[Number(sid)],searchField:byAsin?'asin':'seller_sku',searchValue:[value],startDate:start,endDate:end,
          searchDateField:'posted_date_locale',currencyCode:currency,offset,length:200});
        const page=reply.data??reply;
        if(!Array.isArray(page.records))throw Error('领星未返回已结算交易明细');
        for(const r of page.records){
          if(String(r.sid)!==sid||(byAsin?r.asin:r.sellerSku??r.msku)!==value)continue;
          if(r.currencyCode!==currency)throw Error('结算费用币种不一致');
          matched++;
          for(const k of Object.keys(fields)){
            const v=r[k];if(v==null||v===''||!Number.isFinite(Number(v)))continue;
            totals.set(k,(totals.get(k)||0)+Number(v));counts.set(k,(counts.get(k)||0)+1);
          }
        }
        offset+=page.records.length;
        if(offset>=Number(page.total)||(!Number.isFinite(Number(page.total))&&page.records.length<200))break;
        if(!page.records.length||offset>=10000)throw Error('结算交易明细分页未完成');
      }
      return [...totals].sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).map(([k,v])=>[fields[k],v,currency,counts.get(k),matched]);
    }),
    load('stockAge',async()=>{
      const reply=await call('business_dashboard_stock_age',dashboard);
      const data=reply.data??reply;
      if(!['fbaStockInfo','localStockInfo','fbmStockInfo'].some(k=>Object.hasOwn(data,k)))throw Error('领星未返回库龄');
      return Object.entries({fbaStockInfo:'FBA',localStockInfo:'本地仓',fbmStockInfo:'FBM'}).filter(([k])=>data[k]).map(([k,label])=>
        [label,...['age90','age180','age270','age365','age365plus','total'].map(f=>data[k][f])]);
    }),
    load('settlement',async()=>{
      const reply=await call('business_dashboard_order_settlement_profit',{...dashboard,profitType:'settlement',aggregateType:'2',startDate:start,endDate:end});
      const list=reply.data?.list??reply.list;
      if(!Array.isArray(list))throw Error('领星未返回结算利润');
      return list.filter(r=>r.date>=start&&r.date<=end).map(r=>[r.date,r.grossProfit,r.grossRate==null?null:Number(r.grossRate)*100]);
    }),
    load('keywords',async()=>{
      if(Date.parse(end)-Date.parse(start)>30*86400000)throw Error('领星搜索词报表支持最多 31 天，请缩短日期范围');
      const reply=await call('advertising_ad_analyze_keyword',{sid,[field]:[value],start_date:start,end_date:end,page:1,limit:200});
      const list=reply.data?.list??reply.list;
      if(!Array.isArray(list))throw Error('领星搜索词报表未返回明细');
      return list.slice(0,200).map(r=>[r.keyword_text??r.key,r.spends,r.sales,r.clicks,r.impressions]);
    }),
    load('campaignBudgets',async()=>{
      const reply=await adAccounts();
      const accounts=Array.isArray(reply)?reply:reply.data;
      const campaigns=[];
      for(const account of accounts.filter(a=>String(a.sid)===sid)){
        const profile=Number(account.profile_id);
        if(!Number.isSafeInteger(profile))throw Error('广告账户标识无效');
        for(let page=1;;page++){
          const report=await call('ad_campaign_report',{profile_ids:[profile],...(byAsin?{asin}:{sku:[msku]}),
            report_date:start+' - '+end,budget_type:'daily',state:'enabled_paused',page,length:100,sort_field:'spends',sort_type:'desc'});
          if(!Array.isArray(report.data))throw Error('广告活动预算未返回');
          for(const r of report.data){
            if(String(r.profile_id)!==String(profile)||!/^\d+$/.test(String(r.campaign_id))||r.budget_type!=='daily')continue;
            const base=Number(r.timing_base_value??r.daily_budget??r.budget);
            if(Number.isFinite(base)&&base>0)campaigns.push({key:profile+'/'+r.campaign_id,name:r.name||String(r.campaign_id),base});
          }
          if(report.data.length<100||page*100>=Number(report.recordsFiltered))break;
          if(page>=100)throw Error('广告活动预算分页未完成');
        }
      }
      return campaigns;
    }),
    load('campaigns',async()=>{
      const reply=await adAccounts();
      const accounts=Array.isArray(reply)?reply:reply.data;
      if(!Array.isArray(accounts))throw Error('广告账户未返回');
      const totals=new Map();
      for(const account of accounts.filter(a=>String(a.sid)===sid)){
        const profile=String(account.profile_id);
        if(!/^\d+$/.test(profile)||!Number.isSafeInteger(Number(profile)))throw Error('广告账户标识无效');
        for(const r of await productAds(profile)){
          if(r[byAsin?'asin':'sku']!==value)continue;
          const key=profile+'/'+r.campaign_id;
          if(!totals.has(key))totals.set(key,[r.campaign_name||r.campaign_id,0,0,0,0]);
          const agg=totals.get(key);
          for(const [i,f] of ['spends','sales','clicks','impressions'].entries()){
            if(r[f]==null||r[f]===''||!Number.isFinite(Number(r[f])))agg[i+1]=null;
            else if(agg[i+1]!=null)agg[i+1]+=Number(r[f]);
          }
        }
      }
      return [...totals.values()].sort((a,b)=>b[1]-a[1]).slice(0,50);
    }),
    load('afterSales',async()=>{
      const rows=[];
      for(let pageNo=1;;pageNo++){
        const reply=await call('amazon_after_sales_order_list',{storeIds:sid,searchField:field,searchValue:value,searchFieldTime:'1',startDate:start,endDate:end,pageNo,pageSize:100});
        const page=Array.isArray(reply.data)?reply:reply.data;
        if(!Array.isArray(page?.data)||typeof page.isLast!=='boolean')throw Error('领星售后分页格式异常');
        for(const order of page.data){
          if(order.sid!=null&&String(order.sid)!==sid)continue;
          for(const item of order.itemList||[]){
            if((byAsin?item.asin:item.msku??item.sellerSku)!==value)continue;
            rows.push([order.amazonOrderId,item.msku??item.sellerSku,item.afterType,item.afterQuantity,item.returnReason??item.reason,item.dataUpdateTime]);
          }
        }
        if(page.isLast)return rows;
        if(!page.data.length||pageNo>=100)throw Error('领星售后分页未完成');
      }
    }),
    load('shipments',()=>loadTrackerShipments(call,{sid,field,value,end})),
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
  ];
  async function worker(){
    while(jobs.length)await jobs.shift()();
  }
  await Promise.all([worker(),worker(),worker()]);
  // The cycle table shares product discovery with the existing campaign panel.
  const keywordStart=scope.keywordStart||start;
  const earlierEnd=new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
  const keywordAds=keywordStart===start?productAds:async profile=>{
    const parts=await Promise.all([productAds(profile),productAds(profile,keywordStart,earlierEnd)]);
    return parts.flat();
  };
  const keywordTracking=loadTrackerKeywordPeriods(call,{...scope,start:keywordStart},adAccounts,keywordAds,read);
  // The posted-date fees and order-date costs use the same provider tool.
  const rows=[],errors=[];
  for(const costCurrency of new Set([currency,'CNY'].filter(code=>/^[A-Z]{3}$/.test(code||'')))){
    try{
      if(!call)throw Error('当前连接未提供订单费用');
      rows.push(...await loadTrialCosts(call,{sid,asin,msku,byAsin,start,end,currency:costCurrency}));
    }catch(error){errors.push(costCurrency+' '+error.message);}
  }
  subjects.trialCosts={rows,...(errors.length?{error:errors.join(' · ')}:{})};
  subjects.keywordTracking=await keywordTracking;
  return subjects;
}
