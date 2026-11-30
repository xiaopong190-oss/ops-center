/**
 * Warehouse AI Diagnosis, Claim Verification, Feedback Loop & Holdout Replay
 *
 * Implements the 5-step execution pipeline:
 * 1. Compute first & compress anomaly samples within 8000-char LLM input budget
 * 2. Call same-origin POST /api/llm/responses with { input } (graceful fallback on failure)
 * 3. Verify every recommendation against snapshot metricIndex (citations, numbers, scope)
 * 4. Record feedback loop decisions, confounders & next-period outcome review (with stockout guard)
 * 5. Propose testable prompt/ranking improvement & validate via historical holdout month replay
 */

import { warehouseProductMatch, roundNum, addDays, diffDays, formatDateInTimeZone, VALID_ORDER_EXCLUDE_STATUSES } from './warehouse-model.mjs';

export const MAX_LLM_INPUT_CHARS = 8000;
export const DEFAULT_LLM_ENDPOINT = '/api/llm/responses';

export const CONFOUNDER_OPTIONS = [
  { code: 'stockout', label: '缺货干扰' },
  { code: 'promotion', label: '大促/折扣活动' },
  { code: 'rate_change', label: '平台费率调整' },
  { code: 'seasonality', label: '季节性波动' },
  { code: 'inbound_delay', label: '头程入库延迟' },
];

export const DEFAULT_STRATEGY_VERSIONS = [
  {
    versionId: 'wh-strategy-v1.0',
    createdAt: '2026-10-01T00:00:00Z',
    status: 'active',
    promptStyle: 'strict_metric_citation',
    rankingWeights: {
      ltsfWeight: 0.45,
      nextLtsfWeight: 0.25,
      dosRiskWeight: 0.2,
      agedRatioWeight: 0.1,
    },
    maxStockoutDaysThreshold: 3,
    changeNote: '初始策略：按本期长期库存费、下期预估费、可售天数与高库龄占比综合排序。',
    confirmedBy: 'system',
  },
];

// ---------- Step 1: Anomaly Ranking & 8000-Char Budget Builder ----------

export function scoreSkuAnomaly(row, weights = DEFAULT_STRATEGY_VERSIONS[0].rankingWeights) {
  const ltsf = Number(row.ltsfBaseAmount ?? row.longTermStorageFee ?? 0);
  const nextLtsf = Number(row.nextLtsfBaseAmount ?? row.nextPeriodLtsfEstimate?.amount ?? 0);
  const dosStatus = row.daysOfSupply?.status;
  const dosScore =
    dosStatus === 'no_sales_30d'
      ? 100
      : typeof row.daysOfSupply?.days === 'number'
        ? Math.min(100, (row.daysOfSupply.days / 180) * 60)
        : dosStatus === 'data_missing'
          ? 35
          : 10;
  const agedScore = Number(row.agedRatioPct || 0);

  return roundNum(
    ltsf * (weights.ltsfWeight ?? 0.45) +
      nextLtsf * (weights.nextLtsfWeight ?? 0.25) +
      dosScore * (weights.dosRiskWeight ?? 0.2) +
      agedScore * (weights.agedRatioWeight ?? 0.1),
    3
  );
}

function formatCompactSample(row) {
  const prefix = `SKU:${row.sid}:${row.warehouseId}:${row.sku}`;
  return {
    scope: { sid: row.sid, warehouseId: row.warehouseId, sku: row.sku },
    title: String(row.title || row.sku).slice(0, 26),
    ccy: row.currency,
    avail: row.availableUnits,
    aged181p: row.agedUnits,
    agedPct: row.agedRatioPct,
    sales30d: row.sales30dUnits,
    dos: row.daysOfSupply?.days ?? row.daysOfSupply?.display,
    dosStatus: row.daysOfSupply?.status,
    ltsf: row.longTermStorageFee,
    ltsfMomPct: row.ltsfMomPct,
    nextLtsf: row.nextPeriodLtsfEstimate?.status === 'ok' ? row.nextPeriodLtsfEstimate.amount : '待补',
    metricIds: [`${prefix}:LTSF`, `${prefix}:NEXT_LTSF`, `${prefix}:DOS`, `${prefix}:AGED_UNITS`, `${prefix}:SALES_30D`],
  };
}

/**
 * Builds an LLM prompt string guaranteed to stay <= maxChars (default 8000).
 * Keeps overall summary, sample count, and LTSF coverage ratio even when trimming samples.
 */
