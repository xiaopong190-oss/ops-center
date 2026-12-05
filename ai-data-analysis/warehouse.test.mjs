import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FORMULA_VERSION,
  UNASSIGNED_WAREHOUSE_ID,
  buildWarehouseFacts,
  summarizeWarehouse,
  upsertFeeEntries,
  computeDaysOfSupply,
  computeStorageFeeRatio,
  getLatestCompleteMonth,
  recentWarehouseMonths,
} from './warehouse-model.mjs';

test('仓库统计保留含本月在内的六个自然月，跨年时继续滚动', () => {
  assert.deepEqual(recentWarehouseMonths('2026-12-03'),
    ['2026-12','2026-11','2026-10','2026-09','2026-08','2026-07']);
  assert.deepEqual(recentWarehouseMonths('2027-01-01'),
    ['2027-01','2026-12','2026-11','2026-10','2026-09','2026-08']);
});

import {
  MAX_LLM_INPUT_CHARS,
  DEFAULT_STRATEGY_VERSIONS,
  buildWarehouseAiPayload,
  requestWarehouseAiAnalysis,
  verifyWarehouseRecommendations,
  createFeedbackRecord,
  recordFeedbackDecision,
  evaluateRecommendationOutcome,
  proposeStrategyImprovement,
  replayStrategyOnHoldout,
  createStrategyRegistry,
} from './warehouse-ai.mjs';

test('buildWarehouseFacts preserves existing stores/products/orders and is deterministic', () => {
  const inputWorkspace = {
    asOf: '2026-11-18',
    stores: [
      { sid: 'S-100', name: '美亚主店', site: 'US', currency: 'USD', timezone: 'America/Los_Angeles' },
    ],
    products: [
      { sid: 'S-100', sku: 'SKU-ALPHA', asin: 'B0TEST0001', title: '测试商品A', site: 'US', currency: 'USD', unitVolumeCuft: 0.5 },
    ],
  };

  const facts1 = buildWarehouseFacts(inputWorkspace);
  const facts2 = buildWarehouseFacts(inputWorkspace);

  assert.equal(facts1.stores[0].sid, 'S-100');
  assert.equal(facts1.products[0].sku, 'SKU-ALPHA');
  assert.equal(facts1.products[0].asin, 'B0TEST0001');
  assert.ok(facts1.inventorySnapshots.length > 0);
  assert.ok(facts1.feeEntries.length > 0);
  assert.ok(facts1.purchaseBatches.length > 0);
  assert.ok(facts1.returnEvents.length >= 0);
  assert.deepEqual(facts1.feeEntries, facts2.feeEntries);
  assert.equal(inputWorkspace.feeEntries, undefined, 'must not mutate input workspace');
});

test('upsertFeeEntries deduplicates and updates by sourceDetailId', () => {
  const initial = [
    { sourceDetailId: 'FEE-001', feeType: 'long_term_storage', period: '2026-10', amount: 120.5, currency: 'USD' },
    { sourceDetailId: 'FEE-002', feeType: 'regular_storage', period: '2026-10', amount: 40.0, currency: 'USD' },
  ];
  const resynced = [
    { sourceDetailId: 'FEE-001', feeType: 'long_term_storage', period: '2026-10', amount: 135.25, currency: 'USD' },
    { sourceDetailId: 'FEE-003', feeType: 'long_term_storage', period: '2026-10', amount: 22.0, currency: 'USD' },
  ];

  const merged = upsertFeeEntries(initial, resynced);
  assert.equal(merged.length, 3);
  assert.equal(merged.find((f) => f.sourceDetailId === 'FEE-001').amount, 135.25);
});

