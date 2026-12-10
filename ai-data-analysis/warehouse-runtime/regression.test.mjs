import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWarehouseRefresh,refreshDelay} from '../warehouse-refresh.mjs';
import {buildWarehouseFacts,formatDateInTimeZone,summarizeWarehouse} from '../warehouse-model.mjs';
import {closedLedgerBuckets,currentInventoryView,inventoryQuantity,overviewSettledFees,settledFeesInBase,
  summarizeVoucherFees,voucherCategory} from '../warehouse-shared-tabs.mjs';
import {service} from '../shared/server.mjs';
import {createWarehouseDataSource,atomicJson,inventory,inventoryVouchers,pages,settlement,validateOrderSnapshot} from './source.mjs';
import {buildAgedInventory} from './aged-inventory.mjs';
import {mergeWarehouseOrders} from './runtime.mjs';
import {ModelRequestError} from '../shared/model-request.mjs';

const now=Date.parse('2026-12-03T17:30:00Z');
const date='2026-12-03';
const sid='1';
const sku='SKU-1';
const asin='B000000001';
const shops=[{sid,name:'美国店',site:'US',currency:'USD'}];
const order=(date,qty=1)=>({sid,orderId:'O-'+date,itemId:'1',sku,asin,date,quantity:qty,
  channel:'AFN',status:'shipped',orderCurrency:'USD',sales:qty*10});
const stock={sid,unique_id:'I1',seller_sku:sku,asin,afn_fulfillable_quantity:10,afn_reserved_quantity:0,
  afn_unsellable_quantity:0,inv_age_0_to_90_days:4,inv_age_91_to_180_days:0,inv_age_181_to_270_days:6,
  inv_age_271_to_365_days:0,inv_age_365_plus_days:0};
const bill=(id,postedDateLocale,currencyCode,currencyAmount,type='FBAStorageFee')=>({
  id,sid,postedDateLocale,currencyCode,currencyAmount,type,processingStatus:'Closed'
});
const bills=[bill('J','2026-11-17','GBP','-10'),bill('K','2026-10-17','USD','-10')];
const annual={cut:date,retrieved:new Date(now).toISOString(),shops,inventory:[stock],bills,
  counts:[{period:'2026-10',end:'2026-10-31',count:1},{period:'2026-11',end:'2026-11-30',count:1}]};
const checkpoint=(_key,load)=>load();
const temp=async t=>{
  const path=await mkdtemp(join(tmpdir(),'warehouse-regression-'));
  t.after(()=>rm(path,{recursive:true,force:true}));
  return path;
};

test('费用大盘按凭证账期及原币净额汇总，未结算、缺失金额和零分开',()=>{
  const ledger = (id,amount,currency='USD',type='FBAStorageFee')=>bill(id,'2026-11-20',currency,amount,type);
  const details = {reportingMonths:['2026-12','2026-11','2026-10'],inventory:[{...stock,fnsku:'FN-1'}],bills:[
    ledger('charge','-10.26'),ledger('credit','2.08'),ledger('missing',''),
    {...ledger('open','-99'),processingStatus:'Open'},
    {...ledger('low','-0.30','USD','FBALowInventoryLevelFee'),fnsku:'FN-1'},
    {...ledger('wrong-shop','-0.70','GBP','FBALowInventoryLevelFee'),sid:'2',fnsku:'FN-1'},
    ledger('zero','0','JPY','FBADisposalFee'),ledger('net-credit','1.24','EUR','FBARemovalFee')
  ]};
  const {months,currencies}=summarizeVoucherFees(details);
  assert.deepEqual(currencies,['EUR','GBP','JPY','USD']);
  const november=months.get('2026-11'), usd=november.get('USD');
  assert.equal(usd.closedCents,848);
  assert.equal(usd.closedCount,4);
  assert.equal(usd.unsettledCount,1);
  assert.equal(usd.missingAmountCount,1);
  assert.deepEqual([...usd.byType],[['FBAStorageFee',818],['LowInventoryLevelFee',30]]);
  assert.equal(november.get('EUR').closedCents,-124);
  assert.equal(november.get('JPY').closedCents,0);
  assert.equal(months.get('2026-12').size,0);
  const product=summarizeVoucherFees(details,{skuQuery:asin.toLowerCase()});
  assert.deepEqual(product.currencies,['USD']);
  assert.equal(product.months.get('2026-11').get('USD').closedCents,30);
  assert.deepEqual(summarizeVoucherFees(details,{sid:'1',warehouseId:'FBA-2'}).currencies,[]);
});

