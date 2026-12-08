import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {setTimeout as pause} from 'node:timers/promises';
import {advertisingManagement,mcpUpdateRequest,updateRequest} from './shared/advertising-management.mjs';
import {service as createService} from './shared/server.mjs';

const site='http://127.0.0.1:4194';
const target={sid:'1',profile:'8',campaign:'19',group:'',start:'2026-11-01',end:'2026-11-30',basis:'keyword'};
const master={mode:'live',shops:[{sid:'1',name:'测试店铺',currency:'USD'}]};

test('4194 服务的定时任务处理已确认的本地记录，HTTP 状态从待同步变成回读一致',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ad-outbox-http-'));
  const body={...target,channel:'mcp'};
  let id,budget=10,sends=0;
  const client={
    async business(tool){
      if(tool==='ad_auth_shops')return [{sid:1,profile_id:8}];
      assert.equal(tool,'ad_campaign_report');
      return {recordsFiltered:1,data:[{profile_id:8,campaign_id:19,name:'测试活动',daily_budget:budget,state:'enabled'}]};
    },
    async writeAdvertising(tool,params){
      assert.equal(tool,'put_campaigns_sp');
      const record=JSON.parse(await readFile(join(directory,'advertising-changes','1-8-19-0',id+'.json'),'utf8'));
      assert.equal(record.status,'sending');
      assert.ok(record.confirmedAt);
      budget=Number(params.api_params.campaigns[0].budget.budget);
      sends++;
      return {success:true,apiResult:[{campaignId:19,code:'SUCCESS'}]};
    }
  };
  const server=createService({directory,client,providers:{source:client},loadModel:async()=>({...master,from:target.start,to:target.end,rows:[]})});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{const closed=once(server,'close');server.close();await closed;await rm(directory,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const endpoint=origin+'/api/advertising/manage/';
  const post=async (path,payload)=>{
    const response=await fetch(endpoint+path,{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({...body,...payload})});
    assert.equal(response.status,200);
    return (await response.json()).record;
  };
  id=(await post('preview',{field:'budget',value:12})).id;
  assert.equal((await post('confirm',{id,confirmed:true})).status,'queued');
  assert.equal(sends,0);
  const deadline=Date.now()+9000;
  let record;
  while(Date.now()<deadline&&record?.status!=='readback'){
    await pause(250);
    const status=await fetch(endpoint+'status?'+new URLSearchParams(body));
    assert.equal(status.status,200);
    [record]=(await status.json()).local;
  }
  assert.equal(record.status,'readback');
  assert.equal(sends,1);
  assert.equal((await post('confirm',{id,confirmed:true})).status,'readback');
});

test('SP 广告操作串联双源历史、AI 复盘、预览、人工确认和回读，确认重试不重复写入',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ad-management-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let value=10,writeCount=0,modelCount=0,uncertain=false;
  const client={business:async(tool,args)=>{
    if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:'8'}]};
    if(tool==='ad_operation_log_standard')return {data:[
      {campaignId:'19',operate_object:'campaign',type:'budget',old_logs:'8',new_logs:'10',local_time:'2026-11-30'},
      {campaignId:'99',operate_object:'campaign',new_logs:'unrelated'}
    ]};
    assert.equal(tool,'ad_campaign_keyword_report');
    return {recordsFiltered:1,data:[{profile_id:'8',campaign_id:'19',ad_group_id:'29',keyword_id:'39',
      sponsored_type:'sp',spends:'20',sales:'80',orders:'2',clicks:'20',impressions:'200'}]};
  }};
  const api={appId:'1234567890123456',tokenValue:async()=>'fixture-token',fetchImpl:async(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer fixture-token');
    const body=JSON.parse(options.body);
    if(url.pathname.endsWith('/spCampaigns')){
      assert.equal(body.profile_id,8);
      return Response.json({code:0,total:1,data:[{name:'测试活动',profile_id:8,campaign_id:19,state:'enabled',daily_budget:value,bidding:'{"adjustments":[]}' }]});
    }
    assert.ok(url.pathname.endsWith('/putSpCampaign'));
    assert.deepEqual(body,{profileId:8,campaigns:[{campaignId:19,isBaseValue:0,budget:{budgetType:'DAILY',budget:12}}]});
    writeCount++;
    if(uncertain)throw Error('模拟超时');
    value=12;
    return Response.json({code:1,success:true,data:{apiResult:[{campaignId:'19',code:'SUCCESS'}]},request_id:'fixture'});
  }};
  const providers={freightApi:()=>api,generate:async input=>{
    modelCount++;
    assert.match(input,/"spend":20/);
    assert.match(input,/"amazon":\{"rows"/);
    assert.doesNotMatch(input,/unrelated/);
    return {model:'fixture',text:'{"summary":"测试理由","verification":"记录复核","field":"budget","value":12}'};
  }};
  const setup=()=>advertisingManagement({directory:dir,providers,client,now:()=>Date.parse('2026-12-04T15:00:00Z')});
  let service=setup();
  async function run(action,params=target,origin=site){
    const req=Readable.from([Buffer.from(JSON.stringify(params))]);
    req.method=action?'POST':'GET';
    req.headers={origin,'content-type':'application/json'};
    let response;
    await service.handle(req,new URL(site+'/api/advertising/manage'+(action?'/'+action:'?'+new URLSearchParams(params))),
      (status,body)=>{response={status,body};},master,site);
    return response;
  }
  const {body:loaded}=await run('');
  assert.equal(loaded.history.lingxing.rows.length,1);
  assert.equal(loaded.history.amazon.rows.length,1);
  assert.equal(loaded.current.fields.budget,10);
  const {body:review}=await run('recommend');
  assert.equal(modelCount,1);
  assert.deepEqual(review.proposal,{field:'budget',before:10,after:12});
  const {body:{record:preview}}=await run('preview',{...target,field:'budget',value:12});
  assert.equal(writeCount,0);
  const input={...target,id:preview.id,confirmed:true};
  assert.equal((await run('confirm',{...input,confirmed:false})).status,400);
  assert.equal((await run('confirm',input,'https://elsewhere.example')).status,403);
  value=11;
  assert.equal((await run('confirm',input)).body.record.status,'queued');
  assert.equal(writeCount,0);
  service=setup();
  await service.tick(master);
  assert.equal((await run('confirm',input)).body.record.status,'blocked');
  assert.equal(writeCount,0);
  value=10;uncertain=true;
  const next=(await run('preview',{...target,field:'budget',value:12})).body.record;
  const confirmed={...input,id:next.id};
  assert.equal((await run('confirm',confirmed)).body.record.status,'queued');
  assert.equal(writeCount,0);
  await Promise.all([service.tick(master),service.tick(master)]);
  assert.equal((await run('confirm',confirmed)).body.record.status,'unknown');
  await service.tick(master);
  assert.equal(writeCount,1);
  value=12;
  assert.equal((await run('reconcile',confirmed)).body.record.status,'readback');
  assert.equal((await run('')).body.local.find(row=>row.id===next.id).status,'readback');
});

