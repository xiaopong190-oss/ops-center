import test from 'node:test';
import assert from 'node:assert/strict';
import {projectPublishedTrackerReports,trackerStageKey} from './published-tracker-reports.mjs';
import {trackerKeywordTrend,trackerTrendFacts} from '../tracker-trends.mjs';

test('线上新品仅发布允许的同一 ASIN 快照，保留数值与缺值，隐藏原始订单号和日志正文',()=>{
  const entry={sid:'1',asin:'B000000001',sku:'TRACKED'};
  const other={...entry,sid:'2'};
  const withReport=link=>({...link,lingxingUpdate:{scope:JSON.stringify([link.sid,link.asin,link.sku]),
    syncedAt:'2026-12-06T03:20:00Z',from:'2026-11-09',to:'2026-12-06',range:'4w',
    metrics:{asin:link.asin,orders:3,adSpend:0,profit:null,report:{item_name:'Fixture',currency_code:'GBP',rawAddress:'private-address'}},
    trialMetrics:{currency:'¥',adSpend:12.5,units:3,report:{currency_code:'CNY',rawAddress:'private-address'}},
    hours:[{hour:12,orders:1}],modules:{daily:{rows:[{date:'2026-12-06',order_items:3,spend:0}]},
      dailyCny:{rows:[{date:'2026-12-06',amount:35,spend:0,ad_sales_amount:null,internal:'private-raw-row'}]},
      afterSales:{rows:[['private-order-id','TRACKED','return',1,'reason','2026-12-06']]},
      logs:{rows:[['2026-12-06','private-log']]},stockAge:{error:'private-upstream-error'},
      trialCosts:{rows:[['cogs',2.56,'GBP',3,4],['fba',0,'GBP',4,4],['private-order-id',2,'GBP',1,1],['head',2,'GBP',1,1,'private-order-id']],error:'private-upstream-error'},
      keywordTracking:{version:2,currency:'GBP',excludedGroups:1,naturalRankStatus:'ok',rows:[{from:'2026-11-30',to:'2026-12-06',searches:[
        {text:'tracked term',impressions:92,abaRank:5015,naturalRank:17,rankDate:'2026-12-05',orders:2,clicks:4,spend:0,sales:17,keywordId:'private-keyword-id'}],
        exact:[{text:'precise term',naturalRank:8,rankDate:'2026-11-28'}],exactIncomplete:true},
        {from:'2026-12-07',to:'2026-12-13',searches:[{text:'private-outside-range'}]}]}}}});
  const docs={'links/allowed':{...withReport(entry),
    content:{copy:['done','wait'],frontUrl:'https://www.amazon.com/dp/B000000001?private-ref',note:'联系 buyer@example.com'},
    promo:{status:'执行中',start:'2026-12-01',ordersTarget:10,actions:[{text:'调整广告预算',status:'doing'}],history:[{name:'首周'}]},
    reviews:{rating:0,dist:[0,1,0,0,0],plan:[{text:'发送 Vine',status:'wait'}],bad:[{issue:'配件缺失',status:'doing',star:'2'}]},
    econ:{cogs:12345}},'links/other':withReport(other)};
  const reports=projectPublishedTrackerReports(docs,[entry,other],[trackerStageKey(entry.sid,entry.asin)],Buffer.alloc(32,1));
  assert.equal(reports.length,1);
  const [report]=reports;
  assert.equal(report.syncedAt,docs['links/allowed'].lingxingUpdate.syncedAt);
  assert.equal(report.metrics.adSpend,0);
  assert.equal(report.metrics.profit,null);
  assert.equal(report.metrics.report.currency_code,'GBP');
  assert.deepEqual(report.trialMetrics,{currency:'¥',adSpend:12.5,units:3,report:{currency_code:'CNY'}});
  assert.deepEqual(report.modules.trialCosts,{rows:[['cogs',2.56,'GBP',3,4],['fba',0,'GBP',4,4]],error:'本次领星试算成本未完整更新'});
  assert.deepEqual(report.modules.keywordTracking,{version:2,currency:'GBP',excludedGroups:1,unavailableProfiles:0,naturalRankStatus:'ok',rows:[{
    from:'2026-11-30',to:'2026-12-06',searches:[{text:'tracked term',impressions:92,abaRank:5015,naturalRank:17,rankDate:'2026-12-05',orders:2,clicks:4,spend:0,sales:17}],
    exact:[{text:'precise term',impressions:null,abaRank:null,naturalRank:null,rankDate:null,orders:null,clicks:null,spend:null,sales:null}],
    searchIncomplete:false,exactIncomplete:true}]});
  assert.equal(report.modules.daily.rows[0].order_items,3);
  assert.deepEqual(report.modules.dailyCny.rows,[{date:'2026-12-06',amount:35,spend:0,ad_sales_amount:null}]);
  assert.match(report.modules.afterSales.rows[0][0],/^SN-/);
  assert.equal(report.modules.logs.rows[0][1],null);
  assert.equal(report.stages.content.frontUrl,'https://www.amazon.com/dp/B000000001');
  assert.deepEqual(report.stages.content.copy,['done','wait']);
  assert.equal(report.stages.promo.actions[0].text,'调整广告预算');
  assert.equal(report.stages.promo.history[0].name,'首周');
  assert.equal(report.stages.reviews.rating,0);
  assert.equal(report.stages.reviews.plan[0].text,'发送 Vine');
  assert.equal(report.stages.reviews.bad[0].star,2);
  assert.doesNotMatch(JSON.stringify(report.stages),/buyer@example\.com|12345/);
  assert.doesNotMatch(JSON.stringify(report),/private-/);
});

