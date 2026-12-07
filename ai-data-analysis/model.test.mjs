import test from 'node:test';
import assert from 'node:assert/strict';
import {sharedDemo} from './shared/demo-model.mjs';
import {mcpReader} from './shared/source.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {generateModelReview,modelReviewProgress} from './advertising-review-model.mjs';

test('全局 MCP 共用一个协议会话，支持结构化及文本返回',async t=>{
  const [a,b]=InMemoryTransport.createLinkedPair();
  const server=new Server({name:'demo-source',version:'1'},{capabilities:{tools:{}}});
  server.setRequestHandler(CallToolRequestSchema,async req=>{
    const data=[req.params.arguments];
    return req.params.name==='detail'?{content:[{type:'text',text:JSON.stringify({data})}]}:{structuredContent:{data},content:[]};
  });
  await server.connect(b);
  const client=new Client({name:'demo-reader',version:'1'});
  t.after(async()=>{await client.close();await server.close();});
  let connections=0;
  const source=mcpReader({shops:'list','/erp/sc/data/mws/orderDetail':'detail'},async()=>{connections++;await client.connect(a);return client;});
  assert.deepEqual(await source.read('shops',{}),{data:[{}]});
  assert.deepEqual(await source.orderDetails(['123']),{data:[{order_id:'123'}]});
  assert.equal(connections,1);
});

test('跨站同 ASIN 隔离、币种精度、模拟订单稳定、广告销售回算',async()=>{
  const profiles=['atlas-us','atlas-uk','cove-jp'].map((id,i)=>({id,marketplace:['US','UK','JP'][i],currency:['USD','GBP','JPY'][i],accountName:id,minorUnits:i===2?0:2}));
  const read=async path=>{
    if(path==='profiles')return {profiles:[]};
    if(path==='simulation/profiles')return {profiles};
    const profile=profiles.find(p=>path.endsWith('/'+p.id));
    return {profile,simulated:true,period:{start:'2026-10-24',end:'2026-11-06'},inventory:{products:{one:{id:'one',asin:'B0MOCK1001',sku:'LOCAL',name:'box'}},ads:{a:{productId:'one',metrics:{orders:3,salesMinor:1001,spendMinor:22,clicks:8,impressions:140}}}}};
  };
  const model=await sharedDemo(read);
  assert.deepEqual(model,await sharedDemo(read));
  assert.equal(new Set(model.rows.map(r=>r.orderId)).size,9);
  for(const p of model.products){
    const rows=model.rows.filter(r=>r.sid===p.sid);
    const period=model.performance.find(r=>r.linkId===p.id);
    const scale=p.currency==='JPY'?1:100;
    assert.equal(rows.length,period.adOrders);
    assert.equal(rows.reduce((n,r)=>n+Math.round(r.sales*scale),0),1001);
    assert.equal(period.adSales*scale,1001);
    assert.ok(rows.every(r=>r.purchase===-p.cogs && r.sku===p.sku && r.orderCurrency===p.currency));
  }
});

test('三项全局服务独立验证，数据同步复用连接，模型调用仅发送显式输入',async t=>{
  const {connections}=await import('./shared/connections.mjs');
  const {service}=await import('./shared/server.mjs');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'global-connectors-'));
  const env={LINGXING_APP_ID:'id',LINGXING_APP_SECRET:'secret-placeholder',LINGXING_MCP_URL:'https://invalid.example',
    LINGXING_MCP_SHOPS_TOOL:'shops',LINGXING_MCP_ORDERS_TOOL:'orders',LINGXING_MCP_DETAILS_TOOL:'details',
    OPENAI_MODEL:'test-model',OPENAI_API_KEY:'key-placeholder'};
  const created=[],calls=[];
  const providers=connections(env,{sourceFactory:e=>{
    created.push(e.LINGXING_TRANSPORT);
    return {appId:e.LINGXING_APP_ID,appSecret:e.LINGXING_APP_SECRET,read:async()=>({data:[]})};
  },fetchImpl:async(path,opts)=>{
    calls.push({path,opts});return Response.json({model:'test-model',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'测试通过'}]}]});
  }});
  const server=service({providers,directory:dir});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const status=await(await fetch(base+'/api/connections')).text();
  assert.doesNotMatch(status,/key-placeholder|secret-placeholder|invalid.example/);
  assert.equal(JSON.parse(status).providers.filter(p=>p.configured).length,3);
  for(const id of ['api','mcp','llm'])assert.equal((await post('/api/connections/check',{id})).status,200);
  assert.deepEqual(created,['api','mcp']);
  assert.ok(calls[0].path.endsWith('/models/test-model'));
  assert.equal((await post('/api/llm/responses',{input:'test'},{origin:'https://elsewhere.example'})).status,403);
  assert.equal((await post('/api/llm/responses',{input:'  '})).status,400);
  assert.equal((await(await post('/api/llm/responses',{input:'test'})).json()).text,'测试通过');
  assert.equal(calls[1].path,'https://api.openai.com/v1/responses');
  assert.deepEqual(JSON.parse(calls[1].opts.body),{input:'test',model:'test-model',store:false,max_output_tokens:2048});
  delete env.OPENAI_API_KEY;
  assert.equal((await post('/api/llm/responses',{input:'test'})).status,503);
});

