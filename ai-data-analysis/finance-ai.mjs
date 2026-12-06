/**
 * Finance AI Analysis, Verification, Review & Strategy Replay Engine
 * Implements the 5-step closed loop:
 *   1. Deterministic metric snapshot with IDs, formulaVersion, refs, missing fields
 *   2. Same-origin POST /api/llm/responses within 8000-char input budget
 *   3. Line-by-line citation & numeric verification (unverified -> 待核验, raw preserved)
 *   4. Advice lifecycle, due review vs actuals, 4-way contribution variance decomposition
 *   5. Strategy candidate proposal, held-out historical replay, controlled activation & rollback
 */

import {financeReviewModelFacts} from './finance-reconciliation.mjs';

export const MAX_LLM_INPUT_CHARS = 8000;
export const AI_FORMULA_VERSION = 'finance-ai-v1.0.0';
export const STORAGE_KEY = 'finance_ai_closed_loop_v1';

export const DEFAULT_STRATEGY_VERSION = {
  id: 'fin-strategy-v1',
  version: '1.0.0',
  label: '默认利润偏差归因策略',
  createdAt: '2026-01-01T00:00:00Z',
  promptDirectives: [
    '仅引用快照中存在的指标 ID 与精确数字，严禁编造指标或数值。',
    '按原始凭证支持的金额解释已发生的利润变化。调价、销量和成本优化属于未来建议，须明确假设。',
    '每条建议必须写明：判断、引用指标 ID、适用范围、建议动作、所需销量、预期效果区间、适用假设、风险与不确定性、复盘日期。',
    '若单件贡献 ≤ 0，必须明确提示当前条件下增加销量无法覆盖固定成本，须先改善单件经济性。',
  ],
  rankingWeights: {
    profitDragWeight: 0.45,
    returnImpactWeight: 0.25,
    costShareWeight: 0.2,
    missingPenalty: 0.1,
  },
  status: 'active',
};

function toNum(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round(v, d = 2) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round((v + Number.EPSILON) * f) / f || 0;
}

function hasMissing(missingList, keyword) {
  if (!Array.isArray(missingList)) return false;
  const key = String(keyword).toLowerCase();
  return missingList.some((m) => String(m).toLowerCase().includes(key));
}

const evidenceFees = new Set(['purchase','head','fulfillment','platform','storage','agedStorage','ads','returns','other','refund']);
const feeMetricCodes = Object.fromEntries([...evidenceFees].map(fee=>[`FIN.COST.${fee.toUpperCase()}`,[fee]]));
feeMetricCodes['FIN.COST.FREIGHT']=['head','fulfillment'];
feeMetricCodes['FIN.COST.STORAGE_TOTAL']=['storage','agedStorage'];
feeMetricCodes['FIN.COST.AGED_STORAGE']=['agedStorage'];
const evidenceIssue = 'ASIN 费用凭据缺失，或适用 ASIN、费用科目、引用金额与快照不符';

function buildCostEvidence(lines) {
  const products = new Map();
  for (const line of lines) {
    if (!line.sid || !/^[A-Z0-9]{10}$/.test(line.asin || '')) continue;
    const sid = String(line.sid);
    const key = JSON.stringify([sid,line.asin]);
    if (!products.has(key)) products.set(key,{sid,asin:line.asin,fees:{},unlinked:new Set()});
    const product = products.get(key);
    const refunds = (line.incomeSources || []).filter(row=>row.type==='refund');
    for (const row of [...(line.costSources || []),...refunds]) {
      if (!evidenceFees.has(row.type) || row.asin && row.asin!==line.asin || !Number.isFinite(row.amount)) continue;
      if (!row.order && !(row.sourceKind && row.sourceId)) product.unlinked.add(row.type);
      product.fees[row.type] = (product.fees[row.type] || 0) + (row.type==='refund' ? -row.amount : row.amount);
    }
  }
  return [...products.values()].map(({sid,asin,fees,unlinked})=>{
    const known = Object.entries(fees).filter(([fee,value])=>!unlinked.has(fee) && value!==0);
    return {sid,asin,fees:Object.fromEntries(known.map(([fee,value])=>[fee,round(value,4)])),
      impact:known.reduce((total,[,value])=>total+Math.abs(value),0)};
  }).filter(row=>row.impact>0).sort((a,b)=>b.impact-a.impact).map(({sid,asin,fees},index)=>({id:`A${index+1}`,sid,asin,fees}));
}

/**
 * Step 1: Build deterministic metric snapshot before calling any LLM.
 */
export function buildAnalysisSnapshot({
  scope = {},
  summary = null,
  lines = [],
  skuRows = [],
  scenarioBundle = null,
  alertCounts = null,
  review = null,
  asOf = '',
  snapshotId = '',
  formulaVersion = AI_FORMULA_VERSION,
} = {}) {
  const currency = scope.currency || '';
  const safeSummary = summary || {
    sales: 0,
    netSales: 0,
    contribution: 0,
    profit: 0,
    costTotal: 0,
    units: 0,
    returnUnits: 0,
    returnRate: 0,
    cashPurchase: 0,
    cashFreight: 0,
    inventoryValue: null,
    costs: {
      purchase: 0,
      freight: 0,
      storage: 0,
      agedStorage: 0,
      platform: 0,
      ads: 0,
      returns: 0,
      other: 0,
    },
    provisional: true,
    missing: ['summary'],
  };

  const costs = safeSummary.costs || {};
  const storageTotal = (toNum(costs.storage, 0) || 0) + (toNum(costs.agedStorage, 0) || 0);
  const refsSet = new Set();
  const missingSet = new Set(Array.isArray(safeSummary.missing) ? safeSummary.missing : []);

  for (const line of lines || []) {
    if (Array.isArray(line?.refs)) {
      for (const r of line.refs) refsSet.add(String(r));
    }
    if (Array.isArray(line?.missing)) {
      for (const m of line.missing) missingSet.add(String(m));
    }
  }

  const allRefs = [...refsSet];
  const missingFields = [...missingSet];
  const invMissing =
    safeSummary.inventoryValue === null ||
    safeSummary.inventoryValue === undefined ||
    hasMissing(missingFields, 'inventory');

  const baseScenario = Array.isArray(scenarioBundle)
    ? scenarioBundle.find((s) => s.id === 'baseline') || scenarioBundle[0]
    : scenarioBundle;

  const metrics = {};
  const addMetric = (id, label, value, unit = currency, extra = {}) => {
    metrics[id] = {
      id,
      label,
      value: value === null || value === undefined ? null : round(value, extra.decimals ?? 4),
      unit,
      currency,
      provisional: Boolean(extra.provisional ?? safeSummary.provisional),
      missing: Boolean(extra.missing ?? (value === null || value === undefined)),
      refs: extra.refs || allRefs.slice(0, 12),
    };
  };

  for (const [priority,count] of Object.entries(alertCounts || {})) {
    addMetric('FIN.ALERT.'+priority,priority+' 异常数',count,'条',{decimals:0,provisional:false});
  }

  addMetric('FIN.SALES', '退款前销售额', toNum(safeSummary.sales, 0));
  addMetric('FIN.NET_SALES', '净销售额', toNum(safeSummary.netSales, 0));
  addMetric('FIN.CONTRIBUTION', '贡献利润', toNum(safeSummary.contribution, 0));
  addMetric('FIN.PROFIT', '期间经营利润', toNum(safeSummary.profit, 0));
  addMetric('FIN.COST_TOTAL', '总成本', toNum(safeSummary.costTotal, 0));
  addMetric('FIN.UNITS', '售出件数', toNum(safeSummary.units, 0), '件', { decimals: 0 });
  addMetric('FIN.RETURN_UNITS', '退货件数', toNum(safeSummary.returnUnits, null), '件', {
    decimals: 0,
  });
  addMetric('FIN.RETURN_RATE', '退货率', toNum(safeSummary.returnRate, null), 'ratio', {
    decimals: 4,
  });
  addMetric('FIN.CASH_PURCHASE', '期间采购实付', toNum(safeSummary.cashPurchase, null));
  addMetric('FIN.CASH_FREIGHT', '期间物流实付', toNum(safeSummary.cashFreight, null));
  addMetric(
    'FIN.INVENTORY_VALUE',
    '期末存货账面成本',
    invMissing ? null : toNum(safeSummary.inventoryValue, 0),
    currency,
    { missing: invMissing },
  );

  addMetric('FIN.COST.PURCHASE', '采购成本(COGS)', toNum(costs.purchase, 0));
  addMetric('FIN.COST.FREIGHT', '物流履约费', toNum(costs.freight, 0));
  addMetric('FIN.COST.STORAGE_TOTAL', '仓储及长期库存费合计', storageTotal);
  addMetric('FIN.COST.STORAGE', '常规仓储费', toNum(costs.storage, 0));
  addMetric('FIN.COST.AGED_STORAGE', '长期库存费', toNum(costs.agedStorage, 0));
  addMetric('FIN.COST.PLATFORM', '平台费', toNum(costs.platform, 0));
  addMetric('FIN.COST.ADS', '广告费', toNum(costs.ads, 0));
  addMetric('FIN.COST.RETURNS', '退货处理费', toNum(costs.returns, 0));
  addMetric('FIN.COST.OTHER', '其他费用', toNum(costs.other, 0));

  if (baseScenario) {
    addMetric(
      'FIN.UNIT_CONTRIBUTION',
      '单件贡献',
      toNum(baseScenario.volume?.unitContribution, null),
      currency,
      { decimals: 4 },
    );
    addMetric(
      'FIN.BE_UNITS',
      '保本销量',
      toNum(baseScenario.volume?.breakevenUnits, null),
      '件',
      { decimals: 0 },
    );
    addMetric(
      'FIN.FIRST_PROFIT_UNITS',
      '首次正盈利销量',
      toNum(baseScenario.volume?.firstProfitableUnits, null),
      '件',
      { decimals: 0 },
    );
    addMetric(
      'FIN.BE_PRICE',
      '保本售价',
      toNum(baseScenario.pricing?.breakevenPrice, null),
      currency,
      { decimals: 4 },
    );
    addMetric(
      'FIN.FIRST_PROFIT_PRICE',
      '首次正盈利售价',
      toNum(baseScenario.pricing?.firstProfitablePrice, null),
      currency,
      { decimals: 4 },
    );
  }

  // Rank anomaly samples by absolute profit/cost impact
  const normalizedRows = (skuRows || []).map((row) => {
    const profit = toNum(row.profit, 0) || 0;
    const costTotal = toNum(row.costTotal, 0) || 0;
    const netSales = toNum(row.netSales, 0) || 0;
    const returnRate = toNum(row.returnRate, 0) || 0;
    const impactScore =
      (profit < 0 ? Math.abs(profit) * 2 : 0) +
      costTotal * 0.2 +
      netSales * returnRate * 1.5;
    const metricId = `SKU.${row.sid || 'ALL'}.${row.sku || 'UNALLOCATED'}.PROFIT`;
    addMetric(metricId, `${row.sku} 经营利润`, profit, row.currency || currency, {
      provisional: Boolean(row.provisional),
      refs: row.refs || [],
    });
    return {
      metricId,
      sid: row.sid || '',
      sku: row.sku || '',
      asin: row.asin || '',
      currency: row.currency || currency,
      units: toNum(row.units, 0) || 0,
      netSales: round(netSales, 2),
      profit: round(profit, 2),
      costTotal: round(costTotal, 2),
      returnRate: round(returnRate, 4),
      provisional: Boolean(row.provisional),
      missing: Array.isArray(row.missing) ? row.missing : [],
      impactScore: round(impactScore, 2),
    };
  });

  normalizedRows.sort((a, b) => b.impactScore - a.impactScore);

  const totalCount = normalizedRows.length;
  const totalAbsImpact = normalizedRows.reduce(
    (s, r) => s + Math.abs(r.profit || 0) + Math.abs(r.costTotal || 0),
    0,
  );

  return {
    snapshotId: snapshotId || `fin-snap-${Date.now()}`,
    formulaVersion,
    asOf: asOf || '',
    scope: {
      month: scope.month || 'ALL',
      sid: scope.sid || 'ALL',
      currency,
      sku: scope.sku || 'ALL',
      ...(scope.asin ? {asin: scope.asin} : {}),
    },
    provisional: Boolean(safeSummary.provisional || missingFields.length > 0),
    missingFields,
    sourceRefs: allRefs,
    metrics,
    costEvidence: buildCostEvidence(lines || []),
    review,
    reviewFacts: review ? financeReviewModelFacts(review.comparison,review.costGaps) : undefined,
    anomalySamples: normalizedRows,
    unitContributionViable: baseScenario ? Boolean(baseScenario.volume?.viable) : true,
    unitContributionWarning: baseScenario?.volume?.warning || null,
    sampleStats: {
      totalCount,
      sampleCount: totalCount,
      coverageRate: totalCount > 0 ? 1 : 0,
      totalAbsImpact: round(totalAbsImpact, 2),
    },
  };
}

