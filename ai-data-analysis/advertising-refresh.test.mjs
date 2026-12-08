import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createAdvertisingRefresh,recentAdvertisingRange} from './advertising-refresh.mjs';
import {entityKey,groups,ratio,reviewEvidence,scoped,totals} from './advertising-metrics.mjs';
import {readAdvertising} from './shared/advertising-report.mjs';
import {advertisingRefreshInterval,createAdvertisingReports} from './shared/advertising-report-cache.mjs';
import {readModelDiagnosis,reviewSteps} from './advertising-review-model.mjs';
import {service} from './shared/server.mjs';

const scope={sid:'1',start:'2026-11-01',end:'2026-11-30',basis:'keyword'};
const earlier='2026-12-05T09:15:00.000Z';
const later='2026-12-05T09:16:00.000Z';
const master={mode:'live',syncedAt:'2026-12-05T06:00:00.000Z',shops:[{sid:'1',name:'US',currency:'USD'}],
  from:scope.start,to:scope.end,rows:[],products:[],performance:[]};
const wire=(profile,index=1)=>({profile_id:profile,campaign_id:'17',campaign_name:'活动',ad_group_id:'27',
  ad_group_name:'广告组',keyword_id:String(index),keyword_text:'同名关键词',sponsored_type:'sp',
  spends:'3',sales:'12',impressions:'25',clicks:'5',orders:'1'});

test('最近 7、14、30 天按本地日历包含今天，跨月和跨年时天数准确',()=>{
  const today=new Date(2026,11,8,23,55);
  assert.deepEqual([7,14,30].map(days=>recentAdvertisingRange(days,today)),[
    {start:'2026-12-02',end:'2026-12-08'},
    {start:'2026-11-25',end:'2026-12-08'},
    {start:'2026-11-09',end:'2026-12-08'}
  ]);
  assert.deepEqual(recentAdvertisingRange(7,new Date(2027,0,2)),{start:'2026-12-27',end:'2027-01-02'});
  assert.deepEqual(recentAdvertisingRange(7,new Date(2026,2,10)),{start:'2026-03-04',end:'2026-03-10'});
});

test('报表按店铺、周期和口径落盘，重启可读，失败保留旧时间并在下一次成功后整体替换',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'selling-ads-cache-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let now=Date.parse(earlier),reads=0,limited=false;
  const client={business:async tool=>{
    if(tool==='ad_auth_shops')return [{sid:1,profile_id:5}];
    reads++;
    if(limited)throw Error('429 fixture rate limit');
    return {recordsFiltered:1,data:[wire(5,reads)]};
  }};
  const open=()=>createAdvertisingReports({directory,client,now:()=>now});
  const first=open();
  const initial=await first.get(master,scope);
  assert.equal(initial.retrievedAt,earlier);
  const restarted=open();
  assert.equal((await restarted.get(master,scope)).sync.fromCache,true);
  assert.equal(reads,1);
  now+=advertisingRefreshInterval;
  limited=true;
  const outage=await restarted.get(master,scope);
  assert.equal(outage.sync.stale,true);
  assert.match(outage.sync.error,/限流/);
  assert.equal(outage.retrievedAt,initial.retrievedAt);
  await restarted.get(master,scope);
  assert.equal(reads,2);
  await assert.rejects(restarted.get(master,{...scope,basis:'product'}),/限流/);
  limited=false;
  now+=1000;
  const [forced,joined]=await Promise.all([restarted.get(master,scope,{force:true}),restarted.get(master,scope,{force:true})]);
  assert.equal(forced,joined);
  assert.equal(reads,4);
  assert.equal(forced.sync.error,'');
  assert.notEqual(forced.retrievedAt,initial.retrievedAt);
  assert.equal(forced.rows[0].keyword,'4');
});

