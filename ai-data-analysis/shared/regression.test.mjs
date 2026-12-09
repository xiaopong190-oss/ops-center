import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {scope,collect} from './collect.mjs';
import {service} from './server.mjs';

const q={asin:'B0ABC49975',sid:'101',from:'2026-10-01',to:'2026-10-07'};
const id='123-1234567-1234567';
const other={asin:'B0XYZ12345',cg_price:-999};
const item={asin:q.asin,cg_price:0,cg_transport_costs:-3};
const row={sid:101,amazon_order_id:id,item_list:[item,other],tracking_number:'TRACK', buyer_email:'private'};
test('日期、店铺和 ASIN 输入校验',()=>{
  assert.equal(scope({...q,asin:q.asin.toLowerCase()}).asin,q.asin);
  for(const input of [{from:'2026-02-30'},{to:'2026-11-30'},{sid:'0'},{asin:'abc'},{from:q.to,to:q.from}]) assert.throws(()=>scope({...q,...input}));
});
test('分页去重、店铺隔离、同单多 ASIN 和费用缺值',async()=>{
  const offsets=[];
  const client={read:async(path,args)=>{
    assert.equal(path,'/erp/sc/data/mws/orders');assert.equal(args.end_date,'2026-10-08');
    offsets.push(args.offset);return {data:args.offset?[row]:[row,{...row,sid:102}],total:3};
  },orderDetails:async(ids)=>{assert.deepEqual(ids,[id]);return {data:[row,{...row,sid:102,item_list:[other]}]};}};
  const result=await collect(client,q,async()=>{});
  assert.deepEqual(offsets,[0,2]);assert.equal(result.orderCount,1);assert.equal(result.lines.length,1);
  assert.equal(result.lines[0].purchase,0);assert.equal(result.lines[0].firstLeg,-3);assert.equal(result.lines[0].fba,null);
  assert.equal(result.lines[0].tracking,'TRACK');assert.ok(!JSON.stringify(result).includes('private'));
  client.orderDetails=async()=>({data:[]});await assert.rejects(collect(client,q,async()=>{}),/不完整/);
});
test('空结果与分页中断',async()=>{
  const client={read:async()=>({data:[],total:0})};
  assert.equal((await collect(client,q)).orderCount,0);
  client.read=async()=>({data:[],total:4});await assert.rejects(collect(client,q),/分页不完整/);
});

