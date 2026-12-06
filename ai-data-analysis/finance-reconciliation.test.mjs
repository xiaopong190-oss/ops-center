import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {service} from './shared/server.mjs';
import {connections} from './shared/connections.mjs';
import {financeProjection} from './shared/finance-projection.mjs';
import {compareFinanceRevision,financeReviewCostGaps,financeReviewKey,recordFinanceRevisions} from './finance-reconciliation.mjs';
import {summarize} from './finance-ledger.mjs';
import {buildAnalysisSnapshot,buildLlmPayload,recheckFinanceCostEvidence,verifyRecommendation} from './finance-ai.mjs';

const scope={month:'2026-12',sid:'101',currency:'USD'};
const id=financeReviewKey(scope.month,scope.sid,scope.currency);
const sku={sku:'FIXTURE-A',asin:'B000000001'};
const known='FIXTURE-BOOKING-A';
const accounts=[
  {sid:'101',name:'Example US',site:'US',currency:'USD'},
  {sid:'102',name:'Example UK',site:'UK',currency:'GBP'},
];
function ledger(posted=false) {
  const sale={sid:'101',...sku,date:'2026-12-02',itemId:'1',orderCurrency:'USD',
    quantity:1,status:'Shipped',sales:100,fba:-10,commission:-10,purchase:-20,firstLeg:-5,refundTotal:0};
  const booking={...sale,orderId:known,sales:null,fba:null,commission:null,purchase:null,firstLeg:null};
  if (posted) Object.assign(booking,{sales:68.20,fba:-14.38,commission:-10.24,purchase:0,firstLeg:0});
  const pending={...booking,orderId:'FIXTURE-PENDING',status:'Pending',sales:null,firstLeg:null,purchase:null,fba:null,commission:null};
  return {shops:accounts,products:[{sid:'101',...sku,currency:'USD'},{sid:'102',...sku,currency:'GBP'}],
    rows:[{...sale,orderId:'FIXTURE-EXISTING'},booking,pending,
      {...sale,orderId:known,sid:'102',orderCurrency:'GBP'},
      {...sale,orderId:'FIXTURE-OLD-MONTH',date:'2026-11-29'}],
    performance:[],from:'2026-11-28',to:'2026-12-05',syncedAt:posted?'2026-12-05T02:00:00Z':'2026-12-05T01:00:00Z',mode:'live'};
}
function scopedLines(finance) {
  return finance.lines.filter(line=>line.month===scope.month && line.sid===scope.sid && line.currency===scope.currency);
}

test('late postings reconcile by original order and fee, with zero and missing critical costs shown separately',()=>{
  const before=financeProjection(ledger(false)), after=financeProjection(ledger(true));
  const stored=recordFinanceRevisions(recordFinanceRevisions(null,before),after);
  const lines=scopedLines(after).map(line=>({...line,asin:sku.asin}));
  const comparison=compareFinanceRevision(stored[id].previous,lines,scope);
  assert.equal(comparison.before.profit,55);
  assert.equal(comparison.after.profit,98.58);
  assert.equal(comparison.after.margin,98.58/168.2);
  assert.equal(comparison.backfill,43.58);
  assert.equal(comparison.unattributed,0);
  assert.deepEqual(comparison.products.map(x=>[x.asin,x.before.profit,x.after.profit]),[[sku.asin,55,98.58]]);
  assert.deepEqual(comparison.rows.map(row=>[row.type,row.kind,row.amount,row.order,row.sid]).sort(),[
    ['fulfillment','backfill',-14.38,known,'101'],['platform','backfill',-10.24,known,'101'],['sales','backfill',68.2,known,'101'],
  ]);
  assert.equal(stored[financeReviewKey('2026-12','102','GBP')].previous,undefined);
  assert.equal(stored[financeReviewKey('2026-11','101','USD')].previous,undefined);

  const costGaps=financeReviewCostGaps(lines);
  for(const fee of ['purchase','head']){
    assert.deepEqual(costGaps[fee].map(row=>[row.status,row.order,row.recognizedSale]),[
      ['零值待核',known,true],['金额待补','FIXTURE-PENDING',false],
    ]);
  }
  const noChange=recordFinanceRevisions(stored,{...after,snapshotId:'FIN-no-change'});
  assert.equal(noChange[id].previous.id,before.snapshotId);
  const shorterCoverage=recordFinanceRevisions(stored,{...after,orderCoverage:[{from:'2026-12-03',to:'2026-12-05'}]});
  assert.equal(shorterCoverage[id].previous,undefined);

  const snapshot=buildAnalysisSnapshot({scope,summary:summarize(lines),lines,review:{comparison,costGaps}});
  const packet=JSON.parse(buildLlmPayload(snapshot).payload.input);
  assert.deepEqual(packet.reviewFacts.bookingByAccount,{fulfillment:-14.38,platform:-10.24,sales:68.2});
  assert.deepEqual(packet.reviewFacts.pendingCosts.purchase,{zero:1,missing:1,recognizedSale:1});
  assert.ok(!JSON.stringify(packet).includes(known));
  const small=buildLlmPayload(snapshot,undefined,{maxChars:1200}).payload.input;
  assert.ok(small.length<=1200 && JSON.parse(small).reviewContract.includes('凭证'));

  const recommendation={judgment:'采购需复核',action:'建议核对采购和头程',scope:sku.asin,reviewDate:'2027-01-01',
    metricRefs:['FIN.PROFIT'],citedValues:{'FIN.PROFIT':98.58},uncertainty:'成本待核',
    evidence:{id:'A1',fee:'purchase',amount:20},expectedEffect:{metricId:'FIN.PROFIT',baseline:98.58,predictedMin:90,predictedMax:110}};
  const verified=verifyRecommendation(recommendation,snapshot,{requireEvidence:true});
  assert.equal(verified.verified,true);
  assert.deepEqual(verified.costEvidenceRows.map(row=>[row.asin,row.fee,row.amount]),[[sku.asin,'purchase',20],[sku.asin,'head',5]]);
  const unsupported={...recommendation,action:'本期利润改善主要来自调价和销售结构优化。'};
  const stale=verifyRecommendation(unsupported,{...snapshot,review:null},{requireEvidence:true});
  assert.equal(stale.verified,true);
  const checked=recheckFinanceCostEvidence({items:[stale]},snapshot).items[0];
  assert.equal(checked.verified,false);
  assert.equal(checked.historicalClaim,true);
  assert.equal(checked.costEvidence.asin,sku.asin);
});

