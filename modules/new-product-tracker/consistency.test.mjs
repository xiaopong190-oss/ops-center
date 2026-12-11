import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {loadTrackerWeeks} from '../../ai-data-analysis/shared/tracker-reports.mjs';
import {trackerKeywordTrend,keywordReviewPrompt,parseKeywordReview} from '../../ai-data-analysis/tracker-trends.mjs';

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

test('分时预算按站点小时映射上海时间，并识别跨午夜、半小时时差和夏令时切换',()=>{
  const {budgetHourDisplay,budgetSiteZone}=vm.runInNewContext(block('const hourlyMinute=','function hourlyReportContext(')+
    block('const budgetClockPreferences=','function hourlyOverview(')+
    '\n({budgetHourDisplay,budgetSiteZone})',{shopFor:link=>link.shop,pad:n=>String(n).padStart(2,'0')});
  const clock=(zone,from,to,hour)=>{
    const display=budgetHourDisplay(zone,from,to,'shanghai'),slot=display.slots.find(row=>row.hour===hour);
    return [slot.label,slot.day,display.orderZone];
  };
  assert.equal(budgetSiteZone({site:'US',shop:{site:'US',timezone:'America/New_York'}}),'America/Los_Angeles');
  assert.deepEqual(clock('America/Los_Angeles','2026-12-01','2026-12-09',8),['00:00',1,'上海时间']);
  assert.deepEqual(clock('America/Los_Angeles','2026-07-01','2026-07-09',8),['23:00',0,'上海时间']);
  assert.deepEqual(clock('Europe/London','2026-12-01','2026-12-09',8),['16:00',0,'上海时间']);
  assert.deepEqual(clock('Asia/Kolkata','2026-12-01','2026-12-09',22),['00:30',1,'上海时间']);
  assert.deepEqual(clock('Asia/Tokyo','2026-12-01','2026-12-09',0),['23:00',-1,'上海时间']);
  assert.deepEqual(clock('America/Los_Angeles','2026-11-01','2026-11-01',8),['00:00',1,'站点时间']);
  assert.deepEqual(clock('America/Los_Angeles','2026-03-08','2026-03-08',8),['23:00',0,'站点时间']);
  assert.deepEqual(clock('America/Los_Angeles','2026-10-20','2026-11-09',8),['00:00',1,'站点时间']);
  assert.equal(budgetHourDisplay('invalid','2026-12-01','2026-12-09','shanghai').available,false);
});

test('大量表格行按原始数值双向排序，缺值和占位行保留，零与负数独立比较',()=>{
  const sort=vm.runInNewContext(block('const trackerTableSorts=','function trackerSortHeaders(')+'\ntrackerSortRows',{esc:String});
  const row=(text,value,span=1)=>({cells:[{textContent:text,dataset:value===undefined?{}:{sortValue:value},
    colSpan:span,querySelector:()=>null}],hasAttribute:()=>false});
  const known=Array.from({length:1024},(_,i)=>row(String(512-i),(512-i).toString()));
  const na=row('—',''),formatted=row('£−12.75'),placeholder=row('暂无记录',undefined,3);
  const initial=[na,...known.slice(0,4),placeholder,...known.slice(4),formatted];
  let result;
  const parent={append:(...rows)=>{result=rows;}};
  sort(parent,initial,{column:0,direction:'ascending'});
  assert.equal(result[0],known.at(-1));
  assert.equal(result[5],placeholder);
  assert.equal(result.at(-1),na);
  assert.equal(result[result.indexOf(formatted)+1].cells[0].dataset.sortValue,'-12');
  sort(parent,result,{column:0,direction:'descending'});
  assert.equal(result[0],known[0]);
  assert.equal(result[5],placeholder);
  assert.equal(result.at(-1),na);
  assert.equal(result.findIndex(item=>item.cells[0].dataset.sortValue==='0'),513);
});

