import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {loadTrackerWeeks} from '../../ai-data-analysis/shared/tracker-reports.mjs';

const html=readFileSync(new URL('./index.html',import.meta.url),'utf8').replaceAll('\r\n','\n');
const block=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const syncCode=block('function syncedReport(','function perfOf(')+block('const syncPending=','function sharedOperatorNames');
const stamp='2026-12-03T12:00:00Z';
const snap=()=>({metrics:{orders:2},hours:[],modules:{daily:{rows:[]}},syncedAt:stamp});
function harness(fetch){
  const link={id:'a',sid:'1',sku:'item',asin:''};
  const state={links:[link],range:'4w'};
  const ctx=vm.createContext({state,URLSearchParams,window:{trackerSourceMode:'live'},fetch,
    current:()=>link,filtered:()=>[link],render:()=>{},esc:String,save:(id,patch)=>Object.assign(link,patch)});
  vm.runInContext(syncCode,ctx);
  return {ctx,link};
}

test('当前入口的全部内联脚本可解析',()=>{
  const scripts=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);for(const [,js] of scripts)new vm.Script(js);
});

test('线上与本机显示所选商品领星取数时间，汇总时不显示单品时间',()=>{
  const {ctx,link}=harness();
  link.lingxingUpdate={...snap(),scope:JSON.stringify([link.sid,link.asin,link.sku])};
  const stampOf=markup=>markup.match(/<time class="report-source-time" datetime="([^"]+)">([^<]+)<\/time>/)?.slice(1);
  const local=stampOf(ctx.syncControl());
  assert.equal(local[0],stamp);
  assert.match(local[1],/20:00 更新（北京时间）/);
  ctx.window.publishedSnapshotReadonly=true;
  ctx.window.systemData={syncedAt:'2026-12-03T13:00:00Z'};
  assert.deepEqual(stampOf(ctx.syncControl()),local);
  assert.equal(stampOf(ctx.syncControl(link,false)),undefined);
});

test('线上和本机都使用各阶段的明细组件',()=>{
  const link={id:'product'};
  const labels={logistics:'物流 · 到港',content:'基础交付',promo:'推广方案',reviews:'评论维护',perf:'经营数据'};
  const ctx={state:{view:'perf',loaded:true},window:{publishedSnapshotReadonly:true,trackerSourceMode:'live'},current:()=>link,
    derive:()=>({}),stageOf:()=>({}),perfHealth:()=>({}),detailHead:()=>'<header>商品</header>',sourcePanel:()=>'<h2>领星数据</h2>',
    perfView:()=>'<h2>周期数据</h2>',liveFreightView:()=>'<h2>货件时间线</h2>',content:()=>'<h2>前台链接与确认</h2>',
    promo:()=>'<h2>当前推广方案</h2>',reviews:()=>'<h2>维护计划</h2>',esc:String,VIEW_NAME:labels};
  const run=()=>vm.runInNewContext(block('function stageView(L){','function ownerLabel(')+'stageView([current()])',ctx);
  for(const [view,heading] of Object.entries({logistics:'货件时间线',content:'前台链接与确认',promo:'当前推广方案',reviews:'维护计划',perf:'周期数据'})){
    ctx.state.view=view;
    ctx.window.publishedSnapshotReadonly=true;
    const online=run();
    ctx.window.publishedSnapshotReadonly=false;
    assert.equal(online,run());
    assert.ok(online.includes('<h2>'+heading+'</h2>'));
    assert.doesNotMatch(online,/共享指定新品|已同步经营数据/);
  }
});

test('ASIN 360 保留首页日期并用同一份完整日报计算缩短周期',()=>{
  const context={addDays:(day,days)=>new Date(Date.parse(day)+days*86400000).toISOString().slice(0,10)};
  const windowFor=vm.runInNewContext(block('function orbitReportWindow(','function orbitBuckets(')+'orbitReportWindow',context);
  const rows=[{date:'2026-12-01',order_items:1,gross_profit:3},{date:'2026-12-02',order_items:2,gross_profit:5},
    {date:'2026-12-03',order_items:4,gross_profit:6}];
  const report={from:'2026-12-01',to:'2026-12-03',metrics:{orders:7,profit:14},modules:{daily:{rows}}};
  const recent=windowFor(report,2);
  assert.equal(recent.from,'2026-12-02');
  assert.equal(recent.metrics.orders,6);
  assert.equal(recent.metrics.profit,11);
  assert.equal(recent.metrics.sales,null);
  const passed=windowFor(report,2,{from:'2026-12-01',to:'2026-12-02'});
  assert.equal(passed.to,'2026-12-02');
  assert.equal(passed.metrics.orders,3);
  assert.equal(windowFor(report,0).metrics,report.metrics);
  assert.equal(windowFor({...report,modules:{daily:{rows:rows.slice(0,2)}}},2).metrics.orders,null);
});

