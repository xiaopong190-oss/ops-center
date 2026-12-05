import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetAlerts,confirmSiteEvent,defaults,normalizeSettings,orderPeak,reportAlerts,searchAlerts} from './advertising-alert-rules.mjs';
import {alertPrompt} from './advertising-alert-ui.mjs';
import {alertEvidence} from './shared/advertising-alert-evidence.mjs';

const scope={sid:'1',start:'2026-11-01',end:'2026-11-25',basis:'keyword'};
const campaign={profile:'5',campaign:'17',campaignName:'核心活动'};
const keyword={...campaign,group:'27',groupName:'精准组',keyword:'37',keywordName:'tea kettle',type:'sp'};

test('回报率 P0 采用严格任一条件并保留待回补标记，关键词零单用归因截止日',()=>{
  const context={scope,filters:{},cutoff:'2026-11-24',settings:defaults};
  const data=(m)=>reportAlerts({...context,rows:[{...keyword,...m,impressions:100}]});
  assert.equal(data({spend:60,sales:100,clicks:25,orders:3})[0].priority,'P0');
  assert.equal(data({spend:50,sales:100,clicks:25,orders:3})[0].priority,'P1');
  assert.match(data({spend:60,sales:100,clicks:25,orders:3})[0].note,/归因/);
  assert.equal(data({spend:10,sales:0,clicks:20,orders:0})[0].priority,'P2');
  assert.deepEqual(data({spend:10,sales:0,clicks:20,orders:null}),[]);
  const mature=reportAlerts({...context,cutoff:scope.end,rows:[{...keyword,spend:10,sales:0,clicks:20,orders:0}]});
  assert.deepEqual(mature.map(a=>[a.priority,a.target.level]),[['P0','campaign'],['P1','keyword']]);
  assert.equal(mature[0].metrics.acos,null);
  assert.equal(mature[0].metrics.roas,0);
  assert.equal(normalizeSettings({acos:120,zeroClicks:20.2}).zeroClicks,20);
  const roasOnly=reportAlerts({...context,settings:normalizeSettings({acos:120,roas:1.5}),
    rows:[{...keyword,spend:75,sales:100,clicks:30,orders:3}]});
  assert.equal(roasOnly[0].priority,'P0');
});

test('流量分流只比较同一词的来源，明确零单与拓词证据，保留对照活动层级',()=>{
  const base={...keyword,isKeyword:true,source:'keyword',match:'exact',query:'tea kettle',targetText:'tea kettle',
    clicks:10,orders:3,spend:7,sales:50};
  const auto={...base,campaign:'18',group:'28',keyword:'',isKeyword:false,source:'auto_target',match:'',
    query:' Tea  Kettle ',targetText:'close-match',clicks:30,orders:0,spend:20,sales:0};
  const another={...auto,query:'insulated camping kettle',orders:4,sales:100};
  const asin={...auto,query:'B012345678',isAsin:true};
  const alerts=searchAlerts({rows:[base,auto,another,asin],campaign,settings:defaults});
  assert.deepEqual(alerts.map(a=>[a.kind,a.priority]),[['流量分流','P1'],['搜索词','P1'],['拓词','P2']]);
  assert.equal(alerts[0].target.campaign,'18');
  assert.equal(alerts[0].target.group,'28');
  assert.equal(alerts[0].detail.share,75);
  assert.equal(alerts[0].detail.coreOrders,3);
  const otherQuery=searchAlerts({rows:[base,{...auto,query:'coffee machine'}],campaign,settings:defaults});
  assert.equal(otherQuery.some(a=>a.kind==='流量分流'),false);
});

