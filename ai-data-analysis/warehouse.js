/**
 * Warehouse Operations Dashboard Controller
 *
 * - Reads same-origin GET /api/workspace or window.systemData (falls back to deterministic demo fixture)
 * - Supports URL query params (?sid=&month=&warehouse=&sku=) for homepage highlight deep links
 * - Renders rotatable 3D Canvas warehouse pillar matrix + 2D precision breakdown + linked trend SVG chart
 * - Integrates AI diagnosis, claim verification, feedback loop & historical holdout strategy replay
 */

import {
  AGE_BUCKETS,
  AGE_BUCKET_META,
  FORMULA_VERSION,
  UNASSIGNED_WAREHOUSE_ID,

  warehouseProductMatch, fastSellerCoverage, buildReturnOrders, sortInventoryRows, summarizeWarehouse, storageMarginMetrics, storageProfitTarget, getMonthDays,
  addDays,
} from './warehouse-model.mjs';

import {
  buildFeeReview, compareRecoveries,
  CONFOUNDER_OPTIONS,
  DEFAULT_STRATEGY_VERSIONS,
  buildWarehouseAiPayload,
  requestWarehouseAiAnalysis,
  createFeedbackRecord,
  recordFeedbackDecision,
  evaluateRecommendationOutcome,
  proposeStrategyImprovement,
  replayStrategyOnHoldout,
  createStrategyRegistry,
} from './warehouse-ai.mjs';

const STORAGE_KEYS = {
  feedback: 'warehouse.feedback.v1',
  strategies: 'warehouse.strategies.v1',
};

const CURRENCY_SYMBOLS = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  CNY: '¥',
  JPY: '¥',
  CAD: 'C$',
  AUD: 'A$',
};

const state = {
  facts: null,
  summary: null,
  filters: {
    month: null,
    sid: 'ALL',
    warehouseId: 'ALL',
    ageBucket: 'ALL',
    skuQuery: '',
  },
  selectedBlockId: null, // "warehouseId::ageBucket"
  selectedRowKey: null,  // "sid|warehouseId|sku"
  tableView: false,
  tableSort: 'ltsf_desc',
  animationPaused: false,
  reduceMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false,
  camera: {
    yaw: -0.58,
    pitch: 0.46,
    zoom: 1.0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    hoverBlockId: null,
    projectedBlocks: [],
    rafId: null,
  },
  aiResult: null,
  feedbackRecords: [],
  strategyRegistry: null,
  pendingProposal: null,
  pendingReplay: null,
};

