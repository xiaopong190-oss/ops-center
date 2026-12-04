/**
 * Warehouse Operations Analysis Model & Shared Contract
 *
 * Exports:
 * - buildWarehouseFacts(workspace, options)  Generates / normalizes shared warehouse facts & demo fixtures
 * - summarizeWarehouse(input, options)       Computes dashboard metrics, 3D blocks, trends & homepage highlight
 * - Shared helpers for fee deduplication, timezone dates, FX conversion, DoS & ratio math
 *
 * Pure ES module: compatible with both browser and Node.js.
 */

export const FORMULA_VERSION = 'warehouse.v1.0.0';
export const SCHEMA_VERSION = 'shared-facts.v1.0.0';
export const UNASSIGNED_WAREHOUSE_ID = 'UNASSIGNED';
export const UNASSIGNED_WAREHOUSE_NAME = '仓库待归属';

export const AGE_BUCKETS = ['0-90', '91-180', '181-270', '271-365', '365+'];
export const AGED_BUCKETS = ['181-270', '271-365', '365+'];

export const AGE_BUCKET_META = {
  '0-90': { label: '0-90天', shortLabel: '0-90d', color: '#22d3ee', isAged: false, order: 0 },
  '91-180': { label: '91-180天', shortLabel: '91-180d', color: '#38bdf8', isAged: false, order: 1 },
  '181-270': { label: '181-270天', shortLabel: '181-270d', color: '#f59e0b', isAged: true, order: 2 },
  '271-365': { label: '271-365天', shortLabel: '271-365d', color: '#fb7185', isAged: true, order: 3 },
  '365+': { label: '365天以上', shortLabel: '365d+', color: '#ef4444', isAged: true, order: 4 },
};

export const VALID_ORDER_EXCLUDE_STATUSES = new Set([
  'cancelled',
  'canceled',
  'void',
  'invalid',
  'pending_payment',
  'failed',
]);

const DEFAULT_FX_RATES = {
  baseCurrency: 'CNY',
  rateDate: '2026-10-31',
  source: '演示换算率',
  rates: {
    CNY: 1,
    USD: 7.24,
    EUR: 7.86,
    GBP: 9.28,
    JPY: 0.048,
    CAD: 5.26,
    AUD: 4.78,
  },
};

const DEFAULT_RATE_CARDS = [
  {site:'JP', currency:'JPY', effectiveFrom:'2026-04-01', billingUnit:'cbm/month',
    regularRatePerUnit:4300, agedRates:{'181-270':8200,'271-365':15000,'365+':25000}, source:'日本站演示计费假设'},
  {
    site: 'US',
    currency: 'USD',
    effectiveFrom: '2026-04-01',
    billingUnit: 'cuft/month',
    regularRatePerUnit: 0.78,
    agedRates: {
      '181-270': 1.5,
      '271-365': 3.8,
      '365+': 6.9,
    },
    source: 'FBA US 2026 仓储费率表（演示）',
  },
  {
    site: 'DE',
    currency: 'EUR',
    effectiveFrom: '2026-04-01',
    billingUnit: 'cbm/month',
    regularRatePerUnit: 26.0,
    agedRates: {
      '181-270': 48.0,
      '271-365': 115.0,
      '365+': 210.0,
    },
    source: 'FBA EU/DE 2026 仓储费率表（演示）',
  },
  {
    site: 'UK',
    currency: 'GBP',
    effectiveFrom: '2026-04-01',
    billingUnit: 'cuft/month',
    regularRatePerUnit: 0.72,
    agedRates: {
      '181-270': 1.35,
      '271-365': 3.4,
      '365+': 6.2,
    },
    source: 'FBA UK 2026 仓储费率表（演示）',
  },
];

// ---------- Pure Calendar & Timezone Utilities ----------

export function roundNum(value, decimals = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function deterministicHash(input) {
  const str = String(input ?? '');
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function formatDateInTimeZone(dateInput, timeZone = 'UTC') {
  if (!dateInput) return null;
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    // Lingxing purchase_date_local already uses the marketplace clock.
    const local=trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?$/);
    if (local) {
      const utc=new Date(local[1]+'T00:00:00Z');
      return Number.isFinite(utc.getTime())&&utc.toISOString().slice(0,10)===local[1]?local[1]:null;
    }
  }
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(dt);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC when timezone identifier is unsupported
  }
  return dt.toISOString().slice(0, 10);
}

export function getMonthDays(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  if (!y || !m) return 30;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function shiftMonth(ym, deltaMonths) {
  const [y, m] = String(ym).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${ny}-${nm}`;
}

export function recentWarehouseMonths(date) {
  const month = String(date).slice(0, 7);
  return Array.from({length:6}, (_, index) => shiftMonth(month, -index));
}

export function addDays(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function diffDays(startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return null;
  const [y1, m1, d1] = String(startDateStr).split('-').map(Number);
  const [y2, m2, d2] = String(endDateStr).split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.round((t2 - t1) / 86400000);
}

export function getLatestCompleteMonth(referenceDate, timeZone = 'UTC') {
  const localDate = formatDateInTimeZone(referenceDate || new Date(), timeZone) || '2026-11-15';
  const ym = localDate.slice(0, 7);
  const day = Number(localDate.slice(8, 10));
  const totalDays = getMonthDays(ym);
  if (day >= totalDays) {
    return ym;
  }
  return shiftMonth(ym, -1);
}

// ---------- Shared Calculation Primitives ----------

export function upsertFeeEntries(existingEntries = [], incomingEntries = []) {
  const map = new Map();
  for (const entry of existingEntries || []) {
    if (!entry) continue;
    const key = entry.sourceDetailId || `${entry.feeType}:${entry.period}:${entry.sid}:${entry.warehouseId}:${entry.sku}:${entry.ageBucket || 'ALL'}`;
    map.set(key, { ...entry, sourceDetailId: key });
  }
  for (const entry of incomingEntries || []) {
    if (!entry) continue;
    const key = entry.sourceDetailId || `${entry.feeType}:${entry.period}:${entry.sid}:${entry.warehouseId}:${entry.sku}:${entry.ageBucket || 'ALL'}`;
    const prev = map.get(key);
    map.set(key, prev ? { ...prev, ...entry, sourceDetailId: key } : { ...entry, sourceDetailId: key });
  }
  return Array.from(map.values());
}

export function convertToBaseCurrency(amount, currency, fxRates) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return { ok: false, amount: null, missingCurrency: currency || null };
  }
  const ccy = String(currency || 'USD').toUpperCase();
  const fx = fxRates || DEFAULT_FX_RATES;
  const baseCurrency = String(fx.baseCurrency || 'CNY').toUpperCase();
  if (ccy === baseCurrency) {
    return { ok: true, amount: Number(amount), rate: 1, baseCurrency };
  }
  const rate = fx.rates?.[ccy];
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return { ok: false, amount: null, missingCurrency: ccy, baseCurrency };
  }
  return { ok: true, amount: Number(amount) * rate, rate, baseCurrency };
}

export function aggregateMoneyByCurrency(items, fxRates) {
  const byCurrency = {};
  const missingCurrencies = new Set();
  let baseTotal = 0;
  let hasAnyValue = false;

  for (const item of items) {
    if (!item || item.amount === null || item.amount === undefined) continue;
    const ccy = String(item.currency || 'USD').toUpperCase();
    const val = Number(item.amount);
    if (!Number.isFinite(val)) continue;
    hasAnyValue = true;
    byCurrency[ccy] = roundNum((byCurrency[ccy] || 0) + val, 2);
    const converted = convertToBaseCurrency(val, ccy, fxRates);
    if (converted.ok) {
      baseTotal += converted.amount;
    } else if (converted.missingCurrency) {
      missingCurrencies.add(converted.missingCurrency);
    }
  }

  const fx = fxRates || DEFAULT_FX_RATES;
  return {
    hasData: hasAnyValue,
    byCurrency,
    baseCurrency: fx.baseCurrency || 'CNY',
    baseAmount: hasAnyValue && missingCurrencies.size === 0 ? roundNum(baseTotal, 2) : null,
    missingCurrencies: Array.from(missingCurrencies),
    fxMeta: {
      baseCurrency: fx.baseCurrency || 'CNY',
      rateDate: fx.rateDate || null,
      source: fx.source || null,
    },
  };
}

export function computeStorageFeeRatio({
  regularFee,
  longTermFee,
  netSales,
  hasFeeData = true,
  hasSalesData = true,
}) {
  if (!hasFeeData || !hasSalesData) {
    return {
      status: 'missing',
      value: null,
      pct: null,
      display: '待补',
      ltsfShareStatus: !hasFeeData ? 'missing' : 'not_calculable',
      ltsfSharePct: null,
      ltsfShareDisplay: !hasFeeData ? '待补' : '不可计算',
    };
  }
  const totalFee = Number(regularFee || 0) + Number(longTermFee || 0);
  const sales = Number(netSales ?? 0);

  let ltsfShareStatus = 'ok';
  let ltsfSharePct = null;
  let ltsfShareDisplay = '不可计算';
  if (totalFee <= 0) {
    ltsfShareStatus = totalFee === 0 ? 'zero_fee' : 'not_calculable';
    ltsfSharePct = totalFee === 0 ? 0 : null;
    ltsfShareDisplay = totalFee === 0 ? '0.0%' : '不可计算';
  } else {
    ltsfSharePct = roundNum((Number(longTermFee || 0) / totalFee) * 100, 2);
    ltsfShareDisplay = `${ltsfSharePct.toFixed(1)}%`;
  }

  if (!Number.isFinite(sales) || sales <= 0) {
    return {
      status: 'not_calculable',
      value: null,
      pct: null,
      display: '不可计算',
      ltsfShareStatus,
      ltsfSharePct,
      ltsfShareDisplay,
    };
  }

  const ratio = totalFee / sales;
  const pct = roundNum(ratio * 100, 2);
  return {
    status: 'ok',
    value: roundNum(ratio, 6),
    pct,
    display: `${pct.toFixed(2)}%`,
    ltsfShareStatus,
    ltsfSharePct,
    ltsfShareDisplay,
  };
}

export function computeDaysOfSupply({
  availableUnits,
  sales30d,
  salesCoverageDays = 30,
  isNewListing = false,
  hasInventorySnapshot = true,
}) {
  if (!hasInventorySnapshot || availableUnits === null || availableUnits === undefined) {
    return {
      status: 'data_missing',
      days: null,
      dailyVelocity: null,
      display: '待补',
      reason: '缺少库存快照',
    };
  }
  const units = Number(availableUnits);
  if (units <= 0) {
    const velocity = salesCoverageDays >= 30 && sales30d != null ? roundNum(sales30d / 30, 3) : null;
    return {
      status: 'out_of_stock',
      days: 0,
      dailyVelocity: velocity,
      display: '0 天',
      reason: '期末可售库存为 0',
    };
  }
  if (sales30d === null || sales30d === undefined || salesCoverageDays === null || salesCoverageDays === undefined) {
    return {
      status: 'data_missing',
      days: null,
      dailyVelocity: null,
      display: '待补',
      reason: '近30天销量数据缺失',
    };
  }
  const sold = Number(sales30d);
  if (sold > 0) {
    const windowDays = Math.max(1, Math.min(30, Number(salesCoverageDays) || 30));
    const dailyVelocity = sold / (salesCoverageDays >= 30 ? 30 : windowDays);
    const days = roundNum(units / dailyVelocity, 1);
    return {
      status: salesCoverageDays < 30 && !isNewListing ? 'partial_coverage' : 'ok',
      days,
      dailyVelocity: roundNum(dailyVelocity, 3),
      display: `${days} 天`,
      reason: salesCoverageDays < 30 ? `按已覆盖 ${windowDays} 天估算` : null,
    };
  }
  if (isNewListing) {
    return {
      status: 'new_listing',
      days: null,
      dailyVelocity: 0,
      display: '新上架（不足30天）',
      reason: '上架未满30天且暂无销量',
    };
  }
  if (Number(salesCoverageDays) < 30) {
    return {
      status: 'data_missing',
      days: null,
      dailyVelocity: null,
      display: '待补',
      reason: `近30天销量覆盖不足（仅 ${salesCoverageDays} 天）`,
    };
  }
  return {
    status: 'no_sales_30d',
    days: null,
    dailyVelocity: 0,
    display: '近 30 天无销量',
    reason: '近30天销量覆盖完整且为 0',
  };
}

// ---------- Workspace Normalization & Demo Fact Generation ----------

function normalizeStores(workspace) {
  const rawStores = workspace?.stores || workspace?.shops || workspace?.accounts || [];
  if (Array.isArray(rawStores) && rawStores.length > 0) {
    return rawStores.map((s, idx) => {
      const site = String(s.site || s.marketplace || s.country || (idx === 0 ? 'US' : 'DE')).toUpperCase();
      const currency = String(
        s.currency || (site === 'DE' || site === 'FR' || site === 'EU' ? 'EUR' : site === 'UK' ? 'GBP' : 'USD')
      ).toUpperCase();
      const timezone =
        s.timezone ||
        s.timeZone ||
        (site === 'US' ? 'America/Los_Angeles' : site === 'UK' ? 'Europe/London' : site === 'DE' ? 'Europe/Berlin' : 'UTC');
      return {
        sid: String(s.sid ?? s.id ?? s.storeId ?? `S-${idx + 1}`),
        name: s.name || s.storeName || `店铺 ${s.sid ?? idx + 1}`,
        site,
        currency,
        timezone,
        dataSource: s.dataSource || (workspace?.isDemo ? 'demo' : 'live'),
      };
    });
  }

  return [
    {
      sid: 'SID-US-01',
      name: '北美主营旗舰店',
      site: 'US',
      currency: 'USD',
      timezone: 'America/Los_Angeles',
      dataSource: 'demo',
    },
    {
      sid: 'SID-DE-02',
      name: '欧洲德国站精品店',
      site: 'DE',
      currency: 'EUR',
      timezone: 'Europe/Berlin',
      dataSource: 'demo',
    },
  ];
}

function normalizeProducts(workspace, stores, referenceDate) {
  const rawProducts = workspace?.products || workspace?.skus || workspace?.items || workspace?.listings || [];
  const storeBySid = new Map(stores.map((s) => [s.sid, s]));

  if (Array.isArray(rawProducts) && rawProducts.length > 0) {
    return rawProducts.map((p, idx) => {
      const sid = String(p.sid ?? p.storeId ?? stores[idx % stores.length].sid);
      const store = storeBySid.get(sid) || stores[0];
      const sku = String(p.sku ?? p.msku ?? `SKU-${idx + 101}`);
      const asin = p.asin || `B0DEMO${String(idx + 1001).padStart(4, '0')}`;
      const site = String(p.site || p.marketplace || store.site).toUpperCase();
      const currency = String(p.currency || store.currency).toUpperCase();
      return {
        sid,
        sku,
        asin,
        title: p.title || p.name || p.productName || `${sku} 核心商品`,
        site,
        url: p.url || p.link || `https://www.amazon.${site === 'DE' ? 'de' : site === 'UK' ? 'co.uk' : 'com'}/dp/${asin}`,
        currency,
        unitPrice: Number(p.unitPrice ?? p.price ?? 38 + (idx % 5) * 14),
        unitCost: p.unitCost ?? p.cogs ?? p.purchaseCost ?? p.cost ?? null,
        unitVolumeCuft: p.unitVolumeCuft !== undefined ? p.unitVolumeCuft : p.volumeCuft !== undefined ? p.volumeCuft : roundNum(0.18 + (idx % 5) * 0.14, 3),
        unitVolumeCbm: p.unitVolumeCbm !== undefined ? p.unitVolumeCbm : p.volumeCbm !== undefined ? p.volumeCbm : roundNum((0.18 + (idx % 5) * 0.14) * 0.0283168, 4),
        listedAt: p.listedAt || p.createdAt || addDays(referenceDate, -240 - idx * 35),
        dataSource: p.dataSource || (workspace?.isDemo ? 'demo' : 'live'),
      };
    });
  }

  return [
    {
      sid: 'SID-US-01',
      sku: 'US-AIR-001',
      asin: 'B09X1AIR01',
      title: '智能空气净化器 Pro（大件）',
      site: 'US',
      url: 'https://www.amazon.com/dp/B09X1AIR01',
      currency: 'USD',
      unitPrice: 118,
      unitCost: 34,
      unitVolumeCuft: 0.92,
      unitVolumeCbm: 0.0261,
      listedAt: addDays(referenceDate, -460),
      profile: 'high_aged_slow',
      dataSource: 'demo',
    },
    {
      sid: 'SID-US-01',
      sku: 'US-LAMP-002',
      asin: 'B09X2LMP02',
      title: '磁吸护眼台灯 旗舰款',
      site: 'US',
      url: 'https://www.amazon.com/dp/B09X2LMP02',
      currency: 'USD',
      unitPrice: 46,
      unitCost: 13.5,
      unitVolumeCuft: 0.34,
      unitVolumeCbm: 0.0096,
      listedAt: addDays(referenceDate, -340),
      profile: 'healthy_fast',
      dataSource: 'demo',
    },
    {
      sid: 'SID-US-01',
      sku: 'US-CAMP-003',
      asin: 'B09X3CMP03',
      title: '户外折叠露营椅 加强版',
      site: 'US',
      url: 'https://www.amazon.com/dp/B09X3CMP03',
      currency: 'USD',
      unitPrice: 64,
      unitCost: 19,
      unitVolumeCuft: 1.15,
      unitVolumeCbm: 0.0326,
      listedAt: addDays(referenceDate, -490),
      profile: 'zero_sales_aged',
      dataSource: 'demo',
    },
    {
      sid: 'SID-US-01',
      sku: 'US-DOCK-004',
      asin: 'B09X4DCK04',
      title: '雷电4 扩展坞 11合1',
      site: 'US',
      url: 'https://www.amazon.com/dp/B09X4DCK04',
      currency: 'USD',
      unitPrice: 89,
      unitCost: 27,
      unitVolumeCuft: 0.16,
      unitVolumeCbm: 0.0045,
      listedAt: addDays(referenceDate, -290),
      profile: 'moderate_aged',
      dataSource: 'demo',
    },
    {
      sid: 'SID-US-01',
      sku: 'US-NEW-005',
      asin: 'B0DN5NEW05',
      title: '无线桌面加湿器 2026新款',
      site: 'US',
      url: 'https://www.amazon.com/dp/B0DN5NEW05',
      currency: 'USD',
      unitPrice: 39,
      unitCost: 11,
      unitVolumeCuft: null, // Intentionally missing billing volume to demonstrate 「待补」
      unitVolumeCbm: null,
      listedAt: addDays(referenceDate, -14),
      profile: 'new_listing',
      dataSource: 'demo',
    },
    {
      sid: 'SID-DE-02',
      sku: 'DE-HEAT-101',
      asin: 'B09D1HET01',
      title: '便携式陶瓷暖风机 EU版',
      site: 'DE',
      url: 'https://www.amazon.de/dp/B09D1HET01',
      currency: 'EUR',
      unitPrice: 74,
      unitCost: 22,
      unitVolumeCuft: 0.68,
      unitVolumeCbm: 0.0193,
      listedAt: addDays(referenceDate, -420),
      profile: 'high_aged_slow',
      dataSource: 'demo',
    },
    {
      sid: 'SID-DE-02',
      sku: 'DE-MUG-102',
      asin: 'B09D2MUG02',
      title: '智能恒温咖啡杯 礼盒装',
      site: 'DE',
      url: 'https://www.amazon.de/dp/B09D2MUG02',
      currency: 'EUR',
      unitPrice: 52,
      unitCost: 14,
      unitVolumeCuft: 0.24,
      unitVolumeCbm: 0.0068,
      listedAt: addDays(referenceDate, -260),
      profile: 'healthy_fast',
      dataSource: 'demo',
    },
  ];
}