test('default period uses latest complete natural month and flags in-progress month cutoff', () => {
  assert.equal(getLatestCompleteMonth('2026-11-18', 'America/Los_Angeles'), '2026-10');
  assert.equal(getLatestCompleteMonth('2026-10-31', 'UTC'), '2026-10');

  const facts = buildWarehouseFacts({}, { asOf: '2026-11-18' });
  const defaultSummary = summarizeWarehouse(facts);
  assert.equal(defaultSummary.period.month, '2026-10');
  assert.equal(defaultSummary.period.isInProgress, false);

  const inProgressSummary = summarizeWarehouse(facts, { month: '2026-11' });
  assert.equal(inProgressSummary.period.month, '2026-11');
  assert.equal(inProgressSummary.period.isInProgress, true);
  assert.match(inProgressSummary.period.cutoffLabel, /^截至 2026-11-/);
});

test('unassigned warehouse orders map to UNASSIGNED without double-counting store sales', () => {
  const workspace = {
    asOf: '2026-11-15',
    stores: [{ sid: 'S1', name: 'US Store', site: 'US', currency: 'USD', timezone: 'UTC' }],
    products: [{ sid: 'S1', sku: 'K1', asin: 'B01', site: 'US', currency: 'USD', unitVolumeCuft: 0.4 }],
    warehouses: [{ warehouseId: 'WH1', name: 'ONT8', type: 'FBA', site: 'US', currency: 'USD' }],
    orders: [
      { orderId: 'O1', sid: 'S1', sku: 'K1', warehouseId: 'WH1', orderDate: '2026-10-10', status: 'shipped', quantity: 10, netSales: 500, currency: 'USD' },
      // Duplicate order line for same orderId+sku must be counted only once
      { orderId: 'O1', sid: 'S1', sku: 'K1', warehouseId: 'WH1', orderDate: '2026-10-10', status: 'shipped', quantity: 10, netSales: 500, currency: 'USD' },
      // Missing warehouseId goes to UNASSIGNED
      { orderId: 'O2', sid: 'S1', sku: 'K1', warehouseId: null, orderDate: '2026-10-12', status: 'shipped', quantity: 5, netSales: 250, currency: 'USD' },
      // Cancelled order excluded
      { orderId: 'O3', sid: 'S1', sku: 'K1', warehouseId: 'WH1', orderDate: '2026-10-14', status: 'cancelled', quantity: 8, netSales: 400, currency: 'USD' },
    ],
    inventorySnapshots: [
      { sid: 'S1', warehouseId: 'WH1', sku: 'K1', date: '2026-10-20', ageBucket: '0-90', availableQty: 90 },
      { sid: 'S1', warehouseId: 'WH1', sku: 'K1', date: '2026-10-30', ageBucket: '0-90', availableQty: 80 },
      { sid: 'S1', warehouseId: 'WH1', sku: 'K1', date: '2026-11-05', ageBucket: '0-90', availableQty: 50 },
    ],
    feeEntries: [
      { sourceDetailId: 'F-REG', feeType: 'regular_storage', period: '2026-10', sid: 'S1', warehouseId: 'WH1', sku: 'K1', amount: 30, currency: 'USD' },
      { sourceDetailId: 'F-LTSF', feeType: 'long_term_storage', period: '2026-10', sid: 'S1', warehouseId: 'WH1', sku: 'K1', ageBucket: '181-270', amount: 45, currency: 'USD' },
    ],
    returnEvents: [
      { returnId: 'R1', orderId: 'O1', sid: 'S1', sku: 'K1', warehouseId: 'WH1', qty: 2, refundAmount: 100, currency: 'USD', eventDate: '2026-10-18' },
    ],
  };

  const summary = summarizeWarehouse(workspace, { month: '2026-10' });
  assert.equal(summary.kpis.monthlySalesUnits, 15, '10 + 5 = 15 (no duplicate, no cancelled)');
  assert.equal(summary.kpis.unassignedSalesUnits, 5);
  assert.equal(summary.kpis.returnUnits, 2, 'returns tracked separately');
  assert.equal(summary.kpis.endingUnits, 80, 'takes latest valid snapshot <= 2026-10-31 (2026-10-30)');
  assert.equal(summary.kpis.latestSnapshotDate, '2026-10-30');
  assert.equal(summary.kpis.storageFeeRatio.pct, 10, '(30 + 45) / 750 = 10%');
  assert.equal(summary.kpis.storageFeeRatio.ltsfSharePct, 60, '45 / 75 = 60%');

  const unassignedOnly = summarizeWarehouse(workspace, { month: '2026-10', warehouseId: UNASSIGNED_WAREHOUSE_ID });
  assert.equal(unassignedOnly.kpis.monthlySalesUnits, 5);
});