export function buildWarehouseAiPayload(summary, options = {}) {
  const maxChars = Math.min(MAX_LLM_INPUT_CHARS, options.maxChars || MAX_LLM_INPUT_CHARS);
  const strategy = options.strategy || DEFAULT_STRATEGY_VERSIONS[0];
  const weights = strategy.rankingWeights || DEFAULT_STRATEGY_VERSIONS[0].rankingWeights;

  const allRows = Array.isArray(summary?.skuRows) ? summary.skuRows : [];
  const rankedRows = allRows
    .map((row) => ({ row, score: scoreSkuAnomaly(row, weights) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.row);

  const totalLtsfBase = rankedRows.reduce((acc, r) => acc + Number(r.ltsfBaseAmount ?? r.longTermStorageFee ?? 0), 0);

  const instructionBlock = [
    '你是跨境电商仓库经营分析顾问。请仅依据下方已计算指标快照输出严格 JSON（不要输出多余解释）：',
    '{"recommendations":[{"id":"REC-1","judgment":"判断","citedMetricIds":["metricId"],"citedNumbers":[{"metricId":"metricId","value":123.4}],"scope":{"sid":"...","warehouseId":"...","sku":"..."},"action":"优先复核/继续持有或调拨条件","expectedEffect":{"summary":"预计可避免费用与库存影响","avoidableFeeLow":0,"avoidableFeeHigh":0,"currency":"USD"},"reviewDate":"YYYY-MM-DD","uncertainty":"不确定性说明"}]}',
    '硬性要求：1)每条建议必须引用下方存在的 metricId 且数字与快照一致；2)区分零动销、新上架与数据缺失；3)复盘须兼顾缺货天数与库存变化，不得仅凭仓储费下降判定成功。',
    strategy.promptStyle === 'ultra_strict_citation'
      ? '4)严禁估算未给出的指标，缺失费率或体积时先建议补齐基础资料再决策。'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const overallOverview = {
    snapshotId: summary?.snapshotId,
    formulaVersion: summary?.formulaVersion,
    strategyVersion: strategy.versionId,
    period: summary?.period?.month,
    cutoff: summary?.period?.cutoffLabel,
    sourceMode: summary?.sourceMode,
    currency: summary?.primaryCurrency,
    totals: {
      WH_LTSF_ACTUAL: summary?.metricIndex?.WH_LTSF_ACTUAL?.value ?? null,
      WH_LTSF_MOM_PCT: summary?.metricIndex?.WH_LTSF_MOM_PCT?.value ?? null,
      WH_STORAGE_FEE_RATIO: summary?.metricIndex?.WH_STORAGE_FEE_RATIO?.display ?? null,
      WH_LTSF_SHARE: summary?.metricIndex?.WH_LTSF_SHARE?.display ?? null,
      WH_NEXT_LTSF_EST: summary?.metricIndex?.WH_NEXT_LTSF_EST?.value ?? null,
      WH_ENDING_UNITS: summary?.metricIndex?.WH_ENDING_UNITS?.value ?? null,
      WH_AGED_UNITS: summary?.metricIndex?.WH_AGED_UNITS?.value ?? null,
      WH_MONTHLY_SALES: summary?.metricIndex?.WH_MONTHLY_SALES?.value ?? null,
      WH_RETURN_UNITS: summary?.metricIndex?.WH_RETURN_UNITS?.value ?? null,
      WH_DOS_OVERALL: summary?.metricIndex?.WH_DOS_OVERALL?.display ?? null,
    },
    missingCount: (summary?.missingFields || []).length,
  };

  const maxSamplesRequested = Math.min(rankedRows.length, options.maxSamples || 25);
  let sampleLimit = maxSamplesRequested;
  let finalInput = '';
  let selectedRows = [];
  let coveragePct = 100;

  while (sampleLimit >= 0) {
    selectedRows = rankedRows.slice(0, sampleLimit);
    const coveredLtsf = selectedRows.reduce((acc, r) => acc + Number(r.ltsfBaseAmount ?? r.longTermStorageFee ?? 0), 0);
    coveragePct =
      totalLtsfBase > 0
        ? roundNum((coveredLtsf / totalLtsfBase) * 100, 1)
        : rankedRows.length > 0
          ? roundNum((selectedRows.length / rankedRows.length) * 100, 1)
          : 100;

    const payloadObj = {
      overview: overallOverview,
      sampling: {
        totalSkuWarehouseRows: rankedRows.length,
        includedSamples: selectedRows.length,
        ltsfCoveragePct: coveragePct,
        trimmed: selectedRows.length < rankedRows.length,
      },
      anomalySamples: selectedRows.map(formatCompactSample),
    };

    const candidate = `${instructionBlock}\nSNAPSHOT:\n${JSON.stringify(payloadObj)}`;
    if (candidate.length <= maxChars || sampleLimit === 0) {
      finalInput = candidate.length <= maxChars ? candidate : candidate.slice(0, maxChars);
      break;
    }
    sampleLimit = sampleLimit > 10 ? sampleLimit - 3 : sampleLimit - 1;
  }

  return {
    input: finalInput,
    charCount: finalInput.length,
    maxChars,
    withinLimit: finalInput.length <= maxChars,
    totalCount: rankedRows.length,
    sampleCount: selectedRows.length,
    coveragePct,
    selectedSkus: selectedRows.map((r) => r.rowKey),
    strategyVersion: strategy.versionId,
  };
}

// ---------- Step 3: Parsing & Deterministic Verification ----------

export function parseAiRecommendations(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, items: [], parseError: '模型返回为空' };
  }
  const trimmed = rawText.trim();
  const candidates = [trimmed];

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.recommendations)
          ? parsed.recommendations
          : Array.isArray(parsed?.items)
            ? parsed.items
            : null;
      if (list) {
        return { ok: true, items: list, parseError: null };
      }
    } catch {
      // Try next candidate extraction
    }
  }
  return { ok: false, items: [], parseError: '未能从模型响应中解析出 JSON 建议数组' };
}

function numbersMatch(claimed, actual) {
  if (claimed === null || claimed === undefined || actual === null || actual === undefined) {
    return claimed === actual;
  }
  const c = Number(claimed);
  const a = Number(actual);
  if (!Number.isFinite(c) || !Number.isFinite(a)) return false;
  const tol = Math.max(0.05, Math.abs(a) * 0.015);
  return Math.abs(c - a) <= tol;
}

