import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrackerSchedule,trackerWindows} from './tracker-schedule.mjs';

const first=Date.parse('2026-12-02T21:30:00Z'),second=Date.parse('2026-12-03T08:30:00Z');
const ten=600_000;
const link={id:'designated',sid:'1',sku:'S',asin:'B000000000',range:'4w'};

test('北京时间 05:30 和 16:30 跨天对齐，不受服务主机时区影响',()=>{
  assert.equal(trackerWindows(first-1).next,first);
  assert.deepEqual(trackerWindows(first),{latest:first,next:second});
  assert.equal(trackerWindows(second-1).latest,first);
  assert.deepEqual(trackerWindows(second),{latest:second,next:first+86_400_000});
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