test('站点本地日期不受运行电脑影响，UTC 时间仍按站点换算',()=>{
  const code="import {formatDateInTimeZone as f} from './ai-data-analysis/warehouse-model.mjs';console.log(f('2026-11-30 23:30:00','Europe/London'));";
  for(const TZ of ['UTC','America/Los_Angeles','Asia/Shanghai']) {
    const out=execFileSync(process.execPath,['--input-type=module','-e',code],{
      cwd:new URL('../../',import.meta.url),env:{...process.env,TZ},encoding:'utf8'
    });
    assert.equal(out.trim(),'2026-11-30');
  }
  assert.equal(formatDateInTimeZone('2026-12-01T01:00:00Z','America/Los_Angeles'),'2026-11-30');
  assert.equal(formatDateInTimeZone('2026-02-30 09:00','UTC'),null);
});

test('库存、图表、超龄 ASIN 同一来源，未知、部分与零分别标记',()=>{
  const same=currentInventoryView(annual);
  assert.equal(same.aged,buildAgedInventory(annual,[],'2026-11').rows[0].agedQty);
  assert.equal(same.zones.reduce((total,row)=>total+(row.isAged?row.units:0),0),same.aged);
  for(const bad of [' ',false,-1,1.2,'bad']) assert.equal(inventoryQuantity(bad),null);
  const partial=currentInventoryView({...annual,inventory:[stock,{...stock,unique_id:'I2',
    afn_fulfillable_quantity:null,inv_age_181_to_270_days:null}]});
  assert.equal(partial.available,10);
  assert.equal(partial.availablePartial,true);
  assert.equal(partial.agedPartial,true);
});

test('费用按同币种分组和整数分对账，同一纵轴统一折算，真零与未覆盖区分',()=>{
  const ledger=closedLedgerBuckets([...bills,bill('refund','2026-11-28','GBP','2.52')]);
  const tabs={ledger,counts:annual.counts};
  const summary={period:{month:'2026-11'},filters:{sid:'ALL',warehouseId:'ALL',ageBucket:'ALL'},
    fx:{baseCurrency:'USD',rates:{USD:1,GBP:1.25}},kpis:{netSales:{byCurrency:{}}}};
  const november=overviewSettledFees(tabs,summary,'');
  assert.equal(november.regular,7.48);
  assert.equal(november.longTerm,0);
  assert.equal(ledger.find(row=>row.currency==='GBP').cents,748);
  assert.equal(settledFeesInBase(november,'USD').regularStorageFee,9.35);
  assert.equal(settledFeesInBase(overviewSettledFees(tabs,{...summary,period:{month:'2026-10'}},''),'USD').regularStorageFee,10);
  const missing=overviewSettledFees(tabs,{...summary,period:{month:'2026-09'}},'');
  assert.equal(settledFeesInBase(missing,'USD').totalStorageFee,null);
});

test('分页中断、数量坏值和订单日期异常拒绝发布，完整空订单可发布',async()=>{
  for(const pagesOf of [[{total:2,list:[]}],[{total:2,list:[1]},{total:3,list:[2]}]]) {
    await assert.rejects(pages({business:async()=>pagesOf.shift()},'test',{},1,x=>x),/分页/);
  }
  const client={shops:async()=>shops,business:async()=>({total:1,list:[{...stock,afn_fulfillable_quantity:'bad'}]})};
  await assert.rejects(inventory(client,annual,null,null,()=>now),/数量格式/);
  for(const row of [{},order('2026-11-31'),order(date,'oops')]) {
    assert.throws(()=>validateOrderSnapshot({from:'2026-11-01',to:date,rows:[row]}),/未通过/);
  }
  assert.equal(validateOrderSnapshot({from:date,to:date,rows:[],orderSyncedAt:new Date(now).toISOString()}).rows.length,0);
});

