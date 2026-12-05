import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {service} from './server.mjs';
import {connections} from './connections.mjs';
import {buildWarehouseFacts} from '../warehouse-model.mjs';
import {productRoutes,productUrl,writeProductScope} from '../product-scope.mjs';

test('商品联查经真实 HTTP 入口隔离店铺和 SKU，并复用广告与货件源读数',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'product-navigation-http-'));
  const target={sid:'101',asin:'B000000001',sku:'A / + #',name:'目标商品',currency:'USD'};
  const sibling={...target,sku:'SECOND',name:'同 ASIN 另一款'};
  const otherStore={...target,sid:'102',name:'其他店铺'};
  const otherAsin={...target,asin:'B000000002',name:'SKU 冲突'};
  const products=[target,sibling,otherStore,otherAsin];
  const shops=[{sid:'101',name:'US',site:'US',currency:'USD'},{sid:'102',name:'Other',site:'US',currency:'USD'}];
  const from='2026-12-01',to='2026-12-03';
  const rows=products.map((item,i)=>({...item,orderId:'order'+i,date:to,orderCurrency:'USD',quantity:1,sales:100,refundTotal:0,status:'Shipped'}));
  const rawAds=[target,sibling,otherAsin].map((item,i)=>({profile_id:201,campaign_id:301,ad_group_id:401,ad_id:501+i,
    asin:item.asin,sku:item.sku,spends:10+i,sales:30+i,sponsored_type:'SP'}));
  const upstream=[];
  const client={trackerTool:async function(name,args){return this.business(name,args);},
    async business(name,args) {
      upstream.push(name);
      if(name==='ad_auth_shops')return {data:[{sid:101,profile_id:201}]};
      if(name==='ad_campaign_product_report')return {data:rawAds,recordsFiltered:rawAds.length};
      if(name==='get_fba_shipment_list'){
        assert.equal(args.sids,'101');
        return {data:{total:2,list: [
          {sid:101,shipment_id:'FBA-A',shipment_status:'RECEIVING',item_list:[
            {asin:target.asin,msku:target.sku,quantity_shipped:8},
            {asin:sibling.asin,msku:sibling.sku,quantity_shipped:900},
            {asin:otherAsin.asin,msku:otherAsin.sku,quantity_shipped:999}
          ]},
          {sid:102,shipment_id:'FBA-B',item_list:[{asin:target.asin,msku:target.sku}]}
        ]}};
      }
      throw Error('unexpected upstream '+name);
    }};
  const warehouse=buildWarehouseFacts({shops,products,rows,asOf:to,sourceMode:'live'});
  const server=service({directory,client,providers:connections({}),loadModel:async()=>({shops,products,rows,from,to,warehouse}),warehouseDirectory:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const get=path=>fetch(base+path);
  const data=async path=>{const response=await get(path);assert.equal(response.status,200);return response.json();};
  const params=product=>writeProductScope(new URLSearchParams(),product);
  const search=await data('/api/workspace/products?'+new URLSearchParams({q:target.asin}));
  assert.equal(search.items.length,3);
  assert.ok(search.items.every(item=>!Object.hasOwn(item,'orderId')));
  assert.deepEqual((await data('/api/workspace/products?'+new URLSearchParams({q:target.sku,sid:'102'}))).items.map(item=>item.sid),['102']);

  const report=product=>'/api/advertising/report?'+writeProductScope(new URLSearchParams({sid:'101',start:from,end:to,basis:'product'}),product);
  const [ads,siblingAds]=await Promise.all([data(report(target)),data(report(sibling))]);
  assert.deepEqual(ads.rows.map(row=>[row.asin,row.sku,row.spend]),[[target.asin,target.sku,10]]);
  assert.deepEqual(siblingAds.rows.map(row=>row.spend),[11]);
  assert.equal((await data(report(null))).rows.length,3);
  assert.equal(upstream.filter(name=>name==='ad_campaign_product_report').length,1);
  assert.equal((await get(report({...target,sku:'missing'}))).status,422);
  assert.equal((await get(report(otherStore))).status,422);
  assert.equal((await get(report(target).replace('basis=product','basis=keyword'))).status,422);

  const tracker=await data('/api/tracker/product?'+new URLSearchParams({sid:target.sid,sku:target.sku,asin:target.asin}));
  assert.deepEqual(tracker.rows.map(row=>row.orderId),['order0']);
  const workspace=await data('/api/workspace?'+params(target));
  assert.deepEqual(workspace.warehouse.orders.map(row=>row.orderId),['order0']);
  assert.deepEqual(workspace.finance.lines,[]);
  const financeLines=(await data('/api/workspace?'+params(sibling))).finance.lines;
  assert.ok(financeLines.length&&financeLines.every(row=>row.sku===sibling.sku&&row.sid===sibling.sid));
  assert.equal((await data('/api/workspace?productSid=101')).warehouse.orders.length,0);
  assert.equal((await data('/api/workspace')).warehouse.orders.length,4);
  const freight='/api/workspace/product-shipments?'+params(target);
  for(let i=0;i<2;i++)assert.deepEqual((await data(freight)).rows.map(row=>[row[0],row[3],row[4]]),[['FBA-A',target.sku,8]]);
  assert.equal(upstream.filter(name=>name==='get_fba_shipment_list').length,1);

  for (const path of Object.keys(productRoutes)){
    const response=await get(productUrl(path,target));
    assert.equal(response.status,200);
    const html=await response.text();
    assert.match(html,/window\.productFocus=\{"sid":"101","sku":"A \/ \+ #","asin":"B000000001"/);
    if(path==='tracker.html')assert.match(html,/src="\.\/board\?productSid=101&amp;productAsin=B000000001&amp;productSku=A\+%2F\+%2B\+%23"/);
  }
});