function normalizeWarehouses(workspace, stores) {
  if (Array.isArray(workspace?.warehouses) && workspace.warehouses.length > 0) {
    return workspace.warehouses.map((w) => ({
      warehouseId: String(w.warehouseId || w.id),
      name: w.name || String(w.warehouseId || w.id),
      type: w.type || 'FBA',
      site: String(w.site || w.region || 'US').toUpperCase(),
      currency: String(w.currency || (w.site === 'DE' ? 'EUR' : 'USD')).toUpperCase(),
      coordinates: w.coordinates || null,
      dataSource: w.dataSource || (workspace?.isDemo ? 'demo' : 'live'),
    }));
  }

  const sites = new Set(stores.map((s) => s.site));
  const list = [];
  if (sites.has('US') || sites.size === 0) {
    list.push(
      { warehouseId: 'WH-US-ONT8', name: '美西 FBA 仓 (ONT8)', type: 'FBA', site: 'US', currency: 'USD', coordinates: null, dataSource: 'demo' },
      { warehouseId: 'WH-US-3PL-LA', name: '洛杉矶海外仓 (3PL-LA)', type: '3PL', site: 'US', currency: 'USD', coordinates: null, dataSource: 'demo' }
    );
  }
  if (sites.has('DE')) {
    list.push({ warehouseId: 'WH-DE-FRA3', name: '德国 FBA 仓 (FRA3)', type: 'FBA', site: 'DE', currency: 'EUR', coordinates: null, dataSource: 'demo' });
  }
  if (sites.has('UK')) {
    list.push({ warehouseId: 'WH-UK-BHX4', name: '英国 FBA 仓 (BHX4)', type: 'FBA', site: 'UK', currency: 'GBP', coordinates: null, dataSource: 'demo' });
  }
  for (const site of sites) {
    if (!list.some((w) => w.site === site)) {
      list.push({
        warehouseId: `WH-${site}-01`,
        name: `${site} 主运营仓`,
        type: 'FBA',
        site,
        currency: stores.find((s) => s.site === site)?.currency || 'USD',
        coordinates: null,
        dataSource: 'demo',
      });
    }
  }
  return list;
}

function pickProfile(product, idx) {
  if (product.profile) return product.profile;
  const profiles = ['high_aged_slow', 'healthy_fast', 'zero_sales_aged', 'moderate_aged', 'healthy_fast'];
  return profiles[idx % profiles.length];
}

function getRateCard(rateCards, site) {
  return (rateCards || []).find((r) => String(r.site).toUpperCase() === String(site).toUpperCase()) || null;
}

/**
 * Generates and normalizes shared warehouse facts incrementally on top of existing workspace data.
 * Does NOT mutate the input workspace.
 */
