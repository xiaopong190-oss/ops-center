import test from 'node:test';
import assert from 'node:assert/strict';
import {projectPublishedTrackerReports,trackerStageKey} from './published-tracker-reports.mjs';

test('线上新品仅发布允许的同一 ASIN 快照，保留数值与缺值，隐藏原始订单号和日志正文',()=>{
  const entry={sid:'1',asin:'B000000001',sku:'TRACKED'};
  const other={...entry,sid:'2'};
  const withReport=link=>({...link,lingxingUpdate:{scope:JSON.stringify([link.sid,link.asin,link.sku]),
    syncedAt:'2026-12-06T03:20:00Z',from:'2026-11-09',to:'2026-12-06',range:'4w',
    metrics:{asin:link.asin,orders:3,adSpend:0,profit:null,report:{item_name:'Fixture',currency_code:'GBP',rawAddress:'private-address'}},
    trialMetrics:{currency:'¥',adSpend:12.5,units:3,report:{currency_code:'CNY',rawAddress:'private-address'}},
    hours:[{hour:12,orders:1}],modules:{daily:{rows:[{date:'2026-12-06',order_items:3,spend:0}]},
      afterSales:{rows:[['private-order-id','TRACKED','return',1,'reason','2026-12-06']]},
      logs:{rows:[['2026-12-06','private-log']]},stockAge:{error:'private-upstream-error'},
      trialCosts:{rows:[['cogs',2.56,'GBP',3,4],['fba',0,'GBP',4,4],['private-order-id',2,'GBP',1,1],['head',2,'GBP',1,1,'private-order-id']],error:'private-upstream-error'}}}});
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
  assert.equal(report.modules.daily.rows[0].order_items,3);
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
