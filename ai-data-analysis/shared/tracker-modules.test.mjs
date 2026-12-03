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
  assert.deepEqual(m.listingOwners.rows,['运营甲']);assert.equal(calls.length,12);assert.equal(m.shipments.rows.length,1);
  assert.deepEqual(m.shipments.rows[0].slice(9),['2026-11-05','2026-11-06',undefined]);
  assert.equal(m.keywords.rows[0][1],0);assert.equal(m.stockAge.rows[0][1],2);
  assert.equal(m.shipments.rows[0][4],3);assert.deepEqual(m.reviews.rows,[]);assert.equal(m.dispatch.error,'服务不可用');
});