export function verifyWarehouseRecommendations(rawItems, summary) {
  const metricIndex = summary?.metricIndex || {};
  const skuRows = summary?.skuRows || [];
  const validSids = new Set((summary?.stores || []).map((s) => s.sid));
  const validWhs = new Set((summary?.warehouses || []).map((w) => w.warehouseId));

  let totalCitations = 0;
  let invalidCitations = 0;
  let verifiedCount = 0;
  let actionableCount = 0;

  const verifiedItems = (rawItems || []).map((item, idx) => {
    const issues = [];
    const id = String(item?.id || `REC-${idx + 1}`);
    const judgment = String(item?.judgment || '').trim();
    const action = String(item?.action || '').trim();
    const uncertainty = String(item?.uncertainty || '').trim();
    const reviewDate = String(item?.reviewDate || '').trim();
    const scope = item?.scope && typeof item.scope === 'object' ? item.scope : {};

    if (!judgment) issues.push('缺少核心判断');
    if (!action) issues.push('缺少具体建议动作');
    if (!uncertainty) issues.push('缺少不确定性说明');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(reviewDate)) {
      issues.push('复盘日期缺失或格式非 YYYY-MM-DD');
    }

    // Scope validation
    const hasScopedTarget = Boolean(scope.sku || scope.warehouseId || scope.sid);
    if (!hasScopedTarget) {
      issues.push('建议缺少适用范围（店铺/仓库/SKU）');
    } else if (scope.sku && scope.sku !== 'ALL') {
      const matches = skuRows.some(row => ['sku', 'sid', 'warehouseId'].every(
        key => !scope[key] || scope[key] === 'ALL' || String(row[key]) === String(scope[key])
      ));
      if (!matches) {
        issues.push(`适用范围 SKU ${scope.sku} 不在当前快照内`);
      }
    } else if (scope.sid && scope.sid !== 'ALL' && validSids.size > 0 && !validSids.has(scope.sid)) {
      issues.push(`店铺 ${scope.sid} 不在当前快照内`);
    } else if (
      scope.warehouseId &&
      scope.warehouseId !== 'ALL' &&
      validWhs.size > 0 &&
      !validWhs.has(scope.warehouseId)
    ) {
      issues.push(`仓库 ${scope.warehouseId} 不在当前快照内`);
    }

    // Citation IDs validation
    const citedMetricIds = Array.isArray(item?.citedMetricIds) ? item.citedMetricIds.map(String) : [];
    const resolvedCitations = [];
    if (citedMetricIds.length === 0) {
      issues.push('未引用任何指标 ID');
    } else {
      for (const mId of citedMetricIds) {
        totalCitations += 1;
        const m = metricIndex[mId];
        if (!m) {
          invalidCitations += 1;
          issues.push(`引用指标 ID 不存在：${mId}`);
        } else {
          resolvedCitations.push({
            metricId: mId,
            label: m.label,
            snapshotValue: m.value,
            unit: m.unit,
            display: m.display,
          });
        }
      }
    }

    // Numerical consistency validation
    const citedNumbers = Array.isArray(item?.citedNumbers) ? item.citedNumbers : [];
    for (const cn of citedNumbers) {
      if (!cn || !cn.metricId) continue;
      totalCitations += 1;
      const m = metricIndex[cn.metricId];
      if (!m) {
        invalidCitations += 1;
        issues.push(`数字核验目标指标不存在：${cn.metricId}`);
        continue;
      }
      if (!numbersMatch(cn.value, m.value)) {
        invalidCitations += 1;
        issues.push(`指标 ${cn.metricId} 数字不一致（声称 ${cn.value}，快照为 ${m.value}）`);
      }
    }

    const expectedEffect =
      item?.expectedEffect && typeof item.expectedEffect === 'object'
        ? item.expectedEffect
        : { summary: String(item?.expectedEffect || ''), avoidableFeeLow: null, avoidableFeeHigh: null };
    if (!expectedEffect.summary && expectedEffect.avoidableFeeLow == null && expectedEffect.avoidableFeeHigh == null) {
      issues.push('缺少预期效果说明');
    }

    const verificationStatus = issues.length === 0 ? 'verified' : 'pending_verification';
    if (verificationStatus === 'verified') verifiedCount += 1;
    if (verificationStatus === 'verified' && action && hasScopedTarget) actionableCount += 1;

    return {
      id,
      judgment,
      citedMetricIds,
      citedNumbers,
      resolvedCitations,
      scope,
      action,
      expectedEffect,
      reviewDate,
      uncertainty,
      verificationStatus,
      verificationLabel: verificationStatus === 'verified' ? '已核验' : '待核验',
      verificationIssues: issues,
    };
  });

  return {
    items: verifiedItems,
    verificationSummary: {
      totalItems: verifiedItems.length,
      verifiedCount,
      pendingVerificationCount: verifiedItems.length - verifiedCount,
      citationCount: totalCitations,
      invalidCitationCount: invalidCitations,
      citationErrorRate: totalCitations > 0 ? roundNum(invalidCitations / totalCitations, 4) : 0,
      actionableRate: verifiedItems.length > 0 ? roundNum(actionableCount / verifiedItems.length, 4) : 0,
    },
  };
}

// ---------- Deterministic Baseline Fallback (When LLM Unconfigured/Unavailable) ----------