test('30天关键词快照与主报表28天共用重叠日期，发布后保留额外两天的链接对照',()=>{
  const link={sid:'1',asin:'B000000001',sku:'TRACKED'};
  const dates=Array.from({length:30},(_,i)=>new Date(Date.UTC(2026,10,9+i)).toISOString().slice(0,10));
  const days=dates.map((date,i)=>({date,sessions_total:20+i,nature_order_items:i,bsr:[{level:'minor',category:'Test',rank:45+i}]}));
  const snapshot={scope:JSON.stringify([link.sid,link.asin,link.sku]),range:'4w',syncedAt:'2026-12-09T00:00:00Z',
    from:dates[2],to:dates.at(-1),metrics:{asin:link.asin,report:{}},modules:{daily:{rows:days.slice(2)},keywordTracking:{version:3,
      windowFrom:dates[0],listingDays:days.slice(0,2).map(row=>({...row,raw:'private'})),rows:[],
      daily:dates.map(date=>({from:date,to:date,searches:[{text:'tracked',orders:1,naturalRank:20,rankDate:date,naturalRankSource:'xiyou'}]}))}}};
  const [published]=projectPublishedTrackerReports({'links/test':{...link,lingxingUpdate:snapshot}},[link],[trackerStageKey(link.sid,link.asin)]);
  assert.equal(published.modules.keywordTracking.daily.length,30);
  assert.equal(published.modules.keywordTracking.listingDays.length,2);
  assert.doesNotMatch(JSON.stringify(published),/private/);
  assert.equal(trackerTrendFacts(published).days.length,28);
  const series=report=>trackerKeywordTrend(report).series('searches','tracked');
  assert.deepEqual(series(published),series(snapshot));
  assert.deepEqual(series(published).map(row=>[row.date,row.organic,row.bsr,row.sessions]),days.map(row=>[row.date,row.nature_order_items,row.bsr[0].rank,row.sessions_total]));
  const {windowFrom,...old}=published.modules.keywordTracking;
  assert.equal(series({...published,modules:{...published.modules,keywordTracking:old}}).length,28);
});