/**
 * Step 2a: Build JSON payload for POST /api/llm/responses strictly <= 8000 chars.
 * When oversized, trims lower-impact anomaly samples first while preserving
 * overall totals, sampleCount, totalCount, and coverageRate.
 */
function requiredFinanceAttribution(facts,currency) {
  if (!facts) return null;
  const {pendingCosts} = facts;
  const money = value=>currency==='USD' ? (value<0?'-':'')+'$'+Math.abs(value).toFixed(2) : value.toFixed(2)+' '+currency;
  const costStatus = fee=>pendingCosts[fee].zero+' 项零值、'+pendingCosts[fee].missing+' 项缺金额';
  const costs = '采购待核 '+costStatus('purchase')+'。头程待核 '+costStatus('head')+'。';
  if (!facts.before) {
    return {summary:'当前范围缺少可比历史快照，历史变动原因待核。'+costs,
      attribution:{basis:'no_baseline',pendingCosts}};
  }
  const {profitDelta,backfill,backfillOrders,backfillOther,backfillEvidence,bookingByAccount,unattributed,reconciled} = facts;
  const otherVerified = round(reconciled-backfill,6);
  const evidenceCount = backfillOrders+' 笔补账订单'+(backfillOther ? '及 '+backfillOther+' 张其他补账凭证' : '');
  return {
    summary:'按原始凭证核验，经营利润由 '+money(facts.before.profit)+' 变为 '+money(facts.after.profit)+'，变动 '+money(profitDelta)+'。'+
      evidenceCount+'对利润的影响为 '+money(backfill)+'，其他已核对凭证变动 '+money(otherVerified)+'，待核差额 '+money(unattributed)+'。'+costs,
    attribution:{basis:'source_vouchers',profitDelta,backfill,backfillOrders,backfillOther,backfillEvidence,
      bookingByAccount,otherVerified,unattributed,pendingCosts},
  };
}