test('storage fee ratio handles denominator <= 0, actual zero, and missing data distinctly', () => {
  const uncalc = computeStorageFeeRatio({ regularFee: 20, longTermFee: 10, netSales: 0, hasFeeData: true, hasSalesData: true });
  assert.equal(uncalc.status, 'not_calculable');
  assert.equal(uncalc.display, '不可计算');
  assert.equal(uncalc.ltsfSharePct, 33.33);

  const actualZero = computeStorageFeeRatio({ regularFee: 0, longTermFee: 0, netSales: 1000, hasFeeData: true, hasSalesData: true });
  assert.equal(actualZero.status, 'ok');
  assert.equal(actualZero.value, 0);
  assert.equal(actualZero.display, '0.00%');

  const missing = computeStorageFeeRatio({ regularFee: null, longTermFee: null, netSales: 1000, hasFeeData: false, hasSalesData: true });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.display, '待补');
});

test('days of supply distinguishes normal, zero sales 30d, new listing, and data missing', () => {
  const normal = computeDaysOfSupply({ availableUnits: 90, sales30d: 30, salesCoverageDays: 30, isNewListing: false });
  assert.equal(normal.status, 'ok');
  assert.equal(normal.days, 90);

  const noSales = computeDaysOfSupply({ availableUnits: 120, sales30d: 0, salesCoverageDays: 30, isNewListing: false });
  assert.equal(noSales.status, 'no_sales_30d');
  assert.equal(noSales.display, '近 30 天无销量');

  const newListing = computeDaysOfSupply({ availableUnits: 120, sales30d: 0, salesCoverageDays: 30, isNewListing: true });
  assert.equal(newListing.status, 'new_listing');
  assert.match(newListing.display, /新上架/);

  const missingData = computeDaysOfSupply({ availableUnits: 120, sales30d: 0, salesCoverageDays: 10, isNewListing: false });
  assert.equal(missingData.status, 'data_missing');
  assert.equal(missingData.display, '待补');
});

test('summarizeWarehouse produces missing next-period estimate for SKU lacking volume and provides homeHighlight', () => {
  const facts = buildWarehouseFacts({}, { asOf: '2026-11-18' });
  const summary = summarizeWarehouse(facts);

  assert.equal(summary.formulaVersion, FORMULA_VERSION);
  assert.ok(summary.homeHighlight);
  assert.equal(summary.homeHighlight.module, 'warehouse');
  assert.ok(typeof summary.homeHighlight.currentAmount === 'number');
  assert.match(summary.homeHighlight.deepLink, /^warehouse\.html\?/);

  // The demo SKU is newly listed in November; October predates its launch.
  const newSkuRow = summarizeWarehouse(facts, {month:'2026-11'}).skuRows.find((r) => r.sku === 'US-NEW-005');
  assert.ok(newSkuRow);
  assert.equal(newSkuRow.nextPeriodLtsfEstimate.status, 'missing');
  assert.equal(newSkuRow.nextPeriodLtsfEstimate.display, '待补');
  assert.ok(newSkuRow.nextPeriodLtsfEstimate.missingFields.includes('billing_volume'));
  assert.equal(newSkuRow.daysOfSupply.status, 'new_listing');
});