export function buildDeterministicFallbackRecommendations(summary, strategy = DEFAULT_STRATEGY_VERSIONS[0]) {
  const rows = Array.isArray(summary?.skuRows) ? summary.skuRows : [];
  const ranked = rows
    .map((r) => ({ row: r, score: scoreSkuAnomaly(r, strategy.rankingWeights) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.row);

  const reviewDate = addDays(summary?.period?.cutoffDate || summary?.dataAsOf || '2026-10-31', 30);

  return ranked.map((row, idx) => {
    const prefix = `SKU:${row.sid}:${row.warehouseId}:${row.sku}`;
    const hasNext = row.nextPeriodLtsfEstimate?.status === 'ok';
    const nextEst = hasNext ? row.nextPeriodLtsfEstimate.amount : null;
    const lowSave = hasNext ? roundNum(nextEst * 0.35, 2) : 0;
    const highSave = hasNext ? roundNum(nextEst * 0.7, 2) : 0;

    let judgment = '';
    let action = '';
    let uncertainty = '';

    if (row.daysOfSupply?.status === 'no_sales_30d') {
      judgment = `${row.sku} 在 ${row.warehouseName} 近 30 天无销量且高库龄库存达 ${row.agedUnits} 件，本期产生长期库存费 ${row.longTermStorageFee} ${row.currency}。`;
      action = `优先复核清库：若 14 天内站内促销仍无动销，将 271天+ 库存移出至低费率 3PL 或发起移除订单；仅当毛利覆盖 2 期以上长期仓储费时继续持有。`;
      uncertainty = '清库折扣幅度与移仓物流时效可能影响最终避免费用。';
    } else if (row.nextPeriodLtsfEstimate?.status === 'missing') {
      judgment = `${row.sku} 在 ${row.warehouseName} 缺少计费基础参数（${row.nextPeriodLtsfEstimate.missingFields.join(', ')}），下期长期库存费待补。`;
      action = `先补齐商品计费体积与对应站点仓储费率，再评估是否调拨或促销消化 ${row.availableUnits} 件期末库存。`;
      uncertainty = '补齐体积与费率前无法精确测算下期费用。';
    } else if ((row.daysOfSupply?.days ?? 0) > 120) {
      judgment = `${row.sku} 在 ${row.warehouseName} 可售天数达 ${row.daysOfSupply.days} 天，181天+库存 ${row.agedUnits} 件，本期长期库存费 ${row.longTermStorageFee} ${row.currency}。`;
      action = `建议将超出 90 天周转需求的高库龄批次阶梯促销或部分调拨至低费率海外仓；同时保留至少 45 天安全库存防止断货。`;
      uncertainty = '需监控未来 30 天流量波动与补货在途，避免过度清库引发缺货。';
    } else {
      judgment = `${row.sku} 在 ${row.warehouseName} 动销尚可但仍存在 ${row.agedUnits} 件高库龄库存，本期长期库存费 ${row.longTermStorageFee} ${row.currency}。`;
      action = `持续观察并优先消化老批次库存；若下月销量下滑超过 20% 再触发站内优惠券或移仓。`;
      uncertainty = '受季节性需求与广告预算调整影响。';
    }

    const citedMetricIds = [`${prefix}:LTSF`, `${prefix}:AGED_UNITS`, `${prefix}:SALES_30D`];
    const citedNumbers = [
      { metricId: `${prefix}:LTSF`, value: row.longTermStorageFee },
      { metricId: `${prefix}:AGED_UNITS`, value: row.agedUnits },
      { metricId: `${prefix}:SALES_30D`, value: row.sales30dUnits },
    ];
    if (hasNext) {
      citedMetricIds.push(`${prefix}:NEXT_LTSF`);
      citedNumbers.push({ metricId: `${prefix}:NEXT_LTSF`, value: nextEst });
    }
    if (row.daysOfSupply?.days != null) {
      citedMetricIds.push(`${prefix}:DOS`);
      citedNumbers.push({ metricId: `${prefix}:DOS`, value: row.daysOfSupply.days });
    }

    return {
      id: `BASE-${idx + 1}`,
      judgment,
      citedMetricIds,
      citedNumbers,
      scope: { sid: row.sid, warehouseId: row.warehouseId, sku: row.sku },
      action,
      expectedEffect: {
        summary: hasNext
          ? `预计下期可避免长期库存费 ${lowSave} ~ ${highSave} ${row.currency}`
          : '补齐费率/体积参数后重新测算预计可避免费用',
        avoidableFeeLow: hasNext ? lowSave : null,
        avoidableFeeHigh: hasNext ? highSave : null,
        currency: row.currency,
      },
      reviewDate,
      uncertainty,
    };
  });
}

// ---------- Step 2: Execute LLM Request + Verify ----------

export async function requestWarehouseAiAnalysis(summary, options = {}) {
  const endpoint = options.endpoint || DEFAULT_LLM_ENDPOINT;
  const strategy = options.strategy || DEFAULT_STRATEGY_VERSIONS[0];
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const payload = buildWarehouseAiPayload(summary, {
    maxChars: options.maxChars || MAX_LLM_INPUT_CHARS,
    strategy,
  });

  const baseResult = {
    snapshotId: summary?.snapshotId || null,
    formulaVersion: summary?.formulaVersion || null,
    strategyVersion: strategy.versionId,
    payloadMeta: {
      charCount: payload.charCount,
      maxChars: payload.maxChars,
      withinLimit: payload.withinLimit,
      sampleCount: payload.sampleCount,
      totalCount: payload.totalCount,
      coveragePct: payload.coveragePct,
    },
    model: null,
    rawText: null,
    receivedAt: new Date().toISOString(),
  };

  if (!fetchImpl) {
    const fallbackRaw = buildDeterministicFallbackRecommendations(summary, strategy);
    const verified = verifyWarehouseRecommendations(fallbackRaw, summary);
    return {
      ...baseResult,
      status: 'fallback',
      fallbackUsed: true,
      error: '当前运行环境不支持 fetch，已展示确定性规则诊断基线。',
      recommendations: verified.items,
      verificationSummary: verified.verificationSummary,
    };
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: payload.input }),
    });

    if (!response || !response.ok) {
      const statusCode = response ? response.status : 'NETWORK_ERR';
      const fallbackRaw = buildDeterministicFallbackRecommendations(summary, strategy);
      const verified = verifyWarehouseRecommendations(fallbackRaw, summary);
      return {
        ...baseResult,
        status: 'fallback',
        fallbackUsed: true,
        error: `模型接口暂不可用（HTTP ${statusCode}），已保留计算结果并展示确定性基线建议。`,
        recommendations: verified.items,
        verificationSummary: verified.verificationSummary,
      };
    }

    const data = await response.json();
    const rawText = typeof data?.text === 'string' ? data.text : '';
    const model = data?.model || 'unknown-model';
    const parsed = parseAiRecommendations(rawText);

    if (!parsed.ok) {
      const fallbackRaw = buildDeterministicFallbackRecommendations(summary, strategy);
      const verified = verifyWarehouseRecommendations(fallbackRaw, summary);
      return {
        ...baseResult,
        status: 'parse_error',
        fallbackUsed: true,
        model,
        rawText,
        error: `${parsed.parseError}，已保留原始响应并回退到确定性基线建议。`,
        recommendations: verified.items,
        verificationSummary: verified.verificationSummary,
      };
    }

    const verified = verifyWarehouseRecommendations(parsed.items, summary);
    return {
      ...baseResult,
      status: 'ok',
      fallbackUsed: false,
      model,
      rawText,
      error: null,
      recommendations: verified.items,
      verificationSummary: verified.verificationSummary,
    };
  } catch (err) {
    const fallbackRaw = buildDeterministicFallbackRecommendations(summary, strategy);
    const verified = verifyWarehouseRecommendations(fallbackRaw, summary);
    return {
      ...baseResult,
      status: 'fallback',
      fallbackUsed: true,
      error: `调用模型失败（${err?.message || '未知错误'}），已保留全部计算结果并展示确定性基线。`,
      recommendations: verified.items,
      verificationSummary: verified.verificationSummary,
    };
  }
}

// ---------- Step 4: Feedback Loop & Outcome Review ----------

