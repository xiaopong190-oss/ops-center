import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import test from 'node:test';
import {advertisingManagement} from './shared/advertising-management.mjs';

const origin='http://127.0.0.1:4194';
const endpoint='/api/advertising/negatives';
const scope={sid:'1',profile:'22',campaign:'333',group:'4444'};
const previewInput={...scope,level:'group',match:'negativeExact',text:'travel lid\nTravel   Lid\nreplacement mug'};
const approval='a1f2e3d4-b1c2-d3e4-f1aa-a0b1c2d3e4f5';
const created=(index,adGroupId='4444')=>({index,target:{targetId:String(1020+index),campaignId:'333',
  ...(adGroupId?{adGroupId}:{}),targetLevel:adGroupId?'AD_GROUP':'CAMPAIGN',targetType:'KEYWORD',state:'ENABLED'}});

async function setup(t){
  const directory=await mkdtemp(join(tmpdir(),'advertising-negatives-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const state={writes:[],reply:{approval_ref:approval},approval:{approval_status:'pending'},groupState:'enabled',
    now:Date.parse('2026-12-05T09:00:00Z')};
  const client={
    async business(tool,params){
      if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:22}]};
      assert.equal(tool,'ad_campaign_group_report');
      assert.deepEqual(params.profile_ids,[22]);
      assert.deepEqual(params.campaign_id,['333']);
      return {recordsFiltered:1,data:[{profile_id:22,campaign_id:333,ad_group_id:4444,
        campaign_name:'SP Kettle',ad_group_name:'Discovery',state:state.groupState}]};
    },
    async writeAdvertising(tool,params){
      state.writes.push({tool,params});
      if(state.reply instanceof Error)throw state.reply;
      return typeof state.reply==='function'?state.reply():state.reply;
    },
    async advertisingApprovalStatus(ref){assert.equal(ref,approval);return state.approval;}
  };
  const {handle,tick}=advertisingManagement({directory,providers:{},client,now:()=>state.now});
  const master={shops:[{sid:1,name:'US test',currency:'USD'}]};
  async function call(action,body=scope,headers={origin,'content-type':'application/json'}){
    const request=Readable.from([Buffer.from(JSON.stringify(body))]);
    request.method=action?'POST':'GET';request.headers=headers;
    const url=new URL(endpoint+(action?'/'+action:'?'+new URLSearchParams(body)),origin);
    let result;
    assert.equal(await handle(request,url,(status,data)=>{result={status,...data};},master,origin),true);
    return result;
  }
  return {state,call,tick:()=>tick(master)};
}

test('关键词否定按真实广告组生成预览，确认一次写入领星，审批刷新读取逐词结果',async t=>{
  const {state,call,tick}=await setup(t);
  assert.equal((await call('preview',{...previewInput,profile:'23'})).status,403);
  assert.equal((await call('preview',{...previewInput,group:'7777'})).status,404);
  assert.equal((await call('preview',previewInput,{origin:'http://elsewhere','content-type':'application/json'})).status,403);
  assert.equal((await call('preview',{...previewInput,match:'negativePhrase',text:'one two three four five'})).status,400);
  assert.equal((await call('preview',{...previewInput,text:'B012345678'})).status,400);

  const draft=await call('preview',previewInput);
  assert.equal(draft.status,200);
  assert.equal(draft.record.target.campaignName,'SP Kettle');
  assert.equal(draft.record.target.groupName,'Discovery');
  assert.equal(draft.record.updatedAt,'2026-12-05T09:00:00.000Z');
  assert.deepEqual(draft.record.terms,['travel lid','replacement mug']);
  assert.equal(state.writes.length,0);
  const selection={...scope,id:draft.record.id};
  assert.equal((await call('confirm',selection)).status,400);
  state.now+=1000;
  const queued=await call('confirm',{...selection,confirmed:true,level:'campaign',text:'changed text'});
  assert.equal(queued.record.status,'queued');
  assert.equal((await call()).records[0].id,draft.record.id);
  assert.equal(state.writes.length,0);
  await tick();
  const submitted=await call('confirm',{...selection,confirmed:true});
  assert.equal(submitted.record.status,'approval');
  assert.equal(submitted.record.updatedAt,'2026-12-05T09:00:01.000Z');
  assert.equal(Object.hasOwn(submitted.record,'approvalRef'),false);
  assert.deepEqual(state.writes,[{tool:'advertising_add_negative_keywords',params:{profileId:22,negativeKeywords:[
    {campaignId:'333',adGroupId:'4444',keyword:'travel lid',matchType:'negativeExact',state:'ENABLED'},
    {campaignId:'333',adGroupId:'4444',keyword:'replacement mug',matchType:'negativeExact',state:'ENABLED'}
  ]}}]);
  state.now+=1000;
  const waiting=(await call('status',selection)).record;
  assert.equal(waiting.status,'approval');
  assert.equal(waiting.updatedAt,submitted.record.updatedAt);
  const other=await call('preview',previewInput);
  assert.equal((await call('confirm',{...scope,id:other.record.id,confirmed:true})).status,409);
  state.approval={approval_status:'approved',execution_status:'completed',execution_result:{code:0,data:{
    success:[created(0)],error:[{index:1,errors:[{code:'INVALID_ARGUMENT'}]}]
  }}};
  const after=await call('status',selection);
  assert.deepEqual(after.record.results,[{text:'travel lid',status:'created',targetId:'1020'},
    {text:'replacement mug',status:'rejected',code:'INVALID_ARGUMENT'}]);
  assert.equal(after.record.status,'partial');
  assert.equal(after.record.updatedAt,'2026-12-05T09:00:02.000Z');
  assert.equal((await call('confirm',{...selection,confirmed:true})).record.status,'partial');
  assert.equal((await call()).records[0].id,draft.record.id);
  assert.equal(state.writes.length,1);
});