test('buildWarehouseAiPayload strictly enforces <= 8000 character budget even with 150 SKUs', () => {
  const products = Array.from({ length: 150 }, (_, i) => ({
    sid: 'S-BULK',
    sku: `BULK-SKU-${String(i + 1).padStart(4, '0')}`,
    asin: `B0BLK${String(i + 1).padStart(5, '0')}`,
    title: `大批量压力测试商品编号 ${i + 1} 含超长规格描述文本用于测试字符预算裁剪`,
    site: 'US',
    currency: 'USD',
    unitVolumeCuft: 0.65,
  }));
  const facts = buildWarehouseFacts({
    asOf: '2026-11-18',
    stores: [{ sid: 'S-BULK', name: '压力测试店', site: 'US', currency: 'USD', timezone: 'UTC' }],
    products,
  });
  const summary = summarizeWarehouse(facts);
  const payload = buildWarehouseAiPayload(summary);

  assert.ok(payload.charCount <= MAX_LLM_INPUT_CHARS, `charCount ${payload.charCount} must be <= ${MAX_LLM_INPUT_CHARS}`);
  assert.equal(payload.withinLimit, true);
  assert.ok(payload.sampleCount < payload.totalCount, 'should trim excess samples');
  assert.ok(payload.coveragePct > 0 && payload.coveragePct <= 100);
});

test('requestWarehouseAiAnalysis verifies citations, flags hallucinations, and falls back gracefully on HTTP failure', async () => {
  const summary = summarizeWarehouse(buildWarehouseFacts({}, { asOf: '2026-11-18' }));
  const topRow = summary.skuRows[0];
  const validMetricId = `SKU:${topRow.sid}:${topRow.warehouseId}:${topRow.sku}:LTSF`;

  // 1) Mock LLM returning 1 valid item and 1 hallucinated item
  const mockLlmFetch = async (url, init) => {
    assert.equal(url, '/api/llm/responses');
    const body = JSON.parse(init.body);
    assert.ok(body.input.length <= MAX_LLM_INPUT_CHARS);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'mock-llm-v1',
        text: JSON.stringify({
          recommendations: [
            {
              id: 'LLM-1',
              judgment: `${topRow.sku} 长期库存费高`,
              citedMetricIds: [validMetricId],
              citedNumbers: [{ metricId: validMetricId, value: topRow.longTermStorageFee }],
              scope: { sid: topRow.sid, warehouseId: topRow.warehouseId, sku: topRow.sku },
              action: '清理271天+库存或调拨至3PL仓',
              expectedEffect: { summary: '下期减少费用', avoidableFeeLow: 100, avoidableFeeHigh: 200, currency: topRow.currency },
              reviewDate: '2026-11-30',
              uncertainty: '受促销转化率影响',
            },
            {
              id: 'LLM-2',
              judgment: '虚构指标测试',
              citedMetricIds: ['NON_EXISTENT_METRIC'],
              citedNumbers: [{ metricId: validMetricId, value: 9999999 }],
              scope: {},
              action: '无范围动作',
              expectedEffect: { summary: '未知' },
              reviewDate: 'invalid-date',
              uncertainty: '',
            },
          ],
        }),
      }),
    };
  };

  const okRes = await requestWarehouseAiAnalysis(summary, { fetchImpl: mockLlmFetch });
  assert.equal(okRes.status, 'ok');
  assert.equal(okRes.model, 'mock-llm-v1');
  assert.equal(okRes.verificationSummary.verifiedCount, 1);
  assert.equal(okRes.verificationSummary.pendingVerificationCount, 1);
  assert.equal(okRes.recommendations[0].verificationStatus, 'verified');
  assert.equal(okRes.recommendations[1].verificationStatus, 'pending_verification');
  assert.ok(okRes.recommendations[1].verificationIssues.length >= 3);

  // 2) Mock LLM unavailable (503) -> graceful deterministic fallback
  const failingFetch = async () => ({ ok: false, status: 503 });
  const fbRes = await requestWarehouseAiAnalysis(summary, { fetchImpl: failingFetch });
  assert.equal(fbRes.status, 'fallback');
  assert.equal(fbRes.fallbackUsed, true);
  assert.ok(fbRes.recommendations.length > 0);
  assert.equal(fbRes.verificationSummary.citationErrorRate, 0);
});