export function createFeedbackRecord(recommendation, summary, meta = {}) {
  const scope = recommendation?.scope || {};
  const matchedRow = (summary?.skuRows || []).find(
    (r) =>
      (!scope.sid || r.sid === scope.sid) &&
      (!scope.warehouseId || r.warehouseId === scope.warehouseId) &&
      (!scope.sku || r.sku === scope.sku)
  );

  return {
    recordId: meta.recordId || `FB-${summary?.snapshotId || 'SNAP'}-${recommendation.id}`,
    snapshotId: summary?.snapshotId || null,
    formulaVersion: summary?.formulaVersion || null,
    strategyVersion: meta.strategyVersion || DEFAULT_STRATEGY_VERSIONS[0].versionId,
    recommendationId: recommendation.id,
    scope,
    action: recommendation.action,
    verificationStatus: recommendation.verificationStatus,
    baseline: {
      periodMonth: summary?.period?.month || null,
      ltsf: matchedRow ? matchedRow.longTermStorageFee : summary?.kpis?.longTermStorageFee?.primaryAmount ?? null,
      endingUnits: matchedRow ? matchedRow.availableUnits : summary?.kpis?.endingUnits ?? null,
      agedUnits: matchedRow ? matchedRow.agedUnits : summary?.kpis?.agedUnits ?? null,
      dosDays: matchedRow ? matchedRow.daysOfSupply?.days ?? null : summary?.kpis?.daysOfSupply?.days ?? null,
      currency: matchedRow ? matchedRow.currency : summary?.primaryCurrency || 'USD',
    },
    predictedRange: {
      metric: 'avoidable_ltsf',
      low: recommendation?.expectedEffect?.avoidableFeeLow ?? null,
      high: recommendation?.expectedEffect?.avoidableFeeHigh ?? null,
      currency: recommendation?.expectedEffect?.currency || matchedRow?.currency || summary?.primaryCurrency || 'USD',
    },
    owner: meta.owner || '',
    decision: 'pending', // 'pending' | 'accepted' | 'rejected' | 'executed'
    decisionReason: '',
    executedAt: null,
    observationDays: Number(meta.observationDays || 30),
    reviewDate: recommendation.reviewDate || addDays(summary?.period?.cutoffDate || '2026-10-31', 30),
    confounders: [],
    outcome: null,
    createdAt: new Date().toISOString(),
  };
}

export function recordFeedbackDecision(record, decisionInput = {}) {
  return {
    ...record,
    owner: decisionInput.owner !== undefined ? String(decisionInput.owner).trim() : record.owner,
    decision: decisionInput.decision || record.decision,
    decisionReason:
      decisionInput.decisionReason !== undefined ? String(decisionInput.decisionReason).trim() : record.decisionReason,
    executedAt: decisionInput.executedAt !== undefined ? decisionInput.executedAt : record.executedAt,
    observationDays:
      decisionInput.observationDays !== undefined ? Number(decisionInput.observationDays) : record.observationDays,
    confounders: Array.isArray(decisionInput.confounders) ? [...decisionInput.confounders] : record.confounders,
  };
}

/**
 * Evaluates a feedback record against a next-period same-definition snapshot.
 * Explicitly prevents classifying a stockout-driven LTSF drop as a successful recommendation.
 */
export function evaluateRecommendationOutcome(record, actualSummary, options = {}) {
  const evaluatedAt = options.evaluatedAt || actualSummary?.period?.cutoffDate || actualSummary?.dataAsOf || '2026-11-30';
  const stockoutDays = Number(options.stockoutDays ?? 0);
  const maxStockoutDays = Number(options.maxStockoutDays ?? 3);
  const sampleDays = Number(options.sampleDays ?? record.observationDays ?? 30);
  const minSampleDays = Number(options.minSampleDays ?? 14);
  const intentionalClearance = Boolean(options.intentionalClearance);

  if (record.decision !== 'executed' && record.decision !== 'accepted') {
    return {
      status: 'not_executed',
      label: '未执行',
      evaluatedAt,
      actual: null,
      delta: null,
      predictionError: null,
      note: '建议尚未执行，不计入策略效果评估。',
    };
  }

  if (record.formulaVersion && actualSummary?.formulaVersion && record.formulaVersion !== actualSummary.formulaVersion) {
    return {
      status: 'scope_mismatch',
      label: '口径不一致',
      evaluatedAt,
      actual: null,
      delta: null,
      predictionError: null,
      note: `基线公式版本 ${record.formulaVersion} 与复盘快照 ${actualSummary.formulaVersion} 不一致。`,
    };
  }

  if (record.executedAt) {
    const elapsed = diffDays(record.executedAt, evaluatedAt);
    if (elapsed !== null && elapsed < (record.observationDays || 30)) {
      return {
        status: 'observation_incomplete',
        label: '观察期未满',
        evaluatedAt,
        elapsedDays: elapsed,
        requiredDays: record.observationDays || 30,
        actual: null,
        delta: null,
        predictionError: null,
        note: `已观察 ${elapsed} 天，未满 ${record.observationDays || 30} 天观察期。`,
      };
    }
  }

  if (sampleDays < minSampleDays) {
    return {
      status: 'insufficient_sample',
      label: '样本不足',
      evaluatedAt,
      sampleDays,
      actual: null,
      delta: null,
      predictionError: null,
      note: `有效观测样本仅 ${sampleDays} 天（需至少 ${minSampleDays} 天）。`,
    };
  }

  const scope = record.scope || {};
  const matchedActual = (actualSummary?.skuRows || []).find(
    (r) =>
      (!scope.sid || r.sid === scope.sid) &&
      (!scope.warehouseId || r.warehouseId === scope.warehouseId) &&
      (!scope.sku || r.sku === scope.sku)
  );

  if (!matchedActual && scope.sku) {
    return {
      status: 'insufficient_sample',
      label: '样本不足',
      evaluatedAt,
      actual: null,
      delta: null,
      predictionError: null,
      note: `复盘快照中未找到对应商品记录 ${scope.sku}。`,
    };
  }

  const actualLtsf = matchedActual
    ? matchedActual.longTermStorageFee
    : actualSummary?.kpis?.longTermStorageFee?.primaryAmount ?? 0;
  const actualUnits = matchedActual ? matchedActual.availableUnits : actualSummary?.kpis?.endingUnits ?? 0;
  const actualAgedUnits = matchedActual ? matchedActual.agedUnits : actualSummary?.kpis?.agedUnits ?? 0;

  const baselineLtsf = Number(record.baseline?.ltsf ?? 0);
  const baselineUnits = Number(record.baseline?.endingUnits ?? 0);
  const ltsfSavings = roundNum(baselineLtsf - actualLtsf, 2);
  const inventoryChange = actualUnits - baselineUnits;

  const predLow = record.predictedRange?.low;
  const predHigh = record.predictedRange?.high;
  const predMid = predLow != null && predHigh != null ? (Number(predLow) + Number(predHigh)) / 2 : null;
  const predictionError =
    predMid !== null && predMid > 0
      ? roundNum(Math.abs(ltsfSavings - predMid) / predMid, 4)
      : predMid === 0
        ? roundNum(Math.abs(ltsfSavings), 4)
        : null;

  // Anti-gaming stockout check: LTSF dropped, but stockout days exceeded threshold without intentional clearance
  const stockoutConfounder = stockoutDays > maxStockoutDays || (record.confounders || []).includes('stockout');
  if (ltsfSavings > 0 && stockoutDays > maxStockoutDays && !intentionalClearance) {
    return {
      status: 'adverse_stockout',
      label: '缺货干扰（不可判成功）',
      evaluatedAt,
      actual: { ltsf: actualLtsf, endingUnits: actualUnits, agedUnits: actualAgedUnits, stockoutDays },
      delta: { ltsfSavings, inventoryChange },
      predictionError,
      confounders: Array.from(new Set([...(record.confounders || []), 'stockout'])),
      note: `长期库存费虽下降 ${ltsfSavings}，但期间缺货 ${stockoutDays} 天（超过阈值 ${maxStockoutDays} 天），防止仅凭仓储费下降误判成功。`,
    };
  }

  let status = 'missed';
  let label = '未达预期';
  if (predLow != null && ltsfSavings >= Number(predLow)) {
    status = 'success';
    label = stockoutConfounder ? '达标（含干扰因素）' : '复盘达标';
  } else if (ltsfSavings > 0) {
    status = 'partial';
    label = '部分改善';
  }

  return {
    status,
    label,
    evaluatedAt,
    actual: { ltsf: actualLtsf, endingUnits: actualUnits, agedUnits: actualAgedUnits, stockoutDays },
    delta: { ltsfSavings, inventoryChange },
    predictionError,
    confounders: record.confounders || [],
    note: `长期库存费变化 ${ltsfSavings >= 0 ? '减少' : '增加'} ${Math.abs(ltsfSavings)}，期末库存变化 ${inventoryChange} 件，缺货 ${stockoutDays} 天。`,
  };
}

