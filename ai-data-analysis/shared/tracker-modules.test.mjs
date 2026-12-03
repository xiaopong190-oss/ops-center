import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTrackerModules} from './tracker-modules.mjs';
test('模块查询仅归集指定店铺的商品行，空评论与调用失败分别显示',async()=>{
  const calls=[];
  const scope={sid:'7',asin:'A',msku:'sku',byAsin:false,start:'2026-11-01',end:'2026-11-28'};
  const call=async(tool,args)=>{
    calls.push(tool);
    if(tool==='get_fba_shipment_list'){
      assert.deepEqual(JSON.parse(args['seniorSearchList[]']).search_value,['sku']);
      return {data:{total:2,list:[{sid:7,shipment_id:'ok',item_list:[{msku:'sku',quantity_shipped:3},{msku:'other'}]},
        {sid:8,item_list:[{msku:'sku'}]}]}};
    }
    if(tool==='get_delivery_order_list')throw Error('服务不可用');
    if(tool==='customer_review_detail_list')return {list:[],total:0};
    return {data:{total:0,data:[]}};
  };
  const m=await loadTrackerModules(call,scope);
  assert.equal(calls.length,4);assert.equal(m.shipments.rows.length,1);
  assert.equal(m.shipments.rows[0][4],3);assert.deepEqual(m.reviews.rows,[]);assert.equal(m.dispatch.error,'服务不可用');
});