test('feedback loop review enforces stockout guard and non-evaluable states', () => {
  const facts = buildWarehouseFacts({}, { asOf: '2026-11-18' });
  const baseSummary = summarizeWarehouse(facts, { month: '2026-10' });
  const topRow = baseSummary.skuRows[0];

  const rec = {
    id: 'REC-GUARD',
    scope: { sid: topRow.sid, warehouseId: topRow.warehouseId, sku: topRow.sku },
    action: '适度促销消化高库龄库存，保留安全库存',
    expectedEffect: { avoidableFeeLow: 50, avoidableFeeHigh: 150, currency: topRow.currency },
    reviewDate: '2026-11-30',
    verificationStatus: 'verified',
  };

  const fb = createFeedbackRecord(rec, baseSummary, { owner: '张仓管', observationDays: 30 });

  // Not executed yet
  const notExec = evaluateRecommendationOutcome(fb, baseSummary);
  assert.equal(notExec.status, 'not_executed');

  // Executed, but observation period not finished
  const execFb = recordFeedbackDecision(fb, { decision: 'executed', executedAt: '2026-11-01', owner: '张仓管' });
  const tooEarly = evaluateRecommendationOutcome(execFb, baseSummary, { evaluatedAt: '2026-11-15' });
  assert.equal(tooEarly.status, 'observation_incomplete');

  // Next month snapshot where LTSF dropped heavily, BUT stockoutDays = 12 (> threshold 3)
  const fakeNextSummary = {
    ...baseSummary,
    period: { ...baseSummary.period, month: '2026-11', cutoffDate: '2026-11-30' },
    skuRows: baseSummary.skuRows.map((r) =>
      r.rowKey === topRow.rowKey
        ? { ...r, longTermStorageFee: Math.max(0, r.longTermStorageFee - 200), availableUnits: 0 }
        : r
    ),
  };

  const stockoutOutcome = evaluateRecommendationOutcome(execFb, fakeNextSummary, {
    evaluatedAt: '2026-12-05',
    stockoutDays: 12,
    maxStockoutDays: 3,
  });
  assert.equal(stockoutOutcome.status, 'adverse_stockout');
  assert.match(stockoutOutcome.label, /缺货/);

  // Same LTSF drop with 0 stockout days -> success
  const healthyOutcome = evaluateRecommendationOutcome(execFb, fakeNextSummary, {
    evaluatedAt: '2026-12-05',
    stockoutDays: 0,
    maxStockoutDays: 3,
  });
  assert.equal(healthyOutcome.status, 'success');
});

test('strategy improvement, historical holdout replay, owner-confirmed activation, and rollback work end-to-end', () => {
  const facts = buildWarehouseFacts({}, { asOf: '2026-11-18' });
  const registry = createStrategyRegistry(DEFAULT_STRATEGY_VERSIONS);
  const current = registry.getActive();

  const reviewedCases = [
    { verificationStatus: 'verified', outcome: { status: 'adverse_stockout', predictionError: 0.25 } },
  ];
  const candidate = proposeStrategyImprovement(reviewedCases, current);
  assert.equal(candidate.status, 'candidate');
  assert.notEqual(candidate.versionId, current.versionId);

  const holdoutPairs = [
    {
      baselineSummary: summarizeWarehouse(facts, { month: '2026-07' }),
      nextMonthSummary: summarizeWarehouse(facts, { month: '2026-08' }),
    },
    {
      baselineSummary: summarizeWarehouse(facts, { month: '2026-08' }),
      nextMonthSummary: summarizeWarehouse(facts, { month: '2026-09' }),
    },
  ];

  const replay = replayStrategyOnHoldout({
    holdoutPairs,
    currentStrategy: current,
    candidateStrategy: candidate,
  });
  assert.equal(replay.passed, true);
  assert.equal(replay.requiresOwnerConfirmation, true);

  // Must reject activation without owner confirmation
  assert.throws(() => registry.activateCandidate(candidate, replay, { confirmedBy: '' }));

  // Activate with owner confirmation
  const activated = registry.activateCandidate(candidate, replay, { confirmedBy: '李总监' });
  assert.equal(registry.getActive().versionId, activated.versionId);
  assert.equal(registry.getChangeLog().length, 1);

  // Rollback to v1.0
  registry.rollbackTo(current.versionId, { confirmedBy: '李总监', reason: '回归观察' });
  assert.equal(registry.getActive().versionId, current.versionId);
  assert.equal(registry.getChangeLog().length, 2);
});

