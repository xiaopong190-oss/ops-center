import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {orderBookStore,validateOrderBook} from './order-book-store.mjs';

const WEEK=7*86400000;
const AFTER='/erp/sc/routing/amzod/order/afterSaleList';
export function expiresAt(start) {
  const date=new Date(start),day=date.getUTCDate();
  date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+3);
  const last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  date.setUTCDate(Math.min(day,last));return date.toISOString();
}
export function validateRegistration(p) {
  if(!p || !/^[1-9]\d*$/.test(String(p.sid)) || !/^\d{3}-\d{7}-\d{7}$/.test(p.orderId))throw Error('请填写有效店铺及亚马逊订单号');
  if(typeof p.provider!=='string'||!p.provider.trim()||p.provider.trim().length>80)throw Error('必须选择服务商');
  if(typeof p.amount!=='string'||!/^\d{1,6}(\.\d{1,2})?$/.test(p.amount)||! /^[A-Z]{3}$/.test(p.currency))throw Error('请核对服务费及币种');
  return {sid:String(p.sid),orderId:p.orderId,provider:p.provider.trim(),amount:Number(p.amount).toFixed(2),currency:p.currency};
}
export function createOrderMonitor({directory,client,demo=false,getMaster,legacyFees=async()=>({}),now=()=>new Date(),timeoutMs=45000,pause=()=>new Promise(r=>setTimeout(r,1100))}) {
  const file=join(directory,'service-orders.json'),store=orderBookStore(directory);let chain=Promise.resolve();
  async function bounded(action){let timer;try{return await Promise.race([Promise.resolve().then(action),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('领星接口超时，保留原数据')),timeoutMs);})]);}finally{clearTimeout(timer);}}
  const exclusive=fn=>{const result=chain.then(fn);chain=result.catch(()=>{});return result;};
  async function read(){
    let book;try{book=JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {version:1,orders:[]};throw e;}
    validateOrderBook(book);
    if(book.orders.some(r=>r.feeVersion===undefined)){
      const ledger=await legacyFees();
      for(const r of book.orders.filter(r=>r.feeVersion===undefined)){
        const old=ledger[r.sid+':'+r.orderId];
        if(!r.convertedFee&&old?.currency===r.currency&&typeof old.amount==='string'&&/^\d{1,6}(\.\d{1,2})?$/.test(old.amount))r.amount=Number(old.amount).toFixed(2);
        r.feeVersion=Number.isSafeInteger(old?.version)&&old.version>=0?old.version:0;r.feeMigratedAt=now().toISOString();
      }
      await save(book);
    }
    return book;
  }

  async function save(book){await store.save(book);
  }
  const key=r=>r.sid+':'+r.orderId;
  function complete(r){if(now().getTime()>=Date.parse(r.expiresAt)){r.monitorStatus='completed';r.nextCheckAt=null;return true;}return false;}
  async function sync(r,master) {
    if(complete(r))return;
    const time=now().toISOString();r.lastAttemptAt=time;
    const previousFee=r.convertedFee;
    try {
      let lines,afterSales,financialFetchedAt,afterSalesFetchedAt,financialRecordCount;
      if(demo){
        lines=master.rows.filter(line=>String(line.sid)===r.sid&&line.orderId===r.orderId);
        if(!lines.length)throw Error('模拟数据中未找到此店铺订单，请核对订单号');
        lines=structuredClone(lines).map(line=>({...line,sourceCustomFee:line.sourceCustomFee??0}));afterSales=[];
      } else {
        const detailResult=await bounded(()=>client.orderDetails([r.orderId],{sid:r.sid,purchaseDate:r.purchaseDate||String(r.lines?.[0]?.date||'').slice(0,10)||undefined}));
        const details=detailResult.data.filter(d=>String(d.sid)===r.sid&&d.amazon_order_id===r.orderId);
        if(details.length!==1||!details[0].item_list?.length)throw Error('领星未匹配到该店铺订单或缺少商品明细');
        const d=details[0],purchaseDate=d.purchase_date_local || d.purchase_date;
        financialRecordCount=d.financial_record_count;
        if(d.financial_source!=='领星订单维度利润交易明细')throw Error('领星财务口径未经核实，需使用订单维度利润交易累计金额');
        financialFetchedAt=now().toISOString();
        if(!purchaseDate || !/^\d{4}-\d{2}-\d{2}/.test(purchaseDate)||!Number.isFinite(Date.parse(String(purchaseDate).slice(0,10)))||new Date(String(purchaseDate).slice(0,10)).toISOString().slice(0,10)!==String(purchaseDate).slice(0,10))throw Error('领星缺少下单日期，不能确定售后核对范围');
        const end=new Date(now());end.setUTCDate(end.getUTCDate()+1);afterSales=[];
        for(let offset=0;;offset+=1000){
          if(offset>=100000)throw Error('售后分页不完整，未更新历史快照');
          await pause();
          const reply=await bounded(()=>client.read(AFTER,{sid:r.sid,amazon_order_id_list:[r.orderId],start_date:String(purchaseDate).slice(0,10),end_date:end.toISOString().slice(0,10),date_type:1,after_type:'1,2,3',offset,length:1000}));
          if(!Array.isArray(reply.data))throw Error('领星售后数据格式异常');
          if(reply.data.some(a=>String(a.sid)!==r.sid || a.amazon_order_id!==r.orderId))throw Error('领星售后返回跨店铺或跨订单数据');
          afterSales.push(...reply.data);
          if(reply.data.length<1000)break;
        }
        // Monetary values remain source fields. Do not deduct refunds again from item.profit.
        afterSalesFetchedAt=now().toISOString();
        const ids=new Map();
        afterSales=afterSales.filter(a=>{const id=a.id??a.after_sale_id;if(id==null)return true;const old=ids.get(String(id));if(old){if(JSON.stringify(old)!==JSON.stringify(a))throw Error('领星售后重复记录内容冲突');return false;}ids.set(String(id),a);return true;});
        const refunds=afterSales.map(a=>a.total_refund_amount__number ?? a.total_refund_amount_number).map(v=>v===null||v===undefined||v===''?NaN:Number(v));
        const refundTotal=refunds.every(Number.isFinite)&&refunds.length ? refunds.reduce((s,n)=>s+n,0) : afterSales.length?null:0;
        lines=d.item_list.map(item=>({sid:r.sid,orderId:r.orderId,itemId:item.order_item_id??item.id,asin:item.asin,sku:item.seller_sku,productName:item.local_name||item.item_name||null,quantity:item.quantity_ordered,
          date:purchaseDate,orderCurrency:d.currency||null,sales:item.sales_price_amount??null,purchase:item.cg_price??null,firstLeg:item.cg_transport_costs??null,commission:item.commission_amount??null,fba:item.fba_shipment_amount??null,profit:item.profit??null,sourceCustomFee:item.source_custom_fee??null,beforeRefundProfit:item.profit_before_refund??null,refundProfitImpact:item.refund_profit_impact??null,
          refundTotal,tracking:d.tracking_number||null,channel:d.fulfillment_channel,status:d.order_status,isSettled:item.is_settled??null}));
      }
      const orderCurrencies=new Set(lines.map(line=>line.orderCurrency));
      if(orderCurrencies.size!==1 || !lines[0]?.orderCurrency)throw Error('领星订单缺少币种或币种不一致，不能计算盈亏');
      const orderCurrency=lines[0].orderCurrency;
      if(orderCurrency!==r.currency){
        if(!r.convertedFee){if(!client?.convertServiceFee)throw Error('服务费与订单币种不同，缺少领星汇率，不能直接相减');r.convertedFee=await bounded(()=>client.convertServiceFee(r.amount,r.currency,orderCurrency));}
        if(r.convertedFee.currency!==orderCurrency)throw Error('服务费换算币种与订单不一致');
        if(!/^\d+(\.\d{1,2})?$/.test(String(r.convertedFee.amount))||!Number.isFinite(Number(r.convertedFee.amount)))throw Error('服务费折算金额无效，保留原币费用');
      }
      const includedServiceFee=lines.some(line=>line.sourceCustomFee != null && Number(line.sourceCustomFee)!==0);
      const missing=financialRecordCount===0 || includedServiceFee || lines.some(line=>!Number.isSafeInteger(Number(line.quantity))||Number(line.quantity)<=0) || lines.some(line=>['sales','purchase','firstLeg','commission','fba','profit','refundTotal','sourceCustomFee','quantity'].some(k=>!['number','string'].includes(typeof line[k])||String(line[k]).trim()===''||!Number.isFinite(Number(line[k]))));
      r.syncStatus=missing?'incomplete':'synced';r.error=includedServiceFee?'领星利润已含自定义订单费用，需核实服务费是否已包含，暂不重复扣减':missing?(financialRecordCount===0?'领星订单维度利润交易明细返回 0 条，无法确认最新成本和毛利':'领星费用字段不完整，缺失项显示待核，不能视为零费用')+(r.lastSuccessAt?'；保留上次成功快照，金额仅作历史暂计':'；尚无成功快照，暂不纳入金额汇总'):null;
      const costs=afterSales.map(a=>a.total_refund_cost_number);
      const afterSaleCost=demo?null:costs.every(v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v)))?costs.reduce((s,v)=>s+Number(v),0):null;
      const returned=afterSales.some(a=>(a.item_list||[]).some(item=>String(item.after_type).includes('退货')||String(item.after_type)==='2'));
      const returnKnown=afterSales.every(a=>Array.isArray(a.item_list)&&a.item_list.length&&a.item_list.every(item=>['1','2','3'].includes(String(item.after_type))||/退款|退货|换货/.test(String(item.after_type))));
      const hasReturn=demo?null:returned?true:returnKnown?false:null;
      r.latestAfterSales={fetchedAt:afterSalesFetchedAt||now().toISOString(),hasReturn,hasRefund:lines.every(line=>line.refundTotal!==null&&line.refundTotal!==undefined&&String(line.refundTotal).trim()!==''&&Number.isFinite(Number(line.refundTotal)))?lines.some(line=>Number(line.refundTotal)!==0):null,afterSaleCost};
      if(!missing){r.financialFetchedAt=financialFetchedAt||now().toISOString();r.afterSalesFetchedAt=afterSalesFetchedAt||now().toISOString();r.lines=lines;r.afterSales=afterSales;r.purchaseDate=String(lines[0].date).slice(0,10);r.lastSuccessAt=now().toISOString();r.dataVersion=randomUUID();r.afterSaleCost=afterSaleCost;r.hasReturn=hasReturn;r.hasRefund=lines.some(line=>Number(line.refundTotal)!==0);r.settlementStatus=lines.every(line=>line.isSettled===1)?'closed':'pending';}
      else r.convertedFee=previousFee;
      r.monitorStatus='active';
    } catch(e){r.convertedFee=previousFee;r.syncStatus='error';r.error=demo?e.message:'领星同步失败：请检查订单号、店铺、接口权限及费用字段。'+(/^(领星|服务费)/.test(e.message)?e.message:'');}
    r.lastCompletedAt=now().toISOString();
    r.consecutiveFailures=r.syncStatus==='synced'?0:(r.consecutiveFailures||0)+1;
    r.needsAttention=r.consecutiveFailures>=3;
    const delay=r.consecutiveFailures===1?15*60000:r.consecutiveFailures===2?60*60000:WEEK;
    r.nextCheckAt=new Date(Math.min(Date.parse(r.lastCompletedAt)+delay,Date.parse(r.expiresAt))).toISOString();complete(r);
    r.history=[...(r.history||[]),{at:r.lastCompletedAt,startedAt:time,completedAt:r.lastCompletedAt,status:r.syncStatus,error:r.error,dataVersion:r.dataVersion,hasReturn:r.hasReturn,hasRefund:r.hasRefund}].slice(-20);
  }
  return {
    list:()=>exclusive(async()=>{const book=await read();return book.orders.map(r=>({...r,...(now().getTime()>=Date.parse(r.expiresAt)?{monitorStatus:'completed',nextCheckAt:null}:{})}));}),
    register:input=>exclusive(async()=>{
      const p=validateRegistration(input),book=await read();if(book.orders.some(r=>key(r)===key(p)))throw Error('该店铺订单已在监测清单中');
      const master=await getMaster();
      if(!master.shops.some(s=>String(s.sid)===p.sid))throw Error('领星店铺不存在，请先同步店铺列表');
      const time=now().toISOString();const r={...p,registeredAt:time,expiresAt:expiresAt(time),monitorStatus:'active',syncStatus:'pending',nextCheckAt:time,feeVersion:1,lines:[],history:[]};
      book.orders.push(r);await save(book);await sync(r,master);await save(book);return r;
    }),
    runDue:()=>exclusive(async()=>{
      const book=await read();if(!book.orders.length)return;
      let master;
      for(const r of book.orders){if(complete(r))continue;if(Date.parse(r.nextCheckAt)>now().getTime())continue;master??=await getMaster();await sync(r,master);await save(book);}
      await save(book);
    }),
    update:input=>exclusive(async()=>{
      const book=await read(),r=book.orders.find(r=>r.sid===String(input.sid)&&r.orderId===input.orderId);
      if(!r)throw Error('监测订单不存在');
      if((r.feeVersion??0)!==input.version)throw Object.assign(Error('费用已更新，请重新读取后保存'),{status:409});
      const before={provider:r.provider,amount:r.amount,currency:r.currency};
      if(input.provider!==undefined&&(typeof input.provider!=='string'||!input.provider.trim()||input.provider.trim().length>80))throw Error('必须选择服务商');
      if(input.amount!==undefined){
        validateRegistration({...r,amount:input.amount,currency:input.currency});
        if(r.convertedFee || input.currency!==r.currency)throw Object.assign(Error('跨币种服务费保留原币与锁定汇率，不能直接修改折算金额'),{status:409});
        r.amount=Number(input.amount).toFixed(2);
      }
      if(input.provider!==undefined)r.provider=input.provider.trim();
      r.feeVersion=(r.feeVersion??0)+1;r.updatedAt=now().toISOString();
      r.feeHistory=[...(r.feeHistory||[]),{at:r.updatedAt,version:r.feeVersion,before,after:{provider:r.provider,amount:r.amount,currency:r.currency}}];
      await save(book);return r;
    }),
    retry:(sid,orderId)=>exclusive(async()=>{
      const book=await read(),r=book.orders.find(r=>r.sid===sid&&r.orderId===orderId);if(!r)throw Error('监测订单不存在');if(complete(r)){await save(book);throw Error('该订单已满3个月，停止监测');}
      await sync(r,await getMaster());await save(book);return r;
    })
  };
}