test('超时预览不写入，两个并发确认只发一次领星请求',async t=>{
  const {state,call,tick}=await setup(t);
  const expired=(await call('preview',previewInput)).record;
  state.now+=15*60*1000+1;
  assert.equal((await call('confirm',{...scope,id:expired.id,confirmed:true})).status,409);
  assert.equal(state.writes.length,0);
  const current=(await call('preview',previewInput)).record;
  let release;
  let entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  state.reply=()=>{entered();return hold;};
  const confirmation={...scope,id:current.id,confirmed:true};
  assert.equal((await call('confirm',confirmation)).record.status,'queued');
  assert.equal((await call('confirm',confirmation)).record.status,'queued');
  const first=tick();
  await ready;
  try{
    assert.equal((await call('confirm',confirmation)).status,409);
    assert.equal(state.writes.length,1);
  }finally{release({approval_ref:approval});}
  await first;
  assert.equal((await call('confirm',confirmation)).record.status,'approval');
  assert.equal(state.writes.length,1);
});

test('活动级提交不发送广告组 ID，运输失败可查状态但不会重发',async t=>{
  const {state,call,tick}=await setup(t);
  state.reply={success:[created(0,'')],error:[]};
  const preview=await call('preview',{...previewInput,text:'replacement kettle lid',level:'campaign',match:'negativePhrase'});
  const command={...scope,id:preview.record.id,confirmed:true};
  assert.equal((await call('confirm',command)).record.status,'queued');
  await tick();
  const done=await call('confirm',command);
  assert.equal(done.record.status,'created');
  assert.deepEqual(state.writes[0].params.negativeKeywords,[{
    campaignId:'333',keyword:'replacement kettle lid',matchType:'negativePhrase',state:'ENABLED'
  }]);
  const next=await call('preview',{...previewInput,text:'travel mug'});
  state.groupState='archived';
  const choice={...scope,id:next.record.id,confirmed:true};
  assert.equal((await call('confirm',choice)).record.status,'queued');
  await tick();
  assert.equal((await call('confirm',choice)).record.status,'blocked');
  state.groupState='enabled';
  state.reply=new Error('connection dropped');
  const again=(await call('preview',{...previewInput,text:'travel mug'})).record;
  const newChoice={...choice,id:again.id};
  assert.equal((await call('confirm',newChoice)).record.status,'queued');
  await tick();
  assert.equal((await call('status',newChoice)).record.status,'unknown');
  assert.equal((await call('confirm',newChoice)).record.status,'unknown');
  await tick();
  assert.equal(state.writes.length,2);
});