test('结算完整查询窗口替换撤销流水，历史未查询范围保持，真实零单独记数',async()=>{
  const old=[...bills,bill('remove',date,'USD','-4')];
  const source={business:async(_tool,{startDate})=>({data:startDate==='2026-12-01'?{total:0,records:[]}:{total:1,records:[bills[0]]}})};
  const output=await settlement(source,{...annual,bills:old},now-refreshDelay,checkpoint,()=>now);
  assert.deepEqual(output.bills.map(row=>row.id).sort(),['J','K']);
  assert.equal(output.counts.at(-1).count,0);
  assert.equal(output.ledgerRetrieved,new Date(now).toISOString());
});

test('扩展扣费按官方类型回补半年，低库存费仅接受独立流水，通用清算代码校验事件',async()=>{
  const types=['FBAStorageFee','FBALongTermStorageFee','FBARemovalFee','FeeAmount','RecoveryAmount'];
  const eventType={RemovalShipment:'RemovalShipmentEventList'};
  let queried=[], november=[
    {...bill('removed','2026-11-17','USD','-7','FBARemovalFee'),amazonOrderId:'R1'},
    {...bill('fee','2026-11-17','USD','-2','FeeAmount'),eventType:'RemovalShipment',fnsku:'F1'}
  ];
  const client={async business(tool,params) {
    if(tool==='settlement_sc_transaction_types') return {data:{type:types,eventType}};
    assert.equal(tool,'settlement_sc_transaction_list');
    queried.push(params);
    const records=params.startDate==='2026-11-01'
      ? november.filter(row=>params.type.split(',').includes(row.type)) : [];
    return {data:{total:records.length,records}};
  }};
  const first=await inventoryVouchers(client,annual,now-refreshDelay,checkpoint);
  assert.equal(queried.length,12);
  assert.ok(queried.every(query=>!query.type.includes('FBAStorageFee')&&!query.type.includes('RecoveryAmount')));
  assert.ok(queried.filter(query=>query.type==='FeeAmount').every(query=>query.eventType==='RemovalShipmentEventList'));
  assert.deepEqual(Object.keys(first.voucherCoverage),['2026-12','2026-11','2026-10','2026-09','2026-08','2026-07']);
  assert.ok(!first.voucherCoverage['2026-11'].types.includes('LowInventoryLevelFee'));
  assert.equal(first.voucherBills.find(row=>row.id==='removed').amazonOrderId,'R1');
  assert.equal(voucherCategory('FeeAmount','ServiceFee'),undefined);
  assert.deepEqual(closedLedgerBuckets([...annual.bills,...first.voucherBills]),closedLedgerBuckets(annual.bills));

  queried=[];
  await inventoryVouchers(client,{...annual,...first},now-refreshDelay,checkpoint);
  assert.equal(queried.length,4,'已覆盖旧月份沿用原记录');
  types.push('FBALowInventoryLevelFee');
  november=[...november.slice(1),bill('low','2026-11-18','USD','-0.32','FBALowInventoryLevelFee')];
  const upgraded=await inventoryVouchers(client,{...annual,...first},now-refreshDelay,checkpoint);
  assert.ok(upgraded.voucherCoverage['2026-11'].types.includes('LowInventoryLevelFee'));
  assert.deepEqual(upgraded.voucherBills.map(row=>[row.id,voucherCategory(row.type,row.eventType)]).sort(),
    [['fee','FBALiquidationFee'],['low','LowInventoryLevelFee']]);

  november=november.map(row=>row.id==='fee'?{...row,eventType:'ServiceFee'}:row);
  await assert.rejects(inventoryVouchers(client,{...annual,...upgraded},now-refreshDelay,checkpoint),/未通过核对/);
});

