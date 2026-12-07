import test from 'node:test';
import assert from 'node:assert/strict';
import {projectPublishedTrackerReports,trackerStageKey} from './published-tracker-reports.mjs';

test('线上新品仅发布允许的同一 ASIN 快照，保留数值与缺值，隐藏原始订单号和日志正文',()=>{
  const entry={sid:'1',asin:'B000000001',sku:'TRACKED'};
  const other={...entry,sid:'2'};
  const withReport=link=>({...link,lingxingUpdate:{scope:JSON.stringify([link.sid,link.asin,link.sku]),
    syncedAt:'2026-12-06T03:20:00Z',from:'2026-11-09',to:'2026-12-06',range:'4w',
    metrics:{asin:link.asin,orders:3,adSpend:0,profit:null,report:{item_name:'Fixture',rawAddress:'private-address'}},
    hours:[{hour:12,orders:1}],modules:{daily:{rows:[{date:'2026-12-06',order_items:3,spend:0}]},
      afterSales:{rows:[['private-order-id','TRACKED','return',1,'reason','2026-12-06']]},
      logs:{rows:[['2026-12-06','private-log']]},stockAge:{error:'private-upstream-error'}}}});
  const docs={'links/allowed':withReport(entry),'links/other':withReport(other)};
  const reports=projectPublishedTrackerReports(docs,[entry,other],[trackerStageKey(entry.sid,entry.asin)],Buffer.alloc(32,1));
  assert.equal(reports.length,1);
  const [report]=reports;
  assert.equal(report.syncedAt,docs['links/allowed'].lingxingUpdate.syncedAt);
  assert.equal(report.metrics.adSpend,0);
  assert.equal(report.metrics.profit,null);
  assert.equal(report.modules.daily.rows[0].order_items,3);
  assert.match(report.modules.afterSales.rows[0][0],/^SN-/);
  assert.equal(report.modules.logs.rows[0][1],null);
  assert.doesNotMatch(JSON.stringify(report),/private-/);
});
