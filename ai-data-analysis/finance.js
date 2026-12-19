import {productDrillUrl} from './product-scope.mjs';
import {compareFinanceRevision, financeReviewCostGaps, financeReviewKey} from './finance-reconciliation.mjs';
/**
 * Finance Command Dashboard Controller (ES Module)
 * Connects shared ledger projection (`summarize` from ./finance-ledger.mjs),
 * breakeven/scenario simulator (./finance-scenario.mjs), and AI closed-loop
 * analysis/verification/replay (./finance-ai.mjs).
 */

import {
  summarize, requiredSaleCosts, criticalCostIssues, financeAlertGroups, financePriorityNames,
  financeTableNumber, financeTableFilter, financeSourceEntries, financeOriginUrl,
  publishedFinanceAdviceEvidence, publishedFinanceEntryKey,
} from './finance-ledger.mjs';
import {
  buildStandardScenarios,
  deriveScenarioParamsFromSummary,
  roundMoney,
} from './finance-scenario.mjs';
import {
  buildAnalysisSnapshot,
  buildLlmPayload,
  requestFinanceAnalysis,
  recheckFinanceCostEvidence,
  createAdviceRecord,
  recordAdviceDecision,
  evaluateReviewOutcome,
  proposeStrategyCandidate,
  replayStrategyOnHistory,
  attachReplayReport,
  activateStrategyVersion,
  rollbackStrategyVersion,
  loadAiState,
  rememberFinanceAnalysis,
  saveAiState,
} from './finance-ai.mjs';

const COST_LAYERS = [
  { key: 'purchase', label: '采购成本', color: '#38bdf8' },
  { key: 'freight', label: '物流履约', color: '#60a5fa' },
  { key: 'storageAll', label: '仓储及长期', color: '#a78bfa' },
  { key: 'platform', label: '平台费', color: '#f59e0b' },
  { key: 'ads', label: '广告费', color: '#f43f5e' },
  { key: 'returns', label: '退货处理', color: '#fb7185' },
  { key: 'other', label: '其他费用', color: '#2dd4bf' },
];

const CURRENCY_SYMBOLS = {
  USD: '$',
  GBP: '£',
  EUR: '€',
  CNY: '¥',
  JPY: '¥',
  CAD: 'CA$',
  AUD: 'A$',
};

const state = {
  finance: null,
  filters: {
    month: '',
    sid: 'ALL',
    currency: 'ALL',
    sku: '',
  },
  activeChartCurrency: '',
  focusedSkuKey: null, // `${sid}::${sku}`
  rawCostFilter: 'all',
  rawSearch: '',
  animPaused: false,
  reduceMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false,
  tableView: false,
  scenarioOverride: null,
  latestSnapshot: null,
  latestScenarios: null,
  aiState: loadAiState(),
  aiRequest: null,
  aiBanner: null,
  chart3d: {
    yaw: -0.58,
    pitch: 0.44,
    dragging: false,
    lastX: 0,
    lastY: 0,
    bars: [],
    hitBoxes: [],
    hoveredKey: null,
    rafId: null,
  },
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function hasMissing(missingList, keyword) {
  if (!Array.isArray(missingList)) return false;
  const k = String(keyword).toLowerCase();
  return missingList.some((m) => String(m).toLowerCase().includes(k));
}

function formatCurrency(val, currency = '', isMissing = false) {
  if (isMissing || val === null || val === undefined || !Number.isFinite(Number(val))) {
    return '待补';
  }
  const num = Number(val);
  const sym = CURRENCY_SYMBOLS[currency] || (currency ? `${currency} ` : '');
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num).toLocaleString('zh-CN', {
    minimumFractionDigits: currency === 'JPY' ? 0 : 2,
    maximumFractionDigits: currency === 'JPY' ? 0 : 2,
  });
  return `${sign}${sym}${abs}`;
}

function formatPct(ratio, digits = 1) {
  if (ratio === null || ratio === undefined || !Number.isFinite(Number(ratio))) return '待补';
  return `${(Number(ratio) * 100).toFixed(digits)}%`;
}

function formatInt(val, isMissing = false) {
  if (isMissing || val === null || val === undefined || !Number.isFinite(Number(val))) {
    return '待补';
  }
  return Math.round(Number(val)).toLocaleString('zh-CN');
}

function monthRangeText(month, shops, sid) {
  const shop = sid !== 'ALL' ? (shops || []).find((s) => s.sid === sid) : null;
  const tz = shop?.timezone || ({UK:'Europe/London',JP:'Asia/Tokyo',US:'America/Los_Angeles'})[shop?.site] || '各店铺当地日期';
  const through = m => [endOfMonth(m),state.finance?.asOf || endOfMonth(m)].sort()[0];
  if (!month || month === 'ALL') {
    const months = state.finance?.months || [];
    if (months.length === 0) return `待补 (${tz})`;
    const sorted = [...months].sort();
    return `${sorted[0]}-01 至 ${through(sorted[sorted.length - 1])} (${tz})`;
  }
  if (/^\d{4}-\d{2}$/.test(month)) {
    return `${month}-01 至 ${through(month)} (${tz})`;
  }
  return `${month} (${tz})`;
}

function endOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const lastDay = new Date(y, m, 0).getDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

function isUnallocatedLine(line) {
  return Boolean(
    line?.unallocated ||
      !line?.sku ||
      line.sku === '待分摊' || line.sku === '__UNALLOCATED__' ||
      line.sku === 'UNALLOCATED',
  );
}

/**
 * Load finance snapshot from window.systemData or same-origin GET /api/workspace.
 * Never fabricates fake financial data.
 */
async function loadFinanceData() {
  if (window.systemData?.finance && Array.isArray(window.systemData.finance.lines)) {
    return identifyFinanceLines(window.systemData.finance, window.systemData);
  }
  try {
    const res = await fetch('/api/workspace?module=finance', { credentials: 'same-origin' });
    if (res.ok) {
      const payload = await res.json();
      const fin =
        payload?.finance ||
        payload?.data?.finance ||
        payload?.systemData?.finance ||
        null;
      if (fin && Array.isArray(fin.lines)) {
        window.systemData = { ...(window.systemData || {}), finance: fin };
        return identifyFinanceLines(fin, payload.data || payload.systemData || payload);
      }
    }
  } catch {
    // Keep empty state cleanly without fabricating data
  }
  return window.systemData?.finance || null;
}

function detectLatestOrderMonth(finance) {
  const lines = Array.isArray(finance?.lines) ? finance.lines : [];
  const orderMonths = [
    ...new Set(
      lines
        .filter((l) => (toNum(l.units, 0) > 0 || toNum(l.sales, 0) > 0) && l.month)
        .map((l) => String(l.month)),
    ),
  ].sort();
  if (orderMonths.length > 0) return orderMonths[orderMonths.length - 1];

  const declared = Array.isArray(finance?.months) ? [...finance.months].sort() : [];
  if (declared.length > 0) return declared[declared.length - 1];

  const anyMonths = [...new Set(lines.map((l) => l.month).filter(Boolean))].sort();
  return anyMonths.length > 0 ? anyMonths[anyMonths.length - 1] : 'ALL';
}

function readInitialUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const sid = params.get('sid');
  const month = params.get('month');
  const currency = params.get('currency');
  const sku = params.get('sku');
  if (sid) state.filters.sid = sid;
  if (month) state.filters.month = month;
  if (currency) state.filters.currency = currency;
  if (sku) state.filters.sku = sku;
}

