import test from 'node:test';
import assert from 'node:assert/strict';
import {readAdvertising,readAdvertisingSummary} from './shared/advertising-report.mjs';
import {biddingDiagnosis, entityKey, groups, scoped, totals, ratio, reviewEvidence} from './advertising-metrics.mjs';
const master={shops:[{sid:'1',currency:'EUR'}],mode:'live'};
const query={sid:'1',start:'2026-11-01',end:'2026-11-30',basis:'keyword'};
const row={profile_id:'8',campaign_id:'c',ad_group_id:'g',keyword_id:'k',keyword_text:'同名',spends:'3',sales:'4',orders:'0',impressions:'5',clicks:'1'};
test('活动、组、关键词按账户和父级关联；汇总行不重复计入', async()=>{
  const client={business:async(tool,args)=>{
    if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:'8'},{sid:2,profile_id:'9'}]};
    assert.equal(tool,'ad_campaign_keyword_report');assert.deepEqual(args.profile_ids,[8]);
    return {recordsFiltered:2,data:[{profile_id:null,spends:6},row,{...row,campaign_id:'c2',sales:0,spends:4}]};
  }};
  const {rows}=await readAdvertising(master,client,query);
  const campaigns=groups(rows,'campaign');assert.equal(campaigns.length,2);
  const selected=scoped(rows,{campaign:campaigns[0].key});
  for(const level of ['campaign','group','keyword'])assert.equal(groups(selected,level)[0].spend,4);
  assert.equal(totals(rows).spend,7);assert.equal(ratio(4,0),null);
  assert.equal(totals([{...rows[0],sales:null},rows[1]]).sales,null);
});
test('无账户、跨店和不完整分页均不能产生虚假汇总',async()=>{
  assert.match((await readAdvertising(master,{business:async()=>({data:[]})},query)).notice,/未关联/);
  for(const data of [[{...row,profile_id:'9'}],[]]){
    const client={business:async t=>t==='ad_auth_shops'?{data:[{sid:1,profile_id:8}]}:{recordsFiltered:2,data}};
    await assert.rejects(readAdvertising(master,client,query));
  }
});
test('关键词复盘证据只覆盖选择的层级，并保留实体 ID 和同口径指标',()=>{
  const selected={profile:'8',campaign:'c',campaignName:'活动甲',group:'g',groupName:'广告组甲',
    keyword:'k',keywordName:'同名词',spend:3,sales:4,orders:1,impressions:5,clicks:1};
  const rows=[selected,{...selected,campaign:'c2',campaignName:'活动乙',spend:40}];
  const filters=Object.fromEntries(['campaign','group','keyword'].map(level=>[level,entityKey(selected,level)]));
  const matched=scoped(rows,filters);
  const evidence=reviewEvidence({scope:query,filters,shop:'测试店铺',currency:'EUR',rows:matched,metrics:totals(matched)});
  assert.deepEqual(evidence.已选对象,{
    广告活动:{ID:'c',名称:'活动甲'},广告组:{ID:'g',名称:'广告组甲'},关键词:{ID:'k',名称:'同名词'}
  });
  assert.deepEqual(evidence.覆盖,{广告活动:1,广告组:1,关键词:1});
  assert.deepEqual(evidence.范围,query);
  assert.deepEqual(evidence.筛选,filters);
  assert.equal(evidence.明细条数,1);
  assert.equal(evidence.数值.spend,3);
  assert.equal(evidence.ACOS百分比,75);
  assert.equal(evidence.ROAS,4/3);
  assert.doesNotMatch(JSON.stringify(evidence),/活动乙/);
});

test('目标 ACOS 情景保留观测口径，三类边际区间按单变量实验判读',()=>{
  const rows=[{type:'sp',spend:50,sales:200,clicks:100,impressions:1000,orders:8}];
  const scope={basis:'keyword'},filters={keyword:'selected'};
  const review={scope,filters,rows,metrics:totals(rows)};
  const target={price:'25',targetAcos:'20'};
  const baseline=biddingDiagnosis(review,target);
  assert.deepEqual(baseline.observed,{ctr:10,cpc:.5,cvr:8,cpa:6.25});
  assert.deepEqual(baseline.scenario,{price:25,targetAcos:20,targetCvr:10,cpcCeiling:.4});
  assert.equal(baseline.status,'needs-experiment');
  assert.equal(baseline.experiment,null);
  for(const [lower,upper,zone] of [[10,12,'precise'],[8,10,'fuzzy'],[4,9,'waste']]){
    const {experiment}=biddingDiagnosis(review,{...target,lever:'placement',marginalCpc:'.5',lower,upper});
    assert.equal(experiment.zone,zone);
    assert.equal(experiment.targetCvr,10);
  }
  assert.equal(biddingDiagnosis(review,{...target,lever:'bid',marginalCpc:'.5',lower:'12',upper:'9'}).status,'invalid-experiment');
  assert.equal(biddingDiagnosis(review,{price:'0',targetAcos:'20'}).status,'missing-target');
  assert.equal(biddingDiagnosis({...review,filters:{}},target).supported,false);
  assert.equal(biddingDiagnosis({...review,rows:[{type:'sb'}]},target).supported,false);
  const noClicks=biddingDiagnosis({...review,metrics:{...review.metrics,clicks:0}},target);
  assert.equal(noClicks.observed.cpc,null);
  assert.equal(noClicks.scenario.targetCvr,null);
});

test('首页取广告账户总计一次，缺失明细保留待核并隔离币种',async()=>{
  const calls=[];
  const client={report:async(tool,{profile_id,page})=>{
    if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:8},{sid:2,profile_id:9}]};
    calls.push([profile_id,page]);
    const detail={...row,profile_id,ad_id:String(profile_id),sales:null};
    return profile_id===8
      ? {recordsFiltered:10,data:[{profile_id:null,spends:23,sales:49},detail]}
      : {recordsFiltered:1,data:[detail]};
  }};
  const shops=[{sid:'1',currency:'EUR'},{sid:'2',currency:'GBP'},{sid:'3',currency:'JPY'}];
  const summary=await readAdvertisingSummary(client,shops,query.start,query.end);
  assert.deepEqual(summary,[
    {sid:'1',currency:'EUR',adSpend:23,adSales:49,records:10},
    {sid:'2',currency:'GBP',adSpend:3,adSales:null,records:1}
  ]);
  assert.deepEqual(calls,[[8,1],[9,1]]);
});