test('关键词复盘只比较连续结束日、同类目与实际排名，可验证模型证据',()=>{
  const dates=Array.from({length:12},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
  const data=trackerKeywordTrend({from:dates[0],to:dates.at(-1),modules:{
    daily:{rows:dates.map((date,i)=>({date,nature_order_items:i%3,bsr:[{level:'major',category:'Home',rank:800-i%3},
      {level:'minor',category:'Camera',rank:99-i%3}]}))},
    keywordTracking:{daily:dates.map((date,i)=>({from:date,to:date,exact:[],searches:[
      {text:'window camera',orders:i%3,clicks:10,naturalRank:20-i%3},
      {text:'door camera',orders:0,clicks:4}],searchIncomplete:i===1}))}
  }},'小类 · Camera','2026-12-12');
  assert.equal(data.days.at(-1).open,true);
  assert.equal(data.closedDays,11);
  assert.equal(data.scored.length,1);
  const [sale]=data.facts.filter(row=>row.topic==='sales');
  assert.deepEqual([sale.r,sale.n,sale.lag],[1,8,0]);
  assert.equal(data.series('searches','window camera')[0].orders,0);
  assert.equal(data.series('searches','unavailable')[0].orders,null);
  assert.equal(data.series('searches','window camera')[0].bsr,99);
  const {facts}=keywordReviewPrompt(data);
  const answer={topic:'sales',insight:'同向变化',action:'核对日期',evidence:[sale.id]};
  assert.deepEqual(parseKeywordReview(JSON.stringify({findings:[answer]}),facts),[answer]);
  assert.throws(()=>parseKeywordReview(JSON.stringify({findings:[{...answer,topic:'organic'}]}),facts),/可核查/);
});

test('相同关键词的搜索词和精确投放日数据分开，旧快照的零自然位作为缺值',()=>{
  const date='2026-12-08',word='window camera';
  const snapshot={from:date,to:date,closedThrough:date,modules:{
    daily:{rows:[{date,nature_order_items:0,sessions_total:3}]},
    keywordTracking:{version:3,daily:[{from:date,to:date,
      searches:[{text:word,orders:0,clicks:4,naturalRank:0}],
      exact:[{text:word,orders:2,clicks:5,naturalRank:17,naturalRankSource:'xiyou'}]}]}
  }};
  const data=trackerKeywordTrend(snapshot);
  const series=kind=>data.series(kind,word).map(({orders,clicks,cvr,rank,rankSource,organic,sessions})=>[orders,clicks,cvr,rank,rankSource,organic,sessions]);
  assert.deepEqual(series('searches'),[[0,4,0,null,null,0,3]]);
  assert.deepEqual(series('exact'),[[2,5,40,17,'xiyou',0,3]]);
});

test('英国和欧洲按站点标准税率估算 VAT，未税售价只计一次',()=>{
  const vatCode=block('const TRACKER_STANDARD_VAT=','function perfHealth(')+
    block('function perfLinkedAnalysis(','function perfAnalysisState(')+block('function perfLatestPriceSuggestion(','function perfLatestView(');
  const math=vm.runInNewContext(vatCode+'\n({standardVatRate,unitEcon,perfCalc,perfLinkedAnalysis,perfLatestPriceSuggestion})',{
    shopFor:link=>link.shop,num:Number.isFinite,shipAvgHead:()=>null,productReferencePrice:()=>null,PERF_UNIT_AMOUNT_MAX:1000000,
    window:{trackerSourceMode:'live'},PF:['sales','units','sessions','adSpend','adSales','adOrders','returns']
  });
  const equal=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);
  const uk={site:'GB',econ:{commission:0,cogs:20,head:0,fba:0,targetMargin:10}};
  const unit=math.unitEcon(uk,120,0);
  equal(unit.vat,20);equal(unit.netPrice,100);equal(unit.unit,80);
  equal(math.unitEcon(uk,120,.25).unit,60);
  const net=math.unitEcon({...uk,econ:{...uk.econ,vatPriceBasis:'net'}},100,0);
  equal(net.vat,20);equal(net.unit,80);
  assert.equal(math.unitEcon({...uk,econ:{...uk.econ,vatRate:0}},120,0).vat,0);
  assert.equal(math.unitEcon({...uk,site:'US',econ:{...uk.econ,vatRate:20}},120,0).vat,0);
  assert.equal(math.standardVatRate({site:'DE'}),19);
  assert.equal(math.standardVatRate({site:'IT'}),22);
  assert.equal(math.standardVatRate({site:'FI'}),25.5);
  assert.equal(math.standardVatRate({shop:{site:'FR'},site:'US'}),20);
  const row={sales:120,units:1,adSpend:12,adOrders:1,returns:0};
  const report=math.perfCalc({...uk,econ:{...uk.econ,vatPriceBasis:'net'}},[row]);
  equal(report.net,68);equal(report.margin,.68);equal(report.tacos,.10);
  const target=math.perfLinkedAnalysis(uk.econ,report,unit,[row]);
  equal(target.targetProfit,10);equal(target.margin,.68);
  equal(math.perfLatestPriceSuggestion(uk.econ,unit,target),128/3);
});