function syncUrlParams() {
  try {
    const url = new URL(window.location.href);
    if (state.filters.sid && state.filters.sid !== 'ALL') {
      url.searchParams.set('sid', state.filters.sid);
    } else {
      url.searchParams.delete('sid');
    }
    if (state.filters.month && state.filters.month !== 'ALL') {
      url.searchParams.set('month', state.filters.month);
    } else {
      url.searchParams.delete('month');
    }
    if (state.filters.currency && state.filters.currency !== 'ALL') {
      url.searchParams.set('currency', state.filters.currency);
    } else {
      url.searchParams.delete('currency');
    }
    if (state.filters.sku) {
      url.searchParams.set('sku', state.filters.sku);
    } else {
      url.searchParams.delete('sku');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history restrictions in sandboxed environments
  }
}

function populateFilterOptions() {
  const fin = state.finance;
  const lines = Array.isArray(fin?.lines) ? fin.lines : [];
  const shops = Array.isArray(fin?.shops) ? fin.shops : [];
  const months = [
    ...new Set([...(fin?.months || []), ...lines.map((l) => l.month).filter(Boolean)]),
  ].sort();
  const currencies = [
    ...new Set([
      ...shops.map((s) => s.currency).filter(Boolean),
      ...lines.map((l) => l.currency).filter(Boolean),
    ]),
  ].sort();
  const skus = [
    ...new Set(lines.filter((l) => !isUnallocatedLine(l)).map((l) => l.sku)),
  ].sort();

  // Month select
  const monthEl = $('filter-month');
  monthEl.innerHTML =
    `<option value="ALL">全部月份</option>` +
    months
      .slice()
      .reverse()
      .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
      .join('');
  if (!state.filters.month || (state.filters.month !== 'ALL' && !months.includes(state.filters.month))) {
    state.filters.month = detectLatestOrderMonth(fin);
  }
  monthEl.value = state.filters.month;

  // Shop select
  const shopEl = $('filter-shop');
  shopEl.innerHTML =
    `<option value="ALL">全部店铺（分币种列示）</option>` +
    shops
      .map(
        (s) =>
          `<option value="${escapeHtml(s.sid)}">${escapeHtml(s.name || s.sid)} (${escapeHtml(s.sid)} · ${escapeHtml(s.currency || '')})</option>`,
      )
      .join('');
  const validSids = new Set(shops.map((s) => s.sid));
  if (state.filters.sid !== 'ALL' && !validSids.has(state.filters.sid)) {
    // Keep sid option if present in lines even when omitted from shops list
    const lineSids = new Set(lines.map((l) => l.sid));
    if (lineSids.has(state.filters.sid)) {
      shopEl.innerHTML += `<option value="${escapeHtml(state.filters.sid)}">${escapeHtml(state.filters.sid)}</option>`;
    } else {
      state.filters.sid = 'ALL';
    }
  }
  shopEl.value = state.filters.sid;

  // Currency select
  const curEl = $('filter-currency');
  curEl.innerHTML =
    `<option value="ALL">全部币种（分币种汇总）</option>` +
    currencies.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (state.filters.currency !== 'ALL' && !currencies.includes(state.filters.currency)) {
    state.filters.currency = 'ALL';
  }
  curEl.value = state.filters.currency;

  // SKU datalist
  $('filter-sku-list').innerHTML = skus
    .map((sku) => `<option value="${escapeHtml(sku)}"></option>`)
    .join('');
  $('filter-sku-input').value = state.filters.sku || '';
}

// Populate ASIN choices from the same period, shop and currency as the ledger,
// before narrowing it to any one ASIN or the free-text SKU query.
function matchesFinanceScope(line, month = state.filters.month) {
  const {sid,currency} = state.filters;
  return (!month || month === 'ALL' || String(line.month) === String(month)) &&
    (sid === 'ALL' || String(line.sid) === String(sid)) &&
    (currency === 'ALL' || String(line.currency) === String(currency));
}

function getFilteredLines(overrideMonth = null) {
  const lines = Array.isArray(state.finance?.lines) ? state.finance.lines : [];
  const targetMonth = overrideMonth !== null ? overrideMonth : state.filters.month;
  const skuNeedle = (state.filters.sku || '').trim().toLowerCase();

  return lines.filter((line) => {
    if (!matchesFinanceScope(line,targetMonth)) return false;
    if (state.asin && (line.asin || unresolved) !== state.asin) return false;
    if (skuNeedle) {
      const hay = `${line.sku || ''} ${line.asin || ''} ${line.productName || ''}`.toLowerCase();
      if (!hay.includes(skuNeedle)) return false;
    }
    return true;
  });
}

/**
 * Group lines by currency and run single-currency summarize(lines) for each.
 * NEVER passes mixed-currency lines into summarize().
 */
function summarizeByCurrency(lines) {
  const byCur = new Map();
  for (const line of lines) {
    const cur = line.currency || 'UNKNOWN';
    if (!byCur.has(cur)) byCur.set(cur, []);
    byCur.get(cur).push(line);
  }
  const result = [];
  for (const [currency, curLines] of [...byCur.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    result.push({
      currency,
      lines: curLines,
      summary: summarize(curLines),
    });
  }
  return result;
}

function buildSkuAggregates(currencyLines, currency) {
  const groups = new Map();
  const unallocated = [];

  for (const line of currencyLines) {
    if (isUnallocatedLine(line)) {
      unallocated.push(line);
      continue;
    }
    const key = `${line.sid || ''}::${line.sku}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }

  const rows = [];
  for (const [key, gLines] of groups.entries()) {
    const s = summarize(gLines);
    const first = gLines[0] || {};
    const refs = [...new Set(gLines.flatMap((l) => (Array.isArray(l.refs) ? l.refs : [])))];
    const missing = [
      ...new Set([
        ...(Array.isArray(s.missing) ? s.missing : []),
        ...gLines.flatMap((l) => (Array.isArray(l.missing) ? l.missing : [])),
      ]),
    ];
    rows.push({
      key,
      sid: first.sid || '',
      sku: first.sku || '',
      currency,
      asin: first.asin || '',
      site: first.site || '',
      url: first.url || '',
      productName: first.productName || '',
      salesBatch: first.salesBatch || first.month || '',
      batchObservedUntil: first.batchObservedUntil || state.finance?.asOf || '',
      immatureBatch: gLines.some((l) => Boolean(l.immatureBatch)),
      recoverableInventoryValue: gLines.some((l) => l.recoverableInventoryValue != null)
        ? gLines.reduce((acc, l) => acc + toNum(l.recoverableInventoryValue, 0), 0)
        : null,
      scrapLoss: gLines.some((l) => l.scrapLoss != null)
        ? gLines.reduce((acc, l) => acc + toNum(l.scrapLoss, 0), 0)
        : null,
      lines: gLines,
      summary: s,
      units: s.units,
      returnUnits: s.returnUnits,
      returnRate: s.returnRate,
      sales: s.sales,
      netSales: s.netSales,
      contribution: s.contribution,
      profit: s.profit,
      costTotal: s.costTotal,
      cashPurchase: s.cashPurchase,
      cashFreight: s.cashFreight,
      inventoryValue: s.inventoryValue,
      costs: s.costs,
      provisional: Boolean(s.provisional || missing.length > 0),
      missing,
      refs,
    });
  }

  rows.sort((a, b) => Math.abs(b.costTotal) - Math.abs(a.costTotal));

  const unallocatedSummary = unallocated.length > 0 ? summarize(unallocated) : null;
  return { rows, unallocated, unallocatedSummary };
}

function renderHeaderMeta() {
  const fin = state.finance;
  const modeBadge = $('fin-mode-badge');
  if (!fin) {
    modeBadge.textContent = '待加载';
    modeBadge.className = 'fin-badge fin-badge-warn';
    $('fin-asof').textContent = '待补';
    $('fin-snapshot-id').textContent = '待补';
    $('fin-period-range').textContent = '待补';
    $('fin-active-currency').textContent = '--';
    return;
  }

  const mode = String(fin.sourceMode || fin.dataSource || '').toLowerCase();
  const hasDemoLine = (fin.lines || []).some(
    (l) => String(l.sourceType || '').toLowerCase() === 'demo',
  );
  if (mode === 'live' || (!hasDemoLine && mode !== 'demo' && mode !== '')) {
    modeBadge.textContent = '实接数据';
    modeBadge.className = 'fin-badge fin-badge-live';
  } else {
    modeBadge.textContent = '演示数据';
    modeBadge.className = 'fin-badge fin-badge-demo';
  }

  $('fin-asof').textContent = fin.asOf || '待补';
  $('fin-snapshot-id').textContent = fin.snapshotId || '待补';
  $('fin-period-range').textContent = monthRangeText(
    state.filters.month,
    fin.shops,
    state.filters.sid,
  );
  $('fin-active-currency').textContent = state.activeChartCurrency || '--';

  const prevEl = $('fin-prev-snapshot');
  if (fin.previousSnapshot?.snapshotId) {
    prevEl.classList.remove('fin-hidden');
    prevEl.innerHTML = `上一版追溯：<strong class="mono">${escapeHtml(fin.previousSnapshot.snapshotId)}</strong>`;
  } else {
    prevEl.classList.add('fin-hidden');
  }
}

function renderCurrencyBar(currencyGroups) {
  const bar = $('fin-currency-bar');
  if (!currencyGroups || currencyGroups.length <= 1) {
    bar.classList.add('fin-hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('fin-hidden');
  const fxRates = state.finance?.fxRates || null;
  const baseCur = state.finance?.baseCurrency || '';
  let fxHtml = '';

  if (fxRates && baseCur && currencyGroups.every((g) => fxRates[g.currency]?.rate > 0)) {
    let baseNetSales = 0;
    let baseProfit = 0;
    const rateNotes = [];
    for (const g of currencyGroups) {
      const fx = fxRates[g.currency];
      baseNetSales += toNum(g.summary.netSales, 0) * fx.rate;
      baseProfit += toNum(g.summary.profit, 0) * fx.rate;
      rateNotes.push(
        `${g.currency}→${baseCur}=${fx.rate}（${fx.date || '待补'} · ${fx.source || '待补'}）`,
      );
    }
    fxHtml = `<div class="fin-fx-note">
      <strong>本位币参考汇总（${escapeHtml(baseCur)}）：</strong>
      净销售额 <span class="mono">${escapeHtml(formatCurrency(baseNetSales, baseCur))}</span> ·
      期间经营利润 <span class="mono">${escapeHtml(formatCurrency(baseProfit, baseCur))}</span> ·
      汇率依据：${escapeHtml(rateNotes.join('；'))}
    </div>`;
  } else {
    fxHtml = `<div class="fin-fx-note">
      当前范围包含多币种，严格按原币分别汇总（未提供经确认的汇率/日期/来源时不做跨币种合并）。点击下方币种卡片切换主图币种。
    </div>`;
  }

  bar.innerHTML =
    currencyGroups
      .map((g) => {
        const active = g.currency === state.activeChartCurrency;
        const prov = g.summary.provisional || g.summary.missing?.length > 0;
        return `<button type="button" class="fin-currency-chip ${active ? 'active' : ''}" data-pick-currency="${escapeHtml(g.currency)}">
          <div class="fin-currency-chip-head">
            <strong class="mono">${escapeHtml(g.currency)}</strong>
            ${prov ? '<span class="fin-badge fin-badge-warn">暂估</span>' : '<span class="fin-badge fin-badge-cyan">已确认</span>'}
          </div>
          <div class="fin-currency-chip-metrics mono">
            <span>净销 ${escapeHtml(formatCurrency(g.summary.netSales, g.currency))}</span>
            <span class="${g.summary.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">利润 ${escapeHtml(formatCurrency(g.summary.profit, g.currency))}</span>
          </div>
        </button>`;
      })
      .join('') + fxHtml;

  bar.querySelectorAll('[data-pick-currency]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeChartCurrency = btn.dataset.pickCurrency;
      state.focusedSkuKey = null;
      state.scenarioOverride = null;
      renderAll();
    });
  });
}

function getBiggestDragItem(summary) {
  const costs = summary?.costs || {};
  const entries = [
    { key: 'purchase', label: '采购成本', val: toNum(costs.purchase, 0) },
    { key: 'freight', label: '物流履约', val: toNum(costs.freight, 0) },
    {
      key: 'storage',
      label: '仓储及长期库存费',
      val: toNum(costs.storage, 0) + toNum(costs.agedStorage, 0),
    },
    { key: 'platform', label: '平台费', val: toNum(costs.platform, 0) },
    { key: 'ads', label: '广告费', val: toNum(costs.ads, 0) },
    { key: 'returns', label: '退货处理', val: toNum(costs.returns, 0) },
    { key: 'other', label: '其他费用', val: toNum(costs.other, 0) },
  ].sort((a, b) => b.val - a.val);
  return entries[0];
}

function renderKpiCards(summary, currency, lines) {
  const grid = $('kpi-grid');
  if (!summary) {
    grid.innerHTML = `<div class="fin-kpi-card"><div class="fin-kpi-label">暂无数据</div><div class="fin-kpi-value missing mono">待补</div></div>`;
    return;
  }

  const prov = Boolean(summary.provisional || (summary.missing && summary.missing.length > 0));
  const invMissing =
    summary.inventoryValue === null ||
    summary.inventoryValue === undefined ||
    hasMissing(summary.missing, 'inventory');
  const refundAmt = toNum(summary.sales, 0) - toNum(summary.netSales, 0);
  const contribMargin = summary.netSales > 0 ? summary.contribution / summary.netSales : null;
  const profitMargin = summary.netSales > 0 ? summary.profit / summary.netSales : null;
  const drag = getBiggestDragItem(summary);

  const cards = [
    {
      label: '净销售额 (Net Sales)',
      metric: 'netSales',
      value: formatCurrency(summary.netSales, currency),
      cls: '',
      badge: `${formatInt(summary.units)} 件`,
      badgeCls: 'fin-badge-cyan',
      footLeft: `退款前 ${formatCurrency(summary.sales, currency)}`,
      footRight: `退款 ${formatCurrency(refundAmt, currency)} · 退货率 ${formatPct(summary.returnRate)}`,
      cardCls: '',
    },
    {
      label: '贡献利润 (Contribution)',
      metric: 'contribution',
      value: formatCurrency(summary.contribution, currency),
      cls: summary.contribution < 0 ? 'neg' : 'pos',
      badge: contribMargin !== null ? `贡献率 ${formatPct(contribMargin)}` : '待补',
      badgeCls: summary.contribution < 0 ? 'fin-badge-danger' : 'fin-badge-live',
      footLeft: `纳入贡献利润的成本 ${formatCurrency(summary.netSales - summary.contribution, currency)}`,
      footRight: `单件净销 ${summary.units > 0 ? formatCurrency(summary.netSales / summary.units, currency) : '待补'}`,
      cardCls: summary.contribution < 0 ? 'is-negative' : '',
    },
    {
      label: '期间经营利润 (Operating Profit)',
      metric: 'profit',
      value: formatCurrency(summary.profit, currency),
      cls: summary.profit < 0 ? 'neg' : 'pos',
      badge: prov ? '暂估' : profitMargin !== null ? `利润率 ${formatPct(profitMargin)}` : '已确认',
      badgeCls: prov ? 'fin-badge-warn' : summary.profit < 0 ? 'fin-badge-danger' : 'fin-badge-live',
      footLeft: `最大拖累：${drag.label} (${formatCurrency(drag.val, currency)})`,
      footRight: prov ? `缺失项：${(summary.missing || []).join(', ') || '部分成本未覆盖'}` : '成本已覆盖',
      cardCls: summary.profit < 0 ? 'is-negative' : prov ? 'is-warn' : '',
    },
    {
      label: '库存资金占用 (Inventory Value)',
      metric: 'inventoryValue',
      value: formatCurrency(summary.inventoryValue, currency, invMissing),
      cls: invMissing ? 'missing' : '',
      badge: invMissing ? '待补' : '期末账面',
      badgeCls: invMissing ? 'fin-badge-warn' : 'fin-badge-info',
      footLeft: `期间采购实付 ${formatCurrency(summary.cashPurchase, currency)}`,
      footRight: `期间物流实付 ${formatCurrency(summary.cashFreight, currency)}`,
      cardCls: invMissing ? 'is-warn' : '',
    },
  ];

  grid.innerHTML = cards
    .map(
      (c) => `<article class="fin-kpi-card ${c.cardCls}">
        <div class="fin-kpi-top">
          <span class="fin-kpi-label">${escapeHtml(c.label)}</span>
          <span class="fin-badge ${c.badgeCls} mono">${escapeHtml(c.badge)}</span>
        </div>
        <button type="button" class="fin-kpi-value mono ${c.cls}" data-kpi="${c.metric}" aria-label="查看${escapeHtml(c.label)}明细">${escapeHtml(c.value)}</button>
        <div class="fin-kpi-foot">
          <span>${escapeHtml(c.footLeft)}</span>
          <span>${escapeHtml(c.footRight)}</span>
        </div>
      </article>`,
    )
    .join('');
  grid.querySelectorAll('.fin-kpi-card').forEach(card => {
    const metric=card.querySelector('[data-kpi]').dataset.kpi;
    card.addEventListener('click', () => {
      if (metric === 'inventoryValue') {
        openAssetSources(metric,lines,summary,currency);
      } else {
        openMetricSources(metric,lines,summary,currency);
      }
    });
  });
}

function renderFinanceAlerts(target, groups, currency, fromDashboard) {
  const priorities=Object.entries(financePriorityNames);
  const rules={P0:'同一已入账商品行的采购和头程均异常',P1:'已入账商品行只有一项采购或头程异常',P2:'其他账务来源或覆盖待核'};
  const hasAlerts=priorities.some(([id])=>groups[id].length);
  target.innerHTML='<div class="fin-alert-priorities" aria-label="财务异常优先级">'+priorities.map(([id,name])=>
    '<button type="button" class="fin-alert-priority '+id+'" data-fin-priority="'+id+'" '+(groups[id].length?'':'disabled')+
    ' title="'+rules[id]+'"><b>'+id+'</b> '+name+' <strong>'+groups[id].length+'</strong></button>').join('')+
    '<button type="button" class="fin-btn fin-btn-primary" data-fin-alert-ai '+(!hasAlerts || state.aiRequest?'disabled':'')+
    (window.publishedSnapshotReadonly ? '>查看 AI 复盘' :
      ' title="将当前范围的财务汇总、商品样本与异常计数发送至已配置的 OpenAI 模型">AI 分析异常')+'</button></div>';
  target.querySelectorAll('[data-fin-priority]').forEach(button=>{
    button.addEventListener('click',()=>{
      const id=button.dataset.finPriority;
      showProof({rows:groups[id].flat(),currency,label:id+' · '+financePriorityNames[id],expected:null,auditOnly:true,
        auditNote:rules[id]+'。'+(id==='P2'?'核对缺项后刷新当前账期。':'点击订单号核对领星原始字段。')});
    });
  });
  target.querySelector('[data-fin-alert-ai]').addEventListener('click',()=>{
    if (fromDashboard) selectWorkspace('ai');
    if(!window.publishedSnapshotReadonly)handleRunAiAnalysis(true);
  });
}

function renderAnomalyBanner(summary, skuRows, currency, lines) {
  const banner = $('fin-anomaly-banner');
  if (!summary) {
    banner.innerHTML = `<div class="fin-anomaly-col"><small>首屏诊断</small><strong>暂无账务数据</strong></div>`;
    return;
  }

  const drag = getBiggestDragItem(summary);
  const worstLossSku = [...skuRows].filter((r) => r.profit < 0).sort((a, b) => a.profit - b.profit)[0];
  const highReturnSku = [...skuRows]
    .filter((r) => r.returnRate >= 0.08)
    .sort((a, b) => b.returnRate - a.returnRate)[0];
  const nonViableUnit = summary.units>0 && summary.contribution<=0;
  const costIssues = sourceEntries(lines,'costIssues');

  let what = summary.profit>0 ? '当前账本经营盈利' : summary.profit<0 ? '当前账本经营亏损' : '当前账本经营持平';
  let impact = `${drag.label} 占用 ${formatCurrency(drag.val, currency)}（占总成本 ${summary.costTotal > 0 ? formatPct(drag.val / summary.costTotal) : '0.0%'}）`;
  let where = '查看利润瀑布图与成本构成表';
  let targetSkuKey = null;
  let healthy = true;
  let action = 'expense';

  if (costIssues.length) {
    healthy = false;
    const zeros = costIssues.filter(row=>row.status==='零值待核').length;
    what = '已入账销售的采购或头程存在异常';
    impact = Object.entries(requiredSaleCosts).map(([type,label])=>{
      const rows=costIssues.filter(row=>row.type===type);
      const zero=rows.filter(row=>row.status==='零值待核').length;
      return label+'：'+zero+' 条为零，'+(rows.length-zero)+' 条缺失';
    }).join(' · ');
    where = '逐笔核对订单。待核成本影响经营利润确认';
    if (!zeros) where = '逐笔核对缺失成本的订单与领星原始记录';
    action = 'costIssues';
  } else if (nonViableUnit && !worstLossSku) {
    healthy = false;
    what = '实际账本的单件贡献利润 ≤ 0';
    impact = `每件贡献 ${formatCurrency(summary.contribution / summary.units, currency)}，期间经营利润 ${formatCurrency(summary.profit, currency)}`;
    action = 'contribution';
    where = '核对销售收入、退款及计入贡献利润的成本';
  } else if (worstLossSku) {
    healthy = false;
    what = `SKU ${worstLossSku.sku}（${worstLossSku.sid}）期间亏损`;
    impact = `经营利润 ${formatCurrency(worstLossSku.profit, currency)}，退货率 ${formatPct(worstLossSku.returnRate)}`;
    where = `核对 ${worstLossSku.sku} 的成本与原始凭证`;
    action = 'sku';
    targetSkuKey = worstLossSku.key;
  } else if (highReturnSku) {
    healthy = false;
    what = `SKU ${highReturnSku.sku} 退货率偏高 (${formatPct(highReturnSku.returnRate)})`;
    impact = `退货 ${formatInt(highReturnSku.returnUnits)} 件，退货处理费 ${formatCurrency(highReturnSku.costs.returns, currency)}`;
    where = `钻取 ${highReturnSku.sku} 核查销售批次与退款扣减`;
    targetSkuKey = highReturnSku.key;
    action = 'returns';
  } else if (summary.provisional || (summary.missing && summary.missing.length > 0)) {
    healthy = false;
    what = '存在缺项或未覆盖成本，当前经营利润为「暂估」';
    impact = `缺失字段：${(summary.missing || []).join('、') || '成本未完整覆盖'}`;
    where = '查看费用来源和缺项';
    action = 'missing';
  }

  banner.className = `fin-anomaly-banner ${healthy ? 'is-healthy' : ''}`;
  banner.innerHTML = `
    <div class="fin-anomaly-col">
      <small>1. 哪项指标异常</small>
      <strong>${escapeHtml(what)}</strong>
    </div>
    <div class="fin-anomaly-col">
      <small>2. 影响多大</small>
      <strong class="mono">${escapeHtml(impact)}</strong>
    </div>
    <div class="fin-anomaly-col">
      <small>3. 应查看哪里</small>
      <strong>${escapeHtml(where)}</strong>
    </div>
    <div><button type="button" class="fin-btn ${healthy?'fin-btn-outline':'fin-btn-primary'}" id="btn-jump-anomaly">
      ${{costIssues:'查看采购与头程异常',sku:'查看亏损 SKU 凭证',returns:'查看退货批次',missing:'查看缺项明细',contribution:'查看贡献利润凭证',expense:'查看最大成本项'}[action]}
    </button></div>
    <div class="fin-alert-row" data-fin-alerts></div>
  `;
  renderFinanceAlerts(banner.querySelector('[data-fin-alerts]'),state.financeAlerts,currency,true);

  $('btn-jump-anomaly').addEventListener('click', () => {
    if (action === 'costIssues') {
      showProof({rows:costIssues,currency,label:'采购与头程异常',expected:null,auditOnly:true});
      return;
    }
    if (action === 'sku') {
      openSkuSources(targetSkuKey);
      return;
    }
    if (action === 'missing') {
      openSkuSources(state.focusedSkuKey, 'missing');
      return;
    }
    if (action === 'returns') {
      state.focusedSkuKey = targetSkuKey;
      state.scenarioOverride = null;
    }
    if (action === 'contribution') {
      $('kpi-grid').querySelector('[data-kpi="contribution"]')?.click();
      return;
    }
    if (action === 'expense') {
      selectedGroup.expense = '全部支出';
      selectedCategory.expense = drag.key;
      freightPart = 'all';
    }
    selectWorkspace(action);
  });
}

/* ============================================================================
 * Interactive 3D Cost-Stacked Bar Chart (HTML5 Canvas)
 * ============================================================================ */
function project3D(x, y, z, yaw, pitch, cx, cy, scale) {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = x * cosY - z * sinY;
  const z1 = x * sinY + z * cosY;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const y2 = y * cosP - z1 * sinP;
  const z2 = y * sinP + z1 * cosP;

  const fov = 740;
  const dist = fov + z2;
  const k = dist > 60 ? fov / dist : fov / 60;
  return {
    sx: cx + x1 * k * scale,
    sy: cy - y2 * k * scale,
    depth: z2,
  };
}

function shadeHex(hex, factor) {
  const clean = hex.replace('#', '');
  const r = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `rgb(${r}, ${g}, ${b})`;
}

function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].sx;
    const yi = pts[i].sy;
    const xj = pts[j].sx;
    const yj = pts[j].sy;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function prepare3DBars(skuRows, currency) {
  const top = skuRows.slice(0, 12);
  const maxHeightVal = Math.max(
    1,
    ...top.map((r) => {
      const layers = getLayerValues(r.costs);
      return layers.reduce((s, l) => s + Math.max(0, l.val), 0);
    }),
  );

  state.chart3d.bars = top.map((r, idx) => ({
    key: r.key,
    sku: r.sku,
    sid: r.sid,
    currency,
    netSales: r.netSales,
    profit: r.profit,
    costTotal: r.costTotal,
    provisional: r.provisional,
    layers: getLayerValues(r.costs),
    idx,
    maxHeightVal,
  }));

  // Render legend
  $('cost-3d-legend').innerHTML = COST_LAYERS.map(
    (l) =>
      `<span class="fin-legend-item"><span class="fin-swatch" style="background:${l.color}"></span>${escapeHtml(l.label)}</span>`,
  ).join('');

  // Render accessible table view fallback
  const wrap = $('cost-3d-table-wrap');
  wrap.innerHTML = `<table class="fin-table">
    <thead>
      <tr>
        <th>SKU</th>
        <th>店铺</th>
        <th class="num">净销售额</th>
        <th class="num">采购</th>
        <th class="num">物流</th>
        <th class="num">仓储+长期</th>
        <th class="num">平台+广告</th>
        <th class="num">总成本</th>
        <th class="num">经营利润</th>
      </tr>
    </thead>
    <tbody>
      ${top
        .map((r) => {
          const st = toNum(r.costs.storage, 0) + toNum(r.costs.agedStorage, 0);
          const pa = toNum(r.costs.platform, 0) + toNum(r.costs.ads, 0);
          const selected = state.focusedSkuKey === r.key;
          const productLink=productDrillUrl('finance.html',r);
          return `<tr class="${selected ? 'is-selected' : ''}">
            <td class="mono"><button type="button" class="ledger-link" data-select-sku="${escapeHtml(r.key)}">${escapeHtml(r.sku)}</button> ${productLink?'<a href="'+escapeHtml(productLink)+'">关联模块</a>':''}</td>
            <td>${escapeHtml(r.sid)}</td>
            <td class="num">${escapeHtml(formatCurrency(r.netSales, currency))}</td>
            <td class="num">${escapeHtml(formatCurrency(r.costs.purchase, currency))}</td>
            <td class="num">${escapeHtml(formatCurrency(r.costs.freight, currency))}</td>
            <td class="num">${escapeHtml(formatCurrency(st, currency))}</td>
            <td class="num">${escapeHtml(formatCurrency(pa, currency))}</td>
            <td class="num">${escapeHtml(formatCurrency(r.costTotal, currency))}</td>
            <td class="num ${r.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(r.profit, currency))}</td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>`;

  wrap.querySelectorAll('[data-select-sku]').forEach(button => {
    button.addEventListener('click', () => openSkuSources(button.dataset.selectSku));
  });
}

function getLayerValues(costs) {
  return [
    { key: 'purchase', label: '采购成本', color: '#38bdf8', val: toNum(costs?.purchase, 0) },
    { key: 'freight', label: '物流履约', color: '#60a5fa', val: toNum(costs?.freight, 0) },
    {
      key: 'storageAll',
      label: '仓储及长期',
      color: '#a78bfa',
      val: toNum(costs?.storage, 0) + toNum(costs?.agedStorage, 0),
    },
    { key: 'platform', label: '平台费', color: '#f59e0b', val: toNum(costs?.platform, 0) },
    { key: 'ads', label: '广告费', color: '#f43f5e', val: toNum(costs?.ads, 0) },
    { key: 'returns', label: '退货处理', color: '#fb7185', val: toNum(costs?.returns, 0) },
    { key: 'other', label: '其他费用', color: '#2dd4bf', val: toNum(costs?.other, 0) },
  ];
}

function draw3DChart() {
  const canvas = $('cost-3d-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 640;
  const cssH = canvas.clientHeight || 350;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const bars = state.chart3d.bars;
  if (!bars || bars.length === 0) {
    ctx.fillStyle = '#9bb1cf';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('当前筛选范围内暂无 SKU 成本数据', cssW / 2, cssH / 2);
    ctx.restore();
    state.chart3d.hitBoxes = [];
    return;
  }

  const cx = cssW / 2;
  const cy = cssH * 0.74;
  const scale = Math.min(cssH / 245, cssW / (Math.min(bars.length, 6) * 72 + 95));
  const { yaw, pitch } = state.chart3d;

  // Draw tech floor grid
  const cols = Math.min(bars.length, 6);
  const rows = Math.ceil(bars.length / cols);
  const spacingX = 64;
  const spacingZ = 68;
  const halfGridX = ((cols - 1) * spacingX) / 2 + 44;
  const halfGridZ = ((rows - 1) * spacingZ) / 2 + 44;

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.lineWidth = 1;
  for (let gx = -halfGridX; gx <= halfGridX + 1; gx += 44) {
    const a = project3D(gx, 0, -halfGridZ, yaw, pitch, cx, cy, scale);
    const b = project3D(gx, 0, halfGridZ, yaw, pitch, cx, cy, scale);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
  }
  for (let gz = -halfGridZ; gz <= halfGridZ + 1; gz += 44) {
    const a = project3D(-halfGridX, 0, gz, yaw, pitch, cx, cy, scale);
    const b = project3D(halfGridX, 0, gz, yaw, pitch, cx, cy, scale);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
  }

  // Compute bar positions and painter's sort (back to front)
  const positioned = bars.map((bar, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = (col - (cols - 1) / 2) * spacingX;
    const z = (row - (rows - 1) / 2) * spacingZ;
    const centerProj = project3D(x, 0, z, yaw, pitch, cx, cy, scale);
    return { bar, x, z, depth: centerProj.depth };
  });

  positioned.sort((a, b) => b.depth - a.depth);

  const halfW = 14;
  const maxBarH = 165;
  const hitBoxes = [];

  for (const item of positioned) {
    const { bar, x, z } = item;
    const isFocused = state.focusedSkuKey === bar.key;
    const isHovered = state.chart3d.hoveredKey === bar.key;
    let yCursor = 0;

    const totalPositive = bar.layers.reduce((s, l) => s + Math.max(0, l.val), 0);
    const allPolysForBar = [];

    for (const layer of bar.layers) {
      if (layer.val <= 0) continue;
      const h = Math.max(3, (layer.val / bar.maxHeightVal) * maxBarH);
      const y0 = yCursor;
      const y1 = yCursor + h;
      yCursor = y1;

      const corners = {
        b0: project3D(x - halfW, y0, z - halfW, yaw, pitch, cx, cy, scale),
        b1: project3D(x + halfW, y0, z - halfW, yaw, pitch, cx, cy, scale),
        b2: project3D(x + halfW, y0, z + halfW, yaw, pitch, cx, cy, scale),
        b3: project3D(x - halfW, y0, z + halfW, yaw, pitch, cx, cy, scale),
        t0: project3D(x - halfW, y1, z - halfW, yaw, pitch, cx, cy, scale),
        t1: project3D(x + halfW, y1, z - halfW, yaw, pitch, cx, cy, scale),
        t2: project3D(x + halfW, y1, z + halfW, yaw, pitch, cx, cy, scale),
        t3: project3D(x - halfW, y1, z + halfW, yaw, pitch, cx, cy, scale),
      };

      const faces = [
        { pts: [corners.b0, corners.b1, corners.t1, corners.t0], shade: 0.78 },
        { pts: [corners.b1, corners.b2, corners.t2, corners.t1], shade: 0.65 },
        { pts: [corners.b2, corners.b3, corners.t3, corners.t2], shade: 0.88 },
        { pts: [corners.b3, corners.b0, corners.t0, corners.t3], shade: 0.72 },
        { pts: [corners.t0, corners.t1, corners.t2, corners.t3], shade: 1.08 },
      ];

      // Sort faces by average depth
      faces.sort(
        (fa, fb) =>
          fb.pts.reduce((s, p) => s + p.depth, 0) - fa.pts.reduce((s, p) => s + p.depth, 0),
      );

      for (const face of faces) {
        ctx.beginPath();
        ctx.moveTo(face.pts[0].sx, face.pts[0].sy);
        for (let k = 1; k < face.pts.length; k += 1) {
          ctx.lineTo(face.pts[k].sx, face.pts[k].sy);
        }
        ctx.closePath();
        const boost = isFocused || isHovered ? 1.18 : 1;
        ctx.fillStyle = shadeHex(layer.color, face.shade * boost);
        ctx.fill();
        ctx.strokeStyle = isFocused
          ? 'rgba(224, 242, 254, 0.8)'
          : 'rgba(6, 12, 24, 0.45)';
        ctx.lineWidth = isFocused ? 1.1 : 0.6;
        ctx.stroke();
        allPolysForBar.push(face.pts);
      }
    }

    // Label at top & bottom of pillar
    const topPos = project3D(x, Math.max(yCursor + 12, 16), z, yaw, pitch, cx, cy, scale);
    const botPos = project3D(x, -10, z, yaw, pitch, cx, cy, scale);

    ctx.fillStyle = isFocused ? '#7dd3fc' : bar.profit < 0 ? '#fda4af' : '#e6f1ff';
    ctx.font = `${isFocused ? '700' : '600'} 11px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(bar.sku.slice(0, 12), botPos.sx, botPos.sy + 4);

    if (totalPositive > 0) {
      ctx.fillStyle = bar.profit < 0 ? '#fb7185' : '#4ade80';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText('利润 '+formatCurrency(bar.profit, bar.currency), topPos.sx, topPos.sy);
    }

    hitBoxes.push({ bar, polys: allPolysForBar });
  }

  state.chart3d.hitBoxes = hitBoxes;
  ctx.restore();
}

function tick3DAnimation() {
  const playing=window.dashboardPlayback?.isPlayingFor?.($('cost-3d-canvas'))??!state.animPaused;
  if (workspacePage === 'expense' && playing && !state.reduceMotion && !state.chart3d.dragging && !state.tableView) {
    state.chart3d.yaw += 0.0022;
    draw3DChart();
  }
  state.chart3d.rafId = window.requestAnimationFrame(tick3DAnimation);
}

/* ============================================================================
 * 2D Profit Waterfall SVG
 * ============================================================================ */
function renderWaterfall(summary, currency, lines) {
  const svg = $('waterfall-svg');
  const tableWrap = $('waterfall-table-wrap');
  if (!summary) {
    svg.innerHTML = `<text x="320" y="180" text-anchor="middle" fill="#9bb1cf" font-size="13">暂无利润瀑布数据</text>`;
    tableWrap.innerHTML = '';
    return;
  }

  const c = summary.costs || {};
  const storageTotal = toNum(c.storage, 0) + toNum(c.agedStorage, 0);
  const netSales = toNum(summary.netSales, 0);
  const refundAmt = toNum(summary.sales, 0) - netSales;
  $('waterfall-subtitle').textContent =
    `退款前 ${formatCurrency(summary.sales, currency)} − 退款 ${formatCurrency(refundAmt, currency)} = 净销售额 ${formatCurrency(netSales, currency)}（点击任一柱查看构成与凭证）`;

  const steps = [
    { key: 'netSales', label: '净销售额', delta: netSales, type: 'total' },
    { key: 'purchase', label: '采购成本', delta: -toNum(c.purchase, 0), type: 'step' },
    { key: 'freight', label: '物流履约', delta: -toNum(c.freight, 0), type: 'step' },
    { key: 'storage', label: '仓储+长期', delta: -storageTotal, type: 'step' },
    { key: 'platform', label: '平台费', delta: -toNum(c.platform, 0), type: 'step' },
    { key: 'ads', label: '广告费', delta: -toNum(c.ads, 0), type: 'step' },
    { key: 'returns', label: '退货处理', delta: -toNum(c.returns, 0), type: 'step' },
    { key: 'other', label: '其他费用', delta: -toNum(c.other, 0), type: 'step' },
    { key: 'profit', label: '经营利润', delta: toNum(summary.profit, 0), type: 'end' },
  ];

  let running = 0;
  const computed = steps.map((s) => {
    if (s.type === 'total') {
      running = s.delta;
      return { ...s, start: 0, end: s.delta };
    }
    if (s.type === 'end') {
      return { ...s, start: 0, end: s.delta };
    }
    const start = running;
    running += s.delta;
    return { ...s, start, end: running };
  });

  const allVals = [0, ...computed.flatMap((d) => [d.start, d.end])];
  const maxV = Math.max(...allVals, 1);
  const minV = Math.min(...allVals, 0);
  const span = Math.max(1, maxV - minV);

  const W = 640;
  const H = 360;
  const pad = { top: 36, right: 20, bottom: 58, left: 66 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const yOf = (v) => pad.top + ((maxV - v) / span) * plotH;
  const zeroY = yOf(0);
  const slotW = plotW / computed.length;
  const barW = Math.min(46, slotW * 0.64);

  let html = '';
  // Grid lines
  for (let i = 0; i <= 4; i += 1) {
    const val = minV + (span * i) / 4;
    const y = yOf(val);
    html += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />`;
    html += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#6c84a8" font-size="10" class="mono">${escapeHtml(formatCurrency(val, currency))}</text>`;
  }
  html += `<line x1="${pad.left}" y1="${zeroY}" x2="${W - pad.right}" y2="${zeroY}" stroke="rgba(125,211,252,0.45)" stroke-width="1.2" />`;

  computed.forEach((d, idx) => {
    const x = pad.left + idx * slotW + (slotW - barW) / 2;
    const yTop = Math.min(yOf(d.start), yOf(d.end));
    const yBot = Math.max(yOf(d.start), yOf(d.end));
    const h = Math.max(2, yBot - yTop);

    let fill = '#38bdf8';
    if (d.type === 'step') {
      fill = d.delta <= 0 ? '#f43f5e' : '#22c55e'; // positive reversal turns green!
    } else if (d.type === 'end') {
      fill = d.end >= 0 ? '#22c55e' : '#fb7185';
    }

    // Connector line
    if (idx > 0 && idx < computed.length - 1) {
      const prevX = pad.left + (idx - 1) * slotW + (slotW + barW) / 2;
      const connY = yOf(d.start);
      html += `<line x1="${prevX}" y1="${connY}" x2="${x}" y2="${connY}" stroke="rgba(148,163,184,0.35)" stroke-dasharray="2 2" />`;
    }

    const pctText = netSales > 0 ? formatPct(Math.abs(d.delta) / netSales) : '';
    const valText =
      d.type === 'step' && d.delta > 0
        ? `+${formatCurrency(d.delta, currency)} (冲回)`
        : formatCurrency(d.delta, currency);

    html += `<g role="button" tabindex="0" aria-label="查看${escapeHtml(d.label)}凭证" data-wf-item="${d.key}" style="cursor:pointer">
      <rect x="${x}" y="${yTop}" width="${barW}" height="${h}" rx="4" fill="${fill}" fill-opacity="0.88" stroke="rgba(255,255,255,0.16)" />
      <text x="${x + barW / 2}" y="${yTop - 13}" text-anchor="middle" fill="#e6f1ff" font-size="9.5" class="mono">${escapeHtml(valText)}</text>
      ${pctText ? `<text x="${x + barW / 2}" y="${yTop - 3}" text-anchor="middle" fill="#9bb1cf" font-size="8.5" class="mono">${escapeHtml(pctText)}</text>` : ''}
      <text x="${x + barW / 2}" y="${H - 28}" text-anchor="middle" fill="#cbd5e1" font-size="10.5">${escapeHtml(d.label)}</text>
    </g>`;
  });

  svg.innerHTML = html;
  function openWaterfallSources(key) {
    const step = steps.find(item => item.key === key);
    if (step.type !== 'step') {
      openMetricSources(key, lines, summary, currency);
      return;
    }
    const components = {freight:['head','fulfillment'],storage:['storage','agedStorage']}[key] || [key];
    const rows = sourceEntries(lines,'costSources').filter(row => components.includes(row.type));
    showProof({rows,currency,label:step.label,expected:-step.delta});
  }
  svg.querySelectorAll('[data-wf-item]').forEach(group => {
    group.addEventListener('click', () => openWaterfallSources(group.dataset.wfItem));
    group.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openWaterfallSources(group.dataset.wfItem);
    });
  });

  tableWrap.innerHTML = `<table class="fin-table">
    <thead><tr><th>瀑布步骤</th><th class="num">金额 (${escapeHtml(currency)})</th><th class="num">占净销售</th></tr></thead>
    <tbody>
      ${computed
        .map(
          (d) => `<tr>
            <td><button type="button" class="ledger-link" data-wf-item="${d.key}">${escapeHtml(d.label)}</button></td>
            <td class="num ${d.delta < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(d.delta, currency))}</td>
            <td class="num">${netSales > 0 ? escapeHtml(formatPct(Math.abs(d.delta) / netSales)) : '待补'}</td>
          </tr>`,
        )
        .join('')}
    </tbody>
  </table>`;
  tableWrap.querySelectorAll('[data-wf-item]').forEach(button => {
    button.addEventListener('click', () => openWaterfallSources(button.dataset.wfItem));
  });
}

/* ============================================================================
 * 2D Monthly Profit Trend SVG
 * ============================================================================ */
function renderMonthlyTrend(currency) {
  const svg = $('trend-svg');
  const fin = state.finance;
  if (!fin || !currency) {
    svg.innerHTML = `<text x="320" y="120" text-anchor="middle" fill="#9bb1cf" font-size="13">暂无月度趋势数据</text>`;
    return;
  }

  const months = [
    ...new Set([...(fin.months || []), ...(fin.lines || []).map((l) => l.month).filter(Boolean)]),
  ].sort();

  const points = months.flatMap((m) => {
    const mLines = getFilteredLines(m).filter((l) => {
      if (l.currency !== currency) return false;
      if (state.focusedSkuKey) {
        return `${l.sid || ''}::${l.sku}` === state.focusedSkuKey;
      }
      return true;
    });
    if (!mLines.length) return [];
    const summary = summarize(mLines);
    return [{month:m,netSales:summary.netSales,profit:summary.profit,summary,lines:mLines}];
  });

  $('trend-subtitle').textContent =
    `${currency} · ${state.focusedSkuKey ? `当前 SKU (${state.focusedSkuKey.split('::')[1]})` : '当前筛选范围'} 月度趋势（点击柱或节点核对该月明细）`;

  if (points.length === 0) {
    svg.innerHTML = `<text x="320" y="120" text-anchor="middle" fill="#9bb1cf" font-size="13">无可用月份</text>`;
    return;
  }

  const W = 640;
  const H = 240;
  const pad = { top: 26, right: 24, bottom: 38, left: 66 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = [0, ...points.flatMap((p) => [p.netSales, p.profit])];
  const maxV = Math.max(...vals, 1);
  const minV = Math.min(...vals, 0);
  const span = Math.max(1, maxV - minV);
  const yOf = (v) => pad.top + ((maxV - v) / span) * plotH;
  const xOf = (i) =>
    points.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (points.length - 1)) * plotW;
  const zeroY = yOf(0);

  let html = '';
  for (let i = 0; i <= 3; i += 1) {
    const v = minV + (span * i) / 3;
    const y = yOf(v);
    html += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />`;
    html += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#6c84a8" font-size="10" class="mono">${escapeHtml(formatCurrency(v, currency))}</text>`;
  }
  html += `<line x1="${pad.left}" y1="${zeroY}" x2="${W - pad.right}" y2="${zeroY}" stroke="rgba(125,211,252,0.4)" />`;

  const barW = Math.min(34, plotW / Math.max(points.length * 2, 3));
  points.forEach((p, idx) => {
    const x = xOf(idx);
    const yTop = Math.min(yOf(p.netSales), zeroY);
    const h = Math.max(1, Math.abs(zeroY - yOf(p.netSales)));
    const isActive = p.month === state.filters.month;
    html += `<rect role="button" tabindex="0" data-trend-month="${p.month}" data-metric="netSales" aria-label="${p.month} 净销售额凭证" style="cursor:pointer" x="${x - barW / 2}" y="${yTop}" width="${barW}" height="${h}" rx="3" fill="${isActive ? 'rgba(56,189,248,0.42)' : 'rgba(56,189,248,0.18)'}" stroke="${isActive ? '#38bdf8' : 'none'}" />`;
  });

  const profitPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.profit).toFixed(1)}`)
    .join(' ');
  html += `<path d="${profitPath}" fill="none" stroke="#22c55e" stroke-width="2.2" />`;

  points.forEach((p, idx) => {
    const x = xOf(idx);
    const y = yOf(p.profit);
    const isActive = p.month === state.filters.month;
    html += `<g style="cursor:pointer">
      <circle role="button" tabindex="0" data-trend-month="${p.month}" data-metric="profit" aria-label="${p.month} 经营利润凭证" cx="${x}" cy="${y}" r="${isActive ? 6 : 4.5}" fill="${p.profit < 0 ? '#f43f5e' : '#22c55e'}" stroke="#050a14" stroke-width="1.5" />
      <text x="${x}" y="${y - 10}" text-anchor="middle" fill="${p.profit < 0 ? '#fda4af' : '#86efac'}" font-size="9.5" class="mono">${escapeHtml(formatCurrency(p.profit, currency))}</text>
      <text role="button" tabindex="0" data-trend-month="${p.month}" aria-label="切换到 ${p.month}" x="${x}" y="${H - 12}" text-anchor="middle" fill="${isActive ? '#7dd3fc' : '#9bb1cf'}" font-size="10.5" class="mono">${escapeHtml(p.month)}</text>
    </g>`;
  });

  svg.innerHTML = html;
  svg.querySelectorAll('[data-trend-month]').forEach(node => {
    function activate() {
      const point = points.find(item=>item.month===node.dataset.trendMonth);
      if (node.dataset.metric) {
        openMetricSources(node.dataset.metric, point.lines, point.summary, currency, point.month);
        return;
      }
      state.filters.month = point.month;
      $('filter-month').value = point.month;
      state.focusedSkuKey = null;
      state.scenarioOverride = null;
      syncUrlParams();
      renderAll();
    }
    node.addEventListener('click',activate);
    node.addEventListener('keydown',event=>{
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      activate();
    });
  });
}

/* ============================================================================
 * Cost Structure, Positive/Reversal Split & Ledger Reconciliation
 * ============================================================================ */
function renderCostStructure(summary, currencyLines, skuRows, unallocated, unallocatedSummary, currency) {
  const tbody = $('cost-structure-tbody');
  const storageCallout = $('cost-storage-callout');
  const reconcileBar = $('cost-reconcile-bar');

  if (!summary) {
    tbody.innerHTML = `<tr><td colspan="6" class="fin-text-muted">暂无成本数据</td></tr>`;
    storageCallout.textContent = '仓储及长期库存费：待补';
    reconcileBar.textContent = '';
    return;
  }

  const c = summary.costs || {};
  const storageTotal = toNum(c.storage, 0) + toNum(c.agedStorage, 0);
  const storageOfNetSales = summary.netSales > 0 ? storageTotal / summary.netSales : null;
  const agedOfStorage = storageTotal > 0 ? toNum(c.agedStorage, 0) / storageTotal : null;

  storageCallout.innerHTML = `
    <strong>仓储费口径对齐：</strong>
    常规仓储 <button type="button" class="ledger-link mono" data-cost-source="storage">${escapeHtml(formatCurrency(c.storage, currency))}</button> +
    长期库存 <button type="button" class="ledger-link mono" data-cost-source="agedStorage">${escapeHtml(formatCurrency(c.agedStorage, currency))}</button> =
    财务仓储总成本 <button type="button" class="ledger-link mono" data-cost-source="storageTotal">${escapeHtml(formatCurrency(storageTotal, currency))}</button>
    （占净销售额 <strong class="mono">${escapeHtml(formatPct(storageOfNetSales))}</strong> ·
    长期库存占仓储费 <strong class="mono">${escapeHtml(formatPct(agedOfStorage))}</strong>）
  `;

  const sumPosNeg = (field) => {
    let pos = 0;
    let neg = 0;
    for (const l of currencyLines) {
      const v = toNum(l[field], 0);
      if (v >= 0) pos += v;
      else neg += v;
    }
    return { pos, neg };
  };

  const rowsSpec = [
    { key: 'purchase', label: '采购成本 (COGS)', val: toNum(c.purchase, 0), ...sumPosNeg('purchase') },
    { key: 'freight', label: '物流履约费', val: toNum(c.freight, 0), ...sumPosNeg('freight') },
    { key: 'storage', label: '常规仓储费', val: toNum(c.storage, 0), ...sumPosNeg('storage') },
    { key: 'agedStorage', label: '长期库存费', val: toNum(c.agedStorage, 0), ...sumPosNeg('agedStorage') },
    { key: 'platform', label: '平台费', val: toNum(c.platform, 0), ...sumPosNeg('platform') },
    { key: 'ads', label: '广告费', val: toNum(c.ads, 0), ...sumPosNeg('ads') },
    { key: 'returns', label: '退货处理费', val: toNum(c.returns, 0), ...sumPosNeg('returns') },
    { key: 'other', label: '其他费用', val: toNum(c.other, 0), ...sumPosNeg('other') },
  ];

  const totalCost = toNum(summary.costTotal, 0);
  tbody.innerHTML = rowsSpec
    .map((r) => {
      const shareCost = totalCost !== 0 ? r.val / totalCost : null;
      const shareSales = summary.netSales > 0 ? r.val / summary.netSales : null;
      return `<tr>
        <td><button type="button" class="ledger-link" data-cost-source="${r.key}">${escapeHtml(r.label)}</button></td>
        <td class="num"><button type="button" class="ledger-link mono" data-cost-source="${r.key}" aria-label="${escapeHtml(r.label)}金额">${escapeHtml(formatCurrency(r.val, currency))}</button></td>
        <td class="num">${escapeHtml(formatCurrency(r.pos, currency))}</td>
        <td class="num ${r.neg < 0 ? 'fin-text-pos' : 'fin-text-muted'}">${escapeHtml(formatCurrency(r.neg, currency))}</td>
        <td class="num">${shareCost !== null ? escapeHtml(formatPct(shareCost)) : '0.0%'}</td>
        <td class="num">${shareSales !== null ? escapeHtml(formatPct(shareSales)) : '待补'}</td>
      </tr>`;
    })
    .join('');

  $('cost-structure-section').querySelectorAll('[data-cost-source]').forEach(button=>{
    button.addEventListener('click',()=>{
      const key=button.dataset.costSource;
      const types=key==='storageTotal' ? ['storage','agedStorage'] : key==='freight' ? ['head','fulfillment'] : [key];
      const rows=sourceEntries(currencyLines,'costSources').filter(row=>types.includes(row.type));
      showProof({rows,currency,label:auditAccounts[key] || (key==='freight'?'物流履约':'仓储总成本'),
        expected:key==='storageTotal'?storageTotal:c[key]});
    });
  });

  const skuCostSum = skuRows.reduce((s, r) => s + toNum(r.costTotal, 0), 0);
  const unallocCost = unallocatedSummary ? toNum(unallocatedSummary.costTotal, 0) : 0;
  const bases = [
    ...new Set(unallocated.map((l) => l.allocationBasis).filter(Boolean)),
  ].join(' / ');
  const diff = roundMoney(skuCostSum + unallocCost - totalCost, 2);

  reconcileBar.innerHTML = `
    <span>SKU 汇总成本：<strong class="mono">${escapeHtml(formatCurrency(skuCostSum, currency))}</strong></span>
    <span>待分摊公共费用余额：<strong class="mono">${escapeHtml(formatCurrency(unallocCost, currency))}</strong>${bases ? `（分摊依据：${escapeHtml(bases)}）` : ''}</span>
    <span>总账还原：<strong class="mono">${escapeHtml(formatCurrency(totalCost, currency))}</strong> ${Math.abs(diff || 0) <= 0.01 ? '<span class="fin-badge fin-badge-live">勾稽一致</span>' : `<span class="fin-badge fin-badge-warn">差额 ${escapeHtml(formatCurrency(diff, currency))}</span>`}</span>
  `;
}

/* ============================================================================
 * Level 3: SKU Identity, 3-Part Capital/P&L, Returns, Scenario & Breakeven Curve
 * ============================================================================ */
function renderSkuDeepDive(focusSummary, focusLines, focusedRow, currency, allCurrencySummary, skuRows) {
  const focusBadge = $('sku-focus-badge');
  const clearBtn = $('btn-clear-sku-focus');
  const idStrip = $('sku-identity-meta');

  if (focusedRow) {
    focusBadge.textContent = `单 SKU：${focusedRow.sku} (${focusedRow.sid})`;
    clearBtn.classList.remove('fin-hidden');
    const shopObj = (state.finance?.shops || []).find((s) => s.sid === focusedRow.sid);
    idStrip.innerHTML = `
      <span>店铺：<strong>${escapeHtml(shopObj?.name || focusedRow.sid)}</strong> (<span class="mono">${escapeHtml(focusedRow.sid)}</span>)</span>
      <span>SKU：<strong class="mono">${escapeHtml(focusedRow.sku)}</strong></span>
      <span>ASIN：<strong class="mono">${escapeHtml(focusedRow.asin || '待补')}</strong></span>
      <span>站点：<strong>${escapeHtml(focusedRow.site || shopObj?.site || '待补')}</strong></span>
      <span>币种：<strong class="mono">${escapeHtml(currency)}</strong></span>
      ${focusedRow.url ? `<span>商品链接：<a href="${escapeHtml(focusedRow.url)}" target="_blank" rel="noopener noreferrer">打开商品页 ↗</a></span>` : ''}
    `;
  } else {
    focusBadge.textContent = `范围汇总（${skuRows.length} 个 SKU · ${currency}）`;
    clearBtn.classList.add('fin-hidden');
    idStrip.innerHTML = `
      <span>当前分析维度：<strong>${state.filters.sid === 'ALL' ? '全部店铺' : escapeHtml(state.filters.sid)}</strong></span>
      <span>主展示币种：<strong class="mono">${escapeHtml(currency || '--')}</strong></span>
      <span>账期：<strong class="mono">${escapeHtml(state.filters.month || 'ALL')}</strong></span>
      <span>点击上方 3D 柱或下方原始费用明细行可下钻至单 SKU</span>
    `;
  }

  // 3-Part Capital & P&L Split
  const capGrid = $('sku-capital-grid');
  if (!focusSummary) {
    capGrid.innerHTML = `<div class="fin-cap-box"><h4>暂无数据</h4></div>`;
  } else {
    const invMissing =
      focusSummary.inventoryValue === null ||
      focusSummary.inventoryValue === undefined ||
      hasMissing(focusSummary.missing, 'inventory');
    const cashTotal = focusSummary.cashPurchase == null || focusSummary.cashFreight == null ? null : focusSummary.cashPurchase + focusSummary.cashFreight;
    const c = focusSummary.costs || {};
    const storageAll = toNum(c.storage, 0) + toNum(c.agedStorage, 0);

    capGrid.innerHTML = `
      <div class="fin-cap-box">
        <h4>① 现金流 · 期间采购与物流实付</h4>
        <div class="fin-kv"><span>期间采购实付</span><button type="button" class="ledger-link mono" data-asset="cashPurchase">${escapeHtml(formatCurrency(focusSummary.cashPurchase, currency))}</button></div>
        <div class="fin-kv"><span>期间物流实付</span><button type="button" class="ledger-link mono" data-asset="cashFreight">${escapeHtml(formatCurrency(focusSummary.cashFreight, currency))}</button></div>
        <div class="fin-kv"><span>实付资金合计</span><strong class="mono">${escapeHtml(formatCurrency(cashTotal, currency))}</strong></div>
      </div>
      <div class="fin-cap-box">
        <h4>② 资产 · 期末存货账面成本</h4>
        <div class="fin-kv"><span>期末存货价值</span><button type="button" class="ledger-link mono" data-asset="inventoryValue">${escapeHtml(formatCurrency(focusSummary.inventoryValue, currency, invMissing))}</button></div>
        <div class="fin-kv"><span>头程结转说明</span><span>含在批次落地成本中随销量结转</span></div>
        <div class="fin-kv"><span>覆盖状态</span><span>${invMissing ? '<span class="fin-badge fin-badge-warn">库存待补</span>' : '<span class="fin-badge fin-badge-live">已同步</span>'}</span></div>
      </div>
      <div class="fin-cap-box">
        <h4>③ 损益 · 已售商品成本与期间费用</h4>
        <div class="fin-kv"><span>已售商品成本 (COGS)</span><strong class="mono">${escapeHtml(formatCurrency(c.purchase, currency))}</strong></div>
        <div class="fin-kv"><span>物流 + 仓储 + 长期</span><strong class="mono">${escapeHtml(formatCurrency(toNum(c.freight, 0) + storageAll, currency))}</strong></div>
        <div class="fin-kv"><span>平台 + 广告 + 退处 + 其他</span><strong class="mono">${escapeHtml(formatCurrency(toNum(c.platform, 0) + toNum(c.ads, 0) + toNum(c.returns, 0) + toNum(c.other, 0), currency))}</strong></div>
        <div class="fin-kv"><span>期间经营利润</span><strong class="mono ${focusSummary.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(focusSummary.profit, currency))}</strong></div>
      </div>
    `;
  }
  capGrid.querySelectorAll('[data-asset]').forEach(button => {
    button.addEventListener('click', () => openAssetSources(button.dataset.asset,focusLines,focusSummary,currency));
  });

  // Return Impact Panel
  const retPanel = $('sku-returns-panel');
  if (!focusSummary) {
    retPanel.innerHTML = `<div class="fin-cap-box"><h4>暂无退货数据</h4></div>`;
  } else {
    const refundAmt = toNum(focusSummary.sales, 0) - toNum(focusSummary.netSales, 0);
    const batches = [...new Set(focusLines.map((l) => l.salesBatch || l.month).filter(Boolean))];
    const obsUntil =
      focusLines.map((l) => l.batchObservedUntil).filter(Boolean).sort().pop() ||
      state.finance?.asOf ||
      '待补';
    const hasImmature = focusLines.some((l) => Boolean(l.immatureBatch));
    const recovVal = focusLines.some((l) => l.recoverableInventoryValue != null)
      ? focusLines.reduce((s, l) => s + toNum(l.recoverableInventoryValue, 0), 0)
      : null;
    const scrapVal = focusLines.some((l) => l.scrapLoss != null)
      ? focusLines.reduce((s, l) => s + toNum(l.scrapLoss, 0), 0)
      : null;

    retPanel.innerHTML = `
      <div class="fin-cap-box">
        <h4>销售批次与退货率</h4>
        <div class="fin-kv"><span>已退件数 / 售出件数</span><strong class="mono">${escapeHtml(formatInt(focusSummary.returnUnits))} / ${escapeHtml(formatInt(focusSummary.units))}</strong></div>
        <div class="fin-kv"><span>批次退货率</span><strong class="mono ${focusSummary.returnRate >= 0.08 ? 'fin-text-neg' : ''}">${escapeHtml(formatPct(focusSummary.returnRate, 2))}</strong></div>
        <div class="fin-kv"><span>对应销售批次</span><span class="mono">${escapeHtml(batches.join(', ') || '待补')}</span></div>
        <div class="fin-kv"><span>观察截止日</span><span class="mono">${escapeHtml(obsUntil)} ${hasImmature ? '<span class="fin-badge fin-badge-warn">未成熟批次</span>' : ''}</span></div>
      </div>
      <div class="fin-cap-box">
        <h4>账务扣减与残值确认</h4>
        <div class="fin-kv"><span>期间实际退回（按售后日期）</span><strong>${focusLines.some(l=>l.periodReturnUnits!=null) ? formatInt(focusLines.reduce((n,l)=>n+(l.periodReturnUnits||0),0))+' 件' : '待补'}</strong></div>
        <div class="fin-kv"><span>期间退款扣减（单次）</span><button type="button" class="ledger-link mono" data-return-source="refund">${escapeHtml(formatCurrency(refundAmt, currency))}</button></div>
        <div class="fin-kv"><span>退货处理费</span><button type="button" class="ledger-link mono" data-return-source="returns">${escapeHtml(formatCurrency(focusSummary.costs?.returns, currency))}</button></div>
        <div class="fin-kv"><span>可回收库存价值</span><strong class="mono">${escapeHtml(formatCurrency(recovVal, currency, recovVal === null))}</strong></div>
        <div class="fin-kv"><span>报废损失</span><strong class="mono">${escapeHtml(formatCurrency(scrapVal, currency, scrapVal === null))}</strong></div>
      </div>
    `;
  }
  retPanel.querySelectorAll('[data-return-source]').forEach(button=>{
    button.addEventListener('click',()=>{
      const type=button.dataset.returnSource;
      const isRefund=type==='refund';
      const rows=sourceEntries(focusLines,isRefund?'incomeSources':'costSources').filter(row=>row.type===type);
      if (isRefund) for (const row of rows) if (row.amount!=null) row.amount=-row.amount;
      showProof({rows,currency,label:auditAccounts[type],
        expected:isRefund ? focusSummary.sales-focusSummary.netSales : focusSummary.costs.returns});
    });
  });

  const money = value=>escapeHtml(formatCurrency(value,currency));
  function scopeTable(id,headers,render) {
    $(id).innerHTML='<table class="fin-table"><thead><tr>'+headers.map(label=>'<th>'+label+'</th>').join('')+
      '</tr></thead><tbody>'+focusLines.map(line=>'<tr>'+render(line).map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+
      (!focusLines.length?'<tr><td colspan="'+headers.length+'">当前筛选范围没有账务记录</td></tr>':'')+'</tbody></table>';
  }
  const identity = line=>[line.month,line.sid,line.asin || unresolved,line.sku].map(escapeHtml);
  if (workspacePage==='assets') {
    scopeTable('finance-asset-table',['账期','店铺','ASIN','SKU','采购实付','物流实付','期末存货价值'],
      line=>[...identity(line),money(line.cashPurchase),money(line.cashFreight),money(line.inventoryValue)]);
  }
  if (workspacePage==='returns') {
    scopeTable('finance-return-table',['账期','店铺','ASIN','SKU','期间实物退货件数','退款扣减','退货处理费','售后凭证'],
      line=>[...identity(line),escapeHtml(formatInt(line.periodReturnUnits)),money(line.refund),money(line.returns),
        (line.refs || []).filter(ref=>ref.startsWith('退货 ')).map(ref=>sourceReference(ref,line)).join('<br>') || '—']);
  }

  // Scenario & Breakeven Panel
  renderScenarioPanel(focusSummary, focusLines, currency);
}

function syncScenarioInputsFromParams(params) {
  $('sc-price').value = roundMoney(params.price, 2) ?? 0;
  $('sc-qty').value = Math.round(toNum(params.quantity, 0));
  $('sc-vc').value = roundMoney(params.unitVariableCost, 2) ?? 0;
  $('sc-freight').value = roundMoney(params.unitFreight, 2) ?? 0;
  $('sc-fixed').value = roundMoney(params.fixedCost, 2) ?? 0;
  $('sc-discount').value = roundMoney(toNum(params.discountRate, 0) * 100, 2) ?? 0;
  $('sc-return-rate').value = roundMoney(toNum(params.returnRate, 0) * 100, 2) ?? 0;
  $('sc-return-cost').value = roundMoney(params.returnHandlingCost, 2) ?? 0;
  $('sc-platform-rate').value = roundMoney(toNum(params.platformFeeRate, 0) * 100, 2) ?? 0;
  $('sc-min-unit').value = params.minCurrencyUnit || 0.01;
}

function readScenarioInputs(salesMix) {
  return {
    baseParams: {
      price: toNum($('sc-price').value, 0),
      quantity: toNum($('sc-qty').value, 0),
      unitVariableCost: toNum($('sc-vc').value, 0),
      unitFreight: toNum($('sc-freight').value, 0),
      fixedCost: toNum($('sc-fixed').value, 0),
      discountRate: toNum($('sc-discount').value, 0) / 100,
      returnRate: toNum($('sc-return-rate').value, 0) / 100,
      returnHandlingCost: toNum($('sc-return-cost').value, 0),
      platformFeeRate: toNum($('sc-platform-rate').value, 0) / 100,
      minCurrencyUnit: Math.max(0.001, toNum($('sc-min-unit').value, 0.01)),
    },
    freightIncreasePct: Math.max(0, toNum($('sc-freight-shock').value, 15) / 100),
    returnRateIncreasePp: Math.max(0, toNum($('sc-return-shock').value, 3) / 100),
    salesMix,
  };
}

function renderScenarioPanel(summary, lines, currency) {
  const derived = deriveScenarioParamsFromSummary(summary, lines);
  if (!state.scenarioOverride) {
    syncScenarioInputsFromParams(derived);
  }
  const inputPack = state.scenarioOverride
    ? { ...readScenarioInputs(derived.salesMix) }
    : {
        baseParams: derived,
        freightIncreasePct: Math.max(0, toNum($('sc-freight-shock').value, 15) / 100),
        returnRateIncreasePp: Math.max(0, toNum($('sc-return-shock').value, 3) / 100),
        salesMix: derived.salesMix,
      };

  const scenarios = buildStandardScenarios(inputPack.baseParams, {
    freightIncreasePct: inputPack.freightIncreasePct,
    returnRateIncreasePp: inputPack.returnRateIncreasePp,
    salesMix: inputPack.salesMix,
  });
  state.latestScenarios = scenarios;

  const base = scenarios[0];
  const alertBox = $('sc-alert-box');
  if (!base.volume.viable) {
    alertBox.classList.remove('fin-hidden');
    alertBox.textContent = base.volume.warning;
  } else if (!base.pricing.viable) {
    alertBox.classList.remove('fin-hidden');
    alertBox.textContent = base.pricing.warning;
  } else {
    alertBox.classList.add('fin-hidden');
  }

  // Multi-SKU Sales Mix disclosure
  const mixBox = $('sc-mix-box');
  if (Array.isArray(base.volume.salesMix) && base.volume.salesMix.length > 1) {
    mixBox.classList.remove('fin-hidden');
    mixBox.innerHTML = `<strong>多 SKU 组合销量占比（保本前提）：</strong> ${base.volume.salesMix
      .slice(0, 8)
      .map(
        (m) =>
          `<span class="mono">${escapeHtml(m.sku)} ${formatPct(m.mixShare)}${m.breakevenUnits != null ? ` (保本≈${m.breakevenUnits}件)` : ''}</span>`,
      )
      .join(' · ')}`;
  } else {
    mixBox.classList.add('fin-hidden');
  }

  $('sc-cards-grid').innerHTML = '<table class="fin-table"><thead><tr><th>情景</th><th class="num">单件贡献</th><th class="num">保本件数</th>'+
    '<th class="num">首次正盈利件数</th><th class="num">保本价</th><th class="num">最小盈利价</th><th class="num">预计期间利润</th>'+
    '<th class="num">较基准利润变动</th><th>测算条件</th></tr></thead><tbody>'+scenarios.map(sc=>{
      const money=value=>escapeHtml(formatCurrency(value,currency));
      return '<tr><td>'+escapeHtml(sc.name)+'</td><td>'+money(sc.atCurrent.unitContribution)+'</td><td>'+
        (sc.volume.viable?formatInt(sc.volume.breakevenUnits):'不可保本')+'</td><td>'+
        (sc.volume.viable?formatInt(sc.volume.firstProfitableUnits):'—')+'</td><td>'+
        (sc.pricing.viable?money(sc.pricing.breakevenPrice):'不可保本')+'</td><td>'+
        (sc.pricing.viable?money(sc.pricing.firstProfitablePrice):'—')+'</td><td>'+money(sc.atCurrent.profit)+'</td><td>'+
        (sc.id==='baseline'?'基准':money(sc.deltaVsBaseline.profit))+'</td><td><details><summary>查看测算条件</summary><ul>'+
        sc.assumptions.map(item=>'<li>'+escapeHtml(item)+'</li>').join('')+'</ul></details></td></tr>';
    }).join('')+'</tbody></table>';

  renderBreakevenCurve(base, currency);
}

function renderBreakevenCurve(scenario, currency) {
  const svg = $('breakeven-svg');
  const legend = $('breakeven-legend');
  const curve = scenario?.curve;

  legend.innerHTML = `
    <span class="fin-legend-item"><span class="fin-swatch" style="background:#38bdf8"></span>净销售收入</span>
    <span class="fin-legend-item"><span class="fin-swatch" style="background:#f59e0b"></span>总成本 (变动+固定)</span>
    <span class="fin-legend-item"><span class="fin-swatch" style="background:#22c55e"></span>期间经营利润</span>
    <span class="fin-legend-item"><span class="fin-swatch" style="background:#a78bfa"></span>保本销量 / 首次正盈利</span>
  `;

  if (!curve || !curve.points?.length) {
    svg.innerHTML = `<text x="440" y="135" text-anchor="middle" fill="#9bb1cf" font-size="13">暂无保本曲线数据</text>`;
    return;
  }

  const W = 880;
  const H = 270;
  const pad = { top: 24, right: 28, bottom: 40, left: 76 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = [0, ...curve.points.flatMap((p) => [p.revenue, p.totalCost, p.profit])];
  const maxY = Math.max(...vals, 1);
  const minY = Math.min(...vals, 0);
  const spanY = Math.max(1, maxY - minY);
  const maxX = Math.max(1, curve.maxUnits);

  const xOf = (u) => pad.left + (u / maxX) * plotW;
  const yOf = (v) => pad.top + ((maxY - v) / spanY) * plotH;

  let html = '';
  for (let i = 0; i <= 4; i += 1) {
    const v = minY + (spanY * i) / 4;
    const y = yOf(v);
    html += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />`;
    html += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#6c84a8" font-size="10" class="mono">${escapeHtml(formatCurrency(v, currency))}</text>`;
  }
  const zeroY = yOf(0);
  html += `<line x1="${pad.left}" y1="${zeroY}" x2="${W - pad.right}" y2="${zeroY}" stroke="rgba(125,211,252,0.4)" />`;

  for (let i = 0; i <= 5; i += 1) {
    const u = Math.round((maxX * i) / 5);
    const x = xOf(u);
    html += `<text x="${x}" y="${H - 12}" text-anchor="middle" fill="#9bb1cf" font-size="10" class="mono">${u} 件</text>`;
  }

  const linePath = (key) =>
    curve.points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(p.units).toFixed(1)} ${yOf(p[key]).toFixed(1)}`)
      .join(' ');

  html += `<path d="${linePath('revenue')}" fill="none" stroke="#38bdf8" stroke-width="2.2" />`;
  html += `<path d="${linePath('totalCost')}" fill="none" stroke="#f59e0b" stroke-width="2.2" />`;
  html += `<path d="${linePath('profit')}" fill="none" stroke="#22c55e" stroke-width="2" stroke-dasharray="5 3" />`;

  if (curve.viable && curve.breakevenUnits !== null && curve.breakevenUnits <= maxX) {
    const bx = xOf(curve.breakevenUnits);
    const beRev = curve.breakevenUnits * scenario.atCurrent.unitNetRevenue;
    const by = yOf(beRev);
    html += `<line x1="${bx}" y1="${pad.top}" x2="${bx}" y2="${H - pad.bottom}" stroke="#a78bfa" stroke-dasharray="4 3" />`;
    html += `<circle cx="${bx}" cy="${by}" r="5.5" fill="#a78bfa" stroke="#050a14" stroke-width="1.5" />`;
    html += `<text x="${Math.min(W - 150, bx + 8)}" y="${pad.top + 14}" fill="#ddd6fe" font-size="11" class="mono">保本 ${curve.breakevenUnits} 件 · 盈利 ${curve.firstProfitableUnits} 件</text>`;
  }

  if (curve.plannedUnits > 0 && curve.plannedUnits <= maxX) {
    const px = xOf(curve.plannedUnits);
    const py = yOf(scenario.atCurrent.profit);
    html += `<circle cx="${px}" cy="${py}" r="5" fill="#38bdf8" stroke="#050a14" stroke-width="1.5" />`;
    html += `<text x="${Math.min(W - 140, px + 8)}" y="${Math.max(pad.top + 30, py - 8)}" fill="#bae6fd" font-size="10.5" class="mono">当前 Q=${curve.plannedUnits} (${formatCurrency(scenario.atCurrent.profit, currency)})</text>`;
  }

  svg.innerHTML = html;
}

/* ============================================================================
 * SKU Raw Fee Facts Table
 * ============================================================================ */
function renderRawFeesTable(currencyLines, currency) {
  const tbody = $('raw-fees-tbody');
  const countEl = $('raw-fees-count');
  const search = (state.rawSearch || '').trim().toLowerCase();
  const costFilter = state.rawCostFilter || 'all';
  const published = window.publishedSnapshotReadonly;
  const entriesByLine = published ? new Map(currencyLines.map(line=>[line,[
    ...financeSourceEntries([line],'incomeSources'), ...financeSourceEntries([line],'costSources'),
  ]])) : null;

  const filtered = currencyLines.filter((line) => {
    if (state.focusedSkuKey && `${line.sid || ''}::${line.sku}` !== state.focusedSkuKey) {
      return false;
    }
    if (search) {
      const hay = [
        line.sku,
        line.sid,
        line.asin,
        line.month,
        line.salesBatch,
        line.allocationBasis,
        ...(line.refs || []),
        ...(entriesByLine?.get(line) || []).map(publishedSourceSearchText),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (costFilter === 'reversals') {
      const fields = ['refund', 'purchase', 'freight', 'storage', 'agedStorage', 'platform', 'ads', 'returns', 'other'];
      return fields.some((f) => toNum(line[f], 0) < 0);
    }
    if (costFilter === 'missing') {
      return (Array.isArray(line.missing) && line.missing.length > 0) || line.inventoryValue == null;
    }
    if (published && costFilter !== 'all') {
      const components = {storage:['storage','agedStorage'],freight:['head','fulfillment','residual']};
      const accounts = components[costFilter] || [costFilter];
      if (entriesByLine.get(line).some(row=>accounts.includes(row.type))) return true;
    }
    if (costFilter === 'storage') {
      return toNum(line.storage, 0) !== 0 || toNum(line.agedStorage, 0) !== 0;
    }
    if (costFilter !== 'all') {
      return toNum(line[costFilter], 0) !== 0;
    }
    return true;
  });

  countEl.textContent = `共 ${filtered.length} 条账期与 SKU 汇总，展开可核对来源明细`;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="fin-text-muted">当前筛选条件下无匹配原始费用事实行</td></tr>`;
    enhanceFinanceTables($('raw-fees-section'));
    return;
  }

  tbody.innerHTML = filtered
    .map((line,index) => {
      const singleSum = summarize([line]);
      const storageAll = toNum(line.storage, 0) + toNum(line.agedStorage, 0);
      const invMissing =
        line.inventoryValue === null ||
        line.inventoryValue === undefined ||
        hasMissing(line.missing, 'inventory');
      const hasRev = ['refund', 'purchase', 'freight', 'storage', 'agedStorage', 'platform', 'ads', 'returns', 'other'].some(
        (k) => toNum(line[k], 0) < 0,
      );
      const prov = singleSum.provisional || (line.missing && line.missing.length > 0);
      const rowKey = `${line.sid || ''}::${line.sku}`;
      const selected = state.focusedSkuKey === rowKey;
      const cur = line.currency || currency;

      return `<tr class="${selected ? 'is-selected' : ''}" data-raw-sku="${escapeHtml(isUnallocatedLine(line) ? '' : rowKey)}">
        <td class="mono">${escapeHtml(line.month || '')}</td>
        <td class="mono">${escapeHtml(line.sid || '')}</td>
        <td>
          <strong class="mono">${escapeHtml(isUnallocatedLine(line) ? '待分摊公共费用' : line.sku)}</strong>
          ${line.asin ? `<div class="fin-text-muted mono">${escapeHtml(line.asin)} ${escapeHtml(line.site || '')}</div>` : ''}
          ${line.allocationBasis ? `<div class="fin-text-muted">分摊：${escapeHtml(line.allocationBasis)}</div>` : ''}
        </td>
        <td class="mono">${escapeHtml(cur)}</td>
        <td class="num">${escapeHtml(formatInt(line.units))} / ${escapeHtml(formatInt(line.returnUnits))}</td>
        <td class="num">${escapeHtml(formatCurrency(singleSum.netSales, cur))}</td>
        <td class="num">
          ${escapeHtml(formatCurrency(line.purchase, cur))}<br/>
          <span class="fin-text-muted">${escapeHtml(formatCurrency(line.freight, cur))} / ${escapeHtml(formatCurrency(storageAll, cur))}</span>
        </td>
        <td class="num">
          ${escapeHtml(formatCurrency(line.platform, cur))} / ${escapeHtml(formatCurrency(line.ads, cur))}<br/>
          <span class="fin-text-muted">${escapeHtml(formatCurrency(line.returns, cur))} / ${escapeHtml(formatCurrency(line.other, cur))}</span>
        </td>
        <td class="num">${escapeHtml(formatCurrency(line.cashPurchase == null || line.cashFreight == null ? null : line.cashPurchase + line.cashFreight, cur))}</td>
        <td class="num ${invMissing ? 'fin-text-warn' : ''}">${escapeHtml(formatCurrency(line.inventoryValue, cur, invMissing))}</td>
        <td class="num ${singleSum.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(singleSum.profit, cur))}</td>
        <td>
          ${published ? renderPublishedSourceDetails(entriesByLine.get(line),index) :
            `<details><summary>来源明细（${line.refs?.length || 0}）</summary><ul>${(line.refs || []).map(ref=>'<li>'+sourceReference(ref,line)+'</li>').join('')}</ul></details>`}
          <div>
            ${prov ? `<span class="fin-badge fin-badge-warn">暂估${line.missing?.length ? `: ${escapeHtml(line.missing.join(','))}` : ''}</span>` : ''}
            ${hasRev ? '<span class="fin-badge fin-badge-live">含冲回</span>' : ''}
          </div>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('[data-published-raw-proof]').forEach(button=>{
    button.onclick=()=>{
      const line=filtered[Number(button.dataset.publishedRawProof)];
      const sources=entriesByLine.get(line);
      const matches=search ? sources.filter(row=>publishedSourceSearchText(row).includes(search)) : [];
      showProof({rows:[...(matches.length ? matches : sources)],currency:line.currency,label:'已发布账本逐笔来源',
        hideTotals:true,period:line.month,shopSid:line.sid,scopeLabel:line.asin || line.sku,
        auditNote:(matches.length ? '按来源搜索列示命中的分录。' : '')+'按分录列示销售、退款与费用金额，不跨科目加总。'});
    };
  });
  tbody.querySelectorAll('[data-raw-sku]').forEach(tr => {
    tr.addEventListener('click', event => {
      if (event.target.closest('details')) return;
      if (tr.dataset.rawSku) toggleFocusSku(tr.dataset.rawSku);
    });
  });
  enhanceFinanceTables($('raw-fees-section'));
}

/* ============================================================================
 * AI Closed-Loop UI (Analyze -> Verify -> Adopt/Reject -> Review -> Replay)
 * ============================================================================ */
function getActiveStrategy() {
  const reg = state.aiState.registry;
  return reg.versions.find((v) => v.id === reg.activeVersionId) || reg.versions[0];
}

function publishedSourceSearchText(row) {
  return [row.order,row.sourceId,row.reference,row.date,financeProofAccount(row.type)].filter(Boolean).join(' ').toLowerCase();
}

function renderPublishedSourceDetails(rows,index) {
  if (!rows.length) return '<span class="fin-text-muted">无已发布来源分录</span>';
  return '<details><summary>来源明细（'+rows.length+'）</summary><button type="button" class="ledger-link"'+
    ' data-published-raw-proof="'+index+'">逐笔核对凭证</button></details>';
}

function persistAi() {
  saveAiState(state.aiState);
}

function financeReviewFactsMarkup(snap) {
  if (!snap?.review) return '';
  const {comparison,costGaps} = snap.review;
  const currency = snap.scope.currency;
  const money = value=>escapeHtml(formatCurrency(value,currency));
  const margin = value=>value===null ? '—' : formatPct(value,2);
  const gaps = Object.entries(costGaps).map(([fee,rows])=>{
    const zeros=rows.filter(row=>row.status==='零值待核').length;
    const label=auditAccounts[fee]+'待核';
    return rows.length ? `<button type="button" class="ledger-link" data-review-cost-gap="${fee}">${label} ${rows.length} 项 · 零值 ${zeros} · 缺金额 ${rows.length-zeros} · 查看凭证</button>` : `<span>${label} 0 项</span>`;
  });
  const currentProfit = snap.metrics['FIN.PROFIT'];
  const facts = `<div><strong>账本核算</strong> · 当前经营利润 ${money(currentProfit?.value)}${snap.provisional?' · 暂估':''}</div>`;
  const differences = comparison ? `<div><strong>同范围凭证归因</strong> · 经营利润 ${money(comparison.before.profit)} → ${money(comparison.after.profit)} · 利润率 ${margin(comparison.before.margin)} → ${margin(comparison.after.margin)}</div>
    <div>凭证补账对利润的影响 ${money(comparison.backfill)} · 其他已核对凭证变动 ${money(comparison.reconciled-comparison.backfill)} · 待核差额 ${money(comparison.unattributed)}
    ${comparison.rows.length ? '<button type="button" class="ledger-link" data-review-deltas="all">查看逐笔金额和原始凭证</button>' : ''}</div>
    ${comparison.products.length ? `<details><summary>查看补账前后 ASIN 盈亏与利润率</summary><table><thead><tr><th>ASIN</th><th>调整前经营利润</th><th>调整后经营利润</th><th>调整前利润率</th><th>调整后利润率</th><th>补账贡献</th></tr></thead><tbody>${comparison.products.map((row,index)=>
      `<tr><td>${comparison.rows.some(item=>item.asin===row.asin) ? `<button type="button" class="ledger-link" data-review-deltas="${index}">${escapeHtml(row.asin || unresolved)}</button>` : escapeHtml(row.asin || unresolved)}</td><td>${money(row.before.profit)}</td><td>${money(row.after.profit)}</td><td>${margin(row.before.margin)}</td><td>${margin(row.after.margin)}</td><td>${money(row.backfill)}</td></tr>`).join('')}</tbody></table></details>` : ''}`
    : '<div class="fin-text-muted">当前范围没有可比的历史账本，历史变动原因待核。可选择同一店铺、月份和币种查看已留档的对比。</div>';
  return `${facts}${differences}<div>${gaps.join(' · ')}</div>`;
}

function bindFinanceReviewFacts(target,snap) {
  if (!snap?.review) return;
  const {comparison,costGaps} = snap.review;
  const {currency,sid} = snap.scope;
  const kinds = {backfill:'凭证补账',correction:'凭证金额更正',new:'新增凭证入账'};
  target.querySelectorAll('[data-review-deltas]').forEach(button=>{
    button.onclick=()=>{
      const product = comparison.products[button.dataset.reviewDeltas];
      const selected = product ? comparison.rows.filter(row=>row.asin===product.asin) : comparison.rows;
      const rows = selected.map(row=>({...row,
        reference:row.reference+' · 凭证金额 '+formatCurrency(row.before,currency)+' → '+formatCurrency(row.after,currency),
        status:kinds[row.kind]}));
      showProof({rows,currency,scopeLabel:product?.asin,shopSid:sid,label:'经营利润变动',
        expected:product ? product.profitDelta : comparison.profitDelta,
        auditNote:'凭证行按对利润的净影响显示。费用补入扣减利润。核对差额为仍待核实的变动。'});
    };
  });
  target.querySelectorAll('[data-review-cost-gap]').forEach(button=>{
    button.onclick=()=>{
      const fee=button.dataset.reviewCostGap;
      showProof({rows:[...costGaps[fee]],currency,shopSid:sid,label:auditAccounts[fee]+'待核',expected:null,auditOnly:true,
        auditNote:'零值待核和缺金额单列。点击订单号核对原始采购或头程字段。'});
    };
  });
}

function publishedAdviceEvidenceMarkup(evidence,scope) {
  if (!evidence.entries.length) return '<p class="fin-text-muted">当前范围没有与此建议匹配的已发布分录。</p>';
  const label=evidence.basis==='mentioned-accounts' ? '建议涉及科目的账本核查' : '当前账本主要费用核查';
  return '<details><summary>'+label+'（'+evidence.entries.length+' 项）</summary>'+
    '<p class="fin-text-muted">按同店铺、账期和币种匹配账本分录。</p>'+evidence.entries.map((item,index)=>{
      const parts=[item.asin || unresolved,item.sid,financeProofAccount(item.fee),formatCurrency(item.amount,scope.currency)];
      if (item.missing) parts.push(item.missing+' 笔金额待补');
      return '<div><button type="button" class="ledger-link" data-published-advice-proof="'+index+'">'+
        escapeHtml(parts.join(' · ')+' · 查看凭证')+'</button></div>';
    }).join('')+'</details>';
}

function renderAiSection() {
  if(window.publishedSnapshotReadonly){
    const snap=state.latestSnapshot;
    const scope=snap?.scope;
    $('ai-strategy-badge').textContent='已发布评估';
    $('ai-payload-meta').textContent=scope?[scope.month==='ALL'?'全部月份':scope.month,scope.currency].filter(Boolean).join(' · '):'等待财务快照';
    $('btn-run-ai').hidden=true;
    $('review-steps').hidden=true;
    $('ai-raw-details').hidden=true;
    $('ai-strategy-panel').closest('article').hidden=true;
    $('ai-finance-alerts').hidden=!snap;
    if(snap){
      const alerts=$('ai-finance-alerts');
      renderFinanceAlerts(alerts,state.financeAlerts,scope.currency,false);
      alerts.querySelector('[data-fin-alert-ai]').hidden=true;
    }
    const facts=$('ai-asin-ledger');
    facts.innerHTML=financeReviewFactsMarkup(snap);
    bindFinanceReviewFacts(facts,snap);
    const exact=scope&&scope.sku==='ALL'&&scope.asin==='ALL';
    const reportKey=exact?'fin:'+scope.month+':'+scope.currency+(scope.sid==='ALL'?'':':'+scope.sid):'';
    const entry=state.finance?.publishedAnalysis?.[reportKey];
    const result=$('ai-summary-box');
    result.closest('article').querySelector('h3').textContent='AI 财务评估';
    result.closest('article').querySelector('.fin-sub').textContent='按已发布账期和原币生成。采购、物流和仓储数据可沿来源明细核对。';
    if(entry){
      const evidence=publishedFinanceAdviceEvidence(entry,getActiveCurrencyLines(),scope);
      result.innerHTML='<h4>经营评估</h4><p>'+escapeHtml(entry.assessment)+'</p><h4>下一步核查</h4><p>'+
        escapeHtml(entry.action)+'</p><small>OpenAI · '+escapeHtml(new Date(entry.generatedAt).toLocaleString('zh-CN'))+'</small>'+
        publishedAdviceEvidenceMarkup(evidence,scope);
      result.querySelectorAll('[data-published-advice-proof]').forEach(button=>{
        button.onclick=()=>{
          const item=evidence.entries[Number(button.dataset.publishedAdviceProof)];
          const rows=item.rows.map(row=>({...row,amount:item.fee==='refund'&&row.amount!=null ? -row.amount : row.amount}));
          showProof({rows,currency:scope.currency,label:financeProofAccount(item.fee),expected:item.amount,
            period:scope.month,shopSid:item.sid,scopeLabel:item.asin || unresolved});
        };
      });
    }else{
      result.textContent=exact?'该店铺、账期和币种暂无已发布的模型评估。':'模型评估按店铺、账期和币种发布。当前商品的凭证和异常仍可逐项核对。';
    }
    return;
  }
  const activeStrategy = getActiveStrategy();
  $('ai-strategy-badge').textContent = `策略版本：${activeStrategy.id} (${activeStrategy.version})`;

  const snap = state.latestSnapshot;
  const runButton = $('btn-run-ai');
  runButton.disabled = !snap || Boolean(state.aiRequest);
  runButton.textContent = state.aiRequest ? 'AI 分析中...' : '分析利润与成本';
  const anomalyButton = document.querySelector('[data-fin-alert-ai]');
  if (anomalyButton) anomalyButton.disabled = !snap || Boolean(state.aiRequest) || !Object.values(state.financeAlerts).some(rows=>rows.length);
  const alerts=$('ai-finance-alerts');
  alerts.hidden=!snap;
  if (snap) {
    renderFinanceAlerts(alerts,state.financeAlerts,snap.scope.currency,false);
    const preview = buildLlmPayload(snap, activeStrategy,{requireEvidence:true});
    $('ai-payload-meta').textContent =
      `快照 ${snap.snapshotId} · 输入 ${preview.meta.charCount}/${preview.meta.maxChars} 字符 · 样本 ${preview.meta.sampleCount}/${preview.meta.totalCount}（覆盖率 ${formatPct(preview.meta.coverageRate)}）`;
  } else {
    $('ai-payload-meta').textContent = '等待财务快照';
  }

  // Status banner
  const statusEl = $('ai-status-banner');
  if (state.aiBanner && (!state.aiBanner.scope || state.aiBanner.scope === snap?.snapshotId)) {
    statusEl.classList.remove('fin-hidden');
    statusEl.className = `fin-callout ${state.aiBanner.level === 'warn' ? 'is-warn' : state.aiBanner.level === 'danger' ? 'is-danger' : ''}`;
    statusEl.textContent = state.aiBanner.text;
  } else {
    statusEl.classList.add('fin-hidden');
    statusEl.textContent = '';
  }

  // Analysis Summary & Verified Recommendations
  const last = snap ? state.aiState.analysisHistory.find(item=>item.scopeKey===snap.snapshotId) : null;
  if (last?.ok && last.verification.parsedOk) {
    const checked=recheckFinanceCostEvidence(last.verification,snap);
    if (checked!==last.verification) {
      last.verification=checked;
      persistAi();
    }
  }
  const attribution = last?.verification?.attribution;
  const attributionPassed = attribution?.verified===true;
  const stages = [['锁定数据', snap ? [snap.scope.month === 'ALL' ? '全部月份' : snap.scope.month,
    snap.scope.sid === 'ALL' ? '全部店铺' : snap.scope.sid, snap.scope.currency, snap.scope.asin === 'ALL' ? '全部 ASIN' : snap.scope.asin].join(' · ') : '等待快照'],
    ['模型归因', state.aiRequest ? '分析中' : attributionPassed ? '原文凭证核验通过' : attribution ? '原文归因待核验' : last?.ok ? '旧结果待重新核验' : last ? '请求失败' : '等待分析'],
    ['证据核验', last?.ok ? (attributionPassed ? last.verification.stats.verifiedCount : 0) + ' / ' + last.verification.stats.totalItems + ' 条通过' : '等待模型结果'],
    ['执行复盘', '采纳建议后按账期核对实际结果']];
  $('review-steps').innerHTML = stages.map(([title, detail]) => '<div><strong>'+escapeHtml(title)+'</strong><small>'+escapeHtml(detail)+'</small></div>').join('');
  const summaryBox = $('ai-summary-box');
  const recsList = $('ai-recs-list');
  const rawDetails = $('ai-raw-details');
  const rawPre = $('ai-raw-pre');
  rawDetails.querySelector('[data-rejected-attribution]')?.remove();
  if (!last?.ok) {
    rawDetails.classList.add('fin-hidden');
    rawDetails.open = false;
    rawPre.textContent = '';
  }

  const reviewFacts = financeReviewFactsMarkup(snap);
  const unitAlert = snap?.unitContributionWarning
    ? `<div class="fin-callout is-danger">${escapeHtml(snap.unitContributionWarning)}</div>`
    : '';

  if (!last) {
    summaryBox.innerHTML = `${unitAlert}${reviewFacts}<div>点击「分析利润与成本」，系统将基于账本快照生成建议并核验所引指标与费用凭证。</div>`;
    recsList.innerHTML = '';
  } else if (!last.ok) {
    summaryBox.innerHTML = `${unitAlert}${reviewFacts}<div><strong>AI 请求状态：</strong>${escapeHtml(last.error)}</div>`;
    recsList.innerHTML = '';
  } else {
    const v = last.verification;
    const repair = last.rangeRepair;
    const attributionRepair = last.attributionRepair;
    const attributionNotice = attributionPassed
      ? attributionRepair ? '模型原文归因已重生成一次并通过凭证核验。' : '模型原文归因通过凭证核验。'
      : attribution ? '模型原文归因待核验。'+(attributionRepair ? '已重生成一次。' : '')
        : '旧模型原文待按新版凭证规则重新核验。';
    const verifiedCount = attributionPassed ? v.stats.verifiedCount : 0;
    summaryBox.innerHTML = `
      ${unitAlert}${reviewFacts}
      <div><strong>AI 建议</strong> · ${escapeHtml(last.model)}</div>
      <div>${escapeHtml(attributionNotice)}${attribution?.issues?.length ? ' '+escapeHtml(attribution.issues.join('；')) : ''}${attributionRepair?.error ? ' '+escapeHtml(attributionRepair.error) : ''}</div>
      <div class="fin-text-muted mono" style="margin-top:6px;">
        共 ${v.stats.totalItems} 条建议 · 已核验 ${verifiedCount} · 待核验 ${v.stats.totalItems-verifiedCount} · 无效指标引用 ${v.stats.invalidRefCount} · 可执行比例 ${formatPct(attributionPassed ? v.stats.actionableRate : 0)}
      </div>
      ${repair ? `<div class="fin-text-muted">已重新生成 ${repair.attempted} 条 · 通过复核 ${repair.repaired} 条${repair.error ? ' · '+escapeHtml(repair.error) : ''}</div>` : ''}
    `;

    recsList.innerHTML = v.items
      .map((rec, idx) => {
        const verified = attributionPassed && rec.verified;
        const evidence = rec.costEvidenceRows || (rec.costEvidence ? [rec.costEvidence] : []);
        const links = evidence.map((item,index)=>`<div><button type="button" class="ledger-link" data-ai-cost-proof="${idx}:${index}">${escapeHtml(item.asin+' · '+auditAccounts[item.fee]+' '+formatCurrency(item.amount,snap.scope.currency)+' · 查看凭证')}</button></div>`).join('');
        const effect = rec.expectedEffect;
        const metric = snap.metrics[effect?.metricId];
        const min=Number(effect?.predictedMin), max=Number(effect?.predictedMax);
        const valid=metric && !rec.predictionRangeInvalid && Number.isFinite(min) && Number.isFinite(max) && min<=max;
        const format = value => metric?.unit==='ratio' ? formatPct(value) : metric?.unit===snap.scope.currency
          ? formatCurrency(value,metric.unit) : `${value} ${metric?.unit || ''}`.trim();
        const interval = valid ? `${metric.label} ${format(min)} 至 ${format(max)}` : '区间待核验';
        return `<div class="fin-rec-card ${verified ? '' : 'is-pending'}">
          <div class="fin-rec-head">
            <strong>${escapeHtml(evidence[0] ? `${evidence[0].asin} · ${auditAccounts[evidence[0].fee]}` : `建议 ${idx + 1}`)}</strong>
            <span class="fin-badge ${verified ? 'fin-badge-live' : 'fin-badge-warn'}">${verified ? '已核验' : '待核验'}</span>
          </div>
          <div><strong>建议动作：</strong>${escapeHtml(rec.historicalClaim ? '历史归因需补充凭证。' : rec.action || '待补')}</div>
          <div class="fin-text-muted"><strong>适用范围：</strong>${escapeHtml(rec.scope || '待补')} · <strong>复盘日期：</strong><span class="mono">${escapeHtml(rec.reviewDate || '待补')}</span></div>
          <div class="fin-text-muted"><strong>引用指标：</strong><span class="mono">${escapeHtml((rec.metricRefs || []).join(', ') || '无')}</span></div>
          <div class="fin-text-muted"><strong>预测区间：</strong>${escapeHtml(interval)}${rec.regeneratedRange ? ' · 重生成后已核验' : ''}</div>
          ${evidence.length>1 ? `<details><summary>${evidence[0].basis==='store'?'店铺费用对应的 ASIN 明细':'ASIN 费用明细'}（${evidence.length} 项）</summary>${links}</details>` : links}
          <div class="fin-text-muted"><strong>不确定性：</strong>${escapeHtml(rec.historicalClaim ? '需按账本凭证核对。' : rec.uncertainty || '待补')}</div>
          ${rec.issues?.length ? `<div class="fin-text-warn" style="margin-top:4px;">核验提示：${escapeHtml(rec.issues.join('；'))}</div>` : ''}
          <div class="fin-rec-actions">
            <input type="text" class="fin-control fin-control-sm" placeholder="负责人" data-rec-owner="${idx}" value="财务负责人" style="width:110px;" />
            <input type="text" class="fin-control fin-control-sm" placeholder="采纳/拒绝理由" data-rec-reason="${idx}" style="flex:1;min-width:140px;" />
            <button type="button" class="fin-btn fin-btn-xs fin-btn-primary" data-rec-adopt="${idx}" ${verified ? '' : 'disabled'}>采纳并执行</button>
            <button type="button" class="fin-btn fin-btn-xs fin-btn-danger" data-rec-reject="${idx}">拒绝留档</button>
          </div>
        </div>`;
      })
      .join('');

    recsList.querySelectorAll('[data-ai-cost-proof]').forEach(btn=>{
      btn.addEventListener('click',()=>{
        const [item,index]=btn.dataset.aiCostProof.split(':').map(Number);
        const rec=v.items[item];
        openReviewCostProof(rec.costEvidenceRows?.[index] || rec.costEvidence);
      });
    });
    recsList.querySelectorAll('[data-rec-adopt], [data-rec-reject]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isAdopt = btn.hasAttribute('data-rec-adopt');
        const idx = Number(isAdopt ? btn.dataset.recAdopt : btn.dataset.recReject);
        const rec = v.items[idx];
        if (isAdopt && (!attributionPassed || !rec.verified)) return;
        const owner = recsList.querySelector(`[data-rec-owner="${idx}"]`)?.value || '未指定';
        const reason =
          recsList.querySelector(`[data-rec-reason="${idx}"]`)?.value ||
          (isAdopt ? '经核验纳入执行' : '暂不执行');
        const created = createAdviceRecord({
          recommendation: {...rec,judgment:rec.costEvidence ? rec.costEvidence.asin+' · '+auditAccounts[rec.costEvidence.fee] : '待核验建议'},
          snapshot: state.latestSnapshot,
          strategyVersion: activeStrategy.id,
          owner,
        });
        const decided = recordAdviceDecision(created, {
          decision: isAdopt ? 'adopted' : 'rejected',
          reason,
          owner,
          executedAt: isAdopt ? new Date().toISOString().slice(0, 10) : null,
        });
        state.aiState.adviceRecords = [decided, ...state.aiState.adviceRecords];
        persistAi();
        renderAiSection();
      });
    });

    rawDetails.classList.remove('fin-hidden');
    rawDetails.querySelector('summary').textContent = attributionPassed
      ? '查看通过归因核验的模型原文' : '查看待核验模型原文';
    rawPre.textContent = (v.rawResponse || '')+(repair?.rawResponse && !repair.error ? '\n\n重新生成的区间原文\n'+repair.rawResponse : '');
    const rejectedRaw = attributionRepair?.rejectedRaw || (repair?.error && repair.rawResponse) || '';
    if (rejectedRaw) {
      const rejected = document.createElement('details');
      rejected.dataset.rejectedAttribution='';
      const label = document.createElement('summary');
      label.textContent='查看被拒绝的响应（留档）';
      const text = document.createElement('pre');
      text.className='mono';
      text.textContent=rejectedRaw;
      rejected.append(label,text);
      rawDetails.append(rejected);
    }
  }

  bindFinanceReviewFacts(summaryBox,snap);
  renderAdviceRecords();
  renderStrategyPanel();
}

function renderAdviceRecords() {
  const list = $('ai-records-list');
  const allRecords = state.aiState.adviceRecords || [];
  const scope = state.latestSnapshot?.scope;
  const records = scope ? allRecords.filter(rec => ['sid','currency','sku','asin'].every(k =>
    (rec.baselineScope?.[k] || 'ALL') === (scope[k] || 'ALL')) &&
    (scope.month === 'ALL' || rec.baselineScope?.month === scope.month || rec.reviewDate?.slice(0,7) === scope.month)) : [];
  if (records.length === 0) {
    list.innerHTML = `<div class="fin-text-muted">尚无已采纳或留档的建议记录。执行 AI 分析并采纳/拒绝后将在此进入复盘闭环。</div>`;
    return;
  }

  list.innerHTML = records
    .slice(0, 8)
    .map(rec => {
      const idx = allRecords.indexOf(rec);
      const reviewMonth = rec.reviewDate?.slice(0,7);
      const rev = scope.month === 'ALL' || scope.month === reviewMonth ? rec.review : null;
      const statusBadge = rev
        ? `<span class="fin-badge ${rev.status === 'reviewed' ? 'fin-badge-live' : 'fin-badge-warn'}">${escapeHtml(rev.statusLabel)}</span>`
        : `<span class="fin-badge fin-badge-info">${rec.decision === 'adopted' ? '观察中' : rec.decision === 'rejected' ? '已拒绝' : '待决策'}</span>`;

      let revHtml = '';
      if (rev && rev.status === 'reviewed') {
        const vb = rev.varianceBreakdown || {};
        revHtml = `
          <div class="fin-kv"><span>基线 → 预测区间 → 实际</span><span class="mono">${rev.baseline} → [${rev.predictedRange?.[0]}, ${rev.predictedRange?.[1]}] → <strong>${rev.actualValue}</strong></span></div>
          <div class="fin-kv"><span>预测偏差 / 干扰因素</span><span class="mono">${rev.predictionError} (${rev.withinRange ? '区间内' : '偏离预测'}) · ${escapeHtml((rev.confounders || []).join('、') || '无')}</span></div>
          <div class="fin-variance-grid mono">
            <div class="fin-var-chip">售价偏差<br/><strong>${vb.priceVariance ?? 0}</strong></div>
            <div class="fin-var-chip">销量偏差<br/><strong>${vb.volumeVariance ?? 0}</strong></div>
            <div class="fin-var-chip">成本偏差<br/><strong>${vb.costVariance ?? 0}</strong></div>
            <div class="fin-var-chip">退货偏差<br/><strong>${vb.returnVariance ?? 0}</strong></div>
          </div>
        `;
      } else if (rev) {
        revHtml = `<div class="fin-text-warn">${escapeHtml(rev.note || '')}</div>`;
      }

      return `<div class="fin-record-card">
        <div class="fin-rec-head">
          <strong>${escapeHtml(rec.action || rec.judgment)}</strong>
          ${statusBadge}
        </div>
        <div class="fin-text-muted">负责人：${escapeHtml(rec.owner || '待补')} · 策略 <span class="mono">${escapeHtml(rec.strategyVersion)}</span> · 基线账期 <span class="mono">${escapeHtml(rec.baselineScope?.month === 'ALL' ? '全部月份' : rec.baselineScope?.month || '待补')}</span> · 复盘日 <span class="mono">${escapeHtml(rec.reviewDate || '待补')}</span></div>
        <div class="fin-text-muted">决策理由：${escapeHtml(rec.decisionReason || '无')}</div>
        ${revHtml}
        <div class="fin-rec-actions">
          <input type="text" class="fin-control fin-control-sm" placeholder="记录干扰因素（如缺货、促销、费率变化）" data-conf="${idx}" value="${escapeHtml((rec.confounders || []).join(','))}" style="flex:1;min-width:160px;" />
          <button type="button" class="fin-btn fin-btn-xs fin-btn-outline" data-run-review="${idx}">按当前快照复盘</button>
        </div>
      </div>`;
    })
    .join('');

  list.querySelectorAll('[data-run-review]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.runReview);
      const rec = state.aiState.adviceRecords[idx];
      if (!rec || !state.latestSnapshot) return;
      const confInput = list.querySelector(`[data-conf="${idx}"]`)?.value || '';
      const confounders = confInput
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = evaluateReviewOutcome(rec, state.latestSnapshot, {
        asOfDate: state.finance?.asOf || new Date().toISOString().slice(0, 10),
        confounders,
      });
      state.aiState.adviceRecords[idx] = updated;
      persistAi();
      renderAiSection();
    });
  });
}

async function buildHeldOutCasesFromHistory(active, candidate) {
  const {months, asOf, snapshotId} = state.finance;
  const currency = state.activeChartCurrency;
  const sid = state.filters.sid;
  const current = asOf.slice(0, 7);
  const training = new Set(candidate.trainingMonths || []);
  const eligible = months.filter(month => month < current && !training.has(month)).sort();
  const cases = [];
  for (let i=0; i<eligible.length-1; i++) {
    const month = eligible[i], next = eligible[i+1];
    const monthIndex = m => Number(m.slice(0,4))*12 + Number(m.slice(5,7));
    if (monthIndex(next) !== monthIndex(month)+1) continue;
    const scoped = period => getFilteredLines(period).filter(l => l.currency===currency && (!state.focusedSkuKey || l.sid+'::'+l.sku===state.focusedSkuKey));
    const before=scoped(month), after=scoped(next);
    const summary=summarize(before), actual=summarize(after);
    if (!summary.units || !actual.units || summary.provisional || actual.provisional) continue;
    const snapshot=buildAnalysisSnapshot({scope:{month,sid:state.latestSnapshot?.scope.sid || sid,currency,sku:state.latestSnapshot?.scope.sku || 'ALL',asin:state.asin || 'ALL'},summary,lines:before,
      asOf:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10),
      snapshotId:snapshotId+'-'+month});
    const outputsByVersion={};
    for (const strategy of [active,candidate]) {
      const result=await requestFinanceAnalysis(snapshot,{strategy,regenerateInvalidRange:false,extraContext:'仅用该期事实预测下一完整月份的 FIN.CONTRIBUTION。'});
      if(!result.ok) break;
      outputsByVersion[strategy.id]=result.rawText;
    }
    if(Object.keys(outputsByVersion).length===2) cases.push({month,snapshot,outputsByVersion,
      actualOutcome:{'FIN.CONTRIBUTION':actual.contribution}});
    if(cases.length>=3) break;
  }
  return cases;
}

function renderStrategyPanel() {
  const panel = $('ai-strategy-panel');
  const reg = state.aiState.registry;
  const active = getActiveStrategy();
  const candidates = reg.versions.filter((v) => v.status === 'candidate');
  const latestCandidate = candidates[candidates.length - 1] || null;
  const rollbackTargets = reg.versions.filter((v) => v.id !== active.id && v.status !== 'candidate');

  panel.innerHTML = `
    <div class="fin-panel-head" style="margin-bottom:4px;">
      <h4>策略版本管理、留出历史回放与回退</h4>
      <button type="button" class="fin-btn fin-btn-xs fin-btn-outline" id="btn-propose-strategy">基于复盘生成候选策略</button>
    </div>
    <div class="fin-text-muted">当前启用：<strong class="mono">${escapeHtml(active.id)}</strong>（${escapeHtml(active.label)}）</div>
    ${
      latestCandidate
        ? `<div class="fin-record-card">
            <div class="fin-rec-head">
              <strong>候选：${escapeHtml(latestCandidate.id)} (${escapeHtml(latestCandidate.version)})</strong>
              <span class="fin-badge ${latestCandidate.replayReport?.passed ? 'fin-badge-live' : 'fin-badge-warn'}">${latestCandidate.replayReport ? (latestCandidate.replayReport.passed ? '回放通过' : '回放未过') : '待回放'}</span>
            </div>
            <div class="fin-text-muted">${escapeHtml(latestCandidate.rationale || '')}</div>
            ${
              latestCandidate.replayReport
                ? `<div class="mono fin-text-muted" style="margin-top:6px;">
                    留出月份：${escapeHtml(latestCandidate.replayReport.monthsCovered.join(', ') || '无')} ·
                    引用错误率 ${formatPct(latestCandidate.replayReport.baseline.citationErrorRate)}→${formatPct(latestCandidate.replayReport.candidate.citationErrorRate)} ·
                    预测误差 ${formatPct(latestCandidate.replayReport.baseline.meanPredictionErrorRate)}→${formatPct(latestCandidate.replayReport.candidate.meanPredictionErrorRate)} ·
                    可执行率 ${formatPct(latestCandidate.replayReport.baseline.actionableRate)}→${formatPct(latestCandidate.replayReport.candidate.actionableRate)}
                  </div>
                  <div style="margin-top:4px;">${escapeHtml(latestCandidate.replayReport.verdict)}</div>`
                : ''
            }
            <div class="fin-form-inline" style="margin-top:8px;">
              <button type="button" class="fin-btn fin-btn-xs fin-btn-outline" id="btn-replay-candidate">运行历史月份回放</button>
              <input type="text" id="inp-approve-owner" class="fin-control fin-control-sm" placeholder="确认负责人" style="width:110px;" />
              <input type="text" id="inp-approve-reason" class="fin-control fin-control-sm" placeholder="变更依据" style="flex:1;min-width:130px;" />
              <button type="button" class="fin-btn fin-btn-xs fin-btn-primary" id="btn-activate-candidate">确认启用</button>
            </div>
          </div>`
        : ''
    }
    ${
      rollbackTargets.length > 0
        ? `<div class="fin-form-inline">
            <select id="sel-rollback-ver" class="fin-control fin-control-sm mono">
              ${rollbackTargets.map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.id)} (${escapeHtml(v.version)})</option>`).join('')}
            </select>
            <input type="text" id="inp-rollback-owner" class="fin-control fin-control-sm" placeholder="回退负责人" style="width:110px;" />
            <button type="button" class="fin-btn fin-btn-xs fin-btn-danger" id="btn-rollback-ver">回退版本</button>
          </div>`
        : ''
    }
  `;

  $('btn-propose-strategy')?.addEventListener('click', async event => {
    const records=state.aiState.adviceRecords.filter(r=>r.review?.status==='reviewed');
    if(!records.length){state.aiBanner={level:'warn',text:'请先完成至少一条有实际结果的财务复盘。'};renderAiSection();return;}
    const button=event.currentTarget; button.disabled=true;
    try {
      const cases=records.slice(-15).map(r=>({metric:r.metricId,error:r.review.absErrorRate,verified:r.verificationStatus}));
      const input='基于以下财务复盘提出一条改进分析提示词的建议。仅输出 JSON {directive,reason}。'+JSON.stringify(cases);
      const response=await fetch('/api/llm/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input})});
      if(!response.ok) throw Error();
      const {text}=await response.json(), suggestion=JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g,''));
      if(typeof suggestion.directive!=='string'||!suggestion.directive.trim()||typeof suggestion.reason!=='string') throw Error();
      const {registry,candidate}=proposeStrategyCandidate(state.aiState.registry,records,{
        promptDirectives:[...active.promptDirectives.slice(0,4),suggestion.directive.slice(0,250)],
        rankingWeights:active.rankingWeights,rationale:suggestion.reason.slice(0,300)});
      candidate.trainingMonths=[...new Set(records.flatMap(r=>[r.baselineScope?.month,r.review?.reviewedAt?.slice(0,7)]).filter(Boolean))];
      state.aiState.registry=registry;persistAi();
    } catch {state.aiBanner={level:'warn',text:'模型提案未就绪，当前策略继续生效。'};}
    finally {button.disabled=false;renderAiSection();}
  });

  $('btn-replay-candidate')?.addEventListener('click', async event => {
    if (!latestCandidate) return;
    event.currentTarget.disabled=true;
    const cases = await buildHeldOutCasesFromHistory(active,latestCandidate);
    const report = replayStrategyOnHistory(active, latestCandidate, cases);
    state.aiState.registry = attachReplayReport(state.aiState.registry, latestCandidate.id, report);
    persistAi();
    renderStrategyPanel();
  });

  $('btn-activate-candidate')?.addEventListener('click', () => {
    if (!latestCandidate) return;
    const approver = $('inp-approve-owner')?.value || '';
    const changeReason = $('inp-approve-reason')?.value || '';
    const res = activateStrategyVersion(state.aiState.registry, latestCandidate.id, {
      approver,
      changeReason,
    });
    if (!res.ok) {
      state.aiBanner = { level: 'warn', text: res.error };
    } else {
      state.aiState.registry = res.registry;
      state.aiBanner = { level: 'info', text: `已启用策略版本 ${latestCandidate.id}（负责人：${approver}）` };
      persistAi();
    }
    renderAiSection();
  });

  $('btn-rollback-ver')?.addEventListener('click', () => {
    const targetId = $('sel-rollback-ver')?.value;
    const approver = $('inp-rollback-owner')?.value || '';
    const res = rollbackStrategyVersion(state.aiState.registry, targetId, {
      approver,
      reason: '界面触发策略版本回退',
    });
    if (!res.ok) {
      state.aiBanner = { level: 'warn', text: res.error };
    } else {
      state.aiState.registry = res.registry;
      state.aiBanner = { level: 'info', text: `已回退至策略版本 ${targetId}（负责人：${approver}）` };
      persistAi();
    }
    renderAiSection();
  });
}