test('仅用事件前有数据日生成峰值，预算 P0 需事件在范围内且早于峰值',()=>{
  const hourDays=[4,5,6].map((n,i)=>({date:'2026-11-0'+n,rows:[{hour:17,orders:[2,1,0][i]}]}));
  assert.equal(orderPeak(hourDays,'2026-11-23').orders,3);
  assert.equal(orderPeak(hourDays.slice(0,2),'2026-11-23'),null);
  const raw={date:'2026-11-23',time:'2026-11-23 14:55:00',minuteOfDay:895};
  const config={event:confirmSiteEvent(raw,'2026-11-23T14:55'),dailyBudget:20};
  assert.equal(confirmSiteEvent(raw,'2026-11-20T14:55'),null);
  assert.equal(budgetAlerts({evidence:{config:{...config,event:raw},hourDays,hourErrors:[]},campaign,scope})[0].priority,'P1');
  const result=budgetAlerts({evidence:{config,hourDays,hourErrors:[]},campaign:keyword,scope,
    report:{spend:25,sales:100,clicks:80,orders:7}});
  assert.equal(result[0].priority,'P0');
  assert.deepEqual(result[0].target,{level:'campaign',profile:'5',campaign:'17'});
  assert.equal(result[0].metrics.roas,4);
  assert.equal(budgetAlerts({evidence:{config,hourDays,hourErrors:['2026-11-03']},campaign,scope})[0].priority,'P1');
  assert.equal(budgetAlerts({evidence:{config,hourDays,hourErrors:[]},campaign,scope:{...scope,end:'2026-11-21'}}).length,0);
  assert.equal(budgetAlerts({evidence:{config:{availability:{start:'2026-11-03',end:'2026-11-10',fraction:0.6}},
    hourDays,hourErrors:[]},campaign,scope})[0].priority,'P1');
});

test('领星端点限定账户、活动、成熟搜索词与小时日期，范围不符时拒绝汇总',async()=>{
  const calls=[];
  let corrupt=false;
  const client={business:async(tool,params)=>{
    calls.push([tool,params]);
    if(tool==='ad_auth_shops')return [{sid:1,profile_id:5}];
    if(tool==='ad_campaign_report')return {data:[{campaign_id:17,profile_id:5,budget:20,budget_type:'daily',last_over_budget_at:'2026-11-24 12:11:00'}]};
    if(tool==='get_sp_campaign_hour_data')return {code:0,total:1,next_token:null,data:[
      {campaign_id:params.campaign_id,profile_id:5,hour:17,orders:1,report_date:params.report_date}
    ]};
    assert.equal(params.report_date,'2026-11-01 - 2026-11-20');
    return {recordsFiltered:1,data:[{campaign_id:Number(params.campaign_id),profile_id:corrupt?9:5,ad_group_id:27,keyword_id:37,
      ads_object:'keyword',target_match_type:'exact',query:'kettle',target_text:'kettle',clicks:20,orders:0,spends:10,sales:0}]};
  }};
  const svc=alertEvidence({client,now:()=>Date.parse('2026-12-05T12:00:00Z')});
  const master={shops:[{sid:1}]};
  async function get(q,method='GET'){
    let response;
    await svc.handle({method,headers:{}},new URL('http://localhost/api/advertising/alert-evidence?'+new URLSearchParams(q)),
      (status,body)=>{response={status,body};},master);
    return response;
  }
  const q={...scope,profile:'5',campaign:'17',name:'core',peer:'18'};
  assert.equal((await get({...q,profile:'9'})).status,403);
  assert.equal((await get(q,'POST')).status,405);
  const out=await get(q);
  assert.equal(out.status,200);
  assert.equal(out.body.config.event.minuteOfDay,731);
  assert.equal(out.body.terms[0].keyword,'37');
  assert.equal(out.body.peerTerms[0].campaign,'18');
  assert.equal(out.body.hourDays.length,7);
  assert.ok(out.body.hourDays.every(row=>row.date<=out.body.termsEnd));
  assert.deepEqual(new Set(calls.map(([tool])=>tool)),new Set(['ad_auth_shops','ad_campaign_report',
    'ad_campaign_search_term_report','get_sp_campaign_hour_data']));
  corrupt=true;
  const wrong=await get({...q,name:'different'});
  assert.equal(wrong.body.terms,null);
  assert.equal(wrong.body.peerTerms,null);
});

test('全局模型请求带预警编号和原报表范围，文本不会超过服务限制',()=>{
  const alert={id:'A1',priority:'P0',kind:'关键词',title:'预警',subject:'x'.repeat(400),target:keyword,
    detail:{targetText:'y'.repeat(550)},metrics:{clicks:23,orders:0}};
  const {input,covered}=alertPrompt({scope,filters:{keyword:'selection'},shop:'示例',currency:'USD',items:Array(20).fill(alert),
    settings:defaults,product:'家用',coverage:'成熟期'});
  const data=JSON.parse(input.slice(input.indexOf('\n{')+1));
  assert.ok(input.length<8000&&covered>0&&covered<=12);
  assert.equal(data.filters.keyword,'selection');
  assert.equal(data.alerts[0].target.keyword,'37');
  assert.equal(data.alerts[0].metrics.clicks,23);
});
