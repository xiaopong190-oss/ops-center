import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTrackerModules} from './tracker-modules.mjs';
test('模块查询仅归集指定店铺的商品行，空评论与调用失败分别显示',async()=>{
  const calls=[];
  const scope={sid:'7',asin:'A',msku:'sku',byAsin:false,start:'2026-11-01',end:'2026-11-28'};
  const call=async(tool,args)=>{
    calls.push(tool);
    if(tool==='advertising_ad_analyze_keyword'){
      assert.equal(args.sid,'7');assert.deepEqual(args.msku,['sku']);
      return {data:{list:[{keyword_text:'search',spends:0}]}};
    }
    if(tool==='business_dashboard_stock_age'){
      assert.deepEqual(args.searchValue,['sku']);
      return {data:{fbaStockInfo:{age90:2,total:2}}};
    }
    if(tool==='erp_listing')return {data:{list:[
      {store_id:7,msku:'sku',asin:'A',principal_realname:'运营甲'},
      {store_id:9,msku:'sku',asin:'A',principal_realname:'其他店铺'}
    ],total:2}};
    if(tool==='get_fba_shipment_list'){
      assert.deepEqual(JSON.parse(args['seniorSearchList[]']).search_value,['sku']);
      return {data:{total:3,list:[{sid:7,shipment_id:'ok',shipment_status:'CLOSED',date_info:[{status_name:'DELIVERED',status_time:'2026-11-05'},{status_name:'RECEIVING',status_time:'2026-11-06'}],item_list:[{msku:'sku',quantity_shipped:3},{msku:'other'}]},
        {sid:7,shipment_id:'cancelled',shipment_status:'CANCELLED',item_list:[{msku:'sku',quantity_shipped:180}]},
        {sid:8,item_list:[{msku:'sku'}]}]}};
    }
    if(tool==='get_delivery_order_list')throw Error('服务不可用');
    if(tool==='customer_review_detail_list')return {list:[],total:0};
    return {data:{total:0,data:[]}};
  };
  const m=await loadTrackerModules(call,scope);
  assert.deepEqual(m.listingOwners.rows,['运营甲']);assert.equal(calls.length,13);assert.equal(m.shipments.rows.length,1);
  assert.deepEqual(m.shipments.rows[0].slice(9),['2026-11-05','2026-11-06',undefined]);
  assert.equal(m.keywords.rows[0][1],0);assert.equal(m.stockAge.rows[0][1],2);
  assert.equal(m.shipments.rows[0][4],3);assert.deepEqual(m.reviews.rows,[]);assert.equal(m.dispatch.error,'服务不可用');
});

test('单件试算仅用匹配 FBA 正向订单的同币种费用，零额缺失与重复行不稀释均值',async()=>{
  const currencies=[];
  let postedFeesRead=false;
  const scope={sid:'7',asin:'ASIN',msku:'sku',byAsin:true,start:'2026-11-01',end:'2026-11-28',currency:'GBP'};
  const call=async(tool,args)=>{
    if(tool==='finance_order_transcation_list'&&args.searchDateField==='posted_date_locale')postedFeesRead=true;
    if(tool!=='finance_order_transcation_list'||args.searchDateField!=='order_datetime_locale')return {data:{total:0,records:[],list:[]}};
    assert.equal(postedFeesRead,true);
    assert.deepEqual(args.eventSource,['Order']);
    assert.deepEqual(args.fulfillment,['FBA']);
    currencies.push(args.currencyCode);
    const base={sid:'7',asin:'ASIN',sellerSku:'sku',eventSource:'Order',fulfillment:'FBA',orderDatetimeLocale:'2026-11-09 01:00:00',currencyCode:args.currencyCode};
    const scale=args.currencyCode==='GBP'?1:10;
    const full={...base,id:'a',quantity:2,costQuantity:-2,purchaseCostsTotal:-14*scale,logisticsCostsTotal:-4*scale,fbaFees:-6*scale};
    const missing={...base,id:'b',quantity:1,costQuantity:0,purchaseCostsTotal:0,logisticsCostsTotal:null,fbaFees:-3*scale};
    const records=[full,full,missing,{...missing,id:'x',eventSource:'Refund',fbaFees:100},
      {...full,id:'y',sid:'8'},{...full,id:'z',orderDatetimeLocale:'2026-10-31 23:59:00'}];
    return {data:{data:{total:records.length,records}}};
  };
  const {trialCosts}=await loadTrackerModules(call,scope);
  assert.deepEqual(currencies,['GBP','CNY']);
  assert.deepEqual(trialCosts.rows,[['cogs',7,'GBP',2,3],['head',2,'GBP',2,3],['fba',3,'GBP',3,3],
    ['cogs',70,'CNY',2,3],['head',20,'CNY',2,3],['fba',30,'CNY',3,3]]);
});