export function buildWarehouseFacts(workspace = {}, options = {}) {
  const safeWorkspace = workspace && typeof workspace === 'object' ? workspace : {};
  const referenceDate =
    formatDateInTimeZone(options.asOf || safeWorkspace.asOf || safeWorkspace.dataUpdatedAt || '2026-11-18', 'UTC') ||
    '2026-11-18';

  const stores = normalizeStores(safeWorkspace);
  const products = normalizeProducts(safeWorkspace, stores, referenceDate);
  const warehouses = normalizeWarehouses(safeWorkspace, stores);
  const fxRates = safeWorkspace.fxRates
    ? {
        baseCurrency: safeWorkspace.fxRates.baseCurrency || DEFAULT_FX_RATES.baseCurrency,
        rateDate: safeWorkspace.fxRates.rateDate || referenceDate,
        source: safeWorkspace.fxRates.source || 'workspace-fx',
        rates: { ...DEFAULT_FX_RATES.rates, ...(safeWorkspace.fxRates.rates || {}) },
      }
    : { ...DEFAULT_FX_RATES, rates: { ...DEFAULT_FX_RATES.rates } };

  const storageRateCards =
    Array.isArray(safeWorkspace.storageRateCards) && safeWorkspace.storageRateCards.length > 0
      ? safeWorkspace.storageRateCards.map((r) => ({ ...r }))
      : DEFAULT_RATE_CARDS.map((r) => ({ ...r, agedRates: { ...r.agedRates } }));

  const latestCompleteMonth = getLatestCompleteMonth(referenceDate, stores[0]?.timezone || 'UTC');
  const currentMonth = referenceDate.slice(0, 7);
  const months = [
    shiftMonth(latestCompleteMonth, -3),
    shiftMonth(latestCompleteMonth, -2),
    shiftMonth(latestCompleteMonth, -1),
    latestCompleteMonth,
  ];
  if (currentMonth !== latestCompleteMonth && !months.includes(currentMonth)) {
    months.push(currentMonth);
  }

  const warehousesBySite = new Map();
  for (const wh of warehouses) {
    if (!warehousesBySite.has(wh.site)) warehousesBySite.set(wh.site, []);
    warehousesBySite.get(wh.site).push(wh);
  }

  // Normalize or synthesize orders
  const hasExistingOrders = Array.isArray(safeWorkspace.orders);
  let orders = [];
  if (hasExistingOrders) {
    orders = safeWorkspace.orders.map((o, idx) => ({
      lineId: o.lineId ?? null,
      orderId: String(o.orderId ?? o.id ?? `ORD-${idx + 1}`),
      sid: String(o.sid ?? o.storeId ?? stores[0].sid),
      sku: String(o.sku ?? o.msku ?? products[0]?.sku ?? 'UNKNOWN'),
      asin: o.asin || products.find((p) => p.sku === o.sku && p.sid === String(o.sid))?.asin || null,
      warehouseId: o.warehouseId || o.fulfillmentWarehouseId || null,
      orderDate: o.orderDate || o.purchaseDate || o.date || referenceDate,
      status: String(o.status || 'shipped').toLowerCase(),
      quantity: Number(o.quantity ?? o.qty ?? o.units ?? 0),
      netSales: o.netSales === null ? null : o.netSales !== undefined ? Number(o.netSales) : o.amount !== undefined ? Number(o.amount) : Number(o.revenue ?? 0),
      currency: String(
        o.currency ||
          stores.find((s) => s.sid === String(o.sid ?? o.storeId))?.currency ||
          'USD'
      ).toUpperCase(),
      dataSource: o.dataSource || (safeWorkspace.isDemo ? 'demo' : 'live'),
    }));
  } else {
    let orderSeq = 1000;
    for (let pIdx = 0; pIdx < products.length; pIdx += 1) {
      const product = products[pIdx];
      const profile = pickProfile(product, pIdx);
      const siteWarehouses = warehousesBySite.get(product.site) || [warehouses[0]];
      const primaryWh = siteWarehouses[0];

      for (let mIdx = 0; mIdx < months.length; mIdx += 1) {
        const ym = months[mIdx];
        const isCurrent = ym === currentMonth;
        const maxDay = isCurrent ? Number(referenceDate.slice(8, 10)) : getMonthDays(ym);
        let monthlyUnits = 0;

        if (profile === 'high_aged_slow') {
          monthlyUnits = Math.max(12, 34 - mIdx * 5);
        } else if (profile === 'healthy_fast') {
          monthlyUnits = 155 + mIdx * 18;
        } else if (profile === 'zero_sales_aged') {
          // Sold in early months, zero sales in latest complete & current month
          monthlyUnits = mIdx < 2 ? 14 - mIdx * 4 : 0;
        } else if (profile === 'moderate_aged') {
          monthlyUnits = 68 - mIdx * 4;
        } else if (profile === 'new_listing') {
          monthlyUnits = 0;
        } else {
          monthlyUnits = 45;
        }

        if (isCurrent) {
          monthlyUnits = Math.round((monthlyUnits * maxDay) / getMonthDays(ym));
        }

        if (monthlyUnits <= 0) continue;

        // Split into 4 deterministic order batches across the month
        const checkpoints = [4, 11, 19, Math.min(27, maxDay)].filter((d) => d <= maxDay);
        let remaining = monthlyUnits;
        for (let cIdx = 0; cIdx < checkpoints.length; cIdx += 1) {
          const day = String(checkpoints[cIdx]).padStart(2, '0');
          const qty =
            cIdx === checkpoints.length - 1
              ? remaining
              : Math.max(1, Math.floor(monthlyUnits / checkpoints.length));
          remaining -= qty;
          if (qty <= 0) continue;
          orderSeq += 1;
          // Intentionally leave ~1 small batch unmapped to warehouse on healthy SKU to exercise 「仓库待归属」
          const unmapped = profile === 'healthy_fast' && cIdx === 0 && pIdx === 1;
          orders.push({
            orderId: `DEMO-ORD-${orderSeq}`,
            sid: product.sid,
            sku: product.sku,
            asin: product.asin,
            warehouseId: unmapped ? null : primaryWh.warehouseId,
            orderDate: `${ym}-${day}`,
            status: 'shipped',
            quantity: qty,
            netSales: roundNum(qty * product.unitPrice, 2),
            currency: product.currency,
            dataSource: 'demo',
          });
        }
      }
    }
  }

  // Normalize or synthesize inventory daily snapshots
  const hasExistingSnapshots = Array.isArray(safeWorkspace.inventorySnapshots) && safeWorkspace.inventorySnapshots.length > 0;
  let inventorySnapshots = [];
  if (hasExistingSnapshots) {
    inventorySnapshots = safeWorkspace.inventorySnapshots.map((snap) => ({
      sid: String(snap.sid),
      warehouseId: String(snap.warehouseId),
      sku: String(snap.sku),
      asin: snap.asin || products.find((p) => p.sid === String(snap.sid) && p.sku === String(snap.sku))?.asin || null,
      date: formatDateInTimeZone(snap.date, 'UTC'),
      ageBucket: AGE_BUCKETS.includes(snap.ageBucket) ? snap.ageBucket : '0-90',
      availableQty: Number(snap.availableQty ?? snap.quantity ?? snap.qty ?? 0),
      reservedQty: Number(snap.reservedQty ?? 0),
      inboundQty: Number(snap.inboundQty ?? 0),
      dataSource: snap.dataSource || (safeWorkspace.isDemo ? 'demo' : 'live'),
    }));
  } else {
    for (let pIdx = 0; pIdx < products.length; pIdx += 1) {
      const product = products[pIdx];
      const profile = pickProfile(product, pIdx);
      const siteWarehouses = warehousesBySite.get(product.site) || [warehouses[0]];

      for (let mIdx = 0; mIdx < months.length; mIdx += 1) {
        const ym = months[mIdx];
        const isCurrent = ym === currentMonth;
        const maxDay = isCurrent ? Number(referenceDate.slice(8, 10)) : getMonthDays(ym);
        for (let dayNum = 1; dayNum <= maxDay; dayNum += 1) {
          const snapDate = `${ym}-${String(dayNum).padStart(2, '0')}`;
          const drift = mIdx * 0.08 + (dayNum / 31) * 0.03;

          for (let wIdx = 0; wIdx < siteWarehouses.length; wIdx += 1) {
            const wh = siteWarehouses[wIdx];
            // Only allocate multi-warehouse inventory on primary US aged/moderate SKUs
            if (wIdx > 0 && profile !== 'high_aged_slow' && profile !== 'moderate_aged') continue;

            const share = wIdx === 0 ? 0.72 : 0.28;
            let bucketQty = { '0-90': 0, '91-180': 0, '181-270': 0, '271-365': 0, '365+': 0 };

            if (profile === 'high_aged_slow') {
              bucketQty = {
                '0-90': Math.round(45 * share),
                '91-180': Math.round(90 * share),
                '181-270': Math.round((180 + mIdx * 24) * share),
                '271-365': Math.round((210 + mIdx * 32) * share),
                '365+': Math.round((130 + mIdx * 28) * share),
              };
            } else if (profile === 'zero_sales_aged') {
              bucketQty = {
                '0-90': 0,
                '91-180': 24,
                '181-270': 115,
                '271-365': 168 + mIdx * 15,
                '365+': 142 + mIdx * 22,
              };
            } else if (profile === 'moderate_aged') {
              bucketQty = {
                '0-90': Math.round(140 * share),
                '91-180': Math.round(110 * share),
                '181-270': Math.round((95 + mIdx * 12) * share),
                '271-365': Math.round((48 + mIdx * 8) * share),
                '365+': Math.round(16 * share),
              };
            } else if (profile === 'new_listing') {
              bucketQty = {
                '0-90': mIdx >= months.length - 2 ? 120 : 0,
                '91-180': 0,
                '181-270': 0,
                '271-365': 0,
                '365+': 0,
              };
            } else {
              // healthy_fast
              bucketQty = {
                '0-90': Math.round(310 * (1 - drift * 0.1)),
                '91-180': 64,
                '181-270': 18,
                '271-365': 0,
                '365+': 0,
              };
            }

            for (const bucket of AGE_BUCKETS) {
              const qty = bucketQty[bucket];
              if (qty <= 0) continue;
              inventorySnapshots.push({
                sid: product.sid,
                warehouseId: wh.warehouseId,
                sku: product.sku,
                asin: product.asin,
                date: snapDate,
                ageBucket: bucket,
                availableQty: qty,
                reservedQty: Math.round(qty * 0.04),
                inboundQty: bucket === '0-90' ? Math.round(qty * 0.12) : 0,
                dataSource: 'demo',
              });
            }
          }
        }
      }
    }
  }

  // Normalize or synthesize fee entries (with deterministic sourceDetailId for shared finance/warehouse dedup)
  const hasExistingFees = Array.isArray(safeWorkspace.feeEntries) && safeWorkspace.feeEntries.length > 0;
  let feeEntries = [];
  if (hasExistingFees) {
    feeEntries = upsertFeeEntries([], safeWorkspace.feeEntries);
  } else {
    const generatedFees = [];
    for (const ym of months) {
      const monthEnd = ym === currentMonth ? referenceDate : `${ym}-${String(getMonthDays(ym)).padStart(2, '0')}`;
      const postedAt = addDays(monthEnd, 4);
      const progressFactor = ym === currentMonth ? Number(referenceDate.slice(8, 10)) / getMonthDays(ym) : 1;

      // Aggregate month-end snapshot per (sid, warehouseId, sku, ageBucket)
      const latestSnapByKey = new Map();
      for (const snap of inventorySnapshots) {
        if (snap.date.slice(0, 7) !== ym || snap.date > monthEnd) continue;
        const k = `${snap.sid}|${snap.warehouseId}|${snap.sku}|${snap.ageBucket}`;
        const prev = latestSnapByKey.get(k);
        if (!prev || snap.date >= prev.date) {
          latestSnapByKey.set(k, snap);
        }
      }

      const regularBySkuWh = new Map();
      for (const snap of latestSnapByKey.values()) {
        const product = products.find((p) => p.sid === snap.sid && p.sku === snap.sku);
        if (!product) continue;
        const card = getRateCard(storageRateCards, product.site);
        if (!card) continue;
        const unitVol = card.billingUnit.startsWith('cbm') ? product.unitVolumeCbm : product.unitVolumeCuft;
        if (unitVol === null || unitVol === undefined) continue;

        const whObj = warehouses.find((w) => w.warehouseId === snap.warehouseId);
        const whMultiplier = whObj?.type === '3PL' ? 0.72 : 1.0;

        const regKey = `${snap.sid}|${snap.warehouseId}|${snap.sku}`;
        const regAmt = snap.availableQty * unitVol * card.regularRatePerUnit * whMultiplier * progressFactor;
        regularBySkuWh.set(regKey, (regularBySkuWh.get(regKey) || 0) + regAmt);

        if (AGED_BUCKETS.includes(snap.ageBucket)) {
          const agedRate = card.agedRates?.[snap.ageBucket];
          if (typeof agedRate === 'number' && agedRate > 0) {
            const ltsfAmt = roundNum(snap.availableQty * unitVol * agedRate * whMultiplier * progressFactor, 2);
            if (ltsfAmt > 0) {
              generatedFees.push({
                sourceDetailId: `DEMO-FEE-LTSF-${ym}-${snap.sid}-${snap.warehouseId}-${snap.sku}-${snap.ageBucket}`,
                feeType: 'long_term_storage',
                period: ym,
                sid: snap.sid,
                warehouseId: snap.warehouseId,
                sku: snap.sku,
                asin: snap.asin,
                ageBucket: snap.ageBucket,
                amount: ltsfAmt,
                currency: card.currency,
                allocationBasis: `${snap.availableQty}件 × ${unitVol} ${card.billingUnit} × ${agedRate}`,
                occurredAt: monthEnd,
                postedAt,
                relatedLineId: `SNAP:${snap.date}:${snap.warehouseId}:${snap.sku}:${snap.ageBucket}`,
                dataSource: 'demo',
              });
            }
          }
        }
      }

      for (const [regKey, regVal] of regularBySkuWh.entries()) {
        const [sid, warehouseId, sku] = regKey.split('|');
        const product = products.find((p) => p.sid === sid && p.sku === sku);
        const card = getRateCard(storageRateCards, product?.site);
        const amount = roundNum(regVal, 2);
        if (amount <= 0) continue;
        generatedFees.push({
          sourceDetailId: `DEMO-FEE-REG-${ym}-${sid}-${warehouseId}-${sku}`,
          feeType: 'regular_storage',
          period: ym,
          sid,
          warehouseId,
          sku,
          asin: product?.asin || null,
          ageBucket: 'ALL',
          amount,
          currency: card?.currency || product?.currency || 'USD',
          allocationBasis: `按月度计费体积分摊 (${card?.billingUnit || 'cuft/month'})`,
          occurredAt: monthEnd,
          postedAt,
          relatedLineId: `INV:${ym}:${warehouseId}:${sku}`,
          dataSource: 'demo',
        });
      }
    }
    feeEntries = upsertFeeEntries([], generatedFees);
  }

  // Normalize or synthesize purchase batches (shared contract for finance & warehouse)
  const hasExistingBatches = Array.isArray(safeWorkspace.purchaseBatches) && safeWorkspace.purchaseBatches.length > 0;
  const purchaseBatches = hasExistingBatches
    ? safeWorkspace.purchaseBatches.map((b) => ({ ...b }))
    : products.map((product, idx) => {
        const siteWh = (warehousesBySite.get(product.site) || [warehouses[0]])[0];
        return {
          batchId: `DEMO-PO-${product.sku}-01`,
          sid: product.sid,
          sku: product.sku,
          asin: product.asin,
          warehouseId: siteWh.warehouseId,
          supplierId: `SUP-${100 + (idx % 3)}`,
          unitCost: product.unitCost,
          currency: 'CNY',
          qty: 400 + idx * 80,
          receivedAt: addDays(referenceDate, -210 - idx * 30),
          arrivedWarehouseAt: addDays(referenceDate, -180 - idx * 28),
          dataSource: 'demo',
        };
      });

  // Normalize or synthesize return events (shared contract for finance & warehouse)
  const hasExistingReturns = Array.isArray(safeWorkspace.returnEvents);
  const returnEvents = hasExistingReturns
    ? safeWorkspace.returnEvents.map((r) => ({ ...r }))
    : orders
        .filter((_, idx) => idx % 5 === 0)
        .map((ord, idx) => {
          const retQty = Math.max(1, Math.min(3, Math.round(ord.quantity * 0.06)));
          const unitPrice = ord.quantity > 0 ? ord.netSales / ord.quantity : 0;
          return {
            returnId: `DEMO-RET-${idx + 1}`,
            orderId: ord.orderId,
            sid: ord.sid,
            sku: ord.sku,
            asin: ord.asin,
            warehouseId: ord.warehouseId || UNASSIGNED_WAREHOUSE_ID,
            qty: retQty,
            refundAmount: roundNum(retQty * unitPrice, 2),
            currency: ord.currency,
            reason: idx % 2 === 0 ? 'customer_changed_mind' : 'size_or_spec_mismatch',
            disposition: idx % 3 === 0 ? 'unsellable' : 'sellable',
            eventDate: addDays(formatDateInTimeZone(ord.orderDate, 'UTC') || referenceDate, 6),
            dataSource: 'demo',
          };
        });

  const liveSignals = [hasExistingOrders, hasExistingSnapshots, hasExistingFees].filter(Boolean).length;
  const sourceMode =
    safeWorkspace.sourceMode ||
    (liveSignals === 3 && !safeWorkspace.isDemo ? 'live' : liveSignals > 0 ? 'hybrid' : 'demo');

  return {
    schemaVersion: SCHEMA_VERSION,
    formulaVersion: FORMULA_VERSION,
    sourceMode,
    dataAsOf: referenceDate,
    stores,
    warehouses,
    products,
    orders,
    inventorySnapshots,
    feeEntries,
    purchaseBatches,
    returnEvents,
    storageRateCards,
    fxRates,
    lingxing: safeWorkspace.lingxing || {
      connected: sourceMode === 'live',
      lastSyncAt: `${referenceDate}T08:30:00Z`,
      provider: 'Lingxing ERP',
    },
  };
}