// ---------- Safe Formatting & DOM Helpers ----------

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function formatMoney(amount, currency = 'USD') {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '待补';
  const sym = CURRENCY_SYMBOLS[currency] || `${currency} `;
  return `${sym}${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatByCurrencySummary(moneyObj) {
  if (!moneyObj || !moneyObj.byCurrency) return '待补';
  const entries = Object.entries(moneyObj.byCurrency);
  if (entries.length === 0) return '0';
  return entries.map(([ccy, val]) => `${ccy} ${formatMoney(val, ccy)}`).join(' · ');
}

function formatInt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '待补';
  return Number(n).toLocaleString('en-US');
}

function loadJsonStorage(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

function readUrlFilters() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('sid')) state.filters.sid = params.get('sid');
    if (params.get('month')) state.filters.month = params.get('month');
    if (params.get('warehouse')) state.filters.warehouseId = params.get('warehouse');
    if (params.get('age')) state.filters.ageBucket = params.get('age');
    if (params.get('sku')) state.filters.skuQuery = params.get('sku');
  } catch {
    // Ignore malformed URL params
  }
}

async function loadWorkspaceData() {
  if (window.systemData && typeof window.systemData === 'object') {
    return window.systemData;
  }
  try {
    const res = await fetch('/api/workspace', { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const json = await res.json();
      if (json && typeof json === 'object') return json;
    }
  } catch {
    // Fallback to deterministic demo facts when opened standalone without backend
  }
  return {};
}

// ---------- Core Computation & Filter Synchronization ----------

function recomputeSummary() {
  const matches=warehouseProductMatch(state.facts.products,state.filters.skuQuery);
  const facts={...state.facts};
  if(state.filters.skuQuery.trim()){
    for(const key of ['orders','inventorySnapshots','feeEntries','returnEvents','products']){
      if(Array.isArray(facts[key]))facts[key]=facts[key].filter(matches);
    }
  }
  state.summary = summarizeWarehouse(facts, {
    month: state.filters.month,
    sid: state.filters.sid,
    warehouseId: state.selectedBlockId?.split('::')[0] || state.filters.warehouseId,
    ageBucket: state.selectedBlockId?.split('::')[1] || state.filters.ageBucket,

  });

  if (state.aiResult?.snapshotId !== state.summary.snapshotId) {
    state.aiResult = loadJsonStorage('wh.analysis.' + state.summary.snapshotId, null);
  }
  if (!state.filters.month) {
    state.filters.month = state.summary.period.month;
  }
}

function getFilteredSkuRows() {
  const rows = state.summary?.skuRows || [];
  const q = state.filters.skuQuery.trim().toLowerCase();
  let filtered = rows;
  if (q) {
    filtered = filtered.filter(
      (r) =>
        r.sku.toLowerCase().includes(q) ||
        String(r.asin || '').toLowerCase().includes(q) ||
        String(r.title || '').toLowerCase().includes(q)
    );
  }
  if (state.selectedBlockId) {
    const [whId, bucket] = state.selectedBlockId.split('::');
    filtered = filtered.filter((r) => r.warehouseId === whId && (r.ageCounts?.[bucket] || 0) > 0);
  }
  return filtered;
}

// ---------- Render: Header, Filters & KPI Strip ----------

function populateFilterOptions() {
  const monthSel = document.getElementById('filterMonth');
  const storeSel = document.getElementById('filterStore');
  const whSel = document.getElementById('filterWarehouse');
  const ageSel = document.getElementById('filterAgeBucket');
  const skuInput = document.getElementById('filterSku');

  const months=[...new Set([state.summary.period.month,...state.facts.feeEntries.map(f=>f.period),
    ...state.facts.inventorySnapshots.map(s=>s.date?.slice(0,7))].filter(Boolean))].sort();
  monthSel.innerHTML = months
    .slice()
    .reverse()
    .map((ym) => {
      const label = ym === state.summary.period.latestCompleteMonth ? `${ym}（最近完整月）` : ym;
      return `<option value="${escapeHtml(ym)}">${escapeHtml(label)}</option>`;
    })
    .join('');
  monthSel.value = state.filters.month || state.summary.period.month;

  storeSel.innerHTML =
    `<option value="ALL">全部店铺</option>` +
    state.facts.stores
      .map((s) => `<option value="${escapeHtml(s.sid)}">${escapeHtml(s.name)} (${escapeHtml(s.sid)} · ${escapeHtml(s.currency)})</option>`)
      .join('');
  storeSel.value = state.filters.sid;

  whSel.innerHTML =
    `<option value="ALL">全部仓库</option>` +
    state.facts.warehouses
      .map((w) => `<option value="${escapeHtml(w.warehouseId)}">${escapeHtml(w.name)} [${escapeHtml(w.type)}]</option>`)
      .join('') +
    `<option value="${UNASSIGNED_WAREHOUSE_ID}">仓库待归属</option>`;
  whSel.value = state.filters.warehouseId;

  ageSel.value = state.filters.ageBucket;
  if (skuInput.value !== state.filters.skuQuery) {
    skuInput.value = state.filters.skuQuery;
  }
}

function renderTopStatus() {
  const s = state.summary;
  const badge = document.getElementById('sourceModeBadge');
  const modeMap = {
    live: { text: '实接数据', cls: 'wh-badge wh-badge--live' },
    hybrid: { text: '混合数据', cls: 'wh-badge wh-badge--hybrid' },
    demo: { text: '演示数据', cls: 'wh-badge wh-badge--demo' },
  };
  const mInfo = modeMap[s.sourceMode] || modeMap.demo;
  badge.textContent = mInfo.text;
  badge.className = mInfo.cls;

  document.getElementById('periodRangeLabel').textContent = `${s.period.month} · ${s.period.cutoffLabel} (${s.period.timezone})`;
  document.getElementById('snapshotDateLabel').textContent = `期末快照：${s.kpis.latestSnapshotDate || '待补'} · 数据截至 ${s.dataAsOf}`;

  const fxText =
    s.currenciesInScope.length > 1
      ? `多币种 (${s.currenciesInScope.join('/')}) → ${s.fx.baseCurrency} · 汇率 ${s.fx.rateDate || '--'} (${s.fx.source || '--'})`
      : `币种：${s.primaryCurrency}`;
  document.getElementById('currencyFxLabel').textContent = fxText;

  const lxBadge = document.getElementById('lingxingStatusBadge');
  if (lxBadge) {
    lxBadge.textContent = s.lingxing?.connected
      ? `领星：已连接 (${String(s.lingxing.lastSyncAt || '').slice(0, 10)})`
      : `领星：未实接（演示夹具）`;
  }

  document.getElementById('formulaVersionFooter').textContent = `快照 ${s.snapshotId} · 公式 ${FORMULA_VERSION}`;

  const selBanner = document.getElementById('activeSelectionBanner');
  const selText = document.getElementById('activeSelectionText');
  if (state.selectedRowKey || state.selectedBlockId) {
    selBanner.hidden = false;
    if (state.selectedRowKey) {
      const row = s.skuRows.find((r) => r.rowKey === state.selectedRowKey);
      selText.textContent = row
        ? `当前聚焦 SKU：${row.sku} (${row.warehouseName}) · 本期长期库存费 ${formatMoney(row.longTermStorageFee, row.currency)}`
        : `当前聚焦：${state.selectedRowKey}`;
    } else if (state.selectedBlockId) {
      const [whId, bucket] = state.selectedBlockId.split('::');
      const blk = s.zoneBlocks.find((b) => b.blockId === state.selectedBlockId);
      selText.textContent = blk
        ? `当前聚焦仓区柱体：${blk.warehouseName} · 库龄 ${blk.ageLabel} · ${formatInt(blk.units)} 件`
        : `当前聚焦：${whId} / ${bucket}`;
    }
  } else {
    selBanner.hidden = true;
  }
}

function renderKpis() {
  const s = state.summary;
  const k = s.kpis;
  const ccy = s.primaryCurrency;
  const coverage = state.facts.orderCoverage;
  const coveredFrom = coverage && [coverage.from, s.period.startDate].sort().at(-1);
  const coveredTo = coverage && [coverage.to, s.period.cutoffDate].sort()[0];
  const missingOrders = coverage && coveredFrom > coveredTo;
  const partial = coverage && coveredFrom > s.period.startDate;
  const momPct = k.longTermStorageFee.momPct;
  const momClass =
    momPct === null ? 'wh-delta--neutral' : momPct > 0 ? 'wh-delta--up-bad' : momPct < 0 ? 'wh-delta--down-good' : 'wh-delta--neutral';
  const momText = momPct === null ? '上期无基数' : `${momPct > 0 ? '+' : ''}${momPct}% 环比`;

  const nextEst = k.nextPeriodLtsfEstimate.primaryAmount;
  const nextEstText =
    nextEst === null
      ? '待补'
      : `${formatMoney(nextEst, ccy)}${k.nextPeriodLtsfEstimate.missingRowCount > 0 ? ` (另有 ${k.nextPeriodLtsfEstimate.missingRowCount} 项待补)` : ''}`;

  const fast=fastSellerCoverage(state.facts,state.filters);
  const shortest=fast.rows[0]?.riskDays;
  const context=new URLSearchParams({month:s.period.month,sid:s.filters.sid,warehouse:s.filters.warehouseId,
    age:s.filters.ageBucket,sku:state.filters.skuQuery});
  const link=view=>'./warehouse.html?'+context+'&view='+view;
  const current=new URL(location.href);
  for(const [key,value] of context)current.searchParams.set(key,value);
  if(current.href!==location.href)history.replaceState(history.state,'',current);
  const cards = [
    {
      href:link('long-term-fees'),
      alert: (k.longTermStorageFee.primaryAmount || 0) > 0,
      label: '本期长期库存费（账单实收）',
      tag: s.period.month,
      value: formatMoney(k.longTermStorageFee.primaryAmount, ccy),
      sub: `<span class="wh-delta ${momClass}">${escapeHtml(momText)}</span><span>下期预估：<strong>${escapeHtml(nextEstText)}</strong></span>`,
    },
    {
      alert: (k.storageFeeRatio.pct || 0) >= 8,
      href:link('storage-margin'),
      detail: '查看 GMV 占比与旺季利润 →',
      label: '仓储费占净销售额',
      tag: '核心效率',
      value: k.storageFeeRatio.display,
      sub: `<span>长期库存费占仓储费：<strong>${escapeHtml(k.storageFeeRatio.ltsfShareDisplay)}</strong></span><span>常规：${escapeHtml(formatByCurrencySummary(k.regularStorageFee))}</span>`,
    },
    {
      alert: k.agedRatioPct >= 35,
      href:link('inventory-age'),
      detail: '查看库龄分布与 SKU 明细 →',
      label: '期末可售库存 / 高库龄',
      tag: k.latestSnapshotDate || '待补',
      value: `${formatInt(k.endingUnits)} 件`,
      sub: `<span>181天+高库龄：<strong>${formatInt(k.agedUnits)} 件 (${k.agedRatioPct}%)</strong></span>`,
    },
    {
      alert: k.unassignedSalesUnits > 0,
      href:link('return-orders'),
      detail:'查看单号、退款及损益 →',
      label: '有效月销量 / 退货',
      tag: missingOrders ? '缺少订单覆盖' : partial ? coveredFrom + ' 起已覆盖' : s.period.isInProgress ? '进行中' : '完整月',
      value: missingOrders ? '待补' : `${formatInt(k.monthlySalesUnits)} 件`,
      sub: `<span>退货另列：<strong>${formatInt(k.returnUnits)} 件</strong></span>${
        k.unassignedSalesUnits > 0 ? `<span class="wh-delta wh-delta--neutral">仓库待归属 ${formatInt(k.unassignedSalesUnits)} 件</span>` : ''
      }`,
    },
    {
      href:link('fast-sellers'),
      detail:'查看畅销 SKU 补货优先级 →',
      alert:fast.rows.some(r=>r.priority==='P0'),
      label:'整体可售天数',
      tag:'近7 / 14天 · 畅销 SKU',
      value:shortest!=null?'最短 '+fastDays(shortest):fast.rows.length?'库存待核':fast.has7?'暂无达标 SKU':'订单覆盖不足',
      sub:'<span>'+fast.rows.length+' 个达标 SKU · P0 '+fast.rows.filter(r=>r.priority==='P0').length+' 个 · 截至 '+escapeHtml(fast.end)+'</span>',
    },
  ];

  document.getElementById('kpiGrid').innerHTML = cards
    .map(
      (c) => `
      <${c.href ? 'a href="' + escapeHtml(c.href) + '"' : 'div'} class="wh-kpi-card ${c.alert ? 'wh-kpi-card--alert' : ''}">
        <div class="wh-kpi-card__label">
          <span>${escapeHtml(c.label)}</span>
          <span class="wh-meta-pill">${escapeHtml(c.tag)}</span>
        </div>
        <div class="wh-kpi-card__value">${escapeHtml(c.value)}</div>
        <div class="wh-kpi-card__sub">${c.sub}</div>
        ${c.href ? '<span>'+ (c.detail || '查看 ASIN 与处理方案 →') +'</span>' : ''}
      </${c.href ? 'a' : 'div'}>`
    )
    .join('');

  const missingBar = document.getElementById('missingFieldsBar');
  if (s.missingFields.length > 0) {
    missingBar.hidden = false;
    const preview = s.missingFields
      .slice(0, 3)
      .map((m) => escapeHtml(m.message))
      .join('；');
    missingBar.innerHTML = `<strong>数据缺项提示 (${s.missingFields.length})：</strong>${preview}${s.missingFields.length > 3 ? '…' : ''}`;
  } else {
    missingBar.hidden = true;
  }
}

// ---------- Render: 3D Rotatable Warehouse Pillar Matrix (Pure Canvas 2D Projection) ----------

function project3D(x, y, z, yaw, pitch, cx, cy, scale) {
  // Rotate around Y (yaw)
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = x * cosY - z * sinY;
  const z1 = x * sinY + z * cosY;
  // Rotate around X (pitch)
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const y2 = y * cosP - z1 * sinP;
  const z2 = y * sinP + z1 * cosP;

  const perspective = 620 / (620 + z2 * 48);
  return {
    sx: cx + x1 * scale * perspective,
    sy: cy - y2 * scale * perspective,
    depth: z2,
  };
}

function shadeHexColor(hex, factor) {
  const clean = hex.replace('#', '');
  const r = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `rgb(${r}, ${g}, ${b})`;
}

function drawPolygon(ctx, pts, fillStyle, strokeStyle = null, lineWidth = 1) {
  ctx.beginPath();
  ctx.moveTo(pts[0].sx, pts[0].sy);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i].sx, pts[i].sy);
  }
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function render3DCanvas() {
  const canvas = document.getElementById('warehouse3dCanvas');
  if (!canvas || !state.summary) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(300, Math.floor(rect.width));
  const height = Math.max(320, Math.floor(rect.height));

  if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
    canvas.width = width * dpr;
    canvas.height = height * dpr;
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const blocks = state.summary.zoneBlocks || [];
  if (blocks.length === 0) {
    ctx.fillStyle = '#8ea7c7';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('当前筛选条件下暂无仓区库存快照', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const maxX = Math.max(...blocks.map((b) => b.gridX), 4);
  const maxZ = Math.max(...blocks.map((b) => b.gridZ), 1);
  const maxUnits = Math.max(...blocks.map((b) => b.units), 1);

  const spacing = 1.45;
  const centerX = (maxX * spacing) / 2;
  const centerZ = (maxZ * spacing) / 2;
  const scale = Math.min(width, height) * 0.115 * state.camera.zoom;
  const cx = width * 0.5;
  const cy = height * 0.64;

  // Draw base platform grid
  const pad = 0.9;
  const floorPts = [
    project3D(-centerX - pad, 0, -centerZ - pad, state.camera.yaw, state.camera.pitch, cx, cy, scale),
    project3D(centerX + pad, 0, -centerZ - pad, state.camera.yaw, state.camera.pitch, cx, cy, scale),
    project3D(centerX + pad, 0, centerZ + pad, state.camera.yaw, state.camera.pitch, cx, cy, scale),
    project3D(-centerX - pad, 0, centerZ + pad, state.camera.yaw, state.camera.pitch, cx, cy, scale),
  ];
  drawPolygon(ctx, floorPts, 'rgba(15, 34, 62, 0.55)', 'rgba(56, 189, 248, 0.25)', 1);

  // Subtle floor grid lines
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx <= maxX; gx += 1) {
    const xPos = gx * spacing - centerX;
    const p1 = project3D(xPos, 0, -centerZ - pad * 0.7, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    const p2 = project3D(xPos, 0, centerZ + pad * 0.7, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    ctx.beginPath();
    ctx.moveTo(p1.sx, p1.sy);
    ctx.lineTo(p2.sx, p2.sy);
    ctx.stroke();
  }
  for (let gz = 0; gz <= maxZ; gz += 1) {
    const zPos = gz * spacing - centerZ;
    const p1 = project3D(-centerX - pad * 0.7, 0, zPos, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    const p2 = project3D(centerX + pad * 0.7, 0, zPos, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    ctx.beginPath();
    ctx.moveTo(p1.sx, p1.sy);
    ctx.lineTo(p2.sx, p2.sy);
    ctx.stroke();
  }

  // Selected SKU highlight check
  const selectedSkuRow = state.selectedRowKey
    ? state.summary.skuRows.find((r) => r.rowKey === state.selectedRowKey)
    : null;

  // Build projected pillars sorted back-to-front (painter's algorithm)
  const drawList = blocks.map((blk) => {
    const wx = blk.gridX * spacing - centerX;
    const wz = blk.gridZ * spacing - centerZ;
    const heightUnits = blk.units > 0 ? Math.max(0.24, (blk.units / maxUnits) * 3.2) : 0.08;
    const centerProj = project3D(wx, heightUnits * 0.5, wz, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    return { blk, wx, wz, h: heightUnits, depth: centerProj.depth };
  });

  drawList.sort((a, b) => b.depth - a.depth);
  const projectedHitTargets = [];
  const half = 0.42;

  for (const item of drawList) {
    const { blk, wx, wz, h } = item;
    const isSelected =
      state.selectedBlockId === blk.blockId ||
      (selectedSkuRow && selectedSkuRow.warehouseId === blk.warehouseId && (selectedSkuRow.ageCounts?.[blk.ageBucket] || 0) > 0);
    const isHover = state.camera.hoverBlockId === blk.blockId;
    const isDimmed =
      (state.selectedBlockId && state.selectedBlockId !== blk.blockId) ||
      (selectedSkuRow && !isSelected);

    const baseCorners = [
      project3D(wx - half, 0, wz - half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx + half, 0, wz - half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx + half, 0, wz + half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx - half, 0, wz + half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
    ];
    const topCorners = [
      project3D(wx - half, h, wz - half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx + half, h, wz - half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx + half, h, wz + half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
      project3D(wx - half, h, wz + half, state.camera.yaw, state.camera.pitch, cx, cy, scale),
    ];

    const alpha = isDimmed ? 0.28 : blk.units === 0 ? 0.22 : 0.94;
    ctx.globalAlpha = alpha;

    // 4 vertical side faces sorted by avg depth
    const sides = [
      { pts: [baseCorners[0], baseCorners[1], topCorners[1], topCorners[0]], shade: 0.72 },
      { pts: [baseCorners[1], baseCorners[2], topCorners[2], topCorners[1]], shade: 0.56 },
      { pts: [baseCorners[2], baseCorners[3], topCorners[3], topCorners[2]], shade: 0.82 },
      { pts: [baseCorners[3], baseCorners[0], topCorners[0], topCorners[3]], shade: 0.64 },
    ];
    sides.sort((s1, s2) => {
      const d1 = (s1.pts[0].depth + s1.pts[1].depth) / 2;
      const d2 = (s2.pts[0].depth + s2.pts[1].depth) / 2;
      return d2 - d1;
    });

    const stroke = isSelected ? '#ffffff' : isHover ? '#e0f2fe' : 'rgba(5, 12, 24, 0.55)';
    const strokeW = isSelected ? 2 : isHover ? 1.5 : 0.8;

    for (const side of sides.slice(2)) {
      drawPolygon(ctx, side.pts, shadeHexColor(blk.color, side.shade), stroke, strokeW);
    }
    // Top cap
    drawPolygon(ctx, topCorners, shadeHexColor(blk.color, isSelected || isHover ? 1.18 : 1.0), stroke, strokeW);

    // Value label above taller or selected pillars
    if (blk.units > 0 && (isSelected || isHover || blk.isAged)) {
      const labelPos = project3D(wx, h + 0.24, wz, state.camera.yaw, state.camera.pitch, cx, cy, scale);
      ctx.globalAlpha = isDimmed ? 0.35 : 1;
      ctx.fillStyle = isSelected ? '#ffffff' : '#e0f2fe';
      ctx.font = '600 11px JetBrains Mono, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(blk.units), labelPos.sx, labelPos.sy);
    }

    ctx.globalAlpha = 1;

    // Store screen bounding box for fast hit testing
    const allPts = [...baseCorners, ...topCorners];
    const minSx = Math.min(...allPts.map((p) => p.sx));
    const maxSx = Math.max(...allPts.map((p) => p.sx));
    const minSy = Math.min(...allPts.map((p) => p.sy));
    const maxSy = Math.max(...allPts.map((p) => p.sy));
    projectedHitTargets.push({ blk, minSx, maxSx, minSy, maxSy, depth: item.depth });
  }

  // Axis labels: Warehouse rows & Age bucket columns
  ctx.font = '600 11px sans-serif';
  ctx.fillStyle = '#94a3b8';
  const seenWh = new Map();
  for (const blk of blocks) {
    if (!seenWh.has(blk.gridZ)) seenWh.set(blk.gridZ, blk.warehouseId);
  }
  for (const [gz, whId] of seenWh.entries()) {
    const pos = project3D(-centerX - pad * 0.95, 0, gz * spacing - centerZ, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    ctx.textAlign = 'right';
    ctx.fillText(whId, pos.sx, pos.sy + 4);
  }
  AGE_BUCKETS.forEach((b, gx) => {
    const pos = project3D(gx * spacing - centerX, 0, centerZ + pad * 1.15, state.camera.yaw, state.camera.pitch, cx, cy, scale);
    ctx.textAlign = 'center';
    ctx.fillStyle = AGE_BUCKET_META[b].color;
    ctx.fillText(AGE_BUCKET_META[b].shortLabel, pos.sx, pos.sy + 12);
  });

  state.camera.projectedBlocks = projectedHitTargets.reverse(); // Front-most first for hit test
  ctx.restore();
}

function renderLegend() {
  const el = document.getElementById('ageLegend');
  el.innerHTML = AGE_BUCKETS.map((b) => {
    const meta = AGE_BUCKET_META[b];
    const selected = state.filters.ageBucket === b;
    return `
      <button type="button" class="wh-legend__item ${selected ? 'is-selected' : ''}" data-age-bucket="${escapeHtml(b)}">
        <span class="wh-legend__swatch" style="background:${meta.color}"></span>
        <span>${escapeHtml(meta.label)}</span>
      </button>`;
  }).join('');
}

// ---------- Render: 2D Precision Annotation Panel ----------

function renderPrecisionSidebar() {
  const panel = document.getElementById('precisionSidebar');
  const s = state.summary;

  if (state.selectedBlockId) {
    const blk = s.zoneBlocks.find((b) => b.blockId === state.selectedBlockId);
    if (blk) {
      const share = s.kpis.endingUnits > 0 ? ((blk.units / s.kpis.endingUnits) * 100).toFixed(1) : '0.0';
      panel.innerHTML = `
        <h3 class="wh-precision-title">选中仓区精确标注</h3>
        <div class="wh-bar-row__meta"><span>仓库</span><strong class="wh-bar-row__num">${escapeHtml(blk.warehouseName)}</strong></div>
        <div class="wh-bar-row__meta"><span>库龄段</span><strong class="wh-bar-row__num" style="color:${blk.color}">${escapeHtml(blk.ageLabel)}</strong></div>
        <div class="wh-bar-row__meta"><span>可售件数</span><strong class="wh-bar-row__num">${formatInt(blk.units)} 件 (${share}%)</strong></div>
        <div class="wh-bar-row__meta"><span>涉及 SKU</span><strong class="wh-bar-row__num">${blk.skuCount} 个</strong></div>
        <div class="wh-bar-row__meta"><span>长期库存费</span><strong class="wh-bar-row__num">${escapeHtml(formatByCurrencySummary(blk.longTermFee))}</strong></div>
        <hr style="border:0;border-top:1px solid rgba(56,189,248,0.16);width:100%;margin:4px 0" />
        <div class="wh-card__desc">该柱体主要 SKU：</div>
        <div class="wh-precision-list">
          ${
            blk.topSkus.length > 0
              ? blk.topSkus
                  .map(
                    (ts) => `
                <div class="wh-bar-row__meta">
                  <span>${escapeHtml(ts.sku)}</span>
                  <span class="wh-bar-row__num">${formatInt(ts.qty)} 件</span>
                </div>`
                  )
                  .join('')
              : '<span class="wh-card__desc">该区段无库存</span>'
          }
        </div>`;
      return;
    }
  }

  const maxAgeUnits = Math.max(...s.ageDistribution.map((a) => a.units), 1);
  panel.innerHTML = `
    <h3 class="wh-precision-title">2D 库龄与费用精确分布</h3>
    <div class="wh-precision-list">
      ${s.ageDistribution
        .map((a) => {
          const widthPct = Math.round((a.units / maxAgeUnits) * 100);
          const feeText = a.isAged ? formatByCurrencySummary(a.longTermFee) : '无长期费';
          return `
            <div class="wh-bar-row">
              <div class="wh-bar-row__meta">
                <span>${escapeHtml(a.label)}</span>
                <span class="wh-bar-row__num">${formatInt(a.units)} 件 (${a.unitSharePct}%)</span>
              </div>
              <div class="wh-bar-track">
                <div class="wh-bar-fill" style="width:${widthPct}%;background:${a.color}"></div>
              </div>
              <div class="wh-bar-row__meta" style="color:#8ea7c7;font-size:11px">
                <span>长期库存费</span>
                <span class="wh-bar-row__num">${escapeHtml(feeText)}</span>
              </div>
            </div>`;
        })
        .join('')}
    </div>
    <hr style="border:0;border-top:1px solid rgba(56,189,248,0.16);width:100%;margin:4px 0" />
    <div class="wh-card__desc">分币种仓储费汇总</div>
    <div class="wh-bar-row__meta"><span>常规仓储费</span><span class="wh-bar-row__num">${escapeHtml(formatByCurrencySummary(s.kpis.regularStorageFee))}</span></div>
    <div class="wh-bar-row__meta"><span>长期库存费</span><span class="wh-bar-row__num">${escapeHtml(formatByCurrencySummary(s.kpis.longTermStorageFee))}</span></div>`;
}

// ---------- Render: Right Ranked LTSF List & Linked Dual-Axis SVG Chart ----------

function renderRankingList() {
  const rows = getFilteredSkuRows();
  const listEl = document.getElementById('ltsfRankingList');
  document.getElementById('rankingCountBadge').textContent = `${rows.length} 项`;

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="wh-card__desc" style="padding:14px;text-align:center">当前筛选或聚焦范围内无商品记录。</div>`;
    return;
  }

  listEl.innerHTML = rows
    .slice(0, 20)
    .map((r) => {
      const selected = state.selectedRowKey === r.rowKey;
      const momText = r.ltsfMomPct === null ? '上期 0' : `${r.ltsfMomPct > 0 ? '+' : ''}${r.ltsfMomPct}%`;
      const nextEst =
        r.nextPeriodLtsfEstimate.status === 'ok'
          ? formatMoney(r.nextPeriodLtsfEstimate.amount, r.nextPeriodLtsfEstimate.currency)
          : '待补';
      const dosWarn = r.daysOfSupply.status === 'no_sales_30d' ? 'color:#fca5a5;font-weight:600' : '';
      return `
        <button type="button" class="wh-rank-item ${selected ? 'is-selected' : ''}" data-row-key="${escapeHtml(r.rowKey)}" role="listitem">
          <div class="wh-rank-item__top">
            <span class="wh-rank-item__sku">${escapeHtml(r.sku)} <span style="font-weight:400;color:#8ea7c7">· ${escapeHtml(r.warehouseId)}</span></span>
            <span class="wh-rank-item__fee">${escapeHtml(formatMoney(r.longTermStorageFee, r.currency))}</span>
          </div>
          <div class="wh-rank-item__meta">
            <span>${escapeHtml(r.title)}</span>
          </div>
          <div class="wh-rank-item__meta">
            <span>环比 ${escapeHtml(momText)}</span>
            <span>下期预估 ${escapeHtml(nextEst)}</span>
            <span style="${dosWarn}">可售：${escapeHtml(r.daysOfSupply.display)}</span>
            <span>181天+：${formatInt(r.agedUnits)} 件</span>
          </div>
        </button>`;
    })
    .join('');
}

