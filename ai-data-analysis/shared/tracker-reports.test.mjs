import test from 'node:test';
import assert from 'node:assert/strict';
import {hourlyPath,performancePath,reportRequest,loadTrackerPerformance,loadTrackerDays,loadTrackerWeeks} from './tracker-reports.mjs';

test('每日趋势隔离店铺和商品，保留真实零，拒绝重复日期或截断页',async()=>{
  const scope={sid:'1',asin:'A',byAsin:true,start:'2026-12-01',end:'2026-12-02'};
  const row={asins:[{sid:1,asin:'A'}],rdate:scope.start,volume:0,spend:null,rank_category:'Home',cate_rank:350,
    small_cate_rank:[{category:'Kettles',rank:'17'},{category:'Invalid',rank:0}]};
  const read=data=>async(path,args)=>{
    assert.equal(path,performancePath);assert.deepEqual(args.search_value,['A']);assert.equal(args.date_view_type,'day');return {data};
  };
  const [day]=await loadTrackerDays(read({list:[row],total:1}),scope);
  assert.equal(day.volume,0);assert.equal(day.spend,null);
  assert.deepEqual(day.bsr,[{level:'major',category:'Home',rank:350},{level:'minor',category:'Kettles',rank:17}]);
  for(const data of [{list:[row,row]},{list:[{...row,asins:[{sid:2,asin:'A'}]}]},{total:2,list:[row]}])
    await assert.rejects(loadTrackerDays(read(data),scope));
});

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
test('人民币周期按自然周拆分，保留首尾范围、缺日和真实零',async()=>{
  const scope={sid:'1',asin:'A',byAsin:true,start:'2026-11-29',end:'2026-12-01'};
  const list=['2026-11-29','2026-12-01'].map(rdate=>({rdate,asins:[{sid:1,asin:'A'}],currency_icon:'￥',volume:0,spend:-2}));
  const read=async(path,args)=>{assert.equal(args.currency_code,'CNY');return {data:{list}};};
  const weeks=await loadTrackerWeeks(read,scope);
  assert.deepEqual(weeks.map(r=>[r.from,r.to,r.units,r.adSpend]),[
    ['2026-11-29','2026-11-29',0,2],['2026-11-30','2026-12-01',null,null]]);
  list[0].currency_icon='£';
  await assert.rejects(loadTrackerWeeks(read,scope),/人民币/);
});
test('只读报表瞬时断网重试一次，权限错误直接返回，连续失败不伪造成功',async()=>{
  const {readTrackerReport}=await import('./tracker-reports.mjs');
  const request={sid:'1'},path='/test';let calls=0,waits=0;
  const pause=async()=>{waits++;};
  const recovered=await readTrackerReport(async(p,args)=>{
    assert.equal(p,path);assert.equal(args,request);if(++calls===1)throw Error('领星授权网络请求失败');return 7;
  },path,request,pause);
  assert.equal(recovered,7);assert.equal(calls,2);assert.equal(waits,1);
  await assert.rejects(readTrackerReport(async()=>{throw Error('权限不足');},path,request,pause),/权限不足/);
  assert.equal(waits,1);
  await assert.rejects(readTrackerReport(async()=>{throw Error('ECONNRESET');},path,request,pause),/ECONNRESET/);
  assert.equal(waits,2);
});