// ---------- Core Warehouse Summary Engine ----------

function resolvePeriodInfo(month, asOfDate, timeZone) {
  const localAsOf = formatDateInTimeZone(asOfDate, timeZone) || asOfDate;
  const latestCompleteMonth = getLatestCompleteMonth(localAsOf, timeZone);
  const selectedMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : latestCompleteMonth;
  const monthDays = getMonthDays(selectedMonth);
  const startDate = `${selectedMonth}-01`;
  const monthEndDate = `${selectedMonth}-${String(monthDays).padStart(2, '0')}`;
  const isInProgress = localAsOf >= startDate && localAsOf < monthEndDate;
  const cutoffDate = isInProgress ? localAsOf : monthEndDate;
  const cutoffLabel = isInProgress ? `截至 ${cutoffDate}` : `${startDate} 至 ${monthEndDate}`;

  return {
    month: selectedMonth,
    latestCompleteMonth,
    previousMonth: shiftMonth(selectedMonth, -1),
    nextMonth: shiftMonth(selectedMonth, 1),
    startDate,
    monthEndDate,
    cutoffDate,
    isInProgress,
    cutoffLabel,
    timezone: timeZone,
    asOfLocalDate: localAsOf,
  };
}

function estimateNextPeriodLtsf({
  product,
  warehouse,
  ageCounts,
  dailyVelocity,
  nextMonth,
  rateCards,
}) {
  const missing = [];
  const card = getRateCard(rateCards, product?.site || warehouse?.site);
  if (!card) {
    missing.push('storage_rate_card');
  }
  const unitVol = card
    ? card.billingUnit.startsWith('cbm')
      ? product?.unitVolumeCbm
      : product?.unitVolumeCuft
    : product?.unitVolumeCuft;

  if (unitVol === null || unitVol === undefined || !Number.isFinite(Number(unitVol))) {
    missing.push('billing_volume');
  }

  if (missing.length > 0) {
    return {
      status: 'missing',
      amount: null,
      currency: card?.currency || product?.currency || null,
      display: '待补',
      missingFields: missing,
      rateMeta: card
        ? {
            site: card.site,
            effectiveFrom: card.effectiveFrom,
            billingUnit: card.billingUnit,
            source: card.source,
          }
        : null,
      projectedAgedUnits: null,
    };
  }

  const nextMonthDays = getMonthDays(nextMonth);
  const expectedDepletion = Math.max(0, Number(dailyVelocity || 0) * nextMonthDays);
  // FIFO depletion: oldest aged buckets deplete first? Actually in FBA/3PL conservative risk estimation,
  // newer stock may sell or FIFO applies; we apply FIFO from 365+ -> 271-365 -> 181-270 while aging 1/3 of 91-180 into 181-270.
  let remainingDepletion = expectedDepletion;
  const projected = {
    '181-270': Number(ageCounts['181-270'] || 0) + Math.round(Number(ageCounts['91-180'] || 0) * 0.33),
    '271-365': Number(ageCounts['271-365'] || 0),
    '365+': Number(ageCounts['365+'] || 0),
  };

  for (const b of ['365+', '271-365', '181-270']) {
    const consume = Math.min(projected[b], remainingDepletion);
    projected[b] = Math.max(0, projected[b] - consume);
    remainingDepletion -= consume;
  }

  const whMultiplier = warehouse?.type === '3PL' ? 0.72 : 1.0;
  let amount = 0;
  let projectedAgedUnits = 0;
  for (const b of AGED_BUCKETS) {
    const qty = projected[b];
    projectedAgedUnits += qty;
    const rate = Number(card.agedRates?.[b] || 0);
    amount += qty * Number(unitVol) * rate * whMultiplier;
  }

  return {
    status: 'ok',
    amount: roundNum(amount, 2),
    currency: card.currency,
    display: null,
    missingFields: [],
    rateMeta: {
      site: card.site,
      effectiveFrom: card.effectiveFrom,
      billingUnit: card.billingUnit,
      source: card.source,
    },
    projectedAgedUnits: Math.round(projectedAgedUnits),
  };
}

function summarizeSingleMonthMetrics(facts, filters, targetMonth) {
  const { sid, warehouseId, sku, ageBucket } = filters;
  const storeMap = new Map(facts.stores.map((s) => [s.sid, s]));
  const productMap = new Map(facts.products.map((p) => [`${p.sid}|${p.sku}`, p]));
  const warehouseMap = new Map(facts.warehouses.map((w) => [w.warehouseId, w]));

  const primaryStore = sid && sid !== 'ALL' ? storeMap.get(sid) : facts.stores[0];
  const tz = primaryStore?.timezone || 'UTC';
  const period = resolvePeriodInfo(targetMonth, facts.dataAsOf, tz);

  // Filter valid orders for the period (respecting each order's store business timezone)
  const periodOrders = [];
  const ordersInLast30d = [];
  const start30d = addDays(period.cutoffDate, -29);
  const seenOrderIds = new Set();

  for (const ord of facts.orders || []) {
    if (!ord || VALID_ORDER_EXCLUDE_STATUSES.has(String(ord.status || '').toLowerCase())) continue;
    if (sid && sid !== 'ALL' && ord.sid !== sid) continue;
    if (sku && sku !== 'ALL' && ord.sku !== sku) continue;

    const st = storeMap.get(ord.sid);
    const localDate = formatDateInTimeZone(ord.orderDate, st?.timezone || tz);
    if (!localDate) continue;

    // Store-level sales counted once per orderId+sku line
    const dedupKey = JSON.stringify([ord.sid, ord.orderId, ord.sku, ord.lineId]);
    if (seenOrderIds.has(dedupKey)) continue;
    seenOrderIds.add(dedupKey);

    const whKey = ord.warehouseId || UNASSIGNED_WAREHOUSE_ID;
    const matchesWarehouse = !warehouseId || warehouseId === 'ALL' || whKey === warehouseId;
    if (!matchesWarehouse) continue;

    const normalizedOrd = { ...ord, localDate, resolvedWarehouseId: whKey };
    if (localDate >= period.startDate && localDate <= period.cutoffDate) {
      periodOrders.push(normalizedOrd);
    }
    if (localDate >= start30d && localDate <= period.cutoffDate) {
      ordersInLast30d.push(normalizedOrd);
    }
  }

  // Returns in period
  const periodReturns = [];
  for (const ret of facts.returnEvents || []) {
    if (sid && sid !== 'ALL' && ret.sid !== sid) continue;
    if (sku && sku !== 'ALL' && ret.sku !== sku) continue;
    const whKey = ret.warehouseId || UNASSIGNED_WAREHOUSE_ID;
    if (warehouseId && warehouseId !== 'ALL' && whKey !== warehouseId) continue;
    const st = storeMap.get(ret.sid);
    const localDate = formatDateInTimeZone(ret.eventDate, st?.timezone || tz);
    if (!localDate || localDate < period.startDate || localDate > period.cutoffDate) continue;
    periodReturns.push({ ...ret, localDate, resolvedWarehouseId: whKey });
  }

  // Latest valid inventory snapshot <= cutoffDate per (sid, warehouseId, sku, ageBucket)
  const latestSnapDateByWhSku = new Map();
  for (const snap of facts.inventorySnapshots || []) {
    if (sid && sid !== 'ALL' && snap.sid !== sid) continue;
    if (warehouseId && warehouseId !== 'ALL' && snap.warehouseId !== warehouseId) continue;
    if (sku && sku !== 'ALL' && snap.sku !== sku) continue;
    if (!snap.date || snap.date > period.cutoffDate) continue;
    const k = `${snap.sid}|${snap.warehouseId}|${snap.sku}`;
    const prevDate = latestSnapDateByWhSku.get(k);
    if (!prevDate || snap.date > prevDate) {
      latestSnapDateByWhSku.set(k, snap.date);
    }
  }

  const endingSnapshots = [];
  for (const snap of facts.inventorySnapshots || []) {
    if (sid && sid !== 'ALL' && snap.sid !== sid) continue;
    if (warehouseId && warehouseId !== 'ALL' && snap.warehouseId !== warehouseId) continue;
    if (sku && sku !== 'ALL' && snap.sku !== sku) continue;
    if (ageBucket && ageBucket !== 'ALL' && snap.ageBucket !== ageBucket) continue;
    const k = `${snap.sid}|${snap.warehouseId}|${snap.sku}`;
    if (snap.date === latestSnapDateByWhSku.get(k)) {
      endingSnapshots.push(snap);
    }
  }

  // Fees for selected period
  const periodFees = [];
  const prevPeriodFees = [];
  for (const fee of facts.feeEntries || []) {
    if (sid && sid !== 'ALL' && fee.sid !== sid) continue;
    if (warehouseId && warehouseId !== 'ALL' && fee.warehouseId !== warehouseId) continue;
    if (sku && sku !== 'ALL' && fee.sku !== sku) continue;
    if (
      ageBucket &&
      ageBucket !== 'ALL' &&
      fee.feeType === 'long_term_storage' &&
      fee.ageBucket &&
      fee.ageBucket !== 'ALL' &&
      fee.ageBucket !== ageBucket
    ) {
      continue;
    }
    if (fee.period === period.month) {
      periodFees.push(fee);
    } else if (fee.period === period.previousMonth) {
      prevPeriodFees.push(fee);
    }
  }

  // Compute sales totals & unassigned sales
  let monthlySalesUnits = 0;
  let unassignedSalesUnits = 0;
  const unassignedSalesMoneyItems = [];
  const netSalesMoneyItems = [];

  for (const ord of periodOrders) {
    monthlySalesUnits += Number(ord.quantity || 0);
    netSalesMoneyItems.push({ amount: ord.netSales, currency: ord.currency });
    if (ord.resolvedWarehouseId === UNASSIGNED_WAREHOUSE_ID) {
      unassignedSalesUnits += Number(ord.quantity || 0);
      unassignedSalesMoneyItems.push({ amount: ord.netSales, currency: ord.currency });
    }
  }

  const returnUnits = periodReturns.reduce((acc, r) => acc + Number(r.qty || 0), 0);
  const returnMoney = aggregateMoneyByCurrency(
    periodReturns.map((r) => ({ amount: r.refundAmount, currency: r.currency })),
    facts.fxRates
  );

  const regularFeeItems = periodFees.filter((f) => f.feeType === 'regular_storage');
  const ltsfItems = periodFees.filter((f) => f.feeType === 'long_term_storage');
  const prevLtsfItems = prevPeriodFees.filter((f) => f.feeType === 'long_term_storage');

  const netSalesMoney = aggregateMoneyByCurrency(netSalesMoneyItems, facts.fxRates);
  const regularFeeMoney = aggregateMoneyByCurrency(regularFeeItems, facts.fxRates);
  const ltsfMoney = aggregateMoneyByCurrency(ltsfItems, facts.fxRates);
  const prevLtsfMoney = aggregateMoneyByCurrency(prevLtsfItems, facts.fxRates);
  const totalStorageMoney = aggregateMoneyByCurrency([...regularFeeItems, ...ltsfItems], facts.fxRates);

  const endingUnits = endingSnapshots.reduce((acc, s) => acc + Number(s.availableQty || 0), 0);
  const agedUnits = endingSnapshots
    .filter((s) => AGED_BUCKETS.includes(s.ageBucket))
    .reduce((acc, s) => acc + Number(s.availableQty || 0), 0);

  return {
    period,
    periodOrders,
    ordersInLast30d,
    periodReturns,
    endingSnapshots,
    latestSnapDateByWhSku,
    periodFees,
    prevPeriodFees,
    monthlySalesUnits,
    unassignedSalesUnits,
    unassignedSalesMoney: aggregateMoneyByCurrency(unassignedSalesMoneyItems, facts.fxRates),
    returnUnits,
    returnMoney,
    netSalesMoney,
    regularFeeMoney,
    ltsfMoney,
    prevLtsfMoney,
    totalStorageMoney,
    endingUnits,
    agedUnits,
    storeMap,
    productMap,
    warehouseMap,
  };
}