function renderLinkedTrendChart() {
  const container = document.getElementById('linkedTrendChart');
  const scopeBadge = document.getElementById('linkedTrendScopeBadge');

  let trend = state.summary.monthlyTrend || [];
  let scopeLabel = '当前筛选全量';

  if (state.selectedRowKey) {
    const [rSid, rWhId, rSku] = state.selectedRowKey.split('|');
    const focused = summarizeWarehouse(state.facts, {
      month: state.filters.month,
      sid: rSid,
      warehouseId: rWhId,
      sku: rSku,
      ageBucket: state.filters.ageBucket,
    });
    trend = focused.monthlyTrend || [];
    scopeLabel = `${rSku} · ${rWhId}`;
  } else if (state.selectedBlockId) {
    const [whId, bucket] = state.selectedBlockId.split('::');
    scopeLabel = `${whId} · ${AGE_BUCKET_META[bucket]?.label || bucket}`;
  }

  scopeBadge.textContent = scopeLabel;

  if (trend.length === 0) {
    container.innerHTML = '<div class="wh-card__desc" style="padding:18px;text-align:center">暂无月度趋势数据</div>';
    return;
  }

  const W = 500;
  const H = 225;
  const padL = 48;
  const padR = 46;
  const padT = 26;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxFee = Math.max(...trend.map((t) => Number(t.totalStorageFee || 0)), 1);
  const maxSales = Math.max(...trend.map((t) => Number(t.monthlySalesUnits || 0)), 1);
  const stepX = plotW / Math.max(trend.length, 1);
  const barW = Math.min(34, stepX * 0.48);

  const linePts = [];
  const barsSvg = trend
    .map((t, idx) => {
      const cx = padL + idx * stepX + stepX / 2;
      const regH = (Number(t.regularStorageFee || 0) / maxFee) * plotH;
      const ltsfH = (Number(t.longTermStorageFee || 0) / maxFee) * plotH;
      const yReg = padT + plotH - regH;
      const yLtsf = yReg - ltsfH;

      const salesY = padT + plotH - (Number(t.monthlySalesUnits || 0) / maxSales) * plotH;
      linePts.push({ x: cx, y: salesY, sales: t.monthlySalesUnits, month: t.month });

      const isActiveMonth = t.month === state.summary.period.month;
      return `
        <g>
          ${
            isActiveMonth
              ? `<rect x="${cx - barW * 0.72}" y="${padT}" width="${barW * 1.44}" height="${plotH}" rx="4" fill="rgba(56,189,248,0.1)" />`
              : ''
          }
          <rect x="${cx - barW / 2}" y="${yReg}" width="${barW}" height="${Math.max(0, regH)}" fill="#38bdf8" rx="2">
            <title>${escapeHtml(t.month)} 常规仓储费: ${escapeHtml(formatMoney(t.regularStorageFee, t.currency))}</title>
          </rect>
          <rect x="${cx - barW / 2}" y="${yLtsf}" width="${barW}" height="${Math.max(0, ltsfH)}" fill="#fb7185" rx="2">
            <title>${escapeHtml(t.month)} 长期库存费: ${escapeHtml(formatMoney(t.longTermStorageFee, t.currency))}</title>
          </rect>
          <text x="${cx}" y="${H - 12}" text-anchor="middle" fill="${isActiveMonth ? '#e0f2fe' : '#8ea7c7'}" font-size="11" font-family="JetBrains Mono, monospace">
            ${escapeHtml(t.month.slice(2))}${t.isInProgress ? '*' : ''}
          </text>
        </g>`;
    })
    .join('');

  const polyline = linePts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const dotsSvg = linePts
    .map(
      (p) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="#050c18" stroke="#22d3ee" stroke-width="2">
        <title>${escapeHtml(p.month)} 月销量: ${formatInt(p.sales)} 件</title>
      </circle>
      <text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" fill="#67e8f9" font-size="10" font-family="JetBrains Mono, monospace">${p.sales}</text>`
    )
    .join('');

  const ccy = trend[0]?.currency || state.summary.primaryCurrency;
  container.innerHTML = `
    <svg class="wh-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="月销量折线与仓储费结构柱图">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="rgba(148,163,184,0.28)" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(148,163,184,0.28)" />
      <text x="${padL - 6}" y="${padT + 6}" text-anchor="end" fill="#8ea7c7" font-size="10">${escapeHtml(ccy)} ${Math.round(maxFee)}</text>
      <text x="${W - padR + 6}" y="${padT + 6}" text-anchor="start" fill="#22d3ee" font-size="10">${formatInt(maxSales)}件</text>
      ${barsSvg}
      <polyline fill="none" stroke="#22d3ee" stroke-width="2.2" points="${polyline}" />
      ${dotsSvg}
      <g transform="translate(${padL}, 12)" font-size="10" fill="#cbd5e1">
        <rect x="0" y="-8" width="9" height="9" fill="#38bdf8" rx="2" /><text x="13" y="0">常规仓储费</text>
        <rect x="80" y="-8" width="9" height="9" fill="#fb7185" rx="2" /><text x="93" y="0">长期库存费</text>
        <line x1="162" y1="-4" x2="176" y2="-4" stroke="#22d3ee" stroke-width="2.2" /><text x="181" y="0">月销量(件)</text>
      </g>
    </svg>`;
}

// ---------- Render: Accessible Table View ----------

function renderTableView() {
  const tbody = document.getElementById('warehouseTableBody');
  const rows = getFilteredSkuRows().slice();

  rows.sort((a, b) => {
    switch (state.tableSort) {
      case 'next_ltsf_desc':
        return (b.nextLtsfBaseAmount ?? -1) - (a.nextLtsfBaseAmount ?? -1);
      case 'aged_desc':
        return b.agedUnits - a.agedUnits;
      case 'dos_desc':
        return (b.daysOfSupply.days ?? -1) - (a.daysOfSupply.days ?? -1);
      case 'sales_desc':
        return b.monthlySalesUnits - a.monthlySalesUnits;
      default:
        return (b.ltsfBaseAmount ?? -1) - (a.ltsfBaseAmount ?? -1);
    }
  });

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:#8ea7c7;padding:20px">暂无符合筛选条件的数据</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const link = safeUrl(r.url);
      const skuHtml = link
        ? `<a class="wh-ext-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.sku)}</a>`
        : escapeHtml(r.sku);
      const mom = r.ltsfMomPct === null ? '--' : `${r.ltsfMomPct > 0 ? '+' : ''}${r.ltsfMomPct}%`;
      const nextStr =
        r.nextPeriodLtsfEstimate.status === 'ok'
          ? `${formatMoney(r.nextPeriodLtsfEstimate.amount, r.nextPeriodLtsfEstimate.currency)}`
          : `待补 (${r.nextPeriodLtsfEstimate.missingFields.join(', ')})`;
      return `
        <tr>
          <td>
            <div>${escapeHtml(r.storeName)}</div>
            <div style="font-size:11px;color:#8ea7c7">${escapeHtml(r.warehouseName)} · ${escapeHtml(r.site)}</div>
          </td>
          <td>
            <div style="font-family:var(--wh-font-num);font-weight:600">${skuHtml}</div>
            <div style="font-size:11px;color:#8ea7c7">${escapeHtml(r.asin || '--')} · ${escapeHtml(r.title)}</div>
          </td>
          <td class="num">${formatInt(r.availableUnits)}</td>
          <td class="num">${formatInt(r.agedUnits)} (${r.agedRatioPct}%)</td>
          <td class="num">${formatInt(r.monthlySalesUnits)} / ${formatInt(r.returnUnits)}</td>
          <td class="num">${escapeHtml(r.daysOfSupply.display)}</td>
          <td class="num">${escapeHtml(formatMoney(r.regularStorageFee, r.currency))}</td>
          <td class="num">${escapeHtml(formatMoney(r.longTermStorageFee, r.currency))} <span style="color:#8ea7c7">(${escapeHtml(mom)})</span></td>
          <td class="num">${escapeHtml(r.storageFeeRatio.display)}</td>
          <td class="num">${escapeHtml(nextStr)}</td>
        </tr>`;
    })
    .join('');
}

// ---------- Render: AI Analysis, Feedback Loop & Strategy Replay ----------

function updateAiBudgetPreview() {
  const activeStrategy = state.strategyRegistry.getActive();
  const payload = buildWarehouseAiPayload(state.summary, { strategy: activeStrategy });
  document.getElementById('aiStrategyBadge').textContent = `策略：${activeStrategy.versionId}`;
  document.getElementById('aiBudgetTelemetry').textContent = `输入 ${payload.charCount} / ${payload.maxChars} 字符 · 样本 ${payload.sampleCount}/${payload.totalCount} · 覆盖 ${payload.coveragePct}% 长期费`;
}

function getOrCreateFeedbackRecord(rec) {
  const key = `${state.summary.snapshotId}:${rec.id}`;
  let existing = state.feedbackRecords.find((f) => `${f.snapshotId}:${f.recommendationId}` === key);
  if (!existing) {
    existing = createFeedbackRecord(rec, state.summary, {
      strategyVersion: state.strategyRegistry.getActive().versionId,
    });
    state.feedbackRecords.push(existing);
    saveJsonStorage(STORAGE_KEYS.feedback, state.feedbackRecords);
  }
  return existing;
}

function renderAiSection() {
  updateAiBudgetPreview();
  const listEl = document.getElementById('aiRecommendationsList');
  const noticeEl = document.getElementById('aiStatusNotice');
  const rawPre = document.getElementById('aiRawResponsePre');

  if (!state.aiResult) {
    listEl.innerHTML = '';
    renderStrategyVersions();
    return;
  }

  const res = state.aiResult;
  const vs = res.verificationSummary;
  if (res.status === 'ok') {
    noticeEl.textContent = `模型 ${res.model} 已完成诊断：共 ${vs.totalItems} 条建议，已核验 ${vs.verifiedCount} 条，待核验 ${vs.pendingVerificationCount} 条（引用错误率 ${(vs.citationErrorRate * 100).toFixed(1)}%）。`;
  } else {
    noticeEl.textContent = `${res.error || '模型暂不可用'}（确定性基线已核验 ${vs.verifiedCount}/${vs.totalItems} 条）。`;
  }

  rawPre.textContent = JSON.stringify(
    {
      snapshotId: res.snapshotId,
      model: res.model,
      status: res.status,
      payloadMeta: res.payloadMeta,
      rawText: res.rawText || '(无原始模型文本，当前为确定性基线输出)',
    },
    null,
    2
  );

  listEl.innerHTML = res.recommendations
    .map((rec) => {
      const fb = getOrCreateFeedbackRecord(rec);
      const isPending = rec.verificationStatus !== 'verified';
      const scopeStr = [rec.scope?.sid, rec.scope?.warehouseId, rec.scope?.sku].filter(Boolean).join(' · ') || '范围未指定';

      const citationsHtml = (rec.resolvedCitations || [])
        .map(
          (c) =>
            `<span class="wh-citation-chip" title="${escapeHtml(c.label)}">${escapeHtml(c.metricId)} = ${escapeHtml(c.display ?? c.snapshotValue ?? '待补')}</span>`
        )
        .join('');

      const issuesHtml =
        rec.verificationIssues.length > 0
          ? `<ul class="wh-rec-issues">${rec.verificationIssues.map((iss) => `<li>${escapeHtml(iss)}</li>`).join('')}</ul>`
          : '';

      const confoundersHtml = CONFOUNDER_OPTIONS.map((c) => {
        const checked = (fb.confounders || []).includes(c.code) ? 'checked' : '';
        return `<label><input type="checkbox" data-fb-confounder="${escapeHtml(fb.recordId)}" value="${escapeHtml(c.code)}" ${checked} /> ${escapeHtml(c.label)}</label>`;
      }).join('');

      const outcomeHtml = fb.outcome
        ? `<div class="wh-outcome-banner ${fb.outcome.status === 'adverse_stockout' || fb.outcome.status === 'missed' ? 'wh-outcome-banner--warn' : ''}">
             <strong>复盘结论：${escapeHtml(fb.outcome.label)}</strong> — ${escapeHtml(fb.outcome.note)}
           </div>`
        : '';

      return `
        <article class="wh-rec-card ${isPending ? 'wh-rec-card--pending' : ''}">
          <div class="wh-rec-card__head">
            <span class="wh-rec-card__scope">${escapeHtml(rec.id)} · ${escapeHtml(scopeStr)}</span>
            <span class="wh-badge ${isPending ? 'wh-badge--pending' : 'wh-badge--verified'}">${escapeHtml(rec.verificationLabel)}</span>
          </div>
          <p class="wh-rec-card__text"><span class="wh-rec-card__label">判断：</span>${escapeHtml(rec.judgment)}</p>
          <div class="wh-citation-row">${citationsHtml || '<span class="wh-card__desc">无有效指标引用</span>'}</div>
          <p class="wh-rec-card__text"><span class="wh-rec-card__label">建议动作：</span>${escapeHtml(rec.action)}</p>
          <p class="wh-rec-card__text"><span class="wh-rec-card__label">预期效果：</span>${escapeHtml(rec.expectedEffect?.summary || '未填写')} · <span class="wh-rec-card__label">复盘日：</span>${escapeHtml(rec.reviewDate || '--')}</p>
          <p class="wh-rec-card__text" style="color:#8ea7c7"><span class="wh-rec-card__label">不确定性：</span>${escapeHtml(rec.uncertainty)}</p>
          ${issuesHtml}

          <div class="wh-feedback-box">
            <div class="wh-feedback-row">
              <input class="wh-input" type="text" placeholder="负责人" value="${escapeHtml(fb.owner)}" data-fb-owner="${escapeHtml(fb.recordId)}" />
              <input class="wh-input" type="text" placeholder="采纳/拒绝理由" value="${escapeHtml(fb.decisionReason)}" data-fb-reason="${escapeHtml(fb.recordId)}" />
            </div>
            <div class="wh-confounders">${confoundersHtml}</div>
            <div class="wh-feedback-row">
              <button type="button" class="wh-btn wh-btn--sm" data-fb-action="executed" data-fb-id="${escapeHtml(fb.recordId)}">
                ${fb.decision === 'executed' ? '✓ 已执行' : '标记已执行'}
              </button>
              <button type="button" class="wh-btn wh-btn--sm wh-btn--ghost" data-fb-action="rejected" data-fb-id="${escapeHtml(fb.recordId)}">
                ${fb.decision === 'rejected' ? '✗ 已拒绝' : '拒绝建议'}
              </button>
              <button type="button" class="wh-btn wh-btn--sm wh-btn--ghost" data-fb-review="${escapeHtml(fb.recordId)}">
                按账期复盘
              </button>
            </div>
            ${outcomeHtml}
          </div>
        </article>`;
    })
    .join('');

  renderStrategyVersions();
}

