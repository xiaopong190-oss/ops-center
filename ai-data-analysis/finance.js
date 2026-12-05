import {productDrillUrl} from './product-scope.mjs';
/**
 * Finance Command Dashboard Controller (ES Module)
 * Connects shared ledger projection (`summarize` from ./finance-ledger.mjs),
 * breakeven/scenario simulator (./finance-scenario.mjs), and AI closed-loop
 * analysis/verification/replay (./finance-ai.mjs).
 */

import { summarize } from './finance-ledger.mjs';
import {
  buildStandardScenarios,
  deriveScenarioParamsFromSummary,
  roundMoney,
} from './finance-scenario.mjs';
import {
  buildAnalysisSnapshot,
  buildLlmPayload,
  requestFinanceAnalysis,
  createAdviceRecord,
  recordAdviceDecision,
  evaluateReviewOutcome,
  proposeStrategyCandidate,
  replayStrategyOnHistory,
  attachReplayReport,
  activateStrategyVersion,
  rollbackStrategyVersion,
  loadAiState,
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
  aiLoading: false,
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
    return window.systemData.finance;
  }
  try {
    const res = await fetch('/api/workspace', { credentials: 'same-origin' });
    if (res.ok) {
      const payload = await res.json();
      const fin =
        payload?.finance ||
        payload?.data?.finance ||
        payload?.systemData?.finance ||
        null;
      if (fin && Array.isArray(fin.lines)) {
        window.systemData = { ...(window.systemData || {}), finance: fin };
        return fin;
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

function getFilteredLines(overrideMonth = null) {
  const lines = Array.isArray(state.finance?.lines) ? state.finance.lines : [];
  const targetMonth = overrideMonth !== null ? overrideMonth : state.filters.month;
  const skuNeedle = (state.filters.sku || '').trim().toLowerCase();

  return lines.filter((line) => {
    if (targetMonth && targetMonth !== 'ALL' && String(line.month) !== String(targetMonth)) {
      return false;
    }
    if (state.filters.sid !== 'ALL' && String(line.sid) !== String(state.filters.sid)) {
      return false;
    }
    if (
      state.filters.currency !== 'ALL' &&
      String(line.currency) !== String(state.filters.currency)
    ) {
      return false;
    }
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

function renderKpiCards(summary, currency) {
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
      value: formatCurrency(summary.contribution, currency),
      cls: summary.contribution < 0 ? 'neg' : 'pos',
      badge: contribMargin !== null ? `贡献率 ${formatPct(contribMargin)}` : '待补',
      badgeCls: summary.contribution < 0 ? 'fin-badge-danger' : 'fin-badge-live',
      footLeft: `总成本 ${formatCurrency(summary.costTotal, currency)}`,
      footRight: `单件净销 ${summary.units > 0 ? formatCurrency(summary.netSales / summary.units, currency) : '待补'}`,
      cardCls: summary.contribution < 0 ? 'is-negative' : '',
    },
    {
      label: '期间经营利润 (Operating Profit)',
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
        <div class="fin-kpi-value mono ${c.cls}">${escapeHtml(c.value)}</div>
        <div class="fin-kpi-foot">
          <span>${escapeHtml(c.footLeft)}</span>
          <span>${escapeHtml(c.footRight)}</span>
        </div>
      </article>`,
    )
    .join('');
}

function renderAnomalyBanner(summary, skuRows, currency, baselineScenario) {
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
  const nonViableUnit = baselineScenario && baselineScenario.volume?.viable === false;

  let what = '当前期间经营利润为正，主要关注最大成本项结构';
  let impact = `${drag.label} 占用 ${formatCurrency(drag.val, currency)}（占总成本 ${summary.costTotal > 0 ? formatPct(drag.val / summary.costTotal) : '0.0%'}）`;
  let where = '查看利润瀑布图与成本构成表';
  let targetSkuKey = null;
  let healthy = true;

  if (nonViableUnit) {
    healthy = false;
    what = '单件贡献 ≤ 0，增加销量无法覆盖固定成本';
    impact = `当前单件贡献 ${formatCurrency(baselineScenario.volume.unitContribution, currency)}，期间经营利润 ${formatCurrency(summary.profit, currency)}`;
    where = '立即查看盈亏平衡模拟器，调整售价、折扣或退货/变动成本';
  } else if (worstLossSku) {
    healthy = false;
    what = `SKU ${worstLossSku.sku}（${worstLossSku.sid}）期间亏损`;
    impact = `经营利润 ${formatCurrency(worstLossSku.profit, currency)}，退货率 ${formatPct(worstLossSku.returnRate)}`;
    where = `点击钻取 ${worstLossSku.sku} 的资金实付、退货与保本曲线`;
    targetSkuKey = worstLossSku.key;
  } else if (highReturnSku) {
    healthy = false;
    what = `SKU ${highReturnSku.sku} 退货率偏高 (${formatPct(highReturnSku.returnRate)})`;
    impact = `退货 ${formatInt(highReturnSku.returnUnits)} 件，退货处理费 ${formatCurrency(highReturnSku.costs.returns, currency)}`;
    where = `钻取 ${highReturnSku.sku} 核查销售批次与退款扣减`;
    targetSkuKey = highReturnSku.key;
  } else if (summary.provisional || (summary.missing && summary.missing.length > 0)) {
    healthy = false;
    what = '存在缺项或未覆盖成本，当前经营利润为「暂估」';
    impact = `缺失字段：${(summary.missing || []).join('、') || '成本未完整覆盖'}`;
    where = '查看原始费用明细表中标注「待补/暂估」的行并补录同步';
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
    <div>
      ${
        targetSkuKey
          ? `<button type="button" class="fin-btn fin-btn-primary" id="btn-jump-anomaly">立即钻取该 SKU</button>`
          : `<button type="button" class="fin-btn fin-btn-outline" id="btn-jump-scenario">查看保本测算</button>`
      }
    </div>
  `;

  const jumpSkuBtn = $('btn-jump-anomaly');
  if (jumpSkuBtn && targetSkuKey) {
    jumpSkuBtn.addEventListener('click', () => {
      state.focusedSkuKey = targetSkuKey;
      state.scenarioOverride = null;
      renderAll();
      $('fin-deepdive-section').scrollIntoView({ behavior: state.reduceMotion ? 'auto' : 'smooth' });
    });
  }
  const jumpScBtn = $('btn-jump-scenario');
  if (jumpScBtn) {
    jumpScBtn.addEventListener('click', () => {
      $('scenario-section').scrollIntoView({ behavior: state.reduceMotion ? 'auto' : 'smooth' });
    });
  }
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
          return `<tr class="${selected ? 'is-selected' : ''}" data-select-sku="${escapeHtml(r.key)}">
            <td class="mono">${escapeHtml(r.sku)} ${productLink?'<a href="'+escapeHtml(productLink)+'">关联模块</a>':''}</td>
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

  wrap.querySelectorAll('[data-select-sku]').forEach((tr) => {
    tr.addEventListener('click', event => {
      if(event.target.closest('a'))return;
      toggleFocusSku(tr.dataset.selectSku);
    });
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
  if (!state.animPaused && !state.reduceMotion && !state.chart3d.dragging && !state.tableView) {
    state.chart3d.yaw += 0.0022;
    draw3DChart();
  }
  state.chart3d.rafId = window.requestAnimationFrame(tick3DAnimation);
}

/* ============================================================================
 * 2D Profit Waterfall SVG
 * ============================================================================ */
function renderWaterfall(summary, currency) {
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
    `退款前 ${formatCurrency(summary.sales, currency)} − 退款 ${formatCurrency(refundAmt, currency)} = 净销售额 ${formatCurrency(netSales, currency)}（点击费用柱可筛选明细）`;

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

    const clickable = d.type === 'step' ? `data-wf-cost="${escapeHtml(d.key)}" style="cursor:pointer"` : '';
    const pctText = netSales > 0 ? formatPct(Math.abs(d.delta) / netSales) : '';
    const valText =
      d.type === 'step' && d.delta > 0
        ? `+${formatCurrency(d.delta, currency)} (冲回)`
        : formatCurrency(d.delta, currency);

    html += `<g ${clickable}>
      <rect x="${x}" y="${yTop}" width="${barW}" height="${h}" rx="4" fill="${fill}" fill-opacity="0.88" stroke="rgba(255,255,255,0.16)" />
      <text x="${x + barW / 2}" y="${yTop - 13}" text-anchor="middle" fill="#e6f1ff" font-size="9.5" class="mono">${escapeHtml(valText)}</text>
      ${pctText ? `<text x="${x + barW / 2}" y="${yTop - 3}" text-anchor="middle" fill="#9bb1cf" font-size="8.5" class="mono">${escapeHtml(pctText)}</text>` : ''}
      <text x="${x + barW / 2}" y="${H - 28}" text-anchor="middle" fill="#cbd5e1" font-size="10.5">${escapeHtml(d.label)}</text>
    </g>`;
  });

  svg.innerHTML = html;
  svg.querySelectorAll('[data-wf-cost]').forEach((g) => {
    g.addEventListener('click', () => {
      state.rawCostFilter = g.dataset.wfCost;
      $('raw-fees-cost-filter').value = state.rawCostFilter;
      renderRawFeesTable(getActiveCurrencyLines(), state.activeChartCurrency);
      $('raw-fees-section').scrollIntoView({ behavior: state.reduceMotion ? 'auto' : 'smooth' });
    });
  });

  tableWrap.innerHTML = `<table class="fin-table">
    <thead><tr><th>瀑布步骤</th><th class="num">金额 (${escapeHtml(currency)})</th><th class="num">占净销售</th></tr></thead>
    <tbody>
      ${computed
        .map(
          (d) => `<tr>
            <td>${escapeHtml(d.label)}</td>
            <td class="num ${d.delta < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(d.delta, currency))}</td>
            <td class="num">${netSales > 0 ? escapeHtml(formatPct(Math.abs(d.delta) / netSales)) : '待补'}</td>
          </tr>`,
        )
        .join('')}
    </tbody>
  </table>`;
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

  const points = months.map((m) => {
    const mLines = getFilteredLines(m).filter((l) => {
      if (l.currency !== currency) return false;
      if (state.focusedSkuKey) {
        return `${l.sid || ''}::${l.sku}` === state.focusedSkuKey;
      }
      return true;
    });
    const s = mLines.length > 0 ? summarize(mLines) : null;
    return {
      month: m,
      netSales: s ? toNum(s.netSales, 0) : 0,
      profit: s ? toNum(s.profit, 0) : 0,
      costTotal: s ? toNum(s.costTotal, 0) : 0,
      hasData: mLines.length > 0,
    };
  });

  $('trend-subtitle').textContent =
    `${currency} · ${state.focusedSkuKey ? `当前 SKU (${state.focusedSkuKey.split('::')[1]})` : '当前筛选范围'} 月度趋势（点击节点切换月份）`;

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
    html += `<rect x="${x - barW / 2}" y="${yTop}" width="${barW}" height="${h}" rx="3" fill="${isActive ? 'rgba(56,189,248,0.42)' : 'rgba(56,189,248,0.18)'}" stroke="${isActive ? '#38bdf8' : 'none'}" />`;
  });

  const profitPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.profit).toFixed(1)}`)
    .join(' ');
  html += `<path d="${profitPath}" fill="none" stroke="#22c55e" stroke-width="2.2" />`;

  points.forEach((p, idx) => {
    const x = xOf(idx);
    const y = yOf(p.profit);
    const isActive = p.month === state.filters.month;
    html += `<g data-trend-month="${escapeHtml(p.month)}" style="cursor:pointer">
      <circle cx="${x}" cy="${y}" r="${isActive ? 6 : 4.5}" fill="${p.profit < 0 ? '#f43f5e' : '#22c55e'}" stroke="#050a14" stroke-width="1.5" />
      <text x="${x}" y="${y - 10}" text-anchor="middle" fill="${p.profit < 0 ? '#fda4af' : '#86efac'}" font-size="9.5" class="mono">${escapeHtml(formatCurrency(p.profit, currency))}</text>
      <text x="${x}" y="${H - 12}" text-anchor="middle" fill="${isActive ? '#7dd3fc' : '#9bb1cf'}" font-size="10.5" class="mono">${escapeHtml(p.month)}</text>
    </g>`;
  });

  svg.innerHTML = html;
  svg.querySelectorAll('[data-trend-month]').forEach((g) => {
    g.addEventListener('click', () => {
      state.filters.month = g.dataset.trendMonth;
      $('filter-month').value = state.filters.month;
      state.scenarioOverride = null;
      syncUrlParams();
      renderAll();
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
    常规仓储 <span class="mono">${escapeHtml(formatCurrency(c.storage, currency))}</span> +
    长期库存 <span class="mono">${escapeHtml(formatCurrency(c.agedStorage, currency))}</span> =
    财务仓储总成本 <strong class="mono">${escapeHtml(formatCurrency(storageTotal, currency))}</strong>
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
        <td>${escapeHtml(r.label)}</td>
        <td class="num">${escapeHtml(formatCurrency(r.val, currency))}</td>
        <td class="num">${escapeHtml(formatCurrency(r.pos, currency))}</td>
        <td class="num ${r.neg < 0 ? 'fin-text-pos' : 'fin-text-muted'}">${escapeHtml(formatCurrency(r.neg, currency))}</td>
        <td class="num">${shareCost !== null ? escapeHtml(formatPct(shareCost)) : '0.0%'}</td>
        <td class="num">${shareSales !== null ? escapeHtml(formatPct(shareSales)) : '待补'}</td>
      </tr>`;
    })
    .join('');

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
        <div class="fin-kv"><span>期间采购实付</span><strong class="mono">${escapeHtml(formatCurrency(focusSummary.cashPurchase, currency))}</strong></div>
        <div class="fin-kv"><span>期间物流实付</span><strong class="mono">${escapeHtml(formatCurrency(focusSummary.cashFreight, currency))}</strong></div>
        <div class="fin-kv"><span>实付资金合计</span><strong class="mono">${escapeHtml(formatCurrency(cashTotal, currency))}</strong></div>
      </div>
      <div class="fin-cap-box">
        <h4>② 资产 · 期末存货账面成本</h4>
        <div class="fin-kv"><span>期末存货价值</span><strong class="mono ${invMissing ? 'fin-text-warn' : ''}">${escapeHtml(formatCurrency(focusSummary.inventoryValue, currency, invMissing))}</strong></div>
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
        <div class="fin-kv"><span>期间退款扣减（单次）</span><strong class="mono fin-text-neg">${escapeHtml(formatCurrency(refundAmt, currency))}</strong></div>
        <div class="fin-kv"><span>退货处理费</span><strong class="mono">${escapeHtml(formatCurrency(focusSummary.costs?.returns, currency))}</strong></div>
        <div class="fin-kv"><span>可回收库存价值</span><strong class="mono">${escapeHtml(formatCurrency(recovVal, currency, recovVal === null))}</strong></div>
        <div class="fin-kv"><span>报废损失</span><strong class="mono">${escapeHtml(formatCurrency(scrapVal, currency, scrapVal === null))}</strong></div>
      </div>
    `;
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

  $('sc-cards-grid').innerHTML = scenarios
    .map((sc) => {
      const volText = sc.volume.viable
        ? `${formatInt(sc.volume.breakevenUnits)} 件 / 盈利 ${formatInt(sc.volume.firstProfitableUnits)} 件`
        : '不可覆盖固定成本 (C≤0)';
      const priceText = sc.pricing.viable
        ? `${formatCurrency(sc.pricing.breakevenPrice, currency)} / 盈利 ${formatCurrency(sc.pricing.firstProfitablePrice, currency)}`
        : '无可行保本售价';
      const deltaProfit =
        sc.id === 'baseline'
          ? '基准'
          : `较基准 ${sc.deltaVsBaseline.profit >= 0 ? '+' : ''}${formatCurrency(sc.deltaVsBaseline.profit, currency)}`;

      return `<div class="fin-sc-card ${sc.id === 'baseline' ? 'is-baseline' : ''}">
        <div class="fin-sc-card-head">
          <strong>${escapeHtml(sc.name)}</strong>
          <span class="fin-badge ${sc.id === 'baseline' ? 'fin-badge-cyan' : 'fin-badge-warn'} mono">${escapeHtml(sc.tag)}</span>
        </div>
        <div class="fin-kv"><span>单件贡献 C</span><strong class="mono ${sc.atCurrent.unitContribution <= 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(sc.atCurrent.unitContribution, currency))}</strong></div>
        <div class="fin-kv"><span>保本 / 首次正盈利销量</span><strong class="mono">${escapeHtml(volText)}</strong></div>
        <div class="fin-kv"><span>保本 / 最小单位盈利价</span><strong class="mono">${escapeHtml(priceText)}</strong></div>
        <div class="fin-kv"><span>预计 Q 期间利润</span><strong class="mono ${sc.atCurrent.profit < 0 ? 'fin-text-neg' : 'fin-text-pos'}">${escapeHtml(formatCurrency(sc.atCurrent.profit, currency))}</strong></div>
        <div class="fin-kv"><span>情景变化</span><span class="mono fin-text-muted">${escapeHtml(deltaProfit)}</span></div>
        <ul>${sc.assumptions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>
      </div>`;
    })
    .join('');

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
    return;
  }

  tbody.innerHTML = filtered
    .map((line) => {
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
          <details><summary>来源明细（${line.refs?.length || 0}）</summary><ul>${(line.refs || []).map(ref=>'<li>'+escapeHtml(ref)+'</li>').join('')}</ul></details>
          <div>
            ${prov ? `<span class="fin-badge fin-badge-warn">暂估${line.missing?.length ? `: ${escapeHtml(line.missing.join(','))}` : ''}</span>` : ''}
            ${hasRev ? '<span class="fin-badge fin-badge-live">含冲回</span>' : ''}
          </div>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('details').forEach(el=>el.addEventListener('click',event=>event.stopPropagation()));
  tbody.querySelectorAll('[data-raw-sku]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const k = tr.dataset.rawSku;
      if (k) toggleFocusSku(k);
    });
  });
}

/* ============================================================================
 * AI Closed-Loop UI (Analyze -> Verify -> Adopt/Reject -> Review -> Replay)
 * ============================================================================ */
function getActiveStrategy() {
  const reg = state.aiState.registry;
  return reg.versions.find((v) => v.id === reg.activeVersionId) || reg.versions[0];
}

function persistAi() {
  saveAiState(state.aiState);
}

function renderAiSection() {
  const activeStrategy = getActiveStrategy();
  $('ai-strategy-badge').textContent = `策略版本：${activeStrategy.id} (${activeStrategy.version})`;

  const snap = state.latestSnapshot;
  if (snap) {
    const preview = buildLlmPayload(snap, activeStrategy);
    $('ai-payload-meta').textContent =
      `快照 ${snap.snapshotId} · 输入 ${preview.meta.charCount}/${preview.meta.maxChars} 字符 · 样本 ${preview.meta.sampleCount}/${preview.meta.totalCount}（覆盖率 ${formatPct(preview.meta.coverageRate)}）`;
  } else {
    $('ai-payload-meta').textContent = '等待财务快照';
  }

  // Status banner
  const statusEl = $('ai-status-banner');
  if (state.aiBanner) {
    statusEl.classList.remove('fin-hidden');
    statusEl.className = `fin-callout ${state.aiBanner.level === 'warn' ? 'is-warn' : state.aiBanner.level === 'danger' ? 'is-danger' : ''}`;
    statusEl.textContent = state.aiBanner.text;
  } else {
    statusEl.classList.add('fin-hidden');
  }

  // Analysis Summary & Verified Recommendations
  const last = state.aiState.lastAnalysis?.scopeKey === snap?.snapshotId ? state.aiState.lastAnalysis : null;
  const summaryBox = $('ai-summary-box');
  const recsList = $('ai-recs-list');
  const rawDetails = $('ai-raw-details');
  const rawPre = $('ai-raw-pre');

  const unitAlert = snap?.unitContributionWarning
    ? `<div class="fin-callout is-danger">${escapeHtml(snap.unitContributionWarning)}</div>`
    : '';

  if (!last) {
    summaryBox.innerHTML = `${unitAlert}<div>点击「执行 AI 分析」，系统将先锁定确定性指标快照，再通过同源 <code>POST /api/llm/responses</code> 生成利润偏差归因并逐条程序核验。</div>`;
    recsList.innerHTML = '';
    rawDetails.classList.add('fin-hidden');
  } else if (!last.ok) {
    summaryBox.innerHTML = `${unitAlert}<div><strong>降级保护模式：</strong>${escapeHtml(last.error)}</div>`;
    recsList.innerHTML = '';
    rawDetails.classList.add('fin-hidden');
  } else {
    const v = last.verification;
    summaryBox.innerHTML = `
      ${unitAlert}
      <div><strong>模型（${escapeHtml(last.model)}）总体诊断：</strong>${escapeHtml(v.summary)}</div>
      <div class="fin-text-muted mono" style="margin-top:6px;">
        共 ${v.stats.totalItems} 条建议 · 已核验 ${v.stats.verifiedCount} · 待核验 ${v.stats.pendingCount} · 无效指标引用 ${v.stats.invalidRefCount} · 可执行比例 ${formatPct(v.stats.actionableRate)}
      </div>
    `;

    recsList.innerHTML = v.items
      .map(
        (rec, idx) => `<div class="fin-rec-card ${rec.verified ? '' : 'is-pending'}">
          <div class="fin-rec-head">
            <strong>${escapeHtml(rec.judgment || `建议 #${idx + 1}`)}</strong>
            <span class="fin-badge ${rec.verified ? 'fin-badge-live' : 'fin-badge-warn'}">${escapeHtml(rec.verificationLabel)}</span>
          </div>
          <div><strong>建议动作：</strong>${escapeHtml(rec.action || '待补')}</div>
          <div class="fin-text-muted"><strong>适用范围：</strong>${escapeHtml(rec.scope || '待补')} · <strong>复盘日期：</strong><span class="mono">${escapeHtml(rec.reviewDate || '待补')}</span></div>
          <div class="fin-text-muted"><strong>引用指标：</strong><span class="mono">${escapeHtml((rec.metricRefs || []).join(', ') || '无')}</span></div>
          <div class="fin-text-muted"><strong>不确定性：</strong>${escapeHtml(rec.uncertainty || '待补')}</div>
          ${rec.issues?.length ? `<div class="fin-text-warn" style="margin-top:4px;">核验提示：${escapeHtml(rec.issues.join('；'))}</div>` : ''}
          <div class="fin-rec-actions">
            <input type="text" class="fin-control fin-control-sm" placeholder="负责人" data-rec-owner="${idx}" value="财务负责人" style="width:110px;" />
            <input type="text" class="fin-control fin-control-sm" placeholder="采纳/拒绝理由" data-rec-reason="${idx}" style="flex:1;min-width:140px;" />
            <button type="button" class="fin-btn fin-btn-xs fin-btn-primary" data-rec-adopt="${idx}">采纳并执行</button>
            <button type="button" class="fin-btn fin-btn-xs fin-btn-danger" data-rec-reject="${idx}">拒绝留档</button>
          </div>
        </div>`,
      )
      .join('');

    recsList.querySelectorAll('[data-rec-adopt], [data-rec-reject]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isAdopt = btn.hasAttribute('data-rec-adopt');
        const idx = Number(isAdopt ? btn.dataset.recAdopt : btn.dataset.recReject);
        const rec = v.items[idx];
        const owner = recsList.querySelector(`[data-rec-owner="${idx}"]`)?.value || '未指定';
        const reason =
          recsList.querySelector(`[data-rec-reason="${idx}"]`)?.value ||
          (isAdopt ? '经核验纳入执行' : '暂不执行');
        const created = createAdviceRecord({
          recommendation: rec,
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
    rawPre.textContent = v.rawResponse || '';
  }

  renderAdviceRecords();
  renderStrategyPanel();
}

function renderAdviceRecords() {
  const list = $('ai-records-list');
  const records = state.aiState.adviceRecords || [];
  if (records.length === 0) {
    list.innerHTML = `<div class="fin-text-muted">尚无已采纳或留档的建议记录。执行 AI 分析并采纳/拒绝后将在此进入复盘闭环。</div>`;
    return;
  }

  list.innerHTML = records
    .slice(0, 8)
    .map((rec, idx) => {
      const rev = rec.review;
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
        <div class="fin-text-muted">负责人：${escapeHtml(rec.owner || '待补')} · 策略 <span class="mono">${escapeHtml(rec.strategyVersion)}</span> · 复盘日 <span class="mono">${escapeHtml(rec.reviewDate || '待补')}</span></div>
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
  const {lines, months, asOf, snapshotId} = state.finance;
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
    const scoped = period => lines.filter(l => l.month===period && l.currency===currency && (sid==='ALL'||l.sid===sid));
    const before=scoped(month), after=scoped(next);
    const summary=summarize(before), actual=summarize(after);
    if (!summary.units || !actual.units || summary.provisional || actual.provisional) continue;
    const snapshot=buildAnalysisSnapshot({scope:{month,sid,currency,sku:'ALL'},summary,lines:before,
      asOf:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10),
      snapshotId:snapshotId+'-'+month});
    const outputsByVersion={};
    for (const strategy of [active,candidate]) {
      const result=await requestFinanceAnalysis(snapshot,{strategy,extraContext:'仅用该期事实预测下一完整月份的 FIN.CONTRIBUTION。'});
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

async function handleRunAiAnalysis() {
  if (!state.latestSnapshot || state.aiLoading) return;
  state.aiLoading = true;
  const btn = $('btn-run-ai');
  btn.disabled = true;
  btn.textContent = 'AI 分析中...';
  state.aiBanner = { level: 'info', text: '正在发送确定性指标快照至同源 POST /api/llm/responses...' };
  renderAiSection();

  const requestedSnapshot=state.latestSnapshot;
  const res = await requestFinanceAnalysis(requestedSnapshot, {
    strategy: getActiveStrategy(),
  });

  state.aiLoading = false;
  btn.disabled = false;
  btn.textContent = '分析利润与成本';
  state.aiState.lastAnalysis = {...res, scopeKey:requestedSnapshot.snapshotId};
  state.aiBanner = res.ok
    ? {
        level: 'info',
        text: `AI 分析完成（模型 ${res.model}，已核验 ${res.verification.stats.verifiedCount}/${res.verification.stats.totalItems} 条）`,
      }
    : { level: 'warn', text: res.error };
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
    state.activeChartCurrency = currencyGroups[0]?.currency || '';
  }

  const activeGroup =
    currencyGroups.find((g) => g.currency === state.activeChartCurrency) || null;
  const activeCurrency = activeGroup?.currency || '';
  const activeLines = activeGroup?.lines || [];
  const activeSummary = activeGroup?.summary || null;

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

  $('fin-scope-summary').textContent = hasLines
    ? `命中 ${filtered.length} 行 · ${currencyGroups.length} 个币种 · ${skuRows.length} 个 SKU`
    : '无有效账务行';

  $('cost-3d-selected-hint').textContent = focusedRow
    ? `当前选中：${focusedRow.sku} (${focusedRow.sid}) · 再次点击取消聚焦`
    : '拖拽旋转视角，点击柱体钻取单 SKU';

  renderHeaderMeta();
  renderCurrencyBar(currencyGroups);
  renderKpiCards(focusSummary, activeCurrency);
  prepare3DBars(skuRows, activeCurrency);
  draw3DChart();
  renderWaterfall(focusSummary, activeCurrency);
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
  renderAnomalyBanner(focusSummary, skuRows, activeCurrency, state.latestScenarios?.[0]);
  renderRawFeesTable(activeLines, activeCurrency);

  // Build authoritative deterministic snapshot for AI closed loop
  state.latestSnapshot = focusSummary
    ? buildAnalysisSnapshot({
        scope: {
          month: state.filters.month,
          sid: focusedRow ? focusedRow.sid : state.filters.sid,
          currency: activeCurrency,
          sku: focusedRow ? focusedRow.sku : state.filters.sku || 'ALL',
        },
        summary: focusSummary,
        lines: focusLines,
        skuRows,
        scenarioBundle: state.latestScenarios,
        asOf: fin?.asOf || '',
        snapshotId: [fin?.snapshotId,state.filters.month,focusedRow?.sid || state.filters.sid,activeCurrency,focusedRow?.sku || state.filters.sku || 'ALL'].join('/'),
      })
    : null;

  applyTableViewMode();
  renderAiSection();
}

function bindEvents() {
  $('filter-month').addEventListener('change', (e) => {
    state.filters.month = e.target.value;
    state.scenarioOverride = null;
    syncUrlParams();
    renderAll();
  });

  $('filter-shop').addEventListener('change', (e) => {
    state.filters.sid = e.target.value;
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
    state.filters.month = detectLatestOrderMonth(state.finance);
    state.filters.sid = 'ALL';
    state.filters.currency = 'ALL';
    state.filters.sku = '';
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
  $('btn-pause-anim').addEventListener('click', (e) => {
    state.animPaused = !state.animPaused;
    e.currentTarget.setAttribute('aria-pressed', String(state.animPaused));
    e.currentTarget.textContent = state.animPaused ? '恢复动画' : '暂停动画';
  });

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

  $('btn-fullscreen').addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  // 3D canvas drag, hover, click, buttons
  const canvas = $('cost-3d-canvas');
  const tooltip = $('cost-3d-tooltip');
  let downX = 0;
  let downY = 0;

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

    // Hit test front-to-back (reverse painter order)
    let hit = null;
    const boxes = state.chart3d.hitBoxes;
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      if (boxes[i].polys.some((poly) => pointInPoly(px, py, poly))) {
        hit = boxes[i].bar;
        break;
      }
    }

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
        <div class="fin-text-muted" style="margin-top:4px;">点击钻取明细与保本曲线</div>
      `;
    } else {
      tooltip.classList.add('fin-hidden');
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    state.chart3d.dragging = false;
    if (moved < 6 && state.chart3d.hoveredKey) {
      toggleFocusSku(state.chart3d.hoveredKey);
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
    const activeLines = getActiveCurrencyLines();
    const focused = state.focusedSkuKey
      ? activeLines.filter((l) => `${l.sid || ''}::${l.sku}` === state.focusedSkuKey)
      : activeLines;
    const summary = focused.length > 0 ? summarize(focused) : null;
    renderScenarioPanel(summary, focused, state.activeChartCurrency);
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

async function init() {
  if (state.reduceMotion) {
    document.body.classList.add('reduce-motion');
    $('btn-reduce-motion').setAttribute('aria-pressed', 'true');
  }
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

init();