import {buildFeeReview,compareRecoveries} from './warehouse-ai.mjs';
import {summarize as ledger} from './finance-ledger.mjs';
import {connections} from './shared/connections.mjs';

test('费用按账单币种归因，利润覆盖同 ASIN 全部 SKU，最近七天跨月去重',()=>{
  const stores=[{sid:'1',timezone:'America/Los_Angeles'}];
  const products=['A','B'].map(sku=>({sid:'1',sku,asin:'ONE',currency:'USD'}));
  const bill={sid:'1',sku:'A',sourceDetailId:'F',amount:12,period:'2026-10',feeType:'long_term_storage',currency:'USD'};
  const order={sid:'1',sku:'B',orderId:'1',lineId:'1',orderDate:'2026-10-31',quantity:3};
  const facts={stores,products,dataAsOf:'2026-11-06',orderCoverage:{from:'2026-10-01',to:'2026-11-06'},
    feeEntries:[bill,bill],orders:[order,order,{...order,orderId:'2',orderDate:'2026-10-30'},{...order,orderId:'3',status:'cancelled'}],
    inventorySnapshots:products.map(p=>({...p,date:'2026-11-06',warehouseId:'W',availableQty:3}))};
  const summary={filters:{sid:'ALL'},period:{month:'2026-10'}};
  const finance={lines:products.map(p=>({...p,month:'2026-10',sales:20,purchase:5,missing:[]}))};
  const review=()=>buildFeeReview(facts,summary,finance,ledger)[0];
  const r=review();
  assert.deepEqual([r.profit,r.fee,r.stock,r.sold,r.days,r.share],[30,12,6,3,14,1]);
  facts.orders=[];assert.equal(review().sold,0);assert.equal(review().days,null);
  facts.orderCoverage.from='2026-11-01';assert.equal(review().sold,null);
  facts.inventorySnapshots.pop();assert.equal(review().stock,null);
});

test('未来回收比较允许三种方案获胜，缺少资格或报价时保留待核',()=>{
  const row={stock:30,days:60}, a={net:10,outletNet:5,outletDays:10,monthly:5,disposal:1,eligible:'yes'};
  assert.deepEqual(compareRecoveries(row,a).best,['维持当前售价']);
  assert.deepEqual(compareRecoveries(row,{...a,net:1}).best,['Outlet']);
  assert.deepEqual(compareRecoveries(row,{...a,net:-3,outletNet:-2}).best,['弃置']);
  assert.deepEqual(compareRecoveries(row,{...a,eligible:''}).best,[]);
  assert.deepEqual(compareRecoveries(row,{...a,disposal:null}).best,[]);
});

test('Amazon 研究强制检索并核验官方引用，普通模型请求沿用原协议',async()=>{
  let url='https://sell.amazon.com/blog/fba-inventory', request;
  const provider=connections({OPENAI_API_KEY:'fixture-key',OPENAI_MODEL:'fixture-model'}, {fetchImpl:async(_,options)=>{
    request=JSON.parse(options.body);
    return Response.json({status:'completed',output:[{type:'web_search_call',status:'completed'},
      {type:'message',content:[{type:'output_text',text:'研究结果',annotations:[{type:'url_citation',url,title:'官方说明'}]}]}]});
  }});
  assert.equal((await provider.generate('研究','warehouse-amazon')).sources[0].url,url);
  assert.equal(request.tool_choice,'required');
  assert.ok(request.tools[0].filters.allowed_domains.includes('sell.amazon.com'));
  url='https://example.com';await assert.rejects(provider.generate('研究','warehouse-amazon'),/citation/);
  assert.equal((await provider.generate('普通请求')).sources,undefined);assert.equal(request.tools,undefined);
});