test('MSKU 瞬时空不会被缓存，十分钟后重新调用并写入成功时间',async t=>{
  const directory=await temp(t);
  await atomicJson(join(directory,'annual-details.json'),{...annual,msku:{'2026-11':[[sid,[{price_list:[]}]]]}});
  let time=now,attempts=0;
  const runner=createWarehouseDataSource({directory,now:()=>time,loadOrders:async()=>null,
    openBusiness:async()=>({shops:async()=>shops,business:async(tool)=>{
      if(tool==='get_fba_stock_list')return {total:1,list:[stock]};
      if(tool==='settlement_sc_transaction_types')return {data:{type:['FBAStorageFee']}};
      if(tool==='settlement_sc_transaction_list')return {data:{total:0,records:[]}};
      return ++attempts===1?{data:{total:0,list:[]}}:{data:{total:1,list:[{price_list:[],currency_code:'USD'}]}};
    }})});
  await runner.runDue();
  assert.equal((await runner.status()).msku.last,null);
  assert.equal(attempts,1);
  time+=599_999;await runner.runDue();
  assert.equal(attempts,1);
  time++;await runner.runDue();
  assert.equal(attempts,2);
  const success=(await runner.status()).msku;
  assert.equal(success.last,new Date(time).toISOString());
  assert.equal(success.retry,null);
});

test('慢库存不阻塞结算发布，原子提交保留其他来源的更新',async()=>{
  let source={},retries={};
  let finish;
  const blocked=new Promise(resolve=>{finish=resolve;});
  let ledgerPublished;
  const ledgerReady=new Promise(resolve=>{ledgerPublished=resolve;});
  const runner=createWarehouseRefresh({
    tasks:{inventory:{slot:()=>0,collect:()=>blocked},ledger:{slot:()=>0,collect:async()=>({bills:[4]})}},
    now:()=>refreshDelay,read:async()=>source,readRetries:async()=>retries,saveRetries:async next=>{retries=next;},
    publish:async next=>{source=next;if(next.bills)ledgerPublished();}
  });
  const run=runner.runDue();
  await ledgerReady;
  assert.deepEqual(source.bills,[4]);
  assert.equal((await runner.status()).inventory.last,null);
  finish({inventory:[7]});
  await run;
  assert.deepEqual(source.inventory,[7]);
  assert.deepEqual(source.bills,[4]);
});

test('共享订单新范围更新经营概览，保护已核月，并且不宣布跨越数据断档',()=>{
  const base={orders:[{...order('2026-11-30',3),orderDate:'2026-11-30'}],
    orderCoverage:{from:'2026-11-01',to:'2026-12-02'}};
  const patch=mergeWarehouseOrders(base,{from:'2026-11-30',to:date,rows:[order('2026-11-30',1),order(date,2)]},'2026-11-30');
  assert.deepEqual(patch.orders.map(row=>row.quantity),[3,2]);
  assert.equal(patch.orderCoverage.to,date);
  assert.equal(mergeWarehouseOrders(base,{from:'2026-12-07',to:'2026-12-08',rows:[order('2026-12-08')]}).orderCoverage,undefined);
});

