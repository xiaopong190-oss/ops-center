const STATUS_META = {
  delayed: { text: '延迟到达', cls: 'pill-red', priority: 0 },
  overdue: { text: '未到已逾期', cls: 'pill-red', priority: 1 },
  unknown: { text: '未知 / 缺事件', cls: 'pill-muted', priority: 2 },
  in_transit: { text: '在途', cls: 'pill-amber', priority: 3 },
  on_time: { text: '符合预期', cls: 'pill-green', priority: 4 },
  early: { text: '提前到达', cls: 'pill-cyan', priority: 5 }
};

const FEE_STATUS_LABELS = {
  verified: { text: '已核扣款', cls: 'pill-red' },
  pending_review: { text: '待核查', cls: 'pill-amber' },
  disputed: { text: '有争议(不扣应付)', cls: 'pill-amber' },
  reversed: { text: '已冲销', cls: 'pill-cyan' }
};

const EVENT_SOURCE_LABELS = {
  signed: '签收单 (signed)',
  carrier_pod: '承运商 POD (carrier_pod)',
  unknown: '来源缺失（未知）'
};

const SHIPMENT_PAGE_SIZE = 500;

let state = {
  overview: null,
  shipments: [],
  shipmentTotal: 0,
  shipmentOffset: 0,
  loadingMore: false,
  batches: [],
  carriers: [],
  fees: [],
  statements: [],
  ratings: [],
  selectedKey: null
};