function renderStrategyVersions() {
  const container = document.getElementById('strategyVersionList');
  const versions = state.strategyRegistry.list();
  container.innerHTML = versions
    .map(
      (v) => `
      <div class="wh-version-pill ${v.status === 'active' ? 'is-active' : ''}">
        <strong>${escapeHtml(v.versionId)}</strong>
        <span>${v.status === 'active' ? '当前启用' : '历史版本'}</span>
        <span style="color:#8ea7c7">${escapeHtml(v.confirmedBy || '--')}</span>
        ${
          v.status !== 'active'
            ? `<button type="button" class="wh-btn wh-btn--sm wh-btn--ghost" data-rollback-version="${escapeHtml(v.versionId)}">回退至此版本</button>`
            : ''
        }
      </div>`
    )
    .join('');
}

function renderReplayPanel() {
  const panel = document.getElementById('replayResultPanel');
  if (!state.pendingProposal || !state.pendingReplay) {
    panel.hidden = true;
    return;
  }
  const p = state.pendingProposal;
  const r = state.pendingReplay;
  panel.hidden = false;
  panel.innerHTML = `
    <div class="wh-bar-row__meta">
      <strong>候选版本：${escapeHtml(p.versionId)}（基于 ${escapeHtml(p.parentVersionId)}）</strong>
      <span class="wh-badge ${r.passed ? 'wh-badge--verified' : 'wh-badge--danger'}">${r.passed ? '回放通过（待负责人确认）' : '回放未通过'}</span>
    </div>
    <p class="wh-card__desc" style="margin:0">${escapeHtml(p.changeNote)} · 留出历史月份：${escapeHtml(r.holdoutMonths.join(', ') || '无')}</p>
    <div class="wh-table-wrap">
      <table class="wh-table">
        <thead>
          <tr>
            <th>评估指标</th>
            <th class="num">当前版本 (${escapeHtml(r.current.versionId)})</th>
            <th class="num">候选版本 (${escapeHtml(r.candidate.versionId)})</th>
            <th class="num">差异</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>数字引用错误率（越低越好）</td>
            <td class="num">${(r.current.citationErrorRate * 100).toFixed(2)}%</td>
            <td class="num">${(r.candidate.citationErrorRate * 100).toFixed(2)}%</td>
            <td class="num">${(r.delta.citationErrorRate * 100).toFixed(2)}%</td>
          </tr>
          <tr>
            <td>费用预测误差（越低越好）</td>
            <td class="num">${(r.current.predictionError * 100).toFixed(2)}%</td>
            <td class="num">${(r.candidate.predictionError * 100).toFixed(2)}%</td>
            <td class="num">${(r.delta.predictionError * 100).toFixed(2)}%</td>
          </tr>
          <tr>
            <td>可执行建议比例（越高越好）</td>
            <td class="num">${(r.current.actionableRate * 100).toFixed(1)}%</td>
            <td class="num">${(r.candidate.actionableRate * 100).toFixed(1)}%</td>
            <td class="num">${(r.delta.actionableRate * 100).toFixed(1)}%</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="wh-feedback-row">
      <input id="strategyOwnerInput" class="wh-input" type="text" placeholder="输入确认负责人姓名（必填）" />
      <button type="button" class="wh-btn wh-btn--sm wh-btn--accent" id="btnConfirmActivateStrategy" ${r.passed ? '' : 'disabled'}>确认启用新版本</button>
    </div>`;
}

// ---------- Animation Loop & 3D Interactions ----------

function startOrbitLoop() {
  if (state.camera.rafId) cancelAnimationFrame(state.camera.rafId);
  const tick = () => {
    if (!state.animationPaused && !state.reduceMotion && !state.camera.dragging && !state.tableView) {
      state.camera.yaw += 0.0022;
      render3DCanvas();
    }
    state.camera.rafId = requestAnimationFrame(tick);
  };
  state.camera.rafId = requestAnimationFrame(tick);
}

function hitTestBlock(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  for (const item of state.camera.projectedBlocks) {
    if (x >= item.minSx && x <= item.maxSx && y >= item.minSy && y <= item.maxSy) {
      return { blk: item.blk, localX: x, localY: y };
    }
  }
  return null;
}

function renderAll() {
  recomputeSummary();
  populateFilterOptions();
  renderTopStatus();
  renderKpis();
  renderLegend();
  render3DCanvas();
  renderPrecisionSidebar();
  renderRankingList();
  renderLinkedTrendChart();
  renderTableView();
  renderAiSection();
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

// ---------- Event Binding ----------

function bindEvents() {
  // Filters
  document.getElementById('filterMonth').addEventListener('change', (e) => {
    state.filters.month = e.target.value;
    state.selectedBlockId = null;
    state.selectedRowKey = null;
    renderAll();
  });
  document.getElementById('filterStore').addEventListener('change', (e) => {
    state.filters.sid = e.target.value;
    state.selectedBlockId = null;
    state.selectedRowKey = null;
    renderAll();
  });
  document.getElementById('filterWarehouse').addEventListener('change', (e) => {
    state.filters.warehouseId = e.target.value;
    state.selectedBlockId = null;
    state.selectedRowKey = null;
    renderAll();
  });
  document.getElementById('filterAgeBucket').addEventListener('change', (e) => {
    state.filters.ageBucket = e.target.value;
    state.selectedBlockId=null;state.selectedRowKey=null;
    renderAll();
  });
  document.getElementById('filterSku').addEventListener('input', (e) => {
    state.filters.skuQuery = e.target.value;
    state.selectedRowKey=null;
    renderAll();
  });
  document.getElementById('btnResetFilters').addEventListener('click', () => {
    state.filters = { month: null, sid: 'ALL', warehouseId: 'ALL', ageBucket: 'ALL', skuQuery: '' };
    state.selectedBlockId = null;
    state.selectedRowKey = null;
    renderAll();
  });
  document.getElementById('btnClearSelection').addEventListener('click', () => {
    state.selectedBlockId = null;
    state.selectedRowKey = null;
    renderAll();
  });

  // View & Accessibility Controls
  const btnPause = document.getElementById('btnPauseAnim');
  btnPause.addEventListener('click', () => {
    state.animationPaused = !state.animationPaused;
    btnPause.setAttribute('aria-pressed', String(state.animationPaused));
    btnPause.textContent = state.animationPaused ? '恢复动画' : '暂停动画';
  });

  const btnReduce = document.getElementById('btnReduceMotion');
  btnReduce.setAttribute('aria-pressed', String(state.reduceMotion));
  if (state.reduceMotion) document.body.classList.add('reduce-motion');
  btnReduce.addEventListener('click', () => {
    state.reduceMotion = !state.reduceMotion;
    btnReduce.setAttribute('aria-pressed', String(state.reduceMotion));
    document.body.classList.toggle('reduce-motion', state.reduceMotion);
  });

  const btnTable = document.getElementById('btnToggleTableView');
  btnTable.addEventListener('click', () => {
    state.tableView = !state.tableView;
    btnTable.setAttribute('aria-pressed', String(state.tableView));
    btnTable.textContent = state.tableView ? '返回大屏视图' : '表格视图';
    document.getElementById('dashboardView').hidden = state.tableView;
    document.getElementById('tableView').hidden = !state.tableView;
    if (!state.tableView) render3DCanvas();
  });

  document.getElementById('tableSortSelect').addEventListener('change', (e) => {
    state.tableSort = e.target.value;
    renderTableView();
  });

  document.getElementById('btnFullscreen').addEventListener('click', toggleFullscreen);
  document.getElementById('btnFullscreenNav')?.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const isFs = Boolean(document.fullscreenElement);
    const btn = document.getElementById('btnFullscreen');
    btn.setAttribute('aria-pressed', String(isFs));
    btn.textContent = isFs ? '退出全屏 (Esc)' : '全屏大屏';
    render3DCanvas();
  });

  // 3D Canvas Controls
  document.getElementById('btnRotateLeft').addEventListener('click', () => {
    state.camera.yaw -= 0.25;
    render3DCanvas();
  });
  document.getElementById('btnRotateRight').addEventListener('click', () => {
    state.camera.yaw += 0.25;
    render3DCanvas();
  });
  document.getElementById('btnResetCamera').addEventListener('click', () => {
    state.camera.yaw = -0.58;
    state.camera.pitch = 0.46;
    state.camera.zoom = 1.0;
    render3DCanvas();
  });

  const canvas = document.getElementById('warehouse3dCanvas');
  const tooltip = document.getElementById('canvasTooltip');
  let dragDistance = 0;

  canvas.addEventListener('pointerdown', (e) => {
    state.camera.dragging = true;
    state.camera.lastX = e.clientX;
    state.camera.lastY = e.clientY;
    dragDistance = 0;
    canvas.setPointerCapture?.(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.camera.dragging) {
      const dx = e.clientX - state.camera.lastX;
      const dy = e.clientY - state.camera.lastY;
      dragDistance += Math.hypot(dx, dy);
      state.camera.yaw += dx * 0.008;
      state.camera.pitch = Math.max(0.18, Math.min(1.1, state.camera.pitch + dy * 0.006));
      state.camera.lastX = e.clientX;
      state.camera.lastY = e.clientY;
      tooltip.hidden = true;
      render3DCanvas();
      return;
    }

    const hit = hitTestBlock(canvas, e.clientX, e.clientY);
    const nextHover = hit ? hit.blk.blockId : null;
    if (nextHover !== state.camera.hoverBlockId) {
      state.camera.hoverBlockId = nextHover;
      render3DCanvas();
    }
    if (hit) {
      tooltip.hidden = false;
      tooltip.style.left = `${Math.min(canvas.clientWidth - 220, Math.max(8, hit.localX + 12))}px`;
      tooltip.style.top = `${Math.max(8, hit.localY - 16)}px`;
      tooltip.innerHTML = `
        <strong>${escapeHtml(hit.blk.warehouseName)}</strong><br/>
        库龄：${escapeHtml(hit.blk.ageLabel)} · 可售 ${formatInt(hit.blk.units)} 件<br/>
        长期库存费：${escapeHtml(formatByCurrencySummary(hit.blk.longTermFee))}`;
    } else {
      tooltip.hidden = true;
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    state.camera.dragging = false;
    if (dragDistance < 6) {
      const hit = hitTestBlock(canvas, e.clientX, e.clientY);
      if (hit) {
        state.selectedRowKey = null;
        state.selectedBlockId = state.selectedBlockId === hit.blk.blockId ? null : hit.blk.blockId;
        document.getElementById('canvasA11yStatus').textContent = `已选中 ${hit.blk.warehouseName} ${hit.blk.ageLabel}，可售 ${hit.blk.units} 件`;
        renderAll();
      }
    }
  });

  canvas.addEventListener('pointerleave', () => {
    state.camera.dragging = false;
    state.camera.hoverBlockId = null;
    tooltip.hidden = true;
    render3DCanvas();
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.92 : 1.08;
      state.camera.zoom = Math.max(0.68, Math.min(1.55, state.camera.zoom * factor));
      render3DCanvas();
    },
    { passive: false }
  );

  // Legend click -> filter age bucket
  document.getElementById('ageLegend').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-age-bucket]');
    if (!btn) return;
    const b = btn.getAttribute('data-age-bucket');
    state.filters.ageBucket = state.filters.ageBucket === b ? 'ALL' : b;
    renderAll();
  });

  // Ranking item click -> highlight 3D + update trend
  document.getElementById('ltsfRankingList').addEventListener('click', (e) => {
    const item = e.target.closest('[data-row-key]');
    if (!item) return;
    const key = item.getAttribute('data-row-key');
    state.selectedBlockId = null;
    state.selectedRowKey = state.selectedRowKey === key ? null : key;
    renderAll();
  });

  // AI Run Button
  document.getElementById('btnRunAiAnalysis').addEventListener('click', async () => {
    const btn = document.getElementById('btnRunAiAnalysis');
    btn.disabled = true;
    btn.textContent = '分析与核验中…';
    try {
      const activeStrategy = state.strategyRegistry.getActive();
      const result = await requestWarehouseAiAnalysis(state.summary, {
        strategy: activeStrategy,
      });
      saveJsonStorage('wh.analysis.' + result.snapshotId, result);
      if (result.snapshotId === state.summary.snapshotId) state.aiResult = result;
      renderAiSection();
    } finally {
      btn.disabled = false;
      btn.textContent = '运行 AI 仓库诊断';
    }
  });

  // Feedback Loop Actions inside AI list
  document.getElementById('aiRecommendationsList').addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-fb-action]');
    if (actionBtn) {
      const id = actionBtn.getAttribute('data-fb-id');
      const decision = actionBtn.getAttribute('data-fb-action');
      const idx = state.feedbackRecords.findIndex((f) => f.recordId === id);
      if (idx >= 0) {
        const owner = document.querySelector(`[data-fb-owner="${CSS.escape(id)}"]`)?.value || '';
        const reason = document.querySelector(`[data-fb-reason="${CSS.escape(id)}"]`)?.value || '';
        const confounders = Array.from(document.querySelectorAll(`[data-fb-confounder="${CSS.escape(id)}"]:checked`)).map(
          (el) => el.value
        );
        state.feedbackRecords[idx] = recordFeedbackDecision(state.feedbackRecords[idx], {
          owner,
          decision,
          decisionReason: reason,
          executedAt: decision === 'executed' ? state.summary.period.cutoffDate : null,
          confounders,
        });
        saveJsonStorage(STORAGE_KEYS.feedback, state.feedbackRecords);
        renderAiSection();
      }
      return;
    }

    const reviewBtn = e.target.closest('[data-fb-review]');
    if (reviewBtn) {
      const id = reviewBtn.getAttribute('data-fb-review');
      const idx = state.feedbackRecords.findIndex((f) => f.recordId === id);
      if (idx >= 0) {
        const rec = state.feedbackRecords[idx];
        const nextMonth = state.summary.period.nextMonth;
        const nextSummary = summarizeWarehouse(state.facts, {
          month: nextMonth,
          sid: rec.scope?.sid || state.filters.sid,
          sku: rec.scope?.sku,
          warehouseId: rec.scope?.warehouseId || state.filters.warehouseId,
        });
        const days = nextSummary.dailyInventoryTrend.filter(day => day.date.slice(0, 7) === nextMonth);
        const outcome = evaluateRecommendationOutcome(rec, nextSummary, {
          evaluatedAt: state.facts.dataAsOf,
          sampleDays: days.length,
          stockoutDays: days.filter(day => day.totalUnits === 0).length,
        });
        state.feedbackRecords[idx] = { ...rec, outcome };
        saveJsonStorage(STORAGE_KEYS.feedback, state.feedbackRecords);
        renderAiSection();
      }
    }
  });

  // Strategy Improvement & Holdout Replay
  document.getElementById('btnProposeReplay').addEventListener('click', async (event) => {
    const active = state.strategyRegistry.getActive();
    const proposal = proposeStrategyImprovement(state.feedbackRecords, active);
    const cases = state.feedbackRecords.filter(r => r.outcome?.actual != null).slice(-20)
      .map(r => ({status:r.outcome.status, error:r.outcome.predictionError, verification:r.verificationStatus}));
    if (!cases.length) {
      document.getElementById('aiStatusNotice').textContent = '尚无已到期且有实际结果的案例。请先完成一次建议复盘。';
      return;
    }
    const trigger = event.currentTarget;
    trigger.disabled = true;
    try {
      const weights = active.rankingWeights;
      const input = '你是仓库策略复核员。根据复盘案例选择一个排序权重，建议调整幅度 -0.1 到 0.1。只输出 JSON {key,delta,reason}。'
        + JSON.stringify({weights, cases});
      const response = await fetch('/api/llm/responses', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input})});
      if (!response.ok) throw Error();
      const suggestion = JSON.parse((await response.json()).text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
      if (!Object.hasOwn(weights, suggestion.key) || !Number.isFinite(suggestion.delta) ||
          Math.abs(suggestion.delta) > 0.1 || typeof suggestion.reason !== 'string') throw Error();
      const value = Math.max(0, weights[suggestion.key] + suggestion.delta);
      proposal.rankingWeights = {...weights, [suggestion.key]:value};
      proposal.promptStyle = active.promptStyle;
      proposal.changeType = 'ranking_weights';
      proposal.changeNote = '模型复盘建议 · ' + suggestion.reason.slice(0, 300);
    } catch {
      proposal.changeNote = '规则基线（模型建议不可用） · ' + proposal.changeNote;
    } finally {
      trigger.disabled = false;
    }
    const months = (state.summary.availableMonths || []).filter(month => month < state.facts.dataAsOf.slice(0, 7));
    const holdoutPairs = [];
    for (let i = 0; i < months.length - 1; i += 1) {
      holdoutPairs.push({
        baselineSummary: summarizeWarehouse(state.facts, { month: months[i], sid: state.filters.sid }),
        nextMonthSummary: summarizeWarehouse(state.facts, { month: months[i + 1], sid: state.filters.sid }),
      });
    }
    state.pendingProposal = proposal;
    state.pendingReplay = replayStrategyOnHoldout({
      holdoutPairs,
      currentStrategy: active,
      candidateStrategy: proposal,
    });
    renderReplayPanel();
  });

  document.getElementById('replayResultPanel').addEventListener('click', (e) => {
    if (e.target.id !== 'btnConfirmActivateStrategy') return;
    const owner = document.getElementById('strategyOwnerInput')?.value?.trim();
    if (!owner) {
      document.getElementById('strategyOwnerInput')?.focus();
      return;
    }
    try {
      state.strategyRegistry.activateCandidate(state.pendingProposal, state.pendingReplay, {
        confirmedBy: owner,
      });
      saveJsonStorage(STORAGE_KEYS.strategies, state.strategyRegistry.list());
      state.pendingProposal = null;
      state.pendingReplay = null;
      renderReplayPanel();
      renderAiSection();
    } catch (err) {
      document.getElementById('aiStatusNotice').textContent = err.message;
    }
  });

  document.getElementById('strategyVersionList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rollback-version]');
    if (!btn) return;
    const versionId = btn.getAttribute('data-rollback-version');
    state.strategyRegistry.rollbackTo(versionId, {
      confirmedBy: '仓库负责人',
      reason: '界面手动回退策略版本',
    });
    saveJsonStorage(STORAGE_KEYS.strategies, state.strategyRegistry.list());
    renderAiSection();
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape') {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else if (state.selectedBlockId || state.selectedRowKey) {
        state.selectedBlockId = null;
        state.selectedRowKey = null;
        renderAll();
      }
      return;
    }

    if (isTyping) return;

    if (e.key === '/') {
      e.preventDefault();
      document.getElementById('filterSku')?.focus();
    } else if (e.key === 'ArrowLeft') {
      state.camera.yaw -= 0.18;
      render3DCanvas();
    } else if (e.key === 'ArrowRight') {
      state.camera.yaw += 0.18;
      render3DCanvas();
    } else if (e.key === ' ' && document.activeElement?.tagName !== 'BUTTON') {
      e.preventDefault();
      btnPause.click();
    } else if (e.key.toLowerCase() === 't') {
      btnTable.click();
    }
  });

  // Resize observer
  window.addEventListener('resize', () => {
    if (!state.tableView) render3DCanvas();
  });

  // Optional external workspace sync event from global-navigation.js
  window.addEventListener('workspace:updated', (e) => {
    if (e.detail?.warehouse) {
      state.facts = e.detail.warehouse;
      renderAll();
    }
  });
}