export function warehouseMetricInputs(facts, filters) {
  return summarizeSingleMonthMetrics(facts, filters, filters.month);
}

const storagePressureFeeTypes=['regular_storage','long_term_storage'];

export function warehousePressureHasInputs(facts, month) {
  const start=month+'-01';
  const end=addDays(shiftMonth(month,1)+'-01',-1);
  const covered=facts.orderCoverage?.from<=start && facts.orderCoverage?.to>=end && Array.isArray(facts.orders);
  return covered && Boolean(facts.feeEntries?.some(row=>row.period===month&&storagePressureFeeTypes.includes(row.feeType)));
}

export function warehouseStoragePressure(facts, month) {
  if (!warehousePressureHasInputs(facts,month)) {
    return {covered:false,comparisons:[],pending:0};
  }

  const {periodOrders,periodFees}=warehouseMetricInputs(facts,{month,sid:'ALL',warehouseId:'ALL',sku:'ALL',ageBucket:'ALL'});
  const productKey=row=>JSON.stringify([String(row.sid),row.sku]);
  const byProduct=Map.groupBy(periodOrders,productKey);
  const feeGroups=Map.groupBy(periodFees.filter(row=>row.sku && storagePressureFeeTypes.includes(row.feeType)),
    row=>JSON.stringify([String(row.sid),row.sku,row.currency]));
  const comparisons=[];
  let pending=0;
  for (const fees of feeGroups.values()) {
    const {sid,sku,currency}=fees[0];
    const orders=byProduct.get(productKey(fees[0]))??[];
    const sameCurrency=orders.filter(row=>row.currency===currency);
    const amountsKnown=rows=>rows.every(amount=>amount!=null&&String(amount).trim()!==''&&Number.isFinite(Number(amount)));
    const regular=fees.filter(row=>row.feeType==='regular_storage').map(row=>row.amount);
    const aged=fees.filter(row=>row.feeType==='long_term_storage').map(row=>row.amount);
    if (!/^[A-Z]{3}$/.test(currency) || !regular.length || !aged.length || !amountsKnown([...regular,...aged]) ||
        (orders.length&&!sameCurrency.length) || orders.some(row=>!/^[A-Z]{3}$/.test(row.currency)) ||
        !amountsKnown(sameCurrency.map(row=>row.netSales))) {
      pending++;
      continue;
    }
    const minor=10**new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
    const sum=items=>items.reduce((total,amount)=>total+Math.round(Number(amount)*minor),0);
    const regularMinor=sum(regular), agedMinor=sum(aged), netMinor=sum(sameCurrency.map(row=>row.netSales));
    const totalMinor=regularMinor+agedMinor;
    comparisons.push({sid:String(sid),sku,currency,month,regular:regularMinor/minor,aged:agedMinor/minor,
      total:totalMinor/minor,netSales:netMinor/minor,excess:(totalMinor-netMinor)/minor,
      triggered:totalMinor>0 && totalMinor>netMinor,orders:sameCurrency.length});
  }
  return {covered:true,comparisons,pending};
}

export function compareClearanceAndDisposal({quantity,sold,netPerUnit,disposalPerUnit,clearanceStorage,disposalStorage},currency) {
  const amounts=[netPerUnit,disposalPerUnit,clearanceStorage,disposalStorage];
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isSafeInteger(quantity) || quantity<=0 ||
      !Number.isSafeInteger(sold) || sold<0 || sold>quantity ||
      !amounts.every(Number.isFinite) || [disposalPerUnit,clearanceStorage,disposalStorage].some(amount=>amount<0)) return null;
  const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
  const scale=10**digits;
  const [unit,disposalFee,clearanceHold,disposalHold]=amounts.map(amount=>Math.round(amount*scale));
  const clearance=sold*unit-clearanceHold-(quantity-sold)*disposalFee;
  const disposal=-quantity*disposalFee-disposalHold;
  if (![clearance,disposal,clearance-disposal].every(Number.isSafeInteger)) return null;
  return {clearance:clearance/scale,disposal:disposal/scale,difference:(clearance-disposal)/scale,
    floor:sold>0?Math.ceil((clearanceHold-disposalHold-sold*disposalFee)/sold)/scale:null};
}

/**
 * Computes complete warehouse operational metrics, 3D warehouse blocks, trends, metricIndex & homepage highlight.
 */