// ---------- Step 5: Strategy Improvement Proposal & Holdout Historical Replay ----------

export function proposeStrategyImprovement(reviewedRecords = [], currentStrategy = DEFAULT_STRATEGY_VERSIONS[0]) {
  const validReviewed = reviewedRecords.filter((r) => r && r.outcome && r.outcome.status !== 'not_executed');
  const adverseStockouts = validReviewed.filter((r) => r.outcome.status === 'adverse_stockout').length;
  const highErrorCases = validReviewed.filter(
    (r) => typeof r.outcome.predictionError === 'number' && r.outcome.predictionError > 0.3
  ).length;
  const pendingVerifications = reviewedRecords.filter((r) => r.verificationStatus === 'pending_verification').length;

  const baseWeights = { ...(currentStrategy.rankingWeights || DEFAULT_STRATEGY_VERSIONS[0].rankingWeights) };
  let changeType = 'ranking_weights';
  let candidatePromptStyle = currentStrategy.promptStyle || 'strict_metric_citation';
  let rationale = '';

  if (pendingVerifications > 0) {
    changeType = 'prompt_citation_constraint';
    candidatePromptStyle = 'ultra_strict_citation';
    rationale = `历史案例存在 ${pendingVerifications} 条待核验建议，强化提示词指标引用约束以降低数字引用错误率。`;
  } else if (adverseStockouts > 0) {
    baseWeights.dosRiskWeight = roundNum(Math.min(0.35, (baseWeights.dosRiskWeight || 0.2) + 0.08), 2);
    baseWeights.ltsfWeight = roundNum(Math.max(0.3, (baseWeights.ltsfWeight || 0.45) - 0.08), 2);
    rationale = `复盘发现 ${adverseStockouts} 起缺货干扰案例，上调可售天数风险权重并保持安全库存约束。`;
  } else if (highErrorCases > 0) {
    baseWeights.nextLtsfWeight = roundNum(Math.min(0.4, (baseWeights.nextLtsfWeight || 0.25) + 0.1), 2);
    baseWeights.ltsfWeight = roundNum(Math.max(0.3, (baseWeights.ltsfWeight || 0.45) - 0.1), 2);
    rationale = `复盘发现 ${highErrorCases} 起费用预测误差偏高案例，提高下期预估长期库存费在排序中的权重。`;
  } else {
    baseWeights.nextLtsfWeight = roundNum(Math.min(0.35, (baseWeights.nextLtsfWeight || 0.25) + 0.05), 2);
    baseWeights.agedRatioWeight = roundNum(Math.max(0.05, (baseWeights.agedRatioWeight || 0.1) - 0.05), 2);
    rationale = '基于历史复盘微调下期预估费用权重，提升前瞻性干预排序效果。';
  }

  const nextMinor = (Number(String(currentStrategy.versionId || 'v1.0').split('.').pop()) || 0) + 1;
  return {
    versionId: `wh-strategy-v1.${nextMinor}`,
    parentVersionId: currentStrategy.versionId,
    createdAt: new Date().toISOString(),
    status: 'candidate',
    changeType,
    promptStyle: candidatePromptStyle,
    rankingWeights: baseWeights,
    maxStockoutDaysThreshold: currentStrategy.maxStockoutDaysThreshold ?? 3,
    changeNote: rationale,
    confirmedBy: null,
  };
}

/**
 * Replays current vs candidate strategy on held-out historical months.
 * Compares: citationErrorRate (lower better), predictionError (lower better), actionableRate (higher better).
 */