// ---------- Bootstrap ----------

async function init() {
  readUrlFilters();
  if (new URLSearchParams(location.search).get("view") === "fast-sellers") return showFastSellers();
  if (new URLSearchParams(location.search).get("view") === "return-orders") return showReturnOrders();
  if (new URLSearchParams(location.search).get("view") === "inventory-age") return showInventoryAge();
  if (new URLSearchParams(location.search).get("view") === "storage-margin") return showStorageMargin();
  if (new URLSearchParams(location.search).get("view") === "long-term-fees") return showFeeReview();
  const savedVersions = loadJsonStorage(STORAGE_KEYS.strategies, DEFAULT_STRATEGY_VERSIONS);
  state.strategyRegistry = createStrategyRegistry(
    Array.isArray(savedVersions) && savedVersions.length > 0 ? savedVersions : DEFAULT_STRATEGY_VERSIONS
  );
  state.feedbackRecords = loadJsonStorage(STORAGE_KEYS.feedback, []);

  const rawWorkspace = await loadWorkspaceData();
  state.facts = rawWorkspace.warehouse;
  if (!state.facts) {
    const main = document.querySelector('.wh-shell');
    const title = document.createElement('h1');
    title.textContent = '仓库经营分析';
    const status = document.createElement('p');
    status.textContent = '共享仓储数据待补。请在全局接入中确认库存快照及仓储费用账单的可用范围。';
    main.replaceChildren(title, status);
    return;
  }

  bindEvents();
  renderAll();
  startOrbitLoop();
}

init();

async function showFeeReview() {
  document.title='长期库存费 · ASIN 处理分析';
  const main=document.querySelector('.wh-shell');
  const back=new URL(location.href);
  back.searchParams.delete('view');
  main.innerHTML='<main id="mainContent" class="wh-card fee-review"><a href="'+escapeHtml(back.href)+'">← 仓库经营分析</a><h1>长期库存费</h1><p role="status">正在读取仓储账单与财务明细…</p></main>';
  const page=main.firstElementChild, status=page.querySelector('p');
  try {
    const response=await fetch('/api/workspace');
    if (!response.ok) throw Error();
    const ws=await response.json();
    if (!ws.warehouse) {status.textContent='共享仓储账单待补';return;}
    const facts=ws.warehouse, summary=summarizeWarehouse(facts,state.filters);
    const {summarize}=await import('./finance-ledger.mjs');
    const rows=buildFeeReview(facts,summary,ws.finance,summarize,state.filters.skuQuery);
    const end=facts.dataAsOf, start=addDays(end,-6);
    status.textContent=(facts.sourceMode==='demo'?'演示数据':'工作区数据')+' · '+summary.period.month+' 账单 · 销量窗口 '+start+' 至 '+end+' · 账单按所选仓库及库龄筛选；利润与可售量按店铺 ASIN 汇总。';
    if (!rows.length) {status.append(' · 当前没有正额长期库存费账单');return;}
    const table=document.createElement('div');
    table.className='wh-table-scroll';
    table.innerHTML='<table class="wh-table"><thead><tr>'+['店铺 / ASIN','SKU · 实收费用','原币','长期库存费','同币种贡献','当月 ASIN 利润','最新可售 / 快照日','近7天销量','预计售罄','方案'].map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody></tbody></table>';
    page.append(table);
    const detail=document.createElement('section');
    page.append(detail);
    for (const row of rows) {
      const tr=table.querySelector('tbody').insertRow();
      const amount=v=>v==null?'待补':formatMoney(v,row.currency);
      const values=[row.store+' / '+(row.asin||'ASIN 待补'),row.skus.map(([sku,v])=>sku+' '+amount(v)).join(' · '),row.currency,amount(row.fee),
        (row.share*100).toFixed(1)+'%',amount(row.profit)+(row.provisional?'（暂估）':''),(row.stock??'待补')+' / '+(row.snapshotDates.join('、')||'待补'),row.sold??'覆盖待补',
        row.days!=null?row.days+' 天':row.sold===0?'近7天无销量':'待补'];
      for (const value of values) tr.insertCell().textContent=value;
      const button=document.createElement('button');
      button.className='wh-btn wh-btn--ghost';button.textContent='比较方案';
      button.onclick=()=>renderDisposition(detail,row,summary.period.month);
      tr.insertCell().append(button);
    }
    enableDetailSort(table.querySelector('table'),[['listing','店铺 / ASIN'],['sku','SKU · 实收费用'],['currency','原币'],['fee','长期库存费'],['share','同币种贡献'],['profit','当月 ASIN 利润'],['stock','最新可售 / 快照日'],['sold','近7天销量'],['days','预计售罄']],
      rows.map(r=>({...r,listing:r.store+' / '+(r.asin||''),sku:r.skus[0]?.[0]})),k=>!['listing','sku','currency'].includes(k),'currency');
    renderDisposition(detail,rows[0],summary.period.month);
  } catch {
    status.textContent='仓库或财务数据读取失败，请刷新重试。';
  }
}