export function buildLlmPayload(
  snapshot,
  strategy = DEFAULT_STRATEGY_VERSION,
  { maxChars = MAX_LLM_INPUT_CHARS, extraContext = '', repair, repairAttribution = false, requireEvidence = false } = {},
) {
  const budget = Math.max(1200, Math.min(MAX_LLM_INPUT_CHARS, toNum(maxChars, MAX_LLM_INPUT_CHARS)));
  const allSamples = Array.isArray(snapshot?.anomalySamples) ? snapshot.anomalySamples : [];
  const totalCount = allSamples.length;
  const totalImpact = allSamples.reduce((s, r) => s + (r.impactScore || 0), 0);

  const coreMetricIds = [
    'FIN.ALERT.P0', 'FIN.ALERT.P1', 'FIN.ALERT.P2',
    'FIN.SALES',
    'FIN.NET_SALES',
    'FIN.CONTRIBUTION',
    'FIN.PROFIT',
    'FIN.COST_TOTAL',
    'FIN.UNITS',
    'FIN.RETURN_UNITS',
    'FIN.RETURN_RATE',
    'FIN.CASH_PURCHASE',
    'FIN.CASH_FREIGHT',
    'FIN.INVENTORY_VALUE',
    'FIN.COST.PURCHASE',
    'FIN.COST.FREIGHT',
    'FIN.COST.STORAGE_TOTAL',
    'FIN.COST.STORAGE',
    'FIN.COST.AGED_STORAGE',
    'FIN.COST.PLATFORM',
    'FIN.COST.ADS',
    'FIN.COST.RETURNS',
    'FIN.COST.OTHER',
    'FIN.UNIT_CONTRIBUTION',
    'FIN.BE_UNITS',
    'FIN.FIRST_PROFIT_UNITS',
    'FIN.BE_PRICE',
    'FIN.FIRST_PROFIT_PRICE',
  ];

  const compactMetrics = {};
  for (const id of coreMetricIds) {
    if (snapshot?.metrics?.[id]) {
      const m = snapshot.metrics[id];
      compactMetrics[id] = m.missing ? '待补' : m.value;
    }
  }

  const citedIds = new Set((repair || []).map(item=>item.evidenceId).filter(Boolean));
  const costEvidence = (snapshot?.costEvidence || []).filter((item,index)=>index<8 || citedIds.has(item.id));
  const needsEvidence = requireEvidence && costEvidence.length;
  const reviewFacts = snapshot?.reviewFacts;
  const requiredAttribution = requiredFinanceAttribution(reviewFacts,snapshot?.scope?.currency || '');
  const outputSchemaHint =
    '返回JSON:{"summary":"总体诊断",'+(requiredAttribution?'"attribution":{},':'')+'"recommendations":[{"judgment":"判断","metricRefs":["FIN.PROFIT"],"citedValues":'+
    (requiredAttribution?'[{"id":"FIN.PROFIT","value":0}]':'{"FIN.PROFIT":0}')+',"scope":"适用店铺与SKU范围",'+
    (needsEvidence?'"evidence":{"id":"来源ID","fee":"费用字段","amount":0},"additionalEvidence":[],':'')+
    '"action":"可执行动作","requiredUnits":0,"expectedEffect":{"metricId":"FIN.CONTRIBUTION","baseline":0,"predictedMin":0,"predictedMax":0,"assumptions":["假设"],"risks":["风险"]},"reviewDate":"YYYY-MM-DD","uncertainty":"不确定性说明"}]}。预测上下限是与基线同口径的有限绝对数值，按数值从小到大，允许相等，负数也遵循同样规则。';
  const evidenceContract = needsEvidence ?
    '每条建议必须包括 evidence:{"id":"A1","fee":"purchase","amount":0}。三个字段取自同一 costEvidence 记录。scope 必须包含记录中的 ASIN，建议须针对该 ASIN 和费用，不能用店铺合计冒充单品数据。' : undefined;

  const reviewContract = requiredAttribution
    ? '返回一个纯 JSON 对象。逐字复制 requiredAttribution.summary 到顶层 summary，完整复制 requiredAttribution.attribution 到顶层 attribution。这两项是凭证核验结果，禁止改写、推断或另写历史归因。建议只写未来动作，调价和销售结构只能作为未来假设。采购和头程按 ASIN 核对，多项费用在 additionalEvidence 分别引用。'
    : undefined;
  const retryReview = repairAttribution
    ? '上一份历史归因与原始凭证不符或返回格式不合规。请重写完整 JSON，并逐字、逐值复制 requiredAttribution。预测范围应从小到大。'
    : undefined;
  const buildInputString = (sampleLimit, includeRefsCount) => {
    const picked = allSamples.slice(0, sampleLimit).map((s) => ({
      id: s.metricId,
      sid: s.sid,
      sku: s.sku,
      asin: s.asin,
      units: s.units,
      netSales: s.netSales,
      profit: s.profit,
      costTotal: s.costTotal,
      returnRate: s.returnRate,
      provisional: s.provisional,
    }));
    const pickedImpact = allSamples
      .slice(0, sampleLimit)
      .reduce((sum, r) => sum + (r.impactScore || 0), 0);
    const coverageRate =
      totalCount === 0
        ? 1
        : totalImpact > 0
          ? round(pickedImpact / totalImpact, 4)
          : round(picked.length / totalCount, 4);

    const packet = {
      task: '财务经营分析与利润偏差归因',
      strategyVersion: strategy?.id || DEFAULT_STRATEGY_VERSION.id,
      directives: (strategy?.promptDirectives || DEFAULT_STRATEGY_VERSION.promptDirectives),
      snapshotMeta: {
        snapshotId: snapshot?.snapshotId || '',
        formulaVersion: snapshot?.formulaVersion || AI_FORMULA_VERSION,
        asOf: snapshot?.asOf || '',
        scope: snapshot?.scope || {},
        provisional: Boolean(snapshot?.provisional),
        missingFields: snapshot?.missingFields || [],
        sourceRefsSample: (snapshot?.sourceRefs || []).slice(0, includeRefsCount).map((_, i) => 'REF-' + (i + 1)),
        totalSourceRefs: (snapshot?.sourceRefs || []).length,
      },
      totals: compactMetrics,
      unitEconomicsAlert: snapshot?.unitContributionWarning || null,
      sampleStats: {
        totalCount,
        sampleCount: picked.length,
        coverageRate,
      },
      anomalySamples: picked,
      costEvidence: costEvidence.length ? costEvidence : undefined,
      evidenceContract,
      reviewFacts,
      requiredAttribution,
      reviewContract,
      retryReview,
      repair: repair?.length ? {items:repair, rule:'仅重新生成 items 中的建议。为每项重新估计区间，不得仅对调旧数。保留该项的指标和已核实证据，每条回传对应的数字 repairSlot。'} : undefined,
      extraContext: extraContext ? String(extraContext).slice(0, 400) : undefined,
      outputContract: outputSchemaHint,
    };

    return {
      input: JSON.stringify(packet),
      sampleCount: picked.length,
      totalCount,
      coverageRate,
    };
  };

  let sampleLimit = allSamples.length;
  let refsLimit = 10;
  let built = buildInputString(sampleLimit, refsLimit);

  // Trim anomaly samples by contribution order until within 8000 chars
  while (built.input.length > budget && sampleLimit > 0) {
    sampleLimit = sampleLimit > 10 ? Math.floor(sampleLimit * 0.6) : sampleLimit - 1;
    built = buildInputString(sampleLimit, refsLimit);
  }

  while (built.input.length > budget && refsLimit > 0) {
    refsLimit = Math.max(0, refsLimit - 3);
    built = buildInputString(sampleLimit, refsLimit);
  }

  // Final hard guard preserving JSON validity if extraContext/directives were huge
  if (built.input.length > budget) {
    const minimal = {
      task: '财务经营分析',
      snapshotId: snapshot?.snapshotId || '',
      scope: snapshot?.scope || {},
      totals: compactMetrics,
      costEvidence: costEvidence.length ? costEvidence : undefined,
      evidenceContract,
      reviewFacts,
      requiredAttribution,
      reviewContract,
      retryReview,
      repair: repair?.length ? {items:repair, rule:'重新估计区间，每条回传对应的数字 repairSlot。'} : undefined,
      sampleStats: {
        totalCount,
        sampleCount: 0,
        coverageRate: totalCount === 0 ? 1 : 0,
      },
      unitEconomicsAlert: snapshot?.unitContributionWarning || null,
      outputContract: outputSchemaHint,
    };
    const minimalStr = JSON.stringify(minimal);
    const essential = {task:minimal.task,snapshotId:minimal.snapshotId.slice(0,120),requiredAttribution,reviewContract,retryReview,
      totals:Object.fromEntries(['FIN.PROFIT','FIN.NET_SALES'].filter(id=>Object.hasOwn(compactMetrics,id)).map(id=>[id,compactMetrics[id]])),
      outputContract:'按财务快照返回 JSON。预测区间为从小到大的有限数值。'};
    const essentialStr = JSON.stringify(essential);
    built = {
      input: minimalStr.length<=budget ? minimalStr : essentialStr.length<=budget ? essentialStr :
        JSON.stringify({task:minimal.task,requiredAttribution,reviewContract,outputContract:essential.outputContract}),
      sampleCount: 0,
      totalCount,
      coverageRate: totalCount === 0 ? 1 : 0,
    };
  }

  return {
    payload: { input: built.input, ...(requiredAttribution ? {format:'finance-attribution'} : {}) },
    meta: {
      charCount: built.input.length,
      maxChars: budget,
      truncated: built.sampleCount < totalCount,
      sampleCount: built.sampleCount,
      totalCount: built.totalCount,
      coverageRate: built.coverageRate,
    },
  };
}

/**
 * Step 2b: Call same-origin POST /api/llm/responses with timeout & graceful fallback.
 */
export async function requestFinanceAnalysis(snapshot, options = {}) {
  const first = await requestFinanceAnalysisOnce(snapshot, options);
  if (!first.ok || options.signal?.aborted) return first;
  if (first.verification.attribution?.verified===false) {
    options.onRegenerate?.(0,'attribution');
    const retry = await requestFinanceAnalysisOnce(snapshot,{...options,repairAttribution:true});
    if (options.signal?.aborted) return retry;
    const response = retry.ok ? retry : first;
    return {...response,attributionRepair:{
      verified:Boolean(retry.ok && retry.verification.attribution?.verified),
      rejectedRaw:retry.ok ? first.rawText : '',
      issues:first.verification.attribution.issues,
      error:retry.error,
    }};
  }
  if (options.regenerateInvalidRange === false) return first;
  const items = first.verification.items;
  const repair = items.flatMap((item,index)=>item.predictionRangeInvalid ? [{
    repairSlot:index+1,
    metricId: snapshot?.metrics?.[item.expectedEffect?.metricId] ? item.expectedEffect.metricId : undefined,
    evidenceId:item.costEvidence?.id,
    fee:item.costEvidence?.fee,
    action:item.action.slice(0,100),
  }] : []).slice(0,2);
  if (!repair.length) return first;

  options.onRegenerate?.(repair.length,'range');
  const retry = await requestFinanceAnalysisOnce(snapshot,{...options,repair});
  if (options.signal?.aborted) return retry;
  const replacements = new Map();
  if (retry.ok && retry.verification.attribution?.verified!==false) {
    for (const target of repair) {
      const matches=retry.verification.items.filter(item=>item.repairSlot===target.repairSlot);
      const item=matches[0];
      if (matches.length!==1 || !item.verified || target.metricId && item.expectedEffect.metricId!==target.metricId ||
          target.evidenceId && (item.costEvidence?.id!==target.evidenceId || item.costEvidence?.fee!==target.fee)) continue;
      replacements.set(target.repairSlot-1,{...item,id:items[target.repairSlot-1].id,regeneratedRange:true});
    }
  }
  const checkedItems=items.map((item,index)=>replacements.get(index) || item);
  return {...first,verification:{...first.verification,items:checkedItems,stats:recommendationStats(checkedItems)},
    rangeRepair:{attempted:repair.length,repaired:replacements.size,rawResponse:retry.rawText,
      error:retry.error || (retry.verification?.attribution?.verified===false ? '重生成的归因未通过凭证核验' : null)}};
}