import {storageProfitTarget,storageMarginMetrics} from './warehouse-model.mjs';
test('仓储利润桥接区分 GMV、退款、仓储致亏及原有亏损',()=>{
  const line={sales:100,refund:20,purchase:50,storage:15,agedStorage:20,units:5,currency:'USD'};
  const report=storageMarginMetrics([line],ledger,30);
  assert.equal(report.ledger.sales,100);
  assert.equal(report.ledger.netSales,80);
  assert.equal(report.before,30);
  assert.equal(report.ledger.profit,-5);
  assert.equal(report.judgment,'仓储费导致亏损');
  assert.equal(report.target.units,6);
  assert.equal(storageMarginMetrics([{...line,purchase:81}],ledger,30).judgment,'仓储前已亏损');
  assert.equal(storageMarginMetrics([{...line,agedStorage:15}],ledger,30).judgment,'仓储费耗尽利润');
});
test('严格转盈销量排除恰好持平，单位贡献非正及无销量不可推算',()=>{
  assert.equal(storageProfitTarget(3,10,0.9,31).units,4);
  assert.equal(storageProfitTarget(0,4,10,31),null);
  assert.equal(storageProfitTarget(30,0,10,31),null);
  assert.equal(storageProfitTarget(20,4,0,31).units,1);
});

import {sortInventoryRows} from './warehouse-model.mjs';
test('库龄明细按原始数字、自然文本和日期多列稳定排序，空值始终在末尾',()=>{
  const rows=[{id:'A10',n:20,date:'2026-10-25'},{id:'A2',n:20,date:'2026-10-31'},
    {id:'A3',n:2,date:'2026-09-30'},{id:'A4',n:null,date:''}];
  const ids=(...levels)=>sortInventoryRows(rows,levels).map(r=>r.id);
  assert.deepEqual(ids({key:'n',descending:true},{key:'id',descending:false}),['A2','A10','A3','A4']);
  assert.deepEqual(ids({key:'n',descending:false}),['A3','A10','A2','A4']);
  assert.deepEqual(ids({key:'date',descending:true}),['A2','A10','A3','A4']);
  assert.deepEqual(ids(),rows.map(r=>r.id));
});

import {buildReturnOrders} from './warehouse-model.mjs';
test('整单退款只扣一次，关联跨月退货成本并按币种隔离',()=>{
  const line={sid:'1',orderId:'A',sku:'X',date:'2026-10-31',orderCurrency:'USD',quantity:1,
    sales:30,purchase:-8,firstLeg:-1,fba:-3,commission:-2,refundTotal:40,refundDate:'2026-11-04'};
  const event={sid:'1',orderId:'A',returnId:'R1',eventDate:'2026-11-02',sku:'X',qty:1,currency:'USD',
    refundAmount:40,processingFee:3,writeOff:0,recoveryValue:2};
  const ws={rows:[{...line,itemId:'1'},{...line,itemId:'2'},{...line,itemId:'2'},{...line,orderId:'B',status:'cancelled'}],
    warehouse:{dataAsOf:'2026-11-05',stores:[],returnEvents:[event,event]},fees:{'1:A':{currency:'USD',amount:2}}};
  const [o]=buildReturnOrders(ws);assert.equal(buildReturnOrders(ws).length,1);
  assert.deepEqual([o.units,o.sales,o.before,o.refund,o.returnUnits,o.returnCost,o.profit,o.loss],[2,60,30,40,1,1,-11,11]);
  assert.equal(o.events[0].date,'2026-11-02');assert.equal(o.orderDate,'2026-10-31');
  ws.fees['1:A'].currency='GBP';assert.equal(buildReturnOrders(ws)[0].profit,null);
  ws.fees={};delete event.processingFee;assert.equal(buildReturnOrders(ws)[0].loss,null);
});
test('无实物退货也可退款；缺少订单的退货保留单号和缺项',()=>{
  const line={sid:'1',orderId:'A',date:'2026-10-01',quantity:2,sales:50,purchase:-25,firstLeg:-1,fba:-4,commission:-5,refundTotal:25,orderCurrency:'USD'};
  const ws={warehouse:{stores:[],dataAsOf:'2026-11-05',returnEvents:[{sid:'1',orderId:'B',returnId:'B1',eventDate:'2026-11-03',qty:1,currency:'USD'}]},rows:[line]};
  const [a,b]=buildReturnOrders(ws);
  assert.deepEqual([a.category,a.unitPrice,a.profit,a.loss],['仅退款',25,-10,10]);
  assert.equal(b.orderId,'B');assert.equal(b.profit,null);assert.equal(b.returnUnits,1);
  line.refundTotal=null;assert.equal(buildReturnOrders(ws)[0].profit,null);
});