function renderDisposition(el,row,month) {
  const fields={holdDays:'当前方案预计售罄天数',net:'当前售价每件净回款',outletNet:'Outlet 每件净回款',outletDays:'Outlet 预计售罄天数',monthly:'现有库存未来每月仓储费',disposal:'弃置每件报价'};
  el.innerHTML='<h2></h2><p class="basis"></p><p class="triage"></p><p>按同一币种比较从今天起的净回收。每件净回款扣除未来销售费用；默认每件净回款按账本扣除物流、平台、广告、退货及其他费用估算，默认月仓储费取当期账单。库存按匀速售罄，仓储费随剩余件数等比例下降。请填写实际报价或情景假设。</p><form class="wh-filter-bar"></form><p class="comparison" aria-live="polite"></p><button type="button" class="wh-btn wh-btn--accent">用 Amazon 公开文件分析</button><div class="analysis" role="status"></div>';
  el.querySelector('h2').textContent=(row.asin||row.skus[0][0])+' · 处理方案（'+row.currency+'）';
  el.querySelector('.basis').textContent='当月利润 '+formatMoney(row.profit,row.currency)+(row.provisional?' · 暂估，待补 '+row.missing.join('、'):' · 财务账本')+'。历史采购成本及已收仓储费不重复扣减。';
  el.querySelector('.triage').textContent=row.stock===0 ? '当前可售库存为零，核对费用所属账期。' :
    row.sold===0 ? '近七天未售出。优先核对 Outlet 资格与弃置报价；若预计恢复销售，可填写恢复后的售罄天数比较。' :
    row.profit<0 ? '当月账本显示亏损。比较未来回款和持有成本，确认降价能否改善净回收。' :
    '核对当前售价的预计净回收，再比较促销和弃置。';
  const form=el.querySelector('form');
  form.onsubmit=e=>e.preventDefault();
  for (const [name,label] of Object.entries(fields)) {
    const wrap=document.createElement('label');
    wrap.className='wh-field';wrap.textContent=label;
    const input=document.createElement('input');
    input.className='wh-input';input.type='number';input.step='any';input.name=name;
    if (['monthly','disposal','outletDays','holdDays'].includes(name)) input.min= name.endsWith('Days')?'1':'0';
    if (name==='holdDays' && row.days>0) input.value=row.days;
    if (name==='net' && row.netPerUnit!=null) input.value=row.netPerUnit;
    if (name==='monthly' && row.monthlyStorage!=null) input.value=row.monthlyStorage;
    wrap.append(input);form.append(wrap);
  }
  form.insertAdjacentHTML('beforeend','<label class="wh-field">Outlet 活动资格<select name="eligible" class="wh-select"><option value="">待核实</option><option value="yes">已确认符合</option><option value="no">已确认不符合</option></select></label>');
  const analysis=el.querySelector('.analysis'), button=el.querySelector('button');
  let version=0;
  function read() {
    return {...Object.fromEntries(Object.keys(fields).map(k=>[k,form.elements[k].value===''?null:form.elements[k].valueAsNumber])),eligible:form.elements.eligible.value};
  }
  function update(){
    version++;button.disabled=false;analysis.replaceChildren();
    const {options,best}=compareRecoveries(row,read());
    el.querySelector('.comparison').textContent=Object.entries(options).map(([k,v])=>k+' '+formatMoney(v,row.currency)).join('　')+
      (best.length?' · 当前假设下净回收最高：'+best.join(' / '):' · 条件不足，暂不能判定最优方案');
  }
  const docs=document.createElement('p');
  docs.innerHTML='<a href="https://sell.amazon.com/blog/fba-inventory" target="_blank" rel="noopener">Amazon 美国站 · Outlet 资格入口</a>　<a href="https://sell.amazon.com/fulfillment-by-amazon" target="_blank" rel="noopener">FBA 仓储与移除费用说明</a>';
  el.append(docs);
  form.oninput=update;update();
  button.onclick=async()=>{
    const current=++version;
    button.disabled=true;analysis.textContent='正在核对 Amazon 公开资料…';
    const assumptions=read(),result=compareRecoveries(row,assumptions);
    const input='分析这条 Amazon 库存，在对应站点的 Amazon 官方公开文件中检索 Outlet 资格、长期仓储和弃置收费。用中文解释当月利润、售罄时间及三种方案，引用适用的文件及站点。陈述假设，不得编造费率、资格或销量预测。仅在 best 有值时给出情景最优，否则说明需要核实的数据。经营数据仅供分析，不要将 SKU、ASIN 或财务数字用作搜索词。数据：'+JSON.stringify({month,row,assumptions,result});
    try {
      const res=await fetch('/api/llm/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input,research:'warehouse-amazon'})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error||'模型请求失败');
      if(!data.sources?.length) throw Error('模型未返回可核验的 Amazon 官方引用，请确认服务已更新并支持联网检索。');
      if(current!==version)return;
      analysis.textContent=data.text;
      for(const source of data.sources){
        const a=document.createElement('a');a.href=source.url;a.textContent=source.title||source.url;a.target='_blank';a.rel='noopener noreferrer';analysis.append(document.createElement('br'),a);
      }
    } catch(error){if(current===version)analysis.textContent=error.message;}
    finally {if(current===version)button.disabled=false;}
  };
}

function marginTable(headings, rows) {
  return '<div class="wh-table-scroll"><table class="wh-table"><thead><tr>'+
    headings.map(h=>'<th scope="col">'+escapeHtml(h)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(value=>'<td>'+escapeHtml(value)+'</td>').join('')+'</tr>').join('')+
    '</tbody></table></div>';
}

const marginPct=(num,den)=>den>0 ? (100*num/den).toFixed(2)+'%' : '分母不足';
const marginTarget=t=>t ? t.units+' 件/月 · '+(Math.ceil(t.daily*100)/100).toFixed(2)+' 件/日' : '单位贡献不足或无销量';
const marginKey=r=>JSON.stringify([String(r.sid),r.sku]);

async function showStorageMargin() {
  document.title='仓储费占比与旺季利润';
  const back=new URL(location.href);
  back.searchParams.delete('view');
  const shell=document.querySelector('.wh-shell');
  shell.innerHTML='<main id="mainContent" class="wh-card fee-review"><a href="'+escapeHtml(back.href)+'">← 仓库经营分析</a><h1>仓储费占比与旺季利润</h1><p role="status">正在读取账本…</p></main>';
  const page=shell.firstElementChild, status=page.querySelector('[role=status]');
  try {
    const res=await fetch('/api/workspace');
    if (!res.ok) throw Error();
    const ws=await res.json(), facts=ws.warehouse;
    if (!facts || !ws.finance?.lines || !Array.isArray(facts.feeEntries)) {
      status.textContent='仓储账单或财务明细待补。';return;
    }
    const {summarize}=await import('./finance-ledger.mjs');
    const {month,cutoffDate}=summarizeWarehouse(facts,{month:state.filters.month,sid:state.filters.sid}).period;
    const matches=warehouseProductMatch(facts.products,state.filters.skuQuery);
    const scope=ws.finance.lines.filter(l=>(state.filters.sid==='ALL'||String(l.sid)===state.filters.sid)&&matches(l));
    const selected=scope.filter(l=>l.month===month);
    const storeName=sid=>facts.stores.find(s=>String(s.sid)===String(sid))?.name||sid;
    status.textContent=[facts.sourceMode==='demo'?'演示账本':'工作区账本',month+' · 截至 '+cutoffDate,'订单覆盖 '+(ws.from||'待补')+' 至 '+(ws.to||'待补'),
      (state.filters.sid==='ALL'?'全部店铺':storeName(state.filters.sid))+' · 全仓及全部库龄'].join('　');
    if (!selected.length) {status.append(' · 本月无财务明细');return;}
    page.insertAdjacentHTML('beforeend','<p>GMV 取有效订单的退款前销售额，净销售额扣除退款。总仓储费含常规仓储和长期库存费。各币种单独汇总，SKU 贡献按同币种费用计算。</p>');
    const scopedFacts={...facts};
    if(state.filters.skuQuery.trim())for(const key of ['orders','returnEvents','inventorySnapshots','feeEntries','products']){
      if(Array.isArray(facts[key]))scopedFacts[key]=facts[key].filter(matches);
    }
    const drill=summarizeWarehouse(scopedFacts,state.filters);
    const overview=document.createElement('p');
    overview.textContent='大屏筛选口径：仓储费占净销售额 '+drill.kpis.storageFeeRatio.display+'。下方利润账本按店铺及 SKU 核算，涵盖该 SKU 全仓和全部库龄。';
    page.append(overview);
    const inventories=new Map(summarizeWarehouse(scopedFacts,{month,sid:state.filters.sid}).skuRollups.map(r=>[marginKey(r),r]));
    for (const [ccy,lines] of Map.groupBy(selected,r=>r.currency)) {
      const section=document.createElement('section');
      page.append(section);
      const money=v=>formatMoney(v,ccy), days=getMonthDays(month);
      const total=storageMarginMetrics(lines,summarize,days), l=total.ledger;
      const list=[...Map.groupBy(lines,marginKey).values()].map(group=>({
        ...storageMarginMetrics(group,summarize,days),sid:group[0].sid,sku:group[0].sku,inv:inventories.get(marginKey(group[0]))
      })).sort((a,b)=>b.fees-a.fees);
      const top=(field,den)=>list.filter(r=>field(r)>0).sort((a,b)=>field(b)-field(a)).slice(0,3)
        .map(r=>storeName(r.sid)+' / '+r.sku+' '+money(field(r))+'（'+marginPct(field(r),den)+'）').join('；')||'无正额费用';
      section.innerHTML='<h2>'+escapeHtml(ccy)+' · 费用构成</h2>'+marginTable(
        ['GMV','净销售额','总仓储费','总仓储 / GMV','总仓储 / 净销售额','长期库存费','长期 / GMV'],
        [[money(l.sales),money(l.netSales),money(total.fees),marginPct(total.fees,l.sales),marginPct(total.fees,l.netSales),money(l.costs.agedStorage),marginPct(l.costs.agedStorage,l.sales)]])+
        '<p>总仓储费前三　'+escapeHtml(top(r=>r.fees,total.fees))+'</p><p>长期库存费前三　'+escapeHtml(top(r=>r.ledger.costs.agedStorage,l.costs.agedStorage))+'</p>';
      const health=r=>{
        const inv=r.inv, dos=inv?.daysOfSupply;
        if (r.ledger.missing.includes('订单期间覆盖不足') && !r.ledger.units) return '订单覆盖不足，亏损归因待核';
        if (r.ledger.profit<=0) return r.judgment;
        if (!inv?.snapshotDates?.length || !['ok','no_sales_30d','out_of_stock'].includes(dos?.status)) return '周转依据不足';
        if (dos.status==='out_of_stock') return '可售库存为零';
        const slow=dos.days>90||dos.status==='no_sales_30d';
        if (slow && (inv.agedUnits+inv.ageCounts['91-180'])>0) return '盈利，有积压风险';
        return slow?'盈利，周转偏慢':'盈利，周转未触发积压参考线';
      };
      section.insertAdjacentHTML('beforeend',marginTable(
        ['店铺 / SKU','总仓储 / SKU GMV','长期 / SKU GMV','扣仓储前 → 后利润','利润影响 / 健康度','实际销量','转盈最低销量¹'],
        list.map(r=>[storeName(r.sid)+' / '+r.sku,money(r.fees)+' / '+marginPct(r.fees,r.ledger.sales),
          money(r.ledger.costs.agedStorage)+' / '+marginPct(r.ledger.costs.agedStorage,r.ledger.sales),
          money(r.before)+' → '+money(r.ledger.profit),(r.ledger.provisional?'暂估 · ':'')+health(r),
          r.ledger.units+' 件',marginTarget(r.target)])));
      enableDetailSort(section.querySelectorAll('table')[1],[['sku','店铺 / SKU'],['ratio','总仓储 / SKU GMV'],['agedRatio','长期 / SKU GMV'],['profit','扣仓储前 → 后利润'],['health','利润影响 / 健康度'],['units','实际销量'],['target','转盈最低销量¹']],
        list.map(r=>({sku:storeName(r.sid)+' / '+r.sku,ratio:r.ledger.sales>0?r.fees/r.ledger.sales:null,
          agedRatio:r.ledger.sales>0?r.ledger.costs.agedStorage/r.ledger.sales:null,profit:r.ledger.profit,
          health:health(r),units:r.ledger.units,target:r.target?.units})),k=>!['sku','health'].includes(k));
      section.insertAdjacentHTML('beforeend','<p>¹ 假设仓储预算固定，其余成本随销量同比例变化。单位贡献＝扣仓储前利润 ÷ 销量；转盈要求利润严格大于零。未结月份按截至日账本估算，尚未入账的费用会改变门槛。</p>');
      const select=document.createElement('select'), label=document.createElement('label'), panel=document.createElement('div');
      select.className='wh-select';label.textContent='查看 SKU 旺季分析　';
      list.forEach((r,i)=>select.add(new Option(storeName(r.sid)+' / '+r.sku,String(i))));
      label.append(select);section.append(label,panel);
      const display=()=>renderStorageSeason(panel,list[Number(select.value)],{month,scope,ccy,ws,summarize,money});
      select.onchange=display;display();
    }
    page.insertAdjacentHTML('beforeend','<h2>判断依据</h2><p>仓储费率按体积、站点、尺寸和月份变化。健康度以 SKU 自身利润能否覆盖仓储费为第一道判断，再看库存能卖多久。美国站公开积压参考是供应超过 90 天且至少一件库龄超过 90 天，其他站点仅作周转参考。暂估行请结合账单核实。</p><p><a href="https://sell.amazon.com/learn/inventory-management">Amazon 库存健康参考</a> · <a href="https://sell.amazon.com/supply-chain">美国标准尺寸仓储费率</a> · <a href="https://sell.amazon.co.uk/pricing">英国分档仓储费率</a> · <a href="https://sell.amazon.co.jp/zh/pricing">日本分档仓储费率</a>（核对日期 2026-11-29）</p>');
  } catch { status.textContent='数据读取或计算失败，请刷新重试。'; }
}

function renderStorageSeason(panel,row,{month,scope,ccy,ws,summarize,money}) {
  const year=month.slice(0,4), entries=scope.filter(r=>r.sid===row.sid && r.sku===row.sku && r.currency===ccy);
  const months=['10','11','12'].map(m=>year+'-'+m);
  const asOf=ws.warehouse.dataAsOf;
  const complete=m=>ws.from<=m+'-01' && asOf>=m+'-'+getMonthDays(m) && ws.to>=m+'-'+getMonthDays(m);
  const observed=m=>{
    const lines=entries.filter(l=>l.month===m);
    if (!lines.length || m>asOf.slice(0,7)) return [m,'待有账单','—','—','—','—'];
    const r=storageMarginMetrics(lines,summarize,getMonthDays(m));
    return [m,complete(m)?'全月订单覆盖':'期间覆盖不足',money(r.fees),money(r.before),money(r.ledger.profit),
      (r.ledger.provisional?'暂估 · ':'')+(!r.ledger.units && !complete(m)?'订单不足，归因待核':r.judgment)];
  };
  const normal=[...new Set(entries.map(r=>r.month))].filter(m=>m.startsWith(year)&&m.slice(5)<'10'&&complete(m)).sort().at(-1);
  panel.innerHTML='<h3>平季与第四季度账本</h3>'+marginTable(['月份','订单覆盖','总仓储','扣仓储前利润','扣仓储后利润','影响'],
    [normal?observed(normal):['1–9 月','无完整对照月','—','—','—','—'],...months.map(observed)])+
    '<h3>相同销量下，旺季会不会亏？</h3>';
  if(row.ledger.missing.length) {
    const p=document.createElement('p');p.textContent='账本待核：'+row.ledger.missing.join('、');panel.append(p);
  }
  const base=normal||month;
  const r=storageMarginMetrics(entries.filter(l=>l.month===base),summarize,getMonthDays(base));
  const p=document.createElement('p');
  p.textContent='基准月 '+base+'。用相同日销量、单位贡献和库存体积比较两套费率；仅常规仓储按旺季倍率变化。长期库费可按预计库龄调整。'+
    (complete(base)?'':'当前订单覆盖不满整月，默认日销量仅按已覆盖日期推算，账本和测算均为暂估。');
  const form=document.createElement('div');
  form.className='wh-filter-bar';
  function assumption(title,value) {
    const wrap=document.createElement('label'),field=document.createElement('input');
    wrap.className='wh-field';wrap.textContent=title;field.className='wh-input';field.type='number';field.step='any';
    if(Number.isFinite(value))field.value=Number(value.toFixed(5));
    wrap.append(field);form.append(wrap);return field;
  }
  const from=[base+'-01',ws.from].sort().at(-1);
  const to=[base+'-'+getMonthDays(base),ws.to,asOf].sort()[0];
  const span=(Date.parse(to)-Date.parse(from))/86400000+1;
  const daily=assumption('预计日销量（件）',span>0?r.ledger.units/span:null);
  const perUnit=assumption('扣仓储前单位贡献（'+ccy+'）',r.ledger.units>0?r.before/r.ledger.units:null);
  const budget=assumption('基准月常规仓储预算（'+ccy+'）',r.ledger.costs.storage);
  const longTerm=assumption('预计每月长期库存费（'+ccy+'）',r.ledger.costs.agedStorage);
  const label=document.createElement('label'), input=document.createElement('input'), output=document.createElement('div');
  label.textContent='旺季 / 平季常规仓储倍率　';input.type='number';input.min='0.01';input.step='any';input.className='wh-input';
  const site=String(row.inv?.site||'').toUpperCase();
  let basis='请按对应站点、尺寸档及商品类别填写倍率。';
  if (['US','USA','美国'].includes(site)) {
    input.value=String(2.40/.78);basis='参考美国标准尺寸 $0.78 → $2.40 / 立方英尺·月。请按实际尺寸档调整。';
  } else if (['UK','GB','英国'].includes(site)) {
    input.value=String(1.51/.76);basis='参考英国其他品类标准尺寸非危险品 £0.76 → £1.51 / 立方英尺·月。请按实际档位调整。';
  }
  if (['JP','日本'].includes(site)) {
    input.value=String(10.087/5.676);basis='参考日本非服饰鞋包小型及标准尺寸 ¥5.676 → ¥10.087 / 1,000 cm³·月。请按实际档位调整。';
  }
  label.append(input);panel.append(p,form,label,document.createTextNode(' '+basis),output);
  function update() {
    const factor=input.valueAsNumber;
    if (!(factor>0&&Number.isFinite(factor))) {output.textContent='填写有效倍率后显示测算。';return;}
    const rate=daily.valueAsNumber, unit=perUnit.valueAsNumber, aged=longTerm.valueAsNumber;
    if (![rate,unit,aged,budget.valueAsNumber].every(Number.isFinite) || rate<0 || aged<0 || budget.valueAsNumber<0) {
      output.textContent='请补齐单位贡献、非负销量及预算。';return;
    }
    const regular=budget.valueAsNumber/(base.slice(5)>='10'?factor:1);
    const scenario=months.map(m=>{
      const days=getMonthDays(m), units=rate*days;
      const contribution=unit*units;
      const ordinary=contribution-regular-aged, peak=contribution-regular*factor-aged;
      const target=storageProfitTarget(unit,1,regular*factor+aged,days);
      return [m,units.toFixed(1),money(ordinary),money(peak),marginTarget(target),
        ordinary>0&&peak<0?'平季盈利，旺季转亏':peak>0?'旺季仍盈利':peak===0?'旺季持平':'旺季亏损'];
    });
    output.innerHTML=marginTable(['情景月份','预计销量','按平季费率利润','按旺季费率利润','旺季转盈销量','判断'],scenario);
  }
  form.oninput=update;input.oninput=update;update();
}

async function showInventoryAge() {
  document.title='期末可售库存与库龄明细';
  const back=new URL(location.href);
  back.searchParams.delete('view');
  const shell=document.querySelector('.wh-shell');
  shell.innerHTML='<main id="mainContent" class="wh-card fee-review age-detail"><a href="'+escapeHtml(back.href)+'">← 仓库经营分析</a><h1>期末可售库存与库龄明细</h1><p role="status">正在读取库存快照…</p></main>';
  const page=shell.firstElementChild, status=page.querySelector('[role=status]');
  const facts=(await loadWorkspaceData()).warehouse;
  if (!Array.isArray(facts?.inventorySnapshots)) {status.textContent='缺少仓储库存快照。';return;}
  const f=state.filters;
  const summary=summarizeWarehouse(facts,{sid:f.sid,warehouseId:f.warehouseId,month:f.month});
  const source=summary.skuRows.filter(r=>r.snapshotDate).map(r=>({...r,...r.ageCounts,
    agedRatioPct:r.availableUnits ? 100*r.agedUnits/r.availableUnits : null}));
  const ageLabels={'ALL':'全部库龄','aged':'超过180天',...Object.fromEntries(AGE_BUCKETS.map(k=>[k,k==='365+'?'超过365天':k.replace('-','–')+'天']))};
  status.textContent=[facts.sourceMode==='demo'?'演示数据':'工作区数据',summary.period.month+' · 截止 '+summary.period.cutoffDate,
    facts.stores.find(s=>s.sid===f.sid)?.name||f.sid.replace(/^ALL$/,'全部店铺'),
    facts.warehouses.find(w=>w.warehouseId===f.warehouseId)?.name||f.warehouseId.replace(/^ALL$/,'全部仓库')].join('　');
  page.insertAdjacentHTML('beforeend','<div class="age-tools"><label>查看库龄 <select class="wh-select age-band"></select></label><label>查找 SKU、ASIN 或商品名 <input class="wh-input age-query" type="search"></label></div><p class="age-totals" aria-live="polite"></p><div class="age-distribution"></div><h2>SKU 分仓明细</h2><p>每行取该店铺、仓库、SKU 在截止日或之前的最新快照。筛选库龄后仅列出该段有货的行，并保留整行各段件数。预留和在途单列。</p><details><summary>自定义排序</summary><p>从上到下依次比较；可添加或移除条件，调整优先级。</p><div class="age-levels"></div><button type="button" class="wh-btn age-add">添加排序条件</button></details><p>点击表头切换升降序，Shift + 点击可追加排序。<button type="button" class="wh-btn age-reset">恢复默认排序</button></p><div class="wh-table-scroll"><table class="wh-table"><thead><tr></tr></thead><tbody></tbody></table></div>');
  const band=page.querySelector('.age-band'), query=page.querySelector('.age-query');
  Object.entries(ageLabels).forEach(([k,v])=>band.add(new Option(v,k)));
  band.value=Object.hasOwn(ageLabels,f.ageBucket)?f.ageBucket:'ALL';
  query.value=f.skuQuery;
  const columns=[['storeName','店铺'],['warehouseName','仓库'],['sku','SKU'],['asin','ASIN'],['title','商品名'],
    ['snapshotDate','快照日期'],['availableUnits','可售件数'],['agedUnits','超过180天'],['agedRatioPct','高库龄占比'],
    ...AGE_BUCKETS.map(k=>[k,ageLabels[k]]),['reservedUnits','预留件数'],['inboundUnits','在途件数']];
  const defaultLevels=()=>[{key:'agedUnits',descending:true}];
  let levels=defaultLevels();
  const numeric=key=>columns.findIndex(([k])=>k===key)>=6;
  function render() {
    const term=query.value.trim().toLowerCase();
    const matched=source.filter(r=>[r.sku,r.asin,r.title].some(v=>String(v??'').toLowerCase().includes(term)));
    const selected=band.value;
    const rows=matched.filter(r=>selected==='ALL'||(selected==='aged'?r.agedUnits:r[selected])>0);
    const sum=key=>rows.reduce((n,r)=>n+r[key],0);
    const available=sum('availableUnits'), aged=sum('agedUnits');
    const qty=selected==='ALL'?available:selected==='aged'?aged:sum(selected);
    page.querySelector('.age-totals').textContent=ageLabels[selected]+'合计 '+formatInt(qty)+' 件 · '+rows.length+' 条分仓明细 · 所列行可售 '+formatInt(available)+' 件，其中超过180天 '+formatInt(aged)+' 件';
    page.querySelector('.age-distribution').innerHTML=marginTable(['所列行的库龄分布',...AGE_BUCKETS.map(k=>ageLabels[k])],
      [['可售件数',...AGE_BUCKETS.map(k=>formatInt(sum(k)))],['占可售库存',...AGE_BUCKETS.map(k=>available?(100*sum(k)/available).toFixed(2)+'%':'—')]]);
    const head=page.querySelector('.age-detail > .wh-table-scroll thead tr');
    drawSortHeaders(head,columns,levels,render);
    const tbody=head.closest('table').tBodies[0];
    tbody.replaceChildren();
    for(const row of sortInventoryRows(rows,levels)){
      const tr=tbody.insertRow();
      for(const [key] of columns){
        const value=row[key];
        tr.insertCell().textContent=value==null||value===''?'—':key==='agedRatioPct'?value.toFixed(2)+'%':numeric(key)?formatInt(value):value;
      }
    }
    if(!rows.length){const td=tbody.insertRow().insertCell();td.colSpan=columns.length;td.textContent='当前条件下没有库存明细。';}
    drawSortLevels(page,columns,levels,numeric,render);
  }
  page.querySelector('.age-add').onclick=()=>{
    const [key]=columns.find(([k])=>!levels.some(l=>l.key===k));
    levels.push({key,descending:false});render();
  };
  page.querySelector('.age-reset').onclick=()=>{levels=defaultLevels();render();};
  band.onchange=query.oninput=render;
  render();
}

async function showReturnOrders() {
  document.title='有效销量、退货与退款损益';
  const back=new URL(location.href);back.searchParams.delete('view');
  const shell=document.querySelector('.wh-shell');
  shell.innerHTML='<main id="mainContent" class="wh-card fee-review age-detail"><a href="'+escapeHtml(back.href)+'">← 仓库经营分析</a><h1>有效销量、退货与退款损益</h1><p role="status">正在读取订单与退货明细…</p></main>';
  const page=shell.firstElementChild,status=page.querySelector('p');
  try {
    const res=await fetch('/api/workspace');
    if(!res.ok)throw Error();
    const ws=await res.json(), facts=ws.warehouse;
    if(!facts||!Array.isArray(ws.rows)){status.textContent='订单或仓储明细待补';return;}
    const f=state.filters, stores=new Map(facts.stores.map(s=>[String(s.sid),s.name]));
    const whOrders=new Set((facts.orders||[]).filter(o=>(o.warehouseId||UNASSIGNED_WAREHOUSE_ID)===f.warehouseId)
      .map(o=>JSON.stringify([String(o.sid),o.orderId])));
    const orders=buildReturnOrders(ws).filter(o=>(f.sid==='ALL'||o.sid===f.sid) &&
      (f.warehouseId==='ALL'||whOrders.has(JSON.stringify([o.sid,o.orderId]))||o.events.some(e=>(e.warehouseId||UNASSIGNED_WAREHOUSE_ID)===f.warehouseId)));
    status.textContent=(facts.sourceMode==='demo'?'演示数据':'工作区数据')+' · 订单覆盖 '+ws.from+' 至 '+ws.to+' · 退货事件截至 '+facts.dataAsOf+' · '+(stores.get(f.sid)||'全部店铺');
    page.insertAdjacentHTML('beforeend','<div class="age-tools"><label>月份口径 <select class="wh-select basis"><option value="activity">业务发生月</option><option value="order">下单月</option><option value="refund">退款入账月</option><option value="return">退货发生月</option></select></label><label>月份 <select class="wh-select months"></select></label><label>月份排序 <select class="wh-select month-sort"><option value="desc">从新到旧</option><option value="asc">从旧到新</option></select></label><label>分类 <select class="wh-select category"></select></label><label>查找单号、SKU 或 ASIN <input type="search" class="wh-input search"></label></div><p>业务发生月合并当月下单、退款或实物退货的订单。销量和退货件数按各自发生月统计；金额展示整单截至快照的损益。跨月订单会在相关月份出现，请勿跨月累加整单金额。</p><p>点击表头切换升降序，Shift + 点击可追加排序条件。点击单号查看商品行、退货事件和计算式。</p><div class="order-groups"></div>');
    const basis=page.querySelector('.basis'), month=page.querySelector('.months'), category=page.querySelector('.category'), search=page.querySelector('.search'), output=page.querySelector('.order-groups');
    search.value=f.skuQuery;
    const productNames=new Map((facts.products||[]).map(p=>[marginKey(p),p.title]));
    for(const label of ['全部','无退货退款','仅退款','实物退货','退货并退款','退款待核','退款后亏损'])category.add(new Option(label,label));
    const unknown='日期待补', ym=date=>date?.slice(0,7)||unknown;
    function periods(o){
      const order=o.items.length?[ym(o.orderDate)]:[],refund=o.refund>0?[ym(o.refundDate)]:[],ret=o.events.map(e=>ym(e.date));
      return [...new Set(({activity:[...order,...refund,...ret],order,refund,return:ret})[basis.value])];
    }
    function months(initial){
      const options=[...new Set(orders.flatMap(periods))].sort().reverse(), selected=initial||month.value;
      if(selected && selected!=='ALL'&&!options.includes(selected))options.push(selected);
      month.replaceChildren(new Option('全部月份','ALL'),...options.map(m=>new Option(m,m)));
      month.value=selected||'ALL';
    }
    const columns=[['orderId','订单号'],['store','店铺'],['orderDate','下单日'],['category','分类'],['units','整单销量'],['returnUnits','累计退货件数'],['currency','币种'],['unitPrice','商品单价'],['sales','销售额'],['before','退款前损益'],['refund','累计退款'],['returnCost','净退货成本'],['profit','退款后损益'],['loss','亏损额']];
    const moneyFields=new Set(['unitPrice','sales','before','refund','returnCost','profit','loss']);
    const money=(v,c)=>v==null||!c?'待核':formatMoney(v,c);
    let levels=[{key:'orderDate',descending:true}];
    const editor=document.createElement('details');
    editor.innerHTML='<summary>自定义排序</summary><div class="age-levels"></div><button type="button" class="wh-btn age-add">添加排序条件</button> <button type="button" class="wh-btn age-reset">恢复默认排序</button>';
    output.before(editor);
    editor.querySelector('.age-add').onclick=()=>{const [key]=columns.find(([k])=>!levels.some(l=>l.key===k));levels.push({key,descending:false});render();};
    editor.querySelector('.age-reset').onclick=()=>{levels=[{key:'orderDate',descending:true}];render();};
    function render(){
      output.replaceChildren();
      drawSortLevels(editor,columns,levels,k=>moneyFields.has(k)||['units','returnUnits'].includes(k),render);
      const groups=new Map(),term=search.value.trim().toLowerCase();
      for(const o of orders){
        if(category.value==='退款后亏损' ? !(o.loss>0&&o.refund>0) : category.value!=='全部'&&category.value!==o.category)continue;
        if(term && ![o.orderId,...[...o.items,...o.events].flatMap(i=>[i.sku,i.asin,productNames.get(marginKey({...i,sid:o.sid}))])].some(v=>String(v??'').toLowerCase().includes(term)))continue;
        for(const m of periods(o)){
          if(month.value!=='ALL'&&m!==month.value)continue;
          if(!groups.has(m))groups.set(m,[]);
          groups.get(m).push({...o,store:stores.get(o.sid)||o.sid});
        }
      }
      if(!groups.size){output.textContent='当前月份和分类没有匹配的订单。';return;}
      const direction=page.querySelector('.month-sort').value==='asc'?1:-1;
      const sortedMonths=[...groups.keys()].sort((a,b)=>a===b?0:a===unknown?1:b===unknown?-1:direction*a.localeCompare(b));
      for(const m of sortedMonths){
        const rows=groups.get(m);
        const section=document.createElement('section'),head=document.createElement('h2');
        head.textContent=m+' · '+rows.length+' 单';section.append(head);output.append(section);
        const count=document.createElement('p'),sales=rows.filter(o=>ym(o.orderDate)===m&&o.items.length),events=rows.flatMap(o=>o.events).filter(e=>ym(e.date)===m);
        count.textContent='所列订单当月有效销量 '+(sales.some(o=>o.units==null)?'待核':sales.reduce((n,o)=>n+o.units,0)+' 件')+' · 当月实物退货 '+(events.some(e=>e.qty==null)||!Array.isArray(facts.returnEvents)?'待核':events.reduce((n,e)=>n+Number(e.qty),0)+' 件');
        section.append(count);
        // Compare monetary columns within one currency at a time.
        for(const [currency,part] of Map.groupBy(rows,o=>o.currency||'币种待核')){
          const div=document.createElement('div');div.className='wh-table-scroll';section.append(div);
          div.innerHTML='<table class="wh-table"><caption>'+escapeHtml(currency)+'</caption><thead><tr></tr></thead><tbody></tbody></table>';
          const header=div.querySelector('tr'),body=div.querySelector('tbody');
          drawSortHeaders(header,columns,levels,render);
          for(const o of sortInventoryRows(part,levels)){
            const tr=body.insertRow();
            const detail=body.insertRow();detail.hidden=true;
            for(const [key] of columns){
              const cell=tr.insertCell();
              if(key==='orderId'){
                const btn=document.createElement('button');btn.className='wh-btn';btn.textContent=o.orderId;btn.setAttribute('aria-expanded','false');
                btn.onclick=()=>{detail.hidden=!detail.hidden;btn.setAttribute('aria-expanded',String(!detail.hidden));if(!detail.hidden&&!detail.cells.length)renderReturnOrder(detail,o);};
                cell.append(btn);
              } else cell.textContent=key==='unitPrice'&&o.items.length>1?'见商品行':moneyFields.has(key)?money(o[key],o.currency):o[key]??'待补';
            }
          }
        }
      }
    }
    basis.onchange=()=>{months('ALL');render();};page.querySelector('.month-sort').onchange=month.onchange=category.onchange=search.oninput=render;
    months(f.month||'ALL');render();
  }catch{status.textContent='订单或退货明细读取失败，请刷新重试。';}
}

function renderReturnOrder(tr,o) {
  const cell=tr.insertCell();cell.colSpan=14;
  const money=(v,c)=>v==null||v===''||!c?'待核':formatMoney(Number(v),c);
  const h=document.createElement('h3');h.textContent=o.orderId+' · 商品行';cell.append(h);
  cell.insertAdjacentHTML('beforeend',marginTable(['SKU','ASIN','数量','单价','销售额','采购','头程','履约','平台费'],o.items.map(i=>[
    i.sku,i.asin,i.quantity,money(i.sales!=null&&i.quantity>0?i.sales/i.quantity:null,i.orderCurrency),money(i.sales,i.orderCurrency),
    ...['purchase','firstLeg','fba','commission'].map(k=>money(i[k]!=null?-i[k]:null,i.orderCurrency))])));
  if(o.events.length)cell.insertAdjacentHTML('beforeend',marginTable(['退货单号','发生日期','SKU','件数','原因 / 处置','事件退款','处理费','额外报损','回收价值'],
    o.events.map(e=>[e.returnId||'待补',e.date||'待补',e.sku,e.qty,(e.reason||'待补')+' / '+(e.disposition||'待补'),...['refundAmount','processingFee','writeOff','recoveryValue'].map(k=>money(e[k],e.currency))])));
  const note=document.createElement('p');
  note.textContent='订单贡献损益仅计可归属该单的费用。销售额扣采购、头程、履约、平台费和已登记服务费（'+money(o.service,o.currency)+'）得 '+money(o.before,o.currency)+
    '；再扣退款 '+money(o.refund,o.currency)+' 和净退货成本 '+money(o.returnCost,o.currency)+'，退款后为 '+money(o.profit,o.currency)+'。净退货成本＝处理费＋额外报损－回收价值。退款入账日 '+(o.refundDate||'未记录')+'。'+o.note;
  cell.append(note);
  if(o.before==null)return;
  const calc=document.createElement('details');calc.innerHTML='<summary>试算退款后损益</summary><label>假设累计退款 <input type="number" min="0" step="any" class="wh-input"></label> <label>假设净退货成本 <input type="number" step="any" class="wh-input"></label><p aria-live="polite"></p>';
  const [refund,cost]=calc.querySelectorAll('input');refund.value=o.refund??'';cost.value=o.returnCost??'';
  const update=()=>{const a=refund.valueAsNumber,b=cost.valueAsNumber;calc.querySelector('p').textContent=Number.isFinite(a)&&a>=0&&Number.isFinite(b)?'试算损益 '+money(o.before-a-b,o.currency)+' · 试算亏损 '+money(Math.max(0,a+b-o.before),o.currency):'请输入退款额及净退货成本。';};
  calc.oninput=update;cell.append(calc);update();
}

function fastDays(value) {
  if(value==null)return '待核';
  return (Math.floor(value*100)/100).toLocaleString('zh-CN',{maximumFractionDigits:2})+' 天';
}

async function showFastSellers() {
  document.title='畅销 SKU 可售天数与补货优先级';
  const back=new URL(location.href);back.searchParams.delete('view');
  const shell=document.querySelector('.wh-shell');
  shell.innerHTML='<main id="mainContent" class="wh-card fee-review"><a href="'+escapeHtml(back.href)+'">← 仓库经营分析</a><h1>畅销 SKU 可售天数与补货优先级</h1><p role="status">正在读取库存和订单…</p></main>';
  const page=shell.firstElementChild,status=page.querySelector('p');
  const facts=(await loadWorkspaceData()).warehouse;
  if(!facts?.dataAsOf){status.textContent='仓储快照待补。';return;}
  const report=fastSellerCoverage(facts,state.filters);
  const store=facts.stores.find(s=>String(s.sid)===state.filters.sid)?.name||'全部店铺';
  status.textContent=[facts.sourceMode==='demo'?'演示数据':'工作区数据',store+' · 各店铺全仓可售库存',
    '近7天 '+report.start7+' 至 '+report.end+(report.has7?'':'（覆盖不足）'),
    '近14天 '+report.start14+' 至 '+report.end+(report.has14?'':'（覆盖不足）')].join('　');
  page.insertAdjacentHTML('beforeend','<p>任一完整窗口日均超过 3 单即入选。同一店铺的同一 SKU 按订单号去重，销量按商品件数累计。可售天数＝截至日可售库存 ÷ 日均售出件数，取两个有效窗口中较短的天数分级。当天库存缺失或过期时标为待核。</p><p>P0 少于 30 天，优先核对在途及补货到达日；P1 为 30 至不足 60 天，安排补货；P2 为 60 天及以上，持续跟踪。</p>');
  const counts=document.createElement('p');
  counts.textContent=['P0','P1','P2','待核'].map(k=>k+'：'+report.rows.filter(r=>r.priority===k).length+' 个 SKU').join('　');page.append(counts);
  if(!report.rows.length){
    const empty=document.createElement('p');empty.textContent=report.has7||report.has14?'在已有完整窗口中，没有 SKU 的日均有效订单数超过 3 单。':'订单覆盖不足 7 天，暂无法识别畅销 SKU。';page.append(empty);return;
  }
  page.classList.add('age-detail');
  const columns=[['priority','优先级'],['store','店铺'],['sku','SKU'],['asin','ASIN'],['units','可售件数'],
    ['orders7','7天订单数'],['dailyOrders7','7天日均单数'],['dailyUnits7','7天日均件数'],['days7','按7天速度可售'],
    ['orders14','14天订单数'],['dailyOrders14','14天日均单数'],['dailyUnits14','14天日均件数'],['days14','按14天速度可售'],
    ['riskDays','较短可售天数'],['change','较上周增减单数']];
  const numeric=key=>!['priority','store','sku','asin'].includes(key);
  const daily=(n,days)=>Number.isFinite(n)?n/days:null;
  const rows=report.rows.map(r=>({...r,priority:r.priority==='待核'?null:r.priority,
    dailyOrders7:daily(r.orders7,7),dailyUnits7:daily(r.units7,7),
    dailyOrders14:daily(r.orders14,14),dailyUnits14:daily(r.units14,14),
    change:r.orders14!=null&&r.orders7!=null?2*r.orders7-r.orders14:null}));
  const defaults=()=>[{key:'priority',descending:false},{key:'riskDays',descending:false}];
  let levels=defaults();
  page.insertAdjacentHTML('beforeend','<details><summary>自定义排序</summary><p>从上到下依次比较各列。</p><div class="age-levels"></div><button type="button" class="wh-btn age-add">添加排序条件</button></details><p>点击表头切换升降序，Shift + 点击追加次要排序列。<button type="button" class="wh-btn age-reset">恢复默认排序</button></p><div class="wh-table-scroll"><table class="wh-table"><thead><tr></tr></thead><tbody></tbody></table></div>');
  function render(){
    drawSortHeaders(page.querySelector('thead tr'),columns,levels,render);
    const body=page.querySelector('tbody');body.replaceChildren();
    for(const row of sortInventoryRows(rows,levels)){
      const tr=body.insertRow();
      for(const [key] of columns){
        const v=row[key];
        tr.insertCell().textContent=v==null ? (key==='priority'||key==='units'?'待核':'—') :
          ['days7','days14','riskDays'].includes(key)?fastDays(v):key.startsWith('daily')?v.toFixed(2):
          key==='change' ? (v>0?'+':'')+v+' 单' : v;
      }
    }
    drawSortLevels(page,columns,levels,numeric,render);
  }
  page.querySelector('.age-add').onclick=()=>{
    const [key]=columns.find(([key])=>!levels.some(rule=>rule.key===key));
    levels.push({key,descending:false});render();
  };
  page.querySelector('.age-reset').onclick=()=>{levels=defaults();render();};
  render();
}

// Reorder existing rows so embedded actions remain bound to their original records.
function enableDetailSort(table,columns,records,numeric,groupKey){
  const host=table.parentElement;
  host.classList.add('age-detail');
  const editor=document.createElement('details');
  editor.innerHTML='<summary>自定义排序</summary><div class="age-levels"></div><button type="button" class="wh-btn age-add">添加排序条件</button> <button type="button" class="wh-btn age-reset">恢复默认排序</button>';
  host.before(editor);
  const levels=[], head=table.tHead.rows[0], body=table.tBodies[0];
  const nodes=new Map(records.map((r,i)=>[r,body.rows[i]]));
  const action=head.cells.length>columns.length ? head.lastElementChild.textContent : '';
  function render(){
    drawSortHeaders(head,columns,levels,render);
    if(action){const th=document.createElement('th');th.textContent=action;head.append(th);}
    const groups=groupKey ? Map.groupBy(records,r=>r[groupKey]).values() : [records];
    for(const group of groups)for(const r of sortInventoryRows(group,levels))body.append(nodes.get(r));
    drawSortLevels(editor,columns,levels,numeric,render);
  }
  editor.querySelector('.age-add').onclick=()=>{const [key]=columns.find(([k])=>!levels.some(l=>l.key===k));levels.push({key,descending:false});render();};
  editor.querySelector('.age-reset').onclick=()=>{levels.length=0;render();};
  render();
}

function drawSortHeaders(head,columns,levels,render){
  head.replaceChildren();
  for(const [key,label] of columns){
    const th=document.createElement('th'), button=document.createElement('button');
    const i=levels.findIndex(l=>l.key===key);
    th.scope='col';
    if(i===0) th.setAttribute('aria-sort',levels[i].descending?'descending':'ascending');
    button.type='button';button.dataset.key=key;
    button.textContent=label+(i<0?'':(levels[i].descending?' ↓':' ↑')+(levels.length>1?' '+(i+1):''));
    button.onclick=e=>{
      const rule={key,descending:i>=0?!levels[i].descending:false};
      if(!e.shiftKey) levels.splice(0,levels.length,rule); else if(i<0) levels.push(rule); else levels[i]=rule;
      render();
      head.querySelector('[data-key="'+key+'"]')?.focus();
    };
    th.append(button);head.append(th);
  }
}

function drawSortLevels(page,columns,levels,numeric,render){
    const editor=page.querySelector('.age-levels');
    editor.replaceChildren();
    levels.forEach((rule,i)=>{
      const line=document.createElement('div'), field=document.createElement('select'), order=document.createElement('select');
      line.className='age-tools';
      field.className=order.className='wh-select';
      field.setAttribute('aria-label','第'+(i+1)+'排序列');order.setAttribute('aria-label','第'+(i+1)+'排序方向');
      for(const [key,label] of columns) if(key===rule.key||!levels.some(l=>l.key===key))field.add(new Option(label,key));
      field.value=rule.key;
      const descriptions=numeric(rule.key)?['从小到大','从大到小']:['snapshotDate','orderDate'].includes(rule.key)?['从旧到新','从新到旧']:['升序 A–Z','降序 Z–A'];
      descriptions.forEach((v,j)=>order.add(new Option(v,String(j))));
      order.value=rule.descending?'1':'0';
      field.onchange=()=>{rule.key=field.value;render();};
      order.onchange=()=>{rule.descending=order.value==='1';render();};
      line.append('第 '+(i+1)+' 条',field,order);
      function action(label,disabled,run){
        const btn=document.createElement('button');btn.type='button';btn.className='wh-btn';btn.textContent=label;btn.disabled=disabled;
        btn.onclick=()=>{run();render();};line.append(btn);
      }
      action('上移',i===0,()=>{[levels[i-1],levels[i]]=[levels[i],levels[i-1]];});
      action('下移',i===levels.length-1,()=>{[levels[i+1],levels[i]]=[levels[i],levels[i+1]];});
      action('移除',false,()=>levels.splice(i,1));
      editor.append(line);
    });
    page.querySelector('.age-add').disabled=levels.length===columns.length;
  }