test('广告组与广告位的更新字段保持各自层级，保留其它已知广告位',()=>{
  assert.deepEqual(updateRequest({...target,group:'29'},'bid',.83,{}),{
    profile_id:8,adGroups:[{adGroupId:29,isBaseValue:0,defaultBid:.83}]
  });
  assert.deepEqual(updateRequest(target,'top',25,{placements:{top:10,rest:30}}),{
    profileId:8,campaigns:[{campaignId:19,isBaseValue:0,dynamicBidding:{placementBidding:[
      {placement:'PLACEMENT_TOP',percentage:25},{placement:'PLACEMENT_REST_OF_SEARCH',percentage:30}
    ]}}]
  });
  assert.throws(()=>updateRequest({...target,group:'29'},'top',25,{}),/不支持/);
  const mcp=mcpUpdateRequest(target,'top',25,{placements:{top:10,rest:30}});
  assert.equal(mcp.tool,'put_campaigns_sp');
  assert.equal(mcp.params.profile_id,'8');
  assert.deepEqual(mcp.params.api_params.campaigns,[{campaignId:'19',is_base_value:0,
    dynamicBidding:{placementBidding:[{placement:'PLACEMENT_TOP',percentage:25}]}}]);
  assert.deepEqual(mcpUpdateRequest({...target,group:'29'},'bid',.83,{}).params.api_params.adGroups,
    [{adGroupId:'29',is_base_value:0,defaultBid:'0.83'}]);
});