export function summarizeWarehouse(workspaceOrFacts, options = {}) {
  const facts =
    workspaceOrFacts && workspaceOrFacts.schemaVersion === SCHEMA_VERSION
      ? workspaceOrFacts
      : buildWarehouseFacts(workspaceOrFacts || {}, { asOf: options.asOf });

  const filters = {
    sid: options.sid && options.sid !== 'ALL' ? String(options.sid) : 'ALL',
    warehouseId: options.warehouseId && options.warehouseId !== 'ALL' ? String(options.warehouseId) : 'ALL',
    sku: options.sku && options.sku !== 'ALL' ? String(options.sku) : 'ALL',
    ageBucket: options.ageBucket && options.ageBucket !== 'ALL' ? String(options.ageBucket) : 'ALL',
    month: options.month || null,
    baseCurrency: options.baseCurrency || facts.fxRates?.baseCurrency || 'CNY',
  };

  if (options.baseCurrency && facts.fxRates && options.baseCurrency !== facts.fxRates.baseCurrency) {
    // Allow explicit baseCurrency override only if rates support it; otherwise preserve facts.fxRates
    filters.baseCurrency = facts.fxRates.baseCurrency;
  }

  const m = summarizeSingleMonthMetrics(facts, filters, filters.month);
  const { period, storeMap, productMap, warehouseMap } = m;
  const missingFields = [];

  // Determine earliest order date in facts to know sales coverage window
  let earliestOrderDate = null;
  for (const ord of facts.orders || []) {
    const st = storeMap.get(ord.sid);
    const d = formatDateInTimeZone(ord.orderDate, st?.timezone || period.timezone);
    if (d && (!earliestOrderDate || d < earliestOrderDate)) {
      earliestOrderDate = d;
    }
  }
  const hasOrdersDataset = Array.isArray(facts.orders) && facts.orders.length > 0;
  const start30d = addDays(period.cutoffDate, -29);
  const datasetCoverageDays = facts.orderCoverage ? Math.max(0, (diffDays([start30d, facts.orderCoverage.from].sort().at(-1), [period.cutoffDate, facts.orderCoverage.to].sort()[0]) ?? -1) + 1) :
    hasOrdersDataset && earliestOrderDate
      ? earliestOrderDate <= start30d
        ? 30
        : Math.max(0, (diffDays(earliestOrderDate, period.cutoffDate) ?? 0) + 1)
      : 0;

  // Overall Storage Fee Ratio (using base currency if multi-currency, or native currency if single)
  const currenciesInScope = Array.from(
    new Set([
      ...Object.keys(m.netSalesMoney.byCurrency),
      ...Object.keys(m.regularFeeMoney.byCurrency),
      ...Object.keys(m.ltsfMoney.byCurrency),
    ])
  );
  const primaryCurrency =
    currenciesInScope.length === 1
      ? currenciesInScope[0]
      : filters.sid !== 'ALL'
        ? storeMap.get(filters.sid)?.currency || facts.fxRates.baseCurrency
        : facts.fxRates.baseCurrency;

  const hasFeeData = m.periodFees.length > 0 || (facts.feeEntries || []).length > 0;
  const hasSalesData = m.periodOrders.length > 0 || hasOrdersDataset;

  const overallRegularVal =
    currenciesInScope.length === 1
      ? m.regularFeeMoney.byCurrency[primaryCurrency] || 0
      : m.regularFeeMoney.baseAmount;
  const overallLtsfVal =
    currenciesInScope.length === 1
      ? m.ltsfMoney.byCurrency[primaryCurrency] || 0
      : m.ltsfMoney.baseAmount;
  const overallPrevLtsfVal =
    currenciesInScope.length === 1
      ? m.prevLtsfMoney.byCurrency[primaryCurrency] || 0
      : m.prevLtsfMoney.baseAmount;
  const overallNetSalesVal =
    currenciesInScope.length === 1
      ? m.netSalesMoney.byCurrency[primaryCurrency] || 0
      : m.netSalesMoney.baseAmount;

  const fxIncomplete =
    currenciesInScope.length > 1 &&
    (m.netSalesMoney.missingCurrencies.length > 0 ||
      m.regularFeeMoney.missingCurrencies.length > 0 ||
      m.ltsfMoney.missingCurrencies.length > 0);

  if (fxIncomplete) {
    const missingFx = Array.from(
      new Set([
        ...m.netSalesMoney.missingCurrencies,
        ...m.regularFeeMoney.missingCurrencies,
        ...m.ltsfMoney.missingCurrencies,
      ])
    );
    missingFields.push({
      code: 'missing_fx_rate',
      scope: 'global',
      message: `缺少本位币折算汇率：${missingFx.join(', ')}`,
    });
  }

  const storageFeeRatio = computeStorageFeeRatio({
    regularFee: overallRegularVal,
    longTermFee: overallLtsfVal,
    netSales: overallNetSalesVal,
    hasFeeData: hasFeeData && !fxIncomplete,
    hasSalesData: hasSalesData && !fxIncomplete,
  });

  // Per-currency storage fee ratios
  const storageFeeRatioByCurrency = {};
  for (const ccy of currenciesInScope) {
    storageFeeRatioByCurrency[ccy] = computeStorageFeeRatio({
      regularFee: m.regularFeeMoney.byCurrency[ccy] || 0,
      longTermFee: m.ltsfMoney.byCurrency[ccy] || 0,
      netSales: m.netSalesMoney.byCurrency[ccy] || 0,
      hasFeeData,
      hasSalesData,
    });
  }

  // MoM for overall LTSF
  const ltsfMomDelta =
    overallLtsfVal !== null && overallPrevLtsfVal !== null
      ? roundNum(overallLtsfVal - overallPrevLtsfVal, 2)
      : null;
  const ltsfMomPct =
    overallLtsfVal !== null && overallPrevLtsfVal !== null && overallPrevLtsfVal > 0
      ? roundNum(((overallLtsfVal - overallPrevLtsfVal) / overallPrevLtsfVal) * 100, 2)
      : null;

  // Overall Days of Supply
  const sales30dTotal = m.ordersInLast30d.reduce((acc, o) => acc + Number(o.quantity || 0), 0);
  const overallDos = computeDaysOfSupply({
    availableUnits: m.endingUnits,
    sales30d: hasOrdersDataset ? sales30dTotal : null,
    salesCoverageDays: datasetCoverageDays,
    isNewListing: false,
    hasInventorySnapshot: m.endingSnapshots.length > 0,
  });

  // Build SKU x Warehouse detail rows (and SKU-level rollup across warehouses)
  const skuWhKeys = new Set();
  for (const snap of m.endingSnapshots) skuWhKeys.add(`${snap.sid}|${snap.warehouseId}|${snap.sku}`);
  for (const fee of m.periodFees) skuWhKeys.add(`${fee.sid}|${fee.warehouseId}|${fee.sku}`);
  for (const ord of m.periodOrders) skuWhKeys.add(`${ord.sid}|${ord.resolvedWarehouseId}|${ord.sku}`);

  const skuWhRows = [];
  const skuAggregateMap = new Map();

  for (const key of skuWhKeys) {
    const [rSid, rWhId, rSku] = key.split('|');
    const product = productMap.get(`${rSid}|${rSku}`) || {
      sid: rSid,
      sku: rSku,
      asin: null,
      title: rSku,
      site: storeMap.get(rSid)?.site || 'US',
      currency: storeMap.get(rSid)?.currency || 'USD',
      url: null,
      listedAt: null,
      unitVolumeCuft: null,
      unitVolumeCbm: null,
    };
    const warehouse = warehouseMap.get(rWhId) || {
      warehouseId: rWhId,
      name: rWhId === UNASSIGNED_WAREHOUSE_ID ? UNASSIGNED_WAREHOUSE_NAME : rWhId,
      type: rWhId === UNASSIGNED_WAREHOUSE_ID ? 'UNASSIGNED' : 'UNKNOWN',
      site: product.site,
      currency: product.currency,
    };

    const rowSnaps = m.endingSnapshots.filter((s) => s.sid === rSid && s.warehouseId === rWhId && s.sku === rSku);
    const ageCounts = { '0-90': 0, '91-180': 0, '181-270': 0, '271-365': 0, '365+': 0 };
    let rowAvailable = 0;
    let rowReserved = 0;
    let rowInbound = 0;
    let rowSnapDate = m.latestSnapDateByWhSku.get(key) || null;
    for (const s of rowSnaps) {
      ageCounts[s.ageBucket] = (ageCounts[s.ageBucket] || 0) + Number(s.availableQty || 0);
      rowAvailable += Number(s.availableQty || 0);
      rowReserved += Number(s.reservedQty || 0);
      rowInbound += Number(s.inboundQty || 0);
      if (!rowSnapDate || s.date > rowSnapDate) rowSnapDate = s.date;
    }

    const rowOrders = m.periodOrders.filter((o) => o.sid === rSid && o.resolvedWarehouseId === rWhId && o.sku === rSku);
    const rowSalesUnits = rowOrders.reduce((acc, o) => acc + Number(o.quantity || 0), 0);
    const rowNetSales = roundNum(rowOrders.reduce((acc, o) => acc + Number(o.netSales || 0), 0), 2);

    const rowOrders30d = m.ordersInLast30d.filter((o) => o.sid === rSid && o.resolvedWarehouseId === rWhId && o.sku === rSku);
    const rowSales30d = rowOrders30d.reduce((acc, o) => acc + Number(o.quantity || 0), 0);

    const rowReturns = m.periodReturns.filter((r) => r.sid === rSid && r.resolvedWarehouseId === rWhId && r.sku === rSku);
    const rowReturnUnits = rowReturns.reduce((acc, r) => acc + Number(r.qty || 0), 0);

    const rowRegFee = roundNum(
      m.periodFees
        .filter((f) => f.feeType === 'regular_storage' && f.sid === rSid && f.warehouseId === rWhId && f.sku === rSku)
        .reduce((acc, f) => acc + Number(f.amount || 0), 0),
      2
    );
    const rowLtsfEntries = m.periodFees.filter(
      (f) => f.feeType === 'long_term_storage' && f.sid === rSid && f.warehouseId === rWhId && f.sku === rSku
    );
    const rowLtsf = roundNum(rowLtsfEntries.reduce((acc, f) => acc + Number(f.amount || 0), 0), 2);
    const rowPrevLtsf = roundNum(
      m.prevPeriodFees
        .filter((f) => f.feeType === 'long_term_storage' && f.sid === rSid && f.warehouseId === rWhId && f.sku === rSku)
        .reduce((acc, f) => acc + Number(f.amount || 0), 0),
      2
    );

    const ltsfByBucket = { '181-270': 0, '271-365': 0, '365+': 0 };
    for (const f of rowLtsfEntries) {
      if (ltsfByBucket[f.ageBucket] !== undefined) {
        ltsfByBucket[f.ageBucket] = roundNum(ltsfByBucket[f.ageBucket] + Number(f.amount || 0), 2);
      }
    }

    const rowLtsfMomDelta = roundNum(rowLtsf - rowPrevLtsf, 2);
    const rowLtsfMomPct = rowPrevLtsf > 0 ? roundNum(((rowLtsf - rowPrevLtsf) / rowPrevLtsf) * 100, 2) : null;

    const listedAgeDays = product.listedAt ? diffDays(product.listedAt, period.cutoffDate) : null;
    const isNewListing = listedAgeDays !== null && listedAgeDays >= 0 && listedAgeDays < 30;
    const rowDos = computeDaysOfSupply({
      availableUnits: rowSnaps.length > 0 ? rowAvailable : rWhId === UNASSIGNED_WAREHOUSE_ID ? null : 0,
      sales30d: hasOrdersDataset ? rowSales30d : null,
      salesCoverageDays: datasetCoverageDays,
      isNewListing,
      hasInventorySnapshot: rowSnaps.length > 0,
    });

    const rowRatio = computeStorageFeeRatio({
      regularFee: rowRegFee,
      longTermFee: rowLtsf,
      netSales: rowNetSales,
      hasFeeData: true,
      hasSalesData: hasOrdersDataset,
    });

    const nextEstimate =
      rWhId === UNASSIGNED_WAREHOUSE_ID
        ? {
            status: 'missing',
            amount: null,
            currency: product.currency,
            display: '待补',
            missingFields: ['warehouse_mapping'],
            rateMeta: null,
            projectedAgedUnits: null,
          }
        : estimateNextPeriodLtsf({
            product,
            warehouse,
            ageCounts,
            dailyVelocity: rowDos.dailyVelocity || 0,
            nextMonth: period.nextMonth,
            rateCards: facts.storageRateCards,
          });

    if (nextEstimate.status === 'missing' && rowAvailable > 0) {
      for (const mf of nextEstimate.missingFields) {
        missingFields.push({
          code: mf,
          scope: `${rSid}:${rWhId}:${rSku}`,
          message: `${rSku} (${warehouse.name}) 缺少 ${mf === 'billing_volume' ? '计费体积' : mf === 'storage_rate_card' ? '站点费率卡' : mf}，无法预估下期长期库存费`,
        });
      }
    }

    const rowAgedUnits = ageCounts['181-270'] + ageCounts['271-365'] + ageCounts['365+'];
    const rowObj = {
      rowKey: key,
      sid: rSid,
      storeName: storeMap.get(rSid)?.name || rSid,
      warehouseId: rWhId,
      warehouseName: warehouse.name,
      warehouseType: warehouse.type,
      sku: rSku,
      asin: product.asin,
      title: product.title,
      site: product.site,
      url: product.url,
      currency: product.currency,
      snapshotDate: rowSnapDate,
      availableUnits: rowAvailable,
      reservedUnits: rowReserved,
      inboundUnits: rowInbound,
      agedUnits: rowAgedUnits,
      agedRatioPct: rowAvailable > 0 ? roundNum((rowAgedUnits / rowAvailable) * 100, 1) : 0,
      ageCounts,
      monthlySalesUnits: rowSalesUnits,
      sales30dUnits: rowSales30d,
      returnUnits: rowReturnUnits,
      netSales: rowNetSales,
      regularStorageFee: rowRegFee,
      longTermStorageFee: rowLtsf,
      totalStorageFee: roundNum(rowRegFee + rowLtsf, 2),
      prevLongTermStorageFee: rowPrevLtsf,
      ltsfMomDelta: rowLtsfMomDelta,
      ltsfMomPct: rowLtsfMomPct,
      ltsfByBucket,
      storageFeeRatio: rowRatio,
      daysOfSupply: rowDos,
      nextPeriodLtsfEstimate: nextEstimate,
      ltsfBaseAmount: convertToBaseCurrency(rowLtsf, product.currency, facts.fxRates).amount,
      nextLtsfBaseAmount:
        nextEstimate.status === 'ok'
          ? convertToBaseCurrency(nextEstimate.amount, nextEstimate.currency, facts.fxRates).amount
          : null,
      sourceRefs: rowLtsfEntries.map((f) => f.sourceDetailId),
    };

    skuWhRows.push(rowObj);

    // Roll up SKU across warehouses (summing same-SKU inventory across warehouses)
    const aggKey = `${rSid}|${rSku}`;
    if (!skuAggregateMap.has(aggKey)) {
      skuAggregateMap.set(aggKey, {
        sid: rSid,
        storeName: rowObj.storeName,
        sku: rSku,
        asin: product.asin,
        title: product.title,
        site: product.site,
        url: product.url,
        currency: product.currency,
        warehouses: [],
        availableUnits: 0,
        agedUnits: 0,
        ageCounts: { '0-90': 0, '91-180': 0, '181-270': 0, '271-365': 0, '365+': 0 },
        monthlySalesUnits: 0,
        sales30dUnits: 0,
        returnUnits: 0,
        netSales: 0,
        regularStorageFee: 0,
        longTermStorageFee: 0,
        prevLongTermStorageFee: 0,
        nextPeriodLtsfAmount: 0,
        nextEstimateMissing: false,
        snapshotDates: new Set(),
      });
    }
    const agg = skuAggregateMap.get(aggKey);
    agg.warehouses.push(rWhId);
    agg.availableUnits += rowAvailable;
    agg.agedUnits += rowAgedUnits;
    for (const b of AGE_BUCKETS) agg.ageCounts[b] += ageCounts[b];
    agg.monthlySalesUnits += rowSalesUnits;
    agg.sales30dUnits += rowSales30d;
    agg.returnUnits += rowReturnUnits;
    agg.netSales = roundNum(agg.netSales + rowNetSales, 2);
    agg.regularStorageFee = roundNum(agg.regularStorageFee + rowRegFee, 2);
    agg.longTermStorageFee = roundNum(agg.longTermStorageFee + rowLtsf, 2);
    agg.prevLongTermStorageFee = roundNum(agg.prevLongTermStorageFee + rowPrevLtsf, 2);
    if (nextEstimate.status === 'ok') {
      agg.nextPeriodLtsfAmount = roundNum(agg.nextPeriodLtsfAmount + nextEstimate.amount, 2);
    } else if (rowAvailable > 0) {
      agg.nextEstimateMissing = true;
    }
    if (rowSnapDate) agg.snapshotDates.add(rowSnapDate);
  }

  // Sort skuWhRows by LTSF descending (using base currency for cross-currency fair sorting), then agedUnits
  skuWhRows.sort((a, b) => {
    const av = a.ltsfBaseAmount ?? a.longTermStorageFee ?? 0;
    const bv = b.ltsfBaseAmount ?? b.longTermStorageFee ?? 0;
    if (bv !== av) return bv - av;
    return (b.agedUnits || 0) - (a.agedUnits || 0);
  });

  // Finalize skuRollups
  const skuRollups = Array.from(skuAggregateMap.values())
    .map((agg) => {
      const product = productMap.get(`${agg.sid}|${agg.sku}`);
      const listedAgeDays = product?.listedAt ? diffDays(product.listedAt, period.cutoffDate) : null;
      const isNewListing = listedAgeDays !== null && listedAgeDays >= 0 && listedAgeDays < 30;
      return {
        ...agg,
        snapshotDates: Array.from(agg.snapshotDates).sort(),
        daysOfSupply: computeDaysOfSupply({
          availableUnits: agg.availableUnits,
          sales30d: hasOrdersDataset ? agg.sales30dUnits : null,
          salesCoverageDays: datasetCoverageDays,
          isNewListing,
          hasInventorySnapshot: agg.snapshotDates.size > 0,
        }),
        storageFeeRatio: computeStorageFeeRatio({
          regularFee: agg.regularStorageFee,
          longTermFee: agg.longTermStorageFee,
          netSales: agg.netSales,
          hasFeeData: true,
          hasSalesData: hasOrdersDataset,
        }),
      };
    })
    .sort((a, b) => b.longTermStorageFee - a.longTermStorageFee);

  // Aggregate next-period LTSF estimates
  const validNextEstimates = skuWhRows
    .filter((r) => r.nextPeriodLtsfEstimate.status === 'ok')
    .map((r) => ({
      amount: r.nextPeriodLtsfEstimate.amount,
      currency: r.nextPeriodLtsfEstimate.currency,
    }));
  const nextLtsfMoney = aggregateMoneyByCurrency(validNextEstimates, facts.fxRates);
  const missingNextEstimateCount = skuWhRows.filter(
    (r) => r.nextPeriodLtsfEstimate.status === 'missing' && r.availableUnits > 0
  ).length;

  // Age distribution across current scope
  const ageDistribution = AGE_BUCKETS.map((bucket) => {
    const units = m.endingSnapshots
      .filter((s) => s.ageBucket === bucket)
      .reduce((acc, s) => acc + Number(s.availableQty || 0), 0);
    const feeItems = m.periodFees.filter((f) => f.feeType === 'long_term_storage' && f.ageBucket === bucket);
    const feeMoney = aggregateMoneyByCurrency(feeItems, facts.fxRates);
    return {
      ageBucket: bucket,
      label: AGE_BUCKET_META[bucket].label,
      color: AGE_BUCKET_META[bucket].color,
      isAged: AGE_BUCKET_META[bucket].isAged,
      units,
      unitSharePct: m.endingUnits > 0 ? roundNum((units / m.endingUnits) * 100, 1) : 0,
      longTermFee: feeMoney,
    };
  });

  // 3D Warehouse Zone Pillar Blocks (Warehouse × AgeBucket, or physical coordinates if present)
  const activeWarehouseIds = Array.from(
    new Set([
      ...facts.warehouses
        .filter((w) => filters.warehouseId === 'ALL' || w.warehouseId === filters.warehouseId)
        .filter((w) => {
          if (filters.sid === 'ALL') return true;
          const st = storeMap.get(filters.sid);
          return !st || w.site === st.site;
        })
        .map((w) => w.warehouseId),
      ...m.endingSnapshots.map((s) => s.warehouseId),
    ])
  );

  const zoneBlocks = [];
  activeWarehouseIds.forEach((whId, rowIdx) => {
    const wh = warehouseMap.get(whId) || { warehouseId: whId, name: whId, type: 'FBA', site: 'US', coordinates: null };
    AGE_BUCKETS.forEach((bucket, colIdx) => {
      const snaps = m.endingSnapshots.filter((s) => s.warehouseId === whId && s.ageBucket === bucket);
      const units = snaps.reduce((acc, s) => acc + Number(s.availableQty || 0), 0);
      const skuCount = new Set(snaps.map((s) => `${s.sid}|${s.sku}`)).size;
      const feeItems = m.periodFees.filter(
        (f) => f.feeType === 'long_term_storage' && f.warehouseId === whId && f.ageBucket === bucket
      );
      const ltsf = aggregateMoneyByCurrency(feeItems, facts.fxRates);

      zoneBlocks.push({
        blockId: `${whId}::${bucket}`,
        warehouseId: whId,
        warehouseName: wh.name,
        warehouseType: wh.type,
        ageBucket: bucket,
        ageLabel: AGE_BUCKET_META[bucket].label,
        color: AGE_BUCKET_META[bucket].color,
        isAged: AGE_BUCKET_META[bucket].isAged,
        gridX: wh.coordinates?.x ?? colIdx,
        gridZ: wh.coordinates?.z ?? rowIdx,
        units,
        skuCount,
        longTermFee: ltsf,
        topSkus: snaps
          .slice()
          .sort((a, b) => b.availableQty - a.availableQty)
          .slice(0, 3)
          .map((s) => ({ sid: s.sid, sku: s.sku, qty: s.availableQty })),
      });
    });
  });

  // Warehouse-level summary list
  const warehouseSummary = activeWarehouseIds.map((whId) => {
    const wh = warehouseMap.get(whId) || { warehouseId: whId, name: whId, type: 'FBA', site: 'US', currency: 'USD' };
    const rows = skuWhRows.filter((r) => r.warehouseId === whId);
    const units = rows.reduce((acc, r) => acc + r.availableUnits, 0);
    const aged = rows.reduce((acc, r) => acc + r.agedUnits, 0);
    const ltsf = aggregateMoneyByCurrency(
      rows.map((r) => ({ amount: r.longTermStorageFee, currency: r.currency })),
      facts.fxRates
    );
    const reg = aggregateMoneyByCurrency(
      rows.map((r) => ({ amount: r.regularStorageFee, currency: r.currency })),
      facts.fxRates
    );
    return {
      warehouseId: whId,
      name: wh.name,
      type: wh.type,
      site: wh.site,
      availableUnits: units,
      agedUnits: aged,
      agedRatioPct: units > 0 ? roundNum((aged / units) * 100, 1) : 0,
      skuCount: rows.length,
      regularFee: reg,
      longTermFee: ltsf,
    };
  });

  // Monthly Trend (up to 6 months ending at selected or latest available month)
  const availableMonthsSet = new Set();
  for (const fee of facts.feeEntries || []) {
    if (fee.period) availableMonthsSet.add(fee.period);
  }
  for (const snap of facts.inventorySnapshots || []) {
    if (snap.date) availableMonthsSet.add(snap.date.slice(0, 7));
  }
  availableMonthsSet.add(period.month);
  const availableMonths = (facts.reportingMonths || Array.from(availableMonthsSet)).slice().sort();

  const monthlyTrend = availableMonths.map((ym) => {
    const tm = summarizeSingleMonthMetrics(facts, filters, ym);
    const ccy = currenciesInScope.length === 1 ? primaryCurrency : facts.fxRates.baseCurrency;
    const regVal = currenciesInScope.length === 1 ? tm.regularFeeMoney.byCurrency[ccy] || 0 : tm.regularFeeMoney.baseAmount;
    const ltsfVal = currenciesInScope.length === 1 ? tm.ltsfMoney.byCurrency[ccy] || 0 : tm.ltsfMoney.baseAmount;
    const salesVal = currenciesInScope.length === 1 ? tm.netSalesMoney.byCurrency[ccy] || 0 : tm.netSalesMoney.baseAmount;
    const ratio = computeStorageFeeRatio({
      regularFee: regVal,
      longTermFee: ltsfVal,
      netSales: salesVal,
      hasFeeData: true,
      hasSalesData: true,
    });
    return {
      month: ym,
      isInProgress: tm.period.isInProgress,
      cutoffLabel: tm.period.cutoffLabel,
      monthlySalesUnits: tm.monthlySalesUnits,
      returnUnits: tm.returnUnits,
      endingUnits: tm.endingUnits,
      agedUnits: tm.agedUnits,
      currency: ccy,
      regularStorageFee: regVal ?? 0,
      longTermStorageFee: ltsfVal ?? 0,
      totalStorageFee: roundNum((regVal ?? 0) + (ltsfVal ?? 0), 2),
      netSales: salesVal ?? 0,
      storageFeeRatioPct: ratio.pct,
    };
  });

  // Daily Inventory Trend (sum same-date snapshots across warehouses)
  const dailyMap = new Map();
  for (const snap of facts.inventorySnapshots || []) {
    if (filters.sid !== 'ALL' && snap.sid !== filters.sid) continue;
    if (filters.warehouseId !== 'ALL' && snap.warehouseId !== filters.warehouseId) continue;
    if (filters.sku !== 'ALL' && snap.sku !== filters.sku) continue;
    if (filters.ageBucket !== 'ALL' && snap.ageBucket !== filters.ageBucket) continue;
    if (!snap.date || snap.date > period.cutoffDate) continue;
    if (!dailyMap.has(snap.date)) {
      dailyMap.set(snap.date, { date: snap.date, totalUnits: 0, agedUnits: 0, byBucket: { '0-90': 0, '91-180': 0, '181-270': 0, '271-365': 0, '365+': 0 } });
    }
    const dayEntry = dailyMap.get(snap.date);
    const q = Number(snap.availableQty || 0);
    dayEntry.totalUnits += q;
    if (AGED_BUCKETS.includes(snap.ageBucket)) dayEntry.agedUnits += q;
    dayEntry.byBucket[snap.ageBucket] = (dayEntry.byBucket[snap.ageBucket] || 0) + q;
  }
  const dailyInventoryTrend = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  // Snapshot dates observed in ending inventory
  const latestSnapshotDates = Array.from(new Set(m.endingSnapshots.map((s) => s.date))).sort();
  const latestSnapshotDate = latestSnapshotDates.length > 0 ? latestSnapshotDates[latestSnapshotDates.length - 1] : null;

  // Deterministic Snapshot ID
  const snapshotSignature = `${FORMULA_VERSION}|${period.month}|${period.cutoffDate}|${filters.sid}|${filters.warehouseId}|${filters.sku}|${filters.ageBucket}|${facts.dataAsOf}|${facts.sourceVersion || ''}`;
  const snapshotId = `WH-SNAP-${period.month.replace('-', '')}-${deterministicHash(snapshotSignature).toString(16).toUpperCase().padStart(8, '0')}`;

  // Build Metric Index for AI Citation Verification
  const metricIndex = {
    WH_LTSF_ACTUAL: {
      metricId: 'WH_LTSF_ACTUAL',
      label: '本期长期库存费',
      value: overallLtsfVal,
      currency: primaryCurrency,
      unit: primaryCurrency,
      scope: 'global',
      sourceRefs: m.periodFees.filter((f) => f.feeType === 'long_term_storage').map((f) => f.sourceDetailId),
    },
    WH_LTSF_PREV: {
      metricId: 'WH_LTSF_PREV',
      label: '上期长期库存费',
      value: overallPrevLtsfVal,
      currency: primaryCurrency,
      unit: primaryCurrency,
      scope: 'global',
      sourceRefs: m.prevPeriodFees.filter((f) => f.feeType === 'long_term_storage').map((f) => f.sourceDetailId),
    },
    WH_LTSF_MOM_PCT: {
      metricId: 'WH_LTSF_MOM_PCT',
      label: '长期库存费环比变化',
      value: ltsfMomPct,
      unit: '%',
      scope: 'global',
      sourceRefs: [],
    },
    WH_REG_STORAGE_FEE: {
      metricId: 'WH_REG_STORAGE_FEE',
      label: '本期常规仓储费',
      value: overallRegularVal,
      currency: primaryCurrency,
      unit: primaryCurrency,
      scope: 'global',
      sourceRefs: m.periodFees.filter((f) => f.feeType === 'regular_storage').map((f) => f.sourceDetailId),
    },
    WH_STORAGE_FEE_RATIO: {
      metricId: 'WH_STORAGE_FEE_RATIO',
      label: '仓储费占净销售额',
      value: storageFeeRatio.pct,
      unit: '%',
      status: storageFeeRatio.status,
      display: storageFeeRatio.display,
      scope: 'global',
      sourceRefs: [],
    },
    WH_LTSF_SHARE: {
      metricId: 'WH_LTSF_SHARE',
      label: '长期库存费占仓储费',
      value: storageFeeRatio.ltsfSharePct,
      unit: '%',
      status: storageFeeRatio.ltsfShareStatus,
      display: storageFeeRatio.ltsfShareDisplay,
      scope: 'global',
      sourceRefs: [],
    },
    WH_NEXT_LTSF_EST: {
      metricId: 'WH_NEXT_LTSF_EST',
      label: '下期预计长期库存费',
      value:
        currenciesInScope.length === 1
          ? nextLtsfMoney.byCurrency[primaryCurrency] ?? (missingNextEstimateCount > 0 ? null : 0)
          : nextLtsfMoney.baseAmount,
      currency: primaryCurrency,
      unit: primaryCurrency,
      scope: 'global',
      sourceRefs: [],
    },
    WH_ENDING_UNITS: {
      metricId: 'WH_ENDING_UNITS',
      label: '期末可售库存',
      value: m.endingUnits,
      unit: '件',
      scope: 'global',
      sourceRefs: [],
    },
    WH_AGED_UNITS: {
      metricId: 'WH_AGED_UNITS',
      label: '181天+高库龄库存',
      value: m.agedUnits,
      unit: '件',
      scope: 'global',
      sourceRefs: [],
    },
    WH_MONTHLY_SALES: {
      metricId: 'WH_MONTHLY_SALES',
      label: '当期有效月销量',
      value: m.monthlySalesUnits,
      unit: '件',
      scope: 'global',
      sourceRefs: [],
    },
    WH_RETURN_UNITS: {
      metricId: 'WH_RETURN_UNITS',
      label: '当期退货件数',
      value: m.returnUnits,
      unit: '件',
      scope: 'global',
      sourceRefs: [],
    },
    WH_DOS_OVERALL: {
      metricId: 'WH_DOS_OVERALL',
      label: '整体可售天数',
      value: overallDos.days,
      unit: '天',
      status: overallDos.status,
      display: overallDos.display,
      scope: 'global',
      sourceRefs: [],
    },
  };

  // Register per-SKU-Warehouse metric IDs for precise AI citations
  for (const row of skuWhRows) {
    const prefix = `SKU:${row.sid}:${row.warehouseId}:${row.sku}`;
    metricIndex[`${prefix}:LTSF`] = {
      metricId: `${prefix}:LTSF`,
      label: `${row.sku} (${row.warehouseId}) 长期库存费`,
      value: row.longTermStorageFee,
      currency: row.currency,
      unit: row.currency,
      scope: row.rowKey,
      sourceRefs: row.sourceRefs,
    };
    metricIndex[`${prefix}:NEXT_LTSF`] = {
      metricId: `${prefix}:NEXT_LTSF`,
      label: `${row.sku} (${row.warehouseId}) 下期预估长期库存费`,
      value: row.nextPeriodLtsfEstimate.amount,
      currency: row.nextPeriodLtsfEstimate.currency || row.currency,
      unit: row.nextPeriodLtsfEstimate.currency || row.currency,
      status: row.nextPeriodLtsfEstimate.status,
      scope: row.rowKey,
      sourceRefs: [],
    };
    metricIndex[`${prefix}:DOS`] = {
      metricId: `${prefix}:DOS`,
      label: `${row.sku} (${row.warehouseId}) 可售天数`,
      value: row.daysOfSupply.days,
      unit: '天',
      status: row.daysOfSupply.status,
      display: row.daysOfSupply.display,
      scope: row.rowKey,
      sourceRefs: [],
    };
    metricIndex[`${prefix}:AGED_UNITS`] = {
      metricId: `${prefix}:AGED_UNITS`,
      label: `${row.sku} (${row.warehouseId}) 181天+高库龄库存`,
      value: row.agedUnits,
      unit: '件',
      scope: row.rowKey,
      sourceRefs: [],
    };
    metricIndex[`${prefix}:SALES_30D`] = {
      metricId: `${prefix}:SALES_30D`,
      label: `${row.sku} (${row.warehouseId}) 近30天销量`,
      value: row.sales30dUnits,
      unit: '件',
      scope: row.rowKey,
      sourceRefs: [],
    };
  }

  // Homepage Highlight Card Payload (with current store deep link)
  const homeHighlight = {
    module: 'warehouse',
    title: '本期长期库存费',
    periodMonth: period.month,
    cutoffLabel: period.cutoffLabel,
    sid: filters.sid,
    currency: primaryCurrency,
    currentAmount: overallLtsfVal,
    previousAmount: overallPrevLtsfVal,
    momDelta: ltsfMomDelta,
    momPct: ltsfMomPct,
    byCurrency: m.ltsfMoney.byCurrency,
    baseCurrency: m.ltsfMoney.baseCurrency,
    baseAmount: m.ltsfMoney.baseAmount,
    fxMeta: m.ltsfMoney.fxMeta,
    status: overallLtsfVal === null ? 'missing' : 'ok',
    deepLink: filters.sid !== 'ALL' ? `warehouse.html?sid=${encodeURIComponent(filters.sid)}&month=${encodeURIComponent(period.month)}` : `warehouse.html?month=${encodeURIComponent(period.month)}`,
  };

  return {
    snapshotId,
    formulaVersion: FORMULA_VERSION,
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    dataAsOf: facts.dataAsOf,
    sourceMode: facts.sourceMode,
    lingxing: facts.lingxing,
    filters,
    period,
    availableMonths,
    stores: facts.stores,
    warehouses: facts.warehouses,
    primaryCurrency,
    currenciesInScope,
    fx: {
      baseCurrency: facts.fxRates.baseCurrency,
      rateDate: facts.fxRates.rateDate,
      source: facts.fxRates.source,
      rates: facts.fxRates.rates,
      incomplete: fxIncomplete,
    },
    kpis: {
      monthlySalesUnits: m.monthlySalesUnits,
      returnUnits: m.returnUnits,
      returnMoney: m.returnMoney,
      unassignedSalesUnits: m.unassignedSalesUnits,
      unassignedSalesMoney: m.unassignedSalesMoney,
      endingUnits: m.endingUnits,
      agedUnits: m.agedUnits,
      agedRatioPct: m.endingUnits > 0 ? roundNum((m.agedUnits / m.endingUnits) * 100, 1) : 0,
      latestSnapshotDate,
      latestSnapshotDates,
      netSales: m.netSalesMoney,
      regularStorageFee: m.regularFeeMoney,
      longTermStorageFee: {
        ...m.ltsfMoney,
        primaryAmount: overallLtsfVal,
        previousPrimaryAmount: overallPrevLtsfVal,
        momDelta: ltsfMomDelta,
        momPct: ltsfMomPct,
      },
      totalStorageFee: m.totalStorageMoney,
      storageFeeRatio,
      storageFeeRatioByCurrency,
      nextPeriodLtsfEstimate: {
        ...nextLtsfMoney,
        primaryAmount:
          currenciesInScope.length === 1
            ? nextLtsfMoney.byCurrency[primaryCurrency] ?? (missingNextEstimateCount > 0 ? null : 0)
            : nextLtsfMoney.baseAmount,
        missingRowCount: missingNextEstimateCount,
      },
      daysOfSupply: overallDos,
      zeroSalesSkuCount: skuWhRows.filter((r) => r.daysOfSupply.status === 'no_sales_30d').length,
      newListingSkuCount: skuWhRows.filter((r) => r.daysOfSupply.status === 'new_listing').length,
    },
    ageDistribution,
    zoneBlocks,
    warehouseSummary,
    skuRows: skuWhRows,
    skuRollups,
    monthlyTrend,
    dailyInventoryTrend,
    missingFields,
    metricIndex,
    homeHighlight,
  };
}

