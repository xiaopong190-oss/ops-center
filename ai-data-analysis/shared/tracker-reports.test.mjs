import test from 'node:test';
import assert from 'node:assert/strict';
import {hourlyPath,performancePath,reportRequest,loadTrackerPerformance} from './tracker-reports.mjs';

test('小时趋势 MCP 同时发送查询维度及对应商品字段',()=>{
  for(const field of ['asin','msku']){
    const input={sids:'1',summary_field:field,summary_field_value:'item'};
    assert.equal(reportRequest(hourlyPath,input).args[field],'item');
    assert.equal(input[field],undefined);
  }
  assert.equal(reportRequest(performancePath,{sid:'42'}).args.sids,'42');
});

test('本地 SKU 按店铺及完全相同的商品编号匹配，保留缺值并区分真实零',async()=>{
  const item={asin:'A',price_list:[{sid:7,local_sku:'item',seller_sku:'store-item'}],spend:'-2',volume:0};
  const read=async(path,args)=>({data:{list:args.search_field==='msku'?[]:[item,{...item,price_list:[{sid:7,local_sku:'item-extra'}]}]}});
  const metrics=await loadTrackerPerformance(read,{sid:'7',sku:'item',start:'2026-11-05',end:'2026-12-02'});
  assert.equal(metrics.resolvedSku,'store-item');
  assert.equal(metrics.adSpend,2);assert.equal(metrics.units,0);assert.equal(metrics.profit,null);
  await assert.rejects(loadTrackerPerformance(async()=>({data:{list:[item,item]}}),{sid:'7',sku:'item'}),/唯一/);
});