test('ASIN 360 自然订单无效时留空，保留真实零值与广告归因订单',()=>{
  const bucket=vm.runInNewContext(block('function orbitBuckets(','function trend360(')+'orbitBuckets');
  const rows=[
    {date:'2026-12-01',order_items:0,nature_order_items:-1,ad_order_quantity:1},
    {date:'2026-12-02',order_items:0,nature_order_items:0,ad_order_quantity:0},
    {date:'2026-12-03',order_items:2,nature_order_items:2,ad_order_quantity:0},
  ];
  const daily=bucket(rows,'day'),weekly=bucket(rows,'week'),monthly=bucket(rows,'month');
  assert.equal(daily[0].nature_order_items,null);
  assert.equal(daily[0].ad_order_quantity,1);
  assert.equal(daily[1].nature_order_items,0);
  assert.equal(daily[2].nature_order_items,2);
  for(const totals of [weekly[0],monthly[0]]){
    assert.equal(totals.order_items,2);
    assert.equal(totals.ad_order_quantity,1);
    assert.equal(totals.nature_order_items,null);
  }
  assert.equal(bucket(rows.slice(1),'week')[0].nature_order_items,2);
});

test('在线 AI 保留周期总结，实时生成入口只在有模型路由的版本显示',()=>{
  const render=readonly=>vm.runInNewContext(block('function orbitTrendView(','function dashboard360(')+"orbitTrendView({}, {})",{
    trackerTrendModule:{trackerTrendFacts:()=>({facts:[{value:1}]}),trendGroups:{}},
    trendReports:new Map(),trendRunKey:()=>'',window:{publishedSnapshotReadonly:readonly},
    cycleTrendView:()=>'<h3>自动周期总结</h3>',trendItems:()=>'',
  });
  assert.match(render(true),/自动周期总结/);
  assert.doesNotMatch(render(true),/data-act="orbit-ai-trend"/);
  assert.match(render(false),/data-act="orbit-ai-trend"/);
});

test('部分明细失败、恢复、无效时间与落盘失败的状态和时间戳',async()=>{
  let value=snap();
  const {ctx,link}=harness(async()=>({ok:true,json:async()=>value}));
  value.modules.weekly={error:'服务不可用'};
  await ctx.syncAllTracked();
  assert.match(ctx.syncControl(),/部分更新.*周报/);
  value={...snap(),syncedAt:'2026-12-03T12:05:00Z'};
  await ctx.syncAllTracked();assert.match(ctx.syncControl(),/已更新 1 \/ 1 款/);
  const saved=link.lingxingUpdate;
  value={...snap(),syncedAt:'bad'};await ctx.syncAllTracked();
  assert.match(ctx.syncControl(),/已更新 0 \/ 1 款/);assert.equal(link.lingxingUpdate,saved);
  ctx.save=async()=>{throw Error('空间不足');};value=snap();await ctx.syncAllTracked();
  assert.match(ctx.syncControl(),/同步失败：空间不足/);assert.equal(link.lingxingUpdate,saved);
});

test('同范围请求去重，不同日期请求排队并保留最后一次的日期',async()=>{
  const reads=[];let release;
  const {ctx,link}=harness(async url=>{
    reads.push(new URL(url,'http://localhost'));
    if(reads.length===1)await new Promise(resolve=>{release=resolve;});
    const q=reads.at(-1).searchParams;
    return {ok:true,json:async()=>({...snap(),from:q.get('from'),to:q.get('to')})};
  });
  const a={range:'custom',from:'2026-11-02',to:'2026-11-08'},b={range:'custom',from:'2026-11-09',to:'2026-11-15'};
  const first=ctx.syncLink(a),duplicate=ctx.syncLink(a),last=ctx.syncLink(b);
  assert.equal(reads.length,1);release();await Promise.all([first,duplicate,last]);
  assert.equal(reads.length,2);assert.equal(link.lingxingUpdate.from,b.from);assert.equal(link.lingxingUpdate.to,b.to);
});