async function handleRunAiAnalysis(anomalyOnly=false) {
  if (window.publishedSnapshotReadonly) return;
  anomalyOnly=anomalyOnly===true;
  const requestedSnapshot=state.latestSnapshot;
  if (!requestedSnapshot || state.aiRequest) return;
  const request={snapshotId:requestedSnapshot.snapshotId,controller:new AbortController()};
  state.aiRequest=request;
  state.aiBanner = {level:'info',scope:request.snapshotId,
    text:anomalyOnly?'AI 正在按 P0、P1、P2 分析当前账期异常…':'正在分析当前财务快照…'};
  renderAiSection();

  const res = await requestFinanceAnalysis(requestedSnapshot, {
    signal:request.controller.signal,
    strategy: getActiveStrategy(),
    requireEvidence:true,
    onRegenerate:(count,kind)=>{
      if (state.aiRequest!==request) return;
      state.aiBanner={level:'info',scope:request.snapshotId,text:kind==='attribution'
        ? '模型原文与原始凭证不符，正在重生成一次并复核…'
        : `${count} 条建议的预测区间不合法，正在重新生成并核验…`};
      renderAiSection();
    },
    extraContext: anomalyOnly
      ? '按 P0/P1/P2 给简短中文诊断及最多两条核查建议。引用 FIN.ALERT.P0/P1/P2 的数值。P0 为同一已入账商品行采购及头程均异常，P1 为其中一项异常，P2 为其他账务覆盖缺项。等级以系统为准。零值待核与缺失待补均不可推算成已发生成本，也不可宣称已修复。'
      : '按 requiredAttribution 回传原文归因，另给最多两条建议。建议用中文，针对实际 ASIN，引用对应的盈亏指标和采购、头程费用凭证。区分暂估与已确认。',
  });

  if (state.aiRequest !== request) return;
  state.aiRequest = null;
  rememberFinanceAnalysis(state.aiState,requestedSnapshot.snapshotId,res);
  state.aiBanner = res.ok
    ? {
        level: res.verification.attribution?.verified ? 'info' : 'warn',
        text: res.verification.attribution?.verified
          ? `AI ${anomalyOnly?'异常':''}分析完成（模型 ${res.model}，原文归因核验通过，建议 ${res.verification.stats.verifiedCount}/${res.verification.stats.totalItems} 条已核验）`
          : 'AI 模型原文尚未通过归因核验，建议待核验。',
      }
    : { level: 'warn', text: res.error };
  state.aiBanner.scope = requestedSnapshot.snapshotId;
  persistAi();
  renderAiSection();
}

