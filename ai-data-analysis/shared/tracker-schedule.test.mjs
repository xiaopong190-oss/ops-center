import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrackerSchedule,trackerWindows,trackerDailyWindow,trackerMarket,trackerMarketDay} from './tracker-schedule.mjs';
import {summarizeTrackerCycle} from '../tracker-intelligence.mjs';

const first=Date.parse('2026-12-02T21:30:00Z'),second=Date.parse('2026-12-03T08:30:00Z');
const ten=600_000;
const link={id:'designated',sid:'1',sku:'S',asin:'B000000000',range:'4w'};

test('北京时间 05:30 和 16:30 跨天对齐，不受服务主机时区影响',()=>{
  assert.equal(trackerWindows(first-1).next,first);
  assert.deepEqual(trackerWindows(first),{latest:first,next:second});
  assert.equal(trackerWindows(second-1).latest,first);
  assert.deepEqual(trackerWindows(second),{latest:second,next:first+86_400_000});
});

test('指定 UK 和 US 两款每天只取一个已结束站点日，自定义历史和重启不影响任务',async()=>{
  const wsc={...link,id:'uk',sku:'WSC01',asin:'B0HHNCKGZW',marketDaily:'UK'};
  const fb={...link,id:'us',sku:'FB100',asin:'B0GH78L65N',marketDaily:'US'};
  const preWindow=Date.parse('2026-12-03T04:00:00Z');
  assert.equal(trackerMarket(wsc,{site:'UK'}),'UK');
  assert.equal(trackerMarket(fb,{site:'UK'}),null);
  assert.equal(trackerMarketDay(preWindow,'UK'),'2026-12-02');
  assert.equal(trackerMarketDay(preWindow,'US'),'2026-12-01');
  assert.equal(trackerDailyWindow(preWindow).next,second);
  let clock=preWindow,stored;
  const calls=[];
  const open=()=>createTrackerSchedule({now:()=>clock,load:()=>stored,save:value=>{stored=structuredClone(value);},
    collect:async(query,previous)=>{
      calls.push({market:query.marketDaily,to:query.to,range:query.range,previous:previous?.closedThrough});
      return {syncedAt:new Date(clock).toISOString(),closedThrough:query.to};
    }});
  let app=open();
  await app.configure('shared',[wsc,fb],true);await app.tick();
  assert.deepEqual(calls,[{market:'UK',to:'2026-12-01',range:'4w',previous:undefined},{market:'US',to:'2026-12-01',range:'4w',previous:undefined}]);
  app=open();clock=second-1;
  await app.configure('shared',[{...wsc,range:'custom',from:'2026-09-01',to:'2026-09-08'},fb],true);
  await app.tick();assert.equal(calls.length,2);
  clock=second;await app.tick();await app.tick();
  assert.deepEqual(calls.slice(2),[{market:'UK',to:'2026-12-02',range:'4w',previous:'2026-12-01'},{market:'US',to:'2026-12-02',range:'4w',previous:'2026-12-01'}]);
  const result=await app.configure('shared',[wsc,fb],true);
  assert.deepEqual(result.map(row=>[row.market,row.closedThrough,row.next]),[['UK','2026-12-02','2026-12-04T08:30:00.000Z'],['US','2026-12-02','2026-12-04T08:30:00.000Z']]);
});

test('失败后每隔十分钟重试，跨进程恢复，保留上次完整结果并在成功后停止重试',async()=>{
  let current=first-1,stored,calls=0,fail=false;
  const open=()=>createTrackerSchedule({now:()=>current,load:()=>stored,save:value=>{stored=structuredClone(value);},collect:async()=>{
    calls++;
    if(fail)throw Error('日报未更新');
    return {syncedAt:new Date(current).toISOString()};
  }});
  let app=open();
  await app.configure('browser-a',[link]);
  await app.configure('browser-b',[{...link,id:'other'}]);
  await app.tick();assert.equal(calls,0);
  current=first;
  await Promise.all([app.tick(),app.tick()]);
  assert.equal(calls,1);
  const [completed]=await app.configure('browser-a',[link]);
  current=second-1;await app.tick();assert.equal(calls,1);
  current=second;fail=true;await app.tick();
  assert.equal(calls,2);
  const [failure]=await app.configure('browser-a',[link]);
  assert.equal(failure.next,new Date(second+ten).toISOString());
  assert.equal(failure.error,'日报未更新');
  assert.deepEqual(failure.report,completed.report);
  app=open();current+=ten-1;await app.tick();assert.equal(calls,2);
  current++;await app.tick();assert.equal(calls,3);
  current+=ten;fail=false;await app.tick();assert.equal(calls,4);
  const [recovered]=await app.configure('browser-a',[link]);
  assert.equal(recovered.error,'');assert.equal(recovered.report.syncedAt,new Date(current).toISOString());
  current+=ten;await app.tick();assert.equal(calls,4);
  const [same]=await app.configure('browser-b',[{...link,id:'other',since:recovered.report.syncedAt}]);
  assert.equal(same.report,null);
});

test('固定历史和已移出跟踪名单的商品不取数',async()=>{
  let calls=0;
  let current=first-1;
  const app=createTrackerSchedule({now:()=>current,load:()=>null,save:()=>{},collect:()=>{calls++;}});
  const old={...link,range:'custom',from:'2026-10-01',to:'2026-10-07'};
  await app.configure('browser-a',[old,link]);await app.configure('browser-a',[old]);
  current=first;await app.tick();assert.equal(calls,0);
});

test('取数和 AI 独立运行，周期总结落盘后可跨进程读取并保留商品学习记录',async()=>{
  let clock=first-1,stored,sourceCalls=0,modelCalls=0;
  const rows=Array.from({length:14},(_,i)=>({date:new Date(Date.parse('2026-11-19')+i*86_400_000).toISOString().slice(0,10),order_items:5,sessions_total:30}));
  const snapshot={from:'2026-11-19',to:'2026-12-03',metrics:{currency:'£'},modules:{daily:{rows}}};
  const open=()=>createTrackerSchedule({now:()=>clock,load:()=>stored,save:value=>{stored=structuredClone(value);},
    collect:async()=>{
      sourceCalls++;
      return {...snapshot,syncedAt:new Date(clock).toISOString()};
    },
    summarize:summarizeTrackerCycle,
    enrich:async()=>{modelCalls++;return {status:'unconfigured'};}
  });
  let app=open();
  await app.configure('browser',[link]);
  clock=first;await app.tick();
  assert.equal(sourceCalls,1);assert.equal(modelCalls,0);
  app=open();await app.analyze();
  const [visible]=await app.configure('browser',[link]);
  assert.equal(visible.diagnosis.sourceSyncedAt,visible.report.syncedAt);
  assert.equal(visible.diagnosis.evolution.weeks,undefined);
  assert.equal(visible.diagnosis.model.status,'unconfigured');
  app=open();await app.analyze();assert.equal(modelCalls,1);
  assert.equal(Object.keys(stored.learning).length,1);
  await app.configure('browser',[{...link,range:'12w'}]);
  assert.equal(Object.keys(stored.learning).length,1);
  assert.equal(sourceCalls,1);
});