import {fastSellerCoverage} from './warehouse-model.mjs';
test('畅销筛选以单数去重，库存预测按件数，30天和60天属于下一档',()=>{
  const end='2026-11-14';
  const orders=Array.from({length:22},(_,i)=>({sid:'1',sku:'X',orderId:String(i),lineId:'L',quantity:2,orderDate:end}));
  const snap={sid:'1',sku:'X',warehouseId:'W',date:end,availableQty:200};
  const facts={dataAsOf:end,stores:[],products:[],orders:[...orders,orders[0],{...orders[0],lineId:'L2',quantity:5},
    {...orders[0],orderId:'void',status:'cancelled'}],orderCoverage:{from:'2026-11-01',to:end},inventorySnapshots:[snap]};
  const read=()=>fastSellerCoverage(facts).rows[0];
  assert.deepEqual([read().orders7,read().units7,read().orders14,read().priority],[22,49,22,'P0']);
  snap.availableQty=210;assert.equal(read().priority,'P1');
  snap.availableQty=420;assert.equal(read().priority,'P2');
  snap.date='2026-11-13';assert.equal(read().priority,'待核');
  facts.orders=orders.slice(0,21);assert.equal(read(),undefined);
});
test('14天独立达标；覆盖不足不外推，近期变慢仍按较短窗口预警',()=>{
  const end='2026-11-14',facts={dataAsOf:end,orderCoverage:{from:'2026-11-01',to:end},stores:[],products:[],
    orders:Array.from({length:43},(_,i)=>({sid:'1',sku:'A',orderId:String(i),quantity:1,orderDate:'2026-11-03'})),
    inventorySnapshots:[{sid:'1',sku:'A',warehouseId:'W',date:end,availableQty:0}]};
  const row=fastSellerCoverage(facts).rows[0];assert.equal(row.days7,null);assert.equal(row.days14,0);assert.equal(row.priority,'P0');
  facts.orderCoverage.from='2026-11-06';assert.equal(fastSellerCoverage(facts).rows.length,0);
  facts.orders.forEach(o=>o.orderDate=end);assert.equal(fastSellerCoverage(facts).rows[0].orders14,null);
});

import {warehouseProductMatch} from './warehouse-model.mjs';
test('跨视图按店铺及 SKU 关联 ASIN 和品名，支持部分匹配、空输入及原始 SKU',()=>{
  const products=[{sid:'1',sku:'A',asin:'B0123',title:'Blue mug'},{sid:'2',sku:'A',asin:'XX',title:'Red mug'}];
  for(const query of [' B01 ','BLuE']) {
    const matches=warehouseProductMatch(products,query);
    assert.equal(matches({sid:1,sku:'A'}),true);
    assert.equal(matches({sid:'2',sku:'A'}),false);
  }
  assert.equal(warehouseProductMatch(products,'raw')({sid:3,sku:'RAW-1'}),true);
  assert.equal(warehouseProductMatch(products,' ')({}),true);
});