/* ============================================================================
 * Main Orchestration & Event Wiring
 * ============================================================================ */
function getActiveCurrencyLines() {
  const filtered = getFilteredLines();
  if (!state.activeChartCurrency) return filtered;
  return filtered.filter((l) => (l.currency || 'UNKNOWN') === state.activeChartCurrency);
}

function openSkuSources(skuKey, costFilter = 'all') {
  state.focusedSkuKey = skuKey;
  state.scenarioOverride = null;
  state.rawCostFilter = costFilter;
  state.rawSearch = '';
  $('raw-fees-cost-filter').value = costFilter;
  $('raw-fees-search').value = '';
  selectWorkspace('sources');
  const source = $('raw-fees-tbody').querySelector('details');
  if (source) source.open = true;
  $('raw-fees-section').scrollIntoView({behavior:state.reduceMotion ? 'auto' : 'smooth'});
}

function toggleFocusSku(skuKey) {
  state.focusedSkuKey = state.focusedSkuKey === skuKey ? null : skuKey;
  state.scenarioOverride = null;
  renderAll();
}

function applyTableViewMode() {
  const isTable = state.tableView;
  $('cost-3d-canvas').parentElement.classList.toggle('fin-hidden', isTable);
  $('cost-3d-legend').classList.toggle('fin-hidden', isTable);
  $('cost-3d-table-wrap').classList.toggle('fin-hidden', !isTable);

  $('waterfall-svg').parentElement.classList.toggle('fin-hidden', isTable);
  $('waterfall-table-wrap').classList.toggle('fin-hidden', !isTable);
}

