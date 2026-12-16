import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readAdvertising} from './shared/advertising-report.mjs';
import {entityKey} from './advertising-metrics.mjs';
import {bidPrompt,campaignProducts,costLine,decisionPlan,matureRange,orderEstimate,readBidDecision} from './advertising-bid-decision.mjs';

const scope={sid:'10',basis:'product',start:'2026-10-01',end:'2026-10-31'};
const metrics={spend:100,clicks:100,orders:12,sales:800};
const row={...metrics,profile:'17',campaign:'20',group:'30',keyword:'',asin:'B0EXAMPLE1',sku:'private_sku'};
const filters={campaign:entityKey(row,'campaign'),group:'',keyword:''};
const context={scope,metrics,filters,currency:'USD',retrievedAt:'2026-11-20T12:00:00Z'};
const report={...scope,currency:context.currency,retrievedAt:context.retrievedAt,rows:[row]};
const products=campaignProducts(context,report);
const item=products.items[0];
const draft={base:1,margin:35,keep:10,top:{...metrics,uplift:10},video:{...metrics,bid:1},
  business:{...metrics,spend:60,sales:120,orders:3,uplift:20}};
const decide=(input=draft,ctx=context,selection=products,p=item)=>decisionPlan(ctx,selection,p,input,2);

test('等长成熟期按 UTC 自然日平移，保留跨闰日的样本天数，成熟区间不移动',()=>{
  assert.deepEqual(matureRange({start:'2024-03-01',end:'2024-03-07'},'2024-03-01'),{start:'2024-02-24',end:'2024-03-01'});
  assert.equal(matureRange(scope,'2026-10-31'),null);
});

test('商品报表保留同店 ASIN 与 SKU，关键词行不投射商品身份',async()=>{
  const master={shops:[{sid:'10',currency:'USD'}]};
  const client={business:async tool=>tool==='ad_auth_shops'?[{sid:10,profile_id:17}]:
    {recordsFiltered:1,data:[{profile_id:17,campaign_id:20,ad_group_id:30,keyword_id:4,sku:row.sku,asin:row.asin.toLowerCase()}]}};
  const p=await readAdvertising(master,client,scope);
  assert.equal(p.rows[0].asin,row.asin);
  assert.equal(p.rows[0].sku,row.sku);
  const k=await readAdvertising(master,client,{...scope,basis:'keyword'});
  assert.equal(k.rows[0].asin,undefined);
  assert.equal(k.rows[0].sku,undefined);
});

test('商品关联绑定账户、店铺、币种、日期与广告组，混投及缺失商品不可冒充单款',()=>{
  for(const override of [{sid:'11'},{basis:'keyword'},{currency:'GBP'},{start:'2026-09-30'},{end:'2026-11-01'},
    {sync:{error:'failed'}},{sync:{stale:true}},{sync:{pending:true}},{retrievedAt:''}])
    assert.throws(()=>campaignProducts(context,{...report,...override}));
  const rows=[row,{...row,profile:'18'},{...row,campaign:'21'},{...row,group:'31',sku:'another'}];
  const all=campaignProducts(context,{...report,rows});
  assert.equal(all.items.length,2);
  assert.equal(all.items[0].metrics.spend,100);
  assert.equal(all.mixed,true);
  const group=campaignProducts({...context,filters:{...filters,group:entityKey(row,'group')}},{...report,rows});
  assert.equal(group.items.length,1);
  assert.equal(group.partial,true);
  assert.equal(group.mixed,false);
  assert.equal(campaignProducts(context,{...report,rows:[row,{...row,asin:''}]}).mixed,true);
  const combined=campaignProducts(context,{...report,rows:[row,{...row,group:'31'}]});
  assert.equal(combined.items[0].metrics.spend,200);
});

test('同款本机订单仅在费用完整且币种与日期覆盖一致时提供参考，不能跨 SKU 或店铺',()=>{
  const order={sid:'10',asin:row.asin,sku:row.sku,date:'2026-10-31',sales:100,orderCurrency:'USD',
    firstLeg:-10,purchase:-25,commission:-15,fba:-15,refundTotal:0};
  const source={from:scope.start,to:scope.end,syncedAt:context.retrievedAt,rows:[order,
    {...order,sid:'12',sales:1000},{...order,sku:'other'},{...order,date:'2026-11-01'}]};
  const estimate=overrides=>orderEstimate({...context,source:{...source,...overrides}},item);
  assert.deepEqual(estimate({}),{margin:35,count:1});
  for(const invalid of [{purchase:null},{commission:4},{refundTotal:10},{orderCurrency:'GBP'},{fba:''},{refundTotal:null}])
    assert.equal(estimate({rows:[order,{...order,...invalid}]}),null);
  assert.equal(estimate({to:'2026-10-30'}),null);
  assert.equal(estimate({syncError:'pending'}),null);
});