test('活动 MCP 广告位调整只提交所选位置，审批和回读可重复查询',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'campaign-mcp-approval-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ref='9ab12345-6789-4a01-8001-222222222222';
  let execution='pending', writes=0, approvalReads=0, top=10;
  const client={
    business:async(tool)=>{
      if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:'8'}]};
      if(tool==='ad_operation_log_standard')return {data:[]};
      assert.equal(tool,'ad_campaign_report');
      return {recordsFiltered:1,data:[{name:'活动甲',profile_id:8,campaign_id:19,state:'enabled',daily_budget:10,
        bidding:{strategy:'legacyForSales',adjustments:[
          {predicate:'placementTop',percentage:top},{predicate:'placementRestOfSearch',percentage:30}
        ]}}]};
    },
    writeAdvertising:async (tool,params)=>{
      writes++;
      assert.equal(tool,'put_campaigns_sp');
      assert.equal(params.profile_id,'8');
      assert.deepEqual(params.api_params.campaigns,[{campaignId:'19',is_base_value:0,
        dynamicBidding:{placementBidding:[{placement:'PLACEMENT_TOP',percentage:20}]}}]);
      return {approval_ref:ref};
    },
    advertisingApprovalStatus:async value=>{
      approvalReads++;
      assert.equal(value,ref);
      return {approval_status:execution==='pending'?'pending':'approved',execution_status:execution};
    }
  };
  const service=advertisingManagement({directory:dir,providers:{freightApi:()=>assert.fail('MCP 预览不走领星 API')},client});
  async function call(action,params={}){
    const body={...target,channel:'mcp',...params};
    const req=Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method=action?'POST':'GET';req.headers={origin:site,'content-type':'application/json'};
    let result;
    await service.handle(req,new URL(site+'/api/advertising/manage'+(action?'/'+action:'?'+new URLSearchParams(body))),
      (status,body)=>{result={status,body};},master,site);
    return result;
  }
  const initial=await call('');
  assert.equal(initial.body.current.channel,'mcp');
  assert.equal(initial.body.current.fields.strategy,'LEGACY_FOR_SALES');
  const staged=await call('preview',{field:'top',value:20});
  assert.deepEqual([staged.body.record.before,staged.body.record.after],[10,20]);
  assert.equal(writes,0);
  const input={id:staged.body.record.id,confirmed:true};
  assert.equal((await call('confirm',input)).body.record.status,'queued');
  assert.equal(writes,0);
  await service.tick(master);
  const submitted=await call('confirm',input);
  assert.equal(submitted.body.record.status,'approval');
  assert.doesNotMatch(JSON.stringify(submitted),new RegExp(ref));
  assert.equal((await call('confirm',input)).body.record.status,'approval');
  assert.equal(writes,1);
  assert.equal((await call('reconcile',input)).body.record.status,'approval');
  assert.equal(approvalReads,1);
  const another=await call('preview',{field:'rest',value:40});
  assert.equal((await call('confirm',{id:another.body.record.id,confirmed:true})).status,409);
  execution='succeeded';
  assert.equal((await call('reconcile',input)).body.record.status,'submitted');
  top=20;
  assert.equal((await call('reconcile',input)).body.record.status,'readback');
  assert.doesNotMatch(JSON.stringify(await call('')),new RegExp(ref));
  assert.equal(writes,1);
  assert.deepEqual(mcpUpdateRequest(target,'strategy','MANUAL',{}).params.api_params.campaigns,
    [{campaignId:'19',is_base_value:0,dynamicBidding:{strategy:'MANUAL'}}]);
});