const loadingPublishedReviews=new Set();
let activePublishedReview;
function reviewBaseline(finance,month,sid,currency){
  const key=financeReviewKey(month,sid,currency);
  activePublishedReview=key;
  const cached=finance?.reviewBaselines?.[key];
  if(cached||!window.publishedSnapshotReadonly||!finance?.reviewScopes?.includes(key)||loadingPublishedReviews.has(key))return cached;
  loadingPublishedReviews.add(key);
  const query=new URLSearchParams({month,sid,currency,version:finance.reviewVersion});
  fetch('/api/finance/review-baseline?'+query,{cache:'no-store'}).then(async response=>{
    if(!response.ok)return;
    const baseline=await response.json();
    if(!Array.isArray(baseline.lines)||state.finance!==finance)return;
    finance.reviewBaselines??={};
    finance.reviewBaselines[key]=baseline;
    if(activePublishedReview===key)renderAll();
  }).catch(()=>{}).finally(()=>loadingPublishedReviews.delete(key));
}

function renderAll() {
  const fin = state.finance;
  const hasLines = Boolean(fin && Array.isArray(fin.lines) && fin.lines.length > 0);
  $('fin-empty-state').classList.toggle('fin-hidden', hasLines);

  const filtered = getFilteredLines();
  const currencyGroups = summarizeByCurrency(filtered);

  if (
    !state.activeChartCurrency ||
    !currencyGroups.some((g) => g.currency === state.activeChartCurrency)
  ) {
    state.activeChartCurrency = [...currencyGroups].sort((a,b) => b.summary.units - a.summary.units)[0]?.currency || '';
  }

  const activeGroup =
    currencyGroups.find((g) => g.currency === state.activeChartCurrency) || null;
  const activeCurrency = activeGroup?.currency || '';
  const activeLines = activeGroup?.lines || [];
  const activeSummary = activeGroup?.summary || null;
  syncFinanceTableScope(activeCurrency);

  const { rows: skuRows, unallocated, unallocatedSummary } = buildSkuAggregates(
    activeLines,
    activeCurrency,
  );

  // Clear focusedSkuKey if no longer in current scope
  if (state.focusedSkuKey && !skuRows.some((r) => r.key === state.focusedSkuKey)) {
    state.focusedSkuKey = null;
  }

  const focusedRow = state.focusedSkuKey
    ? skuRows.find((r) => r.key === state.focusedSkuKey) || null
    : null;
  const focusLines = focusedRow ? focusedRow.lines : activeLines;
  const focusSummary = focusedRow ? focusedRow.summary : activeSummary;

  renderLedger(focusLines, focusSummary, activeCurrency);
  $('fin-scope-summary').textContent = hasLines
    ? `命中 ${filtered.length} 行 · ${currencyGroups.length} 个币种 · ${skuRows.length} 个 SKU`
    : '无有效账务行';

  $('cost-3d-selected-hint').textContent = focusedRow
    ? `当前选中：${focusedRow.sku} (${focusedRow.sid}) · 点击柱体查看来源明细`
    : '拖拽旋转，点击柱体查看该 SKU 的来源明细';

  renderHeaderMeta();
  renderCurrencyBar(currencyGroups);
  renderKpiCards(focusSummary, activeCurrency, focusLines);
  prepare3DBars(skuRows, activeCurrency);
  draw3DChart();
  renderWaterfall(focusSummary, activeCurrency, focusLines);
  renderMonthlyTrend(activeCurrency);
  renderCostStructure(
    focusSummary,
    focusLines,
    focusedRow ? [focusedRow] : skuRows,
    focusedRow ? [] : unallocated,
    focusedRow ? null : unallocatedSummary,
    activeCurrency,
  );
  renderSkuDeepDive(
    focusSummary,
    focusLines,
    focusedRow,
    activeCurrency,
    activeSummary,
    skuRows,
  );
  state.financeAlerts = financeAlertGroups(focusLines);
  renderRawFeesTable(activeLines, activeCurrency);

  // Keep the comparison in the same ledger scope as the review and the proof dialogs.
  const scopeSid = focusedRow?.sid || state.filters.sid;
  const baseline = reviewBaseline(fin,state.filters.month,scopeSid,activeCurrency);
  const review = focusSummary ? {
    comparison:compareFinanceRevision(baseline,focusLines,{sid:scopeSid},{
      skuMatch:state.filters.sku || '',exactSku:focusedRow?.sku || '',
      asin:state.asin===unresolved ? '' : state.asin || '',
    }),
    costGaps:financeReviewCostGaps(focusLines),
  } : null;
  state.latestSnapshot = focusSummary
    ? buildAnalysisSnapshot({
        scope: {
          month: state.filters.month,
          sid: focusedRow ? focusedRow.sid : state.filters.sid,
          currency: activeCurrency,
          sku: focusedRow ? focusedRow.sku : state.filters.sku || 'ALL',
          asin: state.asin || 'ALL',
        },
        summary: focusSummary,
        lines: focusLines,
        review,
        skuRows: focusedRow ? [focusedRow] : skuRows,
        scenarioBundle: state.latestScenarios,
        alertCounts: Object.fromEntries(Object.entries(state.financeAlerts).map(([key,rows])=>[key,rows.length])),
        asOf: fin?.asOf || '',
        snapshotId: [fin?.snapshotId,state.filters.month,focusedRow?.sid || state.filters.sid,activeCurrency,focusedRow?.sku || state.filters.sku || 'ALL',state.asin || 'ALL',...(focusLines.some(line=>line.costIssues?.length)?['cost-check-v2']:[])].join('/'),
      })
    : null;

  if (state.aiRequest && state.aiRequest.snapshotId !== state.latestSnapshot?.snapshotId) {
    state.aiRequest.controller.abort();
    state.aiRequest = null;
    state.aiBanner = null;
  }
  renderAnomalyBanner(focusSummary, focusedRow ? [focusedRow] : skuRows, activeCurrency, focusLines);
  applyTableViewMode();
  renderAiSection();
  enhanceFinanceTables($('fin-app'));
}

