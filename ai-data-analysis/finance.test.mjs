/**
 * Finance Module Regression & Unit Test Suite
 * Run with: node --test finance.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { summarize } from './finance-ledger.mjs';
import {
  calculateBreakevenVolume,
  calculatePortfolioBreakeven,
  calculatePlatformFee,
  evaluatePriceModel,
  calculateBreakevenPrice,
  buildStandardScenarios,
  deriveScenarioParamsFromSummary,
} from './finance-scenario.mjs';
import {
  MAX_LLM_INPUT_CHARS,
  buildAnalysisSnapshot,
  buildLlmPayload,
  loadAiState,
  rememberFinanceAnalysis,
  requestFinanceAnalysis,
  saveAiState,
  STORAGE_KEY,
  parseAndVerifyAiResponse,
  recheckFinanceCostEvidence,
  createAdviceRecord,
  recordAdviceDecision,
  decomposeContributionVariance,
  evaluateReviewOutcome,
  createStrategyRegistry,
  proposeStrategyCandidate,
  replayStrategyOnHistory,
  attachReplayReport,
  activateStrategyVersion,
  rollbackStrategyVersion,
} from './finance-ai.mjs';

function makeLine(overrides = {}) {
  return {
    month: '2026-10',
    sid: 'shop-us',
    sku: 'SKU-A',
    currency: 'USD',
    units: 10,
    sales: 1000,
    refund: 0,
    purchase: 0,
    freight: 0,
    storage: 0,
    agedStorage: 0,
    platform: 0,
    ads: 0,
    returns: 0,
    other: 0,
    cashPurchase: 0,
    cashFreight: 0,
    inventoryValue: 0,
    returnUnits: 0,
    refs: ['fact-1'],
    missing: [],
    ...overrides,
  };
}

/** Helper mirroring shared idempotent sync upsert by source key (month|sid|sku|currency|refs) */
function upsertLinesBySourceKey(existing, incoming) {
  const map = new Map();
  const keyOf = (l) =>
    `${l.month}|${l.sid}|${l.sku}|${l.currency}|${(l.refs || []).slice().sort().join(',')}`;
  for (const row of existing) map.set(keyOf(row), row);
  for (const row of incoming) map.set(keyOf(row), row);
  return [...map.values()];
}

/* ============================================================================
 * Regression 1: Storage + Aged Storage Alignment & Sync Idempotency
 * ============================================================================ */
test('Regression 1: netSales 1000, storage 60, agedStorage 20 -> financial storage 80 (8% of netSales, 25% aged) and idempotent after resync', () => {
  const initial = [
    makeLine({
      sales: 1000,
      refund: 0,
      storage: 60,
      agedStorage: 20,
      refs: ['fee-st-01', 'fee-aged-01'],
    }),
  ];

  const sum1 = summarize(initial);
  const storageTotal1 = sum1.costs.storage + sum1.costs.agedStorage;

  assert.equal(sum1.netSales, 1000);
  assert.equal(sum1.costs.storage, 60);
  assert.equal(sum1.costs.agedStorage, 20);
  assert.equal(storageTotal1, 80);
  assert.ok(Math.abs(storageTotal1 / sum1.netSales - 0.08) < 1e-9);
  assert.ok(Math.abs(sum1.costs.agedStorage / storageTotal1 - 0.25) < 1e-9);

  // Re-running sync with duplicate source facts must still yield 80
  const afterResync = upsertLinesBySourceKey(initial, [
    makeLine({
      sales: 1000,
      refund: 0,
      storage: 60,
      agedStorage: 20,
      refs: ['fee-aged-01', 'fee-st-01'],
    }),
  ]);
  const sum2 = summarize(afterResync);
  assert.equal(sum2.costs.storage + sum2.costs.agedStorage, 80);
});

/* ============================================================================
 * Regression 2: Breakeven Volume, First Profitable Unit, Breakeven Price & C <= 0
 * ============================================================================ */