const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function shipmentKey(s) {
  return `${s.sid}:${s.fbaShipmentId}`;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function showBanner(message, isError = false) {
  const el = document.getElementById('status-banner');
  el.hidden = false;
  el.className = `status-banner${isError ? ' is-error' : ''}`;
  el.textContent = message;
}

function clearBanner() {
  const el = document.getElementById('status-banner');
  el.hidden = true;
}

function escHtml(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function parseIsoDayMs(isoDay) {
  if (!isoDay || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null;
  const [y, m, d] = isoDay.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function sortShipmentsAnomalyFirst(list) {
  return [...list].sort((a, b) => {
    const pa = STATUS_META[a.arrival?.status]?.priority ?? 9;
    const pb = STATUS_META[b.arrival?.status]?.priority ?? 9;
    if (pa !== pb) return pa - pb;
    const da = Number(a.arrival?.deviationDays ?? 0);
    const db = Number(b.arrival?.deviationDays ?? 0);
    if (da !== db) return db - da;
    if (a.settlementBlocked !== b.settlementBlocked) return a.settlementBlocked ? -1 : 1;
    return String(a.fbaShipmentId).localeCompare(String(b.fbaShipmentId));
  });
}

function ensureSelection() {
  if (!state.shipments.length) {
    state.selectedKey = null;
    return null;
  }
  const current = state.shipments.find(s => shipmentKey(s) === state.selectedKey);
  if (current) return current;
  // Default focus: highest-deviation delayed shipment (e.g. +30d anomaly in 5-shipment plan)
  const sorted = sortShipmentsAnomalyFirst(state.shipments);
  const preferred = sorted.find(s => s.arrival?.status === 'delayed' && s.planId) || sorted[0];
  state.selectedKey = preferred ? shipmentKey(preferred) : null;
  return preferred || null;
}

function getSelectedShipment() {
  return state.shipments.find(s => shipmentKey(s) === state.selectedKey) || null;
}

function selectShipment(key) {
  state.selectedKey = key;
  renderHero();
  renderShipmentRail();
  renderSelectedDetail();
}

function mergeShipmentsDedup(existing, incoming) {
  const map = new Map();
  for (const s of existing) map.set(shipmentKey(s), s);
  for (const s of incoming) map.set(shipmentKey(s), s);
  return [...map.values()];
}

let viewGeneration = 0;
function accountQuery() {
  return 'account=' + encodeURIComponent(document.getElementById('filter-account').value || 'all');
}
function shipmentScopeParams(){
  const params=new URLSearchParams(accountQuery());
  if(selectedSite())params.set('sid',selectedSite());
  if(selectedMonth())params.set('month',selectedMonth());
  return params;
}
function shipmentQuery() {
  const value = document.getElementById('filter-status').value;
  const params = shipmentScopeParams();
  params.set(/^[A-Z_]+$/.test(value) ? 'sourceStatus' : 'status', value);
  if (document.getElementById('filter-expense').checked) params.set('pendingExpense','1');
  params.set('search', document.getElementById('filter-search').value.trim());
  return params.toString();
}
async function refreshAll({background=false,reuseBoard=false}={}) {
  const generation = ++viewGeneration;
  const scope = accountQuery();
  const sid=selectedSite();
  const month=selectedMonth();
  const changedScope=state.boardScope!==scope || (state.siteSid||'')!==sid || (state.month||'')!==month;
  if(changedScope)showScopeStatus('正在读取…');
  const limit=background?Math.max(SHIPMENT_PAGE_SIZE,state.shipmentOffset):SHIPMENT_PAGE_SIZE;
  try {
    const paths=['overview','carriers','defect-fees','settlements','ratings','inbound-defect-fees'];
    const [reference, shipmentsRes, batchesRes, board] = await Promise.all([
      reuseBoard && state.reference ? state.reference : Promise.all(paths.map(path=>api('/api/logistics/'+path))),
      api(`/api/logistics/shipments?limit=${limit}&offset=0&${shipmentQuery()}`),
      api('/api/logistics/batches?'+shipmentScopeParams()),
      reuseBoard && state.boardScope===scope ? state.accountBoard : api('/api/logistics/board?'+scope)
    ]);
    const [overview,carriersRes,feesRes,stmtsRes,ratingsRes,inboundRes]=reference;
    if (generation !== viewGeneration) return;
    if(background && (document.querySelector('dialog[open]') || state.loadingMore))return;
    if(background && !changedScope && [[overview,state.overview],[board,state.accountBoard],[shipmentsRes.items,state.shipments],
      [batchesRes.batches,state.batches],[carriersRes.carriers,state.carriers],[feesRes.fees,state.fees],
      [stmtsRes.statements,state.statements],[ratingsRes.samplePeriod,state.ratingPeriod],[ratingsRes.ratings,state.ratings],[inboundRes.lines,state.inboundFees],[inboundRes.placement,state.placement]]
      .every(([latest,previous])=>JSON.stringify(latest)===JSON.stringify(previous)))return;
    const select = document.getElementById('filter-account');
    const chosen = select.value;
    select.replaceChildren(new Option('全部账号', 'all'), ...(overview.accounts || []).map(a =>
      new Option(a.shops.split(',').join(' / ') + '（' + a.id + '，' + a.count + ' 票）', a.id)));
    if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    else if (chosen !== 'all') return refreshAll();
    updateSiteOptions(select.value,board.rows,sid);
    updateMonthOptions(overview.retention,board.rows);
    if(selectedSite()!==sid || selectedMonth()!==month)return refreshAll();
    const visibleBoard=boardForScope(board,inboundRes.lines || [],sid,month);
    const firstPage = mergeShipmentsDedup([], shipmentsRes.items || []);
    state = {
      ...state,
      reference, overview, accountBoard:board, boardScope:scope, siteSid:sid, month, board:visibleBoard,
      monthShipmentKeys:month?new Set(visibleBoard.rows.map(r=>shipmentRef(r.sid,r.id))):null,
      shipments: firstPage,
      pendingExpenseCount: shipmentsRes.pendingExpenseCount,
      shipmentTotal: Number(shipmentsRes.total ?? firstPage.length),
      shipmentOffset: (shipmentsRes.items || []).length,
      loadingMore: false,
      batches: batchesRes.batches || [],
      carriers: carriersRes.carriers || [],
      fees: feesRes.fees || [],
      inboundFees:inboundRes.lines || [],
      placement:inboundRes.placement,
      statements: stmtsRes.statements || [],
      ratingPeriod: ratingsRes.samplePeriod,
      ratings: ratingsRes.ratings || []
    };
    ensureSelection();
    renderOverview();
    renderHero();
    renderShipmentRail();
    renderSelectedDetail();
    renderDefects();
    renderStatements();
    renderRatings();
    renderPlacement();
    renderModuleSummary();
    renderSiteOverview();
  } catch (err) {
    if(generation!==viewGeneration)return;
    if(changedScope)showScopeStatus('读取失败');
    showBanner(`加载失败：${err.message}`, true);
  }
}

async function loadNextShipmentsPage() {
  if (state.loadingMore || state.shipments.length >= state.shipmentTotal) return;
  const generation = viewGeneration;
  state.loadingMore = true;
  const btn = document.getElementById('btn-load-more');
  if (btn) { btn.disabled = true; btn.textContent = '加载中…'; }
  try {
    const res = await api(`/api/logistics/shipments?limit=${SHIPMENT_PAGE_SIZE}&offset=${state.shipmentOffset}&${shipmentQuery()}`);
    if (generation !== viewGeneration) return;
    const incoming = res.items || [];
    state.shipments = mergeShipmentsDedup(state.shipments, incoming);
    state.shipmentTotal = Number(res.total ?? state.shipmentTotal);
    state.shipmentOffset += incoming.length;
    state.pendingExpenseCount = res.pendingExpenseCount;
    // Preserve current selection; only pick default if nothing was selected yet
    ensureSelection();
    renderOverview();
    renderHero();
    renderShipmentRail();
    renderSelectedDetail();
  } catch (err) {
    showBanner(`加载下一页失败：${err.message}`, true);
  } finally {
    if (generation !== viewGeneration) return;
    state.loadingMore = false;
    if (btn) { btn.disabled = false; btn.textContent = '加载下一页'; }
  }
}

function renderOverview() {
  const o = state.overview;
  const badge = document.getElementById('mode-badge');
  const meta = document.getElementById('logistics-meta');
  const isLive = o.dataMode === 'live';
  badge.className = isLive ? 'mode-badge is-live' : 'mode-badge';
  badge.textContent = isLive ? '真实领星同步'
    : o.dataMode === 'demo' ? '测试数据'
    : o.liveConfigured ? '领星待同步' : '领星未配置';

  const syncText = o.lastSuccessfulSyncAt
    ? '货件最近同步成功 '+new Date(o.lastSuccessfulSyncAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）'
    : o.lastSyncedAt ? '最近货件采集 '+new Date(o.lastSyncedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）' : '尚未同步';
  meta.textContent = `结算时区 ${o.config?.settlementTimezone || 'Asia/Shanghai'} · ${syncText}${o.retention ? " · 近半年货件（创建日期 " + o.retention.start + " 至 " + o.retention.end + "）" : ""}${o.automaticUpdates ? " · 领星物流每 24 小时同步一次" + (o.automaticUpdates.error ? "（货件同步失败）" : "") : ""}`;
  if (o.monthlyCloseSource) meta.textContent += ' · ' + o.monthlyCloseSource;

  const anomalies = state.board.rows.filter(row=>row.anomaly).length;
  const blocked = state.board.rows.filter(row=>row.blocked).length;
  document.getElementById('kpi-shipments').textContent = String(state.board.rows.length);
  document.getElementById('kpi-anomalies').textContent = String(anomalies);
  document.getElementById('kpi-blocked').textContent = String(blocked);
  document.getElementById('tab-count-fees').textContent = String(o.defectRecordCount ?? ((o.feeCount ?? 0) + (state.inboundFees?.length || 0)));
  document.getElementById('tab-count-stmts').textContent = String(o.statementCount ?? 0);
}

/* =========================================================================
   等距立体货运场景 Canvas 渲染器（不透明三面明暗、叠放波纹集装箱、货运卡车、带屋顶装卸门 FBA 仓与流光轨迹）
   ========================================================================= */
const isoSceneState = {
  status: 'unknown',
  isAnomaly: false,
  originLabel: '起运港堆场',
  carrierLabel: '待同步',
  destLabel: '目的 FBA 仓',
  delayText: '',
  rafId: null
};

function isoProject(x, y, z, ox, oy) {
  return {
    x: ox + (x - y) * 0.866,
    y: oy + (x + y) * 0.44 - z
  };
}

function fillPoly(ctx, pts, fill, stroke = null, lineWidth = 1) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}

function drawIsoBox(ctx, x, y, z, dx, dy, dz, colors, ox, oy) {
  const p = (px, py, pz) => isoProject(px, py, pz, ox, oy);
  // Ground cast shadow
  if (z === 0) {
    fillPoly(ctx, [
      p(x + 4, y + 4, 0), p(x + dx + 8, y + 4, 0),
      p(x + dx + 8, y + dy + 8, 0), p(x + 4, y + dy + 8, 0)
    ], 'rgba(2, 6, 16, 0.52)');
  }
  // Right-front face (+x face)
  fillPoly(ctx, [
    p(x + dx, y, z), p(x + dx, y + dy, z),
    p(x + dx, y + dy, z + dz), p(x + dx, y, z + dz)
  ], colors.right, colors.stroke || 'rgba(15, 23, 42, 0.55)', 0.9);
  // Left-front face (+y face)
  fillPoly(ctx, [
    p(x, y + dy, z), p(x + dx, y + dy, z),
    p(x + dx, y + dy, z + dz), p(x, y + dy, z + dz)
  ], colors.left, colors.stroke || 'rgba(15, 23, 42, 0.55)', 0.9);
  // Top face (+z face)
  fillPoly(ctx, [
    p(x, y, z + dz), p(x + dx, y, z + dz),
    p(x + dx, y + dy, z + dz), p(x, y + dy, z + dz)
  ], colors.top, colors.stroke || 'rgba(255, 255, 255, 0.16)', 0.9);
}

function drawCorrugatedContainer(ctx, x, y, z, dx, dy, dz, palette, ox, oy) {
  drawIsoBox(ctx, x, y, z, dx, dy, dz, palette, ox, oy);
  const p = (px, py, pz) => isoProject(px, py, pz, ox, oy);
  // Vertical corrugation ribs on the long +y face
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.24)';
  ctx.lineWidth = 1.2;
  const ribStep = 7;
  for (let rx = x + ribStep; rx < x + dx - 3; rx += ribStep) {
    const a = p(rx, y + dy, z + 2);
    const b = p(rx, y + dy, z + dz - 2);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  // Double container doors + locking bars on the +x end face
  const midY = y + dy / 2;
  const d1 = p(x + dx, midY, z + 1);
  const d2 = p(x + dx, midY, z + dz - 1);
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.65)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.moveTo(d1.x, d1.y); ctx.lineTo(d2.x, d2.y); ctx.stroke();
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
  ctx.lineWidth = 1;
  for (const offset of [-4, 4]) {
    const l1 = p(x + dx, midY + offset, z + 3);
    const l2 = p(x + dx, midY + offset, z + dz - 3);
    ctx.beginPath(); ctx.moveTo(l1.x, l1.y); ctx.lineTo(l2.x, l2.y); ctx.stroke();
  }
}

function drawIsoTruck(ctx, x, y, isAnomaly, ox, oy) {
  const p = (px, py, pz) => isoProject(px, py, pz, ox, oy);
  // Chassis shadow
  fillPoly(ctx, [
    p(x - 2, y + 2, 0), p(x + 70, y + 2, 0),
    p(x + 70, y + 28, 0), p(x - 2, y + 28, 0)
  ], 'rgba(2, 6, 16, 0.58)');
  // Trailer container
  const trailerPalette = isAnomaly
    ? { top: '#fb7185', left: '#e11d48', right: '#9f1239' }
    : { top: '#38bdf8', left: '#0284c7', right: '#075985' };
  drawCorrugatedContainer(ctx, x, y, 6, 46, 22, 24, trailerPalette, ox, oy);
  // Truck tractor cab in front (+x)
  drawIsoBox(ctx, x + 48, y + 2, 5, 16, 18, 19, {
    top: '#e2e8f0', left: '#94a3b8', right: '#64748b'
  }, ox, oy);
  // Windshield on cab +x face
  fillPoly(ctx, [
    p(x + 64, y + 4, 14), p(x + 64, y + 18, 14),
    p(x + 64, y + 18, 22), p(x + 64, y + 4, 22)
  ], '#0f172a', '#38bdf8', 0.9);
  // Wheels along +y side
  for (const wx of [x + 10, x + 22, x + 56]) {
    const wc = p(wx, y + 22, 4);
    ctx.beginPath();
    ctx.ellipse(wc.x, wc.y, 4.5, 5.5, 0.35, 0, Math.PI * 2);
    ctx.fillStyle = '#090d16';
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}

function drawFbaWarehouse(ctx, x, y, isAnomaly, ox, oy) {
  const dx = 76, dy = 64, dz = 38;
  const p = (px, py, pz) => isoProject(px, py, pz, ox, oy);
  // Main warehouse solid body
  drawIsoBox(ctx, x, y, 0, dx, dy, dz, {
    top: '#1e293b',
    left: '#1e3a5f',
    right: '#132540',
    stroke: 'rgba(148, 163, 184, 0.32)'
  }, ox, oy);

  // Pitched gabled roof (2 opaque shaded slopes)
  const ridgeZ = dz + 20;
  const midY = y + dy / 2;
  const roofAccent = isAnomaly ? '#f59e0b' : '#10b981';
  const roofDark = isAnomaly ? '#b45309' : '#047857';
  // Back slope
  fillPoly(ctx, [
    p(x - 3, y - 2, dz), p(x + dx + 3, y - 2, dz),
    p(x + dx + 3, midY, ridgeZ), p(x - 3, midY, ridgeZ)
  ], roofDark, 'rgba(255, 255, 255, 0.16)', 0.9);
  // Front slope
  fillPoly(ctx, [
    p(x - 3, y + dy + 2, dz), p(x + dx + 3, y + dy + 2, dz),
    p(x + dx + 3, midY, ridgeZ), p(x - 3, midY, ridgeZ)
  ], roofAccent, 'rgba(255, 255, 255, 0.25)', 1);
  // Front gable triangle (+x end)
  fillPoly(ctx, [
    p(x + dx, y, dz), p(x + dx, y + dy, dz), p(x + dx, midY, ridgeZ)
  ], '#1e293b', 'rgba(255, 255, 255, 0.18)', 0.9);

  // 3 Loading dock bays with roll-up doors on the +y front wall
  for (let i = 0; i < 3; i++) {
    const bx = x + 10 + i * 21;
    fillPoly(ctx, [
      p(bx, y + dy, 0), p(bx + 14, y + dy, 0),
      p(bx + 14, y + dy, 17), p(bx, y + dy, 17)
    ], '#060c18', '#475569', 1);
    // Horizontal roll-up slats
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 0.8;
    for (let sz = 5; sz <= 14; sz += 4) {
      const a = p(bx + 1, y + dy, sz);
      const b = p(bx + 13, y + dy, sz);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    // Yellow dock safety canopy stripe
    fillPoly(ctx, [
      p(bx - 1, y + dy, 17), p(bx + 15, y + dy, 17),
      p(bx + 15, y + dy, 19.5), p(bx - 1, y + dy, 19.5)
    ], '#fbbf24');
  }

  // Rooftop "FBA" sign block
  const signPt = p(x + dx / 2, midY, ridgeZ + 6);
  ctx.fillStyle = 'rgba(7, 13, 25, 0.9)';
  ctx.strokeStyle = roofAccent;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(signPt.x - 22, signPt.y - 11, 44, 18, 5);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 10.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('FBA', signPt.x, signPt.y + 1.5);
}

function drawCallout(ctx, pt, text, borderColor, textColor = '#eaf1fb') {
  ctx.font = '600 11.5px "Noto Sans SC", system-ui, sans-serif';
  const w = Math.max(66, ctx.measureText(text).width + 18);
  const h = 23;
  const rx = pt.x - w / 2;
  const ry = pt.y - h / 2;
  ctx.fillStyle = 'rgba(6, 12, 24, 0.92)';
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(rx, ry, w, h, 7);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, pt.x, pt.y + 0.5);
}

function renderIsoFreightCanvas(ts = 0) {
  const canvas = document.getElementById('iso-freight-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = 680, H = 360;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
    canvas.width = W * dpr;
    canvas.height = H * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const ox = 248;
  const oy = 112;
  const p = (x, y, z = 0) => isoProject(x, y, z, ox, oy);
  const isAnom = isoSceneState.isAnomaly;


  // 1. Isometric base deck with thickness
  drawIsoBox(ctx, -30, -30, -10, 410, 170, 10, {
    top: '#0c162b', left: '#081021', right: '#060c1a', stroke: 'rgba(34, 211, 238, 0.25)'
  }, ox, oy);

  // Grid lines on deck
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.09)';
  ctx.lineWidth = 1;
  for (let gx = -20; gx <= 370; gx += 30) {
    const a = p(gx, -28, 0), b = p(gx, 138, 0);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (let gy = -20; gy <= 130; gy += 30) {
    const a = p(-28, gy, 0), b = p(378, gy, 0);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }

  // 2. Freight route lane from Origin Yard to Destination FBA Warehouse
  const roadY1 = 56, roadY2 = 88;
  fillPoly(ctx, [
    p(30, roadY1, 0.5), p(300, roadY1, 0.5),
    p(300, roadY2, 0.5), p(30, roadY2, 0.5)
  ], 'rgba(15, 28, 52, 0.95)', 'rgba(34, 211, 238, 0.32)', 1);

  // Luminous flowing trajectory beam
  const trackY = 72;
  const startPt = p(52, trackY, 1.5);
  const endPt = p(286, trackY, 1.5);
  const grad = ctx.createLinearGradient(startPt.x, startPt.y, endPt.x, endPt.y);
  grad.addColorStop(0, '#0284c7');
  grad.addColorStop(0.5, isAnom ? '#fbbf24' : '#22d3ee');
  grad.addColorStop(1, isAnom ? '#f43f5e' : '#34d399');
  ctx.strokeStyle = grad;
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(startPt.x, startPt.y); ctx.lineTo(endPt.x, endPt.y); ctx.stroke();

  // 3. Origin Stacked Corrugated Containers (2 tiers: 2 bottom + 1 top)
  drawCorrugatedContainer(ctx, -10, 12, 0, 56, 24, 22, { top: '#0ea5e9', left: '#0369a1', right: '#0c4a6e' }, ox, oy);
  drawCorrugatedContainer(ctx, -10, 42, 0, 56, 24, 22, { top: '#14b8a6', left: '#0f766e', right: '#115e59' }, ox, oy);
  drawCorrugatedContainer(ctx, -4, 22, 22, 48, 24, 20, { top: '#38bdf8', left: '#0284c7', right: '#075985' }, ox, oy);

  // 4. Mid-route Isometric Freight Truck
  const truckX = 140;
  drawIsoTruck(ctx, truckX, 60, isAnom, ox, oy);

  // 5. Destination FBA Warehouse (gabled roof + 3 loading docks)
  drawFbaWarehouse(ctx, 266, 26, isAnom, ox, oy);

  // The beacon follows the selected object, independent of shipment position.
  if(!journeyShipment)return;
  const beacon = journeyPoint==='origin'?p(16,40,1):journeyPoint==='transport'?p(truckX+34,70,1):p(298,96,1);
  const pulseR = reducedMotion ? 16 : 8 + ((ts / 1400) % 1) * 20;
  const pulseAlpha = reducedMotion ? 0.55 : Math.max(0, 0.85 - ((ts / 1400) % 1) * 0.85);
  ctx.strokeStyle = isAnom ? `rgba(244, 63, 94, ${pulseAlpha})` : `rgba(52, 211, 153, ${pulseAlpha})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(beacon.x, beacon.y, pulseR, pulseR * 0.52, 0, 0, Math.PI * 2);
  ctx.stroke();


}

function startIsoAnimation() {
  if (isoSceneState.rafId) cancelAnimationFrame(isoSceneState.rafId);
  if (reducedMotion) {
    renderIsoFreightCanvas(0);
    return;
  }
  const tick = ts => {
    renderIsoFreightCanvas(ts);
    isoSceneState.rafId = requestAnimationFrame(tick);
  };
  isoSceneState.rafId = requestAnimationFrame(tick);
}

const drill={focused:false,group:'receipt',filter:'',page:0};
const detailHeads={anomaly:['货件号','店铺名称','异常原因','领星运输状态','时效结果','偏差天数','收货结果','少收 / 超收'],timing:['货件号','店铺名称','领星运输状态','实际出库','实际到港','承诺最晚到仓','实际到仓','时效结果','偏差天数'],freight:['货件号','店铺名称','分摊状态','实际分摊运费（CNY）','领星发货单','领星货件状态','收货结果'],receipt:['货件号','店铺名称','收货结果','申报','实发','已收','少收 / 超收'],transport:['货件号','店铺名称','领星运输状态','FBA 收货','已收件数','最近确认地点','目的仓','指定物流商'],expense:['货件号','店铺名称','费用状态','发货单实际运费','待补项目','领星发货单','商品分摊（CNY）','头程单价','计费重量 / 体积','本机运费','本机附加费','操作'],defect:['原始货件号','店铺','入账日期','账单金额','结算编号','交易行 ID'],partner:['货件号','店铺名称','物流商','配合情况','跟进记录']};
function drillHref(group,filter='',account=document.getElementById('filter-account').value||'all'){
  const params=new URLSearchParams({group,filter,account});
  if(selectedSite())params.set('site',selectedSite());
  if(selectedMonth())params.set('month',selectedMonth());
  return '#ledger?'+params;
}
function resultLink(label,group,filter=''){
  return '<a class="result-link" href="'+escHtml(drillHref(group,filter))+'">'+escHtml(label)+'</a>';
}
function drillRows(group){
  if(group==='defect')return scopedInboundFees();
  if(group==='anomaly')return state.board.rows.filter(row=>shipmentAnomalyReasons(row).length);
  return state.board.rows;
}
function sourceFreightStatus(r){
  if(!state.board.freightSyncedAt)return '待同步';
  if(r.expense.sourceFreight==null)return '未见分摊';
  return Number(r.expense.sourceFreight)>0?'已分摊':Number(r.expense.sourceFreight)===0?'分摊为零':'负数调整';
}
function isMoving(r) {
  return r.status==='SHIPPED' || r.status==='IN_TRANSIT';
}
function transportReceipt(r) {
  if (r.received == null) return '数量待核';
  return r.received > 0 ? '已有接收' : '尚无接收';
}
const dispatchedStatuses=new Set(['SHIPPED','IN_TRANSIT','DELIVERED','CHECKED_IN','RECEIVING','CLOSED']);
const timingLabels={early:'提前到仓',on_time:'准时到仓',delayed:'迟到已到仓',overdue:'逾期未到仓',in_transit:'未到仓未逾期',unknown:'时效待核'};
function timingKeys(row){
  const timing=timingLabels[row.arrivalStatus]||timingLabels.unknown;
  const keys=[timing];
  if(row.shippedAt || dispatchedStatuses.has(row.status))keys.push('已发运');
  if(row.portArrivedAt)keys.push('已确认到港');
  if(['early','delayed','overdue'].includes(row.arrivalStatus))keys.push('时效偏差');
  if(row.arrivalStatus==='delayed' && row.deviationDays>=30)keys.push('迟到 ≥30 天');
  return keys;
}
const dispatchIssues=['未关联发货单','未录入运费','已录入未分摊'];
const anomalyReasons=['到仓时效异常','收货数量差异','已录入未分摊'];
function shipmentAnomalyReasons(row){
  const reasons=[];
  if(row.anomaly || ['delayed','overdue'].includes(row.arrivalStatus))reasons.push(anomalyReasons[0]);
  if(['超收','SKU 收货差异'].includes(row.receipt) || (row.status==='CLOSED' && row.short>0))reasons.push(anomalyReasons[1]);
  if(row.expense.dispatchStatus==='已录入未分摊')reasons.push('已录入未分摊');
  return reasons;
}
function detailKeys(g,r){
  if(g==='anomaly')return ['全部异常',...shipmentAnomalyReasons(r)];
  if(g==='timing')return timingKeys(r);
  if(g==='freight'){
    const status=sourceFreightStatus(r);
    return ['分摊为零','未见分摊'].includes(status)?[status,'待核头程']:[status];
  }
  if(g==='transport')return [r.status,transportReceipt(r),...(isMoving(r)?[r.location?'已确认地点':'地点待确认']:[])].filter(Boolean);
  if(g==='expense'){
    const status=r.expense.dispatchStatus;
    return r.total==null?[status,'待补录']:[status,'已核算','已核算 '+r.currency];
  }
  return [g==='receipt'?r.receipt:g==='partner'?r.response:r.currency];
}
const ledgerOrder=new Intl.Collator('zh-CN',{numeric:true});
let ledgerSort=[], ledgerFilters=new Map();
function resetLedgerTools(){
  ledgerSort=[];
  ledgerFilters.clear();
  document.getElementById('ledger-pending').checked=false;
  drill.page=0;
}
function ledgerValues(group,r){
  let cells;
  const shop=r.shop && r.shop!==r.sid?r.shop:'店铺名待同步（'+r.sid+'）';
  if(group==='freight'){
    const refs=new Set([...r.expense.dispatchRefs.split(','), ...(r.expense.sourceRefs || '').split(','), ...r.legs.map(l=>l.shipmentSn)]
      .map(sn=>String(sn || '').trim()).filter(sn=>/^SP/i.test(sn)));
    const emptyAmount=state.board.freightSyncedAt ? '未查到分摊' : '待同步';
    cells=[shop,sourceFreightStatus(r),r.expense.sourceFreight ?? emptyAmount,
      [...refs].join(' / ') || '暂未关联',sourceStatusLabels.get(r.status) || r.status,r.receipt];
  }
  if(group==='timing')cells=[shop,sourceStatusLabels.get(r.status)||r.status,r.shippedAt,r.portArrivedAt,r.promisedEnd,r.arrivalDay,
    timingLabels[r.arrivalStatus]||timingLabels.unknown,r.deviationDays];
  if(group==='anomaly')cells=[shop,shipmentAnomalyReasons(r).join('、'),sourceStatusLabels.get(r.status)||r.status,
    timingLabels[r.arrivalStatus]||timingLabels.unknown,r.deviationDays,r.receipt,(r.short??'—')+' / '+(r.excess??'—')];
  if(group==='receipt')cells=[shop,r.receipt,r.declared,r.shipped,r.received,(r.short??'—')+' / '+(r.excess??'—')];
  if(group==='transport')cells=[shop,sourceStatusLabels.get(r.status)||r.status,transportReceipt(r),r.received,r.location||'地点待确认',r.fc,r.carriers];
  if(group==='expense')cells=[shop,r.expense.dispatchStatus,r.total==null?'—':r.currency+' '+r.total,
    r.missing.join('、'),r.expense.dispatchRefs,r.expense.sourceFreight,
    r.expense.unitPrice,r.expense.weight,r.expense.directFreight,r.expense.otherFee,''];
  if(group==='defect')cells=[r.shop,r.posted_at.slice(0,10),r.currency+' '+r.amount,r.settlement_id,r.line_id];
  if(group==='partner')cells=[shop,r.carriers,r.response,r.memo];
  return [r.source_ref||r.id,...cells].map(v=>v==null||v===''?'—':String(v));
}
const expenseFields=['unitPrice','manualWeight','directFreight','otherFee'];
const expenseActionColumn=detailHeads.expense.length-1;
const firstExpenseInput=expenseActionColumn-expenseFields.length;
const expenseDrafts=new Map();
function freightOrder(legs, id) {
  const orders = [...new Set(legs.map(l => l.shipmentSn).filter(n => n && n !== id))];
  return orders.length === 1 && /^SP/i.test(orders[0]) ? orders[0] : '';
}
function expenseCell(row,index){
  const exp=row.expense,key=JSON.stringify([row.sid,row.id]);
  if(!exp)return '—';
  const draft=expenseDrafts.get(key);
  const target=freightOrder(row.legs,row.id);
  const ready=target && !draft && exp.freight!=null && (exp.directFreight!=null || (exp.unitPrice!=null && exp.weight!=null));
  const hintText=!target?'需关联唯一领星 SP 发货单':!ready?'先保存直接物流费或单价与计费重量':'可写回 '+target+' 的实际物流费 '+exp.currency+' '+exp.freight+'；提交后回读核对';
  if(index===expenseActionColumn)return '<button type="button" class="btn btn-secondary btn-sm" data-save-expense '+(!draft?'disabled':'')+'>保存</button>'+
    '<button type="button" class="btn btn-secondary btn-sm" data-discard-expense '+(!draft?'hidden':'')+'>撤销编辑</button>'+
    '<span class="freight-tip" tabindex="0" aria-label="'+escHtml(hintText)+'"><button type="button" class="btn btn-secondary btn-sm" data-write-freight="'+escHtml(target)+'" '+(ready?'':'disabled')+'>写回领星</button><span role="tooltip">'+escHtml(hintText)+'</span></span>';
  const field=expenseFields[index-firstExpenseInput];
  const value=(draft||exp)[field]??'';
  const hint=field==='manualWeight'?(exp.manualWeight==null && exp.weight!=null?'领星 '+exp.weight:'待录入'):
    field==='directFreight'?'留空按单价计算':field==='otherFee'?'选填':'待录入';
  const unit=field==='unitPrice'?exp.currency+'/'+exp.unit:field==='manualWeight'?exp.unit:exp.currency;
  const missing=field==='directFreight' && exp.dispatchStatus==='未录入运费' && !exp.freight;
  const tip=['directFreight','unitPrice','manualWeight'].includes(field)?'保存后可在本行将实际物流费写回关联的领星发货单':'';
  return '<label class="ledger-money" title="'+escHtml(tip)+'"><input data-expense="'+field+'" aria-label="'+escHtml(detailHeads.expense[index]+' '+row.id)+'" class="'+(missing?'is-missing':'')+'" inputmode="decimal" value="'+escHtml(value)+'" placeholder="'+escHtml(hint)+'"><small>'+escHtml(unit)+'</small></label>';
}
function carrierControls(row){
  if(!row.legs?.length)return escHtml(row.carriers||'无运输段');
  return row.legs.map((leg,index)=>{
    const options=state.carriers.map(c=>'<option value="'+escHtml(c.id)+'"'+(c.id===leg.binding?.carrierId?' selected':'')+'>'+escHtml(c.name)+'</option>');
    if(leg.binding && !state.carriers.some(c=>c.id===leg.binding.carrierId)){
      options.unshift('<option selected disabled value="'+escHtml(leg.binding.carrierId)+'">'+escHtml(leg.carrier)+'（已移出名录）</option>');
    }
    return '<label class="ledger-carrier">'+(row.legs.length>1?escHtml([leg.shipmentSn && leg.shipmentSn!==row.id?'发货单 '+leg.shipmentSn:'运输段 '+(index+1),leg.tracking||'运单号待补'].join(' · ')):'')+
      '<select data-leg="'+escHtml(leg.id)+'" aria-label="'+escHtml(row.id+' 指定物流商 '+(leg.tracking||''))+'">'+
      '<option value="">'+escHtml(leg.source||'未指定物流商')+'（领星）</option>'+options.join('')+'</select></label>';
  }).join('');
}
function ledgerFilterValues(group,item,col){
  if(group==='anomaly' && col===2)return shipmentAnomalyReasons(item.r);
  if(group==='expense' && col===4)return item.r.missing.length?item.r.missing:['无需补录'];
  if(group==='transport' && col===7 && item.r.legs?.length)return item.r.legs.map(l=>l.carrier||'—');
  return [item.values[col]];
}
function compareLedger(group,a,b,col){
  if(((group==='freight' && col===3)||(group==='expense' && col===6)) && a.r.expense.sourceFreight!=null && b.r.expense.sourceFreight!=null)return Number(a.r.expense.sourceFreight)-Number(b.r.expense.sourceFreight);
  if((group==='expense'||group==='defect') && col===3){
    const field=group==='expense'?'total':'amount';
    if(a.r[field]!=null && b.r[field]!=null)return ledgerOrder.compare(a.r.currency,b.r.currency)||Number(a.r[field])-Number(b.r[field]);
  }
  if(((group==='timing' && col===8)||(group==='anomaly' && col===5)) && a.r.deviationDays!=null && b.r.deviationDays!=null)return a.r.deviationDays-b.r.deviationDays;
  return ledgerOrder.compare(a.values[col],b.values[col]);
}
function renderLedger(){
  if(!state.board)return;
  const {group,filter}=drill,rows=drillRows(group);
  const keys=new Set(rows.flatMap(r=>detailKeys(group,r)));
  if(group==='transport' && !rows.some(r=>isMoving(r) && r.location)) keys.delete('地点待确认');
  if(filter)keys.add(filter);
  document.getElementById('ledger-group').value=group;
  const sel=document.getElementById('ledger-filter');
  sel.replaceChildren(new Option('全部',''),...[...keys].sort().map(k=>new Option(sourceStatusLabels.get(k)||k,k)));sel.value=filter;
  const search=document.getElementById('ledger-search').value.trim().toLowerCase();
  const scoped=rows.filter(r=>!filter||detailKeys(group,r).includes(filter));
  document.getElementById('ledger-pending-label').hidden=group!=='expense';
  const pendingOnly=group==='expense' && document.getElementById('ledger-pending').checked;
  const hideLocation=group==='transport' && !scoped.some(r=>r.location);
  if(hideLocation){ledgerFilters.delete(5); ledgerSort=ledgerSort.filter(s=>s.col!==5);}
  const groupLabel=document.getElementById('ledger-group').selectedOptions[0].textContent;
  const label=filter==='IN_TRANSIT'?'领星在途':sourceStatusLabels.get(filter)||filter;
  document.getElementById('ledger-title').textContent=drill.focused
    ? [groupLabel,label].filter(Boolean).join(' · ') : '履约明细';
  for(const control of ['ledger-group','ledger-filter']){
    document.getElementById(control).closest('label').hidden=drill.focused;
  }
  const items=scoped.map(r=>({r,values:ledgerValues(group,r)}));
  const result=items.filter(item=>[...ledgerFilters].every(([col,val])=>ledgerFilterValues(group,item,col).includes(val))
    && (!pendingOnly||item.r.missing.length>0)
    && (!search||[...item.values,item.r.sid,...(group==='transport'?[item.r.tracking,item.r.locationSource,item.r.eventAt]:[])].some(v=>String(v??'').toLowerCase().includes(search))));
  if(ledgerSort.length)result.sort((a,b)=>{
    for(const {col,dir} of ledgerSort){
      const cmp=compareLedger(group,a,b,col);
      if(cmp)return cmp*dir;
    }
    return 0;
  });
  const pages=Math.max(1,Math.ceil(result.length/50));drill.page=Math.min(drill.page,pages-1);
  const syncedAt=group==='freight'?state.board.freightSyncedAt:group==='expense'?state.board.dispatchSyncedAt:null;
  document.getElementById('ledger-scope').textContent=scopePeriod()+(syncedAt ? ' · 同步于 '+
    new Date(syncedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）' : '');
  const unit=group==='defect'?' 条账单':' 票货件';
  const freightRows=group==='freight'?result.filter(item=>item.r.expense.sourceFreight!=null):[];
  document.getElementById('ledger-total').textContent=scoped.length+unit
    +(group==='expense'&&result.some(item=>item.r.total!=null)?' · 发货单实际运费 '+
      currencyTotals(result.map(item=>item.r).filter(row=>row.total!=null),row=>row.total,1n).map(parts=>parts.join(' ')).join(' / '):'')
    +(freightRows.length?' · 商品头程分摊 CNY '+currencyTotals(freightRows.map(item=>({currency:'CNY',value:item.r.expense.sourceFreight})),r=>r.value,1n)[0][1]:'')
    +(group==='defect'&&result.length?' · 净扣费 '+inboundFeeNet(result.map(item=>item.r)):'')
    +(search||ledgerFilters.size||pendingOnly?' · 匹配 '+result.length+unit:'');
  document.querySelector('.ledger-pages').hidden=pages<=1;
  document.getElementById('ledger-head').innerHTML='<tr>'+detailHeads[group].map((name,col)=>{
    if(hideLocation && col===5)return '';
    if(group==='expense' && col===expenseActionColumn)return '<th scope="col">操作</th>';
    const index=ledgerSort.findIndex(x=>x.col===col),dir=ledgerSort[index]?.dir;
    const attrs=index===0?' aria-sort="'+(dir===1?'ascending':'descending')+'"':'';
    const values=new Set(items.flatMap(item=>ledgerFilterValues(group,item,col)));
    if(ledgerFilters.has(col))values.add(ledgerFilters.get(col));
    const options=[...values].sort(ledgerOrder.compare).map(v=>'<option'+(ledgerFilters.get(col)===v?' selected':'')+'>'+escHtml(v)+'</option>');
    return '<th scope="col"'+attrs+'><button type="button" data-col="'+col+'">'+name+' '+(dir?(dir===1?'↑':'↓')+(ledgerSort.length>1?index+1:''):'↕')+'</button>'+
      '<select aria-label="筛选'+name+'" data-filter-col="'+col+'"><option value="">全部</option>'+options.join('')+'</select></th>';
  }).join('')+'</tr>';
  document.getElementById('ledger-body').innerHTML=result.slice(drill.page*50,drill.page*50+50).map(({r,values})=>{
    const id=r.source_ref||r.id||'—';
    const first=group!=='defect'||r.matched?'<button type="button" class="btn btn-secondary btn-sm" data-sid="'+escHtml(r.sid)+'" data-id="'+escHtml(id)+'">'+escHtml(id)+'</button>':escHtml(id);
    return '<tr data-exp-key="'+escHtml(JSON.stringify([r.sid,r.id]))+'"><td>'+first+'</td>'+values.slice(1).map((v,i)=>{
      if(hideLocation && i===4)return '';
      if(group==='expense' && i+1>=firstExpenseInput)return '<td>'+expenseCell(r,i+1)+'</td>';
      if(group==='transport' && i===6)return '<td>'+carrierControls(r)+'</td>';
      if(group==='transport' && i===4 && r.location)return '<td>'+escHtml(r.location)+'<div class="section-hint">'+escHtml([r.locationSource,r.eventAt && '地点确认时间 '+r.eventAt].filter(Boolean).join(' · '))+'</div></td>';
      if(group==='transport' && i===2 && r.received>0)return '<td>'+escHtml(transportReceipt(r))+'<div class="section-hint">'+escHtml(r.receipt)+'</div></td>';
      return '<td>'+escHtml(v)+'</td>';
    }).join('')+'</tr>';
  }).join('')||'<tr><td colspan="'+(detailHeads[group].length-(hideLocation?1:0))+'">当前条件下暂无明细</td></tr>';
  document.getElementById('ledger-page').textContent=(drill.page+1)+' / '+pages;
  document.getElementById('ledger-prev').disabled=!drill.page;
  document.getElementById('ledger-next').disabled=drill.page===pages-1;
}
function showLogisticsTab(tab){
    for (const b of document.querySelectorAll('.tab-btn')) {
      const active = b === tab;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    }
    for (const panel of document.querySelectorAll('.tab-panel')) {
      panel.hidden = panel.id !== `panel-${tab.dataset.tab}`;
    }
}
function isLedgerHash(){
  return /^#(?:ledger|in-transit)\?/.test(location.hash);
}
async function openLedgerHash(){
  if(!isLedgerHash()||!state.board)return;
  const transit=location.hash.startsWith('#in-transit?');
  const params=new URLSearchParams(location.hash.split('?')[1]);
  const account=document.getElementById('filter-account'), requested=params.get('account');
  const month=params.get('month')||'';
  if(!chooseMonth(month))return showBanner('该月份不在当前货件范围内',true);
  if(requested&&requested!==account.value&&[...account.options].some(o=>o.value===requested)){account.value=requested;document.getElementById('filter-account-site').value='';await refreshAll();}
  const site=document.getElementById('filter-account-site'), requestedSite=params.get('site') || '';
  if(requestedSite!==site.value){
    if(![...site.options].some(o=>o.value===requestedSite))return showBanner('当前账号下找不到该站点',true);
    site.value=requestedSite;
    await refreshAll({reuseBoard:true});
  }else if((state.month||'')!==month){
    await refreshAll({reuseBoard:true});
  }
  const group=transit?'transport':params.get('group');
  drill.group=Object.hasOwn(detailHeads,group)?group:'receipt';
  drill.filter=transit?'IN_TRANSIT':params.get('filter')||'';
  resetLedgerTools();
  drill.focused=params.get('view')!=='all';
  drill.page=0;
  document.getElementById('ledger-search').value='';
  renderLedger();
  showLogisticsTab(document.getElementById('tab-ledger'));
  document.getElementById('panel-ledger').scrollIntoView({block:'start'});
}
async function openShipmentDetail(sid,id){
  const key=sid+':'+id;
  if(!state.shipments.some(s=>shipmentKey(s)===key)){
    document.getElementById('filter-search').value=id;
    document.getElementById('filter-status').value='all';
    document.getElementById('filter-expense').checked=false;
    await refreshAll({reuseBoard:true});
  }
  if(!state.shipments.some(s=>shipmentKey(s)===key))return showBanner('当前范围未匹配该货件',true);
  document.getElementById('tab-fulfillment').click();
  selectShipment(key);
  document.getElementById('shipment-products').scrollIntoView({block:'start'});
}
function bindLedger(){
  document.getElementById('ledger-pending').onchange=()=>{drill.page=0;renderLedger();};
  const head=document.getElementById('ledger-head');
  head.onclick=e=>{
    const button=e.target.closest('[data-col]');
    if(!button)return;
    const col=Number(button.dataset.col),old=ledgerSort.find(x=>x.col===col);
    const entry={col,dir:old?.dir===1?-1:1};
    if(!e.shiftKey)ledgerSort=[entry];
    else if(old)Object.assign(old,entry);
    else ledgerSort.push(entry);
    drill.page=0;renderLedger();
    head.querySelector('[data-col="'+col+'"]').focus();
  };
  head.onchange=e=>{
    const col=Number(e.target.dataset.filterCol);
    if(e.target.value)ledgerFilters.set(col,e.target.value);else ledgerFilters.delete(col);
    drill.page=0;renderLedger();
    head.querySelector('[data-filter-col="'+col+'"]').focus();
  };
  document.getElementById('ledger-clear').onclick=()=>{
    resetLedgerTools();document.getElementById('ledger-search').value='';renderLedger();
  };
  document.getElementById('ledger-body').onchange=async e=>{
    const select=e.target.closest('[data-leg]');
    if(!select)return;
    const leg=state.board.rows.flatMap(r=>r.legs||[]).find(l=>l.id===select.dataset.leg);
    if(!leg)return;
    select.disabled=true;
    try{
      await api('/api/logistics/carriers/bind',{method:'POST',body:JSON.stringify({
        legId:leg.id,carrierId:select.value||null,manualTrackingNo:leg.binding?.manualTrackingNo||null,
        note:leg.binding?.note||null,bindingSource:'manual',operator:'ops-admin'
      })});
      await refreshAll();
      showBanner('服务商已保存到本机台账，尚未写回领星');
    }catch(err){
      select.value=leg.binding?.carrierId||'';select.disabled=false;
      showBanner('服务商绑定失败：'+err.message,true);
    }
  };
  window.addEventListener('hashchange',()=>{if(isLedgerHash())openLedgerHash();else if(!location.hash)document.getElementById('tab-fulfillment').click();});
  document.getElementById('hero-stage').addEventListener('click',e=>{const a=e.target.closest('a.result-link');if(a&&a.hash===location.hash&&!e.ctrlKey&&!e.metaKey){e.preventDefault();openLedgerHash();}});
  for(const key of ['group','filter'])document.getElementById('ledger-'+key).onchange=e=>{
    resetLedgerTools();if(key==='group')drill.filter='';drill[key]=e.target.value;drill.page=0;history.replaceState(null,'',drillHref(drill.group,drill.filter)+'&view=all');renderLedger();
  };
  document.getElementById('ledger-search').oninput=()=>{drill.page=0;renderLedger();};
  for(const [id,n] of [['prev',-1],['next',1]])document.getElementById('ledger-'+id).onclick=()=>{drill.page+=n;renderLedger();};
  document.getElementById('ledger-return').onclick=()=>document.getElementById('tab-fulfillment').click();
  const openRow=e=>{
    const btn=e.target.closest('[data-id]');
    if(btn)return openShipmentDetail(btn.dataset.sid,btn.dataset.id);
  };
  const body=document.getElementById('ledger-body');
  body.oninput=e=>{
    const field=e.target.dataset.expense;
    if(!field)return;
    const tr=e.target.closest('tr'),key=tr.dataset.expKey;
    if(!expenseDrafts.has(key)){
      const [sid,id]=JSON.parse(key);
      const exp=state.board.rows.find(r=>r.sid===sid && r.id===id).expense;
      expenseDrafts.set(key,{...exp,expectedVersion:exp.version});
    }
    expenseDrafts.get(key)[field]=e.target.value;
    tr.querySelector('[data-write-freight]').disabled=true;
    tr.querySelector('[role=tooltip]').textContent='请先保存本行更改';
    tr.querySelector('[data-save-expense]').disabled=false;
    tr.querySelector('[data-discard-expense]').hidden=false;
  };
  body.onclick=async e=>{
    const write=e.target.closest('[data-write-freight]');
    if(write){
      const [sid,id]=JSON.parse(write.closest('tr').dataset.expKey);
      const exp=state.board.rows.find(r=>r.sid===sid&&r.id===id).expense;
      const sn=write.dataset.writeFreight;
      if(!confirm('将 '+id+' 的实际物流费 '+exp.currency+' '+exp.freight+' 写入领星发货单 '+sn+'？'))return;
      write.disabled=true;
      try{
        const result=await api('/api/logistics/write-freight',{method:'POST',body:JSON.stringify({sid,id,sn,version:exp.version,amount:exp.freight,currency:exp.currency})});
        showBanner('领星已回读确认：'+result.sn+' · '+result.currency+' '+result.amount+'，大盘将在下次运费同步后更新');
      }catch(err){showBanner('写回未确认：'+err.message,true);}
      finally{renderLedger();}
      return;
    }
    const button=e.target.closest('[data-save-expense],[data-discard-expense]');
    if(!button)return openRow(e);
    const key=button.closest('tr').dataset.expKey;
    if(button.hasAttribute('data-discard-expense')){expenseDrafts.delete(key);await refreshAll();return;}
    const draft=expenseDrafts.get(key);
    if(!draft)return;
    const [sid,fbaShipmentId]=JSON.parse(key);
    button.closest('tr').querySelectorAll('input,button').forEach(el=>el.disabled=true);
    try{
      const {currency,unit,expectedVersion}=draft;
      const fields=Object.fromEntries(expenseFields.map(k=>[k,draft[k]]));
      await api('/api/logistics/shipment-expense',{method:'POST',body:JSON.stringify({sid,fbaShipmentId,currency,unit,expectedVersion,...fields})});
      expenseDrafts.delete(key);await refreshAll();showBanner(fbaShipmentId+' 的支出已保存到本机台账，尚未写回领星');
    }catch(err){renderLedger();showBanner(err.message,true);}
  };
}
function renderTransportDistribution(rows) {
  const chart=document.getElementById('orbit-distribution');
  const counts=new Map();
  for(const row of rows) counts.set(row.status,(counts.get(row.status)||0)+1);
  const colors={CLOSED:'#84e5c6',RECEIVING:'#98a9ff',SHIPPED:'#ffbf83',IN_TRANSIT:'#70b7dc',READY_TO_SHIP:'#e99caf',DELIVERED:'#bbc780',CHECKED_IN:'#c7a5ec',WORKING:'#81beac'};
  const arcs=[],legend=[];
  let offset=0;
  for(const [status,count] of [...counts].sort((a,b)=>b[1]-a[1])){
    const label=sourceStatusLabels.get(status)||status||'状态待核';
    const color=colors[status]||'#a5b8bd';
    const percent=count/rows.length*100;
    const length=percent-Math.min(0.8,percent/6);
    const href=escHtml(drillHref('transport',status||'')+(status?'':'&view=all'));
    const title=escHtml(label+' '+count+' 票');
    arcs.push('<a href="'+href+'" aria-label="'+title+'"><title>'+title+'</title><circle cx="120" cy="120" r="88" pathLength="100" transform="rotate(-90 120 120)" fill="none" stroke="'+color+'" stroke-width="18" stroke-dasharray="'+length+' '+(100-length)+'" stroke-dashoffset="'+(-offset)+'"/></a>');
    legend.push('<a href="'+href+'"><i style="background:'+color+'"></i><span>'+escHtml(label)+'</span><b>'+count+'</b></a>');
    offset+=percent;
  }
  chart.innerHTML='<svg viewBox="0 0 240 240" aria-label="各运输状态占比"><circle class="orbit-guide" cx="120" cy="120" r="111"/><circle class="orbit-base" cx="120" cy="120" r="88"/>'+arcs.join('')+'<text x="120" y="125">'+rows.length+'</text><text class="orbit-unit" x="120" y="148">货件总数 / 票</text></svg><div class="orbit-legend">'+(legend.join('')||'暂无货件')+'</div>';
}
function showScopeStatus(message) {
  const scope=scopePeriod();
  document.getElementById('expense-scope').textContent=scope;
  document.getElementById('expense-source').textContent='';
  document.getElementById('receipt-scope').textContent=scope;
  document.getElementById('anomaly-scope').textContent=scope;
  document.getElementById('hero-anomaly-breakdown').replaceChildren();
  document.getElementById('dispatch-breakdown').replaceChildren();
  document.getElementById('operations-scope').textContent=scope;
  document.getElementById('sites-scope').textContent=scope+' · '+message;
  document.getElementById('operations-sites').replaceChildren();
  for(const id of ['hero-expense','hero-defect-summary','receipt-bars','command-cards','hero-anomaly-total'])document.getElementById(id).textContent=message;
}
function selectedSite() {
  return document.getElementById('filter-account-site').value;
}
function scopeLabel() {
  const site=document.getElementById('filter-account-site');
  if(site.value)return site.selectedOptions[0].textContent;
  const shop=document.getElementById('filter-logistics-shop');
  const account=document.getElementById('filter-account');
  if(account.value==='all' && shop?.selectedIndex>0)return shop.selectedOptions[0].textContent;
  return account.selectedOptions[0]?.textContent.split('（')[0] || '全部账号';
}
function updateSiteOptions(account,rows,sid) {
  const sites=new Map(rows.map(r=>[String(r.sid),r.shop || String(r.sid)]));
  const select=document.getElementById('filter-account-site');
  const multiple=account!=='all' && sites.size>1;
  document.getElementById('site-scope-control').hidden=!multiple;
  select.replaceChildren(new Option('全部站点',''));
  if(multiple){
    for(const [id,name] of [...sites].sort((a,b)=>ledgerOrder.compare(a[1],b[1])))select.add(new Option(name,id));
    if(sites.has(sid))select.value=sid;
  }
}
function shipmentRef(sid,id) {
  return JSON.stringify([String(sid),id]);
}
function boardForScope(board,bills,sid,month) {
  if(!sid && !month)return board;
  const matchesSite=r=>!sid||String(r.sid)===sid;
  const rows=board.rows.filter(r=>matchesSite(r) && (!month||r.createdDay?.slice(0,7)===month));
  const refs=month?new Set(rows.map(r=>shipmentRef(r.sid,r.id))):null;
  const expenses=currencyTotals(rows.filter(r=>r.total!=null),r=>r.total,1n);
  const defects=currencyTotals(bills.filter(r=>matchesSite(r) && (!refs||refs.has(shipmentRef(r.sid,r.source_ref)))),r=>r.amount,-1n);
  return {...board,rows,expenses:expenses.map(parts=>parts.join(' ')),defects:defects.map(parts=>parts.join(' '))};
}
const overviewMetrics=[
  ['已发运','good'],['已确认到港','good'],['时效偏差','warn'],['提前到仓','good'],
  ['迟到已到仓','warn'],['迟到 ≥30 天','warn'],['逾期未到仓','warn'],['时效待核','warn']
];
const feeMetrics=[['缺陷费扣费','defects'],['入库配置费扣费','placement']];
function scopedInboundFees(){
  const account=document.getElementById('filter-account').value;
  const site=selectedSite();
  return (state.inboundFees||[]).filter(r=>(account==='all'||r.account_id===account) && (!site||String(r.sid)===site) && feeMatchesMonth(r));
}
function chargeSummary(rows,charges){
  const refs=new Set(rows.map(row=>shipmentRef(row.sid,row.id)));
  const hit=charges.filter(row=>row.matched && refs.has(shipmentRef(row.sid,row.source_ref)));
  return {count:new Set(hit.map(row=>shipmentRef(row.sid,row.source_ref))).size,unlinked:charges.length-hit.length};
}
function renderOperationsOverview(rows,period){
  const charges=[scopedInboundFees(),placementRows()].map(lines=>lines.filter(line=>Number(line.amount)<0));
  const count=(scope,key)=>scope.filter(r=>timingKeys(r).includes(key)).length;
  const metric=(label,n,sub='')=>'<h3>'+label+'</h3><strong>'+n+'</strong> 票'+(sub?'<small>'+sub+'</small>':'');
  document.getElementById('operations-scope').textContent=period+' · '+rows.length+' 票货件';
  const lateDefects=chargeSummary(rows.filter(r=>r.arrivalStatus==='delayed' && r.deviationDays>=30),charges[0]).count;
  document.getElementById('command-cards').innerHTML=overviewMetrics.map(([key,tone])=>{
    const n=count(rows,key);
    const note=key==='迟到 ≥30 天'?'其中 '+lateDefects+' 票有关联缺陷费':key==='已确认到港'&&!n?'暂无已采集到港记录':'';
    return '<a class="result-link command-card" data-tone="'+tone+'" href="'+escHtml(drillHref('timing',key))+'">'+metric(key,n,note)+'</a>';
  }).join('')+feeMetrics.map(([title,tab],i)=>{
    const {count,unlinked}=chargeSummary(rows,charges[i]);
    const synced=i?state.placement?.syncedAt:state.overview.inboundFeesSyncedAt;
    const note=[!synced&&!charges[i].length?'账单数据待同步':'',unlinked?unlinked+' 条账单未关联货件':''].filter(Boolean).join(' · ');
    return '<button type="button" class="command-card" data-home-tab="'+tab+'" data-charges>'+metric(title,count,note)+'</button>';
  }).join('')+['freight','expense'].map((group,i)=>{
    const title=['商品分摊待核','支出待补录'][i], key=['待核头程','待补录'][i];
    return '<a class="result-link command-card" href="'+escHtml(drillHref(group,key))+'">'+metric(title,rows.filter(r=>detailKeys(group,r).includes(key)).length)+'</a>';
  }).join('');
}
const monthControls=['filter-account-month','sites-month'];
function selectedMonth(){
  return document.getElementById('filter-account-month').value;
}
function scopePeriod(){
  const month=selectedMonth();
  return scopeLabel()+' · '+(month?monthName(month):'近半年');
}
function monthName(month){
  return month.slice(0,4)+' 年 '+Number(month.slice(5))+' 月';
}
function chooseMonth(month){
  const controls=monthControls.map(id=>document.getElementById(id));
  if(![...controls[0].options].some(option=>option.value===month))return false;
  controls.forEach(select=>{select.value=month;});
  return true;
}
function feeMatchesMonth(row){
  return !state.monthShipmentKeys || (row.matched && state.monthShipmentKeys.has(shipmentRef(row.sid,row.source_ref)));
}
function updateMonthOptions(retention,rows){
  const select=document.getElementById('filter-account-month');
  const month=select.value;
  const available=new Set([...select.options].map(option=>option.value).filter(Boolean));
  if(retention){
    available.clear();
    const cursor=new Date(retention.start.slice(0,7)+'-01T00:00:00Z');
    const last=retention.end.slice(0,7);
    while(cursor.toISOString().slice(0,7)<=last){
      available.add(cursor.toISOString().slice(0,7));
      cursor.setUTCMonth(cursor.getUTCMonth()+1);
    }
  }else{
    for(const row of rows)if(/^\d{4}-\d{2}-\d{2}$/.test(row.createdDay||''))available.add(row.createdDay.slice(0,7));
  }
  const months=[...available].sort().reverse();
  for(const id of monthControls){
    const control=document.getElementById(id);
    control.replaceChildren(new Option('近半年（全部月份）',''),...months.map(value=>new Option(monthName(value),value)));
  }
  chooseMonth(available.has(month)?month:'');
}
function renderSiteOverview(){
  const {rows}=state.board;
  const period=scopePeriod();
  const charges=[scopedInboundFees(),placementRows()].map(lines=>lines.filter(line=>Number(line.amount)<0));
  const sites=new Map();
  for(const row of rows){
    const sid=String(row.sid);
    if(!sites.has(sid))sites.set(sid,[]);
    sites.get(sid).push(row);
  }
  const root=document.getElementById('operations-sites');
  document.getElementById('sites-scope').textContent=period+' · '+sites.size+' 个站点 · '+rows.length+' 票货件';
  document.getElementById('sites-reset').hidden=document.getElementById('filter-account').value==='all';
  root.innerHTML=!sites.size?'<p class="section-hint">当前范围暂无货件</p>':'<table class="data-table"><caption>按站点 · 货件票数</caption><thead><tr><th scope="col">站点</th>'+
    [...overviewMetrics,...feeMetrics].map(([name])=>'<th scope="col">'+name+'</th>').join('')+'</tr></thead><tbody>'+
    [...sites].sort((a,b)=>b[1].length-a[1].length||ledgerOrder.compare(a[1][0].shop||a[0],b[1][0].shop||b[0])).map(([sid,items])=>{
      const row=items[0];
      const account=row.accountId || state.overview.accounts?.find(a=>a.sids?.map(String).includes(sid) || a.shops.split(',').includes(row.shop))?.id;
      const label=escHtml(row.shop||sid);
      const siteLabel=account?'<button type="button" class="btn btn-secondary btn-sm" data-overview-account="'+escHtml(account)+'" data-overview-site="'+escHtml(sid)+'">'+label+'</button>':label;
      return '<tr><th scope="row">'+siteLabel+'</th>'+[...overviewMetrics.map(([key])=>items.filter(row=>timingKeys(row).includes(key)).length),
        ...charges.map(lines=>chargeSummary(items,lines).count)].map(value=>'<td>'+value+'</td>').join('')+'</tr>';
    }).join('')+'</tbody></table>';
}
function renderShipmentAnomalies(rows,period){
  const classified=rows.map(shipmentAnomalyReasons);
  const total=classified.filter(reasons=>reasons.length).length;
  document.getElementById('anomaly-scope').textContent=period;
  document.getElementById('hero-anomaly-total').innerHTML=resultLink(total+' 票异常货件','anomaly','全部异常');
  document.getElementById('hero-anomaly-breakdown').innerHTML=anomalyReasons.map(reason=>
    '<a class="result-link" href="'+escHtml(drillHref('anomaly',reason))+'"><span>'+reason+'</span><strong>'+
      classified.filter(reasons=>reasons.includes(reason)).length+' 票</strong></a>'
  ).join('');
}
function renderAccountResults() {
  const board = state.board;
  if (!board) return;
  const rows=board.rows;
  renderTransportDistribution(rows);
  const period=scopePeriod();
  document.getElementById('receipt-scope').textContent=period+' · '+rows.length+' 票货件';
  document.getElementById('expense-scope').textContent=period+' · '+rows.filter(r=>r.total!=null).length+' / '+rows.length+' 票已核算';
  const source=board.dispatchSyncedAt
    ? '领星发货单实际运费 · '+new Date(board.dispatchSyncedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）'
    : '等待领星发货单运费首次同步';
  document.getElementById('expense-source').textContent=(state.overview?.automaticUpdates?.freightError?'运费更新失败 · ':'')+source;
  renderOperationsOverview(rows,period);
  renderShipmentAnomalies(rows,period);
  const counts=new Map();
  for(const row of rows)counts.set(row.receipt,(counts.get(row.receipt)||0)+1);
  const series=[...counts].sort((a,b)=>b[1]-a[1]);
  document.getElementById('receipt-bars').innerHTML=series.map(([label,count])=>
    '<a class="result-link receipt-bar" href="'+escHtml(drillHref('receipt',label))+'"><span>'+escHtml(label)+'</span><i><b style="width:'+100*count/series[0][1]+'%"></b></i><strong>'+count+'</strong></a>'
  ).join('')||'暂无货件';
  const issues=new Set(dispatchIssues);
  for(const row of rows)if(row.total==null)issues.add(row.expense.dispatchStatus);
  document.getElementById('dispatch-breakdown').innerHTML=[...issues].map(status=>{
    const count=rows.filter(row=>row.expense.dispatchStatus===status).length;
    return '<a class="result-link" href="'+escHtml(drillHref('expense',status))+'"><span>'+escHtml(status)+'</span><strong>'+count+' 票</strong></a>';
  }).join('');
  document.getElementById('hero-expense').innerHTML=board.expenses.map(v=>resultLink(v,'expense','已核算 '+v.split(' ')[0])).join(' · ')||'暂无已核算金额';
  document.getElementById('hero-defect-summary').innerHTML=board.defects.map(v=>resultLink(v,'defect',v.split(' ')[0])).join(' · ')||resultLink('暂无入账记录','defect');
  const selected=getSelectedShipment();
  document.getElementById('hero-action-scope').innerHTML=selected?'下方操作货件：<a class="result-link" href="#selected-timeline">'+escHtml(selected.fbaShipmentId)+'</a>':'当前未选中货件';
  renderLedger();
}
let journeyPoint='origin', journeyShipment='';
function shipmentMilestones(s){
  const source=s.arrival?.actualEventSource;
  const signedAt=s.arrival?.actualLocalDay || (source==='signed'?s.signedAt||s.actualDeliveredAt:
    source==='carrier_pod'?s.actualDeliveredAt:null);
  const r=s.receipt;
  return {
    location:s.followup?.location||'地点待确认',
    locationDate:s.followup?.eventAt||'暂无记录',
    status:sourceStatusLabels.get(s.sourceStatus)||s.sourceStatus||'状态待确认',
    window:[...new Set([s.promisedStart,s.promisedEnd].filter(Boolean))].join(' ～ '),
    signedAt, receipt:r?.status||'收货数量待确认',
    quantities:(r?.received??'未知')+' / '+(r?.shipped??'未知')+' 件'
  };
}
function renderJourney(s){
  const points=document.getElementById('journey-points'),detail=document.getElementById('journey-detail');
  points.hidden=detail.hidden=!s;
  if(!s){journeyShipment='';return;}
  if(journeyShipment!==shipmentKey(s)){
    journeyShipment=shipmentKey(s);
    journeyPoint=s.receipt?.received>0||s.firstReceivedAt?'receipt':
      s.followup?.location||['SHIPPED','IN_TRANSIT'].includes(s.sourceStatus)?'transport':'origin';
  }
  const row=state.board?.rows.find(r=>r.sid===s.sid && r.id===s.fbaShipmentId);
  const event=shipmentMilestones(s);
  let result,facts;
  if(journeyPoint==='origin'){
    result=s.createdDay?'已建件 · '+s.createdDay:'建件日期待确认';
    facts=[['所属店铺',row?.shop||'店铺名待同步'],['发货单',s.shipmentSn||'暂无单号'],['实际出库',s.shippedAt||'待确认']];
  }else if(journeyPoint==='transport'){
    result=s.followup?.location || event.status;
    facts=[['领星状态',event.status],...(s.followup?.location?[['地点确认日期',event.locationDate]]:[]),...(s.followup?.source?[['轨迹来源',s.followup.source]]:[]),
      ['物流商 / 运单',s.legs.map(l=>[l.carrierName,l.trackingNo].filter(Boolean).join(' / ')).filter(Boolean).join('；')||'待登记']];
  }else{
    result=(s.destFc||'目的仓待确认')+' · '+event.receipt;
    facts=[['已收 / 实发',event.quantities],
      ['承诺到达窗口',event.window||'待确认'],
      ['实际签收',event.signedAt||'暂无记录']];
  }
  for(const btn of points.children)btn.setAttribute('aria-pressed',String(btn.dataset.point===journeyPoint));
  document.getElementById('journey-id').textContent=s.fbaShipmentId;
  document.getElementById('journey-result').textContent=result;
  document.getElementById('journey-facts').innerHTML=facts.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+escHtml(value)+'</dd></div>').join('');
}
function renderHero() {
  const s = getSelectedShipment();
  const stage = document.getElementById('hero-stage');
  renderAccountResults();
  renderJourney(s);
  const btnEv = document.getElementById('hero-btn-evidence');
  const btnPrice = document.getElementById('hero-btn-pricing');

  if (!s) {
    stage.classList.remove('is-anomaly');
    Object.assign(isoSceneState, {
      status: 'unknown', isAnomaly: false,
      originLabel: '起运港堆场', carrierLabel: '待同步', destLabel: '目的 FBA 仓', delayText: ''
    });
    renderIsoFreightCanvas(0);
    btnEv.disabled = true;
    btnPrice.disabled = true;
    return;
  }

  const st = s.arrival?.status || 'unknown';
  const meta = STATUS_META[st] || STATUS_META.unknown;
  const isAnom = st === 'delayed' || st === 'overdue';
  stage.classList.toggle('is-anomaly', isAnom);

  const primaryLeg = s.legs[0] || null;
  const dev = s.arrival?.deviationDays;
  Object.assign(isoSceneState, {
    status: st,
    isAnomaly: isAnom,
    originLabel: s.shipmentSn ? `发货单 ${s.shipmentSn}` : `店铺 ${s.sid}`,
    carrierLabel: primaryLeg ? primaryLeg.carrierName : '未指定物流商',
    destLabel: s.destFc ? `FBA ${s.destFc}` : '目的仓未标',
    delayText: st === 'delayed' ? `延迟 +${dev} 天` : st === 'overdue' ? `逾期 +${dev} 天` : ''
  });
  renderIsoFreightCanvas(performance.now());

  btnEv.disabled = false;
  btnEv.onclick = () => openEvidenceModal(s.sid, s.fbaShipmentId);

  const priceableLeg = s.legs.find(l => !l.settlementBlocked) || null;
  btnPrice.disabled = !priceableLeg;
  btnPrice.onclick = () => { if (priceableLeg) openPricingModal(priceableLeg.id); };
}

function renderShipmentRail() {
  const listbox = document.getElementById('shipment-listbox');
  document.getElementById('expense-count').textContent = String(state.pendingExpenseCount ?? 0);
  const filtered = sortShipmentsAnomalyFirst(state.shipments);
  const order=document.getElementById('rail-sort').value;
  if(order!=='priority'){
    const field=order.startsWith('id')?'fbaShipmentId':'sourceUpdatedAt';
    const sign=order.endsWith('desc')?-1:1;
    filtered.sort((a,b)=>sign*ledgerOrder.compare(String(a[field]||''),String(b[field]||'')));
  }
  const totalCount = Math.max(state.shipmentTotal, state.shipments.length);
  document.getElementById('rail-count').textContent = state.shipments.length < totalCount
    ? `${filtered.length} / 已载 ${state.shipments.length}（共 ${totalCount}）`
    : `${filtered.length} / ${totalCount}`;

  const footer = document.getElementById('rail-footer');
  const pageInfo = document.getElementById('rail-page-info');
  const hasMore = state.shipments.length < totalCount;
  footer.hidden = !hasMore;
  if (hasMore) {
    pageInfo.textContent = `已加载 ${state.shipments.length} / 共 ${totalCount} 票`;
  }

  if (!filtered.length) {
    listbox.innerHTML = '<p class="section-hint" style="padding:10px">无匹配货件，请调整筛选条件或先同步数据。</p>';
    return;
  }

  listbox.innerHTML = filtered.map(s => {
    const key = shipmentKey(s);
    const selected = key === state.selectedKey;
    const st = s.arrival?.status || 'unknown';
    const meta = STATUS_META[st] || STATUS_META.unknown;
    const isAnom = st === 'delayed' || st === 'overdue';
    const devLabel = isAnom && s.arrival?.deviationDays != null
      ? `+${s.arrival.deviationDays}天`
      : st === 'early' && s.arrival?.deviationDays != null
        ? `${s.arrival.deviationDays}天`
        : meta.text;
    const planTag = s.planId ? `计划 ${s.planId}` : '无计划独立';
    const carrier = s.legs[0]?.carrierName || '未指定';

    return `<button type="button" role="option"
      class="rail-item ${s.expense?.missing.length ? 'expense-missing' : ''} ${selected ? 'is-selected' : ''} ${isAnom ? 'is-anomaly' : ''}"
      data-key="${escHtml(key)}"
      aria-selected="${selected ? 'true' : 'false'}">
      <div class="rail-item-top">
        <span class="rail-item-id mono">${escHtml(s.fbaShipmentId)}</span>
        <span class="pill ${meta.cls}">${escHtml(devLabel)}</span>
      </div>
      <div class="rail-item-meta">
        <span>领星：${escHtml(sourceStatusLabels.get(s.sourceStatus) || s.sourceStatus || '未提供')}</span>
        <span>${escHtml(planTag)}</span>
        <span>${escHtml(carrier)}</span>
      </div>
      <div class="expense-status">${escHtml(expenseSummary(s.expense))}</div>
      <div class="rail-item-meta mono">
        <span>店铺 ${escHtml(s.sid)} · ${escHtml(s.destFc || '—')}</span>
        <span>${s.settlementBlocked ? '阻断结算' : (s.weightFormatted ? `${escHtml(s.weightFormatted)} ${escHtml(s.weightUnit || '')}` : '缺重')}</span>
      </div>
    </button>`;
  }).join('');

  for (const btn of listbox.querySelectorAll('.rail-item')) {
    btn.addEventListener('click', () => selectShipment(btn.dataset.key));
  }
}

function renderSelectedDetail() {
  const s = getSelectedShipment();
  renderSelectedLegs(s);
  renderSelectedTimeline(s);
  renderBatchAxis(s);
}

function expenseSummary(expense) {
  if (!expense) return '待录入支出';
  if (expense.total==null) return expense.dispatchStatus;
  return '发货单运费 ' + expense.dispatchCurrency + ' ' + expense.total + ' · ' + expense.dispatchStatus;
}

function openShipmentExpense(shipment) {
  const dialog = document.getElementById('expense-dialog');
  const form = document.getElementById('expense-form');
  const expense = shipment.expense;
  for (const name of ['currency','unit',...expenseFields])
    form.elements[name].value = expense[name] ?? '';
  const source = shipment.weightFormatted && !shipment.settlementBlocked
    ? shipment.weightFormatted + ' ' + shipment.weightUnit : '待补录';
  document.getElementById('expense-context').textContent = shipment.fbaShipmentId + ' · 目的国 ' + (shipment.destCountry || '待补录') + ' · 领星计费量 ' + source;
  document.getElementById('expense-message').textContent = expenseSummary(expense) + ' · 大盘按领星发货单实际运费核算';
  const sn = freightOrder(shipment.legs, shipment.fbaShipmentId);
  const writeButton = document.getElementById('expense-save-write');
  const tip = document.getElementById('expense-write-tip');
  const message = document.getElementById('expense-message');
  let version = expense.version;
  let busy = false;
  function updateTip() {
    const fields = form.elements;
    const direct = fields.directFreight.value.trim();
    const weight = fields.manualWeight.value.trim() || (!shipment.settlementBlocked && fields.unit.value === shipment.weightUnit ? shipment.weightFormatted : '');
    const rate = fields.unitPrice.value.trim();
    const ready = sn && (direct || (rate && weight));
    writeButton.disabled = busy || !ready;
    tip.textContent = !sn ? '需关联唯一的领星 SP 发货单，当前可保存到本机。'
      : !ready ? '填写实际物流费，或填写单价和计费重量后写回。'
      : `写入 ${sn} 的实际物流费：${direct || rate+' × '+weight+' '+fields.unit.value}（${fields.currency.value}）。提交后回读核对，其他附加费保留在本机。`;
  }
  form.oninput = updateTip;
  updateTip();
  form.onsubmit = async event => {
    event.preventDefault();
    const write = event.submitter === writeButton;
    if (busy || (write && writeButton.disabled)) return;
    const sid = shipment.sid, id = shipment.fbaShipmentId;
    const input = Object.fromEntries(new FormData(form));
    busy = true;
    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => {b.disabled = true;});
    dialog.oncancel = e => e.preventDefault();
    let saved = false;
    try {
      const result = await api('/api/logistics/shipment-expense', {method:'POST',body:JSON.stringify({
        ...input,sid,fbaShipmentId:id,expectedVersion:version
      })});
      saved = true;
      version = result.version;
      let notice = id+' 的支出已保存到本机台账';
      if (write) {
        message.textContent = '已保存本机，正在核对领星发货单…';
        const q = new URLSearchParams({sid,search:id,limit:'500'});
        const rows = await api('/api/logistics/shipments?'+q);
        const current = rows.items.find(s => s.sid===sid && s.fbaShipmentId===id)?.expense;
        if (!current || current.version!==version) throw Error('本票费用版本已变化，请重新打开核对');
        const verified = await api('/api/logistics/write-freight',{method:'POST',body:JSON.stringify({
          sid,id,sn,version,amount:current.freight,currency:current.currency
        })});
        notice = '领星已回读确认：'+verified.sn+' · 实际物流费 '+verified.currency+' '+verified.amount+'，大盘将在下次运费同步后更新';
      }
      dialog.close();
      await refreshAll();
      showBanner(notice);
    } catch(error) {
      message.textContent = (saved && write ? '本机已保存，领星写回未确认：' : '') + error.message;
      if (saved) await refreshAll();
    } finally {
      busy = false;
      dialog.oncancel = null;
      buttons.forEach(b => {b.disabled = false;});
      updateTip();
    }
  };
  dialog.showModal();
}

function renderSelectedLegs(s) {
  const feeButton = document.getElementById('btn-source-defects');
  const sourceLines = s ? (state.inboundFees || []).filter(r=>r.sid===s.sid && r.source_ref===s.fbaShipmentId) : [];
  feeButton.hidden = !sourceLines.length;
  feeButton.textContent = '查看领星缺陷费（'+sourceLines.length+'）';
  feeButton.onclick = () => {
    document.getElementById('inbound-fee-account').value=sourceLines[0].account_id;
    document.getElementById('inbound-fee-search').value=s.fbaShipmentId;
    renderInboundFees();
    document.getElementById('tab-defects').click();
    document.getElementById('inbound-fee-search').scrollIntoView({block:'center'});
  };
  const expenseButton = document.getElementById('btn-shipment-expense');
  expenseButton.disabled = !s;
  expenseButton.onclick = s ? () => openShipmentExpense(s) : null;
  const root = document.getElementById('selected-legs');
  const metaEl = document.getElementById('legs-meta');
  if (!s) {
    metaEl.textContent = '请选择左侧货件查看承运段与计价';
    root.innerHTML = '<p class="section-hint">暂无选中货件</p>';
    return;
  }
  metaEl.textContent = `共 ${s.legs.length} 个承运段 · 发货单 ${s.shipmentSn || '缺失'} · 映射 ${s.mappingVersion}`;

  const expense = s.expense;
  const amount = (value, unit) => value == null ? '—' : value + ' ' + unit;
  const shipmentCosts = expense ? `<div class="expense-status">
    <strong>领星发货单</strong> ${escHtml(expense.dispatchRefs || '—')} · ${escHtml(expenseSummary(expense))}
    · 商品头程分摊 ${escHtml(expense.sourceFreight==null?'暂无':'CNY '+expense.sourceFreight)}
    <div class="leg-sub">本机录入 · 头程单价 ${escHtml(amount(expense.unitPrice, expense.currency + '/' + expense.unit))}
    · 计费重量 ${escHtml(amount(expense.weight, expense.unit))}
    ${expense.weight != null ? (expense.manualWeight != null ? '（手工）' : '（领星）') : ''}
    · 本机运费 ${escHtml(amount(expense.freight, expense.currency))}
    ${expense.freight != null ? (expense.directFreight != null ? '（直接录入）' : '（单价 × 重量）') : ''}
    <span class="freight-tip" tabindex="0"><button type="button" class="btn btn-secondary btn-sm" data-edit-shipment-cost aria-describedby="leg-expense-tip">录入单价 / 重量</button><span id="leg-expense-tip" role="tooltip">${freightOrder(s.legs,s.fbaShipmentId) ? '可将单价 × 计费重量得出的实际物流费写回领星发货单 '+escHtml(freightOrder(s.legs,s.fbaShipmentId)) : '可录入本机，写回需关联唯一领星 SP 发货单。'}</span></span>
      ${expense.otherFee != null ? ' · 其他费用 ' + escHtml(amount(expense.otherFee, expense.currency)) : ''}</div>
  </div>` : '';
  root.innerHTML = shipmentCosts + s.legs.map(leg => {
    const p = leg.pricing;
    const directoryCarrier = state.carriers.find(c => c.id === leg.carrierId)
      || state.carriers.find(c => c.name === leg.carrierName);
    const carrierName = directoryCarrier?.name || leg.carrierName || '未指定物流商';
    const pricingHtml = `<div class="mono">段单价 ${escHtml(amount(p?.unitPriceFormatted, (p?.currency || '') + '/' + (leg.weightUnit || '')))}</div>
      ${p ? `<div class="leg-sub mono">计算 ${escHtml(p.calculatedAmount)} → <strong>生效 ${escHtml(p.effectiveAmount)}</strong></div>
        ${p.isOverridden ? `<span class="pill pill-amber">手改差额 ${escHtml(p.overrideDelta)}</span>` : ''}
        ${p.sourceWeightChanged ? `<span class="pill pill-red">源重变更 ${escHtml(p.previousWeightFormatted)}→${escHtml(leg.weightFormatted)}</span>` : ''}` : ''}
      ${leg.settlementBlocked ? `<span class="pill pill-red">待补数 / 阻断结算</span><div class="leg-sub">${escHtml(leg.blockReason || '缺少重量或存在歧义')}</div>` : ''}`;

    const bindingTrace = leg.carrierBinding
      ? `<div class="leg-sub"><span class="pill pill-cyan">人工归属</span> 原领星：${escHtml(leg.sourceCarrierName || '未指定')}${leg.carrierBinding.manualTrackingNo ? ' · 人工补录单号' : ''}</div>`
      : '';

    return `<div class="leg-card">
      <div>
        <div class="leg-title">服务商 · ${escHtml(carrierName)}</div>
        <div class="leg-sub mono">运单 ${escHtml(leg.trackingNo || '缺失')} · 记录 ${escHtml(leg.logisticsRecordId)}</div>
        ${bindingTrace}
      </div>
      <div class="mono">
        <div>段重量 ${escHtml(amount(leg.weightFormatted, leg.weightUnit || ''))}</div>
        <div class="leg-sub">来源 ${escHtml(leg.weightSource)} · 范围 ${escHtml(leg.pricingScope)}</div>
      </div>
      <div>${pricingHtml}</div>
      <div class="filter-row">
        <button type="button" class="btn btn-secondary btn-sm btn-leg-bind" data-leg-id="${escHtml(leg.id)}">绑定服务商</button>
        <button type="button" class="btn btn-secondary btn-sm btn-leg-price" data-leg-id="${escHtml(leg.id)}" ${leg.settlementBlocked ? 'disabled' : ''}>计价 / 改价</button>
      </div>
    </div>`;
  }).join('');

  root.querySelector('[data-edit-shipment-cost]')?.addEventListener('click', () => openShipmentExpense(s));
  for (const btn of root.querySelectorAll('.btn-leg-bind')) {
    btn.addEventListener('click', () => openCarrierBindModal(btn.dataset.legId));
  }
  for (const btn of root.querySelectorAll('.btn-leg-price')) {
    btn.addEventListener('click', () => openPricingModal(btn.dataset.legId));
  }
}

const logisticsCatalog=new Map();
for(const product of [...(window.systemData?.products||[]),...(window.systemData?.rows||[])]){
  const asin=String(product.asin||'').toUpperCase();
  if(!product.sid || !product.sku || !/^[A-Z0-9]{10}$/.test(asin))continue;
  const key=JSON.stringify([String(product.sid),product.sku]);
  if(!logisticsCatalog.has(key))logisticsCatalog.set(key,new Map());
  const entries=logisticsCatalog.get(key);
  const name=product.name||product.productName||product.title||'';
  if(!entries.has(asin)||(!entries.get(asin)&&name))entries.set(asin,name);
}
function shipmentProduct(item,sid){
  if(item.productConflict)return {asin:'待核',name:'同一 SKU 存在多个 ASIN'};
  const entries=logisticsCatalog.get(JSON.stringify([String(sid),item.sku]));
  const asin=item.asin || (entries?.size===1 ? entries.keys().next().value : '');
  return {asin:asin||'—',name:item.name||entries?.get(asin)||(entries?.size>1&&!asin?'同店铺 SKU 对应多个 ASIN':'商品名未匹配')};
}
function renderShipmentProducts(shipment){
  const card=document.getElementById('shipment-products');
  card.hidden=!shipment;
  const items=shipment?.receipt?.items||[];
  document.getElementById('shipment-product-lines').innerHTML=items.length?
    '<table class="data-table"><thead><tr><th scope="col">SKU</th><th scope="col">ASIN</th><th scope="col">产品名</th></tr></thead><tbody>'+
    items.map(item=>{
      const {asin,name}=shipmentProduct(item,shipment.sid);
      return '<tr><td>'+escHtml(item.sku)+'</td><td>'+escHtml(asin)+'</td><td>'+escHtml(name)+'</td></tr>';
    }).join('')+'</tbody></table>':'<p class="section-hint">该货件未提供 SKU 明细</p>';
}
function renderSelectedTimeline(s) {
  renderShipmentProducts(s);
  const root = document.getElementById('selected-timeline');
  const row=s && state.board?.rows.find(r=>r.sid===s.sid && r.id===s.fbaShipmentId);
  document.getElementById('timeline-scope').textContent=s?[s.fbaShipmentId,row?.shop,s.destFc].filter(Boolean).join(' · '):'当前未选中货件';
  if (!s) {
    root.innerHTML = '<li class="timeline-step is-missing"><span class="step-node">1</span><div class="step-card"><span class="step-label">暂无事件</span></div></li>';
    return;
  }

  const event=shipmentMilestones(s);
  const promisedRange=event.window;
  const signed = ['signed','carrier_pod'].includes(s.arrival?.actualEventSource) && event.signedAt;
  const received = s.receipt?.received > 0 || s.firstReceivedAt;
  const arrivalNote = signed ? '签收 / POD：'+signed : received ? 'FBA 已接收，到仓时间待确认' : '';
  const steps = [
    {
      cls: s.createdDay ? '' : 'is-missing',
      tag: '跟踪起点',
      label: '亚马逊货件创建',
      value: s.createdDay || '创建日期缺失',
      note: s.shippedAt ? '实际出库：' + s.shippedAt : '来源：领星货件创建日期'
    },
    ...(s.followup?.location ? [{
      cls: 'is-actual',
      tag: '运输跟进',
      label: '最近确认地点',
      value: event.location,
      note: [event.status,s.followup?.source,'地点确认日期 '+event.locationDate].filter(Boolean).join(' · ')
    }] : []),
    {
      cls: promisedRange ? 'is-window' : 'is-missing',
      tag: '承诺基准',
      label: '承诺到达窗口',
      value: promisedRange || '缺失（无法判定）',
      note: s.destTimezone ? `冻结仓时区 ${s.destTimezone}` : '目的仓时区缺失（未默认美国/洛杉矶）'
    },
    {
      cls: arrivalNote ? 'is-actual' : 'is-missing',
      tag: '头程物流',
      label: '运输节点',
      value: arrivalNote ? '已到仓' : '查询中',
      note: arrivalNote,
      transport: true
    },
    {
      cls: s.receipt?.received != null || s.firstReceivedAt ? '' : 'is-missing',
      tag: '仓内事件(非妥投)',
      label: 'FBA 实际接收',
      value: event.receipt,
      note: s.receipt ? '已收 / 实发 '+event.quantities
        + (s.receipt.short ? ' · 少收 '+s.receipt.short+' 件' : '')
        + (s.receipt.excess ? ' · 超收 '+s.receipt.excess+' 件' : '') : '',
      receivedDate: s.firstReceivedAt ? '首次接收：'+s.firstReceivedAt : s.receipt?.receivingSince ? '进入接收中：'+s.receipt.receivingSince : '',
      items: s.receipt?.items
    },
    {
      cls: s.putawayAt ? '' : 'is-missing',
      tag: '仓内事件(非妥投)',
      label: 'FBA 上架完成',
      value: s.putawayAt ? s.putawayAt.slice(0, 10) : '未记录 / 缺失',
      note: '仅作仓内追踪，不充当实际妥投依据'
    }
  ];

  root.innerHTML = steps.map((step, idx) => `<li class="timeline-step ${step.cls}" ${step.transport ? 'data-transport-step' : ''}>
    <span class="step-node" aria-hidden="true">${idx + 1}</span>
    <div class="step-card">
      <div class="step-label"><span>${escHtml(step.label)}</span><span class="step-tag">${escHtml(step.tag)}</span></div>
      <div class="step-value mono">${escHtml(step.value)}</div>
      ${step.callout ? `<span class="step-delay-callout mono">${escHtml(step.callout)}</span>` : ''}
      <div class="step-note">${escHtml(step.note)}</div>
      ${step.receivedDate ? '<div class="step-note">'+escHtml(step.receivedDate)+'</div>' : ''}
      ${step.items?.length ? `<details><summary>SKU 明细（${step.items.length}）</summary>${step.items.map(i=>`<div class="step-note">${escHtml(i.sku)} · 申报 ${i.declared ?? '未知'} / 已收 ${i.received ?? '未知'} / 实发 ${i.shipped ?? '未知'}</div>`).join('')}</details>` : ''}
    </div>
  </li>`).join('');
  const node=root.querySelector('[data-transport-step]');
  const q=new URLSearchParams({sid:s.sid,id:s.fbaShipmentId});
  api('/api/logistics/transport-events?'+q).then(({events})=>{
    if(!node.isConnected)return;
    const lines=events.map(e=>e.label+' · '+e.at+' · '+e.order);
    const arrived=events.some(e=>e.label==='到仓（妥投）');
    if(arrivalNote && !arrived)lines.push(arrivalNote);
    node.querySelector('.step-value').textContent=arrived || arrivalNote ? '已到仓' : events.length ? [...events].sort((a,b)=>a.at.localeCompare(b.at)).at(-1).label : '暂无运输节点';
    node.querySelector('.step-note').replaceChildren(...lines.map(line=>{
      const item=document.createElement('div'); item.textContent=line; return item;
    }));
    node.classList.toggle('is-missing',!lines.length);
    node.classList.toggle('is-actual',Boolean(lines.length));
  }).catch(()=>{
    if(!node.isConnected)return;
    node.querySelector('.step-value').textContent=arrivalNote ? '已到仓' : '运输节点查询失败';
    node.querySelector('.step-note').textContent=[arrivalNote,'领星头程节点暂未取到'].filter(Boolean).join(' · ');
  });
}

function renderBatchAxis(selected) {
  const root = document.getElementById('batch-axis-container');
  const sub = document.getElementById('batch-compare-subtitle');

  if (!selected) {
    sub.textContent = '选择货件后展示同批共享日期轴对比';
    root.innerHTML = '';
    return;
  }

  if (!selected.batchGroupId) {
    sub.textContent = `${selected.fbaShipmentId} 无共同发运计划号，保持独立追踪（不与同日其他计划混并）`;
    root.innerHTML = '<p class="section-hint">该货件为无计划独立货件，左侧导航可直接随时选中并维护其计价与 POD。</p>';
    return;
  }

  const batch = state.batches.find(b => b.batchGroupId === selected.batchGroupId);
  const peers = batch ? batch.shipments : state.shipments.filter(x => x.batchGroupId === selected.batchGroupId);
  sub.textContent = `计划 ${selected.planId}（共 ${peers.length} 票 · 异常 ${peers.filter(p => ['delayed', 'overdue'].includes(p.arrival?.status)).length} 票）· 点击任意行切换聚焦`;

  // Compute shared date axis bounds across all shipments in this batch
  const allDays = [];
  for (const p of peers) {
    const ps = parseIsoDayMs(p.promisedStart);
    const pe = parseIsoDayMs(p.promisedEnd);
    const act = parseIsoDayMs(p.arrival?.actualLocalDay);
    if (ps != null) allDays.push(ps);
    if (pe != null) allDays.push(pe);
    if (act != null) allDays.push(act);
  }
  if (!allDays.length) {
    root.innerHTML = '<p class="section-hint">该批次缺少承诺窗口与实际到达日期，无法绘制共享日期轴。</p>';
    return;
  }

  const dayMs = 86400000;
  const minMs = Math.min(...allDays) - 2 * dayMs;
  const maxMs = Math.max(...allDays) + 2 * dayMs;
  const span = Math.max(dayMs, maxMs - minMs);
  const pct = ms => Math.max(0, Math.min(100, ((ms - minMs) / span) * 100));
  const fmtDay = ms => new Date(ms).toISOString().slice(0, 10);

  const midMs = Math.round((minMs + maxMs) / 2);
  const scaleHtml = `<div class="axis-scale mono">
    <span>${fmtDay(minMs)}</span>
    <span>${fmtDay(midMs)}</span>
    <span>${fmtDay(maxMs)}</span>
  </div>`;

  const rowsHtml = peers.map(p => {
    const key = shipmentKey(p);
    const isSel = key === state.selectedKey;
    const st = p.arrival?.status || 'unknown';
    const isAnom = st === 'delayed' || st === 'overdue';
    const ps = parseIsoDayMs(p.promisedStart);
    const pe = parseIsoDayMs(p.promisedEnd) ?? ps;
    const act = parseIsoDayMs(p.arrival?.actualLocalDay);

    const winLeft = ps != null ? pct(ps) : 0;
    const winWidth = ps != null && pe != null ? Math.max(1.5, pct(pe + dayMs) - pct(ps)) : 0;

    let barsHtml = '';
    if (winWidth > 0) {
      barsHtml += `<div class="axis-window-band" style="left:${winLeft.toFixed(2)}%;width:${winWidth.toFixed(2)}%"></div>`;
    }
    if (act != null && ps != null) {
      const startPos = Math.min(pct(ps), pct(act));
      const normalEnd = pe != null ? Math.min(pct(act + dayMs), pct(pe + dayMs)) : pct(act + dayMs);
      if (normalEnd > startPos) {
        barsHtml += `<div class="axis-bar-normal" style="left:${startPos.toFixed(2)}%;width:${Math.max(2, normalEnd - startPos).toFixed(2)}%"></div>`;
      }
      if (pe != null && act > pe) {
        const delayStart = pct(pe + dayMs);
        const delayEnd = pct(act + dayMs);
        barsHtml += `<div class="axis-bar-delay" style="left:${delayStart.toFixed(2)}%;width:${Math.max(3, delayEnd - delayStart).toFixed(2)}%" title="延迟 +${p.arrival.deviationDays} 天"></div>`;
      }
    } else if (ps != null) {
      barsHtml += `<div class="axis-bar-unknown" style="left:${winLeft.toFixed(2)}%;width:${Math.max(8, winWidth).toFixed(2)}%"></div>`;
    }

    const badgeText = st === 'delayed'
      ? `+${p.arrival.deviationDays} 天延迟`
      : st === 'overdue'
        ? `逾期 +${p.arrival.deviationDays} 天`
        : st === 'early'
          ? `提前 ${p.arrival.deviationDays} 天`
          : st === 'on_time'
            ? '按期'
            : (STATUS_META[st]?.text || '未知');
    const badgeCls = STATUS_META[st]?.cls || 'pill-muted';

    return `<button type="button" class="axis-row ${isSel ? 'is-selected' : ''} ${isAnom ? 'is-anomaly' : ''}" data-key="${escHtml(key)}" aria-pressed="${isSel ? 'true' : 'false'}">
      <div>
        <div class="mono" style="font-weight:700;font-size:12px">${escHtml(p.fbaShipmentId)}</div>
        <div class="section-hint">${escHtml(p.legs[0]?.carrierName || '—')}</div>
      </div>
      <div class="axis-lane">${barsHtml}</div>
      <div class="axis-row-badge"><span class="pill ${badgeCls}">${escHtml(badgeText)}</span></div>
    </button>`;
  }).join('');

  root.innerHTML = scaleHtml + rowsHtml;
  for (const row of root.querySelectorAll('.axis-row')) {
    row.addEventListener('click', () => selectShipment(row.dataset.key));
  }
}

/* =========================================================================
   弹窗：计价/改价 与 POD/时区补录（沿用原 API 契约）
   ========================================================================= */
async function openPricingModal(legId) {
  let targetLeg = null;
  let targetShipment = null;
  for (const s of state.shipments) {
    const found = s.legs.find(l => l.id === legId);
    if (found) { targetLeg = found; targetShipment = s; break; }
  }
  if (!targetLeg) return;

  const dialog = document.getElementById('pricing-dialog');
  const form = document.getElementById('pricing-form');
  form.elements.legId.value = legId;
  form.elements.expectedVersion.value = String(targetLeg.pricing?.version ?? 0);
  form.elements.unitPrice.value = targetLeg.pricing?.unitPriceFormatted ?? '';
  form.elements.currency.value = targetLeg.pricing?.currency ?? 'USD';
  form.elements.manualOverrideAmount.value = targetLeg.pricing?.isOverridden ? targetLeg.pricing.effectiveAmount : '';
  form.elements.overrideReason.value = targetLeg.pricing?.overrideReason ?? '';

  document.getElementById('pricing-context').innerHTML =
    `货件 <strong class="mono">${escHtml(targetShipment.fbaShipmentId)}</strong> · 物流商 <strong>${escHtml(targetLeg.carrierName)}</strong> · 重量 <strong class="mono">${escHtml(targetLeg.weightFormatted)} ${escHtml(targetLeg.weightUnit)}</strong> · 当前版本 v${targetLeg.pricing?.version ?? 0}`;

  const auditBox = document.getElementById('pricing-audit-list');
  auditBox.textContent = '加载审计记录…';
  dialog.showModal();
  try {
    const { audit } = await api(`/api/logistics/pricing/audit?legId=${encodeURIComponent(legId)}`);
    auditBox.innerHTML = audit.length
      ? '<strong>审计历史：</strong>' + audit.map(a =>
          `<div>v${a.version} · ${escHtml(a.action)} · 操作人 ${escHtml(a.operator)} · 生效 ${escHtml(a.after?.effective_amount)} (差额 ${escHtml(a.after?.override_delta)}) · ${escHtml(a.reason || '')}</div>`
        ).join('')
      : '暂无历史改价记录';
  } catch (err) {
    auditBox.textContent = `审计读取失败: ${err.message}`;
  }
}

async function openEvidenceModal(sid, fbaShipmentId) {
  const s = state.shipments.find(x => x.sid === sid && x.fbaShipmentId === fbaShipmentId);
  if (!s) return;
  const dialog = document.getElementById('evidence-dialog');
  const form = document.getElementById('evidence-form');
  form.elements.sid.value = sid;
  form.elements.fbaShipmentId.value = fbaShipmentId;
  form.elements.destTimezone.value = s.destTimezone || '';
  form.elements.destCountry.value = s.destCountry || '';
  form.elements.actualDeliveredAt.value = s.actualDeliveredAt || '';
  form.elements.evidenceRef.value = '';
  document.getElementById('evidence-context').innerHTML =
    `货件 <strong class="mono">${escHtml(fbaShipmentId)}</strong> · 店铺 ${escHtml(sid)} · 目的仓 ${escHtml(s.destFc || '—')} · 当前时区 ${escHtml(s.destTimezone || '缺失')}`;
  const histBox = document.getElementById('evidence-history-list');
  histBox.textContent = '加载补录历史…';
  dialog.showModal();
  try {
    const { history } = await api(`/api/logistics/shipments/evidence?sid=${encodeURIComponent(sid)}&fbaShipmentId=${encodeURIComponent(fbaShipmentId)}`);
    histBox.innerHTML = history.length
      ? '<strong>补录历史：</strong>' + history.map(h =>
          `<div>${escHtml(h.created_at)} · ${escHtml(h.operator)} · 时区 ${escHtml(h.dest_timezone || '—')} · POD ${escHtml(h.actual_delivered_at || '—')} (${escHtml(h.actual_event_source || '—')}) · 凭证 ${escHtml(h.evidence_ref)}</div>`
        ).join('')
      : '暂无补录记录';
  } catch (err) {
    histBox.textContent = `历史读取失败: ${err.message}`;
  }
}

function renderCarrierDirectoryList() {
  const box = document.getElementById('carrier-dir-list');
  if (!state.carriers.length) {
    box.textContent = '暂无物流服务商，请在上方新增或先同步领星数据。';
    return;
  }
  box.innerHTML = '<strong>当前服务商名录（共 ' + state.carriers.length + ' 家）：</strong>' + state.carriers.map(c => {
    const tag = c.source === 'manual' ? '手工新增' : c.source === 'manual_linked_source' ? '复用领星源ID' : '领星同步源';
    return `<div class="carrier-directory-row"><span><strong style="color:var(--text)">${escHtml(c.name)}</strong> <span class="mono">(${escHtml(c.id)})</span> · <span class="pill pill-cyan">${tag}</span>${c.note ? ` · ${escHtml(c.note)}` : ''}</span><button type="button" class="btn btn-secondary btn-sm" data-remove-carrier="${escHtml(c.id)}" aria-label="删除${escHtml(c.name)}">删除</button></div>`;
  }).join('');
}

function openCarrierDirectoryModal() {
  const fb = document.getElementById('carrier-dir-feedback');
  fb.hidden = true;
  renderCarrierDirectoryList();
  document.getElementById('carrier-dir-dialog').showModal();
}

async function openCarrierBindModal(legId) {
  let targetLeg = null;
  let targetShipment = null;
  for (const s of state.shipments) {
    const found = s.legs.find(l => l.id === legId);
    if (found) { targetLeg = found; targetShipment = s; break; }
  }
  if (!targetLeg) return;

  const dialog = document.getElementById('carrier-bind-dialog');
  const form = document.getElementById('carrier-bind-form');
  form.elements.legId.value = legId;
  form.elements.sid.value = targetShipment.sid;
  form.elements.bindingSource.value = 'manual';
  form.elements.manualTrackingNo.value = targetLeg.trackingNo || '';
  form.elements.note.value = targetLeg.carrierBinding?.note || '';

  const fb = document.getElementById('carrier-lookup-result');
  fb.hidden = true;

  const select = document.getElementById('carrier-bind-select');
  const opts = [
    `<option value="">恢复领星原服务商（${escHtml(targetLeg.sourceCarrierName || targetLeg.sourceCarrierId)}）</option>`,
    ...state.carriers.map(c =>
      `<option value="${escHtml(c.id)}" ${c.id === targetLeg.carrierId ? 'selected' : ''}>${escHtml(c.name)} (${escHtml(c.id)})</option>`
    )
  ];
  select.innerHTML = opts.join('');
  if (targetLeg.carrierBinding?.carrierId) {
    const id=targetLeg.carrierBinding.carrierId;
    if(!state.carriers.some(c=>c.id===id))select.add(new Option(targetLeg.carrierName+'（已移出名录）',id));
    select.value = id;
  }

  document.getElementById('carrier-bind-context').innerHTML =
    `货件 <strong class="mono">${escHtml(targetShipment.fbaShipmentId)}</strong> · 店铺 ${escHtml(targetShipment.sid)} · 原领星服务商 <strong>${escHtml(targetLeg.sourceCarrierName || '未指定')}</strong> (<span class="mono">${escHtml(targetLeg.sourceCarrierId)}</span>) · 原单号 <span class="mono">${escHtml(targetLeg.sourceTrackingNo || '无')}</span>`;

  const auditBox = document.getElementById('carrier-bind-audit');
  auditBox.textContent = '加载绑定历史…';
  dialog.showModal();
  try {
    const { audit } = await api(`/api/logistics/carriers/audit?legId=${encodeURIComponent(legId)}`);
    auditBox.innerHTML = audit.length
      ? '<strong>归属审计历史：</strong>' + audit.map(a =>
          `<div>${escHtml(a.created_at)} · ${escHtml(a.action)} · ${escHtml(a.operator)} · 目标 ${escHtml(a.after?.carrier_name || '恢复源服务商')} ${a.note ? `· ${escHtml(a.note)}` : ''}</div>`
        ).join('')
      : '暂无人工绑定记录';
  } catch (err) {
    auditBox.textContent = `审计读取失败: ${err.message}`;
  }
}

/* =========================================================================
   Tab 2/3/4: 缺陷费与冲销、自动月结对账、物流商评级（保持既有 API 口径）
   ========================================================================= */
function currencyTotals(rows,amountOf,sign) {
  const totals = new Map();
  for (const r of rows) {
    const amount=amountOf(r);
    const decimals = amount.split('.')[1]?.length || 0;
    const sum = (totals.get(r.currency)?.sum || 0n) + sign*BigInt(amount.replace('.',''));
    totals.set(r.currency,{sum,decimals});
  }
  return [...totals].map(([currency,{sum,decimals}]) => {
    const digits = (sum < 0n ? -sum : sum).toString().padStart(decimals+1,'0');
    return [currency,(sum<0n?'-':'')+(decimals?digits.slice(0,-decimals)+'.'+digits.slice(-decimals):digits)];
  });
}
function inboundFeeNet(rows) {
  return currencyTotals(rows,r=>r.amount,-1n).map(parts=>parts.join(' ')).join(' / ');
}
function placementRows(){
  const account=document.getElementById('filter-account').value;
  return (state.placement?.lines || []).filter(r=>(account==='all'||r.account_id===account) && (!selectedSite()||String(r.sid)===selectedSite()) && feeMatchesMonth(r));
}
function placementStatus(){
  if(state.overview?.automaticUpdates?.placementError)return state.placement?.syncedAt?'更新失败，显示上次成功账单':'同步失败，尚无成功账单';
  return state.placement?.syncedAt?'':'等待首次同步';
}
function renderModuleSummary(){
  const rows=state.board.rows,placement=placementRows(),pending=placementStatus();
  const scoped=scopePeriod();
  const cards=[
    ['fulfillment','履约工作台',rows.length+' 票货件',rows.filter(r=>r.anomaly).length+' 票到达异常',scoped],
    ['ledger','履约明细',rows.filter(r=>r.receipt==='已收齐').length+' 票已收齐',rows.filter(r=>r.total==null).length+' 票支出待补录',scoped],
    ['defects','缺陷费与冲销',scopedInboundFees().length+' 条平台账单',(selectedMonth()?'全局 ':'')+state.fees.length+' 条人工核责或冲销',scoped],
    ['placement','入库配置服务费',state.placement?.syncedAt?(inboundFeeNet(placement)||'无入账记录'):pending,placement.length+' 条账单'+(pending&&state.placement?.syncedAt?' · '+pending:''),scoped],
    ['settlements','自动月结对账',state.statements.length+' 张对账单',state.statements.filter(r=>r.status!=='confirmed').length+' 张草稿待确认','全部物流商'],
    ['ratings','物流商评级',new Set(state.ratings.map(r=>r.carrierName)).size+' 家物流商',state.ratings.filter(r=>r.totalScore!=null).length+' / '+state.ratings.length+' 组有评分','全部物流商 · 近三个月']
  ];
  document.getElementById('module-summary-grid').innerHTML=cards.map(([tab,label,value,detail,scope])=>
    '<button type="button" data-home-tab="'+tab+'"><span>'+label+' ↗</span><strong>'+escHtml(value)+'</strong><span>'+escHtml(detail)+'</span><small>'+escHtml(scope)+'</small></button>').join('');
}
let placementPage=0;
const reportTables = new Map();
const reportValues = {
  'placement-rows': r => [r.posted_at.slice(0,10),r.shop,r.source_ref,r.matched?'已匹配':'未匹配',r.currency+' '+r.amount,r.settlement_id,r.line_id],
  'inbound-fee-rows': r => [r.source_ref,r.shop,r.posted_at.slice(0,10),r.currency+' '+r.amount,r.settlement_id+' / '+r.line_id],
  'defects-tbody': f => [f.source_bill_no+' / '+f.source_line_no,f.occurred_date+' / '+f.booking_month,f.carrier_name||f.carrier_id||'未归责',f.currency+' '+f.total_amount,FEE_STATUS_LABELS[f.status]?.text||f.status,(f.allocations||[]).map(a=>a.sid+':'+a.fba_shipment_id).join(' / ')||'未分摊'],
  'statements-tbody': s => [s.id+' / '+(s.statementType==='adjustment'?'调整单':'月结单'),s.periodMonth,s.carrierName,s.currency,s.status==='confirmed'?'已确认冻结':'草稿',s.calculatedFreightAmount,s.overrideDeltaAmount,s.freightAmount,s.defectDeductionAmount,s.netPayableAmount,s.pendingCount],
  'ratings-tbody': r => [[r.peerGroup.routeLane,r.peerGroup.serviceLevel,r.peerGroup.weightUnit,r.peerGroup.currency].join(' / '),r.carrierName,[r.grade,r.totalScore??'—'].join(' / '),r.onTimeRate==null?'—':(r.onTimeRate*100).toFixed(1)+'%',r.overdueUndeliveredCount,r.weightedUnitPrice,r.defectFreeRate==null?'—':(r.defectFreeRate*100).toFixed(1)+'%',r.scoreBreakdown?'准时 '+r.scoreBreakdown.onTimePoints+' + 单价 '+r.scoreBreakdown.pricePoints+' + 无缺陷 '+r.scoreBreakdown.defectFreePoints:r.insufficientReason||'样本不足']
};

function compareReportValue(a,b){
  const numeric=/^(?:([A-Z]{3}) )?(-?\d+(?:\.\d+)?)%?$/;
  const x=numeric.exec(a),y=numeric.exec(b);
  if(x&&y)return ledgerOrder.compare(x[1]||'',y[1]||'')||Number(x[2])-Number(y[2]);
  return ledgerOrder.compare(a,b);
}
function reportRows(id,rows,render,searchId){
  const body=document.getElementById(id),table=body.closest('table'),head=table.tHead;
  let view=reportTables.get(id);
  if(!view){
    const labels=Array.from(head.rows[0].cells,th=>th.textContent.trim());
    const bar=document.createElement('div');
    bar.className='filter-row report-tools';
    bar.innerHTML='<span class="section-hint">点击表头切换升降序，Shift + 点击追加排序。</span><button type="button" class="btn btn-secondary btn-sm">重置表格</button><span class="section-hint" role="status"></span>';
    table.closest('.table-wrap').before(bar);
    head.classList.add('report-head');
    view={labels,filters:new Map(),sort:[],count:bar.lastElementChild};reportTables.set(id,view);
    const refresh=()=>{if(id==='placement-rows')placementPage=0;render();};
    bar.querySelector('button').onclick=()=>{
      view.filters.clear();view.sort=[];
      if(searchId)document.getElementById(searchId).value='';
      refresh();
    };
    head.onclick=e=>{
      const btn=e.target.closest('button[data-col]');if(!btn)return;
      const col=Number(btn.dataset.col),old=view.sort.find(x=>x.col===col);
      const entry={col,dir:old?.dir===1?-1:1};
      if(!e.shiftKey)view.sort=[entry];else if(old)Object.assign(old,entry);else view.sort.push(entry);
      refresh();head.querySelector('button[data-col="'+col+'"]').focus();
    };
    head.onchange=e=>{
      const col=Number(e.target.dataset.col);
      if(e.target.value)view.filters.set(col,e.target.value);else view.filters.delete(col);
      refresh();head.querySelector('select[data-col="'+col+'"]').focus();
    };
  }
  const items=rows.map(row=>({row,values:reportValues[id](row).map(v=>String(v??'—')||'—')}));
  const filtered=items.filter(({values})=>[...view.filters].every(([col,v])=>values[col]===v));
  if(view.sort.length)filtered.sort((a,b)=>{
    for(const {col,dir} of view.sort){const n=compareReportValue(a.values[col],b.values[col]);if(n)return dir*n;}
    return 0;
  });
  head.innerHTML='<tr>'+view.labels.map((label,col)=>{
    if(label==='操作')return '<th scope="col">操作</th>';
    const index=view.sort.findIndex(s=>s.col===col),dir=view.sort[index]?.dir;
    const values=new Set(items.map(it=>it.values[col]));if(view.filters.has(col))values.add(view.filters.get(col));
    const options=[...values].sort(compareReportValue).map(v=>'<option'+(view.filters.get(col)===v?' selected':'')+'>'+escHtml(v)+'</option>').join('');
    const arrow=dir?(dir===1?'↑':'↓')+(view.sort.length>1?String(index+1):''):'↕';
    return '<th scope="col"'+(index===0?' aria-sort="'+(dir===1?'ascending':'descending')+'"':'')+'><button type="button" data-col="'+col+'">'+escHtml(label)+' '+arrow+'</button><select aria-label="筛选'+escHtml(label)+'" data-col="'+col+'"><option value="">全部</option>'+options+'</select></th>';
  }).join('')+'</tr>';
  view.count.textContent='匹配 '+filtered.length+' 条';
  return filtered.map(it=>it.row);
}
const feeChargeOnly={placement:false,defects:false};
function feeShipmentButton(r){
  return r.matched?'<button type="button" class="btn btn-secondary btn-sm" data-fee-fba="'+escHtml(r.source_ref)+'" data-sid="'+escHtml(r.sid)+'">'+escHtml(r.source_ref)+'</button>':
    escHtml(r.source_ref||'无原始关联号')+'<div class="section-hint">近半年台账未匹配</div>';
}
function renderPlacement(){
  const query=document.getElementById('placement-search').value.trim().toLowerCase();
  const baseRows=placementRows().filter(r=>(!feeChargeOnly.placement || Number(r.amount)<0) && [r.shop,r.source_ref,r.settlement_id,r.line_id].some(v=>String(v).toLowerCase().includes(query)));
  const rows=reportRows('placement-rows',baseRows,renderPlacement,'placement-search');
  const pages=Math.max(1,Math.ceil(rows.length/50));
  placementPage=Math.min(placementPage,pages-1);
  const account=scopePeriod();
  document.getElementById('placement-summary').textContent=[account,feeChargeOnly.placement&&'仅扣费记录',rows.length+' 条账单',rows.length&&'净扣费 '+inboundFeeNet(rows),placementStatus(),state.placement?.syncedAt&&'上次同步 '+new Date(state.placement.syncedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 北京时间'].filter(Boolean).join(' · ');
  document.getElementById('placement-rows').innerHTML=rows.slice(placementPage*50,(placementPage+1)*50).map(r=>
    '<tr><td>'+escHtml(r.posted_at.slice(0,10))+'</td><td>'+escHtml(r.shop)+'</td><td>'+feeShipmentButton(r)+'</td>'+
    [r.matched?'已匹配':'未匹配',r.currency+' '+r.amount,r.settlement_id,r.line_id].map(v=>'<td>'+escHtml(v)+'</td>').join('')+'</tr>').join('')||'<tr><td colspan="7">'+escHtml(placementStatus()||'当前范围无入账记录')+'</td></tr>';
  document.getElementById('placement-page').textContent=(placementPage+1)+' / '+pages;
  document.getElementById('placement-prev').disabled=placementPage===0;
  document.getElementById('placement-next').disabled=placementPage===pages-1;
}
function renderInboundFees() {
  const search = document.getElementById('inbound-fee-search').value.trim().toLowerCase();
  const account = document.getElementById('inbound-fee-account').value;
  const baseRows = scopedInboundFees().filter(r => (!feeChargeOnly.defects || Number(r.amount)<0) && (account === 'all' || r.account_id === account) &&
    [r.source_ref,r.shop,r.settlement_id,r.line_id].some(v => v.toLowerCase().includes(search)));
  const rows=reportRows('inbound-fee-rows',baseRows,renderInboundFees,'inbound-fee-search');
  const net = inboundFeeNet(rows);
  document.getElementById('inbound-fee-summary').textContent = scopePeriod()+' · '+(feeChargeOnly.defects?'仅扣费记录 · ':'')+rows.length+' 条'+(net?' · 净扣费 '+net:'')+
    (state.overview?.automaticUpdates?.feeError?' · 同步失败，等待重试':'');
  const body=document.getElementById('inbound-fee-rows');
  body.innerHTML=rows.map(r=>`<tr><td>${feeShipmentButton(r)}</td>
    <td>${escHtml(r.shop)}</td><td>${escHtml(r.posted_at.slice(0,10))}</td><td>${escHtml(r.currency)} ${escHtml(r.amount)}</td>
    <td>${escHtml(r.settlement_id)} / ${escHtml(r.line_id)}</td></tr>`).join('') || '<tr><td colspan="5">暂无匹配的领星账单行</td></tr>';
}
function renderDefects() {
  const select = document.getElementById('inbound-fee-account');
  const previous = select.value;
  const groups = new Map();
  for (const row of scopedInboundFees()) {
    if (!groups.has(row.account_id)) groups.set(row.account_id,new Set());
    groups.get(row.account_id).add(row.shop);
  }
  const options = Array.from(groups, ([id, shops]) =>
    new Option([...shops].sort().join(' / ') + '（' + id + '）', id)).sort((a,b) => a.text.localeCompare(b.text));
  select.replaceChildren(new Option('全部账号','all'), ...options);
  select.value = groups.has(previous) ? previous : 'all';
  renderInboundFees();
  const tbody = document.getElementById('defects-tbody');
  const visible=reportRows('defects-tbody',state.fees,renderDefects);
  if (!visible.length && state.fees.length) {tbody.innerHTML='<tr><td colspan="'+tbody.closest('table').tHead.rows[0].cells.length+'">当前条件下暂无明细</td></tr>';return;}
  if (!state.fees.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="section-hint">暂无人工核责或冲销记录</td></tr>';
    return;
  }
  tbody.innerHTML = visible.map(f => {
    const st = FEE_STATUS_LABELS[f.status] || { text: f.status, cls: 'pill-muted' };
    const allocText = (f.allocations || []).map(a => `${a.sid}:${a.fba_shipment_id} (${a.currency} ${a.allocated_amount})`).join('<br>') || '未分摊';
    const canReverse = !f.reversed_fee_id && f.status !== 'reversed';
    return `<tr>
      <td class="mono">${escHtml(f.source_bill_no)} / ${escHtml(f.source_line_no)}${f.reversed_fee_id ? `<div class="section-hint">冲销原单 ${escHtml(f.reversed_fee_id.slice(0, 8))}</div>` : ''}</td>
      <td class="mono">${escHtml(f.occurred_date)} / ${escHtml(f.booking_month)}</td>
      <td>${escHtml(f.carrier_name || f.carrier_id || '未归责')}</td>
      <td class="mono"><strong>${escHtml(f.currency)} ${escHtml(f.total_amount)}</strong></td>
      <td>
        <span class="pill ${st.cls}">${st.text}</span>
        <div class="section-hint">${escHtml(f.reversal_reason || f.responsibility_basis || '—')}</div>
      </td>
      <td class="mono">${allocText}</td>
      <td>${canReverse ? `<button type="button" class="btn btn-secondary btn-sm btn-reverse-fee" data-fee-id="${escHtml(f.id)}">次月冲销</button>` : '—'}</td>
    </tr>`;
  }).join('');

  for (const btn of tbody.querySelectorAll('.btn-reverse-fee')) {
    btn.addEventListener('click', async () => {
      const reason = prompt('请输入冲销原因（将保留原记录并在次月生成引用原行的冲销记录）：', '承运商申诉通过核减');
      if (!reason) return;
      const month = prompt('请输入冲销入账月（YYYY-MM）：', '2026-06');
      if (!month) return;
      try {
        await api('/api/logistics/defect-fees/reverse', {
          method: 'POST',
          body: JSON.stringify({ feeId: btn.dataset.feeId, reversalMonth: month, reversalDate: `${month}-01`, reason })
        });
        showBanner('已完成冲销并保留原缺陷费记录');
        await refreshAll();
      } catch (err) {
        showBanner(`冲销失败：${err.message}`, true);
      }
    });
  }
}

function renderStatements() {
  const tbody = document.getElementById('statements-tbody');
  const visible=reportRows('statements-tbody',state.statements,renderStatements);
  if (!visible.length && state.statements.length) {tbody.innerHTML='<tr><td colspan="'+tbody.closest('table').tHead.rows[0].cells.length+'">当前条件下暂无明细</td></tr>';return;}
  if (!state.statements.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="section-hint">暂无月结对账单，请选择月份点击「生成 / 重算月结账单」</td></tr>';
    return;
  }
  tbody.innerHTML = visible.map(s => {
    const isConfirmed = s.status === 'confirmed';
    const typeLabel = s.statementType === 'adjustment' ? `调整单(引用 ${s.originalStatementId})` : '月结单';
    return `<tr>
      <td class="mono"><strong>${escHtml(s.id)}</strong><div class="section-hint">${escHtml(typeLabel)}</div></td>
      <td class="mono">${escHtml(s.periodMonth)}</td>
      <td>${escHtml(s.carrierName)}</td>
      <td class="mono">${escHtml(s.currency)}</td>
      <td><span class="pill ${isConfirmed ? 'pill-green' : 'pill-amber'}">${isConfirmed ? '已确认冻结' : '草稿'}</span></td>
      <td class="mono">${escHtml(s.calculatedFreightAmount)}</td>
      <td class="mono">${escHtml(s.overrideDeltaAmount)}</td>
      <td class="mono">${escHtml(s.freightAmount)}</td>
      <td class="mono">${escHtml(s.defectDeductionAmount)}</td>
      <td class="mono"><strong>${escHtml(s.netPayableAmount)}</strong></td>
      <td class="mono">${s.pendingCount}</td>
      <td>
        <div class="filter-row">
          <button type="button" class="btn btn-secondary btn-sm btn-view-stmt" data-id="${escHtml(s.id)}">溯源</button>
          ${!isConfirmed ? `<button type="button" class="btn btn-primary btn-sm btn-confirm-stmt" data-id="${escHtml(s.id)}">确认冻结</button>` : ''}
          <a class="btn btn-secondary btn-sm" href="/api/logistics/settlements/${encodeURIComponent(s.id)}/export?format=csv">CSV</a>
        </div>
      </td>
    </tr>`;
  }).join('');

  for (const btn of tbody.querySelectorAll('.btn-view-stmt')) {
    btn.addEventListener('click', () => showStatementDetail(btn.dataset.id));
  }
  for (const btn of tbody.querySelectorAll('.btn-confirm-stmt')) {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/logistics/settlements/confirm', {
          method: 'POST',
          body: JSON.stringify({ statementId: btn.dataset.id, operator: 'finance-lead' })
        });
        showBanner(`对账单 ${btn.dataset.id} 已确认并冻结`);
        await refreshAll();
      } catch (err) {
        showBanner(`确认失败：${err.message}`, true);
      }
    });
  }
}

function showStatementDetail(id) {
  const s = state.statements.find(x => x.id === id);
  if (!s) return;
  const sec = document.getElementById('statement-detail-section');
  sec.hidden = false;
  document.getElementById('statement-detail-title').textContent = `账单溯源明细 · ${s.id} (${s.periodMonth} / ${s.carrierName} / ${s.currency})`;
  const snap = s.snapshot || {};
  const freightRows = (snap.freightLines || []).map(l =>
    `<tr><td class="mono">${escHtml(l.fbaShipmentId)}</td><td class="mono">${escHtml(l.shipmentSn)}</td><td class="mono">${escHtml(l.weight)} ${escHtml(l.weightUnit)}</td><td class="mono">${escHtml(l.unitPrice)}</td><td class="mono">${escHtml(l.calculatedFreight)}</td><td class="mono">${escHtml(l.overrideDelta)}</td><td class="mono"><strong>${escHtml(l.effectiveFreight)}</strong></td></tr>`
  ).join('') || '<tr><td colspan="7" class="section-hint">无运费行</td></tr>';

  const defectRows = (snap.defectLines || []).map(d =>
    `<tr><td class="mono">${escHtml(d.sourceBillNo)}/${escHtml(d.sourceLineNo)}</td><td class="mono">${escHtml(d.fbaShipmentId || '—')}</td><td>${escHtml(d.lineType)}</td><td class="mono"><strong>${escHtml(d.amount)}</strong></td><td>${escHtml(d.reversalReason || d.responsibilityBasis || '')}</td></tr>`
  ).join('') || '<tr><td colspan="5" class="section-hint">无已核缺陷费/冲销行</td></tr>';

  const pendingRows = (snap.pendingItems || []).map(p =>
    `<li>${escHtml(p.type)} · ${escHtml(p.fbaShipmentId || p.sourceBillNo || '')} — ${escHtml(p.reason)}</li>`
  ).join('');

  document.getElementById('statement-detail-body').innerHTML = `
    <h3>运费明细行</h3>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>货件号</th><th>发货单号</th><th>重量</th><th>单价</th><th>计算价</th><th>改价差额</th><th>生效运费</th></tr></thead><tbody>${freightRows}</tbody></table></div>
    <h3>缺陷扣款与冲销行</h3>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>原账单/行号</th><th>关联货件</th><th>类型</th><th>金额</th><th>依据/原因</th></tr></thead><tbody>${defectRows}</tbody></table></div>
    ${pendingRows ? `<h3>待核/阻断项（未计入应付）</h3><ul>${pendingRows}</ul>` : ''}
  `;
}

function renderRatings() {
  document.getElementById('rating-period').textContent = `近三个月 · ${state.ratingPeriod || ''}`;
  const tbody = document.getElementById('ratings-tbody');
  const visible=reportRows('ratings-tbody',state.ratings,renderRatings);
  if (!visible.length && state.ratings.length) {tbody.innerHTML='<tr><td colspan="'+tbody.closest('table').tHead.rows[0].cells.length+'">当前条件下暂无明细</td></tr>';return;}
  if (!state.ratings.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="section-hint">暂无评级数据</td></tr>';
    return;
  }
  tbody.innerHTML = visible.map(r => {
    const pg = r.peerGroup;
    const gradeCls = r.grade === 'A' ? 'pill-green' : r.grade === 'B' ? 'pill-cyan' : r.grade === 'C' ? 'pill-amber' : r.grade === 'D' ? 'pill-red' : 'pill-muted';
    const breakdown = r.scoreBreakdown
      ? `准时 ${r.scoreBreakdown.onTimePoints} + 单价 ${r.scoreBreakdown.pricePoints} + 无缺陷 ${r.scoreBreakdown.defectFreePoints}`
      : r.insufficientReason || '样本不足';
    return `<tr>
      <td class="mono">${escHtml(pg.routeLane)} / ${escHtml(pg.serviceLevel)}<div class="section-hint">${escHtml(pg.weightUnit)} · ${escHtml(pg.currency)}</div></td>
      <td><strong>${escHtml(r.carrierName)}</strong><div class="section-hint mono">${escHtml(r.ratingVersion)}</div></td>
      <td><span class="pill ${gradeCls}">${escHtml(r.grade)}</span> <strong class="mono">${r.totalScore ?? '—'}</strong></td>
      <td class="mono">${r.onTimeRate != null ? `${(r.onTimeRate * 100).toFixed(1)}%` : '—'}<div class="section-hint">分母 ${r.denominator} · 覆盖 ${(r.coverageRate * 100).toFixed(0)}%</div></td>
      <td class="mono">${r.overdueUndeliveredCount}</td>
      <td class="mono">${r.weightedUnitPrice ?? '—'} / ${r.groupMedianUnitPrice ?? '—'}</td>
      <td class="mono">${r.defectFreeRate != null ? `${(r.defectFreeRate * 100).toFixed(1)}%` : '—'} (${r.defectShipmentCount}票)</td>
      <td class="section-hint">${escHtml(breakdown)}</td>
    </tr>`;
  }).join('');
}

/* =========================================================================
   事件绑定、轻微 3D 倾斜与全键盘导航
   ========================================================================= */
function bindEvents() {
  document.getElementById('rail-sort').onchange=renderShipmentRail;
  document.getElementById('journey-points').onclick=e=>{
    const button=e.target.closest('[data-point]');
    if(!button)return;
    journeyPoint=button.dataset.point;
    renderJourney(getSelectedShipment());
    renderIsoFreightCanvas(performance.now());
  };
  bindLedger();
  document.getElementById('inbound-fee-account').addEventListener('change',renderInboundFees);
  document.getElementById('inbound-fee-search').addEventListener('input',renderInboundFees);
  for(const id of ['inbound-fee-rows','placement-rows']){
    document.getElementById(id).addEventListener('click',event=>{
      const button=event.target.closest('[data-fee-fba]');
      if(button)void openShipmentDetail(button.dataset.sid,button.dataset.feeFba);
    });
  }
  for(const id of monthControls)document.getElementById(id).addEventListener('change',event=>{
    if(chooseMonth(event.target.value))void refreshAll({reuseBoard:true});
  });
  document.getElementById('sites-reset').addEventListener('click',()=>{
    const account=document.getElementById('filter-account');
    account.value='all';
    account.dispatchEvent(new Event('change'));
  });
  document.getElementById('operations-sites').addEventListener('click',async event=>{
    const button=event.target.closest('[data-overview-site]');
    if(!button)return;
    const account=document.getElementById('filter-account'),site=document.getElementById('filter-account-site');
    if(account.value!==button.dataset.overviewAccount){
      account.value=button.dataset.overviewAccount;
      site.value='';
      await refreshAll();
    }
    if([...site.options].some(option=>option.value===button.dataset.overviewSite) && site.value!==button.dataset.overviewSite){
      site.value=button.dataset.overviewSite;
      await refreshAll({reuseBoard:true});
    }
    if(account.value===button.dataset.overviewAccount && state.boardScope===accountQuery() &&
      state.board?.rows.some(row=>String(row.sid)===button.dataset.overviewSite)){
      document.getElementById('tab-fulfillment').click();
    }
  });
  document.getElementById('filter-expense').addEventListener('change', refreshAll);
  document.getElementById('expense-close').onclick = () => document.getElementById('expense-dialog').close();
  // Subtle 3D tilt respecting prefers-reduced-motion
  if (!reducedMotion) {
    const tiltTarget = document.getElementById('hero-tilt-target');
    tiltTarget.addEventListener('pointermove', e => {
      const rect = tiltTarget.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      tiltTarget.style.setProperty('--tilt-x', `${(-ny * 6).toFixed(2)}deg`);
      tiltTarget.style.setProperty('--tilt-y', `${(nx * 8).toFixed(2)}deg`);
    });
    tiltTarget.addEventListener('pointerleave', () => {
      tiltTarget.style.setProperty('--tilt-x', '0deg');
      tiltTarget.style.setProperty('--tilt-y', '0deg');
    });
  }

  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-home-tab]');
    if(!button)return;
    const tab=button.dataset.homeTab;
    if(Object.hasOwn(feeChargeOnly,tab))feeChargeOnly[tab]=button.hasAttribute('data-charges');
    const tables={placement:['placement-rows'],defects:['inbound-fee-rows','defects-tbody'],settlements:['statements-tbody'],ratings:['ratings-tbody']};
    for(const id of tables[tab]||[]){
      const view=reportTables.get(id);if(view){view.filters.clear();view.sort=[];}
    }
    if(tab==='settlements')renderStatements();
    if(tab==='ratings')renderRatings();
    if(tab==='defects')renderDefects();
    if(tab==='placement'){placementPage=0;document.getElementById('placement-search').value='';renderPlacement();}
    if(tab==='defects'){document.getElementById('inbound-fee-search').value='';document.getElementById('inbound-fee-account').value='all';renderInboundFees();}
    const target=document.getElementById('tab-'+tab);
    if(button.hasAttribute('data-charges'))target.setAttribute('data-opening-charges','');
    target.click();
    target.removeAttribute('data-opening-charges');
    if(button.closest('#module-summary-grid')&&tab==='fulfillment')document.getElementById('orbit-distribution').scrollIntoView({block:'center'});
  });
  document.getElementById('placement-search').oninput=()=>{placementPage=0;renderPlacement();};
  document.getElementById('placement-prev').onclick=()=>{placementPage--;renderPlacement();};
  document.getElementById('placement-next').onclick=()=>{placementPage++;renderPlacement();};
  // Tab switching with ArrowLeft / ArrowRight keyboard support
  const tabs = [...document.querySelectorAll('.tab-btn')];
  const activateTab = tab => {
    if(isLedgerHash())history.replaceState(null,'',location.pathname+location.search);
    if(Object.hasOwn(feeChargeOnly,tab.dataset.tab)){
      const active=tab.dataset.tab;
      if(!tab.hasAttribute('data-opening-charges'))feeChargeOnly[active]=false;
      if(active==='placement')renderPlacement();else renderDefects();
    }
    if(tab.dataset.tab==='ledger'){
      resetLedgerTools();
      Object.assign(drill,{focused:false,group:'receipt',filter:'',page:0});
      document.getElementById('ledger-search').value='';
      renderLedger();
    }
    showLogisticsTab(tab);
  };
  for (let i = 0; i < tabs.length; i++) {
    tabs[i].addEventListener('click', () => activateTab(tabs[i]));
    tabs[i].addEventListener('keydown', e => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = tabs[(i + 1) % tabs.length];
        next.focus();
        activateTab(next);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = tabs[(i - 1 + tabs.length) % tabs.length];
        prev.focus();
        activateTab(prev);
      }
    });
  }

  // Keyboard navigation on left shipment listbox (ArrowUp / ArrowDown / Home / End)
  const listbox = document.getElementById('shipment-listbox');
  listbox.addEventListener('keydown', e => {
    const items = [...listbox.querySelectorAll('.rail-item')];
    if (!items.length) return;
    const idx = items.findIndex(el => el.dataset.key === state.selectedKey);
    let nextIdx = idx;
    if (e.key === 'ArrowDown') nextIdx = idx < items.length - 1 ? idx + 1 : 0;
    else if (e.key === 'ArrowUp') nextIdx = idx > 0 ? idx - 1 : items.length - 1;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    else return;
    e.preventDefault();
    const targetKey = items[nextIdx].dataset.key;
    selectShipment(targetKey);
    const updatedBtn = listbox.querySelector(`.rail-item[data-key="${CSS.escape(targetKey)}"]`);
    updatedBtn?.focus();
  });

  document.getElementById('filter-account').addEventListener('change',()=>{
    document.getElementById('filter-account-site').value='';
    refreshAll();
  });
  document.getElementById('filter-account-site').addEventListener('change',()=>refreshAll({reuseBoard:true}));
  document.getElementById('filter-status').addEventListener('change', refreshAll);
  let searchTimer;
  document.getElementById('filter-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refreshAll, 200);
  });
  document.getElementById('btn-load-more').addEventListener('click', loadNextShipmentsPage);

  document.getElementById('btn-sync-live').addEventListener('click', async () => {
    try {
      showBanner('正在同步真实领星 FBA 货件与发货单详情…');
      const res = await api('/api/logistics/sync', { method: 'POST', body: JSON.stringify({ mode: 'live' }) });
      showBanner(`真实领星同步完成：共 ${res.shopCount} 个店铺`);
      await refreshAll();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  const pricingDialog = document.getElementById('pricing-dialog');
  document.getElementById('btn-close-pricing').addEventListener('click', () => pricingDialog.close());
  document.getElementById('btn-cancel-pricing').addEventListener('click', () => pricingDialog.close());
  document.getElementById('pricing-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/logistics/pricing', {
        method: 'POST',
        body: JSON.stringify({
          legId: fd.get('legId'),
          expectedVersion: Number(fd.get('expectedVersion')),
          unitPrice: String(fd.get('unitPrice')).trim(),
          currency: String(fd.get('currency')).trim().toUpperCase(),
          manualOverrideAmount: String(fd.get('manualOverrideAmount')).trim() || null,
          overrideReason: String(fd.get('overrideReason')).trim() || null,
          operator: String(fd.get('operator')).trim() || 'operator'
        })
      });
      pricingDialog.close();
      showBanner('计价与审计记录已保存');
      await refreshAll();
    } catch (err) {
      showBanner(`计价保存失败：${err.message}`, true);
    }
  });

  const evDialog = document.getElementById('evidence-dialog');
  document.getElementById('btn-close-evidence').addEventListener('click', () => evDialog.close());
  document.getElementById('btn-cancel-evidence').addEventListener('click', () => evDialog.close());

  const carrierDirDialog = document.getElementById('carrier-dir-dialog');
  document.getElementById('btn-carrier-dir').addEventListener('click', openCarrierDirectoryModal);
  document.getElementById('btn-close-carrier-dir').addEventListener('click', () => carrierDirDialog.close());
  document.getElementById('carrier-dir-list').addEventListener('click',async e=>{
    const button=e.target.closest('[data-remove-carrier]');
    if(!button)return;
    const carrier=state.carriers.find(c=>c.id===button.dataset.removeCarrier);
    if(!carrier || !window.confirm('将「'+carrier.name+'」移出本机服务商名录？已有货件和账单将保留原归属。'))return;
    button.disabled=true;
    const fb=document.getElementById('carrier-dir-feedback');
    try{
      await api('/api/logistics/carriers?'+new URLSearchParams({id:carrier.id}),{method:'DELETE'});
      state.carriers=state.carriers.filter(c=>c.id!==carrier.id);
      renderCarrierDirectoryList();renderLedger();
      fb.className='lookup-feedback is-ok';fb.textContent='已从名录删除「'+carrier.name+'」';
    }catch(err){
      button.disabled=false;
      fb.className='lookup-feedback is-err';fb.textContent=err.message;
    }
    fb.hidden=false;
  });
  document.getElementById('carrier-create-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fb = document.getElementById('carrier-dir-feedback');
    try {
      const res = await api('/api/logistics/carriers', {
        method: 'POST',
        body: JSON.stringify({
          name: String(fd.get('name')).trim(),
          note: String(fd.get('note')).trim() || null,
          operator: String(fd.get('operator')).trim() || 'ops-admin'
        })
      });
      fb.hidden = false;
      fb.className = 'lookup-feedback is-ok';
      fb.textContent = res.carrier.reusedSourceId
        ? `已加入名录并复用已有领星源 ID：${res.carrier.id}（${res.carrier.name}）`
        : `已新增服务商：${res.carrier.name}（${res.carrier.id}）`;
      e.target.reset();
      await refreshAll();
      renderCarrierDirectoryList();
    } catch (err) {
      fb.hidden = false;
      fb.className = 'lookup-feedback is-err';
      fb.textContent = err.message;
    }
  });

  const bindDialog = document.getElementById('carrier-bind-dialog');
  document.getElementById('btn-close-carrier-bind').addEventListener('click', () => bindDialog.close());
  document.getElementById('btn-cancel-carrier-bind').addEventListener('click', () => bindDialog.close());
  document.getElementById('btn-lookup-carrier').addEventListener('click', async () => {
    const form = document.getElementById('carrier-bind-form');
    const trackingNo = String(form.elements.manualTrackingNo.value || '').trim();
    const sid = form.elements.sid.value;
    const fb = document.getElementById('carrier-lookup-result');
    if (!trackingNo) {
      fb.hidden = false;
      fb.className = 'lookup-feedback is-warn';
      fb.textContent = '请先输入要查询的运单号';
      return;
    }
    try {
      const res = await api('/api/logistics/carriers/lookup', {
        method: 'POST',
        body: JSON.stringify({ trackingNo, sid })
      });
      fb.hidden = false;
      if(res.status==='matched' && res.carrier && !Array.from(form.elements.carrierId.options).some(o=>o.value===res.carrier.id)){
        fb.className='lookup-feedback is-warn';
        fb.textContent='运单匹配的服务商已移出名录：'+res.carrier.name;
      }else if (res.status === 'matched' && res.carrier) {
        fb.className = 'lookup-feedback is-ok';
        fb.textContent = res.message;
        form.elements.carrierId.value = res.carrier.id;
        form.elements.bindingSource.value = 'tracking_lookup';
      } else if (res.status === 'cross_shop' || res.status === 'conflict') {
        fb.className = 'lookup-feedback is-err';
        fb.textContent = res.message;
      } else {
        fb.className = 'lookup-feedback is-warn';
        fb.textContent = res.message;
      }
    } catch (err) {
      fb.hidden = false;
      fb.className = 'lookup-feedback is-err';
      fb.textContent = err.message;
    }
  });
  document.getElementById('carrier-bind-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const selectedCarrierId = String(fd.get('carrierId') || '').trim();
    try {
      await api('/api/logistics/carriers/bind', {
        method: 'POST',
        body: JSON.stringify({
          legId: fd.get('legId'),
          carrierId: selectedCarrierId || null,
          manualTrackingNo: String(fd.get('manualTrackingNo') || '').trim() || null,
          bindingSource: fd.get('bindingSource') || 'manual',
          note: String(fd.get('note') || '').trim() || null,
          operator: String(fd.get('operator') || '').trim() || 'ops-admin'
        })
      });
      bindDialog.close();
      showBanner(selectedCarrierId ? '服务商已保存到本机台账，尚未写回领星' : '本机运输段已恢复使用领星原服务商');
      await refreshAll();
    } catch (err) {
      showBanner(`服务商绑定失败：${err.message}`, true);
    }
  });
  document.getElementById('evidence-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/logistics/shipments/evidence', {
        method: 'POST',
        body: JSON.stringify({
          sid: fd.get('sid'),
          fbaShipmentId: fd.get('fbaShipmentId'),
          destTimezone: String(fd.get('destTimezone')).trim() || null,
          destCountry: String(fd.get('destCountry')).trim() || null,
          actualDeliveredAt: String(fd.get('actualDeliveredAt')).trim() || null,
          actualEventSource: fd.get('actualEventSource'),
          evidenceRef: String(fd.get('evidenceRef')).trim(),
          operator: String(fd.get('operator')).trim() || 'ops-auditor'
        })
      });
      evDialog.close();
      showBanner('POD 证据与目的仓时区已保存并记录审计');
      await refreshAll();
    } catch (err) {
      showBanner(`补录失败：${err.message}`, true);
    }
  });

  document.getElementById('defect-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const targets = String(fd.get('targetShipments')).split(',').map(s => s.trim()).filter(Boolean).map(pair => {
      const [sid, fbaShipmentId] = pair.split(':');
      return { sid: sid?.trim(), fbaShipmentId: fbaShipmentId?.trim(), weight: 1 };
    });
    try {
      const res = await api('/api/logistics/defect-fees', {
        method: 'POST',
        body: JSON.stringify({
          sourceBillNo: fd.get('sourceBillNo'),
          sourceLineNo: fd.get('sourceLineNo'),
          currency: String(fd.get('currency')).toUpperCase(),
          totalAmount: fd.get('totalAmount'),
          occurredDate: fd.get('occurredDate'),
          bookingMonth: fd.get('bookingMonth') || undefined,
          carrierId: fd.get('carrierId') || null,
          responsibilityBasis: fd.get('responsibilityBasis') || null,
          status: fd.get('status'),
          targets
        })
      });
      showBanner(res.deduplicated ? '该账单行已存在（幂等去重）' : '缺陷费已入账并完成分摊');
      await refreshAll();
    } catch (err) {
      showBanner(`缺陷费录入失败：${err.message}`, true);
    }
  });

  document.getElementById('btn-run-settlement').addEventListener('click', async () => {
    const month = document.getElementById('settlement-month').value;
    try {
      const res = await api('/api/logistics/settlements/run', {
        method: 'POST',
        body: JSON.stringify({ periodMonth: month, triggerType: 'manual' })
      });
      showBanner(`账期 ${month} 月结完成，共生成/更新 ${res.statements.length} 份对账单`);
      await refreshAll();
    } catch (err) {
      showBanner(`月结执行失败：${err.message}`, true);
    }
  });

  document.getElementById('btn-close-detail').addEventListener('click', () => {
    document.getElementById('statement-detail-section').hidden = true;
  });
  document.getElementById('btn-refresh-ratings').addEventListener('click', () => {
    clearBanner();
    refreshAll();
  });
}

const sourceStatusLabels = new Map(Array.from(document.querySelectorAll('#filter-status option'), o => [o.value, o.textContent]));
bindEvents();
startIsoAnimation();
refreshAll().then(openLedgerHash);

// Refresh the visible ledger when the server commits a new source revision.
let checkingLedger = false;
setInterval(async () => {
  if (document.hidden || checkingLedger || !state.overview || document.querySelector('dialog[open]')) return;
  checkingLedger = true;
  try {
    if(!state.loadingMore)await refreshAll({background:true});
  } catch { /* The next poll retries while the current view remains usable. */ }
  finally { checkingLedger = false; }
}, 60000);