test('an unrelated adjustment and a newly observed sale are not classified as a backfill',()=>{
  const before=financeProjection(ledger(false));
  const raw=ledger(true);
  raw.rows.push({...raw.rows[0],orderId:'FIXTURE-NEW',sales:50,purchase:-10,fba:0,commission:0,firstLeg:0});
  raw.performance=[{id:'ad',linkId:'listing',adSpend:6,from:'2026-12-01',to:'2026-12-03'}];
  raw.products[0].id='listing';
  const after=financeProjection(raw);
  const pair=recordFinanceRevisions(recordFinanceRevisions(null,before),after)[id];
  const diff=compareFinanceRevision(pair.previous,scopedLines(after),scope);
  assert.equal(diff.backfill,43.58);
  assert.equal(diff.rows.filter(row=>row.kind==='new').reduce((sum,row)=>sum+row.amount,0),40);
  assert.equal(diff.unattributed,-6);
  const later=ledger(true);
  later.rows.find(row=>row.orderId===known && row.sid===scope.sid).firstLeg=-2;
  const laterPair=recordFinanceRevisions(recordFinanceRevisions(null,financeProjection(ledger(true))),financeProjection(later))[id];
  const filled=compareFinanceRevision(laterPair.previous,scopedLines(financeProjection(later)),scope);
  assert.deepEqual(filled.rows.map(r=>[r.type,r.kind,r.before,r.after,r.amount]),[['head','backfill',0,2,-2]]);
});

test('shared finance routes preserve the same baseline and original booking across sync and restart',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'finance-booking-test-'));
  let model=ledger();
  const started=[];
  t.after(async()=>{
    for (const server of started) if (server.listening) await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  });
  async function start(){
    const server=service({directory,providers:connections({}),loadModel:async()=>structuredClone(model),warehouseDirectory:null});
    started.push(server);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    const read=async (path,init)=>{
      const response=await fetch(base+path,init);
      assert.equal(response.status,200);
      return response;
    };
    return {server,read};
  }
  const original=await start();
  // Initialize via the shared workspace, without opening the finance page first.
  await original.read('/api/workspace');
  model=ledger(true);
  const sync={method:'POST',headers:{'Content-Type':'application/json'},body:'{}'};
  await original.read('/api/workspace/sync',sync);
  const fresh=(await (await original.read('/api/workspace?module=finance')).json()).finance;
  assert.deepEqual(Object.keys(fresh.reviewBaselines),[id]);
  assert.equal(compareFinanceRevision(fresh.reviewBaselines[id],scopedLines(fresh),scope).backfill,43.58);
  const receipt=await (await original.read('/api/finance/source?kind=order&sid=101&id='+known)).json();
  assert.equal(receipt.sections[1].records[0]['尾程'],-14.38);
  assert.equal(receipt.sections[1].records[0]['头程'],0);
  await original.read('/api/workspace/sync',sync);
  await new Promise(resolve=>original.server.close(resolve));

  const restarted=await start();
  const html=await (await restarted.read('/system/finance.html')).text();
  assert.match(html,/"reviewBaselines":\{/);
  const latest=(await (await restarted.read('/api/workspace?module=finance')).json()).finance;
  assert.equal(latest.reviewBaselines[id].id,fresh.reviewBaselines[id].id);
  const focused=(await (await restarted.read('/api/workspace?module=finance&productSid=102&productAsin=B000000001&productSku=FIXTURE-A')).json()).finance;
  assert.deepEqual(focused.reviewBaselines,{});
});