test('Regression 2: unitNetRevenue 100, unitVariableCost 80, fixedCost 200 -> BE 10 units, profitable at 11, BE price 100 (profitable 100.01)', () => {
  const vol = calculateBreakevenVolume({
    unitNetRevenue: 100,
    unitVariableCost: 80,
    fixedCost: 200,
  });

  assert.equal(vol.viable, true);
  assert.equal(vol.unitContribution, 20);
  assert.equal(vol.breakevenUnits, 10);
  assert.equal(vol.firstProfitableUnits, 11);

  const pricing = calculateBreakevenPrice({
    quantity: 10,
    unitVariableCost: 80,
    fixedCost: 200,
    discountRate: 0,
    returnRate: 0,
    platformFeeRate: 0,
    minCurrencyUnit: 0.01,
  });

  assert.equal(pricing.viable, true);
  assert.equal(pricing.breakevenPrice, 100);
  assert.equal(pricing.firstProfitablePrice, 100.01);
  assert.ok(pricing.profitAtFirstProfitable > 0);
});

test('Regression 2b: when unit contribution C <= 0, volume breakeven warns increasing volume cannot cover fixed cost', () => {
  const zeroC = calculateBreakevenVolume({
    unitNetRevenue: 80,
    unitVariableCost: 80,
    fixedCost: 200,
  });
  assert.equal(zeroC.viable, false);
  assert.equal(zeroC.breakevenUnits, null);
  assert.equal(zeroC.firstProfitableUnits, null);
  assert.match(zeroC.warning, /增加销量无法覆盖固定成本/);

  const negC = calculateBreakevenVolume({
    unitNetRevenue: 75,
    unitVariableCost: 80,
    fixedCost: 200,
  });
  assert.equal(negC.viable, false);
  assert.equal(negC.unitContribution, -5);
  assert.match(negC.warning, /单件经济性/);
});

test('Scenario engine: floating-point safe ceil/floor, tiered platform fees, discounts, returns, multi-SKU mix & 3 scenarios', () => {
  // Floating point precision check: 0.6 / 0.2 = 3 exact
  const fpVol = calculateBreakevenVolume({
    unitNetRevenue: 1.2,
    unitVariableCost: 1.0,
    fixedCost: 0.6,
  });
  assert.equal(fpVol.breakevenUnits, 3);
  assert.equal(fpVol.firstProfitableUnits, 4);

  // Marginal & bracket tiered fees
  const marginalFee = calculatePlatformFee(100, {
    platformFeeTiers: [
      { upTo: 50, rate: 0.08 },
      { upTo: Infinity, rate: 0.15 },
    ],
    tierMode: 'marginal',
  });
  assert.ok(Math.abs(marginalFee - (50 * 0.08 + 50 * 0.15)) < 1e-9);

  const bracketFee = calculatePlatformFee(100, {
    platformFeeTiers: [
      { upTo: 50, rate: 0.08 },
      { upTo: Infinity, rate: 0.15 },
    ],
    tierMode: 'bracket',
  });
  assert.ok(Math.abs(bracketFee - 15) < 1e-9);

  // Breakeven price with discount + return rate + return handling + tiered fee
  const complexParams = {
    quantity: 50,
    unitVariableCost: 40,
    unitFreight: 10,
    fixedCost: 600,
    discountRate: 0.1,
    returnRate: 0.05,
    returnHandlingCost: 6,
    platformFeeTiers: [
      { upTo: 50, rate: 0.08 },
      { upTo: Infinity, rate: 0.15 },
    ],
    tierMode: 'marginal',
    minCurrencyUnit: 0.01,
  };
  const solved = calculateBreakevenPrice(complexParams);
  assert.equal(solved.viable, true);
  assert.ok(Math.abs(evaluatePriceModel({ ...complexParams, price: solved.breakevenPrice }).profit) < 1e-3);
  assert.ok(evaluatePriceModel({ ...complexParams, price: solved.firstProfitablePrice }).profit > 0);

  // Multi-SKU portfolio breakeven must include explicit sales mix
  const portfolio = calculatePortfolioBreakeven({
    fixedCost: 500,
    items: [
      { sid: 'shop-us', sku: 'SKU-1', units: 60, unitNetRevenue: 100, unitVariableCost: 70 },
      { sid: 'shop-us', sku: 'SKU-2', units: 40, unitNetRevenue: 80, unitVariableCost: 60 },
    ],
  });
  // Weighted C = 0.6*30 + 0.4*20 = 26 -> ceil(500/26) = 20, floor+1 = 20
  assert.equal(portfolio.viable, true);
  assert.equal(portfolio.breakevenUnits, 20);
  assert.equal(portfolio.firstProfitableUnits, 20);
  assert.equal(portfolio.salesMix.length, 2);
  assert.ok(Math.abs(portfolio.salesMix[0].mixShare - 0.6) < 1e-9);

  // 3 standard scenarios (baseline, freightUp, returnUp)
  const scenarios = buildStandardScenarios(
    { ...complexParams, price: 85, platformFeeTiers: [], platformFeeRate: 0.12 },
    { freightIncreasePct: 0.2, returnRateIncreasePp: 0.04 },
  );
  assert.deepEqual(
    scenarios.map((s) => s.id),
    ['baseline', 'freightUp', 'returnUp'],
  );
  assert.ok(scenarios[1].atCurrent.profit < scenarios[0].atCurrent.profit);
  assert.ok(scenarios[2].atCurrent.profit < scenarios[0].atCurrent.profit);
  assert.ok(scenarios[1].assumptions.some((a) => a.includes('+20.0%')));
  assert.ok(scenarios[2].assumptions.some((a) => a.includes('+4.0 pp')));
});