test('模型 ID 误填密钥时不会出现在连接状态或发送到模型服务',async()=>{
  const {connections}=await import('./shared/connections.mjs');
  for(const value of ['key_placeholder','sk-placeholder','test-credential-value']){
    const providers=connections({OPENAI_MODEL:value,OPENAI_API_KEY:'test-credential-value'},{
      fetchImpl:()=>assert.fail('无效模型配置不应发起请求')
    });
    const status=providers.describe().providers.find(p=>p.id==='llm');
    assert.equal(status.configured,false);
    assert.deepEqual(status.missing,['OPENAI_MODEL']);
    assert.ok(!JSON.stringify(status).includes(value));
    await assert.rejects(providers.check('llm'),/缺少服务端配置/);
    await assert.rejects(providers.generate('测试'),/缺少服务端配置/);
  }
});

test('全局模型重试超时和短期限流，通过复盘页面协议发送原因及次数',async t=>{
  const {connections}=await import('./shared/connections.mjs');
  const {service}=await import('./shared/server.mjs');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'model-retry-'));
  const log=t.mock.method(console,'warn',()=>{});
  const responses=[
    ()=>{throw new TypeError('fetch failed',{cause:Object.assign(Error('internal detail'),{code:'UND_ERR_CONNECT_TIMEOUT'})});},
    ()=>Response.json({error:{code:'rate_limit_exceeded',message:'private provider detail'}},
      {status:429,headers:{'retry-after':'1.5','x-request-id':'req_example1'}}),
    ()=>Response.json({model:'test-model',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'测试通过'}]}]})
  ];
  const providers=connections({OPENAI_MODEL:'test-model',OPENAI_API_KEY:'key-placeholder'},
    {fetchImpl:async()=>responses.shift()()});
  const server=service({providers,directory:dir,demo:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const fetchImpl=(path,options)=>fetch(base+path,options);
  const events=[];
  const result=await generateModelReview('private input',{fetchImpl,onProgress:event=>events.push(event)});
  assert.equal(result.text,'测试通过');
  assert.equal(result.attempts,3);
  assert.deepEqual(events.map(event=>[event.type,event.attempt,event.code]),[
    ['attempt',1,undefined],['retry',1,'timeout'],['attempt',2,undefined],['retry',2,'rate_limit'],['attempt',3,undefined]
  ]);
  assert.ok(events[3].delayMs>=1500);
  assert.match(modelReviewProgress(events[1]),/超时.*自动重试.*2 \/ 3/);
  assert.match(modelReviewProgress(events[4],events[3].error),/3 \/ 3.*限流.*429/);
  assert.ok(events.every(event=>event.requestId===result.requestId));
  assert.deepEqual(log.mock.calls.map(call=>JSON.parse(call.arguments[0]).code),['timeout','rate_limit']);
  assert.doesNotMatch(JSON.stringify([events,log.mock.calls.map(call=>call.arguments)]),
    /key-placeholder|private input|private provider detail|internal detail/);

  for(const [status,body,headers,message] of [
    [401,{},undefined,/认证失败/],
    [403,{},undefined,/访问被拒绝/],
    [429,{error:{code:'insufficient_quota'}},undefined,/额度不足/],
    [429,{error:{type:'rate_limit_exceeded'}},{'retry-after':'90'},/至少等待 90 秒/]
  ]){
    events.length=0;
    responses.push(()=>Response.json(body,{status,headers}));
    await assert.rejects(generateModelReview('private input',{fetchImpl,onProgress:event=>events.push(event)}),
      error=>message.test(error.message)&&error.attempts===1&&Boolean(error.requestId));
    assert.deepEqual(events.map(event=>event.type),['attempt']);
  }

  for(let i=0;i<3;i++)responses.push(()=>Response.json({},{status:503}));
  await assert.rejects(generateModelReview('private input',{fetchImpl}),
    error=>/暂时不可用.*503/.test(error.message)&&error.attempts===3);
  assert.equal(responses.length,0);
});
