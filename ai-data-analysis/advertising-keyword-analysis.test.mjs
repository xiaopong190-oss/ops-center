import test from 'node:test';
import assert from 'node:assert/strict';
import {termCandidates,summarizeHours} from './advertising-keyword-analysis.mjs';
import {keywordEvidence} from './shared/advertising-keyword-evidence.mjs';

const item=(query,match,clicks,spend,orders,sales)=>({query,match,clicks,spend,orders,sales,impressions:200});
test('否词保护原关键词，拓词候选保留宽泛和短语的真实转化',()=>{
  const facts=[item('Seed','broad',90,80,0,0),item('absolutely different','phrase',35,24,0,0),
    item('converted long tail','broad',8,2,1,25),item('exact variation','exact',30,10,3,60),
    item('long tail','broad',20,12,0,0),item('B012345678','phrase',50,40,0,0)];
  const computed=Object.fromEntries(termCandidates(facts,'seed',20).map(x=>[x.query,x.kind]));
  assert.deepEqual(computed,{ 'exact variation':'observe','converted long tail':'expansion',
    Seed:'seed','absolutely different':'negative','long tail':'observe'});
  assert.equal(termCandidates(facts,'seed',30).find(x=>x.query==='absolutely different').kind,'observe');
});

test('时段优先次序仅用成熟日，区分缺失日和零流量日',()=>{
  const dates=['2026-11-01','2026-11-02','2026-11-29'];
  const make=(hour,clicks,spend,orders,sales)=>({hour,clicks,spend,orders,sales,impressions:100});
  const data=[
    {date:dates[0],rows:[make(8,10,6,2,25),make(16,10,2,3,25)]},
    {date:dates[1],rows:[make(9,10,8,1,20),make(17,10,1,0,0)]},
    {date:dates[2],rows:[make(16,10,0,13,80)]}
  ];
  const result=summarizeHours(data,dates,'2026-11-20',40);
  assert.deepEqual(result.candidates.map(x=>x.start),[8]);
  assert.equal(result.candidates[0].orders,3);
  assert.equal(result.hours[16].orders,16);
  assert.equal(result.hours[16].mature.orders,3);
  assert.equal(summarizeHours([data[0]],dates,'2026-11-20').complete,false);
  assert.equal(summarizeHours([data[0]],dates,'2026-11-20').daily[1].available,false);
  assert.equal(summarizeHours([{date:dates[0],rows:[]}],dates,'2026-11-20').daily[0].spend,0);
});

test('关键词数据以广告账户、活动、广告组和投放 ID 同时限定',async()=>{
  const target={sid:'1',profile:'8',campaign:'19',group:'29',keyword:'39',name:'seed',start:'2026-11-01',end:'2026-11-30'};
  const calls=[];
  const client={business:async(tool,params)=>{
    calls.push(tool);
    if(tool==='ad_auth_shops')return {data:[{sid:1,profile_id:8}]};
    const scoped={profile_id:8,campaign_id:19,keyword_id:39,ad_group_id:29,query:'converted',clicks:4,orders:1,spends:'6.50',sales:'20'};
    if(tool==='ad_campaign_search_term_report'){
      assert.equal(params.report_date,'2026-11-01 - 2026-11-19');
      assert.equal(params.ad_group_id,'29');
      assert.equal(params.search_text,undefined);
      assert.equal(params.accurate,undefined);
      return {recordsFiltered:2,data:[scoped,{...scoped,keyword_id:47,query:'out of scope'}]};
    }
    const hourly={profile_id:8,campaign_id:19,targeting_id:39,group_id:29,hour:8,cost:1,report_date:params.report_date};
    return {code:0,total:2,data:[hourly,{...hourly,group_id:30,cost:99}]};
  }};
  const service=keywordEvidence({client,now:()=>Date.parse('2026-12-04T15:00:00Z')});
  async function request(path,p=target,method='GET'){
    let reply;
    await service.handle({method,headers:{}},new URL('http://local/api/advertising/keyword-evidence'+path+'?'+new URLSearchParams(p)),
      (status,body)=>{reply={status,body};},{shops:[{sid:'1',currency:'USD'}]});
    return reply;
  }
  assert.equal((await request('')).body.matureThrough,'2026-11-19');
  assert.equal((await request('/terms')).body.rows[0].spend,6.5);
  assert.equal((await request('/terms')).body.rows.length,1);
  const hourly={...target,date:'2026-11-02'};
  assert.equal((await request('/hours',hourly)).body.rows[0].spend,1);
  assert.equal((await request('/hours',hourly)).body.rows.length,1);
  assert.equal(calls.filter(x=>x==='get_sp_target_hour_data').length,1);
  assert.equal((await request('/hours',{...hourly,profile:'66'})).status,403);
  assert.equal((await request('/hours',hourly,'POST')).status,405);
});