test('正式服务提供全部仓库路由，打开时共享快照锁定，日内更新改变指标版本',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'warehouse-http-regression-'));
  const snapshotFile=join(directory,'annual-details.json');
  await atomicJson(snapshotFile,annual);
  const master={mode:'live',from:'2026-11-01',to:date,syncedAt:new Date(now).toISOString(),
    shops,products:[],rows:[order(date)],warehouse:buildWarehouseFacts({
      stores:shops,warehouses:[{sid,warehouseId:'FBA-1',name:'美国 FBA',site:'US',type:'FBA'}],
      orders:[],returnEvents:[],feeEntries:[],inventorySnapshots:[],products:[],asOf:date,sourceMode:'live'
    })};
  const received=[];
  let modelMode='ok';
  const providers={describe:()=>({providers:[{id:'llm',configured:modelMode!=='unconfigured',model:'test-chat'}]}),
    async generate(input,research,format,{signal}){
      signal.throwIfAborted();
      assert.equal(research,undefined);
      received.push(JSON.parse(input[1].content));
      if(modelMode==='failed')throw new ModelRequestError('quota',{httpStatus:429});
      const output={
        ok:{answer:'当前 ASIN 的扣费凭证不足，无法计算环比。',refs:['E1']},
        wrongRef:{answer:'当前 ASIN 的扣费凭证不足。',refs:['E999']},
        wrongAmount:{answer:'该 ASIN 扣费 USD 999.99。',refs:['E1']},
      }[modelMode];
      return {text:JSON.stringify(output),model:'test-chat'};
    }};
  const server=service({directory:join(directory,'system'),warehouseDirectory:directory,loadModel:async()=>master,providers,
    warehouseNow:()=>now,enableWarehouseScheduler:false});
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const fetchJson=async path=>{
    const reply=await fetch(base+path);
    assert.equal(reply.status,200,path);
    return reply.json();
  };
  const first=await fetchJson('/api/workspace');
  const html=await(await fetch(base+'/system/warehouse.html')).text();
  assert.match(html,/月度仓储费/);
  assert.ok(html.includes(first.warehouseVersion));
  assert.match(await(await fetch(base+'/system/annual-details.html')).text(),/逐月实际仓储费用/);
  assert.match(await(await fetch(base+'/system/aged-inventory.html')).text(),/费用/);
  assert.equal((await fetchJson('/system/aged-inventory.json')).rows[0].agedQty,6);
  const refresh = await fetchJson('/api/warehouse-refresh?includePolicy=1');
  assert.deepEqual(refresh.policy,{
    delayMinutes:30,retryMinutes:10,inventoryLocalTimes:['05:30','13:30','20:30'],
    settlementMinute:30,mskuLocalTime:'02:30',mskuTimeZone:'Asia/Shanghai'
  });
  assert.deepEqual(await fetchJson('/api/warehouse-refresh'),refresh.sources);
  const chat=async (snapshot=first.warehouseVersion)=>{
    const reply=await fetch(base+'/api/warehouse-chat?sid=1&month=2026-11&snapshot='+snapshot,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({asin,question:'为什么？',
        history:[{role:'user',text:'11月和10月库存费'}]})});
    return {status:reply.status,body:await reply.json()};
  };
  const firstChat=await chat();
  assert.equal(firstChat.status,200);
  assert.equal(firstChat.body.mode,'ai');
  assert.equal(firstChat.body.model,'test-chat');
  assert.match(firstChat.body.answer,/无法计算环比/);
  assert.deepEqual(firstChat.body.refs,['E1']);
  assert.deepEqual(received[0].scope,{shop:'美国店',asin,month:'2026-11'});
  assert.deepEqual(received[0].months,['2026-10','2026-11']);
  assert.match(received[0].history[0].text,/库存费/);
  assert.match(received[0].facts[0].text,/没有可归属到该 ASIN/);
  assert.doesNotMatch(JSON.stringify(received[0]),/I1|SKU-1|O-2026|USD 10\.00|GBP 10\.00/);
  for(const mode of ['failed','wrongRef','wrongAmount','unconfigured']){
    modelMode=mode;
    const fallback=(await chat()).body;
    assert.equal(fallback.mode,'local');
    assert.match(fallback.modelStatus,mode==='failed'?/额度不足/:mode==='unconfigured'?/待配置/:/未通过数据依据核对/);
    assert.deepEqual(fallback.evidence,firstChat.body.evidence);
  }
  assert.equal(received.length,4);
  assert.equal((await chat('expired')).status,409);
  assert.equal(received.length,4);
  const oldSummary=summarizeWarehouse(first.warehouse,{month:'2026-12'}).snapshotId;
  await atomicJson(snapshotFile,{...annual,retrieved:new Date(now+1000).toISOString(),
    inventory:[{...stock,afn_fulfillable_quantity:8}]});
  const next=await fetchJson('/api/workspace');
  assert.notEqual(next.warehouseVersion,first.warehouseVersion);
  assert.notEqual(summarizeWarehouse(next.warehouse,{month:'2026-12'}).snapshotId,oldSummary);
  assert.equal((await fetchJson('/system/annual-details.json?snapshot='+first.warehouseVersion)).inventory[0].afn_fulfillable_quantity,10);
  assert.equal((await fetchJson('/system/annual-details.json')).inventory[0].afn_fulfillable_quantity,8);
  assert.equal((await fetch(base+'/system/annual-details.json?snapshot=expired')).status,409);
  assert.equal((await fetch(base+'/api/warehouse-ai-review',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
});