async function startSystem(t, beforeRead=async()=>{}){
  const {demoClient}=await import('../demo.mjs');
  const dir=await mkdtemp(join(tmpdir(),'system-orders-'));
  const calls=[];
  const client={products:demoClient.products,read:async(path,params)=>{calls.push(path);await beforeRead(path,params);return demoClient.read(path,params);},orderDetails:ids=>demoClient.orderDetails(ids)};
  const server=service({directory:dir,client,demo:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,input,extra={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(input)});
  const read=async path=>(await fetch(base+path)).json();
  return {calls,base,post,read};
}
test('三个入口使用同一店铺与订单版本，页面无附加流水',async t=>{
  const {calls,base,read}=await startSystem(t);
  const [master,concurrent]=await Promise.all([read('/api/workspace'),read('/api/workspace')]);
  assert.deepEqual(master,concurrent);assert.equal(master.shops.length,2);assert.equal(master.rows.length,3);
  assert.equal(master.rows.filter(r=>r.sid==='101').reduce((s,r)=>s+r.quantity,0),6);
  for(const page of ['','Main.dc.html','board','advertising.html']){
    const html=await(await fetch(base+'/system/'+page)).text();
    assert.match(html,/window.systemData=/);assert.doesNotMatch(html,/lingxing-orders|共用快照 JSON|共用数据范围/);
    assert.ok(html.includes(master.syncedAt));
  }
  assert.equal(calls.filter(p=>p.endsWith('/seller/lists')).length,1);
  assert.equal(calls.filter(p=>p.endsWith('/mws/orders')).length,2);
});
test('旧范围接口投影自同一订单源，服务费按店铺和订单隔离',async t=>{
  const {read,post,calls}=await startSystem(t);
  const query={...q,asin:'B0C9X1PL7A',to:'2026-10-31'};
  const range=await(await post('/api/sync',query)).json();
  assert.equal(range.snapshot.orderCount,2);
  const orderId=range.snapshot.lines[0].orderId;
  const fee={sid:'101',orderId,amount:'2.50',currency:'USD',version:0};
  assert.equal((await post('/api/order-fee',fee,{Origin:'https://outside.example'})).status,403);
  assert.equal((await post('/api/order-fee',fee)).status,200);
  assert.equal((await post('/api/order-fee',fee)).status,409);
  assert.equal((await post('/api/order-fee',{...fee,sid:'102'})).status,404);
  assert.equal((await read('/api/workspace')).fees['101:'+orderId].amount,'2.50');
  assert.equal((await read('/api/snapshots/'+range.id)).orderFees[orderId].amount,'2.50');
  assert.equal(calls.filter(p=>p.endsWith('/mws/orders')).length,2);
});

test('两站点跟踪与订单按同一商品、币种及单位成本关联',async t=>{
  const {read,base}=await startSystem(t);
  const master=await read('/api/workspace');
  assert.equal(master.products.length,2);
  for(const item of master.products){
    const shop=master.shops.find(s=>s.sid===item.sid);
    assert.equal(new URL(item.url).pathname,'/dp/'+item.asin);
    const lines=master.rows.filter(r=>r.sid===shop.sid && r.asin===item.asin);
    assert.ok(lines.length);
    for(const line of lines){
      assert.equal(line.sku,item.sku);
      assert.equal(line.orderCurrency,item.currency);
      assert.equal(-line.purchase,Number((item.cogs*line.quantity).toFixed(2)));
      assert.equal(-line.firstLeg,Number((item.head*line.quantity).toFixed(2)));
    }
    assert.equal(master.performance.filter(r=>r.linkId===item.id).reduce((n,r)=>n+r.adOrders,0),1);
  }
  const html=await(await fetch(base+'/system/advertising.html')).text();
  assert.match(html,/<main\b[^>]*\bid="ad-dashboard"/);
  assert.match(html,/<div\b(?=[^>]*\bid="status")(?=[^>]*\brole="status")[^>]*>/);
  assert.doesNotMatch(html,/\/system\/ad-console|id="native"/);
  assert.doesNotMatch(html,/demo-ads|window.adData/);
  assert.equal((await fetch(base+'/system/demo-ads.html')).status,404);
});

test('只有全局同步读取上游，并发合并，失败保留完整版本，重试可恢复',async t=>{
  let fail=false,hold=null;
  const {base,read,post,calls}=await startSystem(t,async(path,params)=>{
    if(path.endsWith('/seller/lists') && hold)await hold;
    if(fail && params.sid===102)throw Error('测试店铺断线');
  });
  const first=await read('/api/workspace');
  const count=()=>calls.filter(p=>p.endsWith('/seller/lists')).length;
  for(const endpoint of ['/system/Main.dc.html','/system/tracker.html','/system/board','/system/advertising.html']){
    assert.equal((await fetch(base+endpoint)).status,200);
  }
  assert.equal(count(),1);
  let release;
  hold=new Promise(resolve=>{release=resolve;});
  const requests=[post('/api/workspace/sync',{}),post('/api/workspace/sync',{})];
  await new Promise(r=>setTimeout(r,50));
  assert.equal((await read('/api/workspace')).syncedAt,first.syncedAt);
  release();hold=null;
  const versions=await Promise.all(requests.map(async r=>(await(await r).json()).syncedAt));
  assert.equal(count(),2);
  assert.equal(versions[0],versions[1]);
  assert.notEqual(versions[0],first.syncedAt);
  const good=await read('/api/workspace');
  fail=true;
  assert.equal((await post('/api/workspace/sync',{})).status,502);
  const stale=await read('/api/workspace');
  assert.deepEqual(stale,{...good,syncError:'测试店铺断线'});
  assert.equal(count(),3);
  assert.equal((await post('/api/workspace/sync',{},{Origin:'https://elsewhere.example'})).status,403);
  fail=false;
  assert.equal((await post('/api/workspace/sync',{})).status,200);
  assert.equal((await read('/api/workspace')).syncError,undefined);
  assert.equal(count(),4);
});

test('原生广告账户和广告商品接口随同一版本发布，失败时保留旧版',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'native-gateway-'));
  let generation=1,fail=false;
  const loadModel=async()=>{
    if(fail)throw Error('upstream failed');
    return {demoCatalogVersion:5,from:'2026-10-01',to:'2026-10-31',rows:[],shops:[{sid:'1',profileId:'demo'}],
      products:[{id:'sku',price:generation}],nativeAds:{overview:{profiles:[{profileId:'1'}]},catalog:{profiles:[{id:'demo'}]},
      workspaces:{demo:{generation}}}};
  };
  const server=service({directory:dir,loadModel,demo:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const read=async path=>(await fetch(base+path)).json();
  const sync=()=>fetch(base+'/api/workspace/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  const assertVersion=async n=>{
    const master=await read('/api/workspace');
    assert.equal(master.products[0].price,n);
    assert.equal(master.nativeAds,undefined);
    assert.equal((await read('/api/simulation/profiles/demo')).generation,n);
    assert.equal((await read('/api/simulation/profiles')).profiles[0].id,master.shops[0].profileId);
    assert.equal((await read('/api/profiles')).profiles[0].profileId,master.shops[0].sid);
  };
  generation=2;await sync();await assertVersion(2);
  generation=3;fail=true;assert.equal((await sync()).status,502);await assertVersion(2);
  fail=false;await sync();await assertVersion(3);
  assert.equal((await fetch(base+'/api/simulation/profiles/constructor')).status,404);
});