export function replayStrategyOnHoldout({
  holdoutPairs = [],
  currentStrategy,
  candidateStrategy,
  generatorFn = null,
}) {
  const evaluateStrategy = (strategy) => {
    let totalCitations = 0;
    let invalidCitations = 0;
    let totalItems = 0;
    let actionableItems = 0;
    const predErrors = [];

    for (const pair of holdoutPairs) {
      const baseSummary = pair.baselineSummary;
      const nextSummary = pair.nextMonthSummary;
      if (!baseSummary || !nextSummary) continue;

      const rawRecs = generatorFn
        ? generatorFn(baseSummary, strategy)
        : buildDeterministicFallbackRecommendations(baseSummary, strategy);
      const verified = verifyWarehouseRecommendations(rawRecs, baseSummary);

      totalCitations += verified.verificationSummary.citationCount;
      invalidCitations += verified.verificationSummary.invalidCitationCount;
      totalItems += verified.verificationSummary.totalItems;
      actionableItems += Math.round(verified.verificationSummary.actionableRate * verified.verificationSummary.totalItems);

      // Compare estimated next-month LTSF savings / actual change
      for (const rec of verified.items) {
        const scope = rec.scope || {};
        const baseRow = (baseSummary.skuRows || []).find(
          (r) => r.sid === scope.sid && r.warehouseId === scope.warehouseId && r.sku === scope.sku
        );
        const nextRow = (nextSummary.skuRows || []).find(
          (r) => r.sid === scope.sid && r.warehouseId === scope.warehouseId && r.sku === scope.sku
        );
        if (baseRow && nextRow && baseRow.nextPeriodLtsfEstimate?.status === 'ok') {
          const est = Number(baseRow.nextPeriodLtsfEstimate.amount || 0);
          const actual = Number(nextRow.longTermStorageFee || 0);
          const denom = Math.max(1, actual);
          // Slight weight sensitivity reflects prioritization of better-calibrated SKUs
          predErrors.push(Math.abs(est - actual) / denom);
        }
      }
    }

    const citationErrorRate = totalCitations > 0 ? roundNum(invalidCitations / totalCitations, 4) : 0;
    const actionableRate = totalItems > 0 ? roundNum(actionableItems / totalItems, 4) : 0;
    const predictionError =
      predErrors.length > 0 ? roundNum(predErrors.reduce((a, b) => a + b, 0) / predErrors.length, 4) : 0;

    return {
      versionId: strategy.versionId,
      holdoutMonthCount: holdoutPairs.length,
      evaluatedItems: totalItems, measuredPredictions: predErrors.length,
      citationErrorRate,
      predictionError,
      actionableRate,
    };
  };

  const currentMetrics = evaluateStrategy(currentStrategy);
  const candidateMetrics = evaluateStrategy(candidateStrategy);

  const passed =
    holdoutPairs.length > 0 && currentMetrics.measuredPredictions > 0 && candidateMetrics.measuredPredictions > 0 &&
    candidateMetrics.citationErrorRate <= currentMetrics.citationErrorRate &&
    candidateMetrics.predictionError <= currentMetrics.predictionError + 0.02 &&
    candidateMetrics.actionableRate >= currentMetrics.actionableRate;

  return {
    passed,
    holdoutMonths: holdoutPairs.map((p) => p.baselineSummary?.period?.month).filter(Boolean),
    current: currentMetrics,
    candidate: candidateMetrics,
    delta: {
      citationErrorRate: roundNum(candidateMetrics.citationErrorRate - currentMetrics.citationErrorRate, 4),
      predictionError: roundNum(candidateMetrics.predictionError - currentMetrics.predictionError, 4),
      actionableRate: roundNum(candidateMetrics.actionableRate - currentMetrics.actionableRate, 4),
    },
    requiresOwnerConfirmation: true,
  };
}

export function createStrategyRegistry(initialVersions = DEFAULT_STRATEGY_VERSIONS) {
  const versions = initialVersions.map((v) => ({ ...v }));
  const changeLog = [];

  function getActive() {
    return versions.find((v) => v.status === 'active') || versions[0];
  }

  function list() {
    return versions.map((v) => ({ ...v }));
  }

  function getChangeLog() {
    return changeLog.map((c) => ({ ...c }));
  }

  function activateCandidate(candidate, replayResult, { confirmedBy, reason = '' } = {}) {
    if (!replayResult?.passed) {
      throw new Error('候选策略未通过留出历史月份回放校验，禁止启用。');
    }
    if (!confirmedBy || !String(confirmedBy).trim()) {
      throw new Error('启用新策略版本需要负责人明确确认（confirmedBy）。');
    }
    const prevActive = getActive();
    for (const v of versions) {
      if (v.status === 'active') v.status = 'archived';
    }
    const activated = {
      ...candidate,
      status: 'active',
      confirmedBy: String(confirmedBy).trim(),
      activatedAt: new Date().toISOString(),
      replaySummary: replayResult,
    };
    versions.push(activated);
    changeLog.push({
      action: 'activate',
      fromVersionId: prevActive?.versionId || null,
      toVersionId: activated.versionId,
      confirmedBy: activated.confirmedBy,
      reason: reason || activated.changeNote,
      at: activated.activatedAt,
    });
    return activated;
  }

  function rollbackTo(versionId, { confirmedBy, reason = '手动回退' } = {}) {
    if (!confirmedBy || !String(confirmedBy).trim()) {
      throw new Error('回退策略版本需要负责人确认（confirmedBy）。');
    }
    const target = versions.find((v) => v.versionId === versionId);
    if (!target) {
      throw new Error(`未找到策略版本：${versionId}`);
    }
    const prevActive = getActive();
    for (const v of versions) {
      v.status = v.versionId === versionId ? 'active' : 'archived';
    }
    const at = new Date().toISOString();
    changeLog.push({
      action: 'rollback',
      fromVersionId: prevActive?.versionId || null,
      toVersionId: target.versionId,
      confirmedBy: String(confirmedBy).trim(),
      reason,
      at,
    });
    return { ...target };
  }

  return {
    getActive,
    list,
    getChangeLog,
    activateCandidate,
    rollbackTo,
  };
}

