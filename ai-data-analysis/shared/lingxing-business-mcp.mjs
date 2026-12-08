import {missingCapability,mcpFailure} from './mcp-errors.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {join} from 'node:path';

const execute=promisify(execFile);
export async function configuredLingxingMcp() {
  // Read the user's existing server configuration without logging its URL or credentials.
  const script="import json,tomllib,sys;d=tomllib.load(open(sys.argv[1],'rb'));s=d['mcp_servers']['LingXing-MCP'];print(json.dumps({'url':s['url'],'headers':s.get('http_headers',{})}))";
  try{
    const {stdout}=await execute('python',['-c',script,join(homedir(),'.codex','config.toml')],{windowsHide:true,maxBuffer:65536});
    const config=JSON.parse(stdout),url=new URL(config.url);
    if(url.protocol!=='https:'||url.hostname!=='openmcp.lingxing.com')throw Error();
    return config;
  }catch{throw Error('无法读取已有领星 MCP 连接配置，请在本机配置该服务');}
}
function mcpPayload(result){
  let value=result.structuredContent;
  if(!value){try{value=JSON.parse((result.content||[]).find(c=>c.type==='text')?.text||'null');}catch{throw Error('领星 MCP 返回格式异常');}}
  return value;
}
const approvalRefFormat=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function parseMcpReply(result) {
  if(result.isError)throw mcpFailure({message:result.content?.find(c=>c.type==='text')?.text},'领星 MCP 调用失败');
  const value=mcpPayload(result);
  if(!value || value.success===false || (value.code!=null&&!['0','1','200'].includes(String(value.code))))throw mcpFailure(value,'领星 MCP 业务查询失败');
  return value;
}
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const n=v=>!['number','string'].includes(typeof v)||String(v).trim()===''?null:Number.isFinite(Number(v))?Number(v):null;
export function financialItem(item,transactions) {
  const records=transactions.filter(t=>(t.sellerSku||t.msku)===item.sellerSku && (!t.asin||t.asin===item.asin));
  const sum=field=>records.length&&records.every(t=>n(t[field])!==null)?records.reduce((s,t)=>s+Number(t[field]),0):null;
  const orderSales=records.filter(t=>t.eventSource==='Order');
  const knownEvents=records.length&&records.every(t=>['Order','Refund'].includes(t.eventSource)&&n(t.settlementGrossProfit)!==null);
  const before=knownEvents?orderSales.reduce((s,t)=>s+Number(t.settlementGrossProfit),0):null;
  const refundImpact=knownEvents?records.filter(t=>t.eventSource==='Refund').reduce((s,t)=>s-Number(t.settlementGrossProfit),0):null;
  const sales=orderSales.length&&orderSales.every(t=>n(t.productSales)!==null)?orderSales.reduce((s,t)=>s+Number(t.productSales),0):null;
  return {asin:item.asin,seller_sku:item.sellerSku,local_name:item.productName||item.title,quantity_ordered:item.quantityOrdered,
    sales_price_amount:sales,cg_price:sum('purchaseCostsTotal'),cg_transport_costs:sum('logisticsCostsTotal'),commission_amount:sum('sellingFees'),fba_shipment_amount:sum('fbaFees'),profit:sum('settlementGrossProfit'),
    profit_before_refund:before,refund_profit_impact:refundImpact,source_custom_fee:sum('customOrderFeeTotal'),is_settled:records.length&&records.every(t=>t.settlementStatus==='Closed')?1:0};
}
export function convertedServiceFee(amount,from,to,rates,quotedAt) {
  const source=rates.find(r=>r.code===from&&r.target_code==='CNY');
  const target=rates.find(r=>r.code===to&&r.target_code==='CNY');
  if(!source||!target||source.date!==target.date||!(Number(source.my_rate)>0)||!(Number(target.my_rate)>0))throw Error('领星缺少同期间可核对的自定义汇率');
  if(!/^\d{4}-\d{2}$/.test(source.date)||String(quotedAt).slice(0,7)!==source.date||!Number.isFinite(Number(source.my_rate))||!Number.isFinite(Number(target.my_rate)))throw Error('领星汇率期间或数值无效');
  const rate=Number(source.my_rate)/Number(target.my_rate);
  const converted=Number(amount)*rate;
  if(!Number.isFinite(converted)||converted<0)throw Error('服务费汇率换算无效');
  return {amount:converted.toFixed(2),currency:to,fx:{source:'领星产品报价币种 my_rate',period:source.date,quotedAt,from,to,rate,sourceRate:source.my_rate,targetRate:target.my_rate,originalAmount:String(amount),originalCurrency:from}};
}
export class BusinessLingxingMcp {
  transport='MCP'; supportsOrderListings=false;
  constructor({connect,now=()=>new Date()}){this.connect=connect;this.now=now;this.schemas=new Map();}
  async session(){
    this.pending??=(async()=>{
      const client=await this.connect();const {tools}=await client.listTools();
      const choose=(suffix,required=true)=>{const matches=tools.filter(t=>t.name===suffix||t.name.endsWith('__'+suffix));if(matches.length!==1&&required)throw Error('领星 MCP 缺少 '+suffix+' 协议能力');return matches.length===1?matches[0].name:undefined;};
      return {client,help:choose('help'),search:choose('search'),action:choose('action'),approval:choose('approval_status',false)};
    })().catch(()=>{this.pending=null;throw Error('领星 MCP 会话连接失败，请检查连接配置和网络');});return this.pending;
  }
  async business(toolId,params){
    return this.#invoke(toolId,params,'read');
  }
  async writeAdvertising(toolId,params){
    if(!['put_campaigns_sp','put_adGroups_sp','advertising_add_negative_keywords'].includes(toolId))
      throw Error('未开放此广告写入工具');
    return this.#invoke(toolId,params,'write');
  }
  async advertisingApprovalStatus(ref){
    if(typeof ref!=='string'||!approvalRefFormat.test(ref))throw Error('领星审批凭证无效');
    const session=await this.session();
    if(!session.approval)throw missingCapability();
    const value=parseMcpReply(await session.client.callTool({name:session.approval,arguments:{approval_ref:ref}}));
    return value.data??value;
  }
  async #invoke(toolId,params,type){
    const session=await this.session();
    const cacheKey=type+':'+toolId;
    if(!this.schemas.has(cacheKey)){
      let tool;
      for(let offset=0;offset<1000&&!tool;offset+=50){
        const help=parseMcpReply(await session.client.callTool({name:session.help,arguments:{query:toolId,limit:50,offset}}));
        tool=help.data?.tools?.find(t=>t.toolId===toolId);
        if(offset+(help.data?.tools?.length||0)>=Number(help.data?.total||0))break;
      }
      if(!tool)throw missingCapability();
      if(tool.toolType!==type)throw Error('领星工具操作权限不符');
      const schema=parseMcpReply(await session.client.callTool({name:session.search,arguments:{toolId}}));
      if(schema.data?.toolType!==type)throw Error('领星工具权限不符');this.schemas.set(cacheKey,schema.data.inputSchema);
    }
    const schema=this.schemas.get(cacheKey);
    for(const key of schema.required||[])if(!(key in params))throw Error('领星参数缺少 '+key);
    if(schema.additionalProperties===false&&Object.keys(params).some(k=>!schema.properties?.[k]))throw Error('领星参数契约发生变化');
    const response=await session.client.callTool({name:session.action,arguments:{toolId,params}});
    if(type==='write'){
      let payload;
      try{payload=mcpPayload(response);}catch{}
      const ref=payload?.data?.approval_ref??payload?.approval_ref;
      if(typeof ref==='string'&&approvalRefFormat.test(ref))return {approval_ref:ref};
    }
    let value=parseMcpReply(response);
    // This server wraps the business response in an outer success envelope.
    value=value.data;
    if(value?.success===false || (value?.code!=null&&!['0','1','200'].includes(String(value.code))))throw mcpFailure(value,'领星业务查询返回失败');
    return value;
  }
  async shops(){
    const data=await this.business('customer_review_country_sellers',{});
    if(!Array.isArray(data?.sellers))throw Error('领星店铺返回结构异常');
    this.shopList=data.sellers.map(s=>({sid:String(s.sid),name:s.seller_simple_name,country:s.country,currency:s.currency_code,site:data.markets.find(m=>m.country_id===s.country_id)?.code||s.country}));
    return this.shopList;
  }
  async convertServiceFee(amount,from,to){
    const quotedAt=this.now().toISOString();
    const result=await this.business('products_extra_lists',{data:quotedAt});
    if(!Array.isArray(result?.list))throw Error('领星汇率返回结构异常');
    return convertedServiceFee(amount,from,to,result.list,quotedAt);
  }
  async sales({sid,ids,startDate,endDate,pageNo=1,pageSize=200}){
    const result=await this.business('amazon_sales_order_list',{sids:String(sid),searchField:'amazonOrderId',searchValue:ids.join(','),exactSearch:1,startDate,endDate,pageNo,pageSize,isMcfOrder:'0'});
    const page=result?.data;
    if(!Array.isArray(page?.data))throw Error('领星销售订单返回结构异常');return page;
  }
  async transactions(sid,orderId,startDate,endDate){
    const all=[],seen=new Map();
    for(let offset=0;offset<100000;offset+=200){
      const reply=await this.business('finance_order_transcation_list',{sids:[Number(sid)],searchField:'order_id',searchValue:[orderId],startDate,endDate,searchDateField:'order_datetime_locale',orderStatus:'All',currencyCode:'',offset,length:200});
      const page=reply?.data;if(!Array.isArray(page?.records)||!Number.isFinite(Number(page.total)))throw Error('领星利润交易明细返回不完整');
      for(const t of page.records){
        if(String(t.sid)!==String(sid)||t.orderId!==orderId)throw Error('领星返回跨店铺或跨订单交易，已停止匹配');
        const key=String(t.id??t.bizId??'')+':'+String(t.rowIndex??t.bizIdRowIndex??0);
        if(key===':0'||typeof t.id==='number'&&!Number.isSafeInteger(t.id))throw Error('领星交易缺少可靠去重标识');
        if(seen.has(key)){if(stable(seen.get(key))!==stable(t))throw Error('领星重复财务交易内容冲突');}else{seen.set(key,t);all.push(t);}
      }
      if(offset+page.records.length>=Number(page.total))return all;
      if(!page.records.length)throw Error('领星利润交易明细分页中断');
    }
    throw Error('领星利润交易明细超出安全分页上限');
  }
  async orderDetails(ids,{sid,purchaseDate}={}){
    if(!sid)throw Error('MCP 精确匹配订单需要领星店铺 SID');
    if(ids.length!==1||!/^\d{3}-\d{7}-\d{7}$/.test(ids[0]))throw Error('每次仅按一个亚马逊订单号精确匹配');
    const endDate=this.now().toISOString().slice(0,10),start=new Date(this.now());start.setUTCDate(start.getUTCDate()-364);
    if(purchaseDate&&!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate))throw Error('领星已知下单日期无效');
    const result=await this.sales({sid,ids,startDate:purchaseDate||start.toISOString().slice(0,10),endDate:purchaseDate||endDate});
    if(Number(result.total)>result.data.length||result.isLast===false)throw Error('领星精确订单分页不完整');
    const rows=result.data.filter(r=>String(r.sid)===String(sid)&&r.amazonOrderId===ids[0]);
    if(rows.length!==1)return {code:0,data:[]};
    const row=rows[0],sourceItems=row.slist;
    if(!Array.isArray(sourceItems)||!sourceItems.length)throw Error('领星订单缺少商品明细');
    const grouped=new Map();
    for(const item of sourceItems){const key=JSON.stringify([item.sellerSku,item.asin]);if(!grouped.has(key))grouped.set(key,{...item,quantityOrdered:0});grouped.get(key).quantityOrdered+=Number(item.quantityOrdered);}
    const items=[...grouped.values()];
    const transactions=await this.transactions(sid,ids[0],String(row.purchaseDateLocal).slice(0,10),endDate);
    if(transactions.some(t=>items.filter(item=>(t.sellerSku||t.msku)===item.sellerSku&&(!t.asin||t.asin===item.asin)).length!==1))throw Error('领星订单存在无法对应商品的费用交易，需核对后计算');
    const shop=(this.shopList||await this.shops()).find(s=>s.sid===String(sid));
    if(!shop?.currency)throw Error('领星店铺缺少核算币种');
    const currencies=new Set(transactions.map(t=>t.currencyCode));
    if(currencies.size>1 || (currencies.size===1&& !currencies.has(shop.currency)))throw Error('领星利润交易币种不一致');
    return {code:0,data:[{sid:String(sid),amazon_order_id:row.amazonOrderId,currency:shop.currency,purchase_date_local:row.purchaseDateLocal,fulfillment_channel:row.fulfillmentChannel,order_status:row.orderStatus,
      item_list:items.map(item=>financialItem(item,transactions)),financial_record_count:transactions.length,financial_source:'领星订单维度利润交易明细'}]};
  }
  async read(path,args){
    if(path==='/erp/sc/data/fba_report/shipmentList'){
      const params={search_field_time:'create_date',is_sta:'',is_closed:'',application_diff:'',received_diff:'',
        application_received_diff:'',is_relate_packing_task_sn:'',has_shipto_address:'',is_shipto_diff:'',is_add_tracking:'',
        is_update_shipment_tracking_no:'',search_field:'',sids:String(args.sid),mids:'','shipment_status[]':'',is_relate_shipment:'',
        is_uploaded_box:'',start_date:args.start_date,end_date:args.end_date,'seniorSearchList[]':'',offset:String(args.offset),
        length:String(args.length),sort_field:args.sort_field || 'create_date',sort_type:args.sort_type || 'asc'};
      const r=await this.business('get_fba_shipment_list',params);
      return {data:r.data};
    }
    if(path==='/erp/sc/routing/storage/shipment/getInboundShipmentList'){
      const r=await this.business('get_delivery_order_list',args);
      if(!Array.isArray(r.data?.list))throw Error('发货单列表格式异常');
      return {data:r.data};
    }
    if(path==='/erp/sc/routing/storage/shipment/getInboundShipmentListMwsDetail'){
      const sn=String(args.shipment_sn);
      const r=await this.business('get_delivery_order_detail',{id:sn});
      if(r.data?.shipment_sn!==sn)throw Error('发货单详情单号不匹配');
      return {data:r.data};
    }
    if(path==='/erp/sc/data/mws/orders'){
      const endDate=new Date(Date.parse(args.end_date)-86400000).toISOString().slice(0,10);
      const reply=await this.business('amazon_sales_order_list',{sids:String(args.sid),startDate:args.start_date,endDate,
        pageNo:1+args.offset/args.length,pageSize:args.length,isMcfOrder:'0',sortField:'purchaseDateLocal',sortType:'asc'});
      const page=reply?.data;
      if(!Array.isArray(page?.data))throw Error('领星销售订单返回结构异常');
      return {total:page.total,data:page.data.map(o=>({sid:o.sid,amazon_order_id:o.amazonOrderId,purchase_date_local:o.purchaseDateLocal,
        order_status:o.orderStatus,fulfillment_channel:o.fulfillmentChannel,item_list:o.slist?.map(i=>({
          seller_sku:i.sellerSku,asin:i.asin,local_name:i.productName||i.title,quantity_ordered:i.quantityOrdered}))}))};
    }
    if(path==='/erp/sc/data/seller/lists')return {code:0,data:await this.shops()};
    if(path==='/erp/sc/routing/amzod/order/afterSaleList'){
      const reply=await this.business('amazon_after_sales_order_list',{storeIds:String(args.sid),searchField:'amazonOrderId',searchValue:args.amazon_order_id_list.join(','),multiple:true,searchFieldTime:'1',startDate:args.start_date,endDate:args.end_date,pageNo:Math.floor(args.offset/args.length)+1,pageSize:Math.min(args.length,200),afterType:'1,2,3'});
      const page=reply?.data;if(!Array.isArray(page?.data)||typeof page.isLast!=='boolean')throw Error('领星售后分页返回异常');
      // Complete pagination here; the legacy monitor accepts an array with <1000 rows.
      const result=[...page.data];
      for(let p=2;!page.isLast;p++){
        if(p>500)throw Error('领星售后分页超出上限');
        const next=await this.business('amazon_after_sales_order_list',{storeIds:String(args.sid),searchField:'amazonOrderId',searchValue:args.amazon_order_id_list.join(','),multiple:true,searchFieldTime:'1',startDate:args.start_date,endDate:args.end_date,pageNo:p,pageSize:200,afterType:'1,2,3'});
        if(!Array.isArray(next?.data?.data)||typeof next.data.isLast!=='boolean'||!next.data.data.length)throw Error('领星售后分页中断');result.push(...next.data.data);page.isLast=next.data.isLast;
      }
      if(result.length>=1000)throw Error('领星售后明细超过当前监测接口容量');
      const unique=new Map();for(const a of result){
        if(String(a.sid)!==String(args.sid)||!args.amazon_order_id_list.includes(a.amazonOrderId))throw Error('领星售后返回跨店铺或跨订单数据');
        const id=a.id??a.afterSaleId??a.afterSaleOrderId;
        if(result.length>1&&id==null||typeof id==='number'&&!Number.isSafeInteger(id))throw Error('领星售后缺少可靠去重标识');
        const key=String(id??stable(a));
        if(unique.has(key)&&stable(unique.get(key))!==stable(a))throw Error('领星重复售后记录内容冲突');unique.set(key,a);
      }
      return {code:0,data:[...unique.values()].map(a=>({id:a.id??a.afterSaleId??a.afterSaleOrderId,sid:a.sid,amazon_order_id:a.amazonOrderId,total_refund_amount_number:a.totalRefundAmountNumber??null,total_refund_cost_number:a.totalRefundCostNumber??null,item_list:(a.itemList||[]).map(item=>({after_type:item.afterType,return_status:item.returnStatus,after_quantity:item.afterQuantity,updated_at:item.dataUpdateTime}))}))};
    }
    throw missingCapability();
  }
  async close(){const session=await this.pending?.catch(()=>null);await session?.client.close();}
}
export async function localBusinessMcp(){
  const config=await configuredLingxingMcp();
  return new BusinessLingxingMcp({connect:async()=>{
    const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
    const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const client=new Client({name:'service-order-monitor',version:'1.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers},reconnectionOptions:{maxRetries:2}}));return client;
  }});
}