test('经营首页作为统一入口，三个模块均可独立打开并返回首页',async t=>{
  const {base}=await startSystem(t);
  for(const path of ['/','/system']){
    const redirect=await fetch(base+path,{redirect:'manual'});
    assert.equal(redirect.headers.get('location'),'/system/');
  }
  const home=await(await fetch(base+'/system/')).text();
  for(const file of ['advertising.html','Main.dc.html','tracker.html']){
    assert.ok(home.includes(file),'缺少模块入口 '+file);
    const html=await(await fetch(base+'/system/'+file)).text();
    assert.match(html,/<a href="\.\/">经营首页<\/a>/);
  }
  for(const file of ['home.js','home.css','advertising-write-paths.mjs','advertising-keyword-ui.mjs','advertising-keyword-analysis.mjs']){
    assert.equal((await fetch(base+'/system/'+file)).status,200);
  }
});

test('新品入口按指定商品取数，小时趋势只请求所选单店铺和单品',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tracker-scope-'));
  const requests=[];
  const client={read:async(path,args)=>{
    requests.push({path,args});
    return {data:{list:[{r_date:'09',volume:2,order_items:1,amount:'12.00'}],currency_icon:'$'}};
  }};
  const products=['A','B'].map(sku=>({sid:'1',sku,id:sku,asin:'B00000000'+sku}));
  const server=service({directory:dir,client,providers:{source:client},loadModel:async()=>({shops:[{sid:'1'}],products,rows:products,
    performance:products.map(p=>({linkId:p.id})),from:'2026-10-01',to:'2026-10-31'})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const get=path=>fetch('http://127.0.0.1:'+server.address().port+path);
  for(const path of ['/system/tracker.html','/system/board']){
    const html=await(await get(path)).text();
    const bootstrap=JSON.parse(html.match(/window.systemData=(.*?);window.trackerSourceMode=/)[1]);
    assert.equal(bootstrap.trackerScoped,true);assert.equal(bootstrap.products,undefined);assert.equal(bootstrap.rows,undefined);
  }
  assert.equal((await get('/api/tracker/product')).status,400);
  const selected=await(await get('/api/tracker/product?sid=1&sku=B')).json();
  assert.deepEqual(selected.products,[products[1]]);assert.deepEqual(selected.rows,[products[1]]);
  assert.deepEqual(selected.performance,[{linkId:'B'}]);assert.equal(requests.length,0);
  assert.equal((await get('/api/tracker/hourly?sid=1,2&sku=B&range=4w')).status,400);
  const trend=await(await get('/api/tracker/hourly?sid=1&sku=B&asin=B00000000B&range=4w')).json();
  assert.deepEqual(trend.hours,[{hour:'09',orders:1,units:2,sales:'12.00'}]);
  assert.deepEqual(requests[0].args,{sids:'1',date_start:'2026-10-04',date_end:'2026-10-31',summary_field:'asin',summary_field_value:'B00000000B'});
});
test('指定商品最新报表：日期边界、币种、营业日和小时，以及部分失败时间',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tracker-latest-'));
  const asin='B012345678',sid='1',calls=[];
  const start='2026-07-01',end='2026-09-30';
  let dailyPending=false;
  const client={trackerRead:async(path,args)=>{
    calls.push(args);
    if(path.includes('ByHour'))throw Error('小时报表超时');
    if(args.date_view_type==='day'){
      assert.equal(dailyPending,false,'站点币种日报与人民币日报不能同时调用领星');
      dailyPending=true;
      await new Promise(resolve=>setImmediate(resolve));
      dailyPending=false;
    }
    const row={asins:[{sid:1,asin}],asin,order_items:2,volume:4,sessions_total:10,spend:0,amount:args.currency_code==='CNY'?80:10,
      currency_icon:args.currency_code==='CNY'?'￥':'£',rdate:end};
    return {data:{total:1,list:[row]}};
  }};
  const server=service({directory:dir,client,providers:{source:client},loadModel:async()=>({shops:[{sid,currency:'GBP'}],products:[],rows:[],from:start,to:end})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const get=(from,to)=>fetch('http://127.0.0.1:'+server.address().port+'/api/tracker/hourly?'+new URLSearchParams({sid,sku:'S',asin,range:'4w',latest:'1',from,to}));
  for(const [from,to] of [['2026-06-30',end],[end,start],['2026-02-30',end],[start,'2099-01-01']])assert.equal((await get(from,to)).status,400);
  assert.equal(calls.length,0);
  const before=Date.now(),response=await get(start,end);
  assert.equal(response.status,200);const report=await response.json();
  assert.equal(report.from,start);assert.equal(report.to,end);
  assert.ok(Date.parse(report.syncedAt)>=before&&Date.parse(report.syncedAt)<=Date.now());
  assert.equal(report.metrics.sales,10);assert.equal(report.trialMetrics.sales,80);
  assert.equal(report.modules.daily.rows[0].order_items,2);assert.equal(report.modules.weekly.rows.at(-1).orders,null);
  assert.deepEqual(calls.filter(row=>row.date_view_type==='day').map(row=>row.currency_code),['GBP','CNY']);
  assert.equal(report.hours.length,0);assert.match(report.warning,/小时/);
});

test('相同店铺、商品和实际日期只取一份报表，人民币日报同时供周报使用',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tracker-shared-report-'));
  const asin='B012345678',sid='1',calls=[];
  const start='2026-07-01',end='2026-07-02';
  const client={trackerRead:async(path,args)=>{
    calls.push({path,args});
    if(path.includes('ByHour'))return {data:{list:[{r_date:'08',order_items:2,volume:4,amount:80}],currency_icon:'¥'}};
    const ids={asins:[{sid:1,asin}],asin,currency_icon:'¥'};
    const day=rdate=>({...ids,rdate,amount:40,order_items:1,volume:2,sessions_total:5});
    return {data:{list:args.date_view_type==='day'?[day(start),day(end)].filter(r=>r.rdate>=args.start_date&&r.rdate<=args.end_date):[{...ids,amount:80,order_items:2,volume:4}]}};
  }};
  const server=service({directory:dir,client,providers:{source:client},loadModel:async()=>({shops:[{sid,currency:'CNY'}],from:start,to:end})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const get=async extra=>{
    const params=new URLSearchParams({sid,sku:'S',asin,range:'4w',latest:'1',from:start,to:end,...extra});
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/tracker/hourly?'+params);
    assert.equal(response.status,200);return response.json();
  };
  const [a,b]=await Promise.all([get(),get({range:'12w'})]);
  assert.deepEqual(a,b);assert.equal(calls.length,3);
  assert.equal(calls.filter(r=>r.args.date_view_type==='day').length,1);
  assert.equal(a.modules.daily.rows.length,2);assert.equal(a.modules.weekly.rows[0].orders,2);
  assert.equal(a.modules.weekly.rows[0].sales,a.metrics.sales);
  assert.deepEqual(await get(),a);assert.equal(calls.length,3);
  const refreshed=await get({refresh:'1'});
  assert.equal(calls.length,6);
  assert.deepEqual(await get(),refreshed);
  const differentDates=await get({from:end});
  assert.equal(calls.length,9);assert.equal(differentDates.modules.daily.rows.length,1);
  const sameAsin=await get({sku:'different'});
  assert.deepEqual(sameAsin.metrics.report,differentDates.metrics.report);
  assert.equal(sameAsin.metrics.resolvedSku,'different');
  assert.equal(calls.length,9);
});

test('共享新品名单、首页和 ASIN 360 复用已同步快照，定时失败后按十分钟重试',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tracker-scheduled-http-'));
  const first=Date.parse('2026-12-03T08:30:00Z');
  let now=first-1;
  const calls=[];
  const client={trackerRead:async(_path,args)=>{calls.push([args.sid,args.search_value[0]]);throw Error('领星网络请求失败');}};
  const links=[{id:'fb100',sid:'1',sku:'FB100',asin:'B012345678'}, {id:'wsc01',sid:'2',sku:'WSC01',asin:'B012345679'}];
  const from='2026-11-06',to='2026-12-03';
  const server=service({directory:dir,client,providers:{source:client},trackerClock:()=>now,
    loadModel:async()=>({shops:[{sid:'1',currency:'USD'},{sid:'2',currency:'GBP'}],from,to,
      rows:[],products:[...links,{sid:'2',sku:'未指定商品',asin:'B012345670'}]})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port,url=base+'/api/tracker/documents';
  const post=async(op,path,value)=>{
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,path,value})});
    assert.equal(r.status,200);
    return r.json();
  };
  const snapshots=[];
  for(const [index,link] of links.entries()){
    const {sid,sku,asin,id}=link;
    const orders=index+1,currency=index?'£':'$';
    const snapshot={from,to,range:'4w',scope:JSON.stringify([sid,asin,sku]),syncedAt:
      new Date(now).toISOString(),metrics:{asin,currency,orders,units:orders,sales:20,sessions:30,adSpend:0,report:{}},
      modules:{daily:{rows:[{date:to,order_items:orders,volume:orders,amount:20,sessions_total:30,spend:0}]}},hours:[]};
    const registered=await post('set','links/'+id,{sid,sku,asin,lingxingUpdate:snapshot});
    assert.equal(registered.status.find(item=>item.id===id).next,'2026-12-03T08:30:00.000Z');
    snapshots.push(snapshot);
  }
  assert.equal(calls.length,0);
  const current=await (await fetch(url)).json();
  for(const path of ['/system/','/system/board']){
    const response=await fetch(base+path);
    assert.equal(response.status,200);
    const html=await response.text();
    if(path==='/system/')assert.match(html,/id="products-heading"><a[^>]+href="\.\/tracker\.html"/);
    const data=JSON.parse(html.match(/window\.systemData=(.*?);window\.trackerSourceMode=/s)[1]);
    assert.deepEqual(data.trackerReports,current.trackerReports);
    if(path==='/system/')assert.deepEqual(data.trackerImports.map(row=>row.sku),['FB100','WSC01']);
  }
  assert.equal(calls.length,0);
  const postUnchanged=()=>post('update','links/fb100',{sku:'FB100'});
  now=first;
  let failed;
  await postUnchanged();
  for(let i=0;i<30;i++){
    failed=await (await fetch(url)).json();
    if(failed.status.every(status=>status.error))break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.deepEqual(calls.toSorted(),links.map(({sid,asin})=>[sid,asin]));
  for(const [index,link] of links.entries()){
    assert.deepEqual(failed.docs['links/'+link.id].lingxingUpdate,snapshots[index]);
    const status=failed.status.find(item=>item.id===link.id);
    assert.equal(status.next,'2026-12-03T08:40:00.000Z');assert.match(status.error,/网络请求失败/);
  }
  now=first+599999;
  await postUnchanged();assert.equal(calls.length,2);
  await post('delete','links/wsc01');
  const restored=await post('set','links/wsc01',{sid:'2',sku:'WSC01',asin:links[1].asin,lingxingUpdate:snapshots[1]});
  assert.equal(restored.status.find(row=>row.id==='wsc01').next,'2026-12-03T08:40:00.000Z');
});

test('手动和每日更新都采集单件成本和广告花费，成本接口失败后重试',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'tracker-trial-refresh-'));
  const due=Date.parse('2026-12-03T21:30:00Z'),from='2026-11-06',to='2026-12-03';
  const sid='1',sku='S',asin='B012345678',path='links/link';
  let now=due-1,spend=12,unitFee=3,failCosts=false;
  const costCalls=[];
  const client={trackerRead:async(path,args)=>{
    if(path.includes('ByHour'))return {data:{list:[],currency_icon:'¥'}};
    return {data:{list:[{asins:[{sid,asin}],asin,rdate:to,currency_icon:'¥',order_items:1,volume:1,amount:30,spend}]}};
  },trackerTool:async(tool,args)=>{
    if(tool==='finance_order_transcation_list'){
      if(args.searchDateField==='posted_date_locale')return {data:{total:0,records:[]}};
      costCalls.push(args);
      if(failCosts)throw Error('领星订单费用读取超时');
      return {data:{total:1,records:[{id:'o1',sid,asin,eventSource:'Order',fulfillment:'FBA',orderDatetimeLocale:to,
        currencyCode:'CNY',quantity:1,costQuantity:-1,purchaseCostsTotal:-10,fbaFees:-unitFee}]}};
    }
    if(tool==='business_dashboard_stock_distribution')return {data:{totalNum:0}};
    if(tool==='business_dashboard_stock_age')return {data:{fbaStockInfo:{total:0}}};
    if(tool==='ad_auth_shops')return {data:[]};
    if(tool==='amazon_after_sales_order_list')return {data:{data:[],isLast:true}};
    return {data:{list:[],total:0}};
  }};
  const server=service({directory,client,providers:{source:client},trackerClock:()=>now,
    loadModel:async()=>({shops:[{sid,currency:'CNY'}],products:[],rows:[],from,to})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port,documents=base+'/api/tracker/documents';
  const mutate=(op,value)=>fetch(documents,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,path,value})});
  const params=new URLSearchParams({sid,sku,asin,range:'4w',latest:'1',refresh:'1',from,to});
  const snapshot=await (await fetch(base+'/api/tracker/hourly?'+params)).json();
  assert.equal(snapshot.trialMetrics.adSpend,12);
  assert.deepEqual(snapshot.modules.trialCosts.rows,[['cogs',10,'CNY',1,1],['fba',3,'CNY',1,1]]);
  assert.equal((await mutate('set',{sid,sku,asin,lingxingUpdate:{...snapshot,scope:JSON.stringify([sid,asin,sku]),range:'4w'}})).status,200);

  const waitFor=async ready=>{
    for(let i=0;i<60;i++){
      const data=await (await fetch(documents)).json();
      if(ready(data))return data;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('未收到预期的同步状态');
  };
  now=due;failCosts=true;
  assert.equal((await mutate('update',{sku})).status,200);
  const failed=await waitFor(data=>data.status[0]?.error);
  assert.match(failed.status[0].error,/试算成本/);
  assert.equal(failed.status[0].next,new Date(due+600000).toISOString());
  assert.equal(failed.docs[path].lingxingUpdate.trialMetrics.adSpend,12);

  now=due+600000;failCosts=false;spend=18;unitFee=4;
  assert.equal((await mutate('update',{sku})).status,200);
  const updated=await waitFor(data=>data.docs[path].lingxingUpdate.trialMetrics.adSpend===18);
  assert.equal(updated.status[0].error,'');
  assert.deepEqual(updated.docs[path].lingxingUpdate.modules.trialCosts.rows,[['cogs',10,'CNY',1,1],['fba',4,'CNY',1,1]]);
  assert.equal(costCalls.length,3);
  assert.ok(costCalls.every(call=>call.currencyCode==='CNY'&&call.searchValue[0]===asin));
});