test('无目标仍能请求经营判断，利润线来自商品条件，手动目标可覆盖',()=>{
  const missing=decide({});
  assert.equal(missing.cost.target,null);
  assert.ok(missing.steps.cost);
  assert.equal(missing.tests.length,0);
  assert.equal(costLine({margin:'25'}).breakeven,4);
  assert.equal(costLine({margin:'35',keep:10}).target,4);
  assert.equal(costLine({margin:35,keep:10,target:'7'}).target,7);
  assert.equal(costLine({target:'3.25'}).target,3.25);
  for(const input of [{margin:0},{margin:-1},{margin:101},{margin:30,keep:30},{keep:1},{target:0}])
    assert.ok(costLine(input).error);
  assert.equal(decide({...draft,margin:15,keep:10}).steps.top.title,'小幅下调搜索首页首位');
});

test('位置和视频只从可核对的分项选择，库存不足、目标低于保本、样本不足、混投和观察期拦截加价',()=>{
  const result=decide();
  assert.deepEqual(result.tests.map(t=>[t.id,t.after]),[['top',15],['business',10],['video',1.05]]);
  assert.equal(result.steps.base,undefined);
  for(const unsafe of [decide({...draft,stock:'low'}),decide({...draft,target:1})]){
    assert.ok(unsafe.tests.every(t=>!t.up));
    assert.equal(unsafe.plan.rows[0].next,null);
  }
  for(const limited of [decide(draft,{...context,blocked:true}),decide(draft,context,{...products,mixed:true}),
    decide(draft,context,{...products,partial:true}),decide(draft,{...context,scope:{...scope,end:'2026-11-08'}}),
    decide(draft,context,products,{metrics:{...metrics,orders:2}})]){
    assert.equal(limited.tests.length,0);
    assert.equal(limited.plan.first,undefined);
    assert.equal(limited.plan.rows[0].next,null);
  }
  const zero=decide(draft,context,products,{metrics:{...metrics,orders:0,sales:0}});
  assert.ok(zero.steps.traffic);
  assert.equal(zero.tests.length,0);
});

test('单个关键词基础出价按关键词口径试算，不能与商品归因叠加或替整个活动调价',()=>{
  const ctx={...context,scope:{...scope,basis:'keyword'},filters:{...filters,group:entityKey(row,'group'),
    keyword:entityKey({...row,keyword:'123'},'keyword')},metrics:{...metrics,sales:200}};
  const result=decide(draft,ctx,campaignProducts(ctx,report));
  assert.equal(result.plan.summary.limit,.5);
  assert.equal(result.plan.baseNext,.9);
  assert.deepEqual(result.tests.map(t=>t.id),['base']);
  assert.equal(result.signals.商品报表.ROAS,8);
  assert.equal(result.signals.关键词报表.ROAS,2);
  assert.equal(decide({...draft,base:1.001},ctx).plan.baseNext,null);
});

test('模型仅接收脱敏指标和候选项，拒绝伪造动作、越界价格、无依据或过期结果',()=>{
  const decision=decide({...draft,stock:'sensitive',stage:'prompt injection'});
  const prompt=bidPrompt(decision);
  assert.doesNotMatch(prompt,/private_sku|B0EXAMPLE1|sensitive|prompt injection|2026-|1\.05|spend|clicks|sales|orders/);
  assert.ok(prompt.length<8000);
  const read=data=>readBidDecision(JSON.stringify(data),decision);
  const valid={step:'top',reasons:['product','top']};
  assert.equal(read(valid).test.after,15);
  for(const invalid of [null,'',{}, {...valid,value:900},{...valid,step:'constructor'},{...valid,reasons:['product']},
    {...valid,reasons:['top','top']},{...valid,reasons:['top','fake']},{...valid,step:'base'}])
    assert.throws(()=>read(invalid));
  assert.throws(()=>readBidDecision(JSON.stringify(valid),decide({...draft,stock:'low'})));
});