test('AI 复盘只接收当前层级可执行的步骤，模型不能替换验证标准或给出自定目标',()=>{
  const options=reviewSteps('keyword',true);
  const reason='需要核对产生花费的搜索词是否与商品相关';
  const result=readModelDiagnosis({text:'```json\n'+JSON.stringify({step:'terms',reason,verification:'目标 35%'})+'\n```'},options);
  assert.deepEqual(result,{step:'terms',reason,...options.terms});
  assert.equal(readModelDiagnosis({text:'{"step":"terms","reason":"目标低于 35%"}'},options).reason,'');
  assert.throws(()=>readModelDiagnosis({text:'{"step":"history","reason":"调整竞价"}',requestId:'fixture'},options),
    error=>error.requestId==='fixture'&&/依据/.test(error.message));
});

test('后台只刷新最近访问且接近今天的报表，即使页面已关闭',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ad-recent-cache-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let now=Date.parse('2026-12-01T07:00:00Z');
  const periods=[];
  const client={business:async(tool,args)=>{
    if(tool==='ad_auth_shops')return [{sid:1,profile_id:5}];
    periods.push(args.report_date);
    return {recordsFiltered:0,data:[]};
  }};
  const reports=createAdvertisingReports({directory,client,now:()=>now});
  await reports.get(master,scope);
  await reports.get(master,{...scope,start:'2026-10-01',end:'2026-10-31'});
  now+=advertisingRefreshInterval;
  await reports.refreshRecent(master);
  assert.deepEqual(periods,['2026-11-01 - 2026-11-30','2026-10-01 - 2026-10-31','2026-11-01 - 2026-11-30']);
  now+=86_400_000;
  await reports.refreshRecent(master);
  assert.equal(periods.length,3);
});

test('完整跨页后才记录读取时间，同名活动与关键词在多账户下按层级逐级合计',async()=>{
  const calls=[];
  let timeCalls=0;
  const client={business:async(tool,args)=>{
    if(tool==='ad_auth_shops')return {data:[{sid:'1',profile_id:'5'},{sid:'1',profile_id:'6'},{sid:'2',profile_id:'7'}]};
    assert.equal(tool,'ad_campaign_keyword_report');
    const [profile]=args.profile_ids;
    calls.push([profile,args.page,args.report_date]);
    if(profile===6)return {recordsFiltered:1,data:[wire(6)]};
    const detail=args.page===1?Array.from({length:100},(_,i)=>wire(5,i+1)):[wire(5,101)];
    return {recordsFiltered:101,data:[{profile_id:null,spends:10000},...detail]};
  }};
  const data=await readAdvertising(master,client,scope,()=>{
    timeCalls++;
    assert.deepEqual(calls,[[5,1,'2026-11-01 - 2026-11-30'],[5,2,'2026-11-01 - 2026-11-30'],[6,1,'2026-11-01 - 2026-11-30']]);
    return Date.parse(later);
  });
  assert.equal(timeCalls,1);
  assert.equal(data.retrievedAt,later);
  assert.equal(data.currency,'USD');
  assert.equal(totals(data.rows).spend,306);
  const campaign=groups(data.rows,'campaign')[0];
  const group=groups(scoped(data.rows,{campaign:campaign.key}),'group')[0];
  assert.equal(campaign.spend,303);
  assert.equal(group.spend,campaign.spend);
  const item=scoped(data.rows,{keyword:entityKey(data.rows[0],'keyword')});
  const evidence=reviewEvidence({scope,filters:{keyword:entityKey(data.rows[0],'keyword')},shop:'US',currency:data.currency,rows:item,metrics:totals(item)});
  assert.equal(evidence.明细条数,1);
  assert.equal(evidence.数值.spend,3);
  assert.equal(evidence.ACOS百分比,ratio(totals(item).spend,totals(item).sales,100));
  assert.equal(evidence.ROAS,4);
  assert.equal(master.syncedAt,'2026-12-05T06:00:00.000Z');
});