function bindEvents() {
  $('filter-month').addEventListener('change', (e) => {
    state.filters.month = e.target.value;
    state.asin = '';
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    syncUrlParams();
    renderAll();
  });

  $('filter-shop').addEventListener('change', (e) => {
    state.filters.sid = e.target.value;
    state.asin = '';
    // Align currency if a single shop is chosen and currency filter was incompatible
    const shop = (state.finance?.shops || []).find((s) => s.sid === state.filters.sid);
    if (shop?.currency && state.filters.currency !== 'ALL' && state.filters.currency !== shop.currency) {
      state.filters.currency = shop.currency;
      $('filter-currency').value = shop.currency;
    }
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    syncUrlParams();
    renderAll();
  });

  $('filter-currency').addEventListener('change', (e) => {
    state.filters.currency = e.target.value;
    state.asin = '';
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    syncUrlParams();
    renderAll();
  });

  $('filter-sku-input').addEventListener('input', (e) => {
    state.filters.sku = e.target.value;
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    syncUrlParams();
    renderAll();
  });

  $('btn-clear-filters').addEventListener('click', () => {
    resetFinanceTablePreferences();
    state.filters.month = detectLatestOrderMonth(state.finance);
    state.filters.sid = 'ALL';
    state.filters.currency = 'ALL';
    state.filters.sku = '';
    state.asin = '';
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    state.rawCostFilter = 'all';
    state.rawSearch = '';
    $('filter-month').value = state.filters.month;
    $('filter-shop').value = 'ALL';
    $('filter-currency').value = 'ALL';
    $('filter-sku-input').value = '';
    $('raw-fees-cost-filter').value = 'all';
    $('raw-fees-search').value = '';
    syncUrlParams();
    renderAll();
  });

  $('btn-clear-sku-focus').addEventListener('click', () => {
    state.focusedSkuKey = null;
    state.scenarioOverride = null;
    renderAll();
  });

  // Display & accessibility controls
  const pauseAnimation = $('btn-pause-anim');
  function showPlayback(playing) {
    state.animPaused = !playing;
    if (!pauseAnimation) return;
    pauseAnimation.setAttribute('aria-pressed', String(state.animPaused));
    pauseAnimation.textContent = playing ? '暂停动画' : '恢复动画';
  }
  window.addEventListener('dashboardplaybackchange', event => showPlayback(event.detail));
  pauseAnimation?.addEventListener('click', () => window.dashboardPlayback.setPlaying(state.animPaused));
  showPlayback(window.dashboardPlayback.playing);

  $('btn-reduce-motion').addEventListener('click', (e) => {
    state.reduceMotion = !state.reduceMotion;
    document.body.classList.toggle('reduce-motion', state.reduceMotion);
    e.currentTarget.setAttribute('aria-pressed', String(state.reduceMotion));
  });

  $('btn-table-view').addEventListener('click', (e) => {
    state.tableView = !state.tableView;
    e.currentTarget.setAttribute('aria-pressed', String(state.tableView));
    applyTableViewMode();
    if (!state.tableView) draw3DChart();
  });

  // 3D canvas drag, hover, click, buttons
  const canvas = $('cost-3d-canvas');
  const tooltip = $('cost-3d-tooltip');
  let downX = 0;
  let downY = 0;

  function hitTest(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    return state.chart3d.hitBoxes.findLast(box => box.polys.some(poly => pointInPoly(x,y,poly)))?.bar;
  }

  canvas.addEventListener('pointerdown', (e) => {
    state.chart3d.dragging = true;
    state.chart3d.lastX = e.clientX;
    state.chart3d.lastY = e.clientY;
    downX = e.clientX;
    downY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (state.chart3d.dragging) {
      const dx = e.clientX - state.chart3d.lastX;
      const dy = e.clientY - state.chart3d.lastY;
      state.chart3d.lastX = e.clientX;
      state.chart3d.lastY = e.clientY;
      state.chart3d.yaw += dx * 0.008;
      state.chart3d.pitch = Math.max(0.16, Math.min(1.15, state.chart3d.pitch + dy * 0.006));
      draw3DChart();
      tooltip.classList.add('fin-hidden');
      return;
    }

    const hit = hitTest(e);
    const nextKey = hit ? hit.key : null;
    if (nextKey !== state.chart3d.hoveredKey) {
      state.chart3d.hoveredKey = nextKey;
      draw3DChart();
    }

    if (hit) {
      tooltip.classList.remove('fin-hidden');
      tooltip.style.left = `${Math.min(rect.width - 210, Math.max(8, px + 14))}px`;
      tooltip.style.top = `${Math.max(8, py - 12)}px`;
      tooltip.innerHTML = `
        <strong class="mono">${escapeHtml(hit.sku)} (${escapeHtml(hit.sid)})</strong>
        <div class="fin-kv"><span>净销售额</span><span class="mono">${escapeHtml(formatCurrency(hit.netSales, hit.currency))}</span></div>
        <div class="fin-kv"><span>总成本</span><span class="mono">${escapeHtml(formatCurrency(hit.costTotal, hit.currency))}</span></div>
        <div class="fin-kv"><span>经营利润</span><span class="mono ${hit.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(hit.profit, hit.currency))}</span></div>
        <div class="fin-text-muted" style="margin-top:4px;">点击查看该 SKU 的来源明细</div>
      `;
    } else {
      tooltip.classList.add('fin-hidden');
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    state.chart3d.dragging = false;
    const hit = moved < 6 ? hitTest(e) : null;
    if (hit) {
      tooltip.classList.add('fin-hidden');
      openSkuSources(hit.key);
    }
  });

  canvas.addEventListener('pointerleave', () => {
    state.chart3d.dragging = false;
    state.chart3d.hoveredKey = null;
    tooltip.classList.add('fin-hidden');
    draw3DChart();
  });

  $('btn-3d-rotate-left').addEventListener('click', () => {
    state.chart3d.yaw -= 0.28;
    draw3DChart();
  });
  $('btn-3d-rotate-right').addEventListener('click', () => {
    state.chart3d.yaw += 0.28;
    draw3DChart();
  });
  $('btn-3d-reset').addEventListener('click', () => {
    state.chart3d.yaw = -0.58;
    state.chart3d.pitch = 0.44;
    draw3DChart();
  });

  // Scenario inputs live update
  $('scenario-form').addEventListener('input', () => {
    state.scenarioOverride = true;
    renderAll();
  });

  $('btn-sc-reset').addEventListener('click', () => {
    state.scenarioOverride = null;
    $('sc-freight-shock').value = 15;
    $('sc-return-shock').value = 3;
    renderAll();
  });

  // Raw fees table filter
  $('raw-fees-cost-filter').addEventListener('change', (e) => {
    state.rawCostFilter = e.target.value;
    renderRawFeesTable(getActiveCurrencyLines(), state.activeChartCurrency);
  });
  $('raw-fees-search').addEventListener('input', (e) => {
    state.rawSearch = e.target.value;
    renderRawFeesTable(getActiveCurrencyLines(), state.activeChartCurrency);
  });

  // AI trigger
  $('btn-run-ai').addEventListener('click', handleRunAiAnalysis);

  // Keyboard shortcuts: '/' to focus SKU filter, 'Esc' to exit fullscreen or clear focus
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === '/' && !inInput) {
      e.preventDefault();
      $('filter-sku-input').focus();
      $('filter-sku-input').select();
    } else if (e.key === 'Escape') {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else if (document.activeElement === $('filter-sku-input')) {
        state.filters.sku = '';
        $('filter-sku-input').value = '';
        $('filter-sku-input').blur();
        syncUrlParams();
        renderAll();
      } else if (state.focusedSkuKey) {
        state.focusedSkuKey = null;
        state.scenarioOverride = null;
        renderAll();
      }
    }
  });

  window.addEventListener('resize', () => {
    if (!state.tableView) draw3DChart();
  });

  window.addEventListener('systemDataUpdated', () => {
    refresh();
  });
}

async function refresh() {
  state.finance = await loadFinanceData();
  populateFilterOptions();
  renderAll();
}

let tableColumns = new WeakMap();
const tablePreferences = new Map();
const tableCollator = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
let tableFilterPopup;
let financeTableScope;

function resetFinanceTablePreferences() {
  if (tableFilterPopup?.matches(':popover-open')) tableFilterPopup.hidePopover();
  tableFilterPopup?.remove();
  tableFilterPopup=undefined;
  tablePreferences.clear();
  tableColumns=new WeakMap();
}

function syncFinanceTableScope(activeCurrency) {
  const {month,sid,currency,sku}=state.filters;
  const key=JSON.stringify([month,sid,currency,activeCurrency,sku,state.asin || '']);
  if (key===financeTableScope) return;
  financeTableScope=key;
  resetFinanceTablePreferences();
  state.rawSearch='';
  state.rawCostFilter='all';
  $('raw-fees-search').value='';
  $('raw-fees-cost-filter').value='all';
}

function enhanceFinanceTables(root=document) {
  for (const table of root.querySelectorAll('table.fin-table')) {
    if (table.id==='proof-table') continue;
    const body=table.tBodies[0];
    if (!body) continue;
    const view=tableColumns.get(table);
    if (view && view.rows.length===body.rows.length && [...body.rows].every(row=>view.rowSet.has(row))) continue;
    const rows=[...body.rows].filter(row=>row.dataset.filterEmpty!=='yes');
    const empty=document.createElement('tr');
    empty.innerHTML='<td class="fin-text-muted">没有匹配的记录</td>';
    empty.firstElementChild.colSpan=table.tHead?.rows[0]?.cells.length || 1;
    empty.hidden=true;
    setupFinanceTable(table,rows,(row,index)=>row.cells[index]?.textContent || '',filtered=>{
      for (const row of rows) row.hidden=true;
      for (const row of filtered) {row.hidden=false;body.append(row);}
      empty.hidden=!rows.some(row=>row.cells.length>1) || filtered.length>0;
      empty.dataset.filterEmpty='yes';
      body.append(empty);
    });
    const active=tableColumns.get(table);
    if (active) {
      active.rows=[...body.rows];
      active.rowSet=new Set(active.rows);
    }
  }
}

function setupFinanceTable(table,rows,read,paint,fresh=false) {
  const headers=[...(table.tHead?.rows[0]?.cells || [])];
  if (!headers.length) return;
  const labels=headers.map(th=>th.dataset.columnLabel || th.textContent.trim());
  const id=(table.closest('[id]')?.id || workspacePage)+'/'+labels.join('|');
  const prefs=!fresh && tablePreferences.get(id) || {filters:new Map(),sort:null};
  if (!fresh) tablePreferences.set(id,prefs);
  const columns=headers.map((th,index)=>{
    const label=labels[index];
    const numeric=th.classList.contains('num') ||
      /金额|实付|价值|利润|成本|仓储|销量|数量|销售额|销售收入|净收入|收入笔数|销售件数|退款|占比|占总|占净|贡献|保本件数|保本价|[^类]费用$/.test(label) &&
      !/来源|科目|日期|币种|订单|SKU|编号|凭证|状态/.test(label);
    return {th,index,label,numeric};
  });
  const values=new Map(rows.map(row=>[row,columns.map((_,column)=>read(row,column).trim())]));
  const data=rows.filter(row=>!row.cells || row.cells.length>1);
  const placeholders=rows.filter(row=>row.cells?.length===1);
  const primary=columns.find(({th})=>th.hasAttribute('data-default-sort'));
  const defaultSort=primary && {index:primary.index,direction:primary.th.dataset.defaultSort==='asc'?1:-1};
  const scopedRows=beforeIndex=>{
    const filters=[...prefs.filters].filter(([index])=>index<beforeIndex);
    return data.filter(row=>filters.every(([index,criterion])=>{
      const value=values.get(row)[index];
      return criterion.exact===undefined ? financeTableFilter(value,criterion.query,columns[index].numeric) : value===criterion.exact;
    }));
  };
  const apply=()=>{
    const filtered=scopedRows(columns.length);
    const sort=prefs.sort || defaultSort;
    if (sort) {
      const {index,direction}=sort;
      const {numeric}=columns[index];
      filtered.sort((a,b)=>compareFinanceTableValues(values.get(a)[index],values.get(b)[index],numeric,direction));
    }
    for (const {th,index,sortButton,filterButton} of columns) {
      if (sort?.index===index) {
        const direction=sort.direction===1?'ascending':'descending';
        th.setAttribute('aria-sort',direction);
        sortButton.dataset.sortDirection=direction;
      } else {
        th.removeAttribute('aria-sort');
        delete sortButton.dataset.sortDirection;
      }
      filterButton.setAttribute('aria-pressed',String(prefs.filters.has(index)));
    }
    paint(filtered.length || data.length ? filtered : placeholders);
  };
  for (const column of columns) {
    const {th,index,label,numeric}=column;
    th.dataset.columnLabel=label;
    th.scope='col';
    th.replaceChildren();
    const tools=document.createElement('div');
    tools.className='fin-th-tools';
    const sortButton=document.createElement('button');
    sortButton.type='button';
    sortButton.className='fin-th-sort ui-sort-button';
    sortButton.setAttribute('aria-label','排序'+label);
    sortButton.append(label);
    const arrow=document.createElement('span');
    arrow.className='ui-sort-indicator';
    arrow.setAttribute('aria-hidden','true');
    sortButton.append(arrow);
    sortButton.onclick=()=>{
      const first=numeric?-1:1;
      const sort=prefs.sort || defaultSort;
      const current=sort?.index===index ? sort.direction : null;
      const direction=current==null ? first : -current;
      const reset=defaultSort?.index===index ? direction===defaultSort.direction : current===-first;
      prefs.sort=reset ? null : {index,direction};
      apply();
    };
    const filterButton=document.createElement('button');
    filterButton.type='button';
    filterButton.className='fin-th-filter ui-button ui-compact';
    filterButton.textContent='筛选';
    filterButton.setAttribute('aria-label','筛选'+label);
    filterButton.onclick=()=>{
      const choices=[...new Set(scopedRows(index).map(row=>values.get(row)[index]).filter(Boolean))];
      choices.sort((a,b)=>compareFinanceTableValues(a,b,numeric,numeric?-1:1));
      openFinanceTableFilter(filterButton,column,choices,prefs,apply);
    };
    column.sortButton=sortButton;column.filterButton=filterButton;
    tools.append(sortButton,filterButton);
    th.append(tools);
  }
  tableColumns.set(table,{rows,rowSet:new Set(rows)});
  apply();
  return apply;
}

function compareFinanceTableValues(a,b,numeric,direction) {
  if (!numeric) return direction*tableCollator.compare(a,b);
  const left=financeTableNumber(a),right=financeTableNumber(b);
  if (left==null || right==null) return (left==null)-(right==null) || tableCollator.compare(a,b);
  return direction*(left-right);
}

function openFinanceTableFilter(button,{index,label,numeric},choices,prefs,apply) {
  if (tableFilterPopup?.matches(':popover-open')) tableFilterPopup.hidePopover();
  tableFilterPopup?.remove();
  const popup=document.createElement('div');
  tableFilterPopup=popup;
  popup.className='fin-column-popup';
  popup.setAttribute('popover','auto');
  popup.setAttribute('aria-label','筛选'+label);
  const selectLabel=document.createElement('label');
  selectLabel.textContent=label;
  const select=document.createElement('select');
  select.className='fin-control';
  const maxChoices=100;
  function fillSelect(values) {
    const active=prefs.filters.get(index)?.exact;
    const first=values.slice(0,maxChoices);
    select.replaceChildren(new Option('全部'+label,''));
    for (const value of first) select.add(new Option(value.length>75?value.slice(0,74)+'…':value,value));
    if (active && !first.includes(active)) {
      select.add(new Option(values.includes(active) ? active : active+' · 当前范围无明细',active));
    }
    select.value=active || '';
  }
  fillSelect(choices);
  selectLabel.append(select);
  const searchLabel=document.createElement('label');
  searchLabel.textContent=choices.length>maxChoices?'搜索全部值':'搜索或输入条件';
  const input=document.createElement('input');
  input.type='search';
  input.className='fin-control';
  input.placeholder=numeric?'输入值或条件，如 >=100':'输入关键词';
  input.setAttribute('aria-label','筛选条件');
  input.value=prefs.filters.get(index)?.query || '';
  searchLabel.append(input);
  const actions=document.createElement('div');
  actions.className='fin-column-actions';
  const clear=document.createElement('button');
  clear.type='button';
  clear.className='fin-btn fin-btn-xs';
  clear.textContent='清除本列';
  const reset=document.createElement('button');
  reset.type='button';
  reset.className='fin-btn fin-btn-xs';
  reset.textContent='清除本表筛选';
  function change(criterion) {
    if (criterion) prefs.filters.set(index,criterion);
    else if (!prefs.filters.delete(index)) return;
    for (const child of prefs.filters.keys()) if (child>index) prefs.filters.delete(child);
    apply();
  }
  select.onchange=()=>{input.value='';change(select.value ? {exact:select.value} : null);};
  input.oninput=()=>{select.value='';change(input.value.trim() ? {query:input.value} : null);};
  clear.onclick=()=>{input.value='';select.value='';change(null);select.focus();};
  reset.onclick=()=>{prefs.filters.clear();apply();popup.hidePopover();button.focus();};
  actions.append(clear,reset);
  popup.append(selectLabel,searchLabel,actions);
  (button.closest('dialog') || document.body).append(popup);
  const rect=button.getBoundingClientRect();
  popup.showPopover();
  const {width,height}=popup.getBoundingClientRect();
  popup.style.left=Math.max(8,Math.min(rect.right-width,window.innerWidth-width-8))+'px';
  popup.style.top=Math.max(8,rect.bottom+height+13<=window.innerHeight?rect.bottom+5:rect.top-height-5)+'px';
  select.focus();
}

async function init() {
  if (state.reduceMotion) {
    document.body.classList.add('reduce-motion');
    $('btn-reduce-motion').setAttribute('aria-pressed', 'true');
  }
  setupLedger();
  bindFinanceOrigin();
  readInitialUrlParams();
  bindEvents();
  await refresh();
  tick3DAnimation();

  window.financeDashboard = {
    refresh,
    getState: () => state,
    getSnapshot: () => state.latestSnapshot,
  };
}

const unresolved = '待归属';
const pages = {
  home:'经营大盘', income:'收入', expense:'支出', asin:'ASIN 盈亏', assets:'资金与库存',
  returns:'退货批次', scenario:'保本测算', sources:'来源明细', ai:'AI 复盘'
};
const categories = {
  income: {sales:'销售收入', refund:'销售退款'},
  expense: {purchase:'采购成本', freight:'物流履约', storage:'常规仓储', agedStorage:'长期仓储',
    platform:'平台费用', ads:'广告投入', returns:'退货处理', other:'其他费用'}
};
const accountGroups = {
  income: {'净销售收入':['sales','refund'], '商品销售':['sales'], '销售调整':['refund']},
  expense: {'全部支出':Object.keys(categories.expense), '商品与履约':['purchase','freight'],
    '库存持有':['storage','agedStorage'], '渠道与营销':['platform','ads'], '售后与其他':['returns','other']}
};
const selectedGroup = {income:'净销售收入', expense:'全部支出'};
const selectedCategory = {income:'total', expense:'total'};
let freightPart = 'all';
let workspacePage = 'home';

