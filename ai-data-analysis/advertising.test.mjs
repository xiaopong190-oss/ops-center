import test from 'node:test';
import assert from 'node:assert/strict';
import {readAdvertising} from './shared/advertising-report.mjs';
import {groups, scoped, totals, ratio} from './advertising-metrics.mjs';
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