test('日期选择从同一份已同步报表恢复，大屏与各 Tab 使用相同的报告对象',async()=>{
  const reads=[];
  const {ctx,link}=harness(async url=>{
    const q=new URL(url,'http://tracker.test').searchParams;
    reads.push(q);
    return {ok:true,json:async()=>({...snap(),from:q.get('from'),to:q.get('to'),syncedAt:new Date().toISOString()})};
  });
  const range={range:'custom',from:'2024-11-02',to:'2024-11-08'};
  await ctx.syncLink(range);
  const report=ctx.syncedReport(link);
  report.syncedAt='2024-11-09T12:00:00Z';
  for(const view of ['overview','360','logistics','content','promo','reviews','perf']){
    ctx.state.view=view;
    assert.equal(await ctx.syncLink(),report);
    assert.equal(ctx.syncedReport(link),report);
  }
  assert.equal(reads.length,1);
  await ctx.syncAllTracked();
  assert.equal(reads.length,2);
  assert.equal(reads[1].get('refresh'),'1');
  assert.equal(reads[1].get('from'),range.from);
});

test('浏览器存储原子替换快照，旧行不混进失败模块，存储异常可恢复',async()=>{
  const storage=new Map();let fail=false;
  const ctx=vm.createContext({window:{trackerSourceMode:'live'},clone:structuredClone,isObj:o=>o&&typeof o==='object'&&!Array.isArray(o),
    toast:()=>{},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>{if(fail)throw Error('quota');storage.set(k,v);}}});
  vm.runInContext(block('function merge(a,b)','const clone=')+block('function localDb(){','render(true);\n(async function'),ctx);
  const db=ctx.localDb(),doc=db.doc('links/a');
  await doc.set({owner:'甲',lingxingUpdate:{modules:{daily:{rows:[1]}}}});
  await doc.update({lingxingUpdate:{syncedAt:stamp,modules:{daily:{error:'超时'}}}});
  const read=()=>JSON.parse([...storage.values()][0])['links/a'];
  assert.deepEqual(read().lingxingUpdate.modules.daily,{error:'超时'});assert.equal(read().owner,'甲');
  fail=true;await assert.rejects(doc.update({owner:'乙'}),/存储/);
  assert.equal(db._dump()['links/a'].owner,'甲');assert.equal(read().owner,'甲');
});

test('日转周再到经营分析：多件订单的链接 CVR、加权合计、零值与缺值',async()=>{
  const dates=['2026-11-29','2026-11-30'];
  const list=dates.map((rdate,i)=>({rdate,asins:[{sid:1,asin:'A'}],order_items:[2,1][i],volume:[4,1][i],
    sessions_total:[10,20][i],amount:50,spend:0,return_goods_count:0,currency_icon:'￥'}));
  const weeks=await loadTrackerWeeks(async()=>({data:{list}}),{sid:'1',asin:'A',byAsin:true,start:dates[0],end:dates[1]});
  const ctx=vm.createContext({window:{trackerSourceMode:'live'},num:Number.isFinite,PF:['sessions','units','sales','adSpend','adSales','adOrders','returns'],
    unitEcon:()=>({unit:1,price:1,missing:[]})});
  vm.runInContext(block('function perfCalc(','function perfHealth('),ctx);
  const calc=rows=>ctx.perfCalc({econ:{}},rows);
  assert.equal(calc(weeks).cvr,3/30);assert.equal(calc(weeks).S.units,5);assert.equal(calc(weeks).tacos,0);
  assert.equal(calc([{...weeks[0],sessions:0}]).cvr,null);
  assert.equal(calc([{...weeks[0],orders:null}]).cvr,null);
  const incomplete=calc([weeks[0],{...weeks[1],adSpend:null}]);assert.equal(incomplete.tacos,null);assert.equal(incomplete.net,null);
});