test('英镑试算使用同一快照的英镑费用与广告花费，保留手填和真实零额',()=>{
  const context=vm.runInNewContext(block('function perfCurrencyCode(','function perfLinkedAnalysis(')+'\nperfTrialContext',{
    window:{trackerSourceMode:'live'},productFor:link=>link.product,syncedReport:link=>link.report,shipAvgHead:()=>null,
    num:Number.isFinite,perfFieldIssue:()=>'',productReferencePrice:link=>link.product?.price??null,perfCalc:link=>({applied:link.econ})
  });
  const report={metrics:{report:{currency_code:'GBP'},sales:30,units:1,adSpend:0},trialMetrics:{currency:'￥',sales:300,units:1,adSpend:99},
    modules:{trialCosts:{rows:[['cogs',70,'CNY',2,3],['cogs',7,'GBP',2,3],['fba',3,'GBP',3,3]]}}};
  const week={sales:300,units:3,adSpend:99};
  const trial=context({product:{currency:'GBP'},econ:{fba:4},report},{S:week,retRate:0},[week]);
  assert.equal(trial.values.price,30);
  assert.equal(trial.values.cogs,7);
  assert.equal(trial.auto.cogs,'领星订单 2/3 件');
  assert.equal(trial.values.trialAdSpend,0);
  assert.equal(trial.c.applied.cogs,7);
  assert.equal(trial.values.fba,4);
  assert.equal(trial.auto.fba,undefined);
  const shared={product:{currency:'GBP',price:35},econ:{price:null},report};
  const reference=context(shared,{S:week},[week]);
  assert.equal(reference.price,35);
  assert.equal(reference.auto.price,'共享商品');
  const manual=context({...shared,econ:{price:39.5}},{S:week},[week]);
  assert.equal(manual.price,39.5);
  assert.equal(manual.auto.price,undefined);
});

test('经营数据按快照截止日取7天和14天，原币与人民币按日期对齐，缺值不套用全期金额',()=>{
  const dates=Array.from({length:14},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
  const listing={econ:{}},report={from:'2026-12-01',to:'2026-12-14',metrics:{currency:'£',orders:80,adSpend:999,report:{currency_code:'GBP'}},
    trialMetrics:{currency:'¥',adSpend:999,units:100},modules:{daily:{rows:dates.map((date,i)=>({date,order_items:i+1,volume:i+1,amount:20,spend:-2,return_goods_count:0}))},
      dailyCny:{rows:dates.slice(1).map(date=>({date,amount:200,spend:-10}))}}};
  const ctx=vm.runInNewContext(block('const perfDayRanges=','// Current standard rates')+
    block('function perfCurrencyCode(','function perfLinkedAnalysis(')+'\n({perfDateWindow,perfDaySelections,perfTrialContext})',{
      window:{trackerSourceMode:'live'},syncScope:()=> 'listing',num:Number.isFinite,
      addDays:(s,n)=>new Date(Date.parse(s)+n*86400000).toISOString().slice(0,10),
      syncedReport:()=>report,productFor:()=>null,perfCalc:()=>({}),perfFieldIssue:()=>'',shipAvgHead:()=>null,productReferencePrice:()=>null
    });
  ctx.perfDaySelections.set('listing',7);
  const short=ctx.perfDateWindow(listing,report);
  assert.deepEqual([short.from,short.to,short.coverage,short.cnyCoverage,short.metrics.orders,short.metrics.adSpend],['2026-12-08','2026-12-14',7,7,77,14]);
  const calc={S:{sales:1400,adSpend:70,units:77},retRate:0};
  assert.equal(ctx.perfTrialContext(listing,calc,short.records,short).values.trialAdSpend,70);
  assert.equal(ctx.perfTrialContext({econ:{trialAdSpend:125}},calc,short.records,short).values.trialAdSpend,125);
  delete report.modules.dailyCny;
  const legacy=ctx.perfDateWindow(listing,report);
  assert.equal(ctx.perfTrialContext(listing,calc,legacy.records,legacy).values.trialAdSpend,null);
  ctx.perfDaySelections.set('listing',14);
  assert.equal(ctx.perfDateWindow(listing,report).metrics.orders,105);
});

test('线上与本机显示所选商品领星取数时间，汇总时不显示单品时间',()=>{
  const {ctx,link}=harness();
  link.lingxingUpdate={...snap(),scope:JSON.stringify([link.sid,link.asin,link.sku])};
  const stampOf=markup=>markup.match(/<time class="report-source-time" datetime="([^"]+)">([^<]+)<\/time>/)?.slice(1);
  const local=stampOf(ctx.syncControl());
  assert.equal(local[0],stamp);
  assert.match(ctx.syncControl(),/data-tracker-sync-scope.*采购成本、FBA 配送费、同币种广告花费/);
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
  const ctx=vm.createContext({window:{trackerSourceMode:'live'},num:Number.isFinite,productReferencePrice:()=>null,PF:['sessions','units','sales','adSpend','adSales','adOrders','returns'],
    unitEcon:()=>({unit:1,price:1,missing:[]})});
  vm.runInContext(block('function perfCalc(','function perfHealth('),ctx);
  const calc=rows=>ctx.perfCalc({econ:{}},rows);
  assert.equal(calc(weeks).cvr,3/30);assert.equal(calc(weeks).S.units,5);assert.equal(calc(weeks).tacos,0);
  assert.equal(calc([{...weeks[0],sessions:0}]).cvr,null);
  assert.equal(calc([{...weeks[0],orders:null}]).cvr,null);
  const incomplete=calc([weeks[0],{...weeks[1],adSpend:null}]);assert.equal(incomplete.tacos,null);assert.equal(incomplete.net,null);
});