/* ============================================================================
 * Regression 3: Multi-Shop Same SKU Across USD & GBP
 * ============================================================================ */
test('Regression 3: same SKU across USD and GBP shops summarizes cleanly per currency without mixing', () => {
  const lines = [
    makeLine({
      sid: 'shop-us',
      sku: 'SKU-DUAL',
      currency: 'USD',
      units: 20,
      sales: 2000,
      purchase: 800,
      freight: 200,
      refs: ['us-1'],
    }),
    makeLine({
      sid: 'shop-uk',
      sku: 'SKU-DUAL',
      currency: 'GBP',
      units: 10,
      sales: 900,
      purchase: 350,
      freight: 90,
      refs: ['uk-1'],
    }),
  ];

  const byCur = new Map();
  for (const l of lines) {
    if (!byCur.has(l.currency)) byCur.set(l.currency, []);
    byCur.get(l.currency).push(l);
  }

  const usdSum = summarize(byCur.get('USD'));
  const gbpSum = summarize(byCur.get('GBP'));

  assert.equal(usdSum.netSales, 2000);
  assert.equal(usdSum.profit, 1000);
  assert.equal(gbpSum.netSales, 900);
  assert.equal(gbpSum.profit, 460);
});

/* ============================================================================
 * Regression 4: Missing Inventory, Late Fee Recalculation, Reversal & Cross-Month Return
 * ============================================================================ */
test('Regression 4: missing inventory flagged provisional, late fee recalculates cleanly, reversals reduce net cost', () => {
  const baseLine = makeLine({
    month: '2026-09',
    units: 20,
    sales: 2000,
    refund: 100,
    purchase: 900,
    freight: 200,
    storage: 50,
    inventoryValue: null,
    returnUnits: 1,
    missing: ['inventoryValue'],
    refs: ['sep-1'],
  });

  const v1 = summarize([baseLine]);
  assert.equal(v1.provisional, true);
  assert.ok(v1.missing.includes('inventoryValue'));
  assert.equal(v1.returnRate, 0.05);

  const snap1 = buildAnalysisSnapshot({
    scope: { month: '2026-09', sid: 'shop-us', currency: 'USD', sku: 'SKU-A' },
    summary: v1,
    lines: [baseLine],
    snapshotId: 'snap-v1',
  });
  assert.equal(snap1.metrics['FIN.INVENTORY_VALUE'].missing, true);
  assert.equal(snap1.metrics['FIN.INVENTORY_VALUE'].value, null);

  // Late fee + storage reversal arrive in recalculation
  const lateFeeLine = makeLine({
    month: '2026-09',
    units: 0,
    sales: 0,
    storage: -15, // reversal (冲回)
    other: 65, // late fee
    inventoryValue: 1200,
    missing: [],
    refs: ['sep-late-1'],
  });
  const v2 = summarize([{ ...baseLine, inventoryValue: 0, missing: [] }, lateFeeLine]);
  assert.equal(v2.costs.storage, 35); // 50 - 15
  assert.equal(v2.costs.other, 65);
  assert.equal(v2.profit, v1.profit - 50); // net +50 cost (-15 + 65)
});

/* ============================================================================
 * Regression 5: AI 5-Step Closed Loop (8000-char cap, Timeout, Bad Ref, Review, Replay & Rollback)
 * ============================================================================ */
