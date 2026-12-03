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

test('前台自动更新的五分钟边界、后台标签页和同款在途请求',()=>{
  const now=Date.parse(stamp),l={id:'a',sid:'1',sku:'sku'},state={loaded:true,view:'perf',range:'4w'};
  let updated=now-299999,calls=0;
  const ctx=vm.createContext({window:{trackerSourceMode:'live'},document:{hidden:false},state,current:()=>l,filtered:()=>[l],
    Date:class extends Date{static now(){return now;}},syncScope:()=>l.id,syncPending:new Set(),syncErrors:new Map(),
    reportSelection:()=>({range:'4w'}),reportKey:()=>l.id,
    reportIsCurrent:(_link,snap)=>now-Date.parse(snap.syncedAt)<300000,
    syncedReport:()=>({scope:l.id,syncedAt:new Date(updated).toISOString(),modules:{weekly:{rows:[]}}})});
  vm.runInContext("const stageSyncAttempts=new Map();"+block('const reportTabs=','document.addEventListener(\'visibilitychange\''),ctx);
  ctx.syncLink=()=>{calls++;vm.runInContext("stageSyncAttempts.set('a',Date.now())",ctx);};
  ctx.refreshStage360();assert.equal(calls,0);
  updated--;ctx.document.hidden=true;ctx.refreshStage360();assert.equal(calls,0);
  ctx.document.hidden=false;ctx.syncPending.add('a');ctx.refreshStage360();assert.equal(calls,0);
  ctx.syncPending.clear();ctx.refreshStage360();ctx.refreshStage360();assert.equal(calls,1);
  ctx.state.view='overview';vm.runInContext('stageSyncAttempts.clear()',ctx);ctx.refreshStage360();
  ctx.state.view='360';ctx.refreshStage360();assert.equal(calls,1);
});
