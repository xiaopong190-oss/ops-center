import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openSharedData} from './shared-data.mjs';
import {sharedLingxingSource,sharedXiyouSource} from './shared-data-source.mjs';
import {readAdvertising,readAdvertisingSummary} from './advertising-report.mjs';
import {connections} from './connections.mjs';
import {missingCapability} from './mcp-errors.mjs';

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'sqlite-shared-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
}

test('独立的真实及演示快照，重启后按店铺、SKU 和 ASIN 命中同一代数据',t=>{
  const directory=fixture(t);
  let store=openSharedData(directory);
  const products=[{sid:'1',asin:'B',sku:'x',id:'1'},{sid:'2',asin:'B',sku:'x',id:'2'}];
  const master={syncedAt:'2026-12-05',shops:[],products,rows:products,performance:[{linkId:'2',adSpend:10}]};
  store.saveWorkspace(master);
  store.close();
  const demo=openSharedData(directory,{demo:true});
  assert.equal(demo.workspace(),null);
  demo.close();
  store=openSharedData(directory);
  try{
    assert.deepEqual(store.workspace(),master);
    assert.deepEqual(store.product({sid:'2',asin:'B',sku:'x'}),{products:[products[1]],rows:[products[1]],performance:master.performance});
    assert.deepEqual(store.product({sid:'2',asin:'different',sku:'x'}),{products:[],rows:[],performance:[]});
  }finally{store.close();}
});

test('首页广告汇总、广告明细及新品跟踪复用领星同一账户周期',async t=>{
  const directory=fixture(t),store=openSharedData(directory);
  try {
    const calls=[],shop={sid:'4',currency:'USD'},start='2026-11-29',end='2026-12-05';
    const report=async (tool,args)=>{
      calls.push([tool,args]);
      if(tool==='ad_auth_shops')return {data:[{sid:'4',profile_id:'7'}]};
      assert.equal(tool,'ad_campaign_product_report');
      assert.equal(args.search_text,undefined);
      return {recordsFiltered:2,data:[{profile_id:null,spends:3,sales:9},
        {profile_id:7,campaign_id:10,ad_group_id:20,ad_id:30,sku:'A',asin:'A',spends:3,sales:9},
        {profile_id:7,campaign_id:11,ad_group_id:20,ad_id:31,sku:'B',asin:'B',spends:0,sales:0}]};
    };
    const source=sharedLingxingSource({report,trackerTool:report},store);
    const [summary,detail]=await Promise.all([
      readAdvertisingSummary(source,[shop],start,end),
      readAdvertising({mode:'live',shops:[shop]},source,{sid:'4',start,end,basis:'product'})
    ]);
    assert.equal(calls.length,2);
    assert.equal(summary[0].adSpend,3);
    assert.equal(detail.rows.length,2);
    const narrowed=await source.trackerTool('ad_campaign_product_report',{profile_id:7,search_text:'A',report_date:start+' - '+end,page:1,length:100});
    assert.equal(calls.length,2);
    assert.equal(narrowed.recordsFiltered,1);
    assert.equal(narrowed.data[0].sku,'A');
  } finally {store.close();}
});

test('西柚同一参数跨模板和重启共享，失败不缓存，下一个周期重新取数',async t=>{
  const directory=fixture(t);
  let now=1, calls=0, fail=false;
  const upstream=async()=>{calls++;if(fail)throw Error('暂不可用');return {rows:[1]};};
  let db=openSharedData(directory,{now:()=>now}), read=sharedXiyouSource(upstream,db);
  await Promise.all([read('trend',{country:'US',asin:'B'}),read('trend',{asin:'B',country:'US'})]);
  assert.equal(calls,1);
  db.close();
  db=openSharedData(directory,{now:()=>now});
  try{
    read=sharedXiyouSource(upstream,db);
    assert.deepEqual(await read('trend',{asin:'B',country:'US'}),{rows:[1]});
    assert.equal(calls,1);
    now+=86400001;
    fail=true;
    await assert.rejects(read('trend',{asin:'B',country:'US'}),/暂不可用/);
    fail=false;
    await read('trend',{asin:'B',country:'US'});
    assert.equal(calls,3);
  }finally{db.close();}
});

test('同口径读请求按 MCP 优先，额度不足或未提供能力才切换 API',async()=>{
  const calls=[];
  let failure=null;
  const businessMcp={business:async()=>{calls.push('mcp');if(failure)throw failure;return {data:{list:[1]}};}};
  const env={LINGXING_APP_ID:'demo',LINGXING_APP_SECRET:'only-a-test'};
  const providers=connections(env,{businessMcp,sourceFactory:()=>({read:async(path,args)=>{
    calls.push('api');
    assert.match(path,/asinList$/);assert.equal(args.sid,'4');
    return {data:{list:[2]}};
  }})});
  const run=()=>providers.source.trackerRead('/bd/productPerformance/openApi/asinList',{sid:'4'});
  assert.deepEqual(await run(),{data:{list:[1]}});
  failure=missingCapability();
  assert.deepEqual(await run(),{data:{list:[2]}});
  failure=Error('rate limit exceeded');
  assert.deepEqual(await run(),{data:{list:[2]}});
  failure=Error('参数错误');
  await assert.rejects(run(),/参数错误/);
  assert.deepEqual(calls,['mcp','mcp','api','mcp','api','mcp']);
});