test('Regression 5a: AI payload stays <= 8000 chars under high SKU volume while preserving totals and coverage stats', () => {
  const manyLines = Array.from({ length: 140 }, (_, i) =>
    makeLine({
      sku: `SKU-${String(i + 1).padStart(3, '0')}`,
      units: 15,
      sales: 1200,
      purchase: 600 + (i % 7) * 80,
      freight: 120,
      ads: i < 5 ? 900 : 100, // top 5 SKUs have biggest loss impact
      refs: [`ref-${i + 1}`],
    }),
  );
  const sum = summarize(manyLines);
  const skuRows = manyLines.map((l) => {
    const s = summarize([l]);
    return { ...l, ...s };
  });
  const scenarios = buildStandardScenarios(deriveScenarioParamsFromSummary(sum, manyLines));
  const snapshot = buildAnalysisSnapshot({
    scope: { month: '2026-10', sid: 'shop-us', currency: 'USD', sku: 'ALL' },
    summary: sum,
    lines: manyLines,
    skuRows,
    scenarioBundle: scenarios,
    snapshotId: 'snap-large',
  });

  const { payload, meta } = buildLlmPayload(snapshot);
  assert.ok(payload.input.length <= MAX_LLM_INPUT_CHARS);
  assert.equal(meta.totalCount, 140);
  assert.equal(meta.truncated, true);
  assert.ok(meta.sampleCount > 0 && meta.sampleCount < 140);
  assert.ok(meta.coverageRate > 0 && meta.coverageRate <= 1);

  const parsedInput = JSON.parse(payload.input);
  assert.equal(parsedInput.totals['FIN.NET_SALES'], snapshot.metrics['FIN.NET_SALES'].value);
  assert.equal(parsedInput.sampleStats.totalCount, 140);
  assert.equal(parsedInput.sampleStats.sampleCount, meta.sampleCount);
});