test('活动内广告组目录隔离账号和父活动，AI 建议与 MCP 写入只触及指定广告组',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'inline-ad-groups-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let writes=0;
  const groups=[
    {profile_id:8,campaign_id:19,ad_group_id:29,name:'活动内广告组',state:'enabled',default_bid:.65},
    {profile_id:8,campaign_id:19,ad_group_id:30,name:'活动内归档组',state:'archived',default_bid:.8},
    {profile_id:8,campaign_id:20,ad_group_id:31,name:'其他活动组',state:'enabled',default_bid:.9},
    {profile_id:9,campaign_id:19,ad_group_id:32,name:'其他账户组',state:'enabled',default_bid:.5}
  ];
  const client={
    business:async(tool,args)=>{
      if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:'8'}]};
      if(tool==='ad_campaign_group_report'){
        assert.deepEqual(args.profile_ids,[8]);assert.deepEqual(args.campaign_id,['19']);
        const rows=args.ad_group_id?groups.filter(r=>args.ad_group_id.includes(String(r.ad_group_id))):groups;
        return {recordsFiltered:rows.length,data:rows};
      }
      if(tool==='ad_operation_log_standard'){
        assert.deepEqual(args.ad_group_id,['29']);
        return {data:[{campaignId:'19',adGroupId:'29',operate_object:'ad_group',type:'bid',old_logs:'.5',new_logs:'.65'}]};
      }
      assert.equal(tool,'ad_campaign_keyword_report');
      return {recordsFiltered:2,data:[{profile_id:'8',campaign_id:'19',ad_group_id:'29',keyword_id:'55',sponsored_type:'sp',
        spends:'18',sales:'60',orders:'3',clicks:'30',impressions:'200'},
      {profile_id:'8',campaign_id:'19',ad_group_id:'30',keyword_id:'56',sponsored_type:'sp',spends:'99'}]};
    },
    writeAdvertising:async(tool,params)=>{
      writes++;
      assert.equal(tool,'put_adGroups_sp');
      assert.deepEqual(params.api_params.adGroups,[{adGroupId:'29',is_base_value:0,name:'新版测试组'}]);
      groups[0].name='新版测试组';
      return {data:{apiResult:[{adGroupId:'29',code:'SUCCESS'}]}};
    }
  };
  const service=advertisingManagement({directory:dir,client,providers:{generate:async input=>{
    assert.match(input,/"spend":18/);assert.match(input,/"before":"\.5"/);assert.match(input,/"allowed":\["bid"\]/);
    assert.doesNotMatch(input,/其他活动组/);
    return {model:'fixture',text:'{"summary":"对照历史竞价","verification":"复核订单","field":"bid","value":0.7}'};
  }}});
  async function call(action='',params={},method=action==='groups'?'GET':'POST'){
    const body={...target,channel:'mcp',...params};
    const req=Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method=method;req.headers={origin:site,'content-type':'application/json'};
    let result;
    await service.handle(req,new URL(site+'/api/advertising/manage'+(action?'/'+action:'')+(method==='GET'?'?'+new URLSearchParams(body):'')),
      (status,body)=>{result={status,body};},master,site);
    return result;
  }
  const directory=await call('groups');
  assert.equal(directory.status,200);
  assert.deepEqual(directory.body.groups.map(r=>r.id),['29','30']);
  assert.deepEqual(directory.body.groups[1].available,[]);
  assert.equal((await call('groups',{},'POST')).status,405);
  const review=await call('recommend',{group:'29',field:'bid'});
  assert.deepEqual(review.body.proposal,{field:'bid',before:.65,after:.7});
  const preview=(await call('preview',{group:'29',field:'name',value:'新版测试组'})).body.record;
  assert.equal(writes,0);
  assert.equal((await call('confirm',{group:'30',id:preview.id,confirmed:true})).status,404);
  assert.equal((await call('confirm',{group:'29',id:preview.id,confirmed:true})).body.record.status,'queued');
  await service.tick(master);
  assert.equal((await call('confirm',{group:'29',id:preview.id,confirmed:true})).body.record.status,'readback');
  assert.equal(writes,1);
  assert.equal((await call('groups')).body.groups[0].name,'新版测试组');
});