async function requestFinanceAnalysisOnce(
  snapshot,
  {
    strategy = DEFAULT_STRATEGY_VERSION,
    endpoint = '/api/llm/responses',
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    timeoutMs = 75000,
    extraContext = '',
    repair,
    repairAttribution = false,
    requireEvidence = false,
    signal,
  } = {},
) {
  const { payload, meta } = buildLlmPayload(snapshot, strategy, { extraContext, repair, repairAttribution, requireEvidence });

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      status: 'degraded',
      error: '当前运行环境不可用 fetch，已保留确定性计算快照。',
      model: null,
      rawText: '',
      payloadMeta: meta,
      verification: null,
      deterministicAlert: snapshot?.unitContributionWarning || null,
    };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const requestSignal = signal && controller ? AbortSignal.any([signal, controller.signal]) : signal || controller?.signal;
  let timer = null;
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: requestSignal,
    });

    if (!response || !response.ok) {
      const statusCode = response?.status || 'NETWORK';
      return {
        ok: false,
        status: 'degraded',
        error: `AI 服务暂不可用（HTTP ${statusCode}），确定性财务指标与盈亏平衡测算仍可正常使用。`,
        model: null,
        rawText: '',
        payloadMeta: meta,
        verification: null,
        deterministicAlert: snapshot?.unitContributionWarning || null,
      };
    }

    const data = await response.json();
    const rawText = typeof data?.text === 'string' ? data.text : JSON.stringify(data ?? {});
    const model = data?.model || 'unknown';
    const verification = parseAndVerifyAiResponse(rawText, snapshot, { requireEvidence });

    return {
      ok: true,
      status: 'completed',
      error: null,
      model,
      rawText,
      payloadMeta: meta,
      verification,
      deterministicAlert: snapshot?.unitContributionWarning || null,
    };
  } catch (err) {
    const cancelled = signal?.aborted;
    const isTimeout = err?.name === 'AbortError' || /timeout|aborted/i.test(String(err?.message));
    return {
      ok: false,
      status: cancelled ? 'cancelled' : 'degraded',
      error: cancelled ? '已取消原范围的 AI 分析请求。' : isTimeout
        ? `AI 分析请求超时（>${timeoutMs}ms），数据看板与确定性计算不受影响。`
        : `AI 分析调用失败（${err?.message || '未知错误'}），数据看板与确定性计算不受影响。`,
      model: null,
      rawText: '',
      payloadMeta: meta,
      verification: null,
      deterministicAlert: snapshot?.unitContributionWarning || null,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractJsonBlock(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try fenced JSON block or outermost braces
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function isValidDateString(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str.trim());
}

/**
 * Step 3a: Programmatically verify a single recommendation against the snapshot.
 */
function predictionNumber(value) {
  return (typeof value==='number' || typeof value==='string' && value.trim()) ? toNum(value) : null;
}

function evidenceScope(scope) {
  return {
    asins: new Set(scope.toUpperCase().match(/\b(?:B[A-Z0-9]{9}|\d{10})\b/g) || []),
    sid: /(?:\bSID\s*[:：]?\s*|店铺\s*[:：]?\s*)(\d{1,12})\b/i.exec(scope)?.[1],
    storeScope: /全店|整体店铺|店铺整体|(?:全部|所有)\s*SKU|SKU\s*全部|all\s+sku/i.test(scope),
  };
}

function ledgerCostEvidence(snapshot, {asins,sid,storeScope}, metricRefs, citedValues) {
  const costs = (snapshot?.costEvidence || []);
  const fees = new Set(metricRefs.flatMap(id=>{
    const metric=snapshot?.metrics?.[id];
    const cited=predictionNumber(citedValues?.[id]);
    return Object.hasOwn(feeMetricCodes,id) && !metric?.missing && Number.isFinite(metric?.value) &&
      cited!==null && Math.abs(cited-metric.value)<=0.005 ? feeMetricCodes[id] : [];
  }));
  if (!fees.size) return [];

  const skuSamples = (snapshot.anomalySamples || []).filter(sample=>sample.asin && metricRefs.includes(sample.metricId));
  const wholeStore = !asins.size && !skuSamples.length && storeScope;
  return costs.filter(product=>{
    if (sid && product.sid!==sid || asins.size && !asins.has(product.asin)) return false;
    if (skuSamples.length) return skuSamples.some(sample=>String(sample.sid)===product.sid && sample.asin===product.asin);
    return wholeStore || asins.has(product.asin);
  }).flatMap(product=>[...fees].filter(fee=>Object.hasOwn(product.fees,fee)).map(fee=>({
    id:product.id,sid:product.sid,asin:product.asin,fee,amount:product.fees[fee],basis:storeScope?'store':'asin',
  }))).sort((a,b)=>Math.abs(b.amount)-Math.abs(a.amount)).slice(0,12);
}

export function verifyRecommendation(item, snapshot, { requireEvidence = false } = {}) {
  const metrics = snapshot?.metrics || {};
  const issues = [];
  const invalidRefs = [];
  const numberMismatches = [];

  const judgment = String(item?.judgment || '').trim();
  const action = String(item?.action || '').trim();
  const scope = String(item?.scope || '').trim();
  const reviewDate = String(item?.reviewDate || '').trim();
  const uncertainty = String(item?.uncertainty || '').trim();
  const metricRefs = Array.isArray(item?.metricRefs) ? item.metricRefs.map(String) : [];
  const isCitationList = Array.isArray(item?.citedValues);
  const citations = isCitationList ? item.citedValues.filter(row=>typeof row?.id==='string' && Object.hasOwn(row,'value')) : [];
  const citedValues = isCitationList ? Object.fromEntries(citations.map(row=>[row.id,row.value]))
    : item?.citedValues && typeof item.citedValues==='object' ? item.citedValues : {};
  if (isCitationList && (citations.length!==item.citedValues.length || Object.keys(citedValues).length!==citations.length)) {
    issues.push('引用指标存在重复或无效数值记录');
  }
  const citation = item?.evidence;
  const selected = evidenceScope(scope);
  const wholeStore = selected.storeScope && !selected.asins.size;
  function matchCitation(entry) {
    const match = snapshot?.costEvidence?.find(e=>e.id===entry?.id);
    const amount = match && Object.hasOwn(match.fees,entry?.fee) ? match.fees[entry.fee] : null;
    if (!Number.isFinite(amount) || predictionNumber(entry.amount)===null || Math.abs(Number(entry.amount)-amount)>0.005 ||
        selected.sid && selected.sid!==match.sid || !wholeStore && !selected.asins.has(match.asin)) return null;
    return {id:match.id,sid:match.sid,asin:match.asin,fee:entry.fee,amount,basis:wholeStore?'store':'asin'};
  }
  const exactEvidence = matchCitation(citation);
  const additional = Array.isArray(item?.additionalEvidence) ? item.additionalEvidence.map(matchCitation) : [];
  const ledgerRows = citation==null && requireEvidence || exactEvidence
    ? ledgerCostEvidence(snapshot,selected,metricRefs,citedValues) : [];
  const costEvidence = exactEvidence || ledgerRows[0] || null;
  const product = snapshot?.review && costEvidence && snapshot.costEvidence.find(item=>item.id===costEvidence.id);
  // Link specifically named procurement and first-leg fees to the same confirmed ASIN.
  const linkedFees = product ? [['purchase',/采购/],['head',/头程/]].filter(([fee,word])=>
    word.test(action) && Object.hasOwn(product.fees,fee)).map(([fee])=>({...costEvidence,fee,amount:product.fees[fee]})) : [];
  const rows = [exactEvidence,...additional,...ledgerRows,...linkedFees].filter(Boolean);
  const costEvidenceRows = rows.filter((row,i)=>rows.findIndex(item=>item.id===row.id && item.fee===row.fee)===i);

  if (!judgment) issues.push('缺少判断说明');
  if (!action) issues.push('缺少建议动作');
  if (!scope) issues.push('缺少适用范围');
  if (!isValidDateString(reviewDate)) issues.push('缺少有效复盘日期（YYYY-MM-DD）');
  if (!uncertainty) issues.push('缺少不确定性说明');
  if (metricRefs.length === 0) issues.push('未引用任何快照指标 ID');
  const evidenceInvalid = (requireEvidence && Boolean(snapshot?.review || snapshot?.costEvidence?.length) || citation!=null) && !costEvidence;
  if (evidenceInvalid || additional.includes(null)) issues.push(evidenceIssue);
  const historicalClaim = Boolean(snapshot?.review && unsupportedHistoricalClaim(action+'。'+uncertainty));
  if (historicalClaim) issues.push('建议动作包含缺少凭证的历史经营归因');

  // Verify every metricRef exists in snapshot
  for (const refId of metricRefs) {
    if (!Object.prototype.hasOwnProperty.call(metrics, refId)) {
      invalidRefs.push(refId);
    }
  }
  if (invalidRefs.length > 0) {
    issues.push(`引用了不存在的指标 ID：${invalidRefs.join(', ')}`);
  }

  // Verify citedValues match snapshot numbers within rounding tolerance
  for (const [refId, citedRaw] of Object.entries(citedValues)) {
    if (!Object.prototype.hasOwnProperty.call(metrics, refId)) {
      if (!invalidRefs.includes(refId)) {
        invalidRefs.push(refId);
        issues.push(`citedValues 包含不存在的指标 ID：${refId}`);
      }
      continue;
    }
    const snapMetric = metrics[refId];
    if (snapMetric.missing) {
      if (citedRaw !== '待补' && citedRaw !== null) {
        numberMismatches.push({
          metricId: refId,
          cited: citedRaw,
          expected: '待补',
        });
        issues.push(`指标 ${refId} 为待补，但模型给出了数值 ${citedRaw}`);
      }
      continue;
    }
    const citedNum = toNum(citedRaw, null);
    const expectedNum = toNum(snapMetric.value, null);
    if (citedNum === null || expectedNum === null) {
      numberMismatches.push({ metricId: refId, cited: citedRaw, expected: expectedNum });
      issues.push(`指标 ${refId} 数值无法解析`);
    } else {
      const tol = Math.max(0.01, Math.abs(expectedNum) * 0.005);
      if (Math.abs(citedNum - expectedNum) > tol) {
        numberMismatches.push({ metricId: refId, cited: citedNum, expected: expectedNum });
        issues.push(`指标 ${refId} 数值不符（引用 ${citedNum}，快照 ${expectedNum}）`);
      }
    }
  }

  // Verify expectedEffect baseline matches snapshot if provided
  const effect = item?.expectedEffect;
  const min = predictionNumber(effect?.predictedMin), max = predictionNumber(effect?.predictedMax);
  const predictionRangeInvalid = min===null || max===null || min>max;
  if (!effect || typeof effect !== 'object' || Array.isArray(effect)) {
    issues.push('缺少预期效果结构');
  } else {
    if (!effect.metricId || predictionNumber(effect.baseline)===null || min===null || max===null) {
      issues.push('预期效果缺少指标、有效基线或预测范围');
    }
    if (min!==null && max!==null && min>max) {
      issues.push('预期效果预测下限高于上限');
    }
    if (effect.metricId && !Object.prototype.hasOwnProperty.call(metrics, effect.metricId)) {
      if (!invalidRefs.includes(effect.metricId)) {
        invalidRefs.push(effect.metricId);
      }
      issues.push(`预期效果引用了不存在的指标 ID：${effect.metricId}`);
    } else if (effect.metricId && effect.baseline !== undefined && effect.baseline !== null) {
      const snapVal = toNum(metrics[effect.metricId]?.value, null);
      const baseVal = toNum(effect.baseline, null);
      if (metrics[effect.metricId]?.missing || snapVal===null) {
        issues.push(`预期效果指标 ${effect.metricId} 缺少可核验的基线`);
      } else if (baseVal !== null) {
        const tol = Math.max(0.01, Math.abs(snapVal) * 0.005);
        if (Math.abs(baseVal - snapVal) > tol) {
          numberMismatches.push({
            metricId: effect.metricId,
            cited: baseVal,
            expected: snapVal,
          });
          issues.push(
            `预期效果基线与快照不符（${effect.metricId}: 引用 ${baseVal}，快照 ${snapVal}）`,
          );
        }
      }
    }
  }

  // Enforce C <= 0 guardrail if snapshot has non-viable unit economics
  if (snapshot?.unitContributionViable === false) {
    const combinedText = `${judgment} ${action} ${uncertainty}`;
    if (!/(单件贡献|单件经济|无法覆盖|固定成本|亏|提价|降本|退货)/.test(combinedText)) {
      issues.push('当前单件贡献 ≤ 0，建议未说明增加销量无法覆盖固定成本');
    }
  }

  const verified = issues.length === 0;
  return {
    ...item,
    judgment,
    metricRefs,
    citedValues,
    scope,
    action,
    reviewDate,
    uncertainty,
    predictionRangeInvalid,
    historicalClaim,
    costEvidence,
    costEvidenceRows,
    verificationStatus: verified ? 'verified' : 'pending_verification',
    verificationLabel: verified ? '已核验' : '待核验',
    verified,
    issues,
    invalidRefs,
    numberMismatches,
    actionable: Boolean(action && scope && isValidDateString(reviewDate) && invalidRefs.length === 0 && !predictionRangeInvalid && !evidenceInvalid && !additional.includes(null) && !historicalClaim),
  };
}

/**
 * Step 3b: Parse raw LLM response and verify every recommendation; always preserve rawResponse.
 */
function sameReportValue(actual,expected) {
  if (expected===null || typeof expected!=='object') return actual===expected;
  if (!actual || typeof actual!=='object' || Array.isArray(actual)!==Array.isArray(expected)) return false;
  const fields = Object.keys(expected);
  return Object.keys(actual).length===fields.length &&
    fields.every(field=>Object.hasOwn(actual,field) && sameReportValue(actual[field],expected[field]));
}

function containsUnsupportedAttribution(value) {
  if (typeof value==='string') {
    return unsupportedHistoricalClaim(value) ||
      /保持(?:当前|现有|原有)?(?:调价|涨价|提价|售价调整)(?:政策|策略|成果)?/.test(value);
  }
  return value!=null && typeof value==='object' && Object.values(value).some(containsUnsupportedAttribution);
}

export function parseAndVerifyAiResponse(rawText, snapshot, options) {
  const expected = requiredFinanceAttribution(snapshot?.reviewFacts,snapshot?.scope?.currency || '');
  let parsed;
  if (expected) {
    try { parsed=JSON.parse(String(rawText ?? '').trim()); } catch { parsed=null; }
  } else {
    parsed=extractJsonBlock(rawText);
  }
  const issues = [];
  if (expected) {
    if (parsed?.summary!==expected.summary) issues.push('模型原文未逐字返回凭证归因摘要');
    if (!sameReportValue(parsed?.attribution,expected.attribution)) issues.push('补账金额、凭证数、待核费用或归因结构与原始凭证不符');
    if (!Array.isArray(parsed?.recommendations) || !Object.keys(parsed).every(key=>['summary','attribution','recommendations'].includes(key))) {
      issues.push('模型原文须按约定返回完整 JSON');
    }
    if (containsUnsupportedAttribution(parsed?.recommendations)) issues.push('建议中包含无原始凭证支持的历史经营归因');
  }
  const attribution = expected ? {verified:issues.length===0,issues,context:JSON.stringify(expected)} : undefined;
  if (!parsed || !Array.isArray(parsed.recommendations)) {
    return {
      parsedOk: false,
      attribution,
      summary: parsed?.summary || '模型输出未按约定结构返回，已保留原始响应供人工复查。',
      rawResponse: String(rawText ?? ''),
      items: [],
      stats: {
        totalItems: 0,
        verifiedCount: 0,
        pendingCount: 0,
        invalidRefCount: 0,
        numericErrorRate: 1,
        actionableRate: 0,
      },
    };
  }

  const items = parsed.recommendations.map((rec,idx)=>{
    const checked = {...verifyRecommendation(rec,snapshot,options),id:rec?.id || 'rec-'+(idx+1)};
    return attribution?.verified===false ? pendingAttribution(checked) : checked;
  });

  return {
    parsedOk: true,
    attribution,
    summary: String(parsed.summary || ''),
    rawResponse: String(rawText ?? ''),
    items,
    stats: recommendationStats(items),
  };
}

function pendingAttribution(item) {
  return {...item,verified:false,actionable:false,verificationStatus:'pending_verification',
    verificationLabel:'待核验',issues:[...item.issues,'该响应的历史归因未通过原始凭证核验']};
}

function recommendationStats(items) {
  const totalItems = items.length;
  const verifiedCount = items.filter((i) => i.verified).length;
  const pendingCount = totalItems - verifiedCount;
  const invalidRefItems = items.filter(
    (i) => i.invalidRefs.length > 0 || i.numberMismatches.length > 0,
  ).length;
  const actionableCount = items.filter((i) => i.actionable).length;

  return {
    totalItems,
    verifiedCount,
    pendingCount,
    invalidRefCount: items.reduce((s, i) => s + i.invalidRefs.length, 0),
    numericErrorRate: totalItems > 0 ? round(invalidRefItems / totalItems, 4) : 0,
    actionableRate: totalItems > 0 ? round(actionableCount / totalItems, 4) : 0,
  };
}

function unsupportedHistoricalClaim(text) {
  const driver = '提价|涨价|调价|售价调整|销售结构|产品结构|销量结构';
  return String(text).split(/[。！？\n]/).some(sentence=>
    !/(?:如果|假设|可能|拟|预计|建议|未来|若)/.test(sentence) &&
    (new RegExp('(?:利润|盈利|改善|增长|增量).{0,16}(?:来自|源于|归因于|得益于|由).{0,20}(?:'+driver+')').test(sentence) ||
      new RegExp('(?:本次|本期|此次|已).{0,16}(?:'+driver+').{0,20}(?:带来|导致|推动).{0,10}(?:利润|盈利|提升|改善)').test(sentence)));
}

export function recheckFinanceCostEvidence(verification, snapshot) {
  if (verification.attribution?.verified===false) return verification;
  if (verification.attribution?.verified) {
    const expected=requiredFinanceAttribution(snapshot?.reviewFacts,snapshot?.scope?.currency || '');
    if (verification.attribution.context!==JSON.stringify(expected)) {
      const items=verification.items.map(pendingAttribution);
      return {...verification,items,stats:recommendationStats(items),
        attribution:{verified:false,issues:['可比基线或账本凭证已更新，请重新分析']}};
    }
  }
  const items = verification.items.map(item=>{
    if (snapshot?.review && (item.costEvidence || item.issues?.includes(evidenceIssue) || unsupportedHistoricalClaim(item.action+'。'+item.uncertainty))) {
      const checked=verifyRecommendation(item,snapshot,{requireEvidence:true});
      if (checked.historicalClaim!==item.historicalClaim || checked.verified!==item.verified ||
          JSON.stringify(checked.costEvidenceRows)!==JSON.stringify(item.costEvidenceRows)) return checked;
      return item;
    }
    if (item.costEvidence || !item.issues?.includes(evidenceIssue)) return item;
    const checked = verifyRecommendation(item,snapshot,{requireEvidence:true});
    return checked.costEvidence ? checked : item;
  });
  return items.some((item,index)=>item!==verification.items[index]) ? {...verification,items,stats:recommendationStats(items)} : verification;
}

/**
 * Step 4a: Exact 4-way contribution profit variance decomposition.
 * Contribution(Q, P, r, c) = Q * (P * (1 - r) - c)
 * Guarantees: volumeVariance + priceVariance + returnVariance + costVariance === actual - predicted
 */
export function decomposeContributionVariance(predicted = {}, actual = {}) {
  const q0 = toNum(predicted.units, 0) || 0;
  const q1 = toNum(actual.units, 0) || 0;

  const p0 =
    toNum(predicted.unitGrossPrice, null) ??
    (q0 > 0 ? (toNum(predicted.sales, 0) || 0) / q0 : 0);
  const p1 =
    toNum(actual.unitGrossPrice, null) ??
    (q1 > 0 ? (toNum(actual.sales, 0) || 0) / q1 : 0);

  const r0 =
    toNum(predicted.returnRate, null) ??
    ((toNum(predicted.sales, 0) || 0) > 0
      ? ((toNum(predicted.sales, 0) || 0) - (toNum(predicted.netSales, 0) || 0)) /
        (toNum(predicted.sales, 0) || 1)
      : 0);
  const r1 =
    toNum(actual.returnRate, null) ??
    ((toNum(actual.sales, 0) || 0) > 0
      ? ((toNum(actual.sales, 0) || 0) - (toNum(actual.netSales, 0) || 0)) /
        (toNum(actual.sales, 0) || 1)
      : 0);

  const c0 =
    toNum(predicted.unitVariableCost, null) ??
    (q0 > 0
      ? ((toNum(predicted.netSales, 0) || 0) - (toNum(predicted.contribution, 0) || 0)) / q0
      : 0);
  const c1 =
    toNum(actual.unitVariableCost, null) ??
    (q1 > 0
      ? ((toNum(actual.netSales, 0) || 0) - (toNum(actual.contribution, 0) || 0)) / q1
      : 0);

  const predictedContribution = q0 * (p0 * (1 - r0) - c0);
  const actualContribution = q1 * (p1 * (1 - r1) - c1);

  const volumeVariance = (q1 - q0) * (p0 * (1 - r0) - c0);
  const priceVariance = q1 * (p1 - p0) * (1 - r0);
  const returnVariance = -q1 * p1 * (r1 - r0);
  const costVariance = -q1 * (c1 - c0);
  const totalVariance = actualContribution - predictedContribution;

  return {
    predictedContribution: round(predictedContribution, 2),
    actualContribution: round(actualContribution, 2),
    totalVariance: round(totalVariance, 2),
    volumeVariance: round(volumeVariance, 2),
    priceVariance: round(priceVariance, 2),
    returnVariance: round(returnVariance, 2),
    costVariance: round(costVariance, 2),
    reconciliationDiff: round(
      volumeVariance + priceVariance + returnVariance + costVariance - totalVariance,
      6,
    ),
  };
}

/**
 * Step 4b: Create & update recommendation tracking record.
 */
export function createAdviceRecord({
  id = `adv-${Date.now()}`,
  recommendation,
  snapshot,
  strategyVersion = DEFAULT_STRATEGY_VERSION.id,
  owner = '',
  observationDays = 14,
} = {}) {
  const effect = recommendation?.expectedEffect || {};
  const metricId = effect.metricId || 'FIN.CONTRIBUTION';
  const baseline =
    toNum(effect.baseline, null) ?? toNum(snapshot?.metrics?.[metricId]?.value, 0);
  const predictedMin = toNum(effect.predictedMin, baseline);
  const predictedMax = toNum(effect.predictedMax, baseline);
  const predictedPoint =
    toNum(effect.predictedPoint, null) ?? round((predictedMin + predictedMax) / 2, 2);

  return {
    id,
    createdAt: new Date().toISOString(),
    snapshotId: snapshot?.snapshotId || '',
    formulaVersion: snapshot?.formulaVersion || AI_FORMULA_VERSION,
    strategyVersion,
    scope: recommendation?.scope || JSON.stringify(snapshot?.scope || {}),
    baselineScope: snapshot?.scope || {},
    judgment: recommendation?.judgment || '',
    action: recommendation?.action || '',
    metricId,
    metricRefs: recommendation?.metricRefs || [],
    verificationStatus: recommendation?.verificationStatus || 'pending_verification',
    baseline,
    predictedRange: [Math.min(predictedMin, predictedMax), Math.max(predictedMin, predictedMax)],
    predictedPoint,
    predictedDrivers: {
      units: toNum(recommendation?.requiredUnits, toNum(snapshot?.metrics?.['FIN.UNITS']?.value, 0)),
      sales: toNum(snapshot?.metrics?.['FIN.SALES']?.value, 0),
      netSales: toNum(snapshot?.metrics?.['FIN.NET_SALES']?.value, 0),
      contribution: predictedPoint,
      returnRate: toNum(snapshot?.metrics?.['FIN.RETURN_RATE']?.value, 0),
    },
    owner,
    decision: 'pending', // 'adopted' | 'rejected' | 'pending'
    decisionReason: '',
    executedAt: null,
    observationDays: Math.max(1, toNum(observationDays, 14)),
    reviewDate: recommendation?.reviewDate || '',
    confounders: [],
    review: null,
  };
}

export function recordAdviceDecision(
  record,
  { decision, reason = '', owner = '', executedAt = null, confounders = [] } = {},
) {
  const normalizedDecision = ['adopted', 'rejected', 'pending'].includes(decision)
    ? decision
    : 'pending';
  return {
    ...record,
    owner: owner || record.owner,
    decision: normalizedDecision,
    decisionReason: String(reason || '').trim(),
    executedAt:
      normalizedDecision === 'adopted'
        ? executedAt || new Date().toISOString().slice(0, 10)
        : null,
    confounders: Array.isArray(confounders) ? confounders : record.confounders || [],
  };
}

/**
 * Step 4c: Evaluate due recommendation against same-methodology actual snapshot.
 * Explicitly flags: not_executed, observation_incomplete, insufficient_sample, reviewed.
 */
export function evaluateReviewOutcome(
  record,
  actualSnapshot,
  {
    asOfDate = actualSnapshot?.asOf || new Date().toISOString().slice(0, 10),
    minSampleUnits = 10,
    confounders = [],
    predictedDrivers = null,
    actualDrivers = null,
  } = {},
) {
  const mergedConfounders = [
    ...new Set([...(record.confounders || []), ...(confounders || [])].filter(Boolean)),
  ];

  if (record.decision !== 'adopted' || !record.executedAt) {
    return {
      ...record,
      confounders: mergedConfounders,
      review: {
        status: 'not_executed',
        statusLabel: '未执行',
        reviewedAt: asOfDate,
        confounders: mergedConfounders,
        note:
          record.decision === 'rejected'
            ? `已拒绝：${record.decisionReason || '未说明理由'}`
            : '建议尚未采纳或未记录执行时间。',
      },
    };
  }

  const checkDate = String(asOfDate).slice(0, 10);
  const observedDays = (Date.parse(checkDate)-Date.parse(record.executedAt))/86400000;
  if ((record.reviewDate && checkDate < record.reviewDate) || observedDays < (record.observationDays || 1)) {
    return {
      ...record,
      confounders: mergedConfounders,
      review: {
        status: 'observation_incomplete',
        statusLabel: '观察期未满',
        reviewedAt: checkDate,
        reviewDate: record.reviewDate,
        confounders: mergedConfounders,
        note: `当前数据截至 ${checkDate}，未到复盘日期 ${record.reviewDate}。`,
      },
    };
  }

  const scope = record.baselineScope || {};
  const actualScope = actualSnapshot?.scope || {};
  const mismatched = (scope.asin || 'ALL') !== (actualScope.asin || 'ALL') || ['sid','sku','currency'].some(k => scope[k] && scope[k] !== actualScope[k]);
  if (mismatched || (actualScope.month && record.reviewDate && actualScope.month !== record.reviewDate.slice(0,7)) || (record.formulaVersion && actualSnapshot?.formulaVersion !== record.formulaVersion) ||
      actualSnapshot?.metrics?.[record.metricId]?.value == null) {
    return {...record, review:{status:'insufficient_sample', statusLabel:'实际指标待核', reviewedAt:checkDate,
      note:'实际指标缺失，或 ASIN、店铺、SKU、币种与基线口径不一致。'}};
  }
  const actualUnits = toNum(
    actualDrivers?.units ?? actualSnapshot?.metrics?.['FIN.UNITS']?.value,
    0,
  );
  if (actualUnits < minSampleUnits) {
    return {
      ...record,
      confounders: mergedConfounders,
      review: {
        status: 'insufficient_sample',
        statusLabel: '样本不足',
        reviewedAt: checkDate,
        actualUnits,
        minSampleUnits,
        confounders: mergedConfounders,
        note: `观察期实际销量 ${actualUnits} 件，低于最低样本量 ${minSampleUnits} 件。`,
      },
    };
  }

  const actualValue = toNum(actualSnapshot?.metrics?.[record.metricId]?.value, null);
  const [predMin, predMax] = record.predictedRange || [record.baseline, record.baseline];
  const predPoint = toNum(record.predictedPoint, (predMin + predMax) / 2);
  const withinRange =
    actualValue !== null && actualValue >= predMin && actualValue <= predMax;
  const predictionError = actualValue !== null ? round(actualValue - predPoint, 2) : null;
  const absErrorRate =
    actualValue !== null && Math.abs(predPoint) > 1e-6
      ? round(Math.abs(actualValue - predPoint) / Math.abs(predPoint), 4)
      : actualValue !== null
        ? round(Math.abs(actualValue - predPoint), 4)
        : null;
  const deltaVsBaseline =
    actualValue !== null && record.baseline !== null
      ? round(actualValue - record.baseline, 2)
      : null;

  const predDriverObj = predictedDrivers || record.predictedDrivers || {};
  const actDriverObj = actualDrivers || {
    units: actualUnits,
    sales: toNum(actualSnapshot?.metrics?.['FIN.SALES']?.value, 0),
    netSales: toNum(actualSnapshot?.metrics?.['FIN.NET_SALES']?.value, 0),
    contribution: toNum(actualSnapshot?.metrics?.['FIN.CONTRIBUTION']?.value, 0),
    returnRate: toNum(actualSnapshot?.metrics?.['FIN.RETURN_RATE']?.value, 0),
  };

  const varianceBreakdown = decomposeContributionVariance(predDriverObj, actDriverObj);

  return {
    ...record,
    confounders: mergedConfounders,
    review: {
      status: 'reviewed',
      statusLabel: '已复盘',
      reviewedAt: checkDate,
      actualSnapshotId: actualSnapshot?.snapshotId || '',
      baseline: record.baseline,
      predictedRange: [predMin, predMax],
      predictedPoint: predPoint,
      actualValue,
      withinRange,
      deltaVsBaseline,
      predictionError,
      absErrorRate,
      confounders: mergedConfounders,
      varianceBreakdown,
    },
  };
}

/**
 * Step 5: Strategy version registry, candidate proposal, held-out replay, activation & rollback.
 */
export function createStrategyRegistry(initialVersion = DEFAULT_STRATEGY_VERSION) {
  return {
    activeVersionId: initialVersion.id,
    versions: [{ ...initialVersion, status: 'active' }],
    auditLog: [
      {
        at: initialVersion.createdAt || new Date().toISOString(),
        action: 'init',
        versionId: initialVersion.id,
        approver: 'system',
        reason: '初始化默认财务分析策略版本',
      },
    ],
  };
}

export function proposeStrategyCandidate(
  registry,
  reviewedCases = [],
  { id, version, label, promptDirectives, rankingWeights, rationale } = {},
) {
  const active =
    registry.versions.find((v) => v.id === registry.activeVersionId) || registry.versions[0];
  const nextSeq = registry.versions.length + 1;
  const reviewedCount = reviewedCases.filter((c) => c?.review?.status === 'reviewed').length;
  const avgErr =
    reviewedCount > 0
      ? round(
          reviewedCases
            .filter((c) => c?.review?.status === 'reviewed')
            .reduce((s, c) => s + Math.abs(c.review.absErrorRate || 0), 0) / reviewedCount,
          4,
        )
      : null;

  const candidate = {
    id: id || `fin-strategy-v${nextSeq}`,
    version: version || `1.${nextSeq - 1}.0`,
    label: label || `候选策略 v${nextSeq}（基于 ${reviewedCount} 条已复盘案例）`,
    parentVersionId: active.id,
    createdAt: new Date().toISOString(),
    rationale:
      rationale ||
      `基于 ${reviewedCount} 条已复盘案例（平均误差率 ${avgErr ?? 'N/A'}）提出单一可验证的提示词/排序调整。`,
    promptDirectives: Array.isArray(promptDirectives)
      ? promptDirectives
      : [
          ...active.promptDirectives,
          '对退货率高于 8% 或存在缺项暂估的 SKU 强制扩大预测区间并标注干扰因素。',
        ],
    rankingWeights: rankingWeights || {
      ...active.rankingWeights,
      returnImpactWeight: Math.min(0.4, (active.rankingWeights?.returnImpactWeight || 0.25) + 0.05),
      profitDragWeight: Math.max(0.3, (active.rankingWeights?.profitDragWeight || 0.45) - 0.05),
    },
    status: 'candidate',
    replayReport: null,
  };

  return {
    registry: {
      ...registry,
      versions: [...registry.versions, candidate],
    },
    candidate,
  };
}

function evaluateCasesForStrategy(strategy, heldOutCases = []) {
  if (!Array.isArray(heldOutCases) || heldOutCases.length === 0) {
    return {
      caseCount: 0,
      citationErrorRate: 1,
      meanPredictionErrorRate: 1,
      actionableRate: 0,
    };
  }

  let totalItems = 0;
  let errorItems = 0;
  let actionableItems = 0;
  let predErrSum = 0;
  let predErrCount = 0;

  for (const hCase of heldOutCases) {
    const rawOutput =
      typeof hCase.evaluate === 'function'
        ? hCase.evaluate(strategy)
        : hCase.outputsByVersion?.[strategy.id] || hCase.rawResponse || '';
    const rawText = typeof rawOutput === 'string' ? rawOutput : JSON.stringify(rawOutput);
    const verified = parseAndVerifyAiResponse(rawText, hCase.snapshot);

    if (verified.items.length === 0) {
      totalItems += 1;
      errorItems += 1;
      continue;
    }

    for (const item of verified.items) {
      totalItems += 1;
      if (item.invalidRefs.length > 0 || item.numberMismatches.length > 0) {
        errorItems += 1;
      }
      if (item.actionable) {
        actionableItems += 1;
      }
      const actualVal = toNum(hCase.actualOutcome?.[item.expectedEffect?.metricId], null);
      const predMin = toNum(item.expectedEffect?.predictedMin, null);
      const predMax = toNum(item.expectedEffect?.predictedMax, null);
      const predPoint =
        toNum(item.expectedEffect?.predictedPoint, null) ??
        (predMin !== null && predMax !== null ? (predMin + predMax) / 2 : null);

      if (actualVal !== null && predPoint !== null) {
        const denom = Math.max(1, Math.abs(actualVal));
        predErrSum += Math.abs(actualVal - predPoint) / denom;
        predErrCount += 1;
      }
    }
  }

  return {
    caseCount: heldOutCases.length,
    itemCount: totalItems,
    measuredPredictions: predErrCount,
    citationErrorRate: totalItems > 0 ? round(errorItems / totalItems, 4) : 1,
    meanPredictionErrorRate: predErrCount > 0 ? round(predErrSum / predErrCount, 4) : 0,
    actionableRate: totalItems > 0 ? round(actionableItems / totalItems, 4) : 0,
  };
}

/**
 * Held-out historical month replay comparing active vs candidate strategy on:
 *   - citationErrorRate (lower or equal)
 *   - meanPredictionErrorRate (lower or equal)
 *   - actionableRate (higher or equal)
 * At least one metric must strictly improve and none may regress.
 */
export function replayStrategyOnHistory(activeStrategy, candidateStrategy, heldOutCases = []) {
  const baselineMetrics = evaluateCasesForStrategy(activeStrategy, heldOutCases);
  const candidateMetrics = evaluateCasesForStrategy(candidateStrategy, heldOutCases);

  const hasCases = heldOutCases.length > 0 && baselineMetrics.measuredPredictions > 0 && candidateMetrics.measuredPredictions > 0;
  const citationNoRegress =
    candidateMetrics.citationErrorRate <= baselineMetrics.citationErrorRate + 1e-9;
  const predNoRegress =
    candidateMetrics.meanPredictionErrorRate <= baselineMetrics.meanPredictionErrorRate + 1e-9;
  const actionNoRegress =
    candidateMetrics.actionableRate >= baselineMetrics.actionableRate - 1e-9;

  const improved =
    candidateMetrics.citationErrorRate < baselineMetrics.citationErrorRate - 1e-9 ||
    candidateMetrics.meanPredictionErrorRate < baselineMetrics.meanPredictionErrorRate - 1e-9 ||
    candidateMetrics.actionableRate > baselineMetrics.actionableRate + 1e-9;

  const passed = hasCases && citationNoRegress && predNoRegress && actionNoRegress && improved;

  const monthsCovered = [
    ...new Set(heldOutCases.map((c) => c?.month || c?.snapshot?.scope?.month).filter(Boolean)),
  ];

  return {
    replayedAt: new Date().toISOString(),
    activeVersionId: activeStrategy.id,
    candidateVersionId: candidateStrategy.id,
    monthsCovered,
    caseCount: heldOutCases.length,
    baseline: baselineMetrics,
    candidate: candidateMetrics,
    delta: {
      citationErrorRate: round(
        candidateMetrics.citationErrorRate - baselineMetrics.citationErrorRate,
        4,
      ),
      meanPredictionErrorRate: round(
        candidateMetrics.meanPredictionErrorRate - baselineMetrics.meanPredictionErrorRate,
        4,
      ),
      actionableRate: round(
        candidateMetrics.actionableRate - baselineMetrics.actionableRate,
        4,
      ),
    },
    passed,
    verdict: passed
      ? '历史回放通过：核心质量指标改善且无退化，可提交负责人确认启用。'
      : !hasCases
        ? '历史回放未通过：缺少留出历史月份样例。'
        : '历史回放未通过：候选策略未全面优于当前版本或存在指标退化，禁止启用。',
  };
}

export function attachReplayReport(registry, candidateId, replayReport) {
  return {
    ...registry,
    versions: registry.versions.map((v) =>
      v.id === candidateId ? { ...v, replayReport } : v,
    ),
  };
}

/**
 * Activate a candidate strategy ONLY after passing replay and receiving owner approval.
 */
export function activateStrategyVersion(
  registry,
  candidateId,
  { approver = '', changeReason = '' } = {},
) {
  const candidate = registry.versions.find((v) => v.id === candidateId);
  if (!candidate) {
    return { ok: false, error: `未找到候选版本 ${candidateId}`, registry };
  }
  if (!candidate.replayReport || candidate.replayReport.passed !== true) {
    return {
      ok: false,
      error: '候选版本尚未通过留出历史月份回放验证，禁止启用。',
      registry,
    };
  }
  if (!String(approver).trim()) {
    return { ok: false, error: '启用新策略版本必须填写确认负责人。', registry };
  }
  if (!String(changeReason).trim()) {
    return { ok: false, error: '启用新策略版本必须记录变更依据。', registry };
  }

  const previousId = registry.activeVersionId;
  const updated = {
    ...registry,
    activeVersionId: candidateId,
    versions: registry.versions.map((v) => {
      if (v.id === candidateId) return { ...v, status: 'active' };
      if (v.id === previousId) return { ...v, status: 'archived' };
      return v;
    }),
    auditLog: [
      ...registry.auditLog,
      {
        at: new Date().toISOString(),
        action: 'activate',
        fromVersionId: previousId,
        versionId: candidateId,
        approver: String(approver).trim(),
        reason: String(changeReason).trim(),
        replaySummary: candidate.replayReport.delta,
      },
    ],
  };

  return { ok: true, error: null, registry: updated };
}

/**
 * Roll back active strategy version to a previously registered version.
 */
export function rollbackStrategyVersion(
  registry,
  targetVersionId,
  { approver = '', reason = '' } = {},
) {
  const target = registry.versions.find((v) => v.id === targetVersionId);
  if (!target) {
    return { ok: false, error: `未找到目标回退版本 ${targetVersionId}`, registry };
  }
  if (!String(approver).trim()) {
    return { ok: false, error: '回退策略版本必须填写操作负责人。', registry };
  }

  const previousId = registry.activeVersionId;
  const updated = {
    ...registry,
    activeVersionId: targetVersionId,
    versions: registry.versions.map((v) => {
      if (v.id === targetVersionId) return { ...v, status: 'active' };
      if (v.id === previousId) return { ...v, status: 'rolled_back' };
      return v;
    }),
    auditLog: [
      ...registry.auditLog,
      {
        at: new Date().toISOString(),
        action: 'rollback',
        fromVersionId: previousId,
        versionId: targetVersionId,
        approver: String(approver).trim(),
        reason: String(reason || '手动回退至稳定策略版本').trim(),
      },
    ],
  };

  return { ok: true, error: null, registry: updated };
}

const MAX_SAVED_ANALYSES = 32;

function mergeAnalysisHistory(...lists) {
  const bySnapshot = new Map();
  for (const analysis of lists.flat()) {
    if (typeof analysis?.scopeKey !== 'string' || !analysis.scopeKey) continue;
    const prior = bySnapshot.get(analysis.scopeKey);
    // Preserve the most recent audited raw reply even when the provider returned invalid JSON.
    const rank = result=>result?.ok && result.verification?.attribution ? 2 : result?.ok && result.verification?.parsedOk ? 1 : 0;
    const quality = rank(analysis), previousQuality = rank(prior);
    if (!prior || quality>previousQuality || quality===previousQuality &&
        (analysis.savedAt || 0)>=(prior.savedAt || 0)) bySnapshot.set(analysis.scopeKey,analysis);
  }
  return [...bySnapshot.values()].sort((a,b)=>(b.savedAt || 0)-(a.savedAt || 0)).slice(0,MAX_SAVED_ANALYSES);
}

export function rememberFinanceAnalysis(state, scopeKey, result) {
  state.analysisHistory = mergeAnalysisHistory(state.analysisHistory,[{...result,scopeKey,savedAt:Date.now()}]);
}

export function loadAiState(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const fallback = {
    registry: createStrategyRegistry(),
    adviceRecords: [],
    analysisHistory: [],
  };
  if (!storage || typeof storage.getItem !== 'function') return fallback;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      registry: parsed.registry?.versions?.length ? parsed.registry : createStrategyRegistry(),
      adviceRecords: Array.isArray(parsed.adviceRecords) ? parsed.adviceRecords : [],
      analysisHistory: mergeAnalysisHistory([parsed.lastAnalysis],Array.isArray(parsed.analysisHistory) ? parsed.analysisHistory : []),
    };
  } catch {
    return fallback;
  }
}

export function saveAiState(
  state,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    state.analysisHistory=mergeAnalysisHistory(loadAiState(storage).analysisHistory,state.analysisHistory);
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