test('Saving an AI review preserves each monthly snapshot and migrates the previous saved result', () => {
  const november = 'FIN-test/2026-11/5744/GBP/ALL/ALL';
  const december = 'FIN-test/2026-12/5744/GBP/ALL/ALL';
  const review = rawResponse=>({ok:true,verification:{parsedOk:true,rawResponse,items:[{costEvidence:{asin:'B000000001'}}]}});
  const values = new Map([[STORAGE_KEY,JSON.stringify({lastAnalysis:{...review('November review'),scopeKey:november}})]]);
  const storage = {getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const first = loadAiState(storage);
  const olderTab = loadAiState(storage);
  assert.equal(first.analysisHistory.find(item=>item.scopeKey===november).verification.rawResponse,'November review');
  rememberFinanceAnalysis(first,december,review('December review'));
  assert.ok(saveAiState(first,storage));

  rememberFinanceAnalysis(olderTab,november,{ok:false,error:'re-run failed'});
  assert.ok(saveAiState(olderTab,storage));
  const reloaded=loadAiState(storage);
  assert.deepEqual(reloaded.analysisHistory.map(item=>[item.scopeKey,item.verification.rawResponse]),[
    [december,'December review'],[november,'November review'],
  ]);
});

test('Switching finance scope cancels the old AI request without aborting the new snapshot', async () => {
  const makeSnapshot = month => {
    const line = makeLine({month});
    return buildAnalysisSnapshot({
      scope: {month,sid:line.sid,currency:line.currency,sku:line.sku},
      summary: summarize([line]),
      lines: [line],
      snapshotId: `finance-${month}`,
    });
  };
  const oldScope = new AbortController();
  const newScope = new AbortController();
  let finishCurrent;
  const oldRun = requestFinanceAnalysis(makeSnapshot('2026-11'),{
    signal:oldScope.signal,
    fetchImpl:async (_url,{signal})=>new Promise((_resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    }),
  });
  const newRun = requestFinanceAnalysis(makeSnapshot('2026-12'),{
    signal:newScope.signal,
    fetchImpl:async (_url,{signal})=>new Promise(resolve=>{
      finishCurrent=()=>{
        assert.equal(signal.aborted,false);
        resolve({ok:true,json:async()=>({text:'{"summary":"12 月复盘","recommendations":[]}'})});
      };
    }),
  });
  oldScope.abort();
  finishCurrent();
  assert.equal((await oldRun).status,'cancelled');
  assert.equal((await newRun).verification.summary,'12 月复盘');
});

test('Reversed prediction intervals are regenerated once and checked against the same ASIN fee and snapshot', async () => {
  const asin = 'B000000001';
  const line = makeLine({asin,costSources:[{type:'head',amount:3.2,order:'PRIVATE-ORDER',asin}]});
  const summary = summarize([line]);
  const snapshot = buildAnalysisSnapshot({snapshotId:'finance-range-2026-11',
    scope:{month:'2026-11',sid:line.sid,currency:line.currency},summary,lines:[line]});
  const base = {
    judgment:'头程费用需核对',action:'检查头程费用',scope:asin,reviewDate:'2026-12-15',uncertainty:'以实际账单为准',
    metricRefs:['FIN.PROFIT'],citedValues:{'FIN.PROFIT':summary.profit},evidence:{id:'A1',fee:'head',amount:3.2},
    expectedEffect:{metricId:'FIN.PROFIT',baseline:summary.profit,predictedMin:-20,predictedMax:-10}
  };
  const reversed = {...base,action:'原区间建议',expectedEffect:{...base.expectedEffect,predictedMin:-10,predictedMax:-20}};
  const firstResponse = JSON.stringify({summary:'维持首轮总结',recommendations:[base,reversed]});

  for (const [expectedPass,feeAmount,min,max] of [[true,3.2,-25,-15], [false,99,-25,-15], [false,3.2,-15,-25]]) {
    const repairResponse = JSON.stringify({summary:'第二轮',recommendations:[{
      ...base,repairSlot:2,action:'重新测算头程',evidence:{...base.evidence,amount:feeAmount},
      expectedEffect:{...base.expectedEffect,predictedMin:min,predictedMax:max}
    }]});
    let calls=0;
    const res = await requestFinanceAnalysis(snapshot,{requireEvidence:true,fetchImpl:async (_url,{body})=>{
      const packet=JSON.parse(JSON.parse(body).input);
      assert.equal(packet.snapshotMeta.snapshotId,snapshot.snapshotId);
      assert.equal(packet.costEvidence[0].fees.head,3.2);
      assert.ok(!body.includes('PRIVATE-ORDER'));
      calls++;
      if (calls===2) {
        assert.equal(packet.repair.items.length,1);
        assert.equal(packet.repair.items[0].repairSlot,2);
        assert.equal(packet.repair.items[0].evidenceId,'A1');
      }
      return {ok:true,json:async()=>({text:calls===1?firstResponse:repairResponse})};
    }});
    assert.equal(calls,2);
    assert.equal(res.verification.summary,'维持首轮总结');
    assert.equal(res.verification.items[0].action,base.action);
    assert.equal(res.rangeRepair.repaired,Number(expectedPass));
    assert.equal(res.rangeRepair.rawResponse,repairResponse);
    assert.equal(res.verification.rawResponse,firstResponse);
    const checked=res.verification.items[1];
    assert.equal(checked.id,'rec-2');
    assert.equal(checked.verified,expectedPass);
    assert.equal(checked.actionable,expectedPass);
    assert.equal(checked.costEvidence.asin,asin);
    assert.equal(checked.expectedEffect.predictedMin,expectedPass?-25:-10);
  }
});

test('A verified fee citation can be traced for a store or explicit ASIN when the model omits the evidence field', () => {
  const asin='B000000001';
  const other='B000000002';
  const sid='101';
  const lines=[
    makeLine({sid,asin,freight:5,purchase:8,costSources:[{type:'head',amount:5,order:'A'}, {type:'purchase',amount:8,order:'A'}]}),
    makeLine({sid,asin:other,freight:15,purchase:12,costSources:[{type:'fulfillment',amount:15,order:'B'}, {type:'purchase',amount:12,order:'B'}]}),
  ];
  const summary=summarize(lines);
  const snapshot=buildAnalysisSnapshot({scope:{sid,currency:'USD'},summary,lines});
  const base={judgment:'费用偏高',action:'核对账单',reviewDate:'2026-12-15',uncertainty:'以账单为准',
    expectedEffect:{metricId:'FIN.PROFIT',baseline:summary.profit,predictedMin:summary.profit,predictedMax:summary.profit+5}};
  const freight={...base,scope:'整体店铺（SKU全部，SID 101）',metricRefs:['FIN.COST.FREIGHT'],citedValues:{'FIN.COST.FREIGHT':20}};
  const purchase={...base,scope:`ASIN ${asin}`,metricRefs:['FIN.COST.PURCHASE'],citedValues:{'FIN.COST.PURCHASE':20}};
  const wrong={...purchase,citedValues:{'FIN.COST.PURCHASE':99}};
  const wrongExplicit={...purchase,evidence:{id:'A2',fee:'purchase',amount:99}};
  const raw=JSON.stringify({summary:'费用诊断',recommendations:[freight,purchase,wrong,wrongExplicit]});
  const old=parseAndVerifyAiResponse(raw,snapshot);
  const verification=recheckFinanceCostEvidence({...old,items:old.items.map(item=>{
    const copy={...item};
    delete copy.costEvidenceRows;
    return {...copy,issues:['ASIN 费用凭据缺失，或适用 ASIN、费用科目、引用金额与快照不符']};
  })},snapshot);
  const [store,product,invalid,invalidExplicit]=verification.items;
  assert.equal(verification.rawResponse,raw);
  assert.deepEqual(store.costEvidenceRows.map(({asin,fee,amount,basis})=>[asin,fee,amount,basis]),
    [[other,'fulfillment',15,'store'],[asin,'head',5,'store']]);
  assert.deepEqual(product.costEvidenceRows.map(({asin,fee,amount})=>[asin,fee,amount]),[[asin,'purchase',8]]);
  assert.equal(invalid.costEvidence,null);
  assert.equal(parseAndVerifyAiResponse(raw,snapshot,{requireEvidence:true}).items[3].costEvidence,null);
  assert.equal(invalidExplicit.verified,false);

  const storeWithExplicit={...freight,scope:'适用于店铺整体及所有SKU',evidence:{id:'A2',fee:'head',amount:5}};
  const crossStore={...storeWithExplicit,scope:'适用于店铺整体及所有SKU（SID 102）'};
  const current=parseAndVerifyAiResponse(JSON.stringify({recommendations:[storeWithExplicit,crossStore]}),snapshot,{requireEvidence:true});
  assert.equal(current.items[0].verified,true);
  assert.deepEqual(current.items[0].costEvidenceRows.map(({asin,amount})=>[asin,amount]),[[asin,5],[other,15]]);
  assert.equal(current.items[1].costEvidence,null);
  const savedPending={...current,items:[{...current.items[0],costEvidence:null,costEvidenceRows:[],verified:false,
    issues:['ASIN 费用凭据缺失，或适用 ASIN、费用科目、引用金额与快照不符']}]};
  assert.equal(recheckFinanceCostEvidence(savedPending,snapshot).items[0].verified,true);
});

test('Regression 5b: LLM timeout degrades gracefully; bad metric refs & number mismatches are flagged 待核验 with raw response preserved', async () => {
  const line = makeLine({
    units: 10,
    sales: 1000,
    purchase: 500,
    freight: 100,
    storage: 60,
    agedStorage: 20,
    ads: 120,
    inventoryValue: 800,
  });
  const sum = summarize([line]);
  const snapshot = buildAnalysisSnapshot({
    scope: { month: '2026-10', sid: 'shop-us', currency: 'USD', sku: 'SKU-A' },
    summary: sum,
    lines: [line],
    skuRows: [{ ...line, ...sum }],
    snapshotId: 'snap-ai-test',
  });

  // 1. Timeout simulation
  const timeoutFetch = async (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  const timedOut = await requestFinanceAnalysis(snapshot, {
    fetchImpl: timeoutFetch,
    timeoutMs: 25,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.status, 'degraded');
  assert.match(timedOut.error, /超时/);

  // 2. Non-existent metric ref & wrong cited number vs valid item
  const rawModelText = JSON.stringify({
    summary: '仓储与广告压低当期经营利润',
    recommendations: [
      {
        judgment: '引用不存在指标的错误建议',
        metricRefs: ['FIN.PROFIT', 'FIN.NON_EXISTENT_KPI'],
        citedValues: { 'FIN.PROFIT': 999999 },
        scope: 'shop-us / SKU-A',
        action: '盲目降价',
        expectedEffect: {
          metricId: 'FIN.CONTRIBUTION',
          baseline: sum.contribution,
          predictedMin: 300,
          predictedMax: 400,
        },
        reviewDate: '2026-11-15',
        uncertainty: '高不确定性',
      },
      {
        judgment: '仓储及长期库存费合计占净销售额 8%，需清理滞销库龄',
        metricRefs: ['FIN.COST.STORAGE_TOTAL', 'FIN.PROFIT'],
        citedValues: {
          'FIN.COST.STORAGE_TOTAL': 80,
          'FIN.PROFIT': sum.profit,
        },
        scope: 'shop-us / SKU-A / 2026-10',
        action: '将滞销库存移出高费率仓并上调售价 3%',
        requiredUnits: 12,
        expectedEffect: {
          metricId: 'FIN.CONTRIBUTION',
          baseline: sum.contribution,
          predictedMin: sum.contribution + 40,
          predictedMax: sum.contribution + 90,
        },
        reviewDate: '2026-11-15',
        uncertainty: '需观察提价对转化率的影响',
      },
    ],
  });

  const verified = parseAndVerifyAiResponse(rawModelText, snapshot);
  assert.equal(verified.parsedOk, true);
  assert.equal(verified.rawResponse, rawModelText);
  assert.equal(verified.items[0].verified, false);
  assert.equal(verified.items[0].verificationStatus, 'pending_verification');
  assert.equal(verified.items[0].verificationLabel, '待核验');
  assert.ok(verified.items[0].invalidRefs.includes('FIN.NON_EXISTENT_KPI'));
  assert.ok(verified.items[0].numberMismatches.length >= 1);

  assert.equal(verified.items[1].verified, true);
  assert.equal(verified.items[1].verificationStatus, 'verified');
  assert.equal(verified.items[1].verificationLabel, '已核验');
});

test('Regression 5c: advice review lifecycle, exact 4-way variance decomposition, historical replay gate, activation & rollback', () => {
  // Exact 4-way variance decomposition check
  const variance = decomposeContributionVariance(
    { units: 100, unitGrossPrice: 50, returnRate: 0.05, unitVariableCost: 30 },
    { units: 120, unitGrossPrice: 48, returnRate: 0.08, unitVariableCost: 31 },
  );
  const sumParts =
    variance.volumeVariance +
    variance.priceVariance +
    variance.returnVariance +
    variance.costVariance;
  assert.ok(Math.abs(sumParts - variance.totalVariance) < 0.02);
  assert.equal(variance.reconciliationDiff, 0);

  // Lifecycle checks: not_executed, observation_incomplete, insufficient_sample, reviewed
  const baseLine = makeLine({ units: 20, sales: 2000, purchase: 1000, freight: 200, ads: 100 });
  const baseSum = summarize([baseLine]);
  const snap0 = buildAnalysisSnapshot({
    scope: { month: '2026-09', sid: 'shop-us', currency: 'USD', sku: 'SKU-A' },
    summary: baseSum,
    lines: [baseLine],
    snapshotId: 'snap-sep',
  });

  const rec = {
    judgment: '优化广告与提价提升贡献利润',
    metricRefs: ['FIN.CONTRIBUTION'],
    scope: 'shop-us / SKU-A',
    action: '提价 5% 并削减低效广告',
    requiredUnits: 20,
    expectedEffect: {
      metricId: 'FIN.CONTRIBUTION',
      baseline: baseSum.contribution,
      predictedMin: baseSum.contribution + 80,
      predictedMax: baseSum.contribution + 160,
      predictedPoint: baseSum.contribution + 120,
    },
    reviewDate: '2026-10-20',
    uncertainty: '促销竞争可能扰动销量',
    verificationStatus: 'verified',
  };

  let record = createAdviceRecord({ recommendation: rec, snapshot: snap0, owner: 'Alice' });
  const notExec = evaluateReviewOutcome(record, snap0, { asOfDate: '2026-10-25' });
  assert.equal(notExec.review.status, 'not_executed');

  record = recordAdviceDecision(record, {
    decision: 'adopted',
    reason: '符合毛利改善目标',
    owner: 'Alice',
    executedAt: '2026-10-01',
  });

  const early = evaluateReviewOutcome(record, snap0, { asOfDate: '2026-10-10' });
  assert.equal(early.review.status, 'observation_incomplete');

  const smallSampleSnap = buildAnalysisSnapshot({
    scope: { month: '2026-10', sid: 'shop-us', currency: 'USD', sku: 'SKU-A' },
    summary: summarize([makeLine({ units: 3, sales: 300, purchase: 150 })]),
    snapshotId: 'snap-small',
  });
  const lowSample = evaluateReviewOutcome(record, smallSampleSnap, {
    asOfDate: '2026-10-25',
    minSampleUnits: 10,
  });
  assert.equal(lowSample.review.status, 'insufficient_sample');

  const actualLine = makeLine({
    month: '2026-10',
    units: 22,
    sales: 2310,
    refund: 110,
    purchase: 1100,
    freight: 240,
    ads: 80,
  });
  const actualSnap = buildAnalysisSnapshot({
    scope: { month: '2026-10', sid: 'shop-us', currency: 'USD', sku: 'SKU-A' },
    summary: summarize([actualLine]),
    lines: [actualLine],
    snapshotId: 'snap-oct',
  });
  const reviewed = evaluateReviewOutcome(record, actualSnap, {
    asOfDate: '2026-10-25',
    confounders: ['大促流量波动'],
  });
  assert.equal(reviewed.review.status, 'reviewed');
  assert.ok(reviewed.review.confounders.includes('大促流量波动'));
  assert.equal(reviewed.review.varianceBreakdown.reconciliationDiff, 0);

  // Strategy candidate -> held-out historical replay -> gate -> activate -> rollback
  let registry = createStrategyRegistry();
  const proposed = proposeStrategyCandidate(registry, [reviewed], {
    id: 'fin-strategy-v2',
    version: '1.1.0',
    label: '增强退货与暂估惩罚权重',
  });
  registry = proposed.registry;
  const activeV1 = registry.versions[0];
  const candV2 = proposed.candidate;

  // Must block activation before replay
  const blockedBeforeReplay = activateStrategyVersion(registry, candV2.id, {
    approver: 'CFO',
    changeReason: '未回放尝试启用',
  });
  assert.equal(blockedBeforeReplay.ok, false);

  // Held-out replay where v2 reduces citation error & prediction error
  const heldOutCases = [
    {
      month: '2026-08',
      snapshot: snap0,
      actualOutcome: { 'FIN.CONTRIBUTION': baseSum.contribution + 100 },
      outputsByVersion: {
        [activeV1.id]: JSON.stringify({
          summary: 'v1',
          recommendations: [
            {
              judgment: '含错误引用的旧版建议',
              metricRefs: ['FIN.BAD_ID'],
              scope: 'shop-us',
              action: '调价',
              expectedEffect: {
                metricId: 'FIN.CONTRIBUTION',
                baseline: baseSum.contribution,
                predictedMin: baseSum.contribution + 250,
                predictedMax: baseSum.contribution + 350,
              },
              reviewDate: '2026-09-15',
              uncertainty: '中',
            },
          ],
        }),
        [candV2.id]: JSON.stringify({
          summary: 'v2',
          recommendations: [
            {
              judgment: '准确引用快照指标的新版建议',
              metricRefs: ['FIN.CONTRIBUTION'],
              citedValues: { 'FIN.CONTRIBUTION': baseSum.contribution },
              scope: 'shop-us / SKU-A',
              action: '上调售价 4% 并优化广告',
              expectedEffect: {
                metricId: 'FIN.CONTRIBUTION',
                baseline: baseSum.contribution,
                predictedMin: baseSum.contribution + 90,
                predictedMax: baseSum.contribution + 110,
              },
              reviewDate: '2026-09-15',
              uncertainty: '受竞品调价影响',
            },
          ],
        }),
      },
    },
  ];

  const replayReport = replayStrategyOnHistory(activeV1, candV2, heldOutCases);
  assert.equal(replayReport.passed, true);
  assert.ok(replayReport.candidate.citationErrorRate < replayReport.baseline.citationErrorRate);
  assert.ok(
    replayReport.candidate.meanPredictionErrorRate < replayReport.baseline.meanPredictionErrorRate,
  );
  assert.ok(replayReport.candidate.actionableRate > replayReport.baseline.actionableRate);

  registry = attachReplayReport(registry, candV2.id, replayReport);

  // Activation without approver must fail
  const noApprover = activateStrategyVersion(registry, candV2.id, {
    approver: '',
    changeReason: '历史回放通过',
  });
  assert.equal(noApprover.ok, false);

  // Controlled activation succeeds
  const activated = activateStrategyVersion(registry, candV2.id, {
    approver: '财务总监',
    changeReason: '2026-08 留出月份回放引用错误率由 100% 降至 0%',
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.registry.activeVersionId, candV2.id);

  // Rollback back to v1
  const rolledBack = rollbackStrategyVersion(activated.registry, activeV1.id, {
    approver: '财务总监',
    reason: '业务切换回稳态模板',
  });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.registry.activeVersionId, activeV1.id);
  assert.equal(rolledBack.registry.auditLog.at(-1).action, 'rollback');
});