/** Use integer micro-units (the ledger precision) at the strict profit boundary. */
export function storageProfitTarget(beforeStorage, units, fees, days) {
  if (!(units > 0 && days > 0) || ![beforeStorage, fees].every(Number.isFinite)) return null;
  const contribution = Math.round(beforeStorage * 1e6);
  if (contribution <= 0) return null;
  const minimum = Math.max(0, Math.floor(Math.round(fees * 1e6) * units / contribution) + 1);
  return {units:minimum, daily:minimum / days};
}

export function storageMarginMetrics(lines, summarize, days) {
  const ledger = summarize(lines);
  const fees = roundNum(ledger.costs.storage + ledger.costs.agedStorage, 6);
  const before = roundNum(ledger.profit + fees, 6);
  const judgment = fees <= 0 ? '无正额仓储负担' : before < 0 ? '仓储前已亏损' :
    ledger.profit < 0 ? '仓储费导致亏损' : ledger.profit === 0 ? '仓储费耗尽利润' : '扣仓储后仍盈利';
  return {ledger,fees,before,judgment,target:storageProfitTarget(before,ledger.units,fees,days)};
}

/** Compare raw cell values in priority order; keep empty cells last in either direction. */
export function sortInventoryRows(rows, levels) {
  const collator = new Intl.Collator('zh-CN', {numeric:true, sensitivity:'base'});
  const empty = value => value == null || value === '' || Number.isNaN(value);
  return [...rows].sort((left, right) => {
    for (const {key, descending} of levels) {
      const a = left[key], b = right[key];
      if (empty(a) && empty(b)) continue;
      if (empty(a)) return 1;
      if (empty(b)) return -1;
      const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(a,b);
      if (order) return descending ? -order : order;
    }
    return 0;
  });
}