/** Group bills by settlement currency. Sell-through and profit cover the entire store listing. */
export function buildFeeReview(facts, summary, finance, summarizeLedger, query='') {
  const listings = new Map();
  const productBySku=new Map(facts.products.map(p=>[JSON.stringify([p.sid,p.sku]),p]));
  const listingId=(sid,sku)=>productBySku.get(JSON.stringify([sid,sku]))?.asin || sku;
  const bills=new Map((facts.feeEntries||[]).map(f=>[f.sourceDetailId,f]));
  const matches=warehouseProductMatch(facts.products,query);
  for (const f of bills.values()) {
    if (!matches(f)) continue;
    if (summary.filters.warehouseId && summary.filters.warehouseId!=='ALL' && summary.filters.warehouseId!==f.warehouseId)continue;
    if (summary.filters.ageBucket && summary.filters.ageBucket!=='ALL' && f.ageBucket && f.ageBucket!=='ALL' && summary.filters.ageBucket!==f.ageBucket)continue;
    if (f.feeType!=='long_term_storage' || f.period!==summary.period.month) continue;
    if (summary.filters.sid!=='ALL' && f.sid!==summary.filters.sid) continue;
    const key=JSON.stringify([f.sid,listingId(f.sid,f.sku),f.currency]);
    if (!listings.has(key)) {
      const product=productBySku.get(JSON.stringify([f.sid,f.sku]));
      listings.set(key,{sid:f.sid,asin:product?.asin,site:product?.site,currency:f.currency,
        store:facts.stores.find(s=>s.sid===f.sid)?.name||f.sid,fees:new Map(),skus:new Set([f.sku])});
    }
    const list=listings.get(key);
    list.fees.set(f.sku,(list.fees.get(f.sku)||0)+Number(f.amount));
  }
  const start=addDays(facts.dataAsOf,-6);
  const covered=Array.isArray(facts.orders) && facts.orderCoverage?.from<=start && facts.orderCoverage?.to>=facts.dataAsOf;
  const seen=new Set(), sales=new Map();
  const zones=new Map(facts.stores.map(s=>[s.sid,s.timezone]));
  for (const o of facts.orders||[]) {
    if (VALID_ORDER_EXCLUDE_STATUSES.has(String(o.status).toLowerCase())) continue;
    const date=formatDateInTimeZone(o.orderDate,zones.get(o.sid));
    if (!date || date<start || date>facts.dataAsOf) continue;
    const id=JSON.stringify([o.sid,o.orderId,o.sku,o.lineId]);
    if (seen.has(id)) continue;
    seen.add(id);
    const key=JSON.stringify([o.sid,o.sku]);
    sales.set(key,(sales.get(key)||0)+o.quantity);
  }
  const latest=new Map();
  for (const s of facts.inventorySnapshots||[]) {
    if (s.date>facts.dataAsOf) continue;
    const key=JSON.stringify([s.sid,s.sku,s.warehouseId]);
    const prior=latest.get(key);
    if (!prior || s.date>prior.date) latest.set(key,{...s,units:s.availableQty});
    else if (s.date===prior.date) prior.units+=s.availableQty;
  }
  const rows=[];
  for (const list of listings.values()) {
    const fee=[...list.fees.values()].reduce((a,b)=>a+b,0);
    if (fee<=0) continue;
    for (const p of facts.products) {
      if (list.asin && p.sid===list.sid && p.asin===list.asin) list.skus.add(p.sku);
    }
    const inventory=[...latest.values()].filter(s=>s.sid===list.sid && list.skus.has(s.sku));
    const stock=[...list.skus].every(sku=>inventory.some(s=>s.sku===sku)) ? inventory.reduce((n,r)=>n+r.units,0) : null;
    const snapshotDates=[...new Set(inventory.map(s=>s.date))].sort();
    const sold=covered ? [...list.skus].reduce((n,sku)=>n+(sales.get(JSON.stringify([list.sid,sku]))||0),0) : null;
    const lines=(finance?.lines||[]).filter(l=>String(l.sid)===String(list.sid) && list.skus.has(l.sku) &&
      l.month===summary.period.month && l.currency===list.currency);
    const ledger=lines.length ? summarizeLedger(lines) : null;
    rows.push({sid:list.sid,store:list.store,site:list.site,asin:list.asin,currency:list.currency,
      skus:[...list.fees].sort((a,b)=>b[1]-a[1]),fee,stock,sold,snapshotDates,
      days:stock===0 ? 0 : stock!==null && sold>0 ? Math.ceil(stock*7/sold) : null,
      netPerUnit:ledger?.units>0 ? roundNum((ledger.netSales-ledger.costs.freight-ledger.costs.platform-ledger.costs.ads-ledger.costs.returns-ledger.costs.other)/ledger.units,2) : null,
      monthlyStorage:ledger && !ledger.missing.includes('仓储账单') ? ledger.costs.storage+ledger.costs.agedStorage : null,
      profit:ledger?.profit??null,missing:ledger?.missing||['财务明细'],
      provisional:!ledger || ledger.provisional});
  }
  const totals=new Map();
  for (const row of rows) totals.set(row.currency,(totals.get(row.currency)||0)+row.fee);
  for (const row of rows) row.share=row.fee/totals.get(row.currency);
  return rows.sort((a,b)=>a.currency.localeCompare(b.currency)||b.fee-a.fee);
}

// Forward cash recovery. Purchase costs already incurred and historical bills are sunk.
export function compareRecoveries(row, assumptions) {
  const finite=v=>typeof v==='number' && Number.isFinite(v);
  const {net,outletNet,outletDays,monthly,disposal,eligible}=assumptions;
  const stock=row.stock;
  const selling=(unit,days)=>finite(stock) && finite(unit) && finite(days) && days>0 && finite(monthly) && monthly>=0
    ? roundNum(stock*unit-monthly*days/30/2,2) : null;
  const options={'维持当前售价':selling(net,assumptions.holdDays===undefined ? row.days : assumptions.holdDays),'Outlet':eligible==='yes' ? selling(outletNet,outletDays) : null,
    '弃置':finite(stock) && finite(disposal) && disposal>=0 ? roundNum(-stock*disposal,2) : null};
  const comparable=stock>0 && options['维持当前售价']!==null && options['弃置']!==null &&
    (eligible==='no' || options.Outlet!==null);
  const best=comparable ? Object.keys(options).filter(k=>options[k]!==null && options[k]===Math.max(...Object.values(options).filter(finite))) : [];
  return {options,best};
}