test('同范围刷新失败保留上次成功和时间，下一次成功整体替换，换范围清空旧数据',async()=>{
  const history=[],operations=[];
  const refresh=createAdvertisingRefresh(_=>new Promise((resolve,reject)=>operations.push({resolve,reject})),event=>history.push(event));
  const latest=()=>history.at(-1);
  let done=refresh(scope);
  const first={...scope,rows:[{id:1}],retrievedAt:earlier};
  operations[0].resolve(first);
  await done;
  done=refresh(scope);
  assert.deepEqual(latest(),{data:first,loading:true,error:''});
  operations[1].reject(Object.assign(Error('领星分页失败'),{status:502}));
  await done;
  assert.deepEqual(latest(),{data:first,loading:false,error:'领星分页失败'});
  done=refresh(scope);
  const replacement={...scope,rows:[{id:2}],retrievedAt:later};
  operations[2].resolve(replacement);
  await done;
  assert.deepEqual(latest(),{data:replacement,loading:false,error:''});
  done=refresh({...scope,basis:'product'});
  assert.deepEqual(latest(),{data:null,loading:true,error:''});
  operations[3].reject(Object.assign(Error('连接中断'),{status:502}));
  await done;
  assert.equal(latest().data,null);
});

test('晚到的上一范围响应不会覆盖当前选择，范围不符或账户无权都不标记成功',async()=>{
  const history=[],operations=[];
  const refresh=createAdvertisingRefresh(_=>new Promise((resolve,reject)=>operations.push({resolve,reject})),event=>history.push(event));
  const other={...scope,sid:'2',start:'2026-11-05',basis:'product'};
  const slow=refresh(scope),fast=refresh(other);
  const report={...other,rows:[],retrievedAt:later};
  operations[1].resolve(report);await fast;
  operations[0].resolve({...scope,rows:[{id:1}],retrievedAt:earlier});await slow;
  assert.equal(history.at(-1).data,report);
  let done=refresh(other);
  operations[2].resolve({...report,sid:'1'});
  await done;
  assert.equal(history.at(-1).data,report);
  assert.match(history.at(-1).error,/范围/);
  done=refresh(other);
  operations[3].reject(Object.assign(Error('没有权限'),{status:403}));
  await done;
  assert.equal(history.at(-1).data,null);
  done=refresh(other);
  operations[4].resolve({...other,rows:[],notice:'此店铺尚未关联领星广告账户'});
  await done;
  assert.equal(history.at(-1).data.retrievedAt,undefined);
  assert.match(history.at(-1).data.notice,/未关联/);
});

test('真实 HTTP 入口区分日期错误、完整空报表和分页中断，商品报表保持独立口径',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'advertising-refresh-test-'));
  const client={business:async(tool,args)=>{
    if(tool==='ad_auth_shops')return [{sid:1,profile_id:5}];
    if(tool==='ad_campaign_product_report'){
      assert.equal(args.profile_id,5);
      assert.equal(args.group_type,undefined);
      return {recordsFiltered:0,data:[]};
    }
    assert.equal(tool,'ad_campaign_keyword_report');
    return {recordsFiltered:2,data:args.page===1?[wire(5)]:[]};
  }};
  const server=service({directory:dir,providers:{source:client},client,loadModel:async()=>master});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{const closed=once(server,'close');server.close();await closed;await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const url=parameters=>base+'/api/advertising/report?'+new URLSearchParams(parameters);
  const empty=await fetch(url({...scope,basis:'product'}));
  assert.equal(empty.status,200);
  const body=await empty.json();
  assert.deepEqual(body.rows,[]);
  assert.equal(body.basis,'product');
  assert.ok(Number.isFinite(Date.parse(body.retrievedAt)));
  const bad=await fetch(url({...scope,start:'2026-02-29'}));
  assert.equal(bad.status,422);
  const failed=await fetch(url(scope));
  assert.equal(failed.status,502);
  const failedBody=await failed.json();
  assert.match(failedBody.error,/分页不完整/);
  assert.equal(failedBody.rows,undefined);
  assert.equal(failedBody.retrievedAt,undefined);
  assert.equal((await fetch(base+'/system/advertising-refresh.mjs')).status,200);
});