function identifyFinanceLines(fin, source) {
  const productKey = r => JSON.stringify([String(r.sid), r.sku]);
  const identities = new Map();
  for (const item of [...(source.products || []), ...(source.rows || [])]) {
    if (!item.asin || !item.sku) continue;
    const key = productKey(item);
    if (!identities.has(key)) identities.set(key, new Set());
    identities.get(key).add(item.asin);
  }
  const orderByRef = new Map((source.rows || []).map(r =>
    [JSON.stringify([String(r.sid),r.sku,'订单 '+r.orderId+' / '+r.itemId]), r]));
  const productsById = new Map((source.products || []).map(product=>[product.id,product]));
  const adReports = new Map((source.performance || []).flatMap(report=>{
    const product=productsById.get(report.linkId);
    return report.id && product ? [[JSON.stringify([String(product.sid),String(report.id)]),{report,product}]] : [];
  }));
  const adAccounts = source.liveAdvertisingAccounts || {};
  return {...fin, payments:source.payments, adReports, adAccounts, lines: fin.lines.map(line => {
    const choices = identities.get(productKey(line));
    const asin = line.asin || (choices?.size === 1 ? [...choices][0] : '');
    let head = 0, fulfillment = 0, headKnown = false, fulfillmentKnown = false;
    for (const ref of line.refs || []) {
      const boundary = ref.indexOf(' · ');
      if (boundary < 0 || !ref.startsWith('订单 ')) continue;
      const row = orderByRef.get(JSON.stringify([String(line.sid),line.sku,ref.slice(0,boundary)]));
      if (!row) continue;
      if (row.firstLeg != null && row.firstLeg !== '' && Number.isFinite(Number(row.firstLeg))) {
        head -= Number(row.firstLeg); headKnown = true;
      }
      if (row.fba != null && row.fba !== '' && Number.isFinite(Number(row.fba))) {
        fulfillment -= Number(row.fba); fulfillmentKnown = true;
      }
    }
    const costIssues=criticalCostIssues(line);
    const missing=[...new Set([...(line.missing || []),...costIssues.map(row=>requiredSaleCosts[row.type]+' '+row.status)])];
    const costSources=line.costSources?.map(cost=>{
      if (cost.type!=='ads' || cost.sourceKind) return cost;
      const id=/^广告 (.+?) · /.exec(cost.reference)?.[1];
      const matched=adReports.get(JSON.stringify([String(line.sid),id]));
      return matched?.product.sku===line.sku ? {...cost,sourceKind:'advertising',sourceId:id} : cost;
    });
    return {...line, asin, missing, costIssues, costSources, head:line.head ?? (headKnown ? head : null), fulfillment:line.fulfillment ?? (fulfillmentKnown ? fulfillment : null)};
  })};
}

let incomeContext;
let expenseContext;
let auditContext;

const assetSourceLabels = {inventoryValue:'期末存货价值', cashPurchase:'采购实付', cashFreight:'物流实付'};
const auditAccounts = {
  coverage: '来源覆盖', refund: '销售退款', purchase: '已售商品采购', head: '头程运输', fulfillment: '尾程配送（FBA）',
  residual: '物流待拆分', returns: '退货处理及净损失', storage: '常规仓储',
  agedStorage: '长期仓储', platform: '平台费', ads: '广告费', other: '其他费用'
};

function financeProofAccount(type) {
  return type==='sales' ? '商品销售' : auditAccounts[type] || assetSourceLabels[type] || type;
}

function sourceEntries(lines, source) {
  return financeSourceEntries(lines,source).map(row=>({...row,asin:row.asin || unresolved}));
}

function openMetricSources(metric, lines, summary, currency, period) {
  const rows = sourceEntries(lines,'incomeSources');
  const showCosts = metric !== 'netSales';
  if (showCosts) {
    const contributionCosts = ['purchase','head','fulfillment','platform','returns'];
    const costs = sourceEntries(lines,'costSources').filter(row=>metric==='profit' || contributionCosts.includes(row.type));
    rows.push(...costs.map(row=>({...row,amount:row.amount==null ? null : -row.amount})));
  }
  const label = {netSales:'净销售额',contribution:'贡献利润',profit:'经营利润'}[metric];
  showProof({rows,currency,label,expected:summary[metric],split:true,showCosts,period,
    missing:summary.provisional ? summary.missing : []});
}

function openIncomeProof(asin='',lineIndex=null,sid='',netRevenue=false) {
  const {lines,currency,label,keys} = incomeContext;
  const selectedTypes = netRevenue ? ['sales','refund'] : keys;
  const scope = lineIndex!=null ? [lines[Number(lineIndex)]] :
    lines.filter(line=>(!asin || (line.asin || unresolved)===asin) && (!sid || String(line.sid)===sid));
  const rows = sourceEntries(scope,'incomeSources').filter(r=>selectedTypes.includes(r.type));
  const ledger = summarize(scope);
  const expected = (selectedTypes.includes('sales') ? ledger.sales : 0)+(selectedTypes.includes('refund') ? ledger.netSales-ledger.sales : 0);
  showProof({rows,currency,label:netRevenue?'净销售收入':label,expected,split:selectedTypes.length>1,scopeLabel:asin,
    shopSid:sid || state.filters.sid,missing:ledger.missing.filter(item=>/销售金额|退款|期间覆盖/.test(item))});
}

function openExpenseSources(asin='') {
  const {lines,currency,label,keys,valueOf} = expenseContext;
  const scope = asin ? lines.filter(line=>(line.asin || unresolved)===asin) : lines;
  const rows = sourceEntries(scope,'costSources').filter(row=>keys.includes(row.type));
  const summary=scope.length ? summarize(scope) : null;
  showProof({rows,currency,label,expected:summary ? valueOf(summary,scope) : null,scopeLabel:asin,missing:summary?.missing || []});
}

function openAssetSources(type,lines,summary,currency) {
  const closingMonth=lines.map(line=>line.month).sort().at(-1);
  const inventory=type==='inventoryValue';
  const rows=inventory ? lines.filter(line=>line.month===closingMonth).map(line=>({
    type,date:line.month,sid:line.sid,asin:line.asin || unresolved,sku:line.sku,amount:line[type],
    reference:(line.refs || []).filter(ref=>ref.startsWith('库存 ')).join(' · ') || '当前账务行无对应库存估值凭证'
  })) : (state.finance.payments || []).flatMap(payment=>{
    if (payment.type!==(type==='cashPurchase'?'purchase':'freight') || payment.currency!==currency) return [];
    const line=lines.find(item=>item.month===payment.paidAt?.slice(0,7) && String(item.sid)===String(payment.sid) && item.sku===payment.sku);
    if (!line) return [];
    return [{type,date:payment.paidAt,sid:line.sid,asin:line.asin || unresolved,sku:line.sku,
      amount:payment.amount==null ? null : Number(payment.amount),reference:payment.id}];
  });
  showProof({rows,currency,label:assetSourceLabels[type],expected:summary[type]});
}

function sourceLink(kind,sid,id,text=id) {
  if (!id || !sid) return escapeHtml(text);
  if(window.publishedSnapshotReadonly&&!['order','refund','warehouse','entry'].includes(kind))return escapeHtml(text);
  const query=new URLSearchParams({kind,sid,id});
  const target=escapeHtml('/api/finance/source?'+query.toString());
  if (kind==='advertising'||kind==='entry') return '<button type="button" class="ledger-link" data-origin-link="'+target+'">'+escapeHtml(text)+'</button>';
  return '<a data-origin-link href="'+target+'">'+escapeHtml(text)+'</a>';
}

function sourceReference(ref,line) {
  const order=/^(订单 |领星售后 \d{4}-\d{2}-\d{2} )(\d{3}-\d{7}-\d{7})/.exec(ref);
  if (order) return escapeHtml(order[1])+sourceLink('order',line.sid,order[2])+escapeHtml(ref.slice(order[0].length));
  const refund=/^退货 (.+?) · /.exec(ref);
  if (refund) return sourceLink('refund',line.sid,refund[1],ref);
  const fee=(line.costSources || []).find(row=>row.sourceKind==='warehouse' && ref.startsWith(row.sourceId+' · ') ||
    row.sourceKind==='advertising' && ref.startsWith('广告 '+row.sourceId+' · '));
  return fee ? sourceLink(fee.sourceKind,line.sid,fee.sourceId,ref) : escapeHtml(ref);
}

function financeAdvertisingOrigin(sid,id) {
  const source=state.finance?.adReports?.get(JSON.stringify([sid,id]));
  if (!source) throw new Error('当前快照没有匹配的广告来源记录');
  const {report,product}=source;
  const currency=report.currency || product.currency;
  const account=state.finance.adAccounts[sid];
  const spend=formatCurrency(report.adSpend,currency);
  const sections=[{title:'财务分摊所用的领星广告产品汇总',records:[{'报告标识':id,'开始日期':report.from,'结束日期':report.to,
    'ASIN':product.asin,'SKU':product.sku,'币种':currency,'报告期间广告花费':spend}]}];
  if (account?.period?.start===report.from && account.period.end===report.to && Number.isInteger(account.minorUnits)) {
    const records=(account.facts || []).filter(row=>row.sku===product.sku && row.asin===product.asin).map(row=>({
      '广告活动':row.name,'活动 ID':row.campaign,'广告组 ID':row.group,'类型':row.type,
      'ASIN':row.asin,'SKU':row.sku,'币种':currency,'报告期间花费':formatCurrency(row.spend==null ? null : row.spend/10**account.minorUnits,currency)
    }));
    if (records.length) sections.push({title:'领星广告活动商品报表行',records});
  }
  return {title:'领星广告费用来源',sid,id,sections};
}

function publishedLedgerEntryOrigin(sid,id) {
  const lines=(state.finance?.lines || []).filter(line=>String(line.sid)===sid);
  const rows=['incomeSources','costSources'].flatMap(source=>financeSourceEntries(lines,source))
    .filter(row=>publishedFinanceEntryKey(row)===id);
  if (!rows.length) throw new Error('当前快照没有匹配的已发布账本分录');
  const records=rows.map(row=>({'ASIN':row.asin || unresolved,'SKU':row.sku,'账期':row.month,
    '日期':row.date,'币种':row.currency,'科目':financeProofAccount(row.type),
    '入账金额':formatCurrency(row.amount,row.currency),'来源号':row.reference}));
  return {title:'已发布账本分录',sid,id:rows[0].reference,sections:[{title:'账本来源明细',records}]};
}

function bindFinanceOrigin() {
  const dialog=$('finance-origin');
  if (location.hash==='#finance-origin') {
    // A reload rebuilds the ledger and its proof dialog, so this entry must return to the ledger.
    const page=new URL(location.href);
    page.hash='';
    const restored={...history.state};
    delete restored.financeOrigin;
    history.replaceState(restored,'',page);
  }
  let request;
  async function render() {
    request?.abort();
    const url=financeOriginUrl(history.state?.financeOrigin,location.origin);
    if (!url) {
      if (dialog.open) dialog.close();
      return;
    }
    const controller=new AbortController();
    request=controller;
    $('origin-title').textContent='原始记录';
    $('origin-identity').textContent='';
    $('origin-body').textContent='正在读取原始记录…';
    if (!dialog.open) dialog.showModal();
    try {
      const {searchParams:params}=url;
      const kind=params.get('kind'), sid=params.get('sid'), id=params.get('id');
      let data;
      if (kind==='entry' && window.publishedSnapshotReadonly) {
        data=publishedLedgerEntryOrigin(sid,id);
      } else if (kind==='advertising' && !window.publishedSnapshotReadonly) {
        data=financeAdvertisingOrigin(sid,id);
      } else {
        const response=await fetch(url.href,{signal:controller.signal});
        data=await response.json();
        if (!response.ok) throw new Error(data.error || '读取原始记录失败');
      }
      if (controller.signal.aborted) return;
      $('origin-title').textContent=data.title;
      $('origin-identity').textContent='店铺 '+data.sid+' · '+data.id;
      const order=data.order ? '<p>关联订单 '+sourceLink('order',data.sid,data.order)+'</p>' : '';
      $('origin-body').innerHTML=order+data.sections.map(section=>{
        const fields=Object.keys(section.records[0] || {});
        return '<section><h3>'+escapeHtml(section.title)+'</h3><div class="ledger-scroll"><table class="fin-table"><thead><tr>'+
          fields.map(key=>'<th>'+escapeHtml(key)+'</th>').join('')+'</tr></thead><tbody>'+
          section.records.map(row=>'<tr>'+fields.map(key=>'<td>'+(key==='凭证号' && data.title!=='原始仓储结算账单' ? sourceLink('settlement',data.sid,row[key]) : escapeHtml(row[key] ?? '待补'))+'</td>').join('')+'</tr>').join('')+
          '</tbody></table></div></section>';
      }).join('');
      enhanceFinanceTables($('origin-body'));
    } catch (error) {
      if (!controller.signal.aborted) $('origin-body').textContent=error.message;
    }
  }
  document.addEventListener('click',event=>{
    const link=event.target.closest('[data-origin-link]');
    if (!link || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url=financeOriginUrl(link.dataset.originLink || link.getAttribute('href'),location.origin);
    if (!url) return;
    history.pushState({...history.state,financeOrigin:url.href},'', '#finance-origin');
    render();
  });
  $('origin-back').onclick=()=>history.back();
  dialog.addEventListener('cancel',event=>{event.preventDefault();history.back();});
  window.addEventListener('popstate',render);
}

function proofSourceLinks(row) {
  const {sid,order,sourceKind,sourceId,reference}=row;
  const canOpenSource=sourceKind && sourceId &&
    (!window.publishedSnapshotReadonly || ['order','refund','warehouse'].includes(sourceKind));
  const details=canOpenSource ? sourceLink(sourceKind,sid,sourceId,reference || sourceId) :
    window.publishedSnapshotReadonly && !order && reference && row.month && row.currency ?
      sourceLink('entry',sid,publishedFinanceEntryKey(row),reference) : escapeHtml(reference);
  return sourceLink('order',sid,order)+'<small>'+details+'</small>';
}

function showProof({rows,currency,label,expected,split=false,showCosts=false,scopeLabel='',missing=[],period=state.filters.month,shopSid=state.filters.sid,auditOnly=false,auditNote='',hideTotals=false}) {
  rows.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const covered=rows.reduce((n,row)=>n+(row.amount ?? 0),0);
  const subtotal = type => rows.reduce((sum,row)=>sum+(row.type===type ? row.amount ?? 0 : 0),0);
  const sales=subtotal('sales'), refund=subtotal('refund');
  const fmt = x=>formatCurrency(x!=null && Math.abs(x)<0.000001 ? 0 : x,currency);
  const shop=state.finance?.shops?.find(s=>String(s.sid)===String(shopSid));
  $('proof-scope').textContent=[period,shop?.name || '全部店铺',currency,scopeLabel || state.focusedSkuKey?.split('::').join(' / ') || state.asin || '全部 ASIN'].join(' / ');
  $('income-proof-title').textContent=label+' · 来源明细';
  $('proof-totals').innerHTML=hideTotals ? '' : auditOnly ? [...new Set(rows.map(row=>row.status))].map(status=>
    '<div>'+status+'<strong>'+rows.filter(row=>row.status===status).length+' 条</strong></div>').join('') : [['所选金额',expected],...(split?[['销售入账',sales],['退款扣减',refund]]:[]),
    ...(showCosts?[['成本扣减及冲回',covered-sales-refund]]:[]),
    ['明细合计',rows.some(row=>row.amount!=null) ? covered : null],['核对差额',expected==null ? null : expected-covered]]
    .map(([name,value])=>'<div>'+name+'<strong>'+escapeHtml(fmt(value))+'</strong></div>').join('');
  const unknown=rows.filter(r=>r.amount==null).length;
  $('proof-count').textContent=auditOnly ? auditNote || '核查范围为有正向入账销售额的订单商品行。点击订单号核对采购或头程字段。' : (auditNote ? auditNote+' ' : '')+rows.length+' 条来源记录'+(unknown?' · '+unknown+' 条金额待补，合计仅含已知金额':'')+
    (missing.length?' · 当前账本待补：'+missing.join('、'):'');
  let page=0, visibleRows=rows, pageCount=1;
  const size=40;
  const proofRows=$('proof-rows');
  const values=r=>[r.date,financeProofAccount(r.type),
    [r.sid,r.asin || unresolved,r.sku].join(' / '),[r.order,r.reference,r.sourceId].filter(Boolean).join(' '),r.quantity??'—',fmt(r.amount)];
  function show() {
    pageCount=Math.max(1,Math.ceil(visibleRows.length/size));
    proofRows.innerHTML=visibleRows.slice(page*size,(page+1)*size).map(r=>{
      const [date,type,product,,quantity,amount]=values(r);
      return '<tr><td>'+escapeHtml(date)+'</td><td>'+escapeHtml(type)+'</td><td>'+escapeHtml(product)+'</td><td>'+
        proofSourceLinks(r)+'</td><td>'+escapeHtml(quantity)+'</td><td>'+escapeHtml(amount)+(r.status?' · '+escapeHtml(r.status):'')+'</td></tr>';
    }).join('') || '<tr><td colspan="6">'+(rows.length?'没有匹配的记录':'当前范围没有关联来源记录')+'</td></tr>';
    $('proof-prev').disabled=page===0;
    $('proof-next').disabled=page+1===pageCount;
    $('proof-page').textContent=(page+1)+' / '+pageCount;
    proofRows.closest('.ledger-scroll').scrollTop=0;
  }
  $('proof-prev').onclick=()=>{page--;show();};
  $('proof-next').onclick=()=>{page++;show();};
  setupFinanceTable($('proof-table'),rows,(row,index)=>String(values(row)[index]??''),filtered=>{
    visibleRows=filtered;page=0;show();
  },true);
  $('income-proof').showModal();
}

function openAuditProof(button) {
  const {lines,currency,charges,days} = auditContext;
  if (button.dataset.day) {
    const day=days.get(button.dataset.day);
    const hasAmount=day.rows.some(row=>row.amount!=null);
    showProof({rows:[...day.rows],currency,label:button.dataset.day+' 已记录净收入',
      expected:hasAmount || day.covered && day.refundCovered && !day.rows.length ? day.sales+day.refund : null,split:hasAmount});
    return;
  }
  const code=button.dataset.charge;
  const charge=charges.find(item=>item.code===code);
  const rows=sourceEntries(lines,code==='refund'?'incomeSources':'costSources').filter(r=>r.type===code);
  if (code==='refund') for (const row of rows) if (row.amount!=null) row.amount=-row.amount;
  showProof({rows,currency,label:charge.label,expected:charge.value});
}

function openReviewCostProof({sid,asin,fee,amount}) {
  const lines=getActiveCurrencyLines().filter(line=>String(line.sid)===sid && line.asin===asin &&
    (!state.focusedSkuKey || `${line.sid}::${line.sku}`===state.focusedSkuKey));
  const rows=sourceEntries(lines,fee==='refund'?'incomeSources':'costSources').filter(row=>row.type===fee && (!row.asin || row.asin===asin));
  for (const row of rows) row.asin ||= asin;
  if (fee==='refund') for (const row of rows) if (row.amount!=null) row.amount=-row.amount;
  showProof({rows,currency:state.latestSnapshot.scope.currency,label:auditAccounts[fee],expected:amount,scopeLabel:asin,shopSid:sid});
}

function renderDeductions(lines, summary, amount) {
  const sum = key => lines.some(l=>l[key]!=null) ? lines.reduce((total,l)=>total+(l[key]??0),0) : null;
  const head=sum('head'), tail=sum('fulfillment');
  const values={...summary.costs,refund:summary.sales-summary.netSales,head,fulfillment:tail,
    residual:Number((summary.costs.freight-(head??0)-(tail??0)).toFixed(6))};
  const deduction=summary.sales-summary.profit;
  const ranked=Object.entries(auditAccounts).map(([code,label])=>({code,label,value:values[code]}))
    .sort((a,b)=>(b.value??-Infinity)-(a.value??-Infinity));
  auditContext.charges=ranked;
  const largest=ranked.find(r=>r.value>0);
  const pace=Math.max(...ranked.map(r=>Math.abs(r.value??0)),1);
  const share=(value,base)=>base>0 && value!=null ? formatPct(value/base) : '—';
  return '<section class="fin-panel fin-deductions"><header><h2>利润扣减溯源</h2><span>合计 <strong>'+amount(deduction)+'</strong></span></header>'+
    (largest ? '<p>最大已入账扣减为 <strong>'+largest.label+' '+amount(largest.value)+'</strong>，占扣减 '+share(largest.value,deduction)+'。</p>' : '')+
    '<div class="ledger-scroll"><table class="fin-table"><thead><tr><th>科目</th><th data-default-sort="desc">金额</th><th>占总扣减</th><th>占退款前销售</th></tr></thead><tbody>'+
    ranked.map(({code,label,value})=>'<tr><td><button class="ledger-link" data-charge="'+code+'">'+label+'</button></td><td><button class="ledger-link" data-charge="'+code+'" aria-label="'+label+' '+amount(value)+'">'+amount(value)+'</button></td>'+
        '<td><div class="fin-share"><i aria-hidden="true"><b style="width:'+Math.abs(value??0)/pace*100+'%"></b></i>'+share(value,deduction)+'</div></td><td>'+share(value,summary.sales)+'</td></tr>').join('')+
    '</tbody></table></div><p class="fin-hint">总扣减 = 退款 + 已入账成本。冲回为负，未知项显示待补。库存资产金额在「资金与库存」查看。</p></section>';
}

function renderDailyIncome(lines, amount) {
  const days=new Map();
  const months=state.filters.month==='ALL' ? state.finance.months : [state.filters.month];
  const salesSpans=state.finance.orderCoverage || [];
  const refundsSpans=state.finance.afterSalesCoverage || [];
  for (const month of months) {
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const through=[endOfMonth(month),state.finance.asOf || endOfMonth(month)].sort()[0];
    for(let time=Date.parse(month+'-01');time<=Date.parse(through);time+=86400000) {
      const date=new Date(time).toISOString().slice(0,10);
      days.set(date,{rows:[],orders:new Set(),sales:0,refund:0,covered:salesSpans.some(span=>date>=span.from && date<=span.to),
        refundCovered:refundsSpans.some(span=>date>=span.from && date<=span.to),missingSales:0,missingRefund:0});
    }
  }
  for (const row of sourceEntries(lines,'incomeSources')) {
    const day=days.get(row.date);
    if (!day) continue;
    day.rows.push(row);
    if (row.type==='sales') {
      if (row.amount==null) day.missingSales++;
      else day.sales+=row.amount;
      if (row.amount>0 && row.order) day.orders.add(JSON.stringify([row.sid,row.order]));
    } else if (row.amount==null) day.missingRefund++;
    else day.refund+=row.amount;
  }
  auditContext.days=days;
  const peak=Math.max(...[...days.values()].map(day=>Math.abs(day.sales)),1);
  return '<section class="fin-panel fin-daily"><header><h2>每日收入流水</h2></header><p class="fin-hint">收入笔数按当天有正向销售金额的订单去重，同一店铺同一订单计一笔。点击日期看订单与退款。</p>'+
    '<div class="ledger-scroll"><table class="fin-table"><thead><tr><th data-default-sort="desc">当地日期</th><th>收入笔数</th><th class="num">退款前销售</th><th>退款扣减</th><th>已记录净收入</th></tr></thead><tbody>'+
    [...days].reverse().map(([date,day])=>{
      const isObserved=day.covered || day.rows.some(row=>row.type==='sales');
      const refundObserved=day.refundCovered || day.rows.some(row=>row.type==='refund');
      const partial=day.missingSales || day.missingRefund || !isObserved || !refundObserved;
      const salesAvailable=isObserved && (!day.missingSales || day.rows.some(row=>row.type==='sales' && row.amount!=null));
      const refundAvailable=refundObserved && (!day.missingRefund || day.rows.some(row=>row.type==='refund' && row.amount!=null));
      return '<tr><td><button class="ledger-link" data-day="'+date+'">'+date+'</button></td><td>'+
        (salesAvailable ? day.orders.size+(day.missingSales?'（部分待补）':'') : '待补')+'</td><td><div class="fin-share"><i aria-hidden="true"><b style="width:'+Math.abs(day.sales)/peak*100+'%"></b></i>'+amount(salesAvailable?day.sales:null)+'</div></td><td>'+
        amount(refundAvailable?day.refund:null)+'</td><td>'+amount(salesAvailable||refundAvailable?day.sales+day.refund:null)+(partial?' <small>待补</small>':'')+'</td></tr>';
    }).join('')+'</tbody></table></div></section>';
}

function incomeRanking(lines) {
  const groups = new Map();
  for (const line of lines) {
    const sid = String(line.sid);
    if (!groups.has(sid)) groups.set(sid,[]);
    groups.get(sid).push(line);
  }
  const names = new Map((state.finance?.shops || []).map(shop=>[String(shop.sid),shop.name]));
  return [...groups].map(([sid,rows])=>({sid,name:names.get(sid)||sid,s:summarize(rows)}))
    .sort((a,b)=>b.s.netSales-a.s.netSales);
}

function incomeBreakdown(accounts, products, summary, amount) {
  const rankingTable = (title,entries,dimension) => '<section><h3>'+title+'</h3><div class="ledger-scroll"><table class="fin-table"><thead><tr><th>'+
    (dimension==='shop'?'店铺账号':'ASIN')+'</th><th class="num">退款前销售</th><th>退款</th><th data-default-sort="desc">净收入</th><th>占总净收入</th></tr></thead><tbody>'+
    entries.map(({sid,asin,name,s})=>'<tr><td><button type="button" class="ledger-link" '+
      (dimension==='shop'?'data-income-shop="'+escapeHtml(sid)+'"':'data-income-leader="'+escapeHtml(asin)+'"')+'>'+
      escapeHtml(name || asin)+'</button></td><td>'+amount(s.sales)+'</td><td>'+amount(s.sales-s.netSales)+'</td><td>'+amount(s.netSales)+'</td><td>'+
      (summary.netSales>0 ? formatPct(s.netSales/summary.netSales) : '—')+'</td></tr>').join('')+'</tbody></table></div></section>';
  const active=entries=>entries.filter(({s})=>s.sales!==0 || s.netSales!==0);
  return '<section class="fin-panel fin-deductions"><h2>净收入来源排名</h2><p class="fin-hint">占比 = 本行净销售收入 ÷ 当前币种净销售收入。退款可能使部分来源为负。</p><div class="fin-income-ranks">'+
    rankingTable('按 ASIN',active(products),'asin')+rankingTable('按店铺账号',active(accounts),'shop')+'</div></section>';
}

function renderDashboard(summary, currency, balances, products, accounts, amount) {
  const colors = ['#54d9bd','#80acf9','#b497e9','#e2a079','#e5c473','#75bdce','#ee91a2','#91a3ba'];
  const metric = (page,title,value) => `<button class="fin-metric-link" ${page==='profit'?'data-home-profit':`data-page="${page}"${page==='expense'?' data-expense-proof=""':''}`}>
    <span>${title}<i aria-hidden="true">↗</i></span><strong${value<0?' class="fin-negative-value"':''}>${amount(value)}</strong></button>`;
  const bar = (page, key, name, value, peak, color, product='') => {
    const width = Math.min(100,Math.abs(value || 0)/peak*100);
    return `<button class="fin-chart-row" data-page="${page}" data-account="${key}" data-product="${escapeHtml(product)}">
      <span>${escapeHtml(name)}</span><i aria-hidden="true"><b style="width:${width}%;background:${color}"></b></i><em>${amount(value)}</em></button>`;
  };
  const gross = summary?.sales, refund = summary ? summary.netSales-summary.sales : null;
  const revenuePeak = Math.max(Math.abs(gross || 0),Math.abs(refund || 0),1);
  const costs = Object.entries(categories.expense).map(([key,name],i) =>
    ({key,name,color:colors[i],value:summary?.costs[key]})).sort((a,b)=>Math.abs(b.value || 0)-Math.abs(a.value || 0));
  const chartCosts = costs.filter(item=>item.value);
  const costMagnitude = chartCosts.reduce((sum,item)=>sum+Math.abs(item.value),0);
  const costSegments = chartCosts.map(item=>
    `<button data-page="expense" data-expense-proof="" data-account="${item.key}" aria-label="${item.name} ${amount(item.value)}" title="${item.name} ${amount(item.value)}" style="flex:${Math.abs(item.value)/costMagnitude};background:${item.color}"></button>`).join('');
  const greatestLoss=balances.find(item=>item.s.profit<0);
  const leadingProfit=balances.filter(item=>item.s.profit>0);
  const drivers=greatestLoss && leadingProfit.length ? [...leadingProfit.slice(0,2),greatestLoss] : balances.slice(0,3);
  const profitBars = drivers.map(({asin,s})=>bar('asin','',asin,s.profit,
    Math.abs(balances[0].s.profit)||1,s.profit<0?'#ee91a2':'#80acf9',asin)).join('');
  const status = !summary ? '待补' : (summary.provisional?'暂估':'账本已确认')+' · '+(summary.profit>0?'盈利':summary.profit<0?'亏损':'持平');
  const margin = summary?.netSales>0 ? ' · 利润率 '+formatPct(summary.profit/summary.netSales,2) : '';
  const product=products.find(item=>item.s.netSales>0);
  const account=accounts.find(item=>item.s.netSales>0);
  const leaderTag = (name,value,attr) => `<button type="button" ${attr} title="${escapeHtml(name)}" aria-label="${escapeHtml(name)} ${amount(value)}">
    <small>${escapeHtml(name)}</small><b>${amount(value)}</b></button>`;
  const incomeLeaders = (product ? leaderTag('首位 ASIN · '+product.asin,product.s.netSales,
    'data-page="income" data-income-leader="'+escapeHtml(product.asin)+'"') : '')+(account ?
    leaderTag('首位店铺 · '+account.name,account.s.netSales,'data-page="income" data-income-shop="'+escapeHtml(account.sid)+'"') : '');
  const shop = state.finance?.shops?.find(item=>String(item.sid)===String(state.filters.sid));
  return `<header class="fin-flow-head"><h2>收支与利润</h2><span>${escapeHtml(state.filters.month)}　/　${escapeHtml(shop?.name || (state.filters.sid==='ALL'?'全部店铺':state.filters.sid))}　/　${escapeHtml(currency || '待选币种')}${summary?.provisional?'　·　暂估':''}</span></header>
    <article class="fin-flow-card fin-income">${metric('income','净销售收入',summary?.netSales)}
      <h3>销售与退款</h3>${bar('income','sales','商品销售',gross,revenuePeak,colors[0])}${bar('income','refund','销售退款',refund,revenuePeak,colors[6])}
      ${incomeLeaders ? '<div class="fin-income-leaders">'+incomeLeaders+'</div>' : ''}</article>
    <article class="fin-flow-card fin-cost">${metric('expense','支出 · 已入账成本',summary?.costTotal)}
      <h3>费用构成 <small>按金额绝对值占比</small></h3><div class="fin-mix">${costSegments}</div><div class="fin-cost-keys">${chartCosts.map(item=>`<button data-page="expense" data-expense-proof="" data-account="${item.key}"><i style="background:${item.color}"></i>${item.name} ${formatPct(Math.abs(item.value)/costMagnitude)}</button>`).join('') || '暂无非零费用'}</div></article>
    <article class="fin-flow-card fin-profit">${metric('profit','经营利润',summary?.profit)}
      <h3>${status}${margin}</h3>${profitBars || '暂无商品账务行'}</article>`;
}

function renderProfitDetail(summary, balances, amount) {
  const margin=summary.netSales>0 ? formatPct(summary.profit/summary.netSales,2) : '—';
  const losses=balances.filter(b=>b.s.profit<-0.000001);
  return '<div class="fin-profit-detail">'+
    '<span>净销售收入 <strong>'+amount(summary.netSales)+'</strong></span>'+
    '<span>已入账成本 <strong>'+amount(summary.costTotal)+'</strong></span>'+
    '<span>经营利润率 <strong>'+margin+'</strong> <small>经营利润 ÷ 净销售收入</small></span>'+
    (summary.provisional?'<p>利润暂估。待补：'+escapeHtml(summary.missing.join('、'))+'</p>':'')+'</div>'+
    '<section class="fin-panel fin-loss-list"><h3>亏损 ASIN · '+losses.length+' 项</h3>'+
    losses.slice(0,5).map(({asin,s})=>'<button class="fin-loss-row" data-page="asin" data-product="'+escapeHtml(asin)+'"><span>'+escapeHtml(asin)+'</span><b>'+amount(s.profit)+'</b><small>查看该 ASIN 扣减明细 ↗</small></button>').join('')+'</section>';
}

// Keep the native select authoritative. Search text never becomes a ledger filter.
function setupAsinSearch(select) {
  if (!('showPopover' in HTMLElement.prototype)) return;
  const key='finance.recentAsins.v1';
  const popup=document.createElement('div');
  popup.className='fin-asin-picker';
  popup.setAttribute('popover','auto');
  popup.innerHTML=`<input class="fin-control mono" type="search" role="combobox" aria-label="搜索 ASIN"
    aria-autocomplete="list" aria-expanded="true" aria-controls="fin-asin-options"
    placeholder="输入至少 2 位搜索" autocomplete="off" spellcheck="false">
    <div id="fin-asin-options" class="mono" role="listbox" aria-label="可选 ASIN"></div>
    <small role="status"></small>`;
  select.after(popup);
  const input=popup.querySelector('input'), list=$('fin-asin-options'), status=popup.querySelector('small');
  let recent=[], active=-1;
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) recent=saved.filter(v=>typeof v==='string').slice(0,8);
  } catch { /* Storage is optional. */ }

  function highlight(index) {
    list.children[active]?.classList.remove('active');
    active=index;
    const item=list.children[index];
    if (!item) return input.removeAttribute('aria-activedescendant');
    item.classList.add('active');
    input.setAttribute('aria-activedescendant',item.id);
    item.scrollIntoView({block:'nearest'});
  }
  function suggest() {
    const q=input.value.trim().toUpperCase();
    const values=Array.from(select.options,o=>o.value).filter(v=>v && (q.length<2 || v.toUpperCase().includes(q)));
    const rank=v=>v===q ? -1 : recent.includes(v) ? recent.indexOf(v) : v.toUpperCase().startsWith(q) ? 8 : 9;
    values.sort((a,b)=>rank(a)-rank(b));
    list.replaceChildren(...['',...values].map((value,i)=>{
      const item=document.createElement('div');
      item.id='fin-asin-option-'+i;
      item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(value===select.value));
      item.dataset.value=value;
      item.textContent=value || '全部 ASIN';
      if (recent.includes(value)) {
        const badge=document.createElement('small');
        badge.textContent='最近';
        item.append(badge);
      }
      return item;
    }));
    status.textContent=q.length===1 ? '再输入 1 位开始搜索' : !values.length ? '当前范围无匹配 ASIN' : '';
    list.scrollTop=0;
    highlight(q ? (q.length>=2 && values.length ? 1 : -1) : 0);
  }
  function open(text='') {
    const rect=select.getBoundingClientRect();
    const width=Math.min(innerWidth-16,Math.max(208,rect.width));
    popup.style.width=width+'px';
    popup.style.left=Math.max(8,Math.min(rect.left,innerWidth-width-8))+'px';
    const above=innerHeight-rect.bottom<240 && rect.top>innerHeight-rect.bottom;
    popup.style.top=above?'auto':rect.bottom+5+'px';
    popup.style.bottom=above?innerHeight-rect.top+5+'px':'auto';
    popup.style.maxHeight=Math.max(110,(above?rect.top:innerHeight-rect.bottom)-13)+'px';
    input.value=text;
    popup.showPopover();
    suggest();
    input.focus({preventScroll:true});
  }
  function choose(item) {
    if (!item) return;
    const value=item.dataset.value;
    if (value && value!==unresolved) {
      recent=[value,...recent.filter(v=>v!==value)].slice(0,8);
      try { localStorage.setItem(key,JSON.stringify(recent)); } catch { /* Session only. */ }
    }
    popup.hidePopover();
    select.focus({preventScroll:true});
    select.value=value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  }
  select.addEventListener('mousedown',e=>{ if (e.button===0) e.preventDefault(); });
  select.addEventListener('click',e=>{ e.preventDefault(); open(); });
  select.addEventListener('keydown',e=>{
    if (e.ctrlKey || e.metaKey || e.isComposing) return;
    const type=/^[a-z0-9]$/i.test(e.key);
    if (!type && !['ArrowDown','ArrowUp','Enter',' '].includes(e.key)) return;
    e.preventDefault();
    open(type?e.key:'');
  });
  input.oninput=suggest;
  input.onkeydown=e=>{
    if (e.isComposing) return;
    if (e.key==='Tab') { popup.hidePopover(); return; }
    if (!['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key==='Escape') { popup.hidePopover(); select.focus({preventScroll:true}); }
    else if (e.key==='Enter') choose(list.children[active]);
    else highlight(Math.max(0,Math.min(list.children.length-1,active+(e.key==='ArrowDown'?1:-1))));
  };
  list.onmousedown=e=>e.preventDefault();
  list.onclick=e=>choose(e.target.closest('[role="option"]'));
  const close=()=>{ if (popup.matches(':popover-open')) popup.hidePopover(); };
  window.addEventListener('scroll',close);
  window.addEventListener('resize',close);
  return close;
}

let closeAsinSearch;
function setupLedger() {
  $('finance-tabs').innerHTML = Object.entries(pages).map(([key,label]) =>
    '<button type="button" data-page="'+key+'">'+label+'</button>').join('');
  const filter = document.createElement('div');
  filter.className = 'fin-filter-group';
  filter.innerHTML = '<label for="ledger-asin">ASIN 归属</label><select class="fin-control mono" id="ledger-asin"></select>';
  document.querySelector('.fin-filter-sku').before(filter);
  $('ledger-asin').onchange = e => changeAsin(e.target.value);
  closeAsinSearch=setupAsinSearch($('ledger-asin'));
  document.querySelector('#fin-app').addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.dataset.page) {
      if (btn.closest('#ledger-hero') && selectedGroup[btn.dataset.page]) {
        selectedGroup[btn.dataset.page] = Object.keys(accountGroups[btn.dataset.page])[0];
        selectedCategory[btn.dataset.page] = 'total';
      }
      const destination = btn.dataset.page;
      if (btn.dataset.account && categories[destination]?.[btn.dataset.account]) {
        selectedCategory[destination] = btn.dataset.account;
        freightPart = 'all';
      }
      if (btn.dataset.product) {
        state.asin = btn.dataset.product;
        state.focusedSkuKey = null;
        state.scenarioOverride = null;
      }
      const traceIncome = destination === 'income' && btn.closest('#ledger-hero');
      selectWorkspace(destination);
      if (traceIncome && !btn.hasAttribute('data-income-leader') && !btn.hasAttribute('data-income-shop')) openIncomeProof();
      if (btn.dataset.product) {
        const evidence = $('ledger-detail').querySelector('tbody details');
        if (evidence) evidence.open = true;
      }
    }
    if (btn.dataset.group) {
      selectedGroup[workspacePage] = btn.dataset.group;
      selectedCategory[workspacePage] = 'total';
      renderAll();
    }
    if (btn.dataset.part) {freightPart = btn.dataset.part; renderAll();}
    if (btn.dataset.category) {freightPart = 'all'; selectedCategory[workspacePage] = btn.dataset.category; renderAll();}
    if (btn.dataset.charge || btn.dataset.day) openAuditProof(btn);
    if (btn.hasAttribute('data-income-leader') || btn.hasAttribute('data-income-shop')) {
      openIncomeProof(btn.dataset.incomeLeader || '',null,btn.dataset.incomeShop || '',true);
    }
    if (btn.hasAttribute('data-expense-proof')) openExpenseSources(btn.dataset.expenseProof);
    if (btn.hasAttribute('data-income-proof')) openIncomeProof(btn.dataset.incomeProof,btn.dataset.line);
    if (btn.dataset.asin) changeAsin(btn.dataset.asin);
  });
  selectWorkspace('home', false);
}