/** Order-level reconciliation keeps a repeated order refund out of item-level sums. */
export function buildReturnOrders(workspace) {
  const facts=workspace.warehouse, orders=new Map();
  const number=value=>value!=null && String(value).trim()!=='' && Number.isFinite(Number(value)) ? Number(value) : null;
  const sum=values=>values.every(v=>v!==null) ? roundNum(values.reduce((a,b)=>a+b,0),6) : null;
  const zones=new Map(facts.stores.map(s=>[String(s.sid),s.timezone]));
  const day=(date,sid)=>formatDateInTimeZone(date,zones.get(String(sid))||'UTC');
  function group(sid,orderId) {
    const key=JSON.stringify([String(sid),orderId]);
    if (!orders.has(key)) orders.set(key,{sid:String(sid),orderId,items:[],events:[],ids:new Set()});
    return orders.get(key);
  }
  const valid=r=>!VALID_ORDER_EXCLUDE_STATUSES.has(String(r.status||'').toLowerCase());
  for (const r of workspace.rows||[]) {
    if(!r.orderId||!valid(r))continue;
    const g=group(r.sid,r.orderId);
    if(r.itemId!=null && g.ids.has(String(r.itemId)))continue;
    if(r.itemId!=null)g.ids.add(String(r.itemId));
    g.items.push(r);
  }
  const seen=new Set();
  for(const event of facts.returnEvents||[]) {
    const date=day(event.eventDate,event.sid);
    if(!event.orderId || (date && date>facts.dataAsOf))continue;
    const key=JSON.stringify([event.sid,event.returnId]);
    if(event.returnId && seen.has(key))continue;
    if(event.returnId)seen.add(key);
    group(event.sid,event.orderId).events.push({...event,date});
  }
  return [...orders.values()].map(g=>{
    const {items,events,sid,orderId}=g, first=items[0], fee=workspace.fees?.[sid+':'+orderId];
    const currencies=new Set([...items.map(i=>i.orderCurrency),...events.map(e=>e.currency),...(fee?[fee.currency]:[])]);
    const currency=first?.orderCurrency||events[0]?.currency||null;
    const compatible=!!currency && currencies.size===1 && currencies.has(currency);
    const itemSum=k=>items.length ? sum(items.map(i=>number(i[k]))) : null;
    const eventSum=k=>sum(events.map(e=>number(e[k])));
    const totals=[...new Set(items.map(i=>number(i.refundTotal)).filter(v=>v!=null).map(Math.abs))];
    const eventRefund=events.length?eventSum('refundAmount'):null;
    const refund=totals.length===1?totals[0]:!totals.length && eventRefund!=null?Math.abs(eventRefund):null;
    const conflict=totals.length>1 || (eventRefund!=null && totals.length===1 && Math.abs(eventRefund)>refund+0.000001);
    const sales=itemSum('sales'), units=itemSum('quantity');
    const originalCost=sum(['purchase','firstLeg','fba','commission'].map(itemSum));
    const service=fee?number(fee.amount):0;
    const before=compatible && sales!=null && originalCost!=null && service!=null ? roundNum(sales+originalCost-service,6) : null;
    const processing=eventSum('processingFee'),writeOff=eventSum('writeOff'),recovery=eventSum('recoveryValue');
    const returnCost=Array.isArray(facts.returnEvents) && processing!=null && writeOff!=null && recovery!=null ?
      roundNum(processing+writeOff-recovery,6):null;
    const profit=before!=null && refund!=null && returnCost!=null && !conflict ? roundNum(before-refund-returnCost,6) : null;
    const note=[];
    if(!first)note.push('原销售明细待补');
    if(!compatible)note.push('币种待核');
    if(originalCost==null||sales==null||service==null)note.push('销售或订单成本待补');
    if(refund==null||conflict)note.push('退款账单待核');
    if(!totals.length && eventRefund!=null)note.push('退款取自退货事件');
    if(returnCost==null)note.push('退货费用或回收价值待补');
    const orderDate=day(first?.date,sid), refundDate=day(items.find(i=>i.refundDate)?.refundDate,sid);
    return {sid,orderId,items,events,orderDate,refundDate,units,sales,currency,before,refund,service,
      returnUnits:Array.isArray(facts.returnEvents)?eventSum('qty'):null,processing,writeOff,recovery,returnCost,profit,loss:profit==null?null:Math.max(0,-profit),
      note:note.join('；'),unitPrice:items.length===1&&units>0&&sales!=null?sales/units:null,
      category:events.length?(refund>0?'退货并退款':'实物退货'):refund>0?'仅退款':refund===0?'无退货退款':'退款待核'};
  });
}

/** A listing may sell several units in one order. Screen by orders, forecast with units. */
export function fastSellerCoverage(facts, {sid='ALL', skuQuery='', warehouseId='ALL'}={}) {
  const end=facts.fastOrderAsOf ?? facts.dataAsOf, start7=addDays(end,-6), start14=addDays(end,-13);
  const orders=facts.fastOrders ?? facts.orders;
  const coverage=facts.fastOrderCoverage ?? facts.orderCoverage;
  const inventoryAsOf=facts.currentInventoryAsOf ?? end;
  const covered=start=>Array.isArray(orders) && coverage?.from<=start && coverage?.to>=end;
  const has7=covered(start7), has14=covered(start14);
  const id=(s,k)=>JSON.stringify([String(s),k]);
  const products=new Map((facts.products||[]).map(p=>[id(p.sid,p.sku),p]));
  const stores=new Map((facts.stores||[]).map(s=>[String(s.sid),s]));
  const sales=new Map(), seen=new Set();
  for (const o of orders||[]) {
    if (!o.orderId || !o.sku || (sid!=='ALL' && String(o.sid)!==sid) || VALID_ORDER_EXCLUDE_STATUSES.has(String(o.status).toLowerCase())) continue;
    if (warehouseId!=='ALL' && (o.warehouseId || UNASSIGNED_WAREHOUSE_ID)!==warehouseId) continue;
    const date=formatDateInTimeZone(o.orderDate,stores.get(String(o.sid))?.timezone||'UTC');
    if (!date || date<start14 || date>end) continue;
    const key=id(o.sid,o.sku), line=JSON.stringify([key,o.orderId,o.lineId]);
    if (seen.has(line)) continue;
    seen.add(line);
    if (!sales.has(key)) sales.set(key,{sid:o.sid,sku:o.sku,seven:new Set(),fourteen:new Set(),units7:0,units14:0});
    const s=sales.get(key), qty=o.quantity==null||o.quantity===''?NaN:Number(o.quantity);
    s.asin ||= o.asin;
    s.fourteen.add(o.orderId);s.units14+=qty;
    if (date>=start7) {s.seven.add(o.orderId);s.units7+=qty;}
  }
  const stock=new Map();
  for (const s of facts.inventorySnapshots||[]) {
    if (warehouseId!=='ALL' && s.warehouseId!==warehouseId) continue;
    const key=id(s.sid,s.sku);
    if (!sales.has(key)||!s.date||s.date>inventoryAsOf) continue;
    sales.get(key).asin ||= s.asin;
    if (!stock.has(key)) stock.set(key,new Map());
    const warehouses=stock.get(key), prev=warehouses.get(s.warehouseId);
    const units=s.availableQty==null||s.availableQty===''?NaN:Number(s.availableQty);
    if (!prev||s.date>prev.date) warehouses.set(s.warehouseId,{date:s.date,units});
    else if (s.date===prev.date) prev.units+=units;
  }
  const rows=[];
  for (const [key,s] of sales) {
    const p=products.get(key)||{};
    const asin=p.asin||s.asin;
    if (![s.sku,asin,p.title].some(v=>String(v||'').toLowerCase().includes(skuQuery.trim().toLowerCase()))) continue;
    const orders7=has7?s.seven.size:null, orders14=has14?s.fourteen.size:null;
    if (!(orders7>21||orders14>42)) continue;
    const snapshots=[...(stock.get(key)?.values()||[])];
    const fresh=inventoryAsOf>=end && snapshots.length>0 &&
      snapshots.every(r=>r.date===inventoryAsOf&&Number.isFinite(r.units)&&r.units>=0);
    const units=fresh?snapshots.reduce((n,r)=>n+r.units,0):null;
    const days=(window,qty,valid)=>valid&&units!=null&&qty>0 ? units*window/qty : null;
    const days7=days(7,s.units7,has7),days14=days(14,s.units14,has14);
    const valid=[days7,days14].filter(d=>d!=null);
    const riskDays=valid.length?Math.min(...valid):null;
    const priority=riskDays==null?'待核':riskDays<30?'P0':riskDays<60?'P1':'P2';
    rows.push({sid:s.sid,store:stores.get(String(s.sid))?.name||s.sid,sku:s.sku,asin,title:p.title,
      orders7,orders14,units7:has7?s.units7:null,units14:has14?s.units14:null,units,days7,days14,riskDays,priority});
  }
  rows.sort((a,b)=>(a.riskDays??Infinity)-(b.riskDays??Infinity)||String(a.sku).localeCompare(String(b.sku)));
  return {rows,end,start7,start14,has7,has14,inventoryAsOf};
}


export function warehouseProductMatch(products,query='') {
  const term=query.trim().toLowerCase();
  if (!term) return ()=>true;
  const key=r=>JSON.stringify([String(r.sid),r.sku]);
  const matches=r=>[r.sku,r.asin,r.title].some(v=>String(v??'').toLowerCase().includes(term));
  const keys=new Set(products.filter(matches).map(key));
  return row=>keys.has(key(row))||matches(row);
}