function changeAsin(value) {
  state.asin = value;
  state.focusedSkuKey = null;
  state.scenarioOverride = null;
  renderAll();
}

function selectWorkspace(page, redraw = true) {
  workspacePage = page;
  for (const button of $('finance-tabs').children) button.setAttribute('aria-current', button.dataset.page === page ? 'page' : 'false');
  const home = page === 'home', expense = page === 'expense';
  const show = (id, condition) => $(id).hidden = !condition;
  show('ledger-hero',home);
  show('ledger-detail',['income','expense','asin'].includes(page));
  show('fin-kpi-section',home); show('fin-anomaly-section',home);
  show('fin-primary-charts',home || expense);
  show('cost-3d-section',expense); show('cost-structure-section',expense);
  show('waterfall-section',home); show('trend-section',home);
  show('fin-deepdive-section',['assets','returns','scenario','sources'].includes(page));
  $('sku-capital-grid').closest('article').hidden = page !== 'assets';
  $('sku-returns-panel').closest('article').hidden = page !== 'returns';
  show('scenario-section',page === 'scenario'); show('raw-fees-section', page === 'sources');
  show('ai-section',page === 'ai');
  if (redraw) renderAll();
}

function renderLedger(lines, summary, currency) {
  const scoped = (state.finance?.lines || []).filter(line=>matchesFinanceScope(line));
  const options = [...new Set(scoped.map(l => l.asin || unresolved))].sort();
  const select = $('ledger-asin');
  closeAsinSearch?.();
  select.innerHTML = '<option value="">全部 ASIN</option>'+options.map(a => '<option>'+escapeHtml(a)+'</option>').join('');
  select.value = state.asin || '';
  const amount = value => escapeHtml(formatCurrency(value != null && Math.abs(value) < 0.000001 ? 0 : value,currency));
  const groups = new Map();
  for (const line of lines) {
    const key = line.asin || unresolved;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  const balances = [...groups].map(([asin,rows]) => ({asin,rows,s:summarize(rows)}))
    .sort((a,b) => Math.abs(b.s.profit)-Math.abs(a.s.profit));
  const heading = $('fin-deepdive-section').querySelector('h2');
  heading.textContent = pages[workspacePage];
  if (workspacePage === 'ai') {
    $('ai-asin-ledger').innerHTML='<h3>ASIN 盈亏核对</h3><p>按当前账本汇总，点击商品核对成本构成和来源凭证。</p>'+
      '<div class="ledger-scroll"><table class="fin-table"><thead><tr><th>ASIN</th><th>盈亏状态</th><th>数据状态</th>'+
      '<th class="num">净销售收入</th><th class="num">总成本</th><th class="num">经营利润</th></tr></thead><tbody>'+
      balances.map(({asin,s})=>'<tr><td><button class="ledger-link" data-page="asin" data-product="'+escapeHtml(asin)+'">'+
        escapeHtml(asin)+'</button></td><td class="'+(s.profit<0?'fin-text-neg':s.profit>0?'fin-text-pos':'')+'">'+
        (s.profit<0?'亏损':s.profit>0?'盈利':'持平')+'</td><td>'+(s.provisional?'暂估':'已确认')+'</td><td>'+
        amount(s.netSales)+'</td><td>'+amount(s.costTotal)+'</td><td>'+amount(s.profit)+'</td></tr>').join('')+
      (!balances.length?'<tr><td colspan="6">当前筛选范围没有账务记录</td></tr>':'')+'</tbody></table></div>';
    return;
  }
  const revenueProducts = [...balances].sort((a,b)=>b.s.netSales-a.s.netSales);
  if (workspacePage === 'home') {
    $('ledger-hero').innerHTML = renderDashboard(summary,currency,balances,revenueProducts,incomeRanking(lines),amount);
    const profitButton=$('ledger-hero').querySelector('[data-home-profit]');
    profitButton.disabled=!summary;
    if (summary) profitButton.addEventListener('click',()=>openMetricSources('profit',lines,summary,currency));
    return;
  }
  if (!['income','expense','asin'].includes(workspacePage)) return;
  const byAsin = workspacePage === 'asin';
  const category = selectedCategory[workspacePage];
  const fields = categories[workspacePage];
  const group = selectedGroup[workspacePage];
  const keys = byAsin ? [] : accountGroups[workspacePage][group];
  const partLabels = {all:'物流合计', head:'领星头程', fulfillment:'尾程配送（FBA）', residual:'待拆分余额'};
  const label = category === 'total' ? group : category === 'freight' ? partLabels[freightPart] : fields?.[category];
  function valueOf(s, facts) {
    if (byAsin) return s.profit;
    if (category === 'freight' && freightPart !== 'all') {
      if (freightPart === 'residual') return s.costs.freight - facts.reduce((n,l)=>n+(l.head || 0)+(l.fulfillment || 0),0);
      if (!facts.some(l=>l[freightPart]!=null)) return null;
      return facts.reduce((n,l)=>n+(l[freightPart] || 0),0);
    }
    const selected = category === 'total' ? keys : [category];
    return selected.reduce((n,k)=>n+(k==='sales' ? s.sales : k==='refund' ? s.netSales-s.sales : s.costs[k]),0);
  }
  const total = summary ? valueOf(summary,lines) : null;
  const income = workspacePage === 'income';
  const expense = workspacePage === 'expense';
  auditContext = {lines,currency};
  if (income) incomeContext = {lines,currency,label,keys:category === 'total' ? keys : [category]};
  if (expense) {
    const fields = category === 'total' ? keys : [category];
    const expanded = fields.flatMap(field=>field==='freight' ? (category!=='freight' || freightPart==='all'
      ? ['head','fulfillment'] : [freightPart]) : [field]);
    expenseContext = {lines,currency,label,keys:expanded,valueOf};
  }
  function traceAmount(value, asin='') {
    if (!income && !expense) return amount(value);
    return '<button type="button" class="ledger-link" data-'+(income?'income':'expense')+'-proof="'+escapeHtml(asin)+'">'+amount(value)+'</button>';
  }
  const rows = balances.map(({asin,rows,s}) => {
    const status = s.missing.join('、');
    return '<tr><td><button class="ledger-link" data-asin="'+escapeHtml(asin)+'">'+escapeHtml(asin)+'</button></td>'+
      (byAsin ? '<td>'+amount(s.netSales)+'</td><td>'+amount(s.costTotal)+'</td>' : '')+
      '<td>'+traceAmount(valueOf(s,rows),asin)+'</td><td><details><summary>'+rows.length+' 条账务行 · '+(s.provisional?'暂估':'已确认')+'</summary>'+
      '<div class="fin-account-breakdown">'+Object.entries(categories.expense).map(([key,name])=>'<span>'+name+' <b>'+amount(s.costs[key])+'</b></span>').join('')+'</div>'+
      rows.map(l => income ? '<button class="ledger-link" data-income-proof="'+escapeHtml(asin)+'" data-line="'+lines.indexOf(l)+'">'+escapeHtml([l.month,l.sid,l.sku].join(' / '))+'　'+amount(valueOf(summarize([l]),[l]))+'</button>' : '<details><summary>'+escapeHtml([l.month,l.sid,l.sku].join(' / '))+'　'+amount(valueOf(summarize([l]),[l]))+'</summary>'+
        (l.refs || []).map(ref => '<div>'+sourceReference(ref,l)+'</div>').join('')+'</details>').join('')+
      (status ? '<small>缺项　'+escapeHtml(status)+'</small>' : '')+'</details></td></tr>';
  }).join('');
  let sub = '';
  if (category === 'freight') {
    const sumKnown = k => lines.some(l=>l[k]!=null) ? lines.reduce((n,l)=>n+(l[k] || 0),0) : null;
    const head = sumKnown('head'), fba = sumKnown('fulfillment');
    sub = '<div class="ledger-source">领星订单明细　已取得头程 '+amount(head)+'　／　尾程配送（FBA） '+amount(fba)+'　／　待拆分余额 '+amount(summary ? summary.costs.freight-(head||0)-(fba||0) : null)+'</div>';
    sub += '<nav class="ledger-subtabs" aria-label="物流分项">'+Object.entries(partLabels).map(([key,name])=>'<button data-part="'+key+'" aria-pressed="'+(key===freightPart)+'">'+name+'</button>').join('')+'</nav>';
  } else if (category === 'purchase') sub = '<div class="ledger-source">领星订单明细 · 已售采购成本（cg_price）</div>';
  const difference = summary ? summary.profit-balances.reduce((a,b)=>a+b.s.profit,0) : null;
  $('ledger-detail').innerHTML = '<div class="ledger-heading"><div><small>'+escapeHtml(currency || '待选币种')+'　／　'+escapeHtml(state.filters.month)+'</small><h2>'+pages[workspacePage]+'</h2></div><div><small>'+ (byAsin ? '经营利润' : label)+'</small><strong>'+traceAmount(total)+'</strong></div></div>'+
    (!byAsin ? '<nav class="ledger-subtabs" aria-label="二级科目">'+Object.keys(accountGroups[workspacePage]).map(name=>'<button data-group="'+name+'" aria-pressed="'+(group===name)+'">'+name+'</button>').join('')+'</nav><nav class="ledger-subtabs" aria-label="三级明细">'+[['total','合计'],...keys.map(k=>[k,fields[k]])].map(([key,label])=>'<button data-category="'+key+'" aria-pressed="'+(category===key)+'">'+label+'</button>').join('')+'</nav>' :
    '<p>ASIN 已归属与待归属合计对账差额　'+amount(difference)+'</p>')+sub+
    (byAsin && summary ? renderProfitDetail(summary,balances,amount) : '')+
    (summary && ((byAsin && state.asin) || (workspacePage==='expense' && category==='total' && group==='全部支出'))
      ? renderDeductions(lines,summary,amount) : '')+
    '<div class="ledger-scroll"><table class="fin-table"><thead><tr><th>ASIN</th>'+(byAsin?'<th>净销售收入</th><th>总成本</th>':'')+
    '<th class="num"'+(byAsin?'':' data-default-sort="'+(category==='refund' || group==='销售调整'?'asc':'desc')+'"')+'>'+(byAsin?'经营利润':label)+'</th><th>店铺 / SKU / 来源凭证</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
    (!rows ? '<p>当前筛选范围没有账务行</p>' : '')+
    (income && summary ? incomeBreakdown(incomeRanking(lines),revenueProducts,summary,amount)+renderDailyIncome(lines,amount) : '');
}

init();
