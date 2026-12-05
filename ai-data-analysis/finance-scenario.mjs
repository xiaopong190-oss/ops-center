/**
 * Finance Breakeven & Scenario Engine
 * Pure deterministic calculations for unit economics, breakeven volume,
 * breakeven selling price (with discounts, returns, flat/tiered platform fees),
 * multi-SKU sales mix, and stress scenarios.
 */

export const FORMULA_VERSION = 'finance-scenario-v1.0.0';

const EPS = 1e-10;

function toFiniteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function snapNearInteger(value, tolerance = EPS) {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= tolerance ? nearest : value;
}

function stepDecimals(step) {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const text = String(step);
  if (text.includes('e-')) {
    return Number(text.split('e-')[1]) || 2;
  }
  const idx = text.indexOf('.');
  return idx === -1 ? 0 : text.length - idx - 1;
}

export function roundToStep(value, step = 0.01) {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 0.01;
  const decimals = stepDecimals(safeStep);
  const rounded = Math.round(value / safeStep) * safeStep;
  return Number(rounded.toFixed(decimals));
}

export function roundMoney(value, decimals = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Calculate breakeven volume and first profitable unit count.
 * When C > 0:
 *   breakevenUnits = ceil(F / C)
 *   firstProfitableUnits = floor(F / C) + 1
 * When C <= 0:
 *   viable = false with actionable unit-economics warning.
 */
export function calculateBreakevenVolume({
  unitNetRevenue,
  unitVariableCost,
  fixedCost,
  salesMix = null,
} = {}) {
  const rev = toFiniteNumber(unitNetRevenue, 0);
  const vc = toFiniteNumber(unitVariableCost, 0);
  const F = toFiniteNumber(fixedCost, 0);
  const unitContribution = rev - vc;

  if (unitContribution <= EPS) {
    return {
      formulaVersion: FORMULA_VERSION,
      viable: false,
      unitNetRevenue: rev,
      unitVariableCost: vc,
      unitContribution: Math.abs(unitContribution) <= EPS ? 0 : unitContribution,
      fixedCost: F,
      breakevenUnits: null,
      firstProfitableUnits: null,
      salesMix: Array.isArray(salesMix) ? salesMix : null,
      warning:
        '当前条件下单件贡献 ≤ 0，增加销量无法覆盖固定成本，请先调整售价、折扣、退货率或变动成本等单件经济性。',
    };
  }

  if (F <= EPS) {
    const firstUnits = F < -EPS ? 0 : 1;
    return {
      formulaVersion: FORMULA_VERSION,
      viable: true,
      unitNetRevenue: rev,
      unitVariableCost: vc,
      unitContribution,
      fixedCost: F,
      breakevenUnits: 0,
      firstProfitableUnits: firstUnits,
      salesMix: Array.isArray(salesMix) ? salesMix : null,
      warning: null,
    };
  }

  const ratio = snapNearInteger(F / unitContribution);
  const breakevenUnits = Math.ceil(ratio);
  const firstProfitableUnits = Math.floor(ratio) + 1;

  const mixBreakdown = Array.isArray(salesMix)
    ? salesMix.map((entry) => ({
        ...entry,
        breakevenUnits: Number((breakevenUnits * entry.mixShare).toFixed(2)),
        firstProfitableUnits: Number((firstProfitableUnits * entry.mixShare).toFixed(2)),
      }))
    : null;

  return {
    formulaVersion: FORMULA_VERSION,
    viable: true,
    unitNetRevenue: rev,
    unitVariableCost: vc,
    unitContribution,
    fixedCost: F,
    breakevenUnits,
    firstProfitableUnits,
    salesMix: mixBreakdown,
    warning: null,
  };
}

/**
 * Multi-SKU portfolio breakeven calculation with explicit sales mix.
 */
export function calculatePortfolioBreakeven({ items = [], fixedCost = 0 } = {}) {
  const validItems = items
    .map((item) => {
      const weightBase = toFiniteNumber(
        item.weight !== undefined ? item.weight : item.units,
        0,
      );
      return {
        sid: item.sid || '',
        sku: item.sku || 'UNKNOWN',
        name: item.name || item.sku || 'UNKNOWN',
        currency: item.currency || '',
        weightBase: Math.max(0, weightBase),
        unitNetRevenue: toFiniteNumber(item.unitNetRevenue, 0),
        unitVariableCost: toFiniteNumber(item.unitVariableCost, 0),
      };
    })
    .filter((item) => item.weightBase > 0);

  const totalWeight = validItems.reduce((sum, item) => sum + item.weightBase, 0);

  if (totalWeight <= 0) {
    return {
      formulaVersion: FORMULA_VERSION,
      viable: false,
      unitNetRevenue: 0,
      unitVariableCost: 0,
      unitContribution: 0,
      fixedCost: toFiniteNumber(fixedCost, 0),
      breakevenUnits: null,
      firstProfitableUnits: null,
      salesMix: [],
      warning: '多 SKU 场景缺少有效销量组合（总销量权重为 0），无法计算组合保本销量。',
    };
  }

  const salesMix = validItems.map((item) => ({
    sid: item.sid,
    sku: item.sku,
    name: item.name,
    currency: item.currency,
    units: item.weightBase,
    mixShare: item.weightBase / totalWeight,
    unitNetRevenue: item.unitNetRevenue,
    unitVariableCost: item.unitVariableCost,
    unitContribution: item.unitNetRevenue - item.unitVariableCost,
  }));

  const weightedRev = salesMix.reduce(
    (sum, item) => sum + item.mixShare * item.unitNetRevenue,
    0,
  );
  const weightedVc = salesMix.reduce(
    (sum, item) => sum + item.mixShare * item.unitVariableCost,
    0,
  );

  return calculateBreakevenVolume({
    unitNetRevenue: weightedRev,
    unitVariableCost: weightedVc,
    fixedCost,
    salesMix,
  });
}

function normalizeTiers(platformFeeTiers) {
  if (!Array.isArray(platformFeeTiers) || platformFeeTiers.length === 0) {
    return [];
  }
  return platformFeeTiers
    .map((tier) => ({
      upTo:
        tier.upTo === null || tier.upTo === undefined || tier.upTo === Infinity
          ? Infinity
          : toFiniteNumber(tier.upTo, Infinity),
      rate: clamp(toFiniteNumber(tier.rate, 0), 0, 0.999),
    }))
    .sort((a, b) => a.upTo - b.upTo);
}

/**
 * Compute price-based platform fee for a single unit given effective selling price.
 * Supports flat rate, marginal progressive tiers, and whole-price bracket tiers.
 */
export function calculatePlatformFee(
  effectivePrice,
  {
    platformFeeRate = 0,
    platformFeeTiers = [],
    tierMode = 'marginal',
    minPlatformFee = 0,
  } = {},
) {
  const price = Math.max(0, toFiniteNumber(effectivePrice, 0));
  const minFee = Math.max(0, toFiniteNumber(minPlatformFee, 0));
  const tiers = normalizeTiers(platformFeeTiers);

  let fee = 0;
  if (tiers.length === 0) {
    const rate = clamp(toFiniteNumber(platformFeeRate, 0), 0, 0.999);
    fee = price * rate;
  } else if (tierMode === 'bracket') {
    const matched = tiers.find((t) => price <= t.upTo) || tiers[tiers.length - 1];
    fee = price * matched.rate;
  } else {
    let prev = 0;
    for (const tier of tiers) {
      if (price <= prev) break;
      const upper = Number.isFinite(tier.upTo) ? Math.min(price, tier.upTo) : price;
      const slice = Math.max(0, upper - prev);
      fee += slice * tier.rate;
      prev = upper;
    }
    if (price > prev && tiers.length > 0) {
      fee += (price - prev) * tiers[tiers.length - 1].rate;
    }
  }

  return price > 0 ? Math.max(fee, minFee) : 0;
}

/**
 * Evaluate full period profit & unit economics at a given list selling price.
 */
export function evaluatePriceModel({
  price = 0,
  quantity = 0,
  fixedCost = 0,
  unitVariableCost = 0,
  discountRate = 0,
  returnRate = 0,
  returnHandlingCost = 0,
  platformFeeRate = 0,
  platformFeeTiers = [],
  tierMode = 'marginal',
  minPlatformFee = 0,
  platformFeeRefundRate = 0,
} = {}) {
  const P = Math.max(0, toFiniteNumber(price, 0));
  const Q = Math.max(0, toFiniteNumber(quantity, 0));
  const F = toFiniteNumber(fixedCost, 0);
  const baseVc = toFiniteNumber(unitVariableCost, 0);
  const disc = clamp(toFiniteNumber(discountRate, 0), 0, 0.999);
  const ret = clamp(toFiniteNumber(returnRate, 0), 0, 0.999);
  const retCost = Math.max(0, toFiniteNumber(returnHandlingCost, 0));
  const feeRefundRate = clamp(toFiniteNumber(platformFeeRefundRate, 0), 0, 1);

  const effectivePrice = P * (1 - disc);
  const unitNetRevenue = effectivePrice * (1 - ret);
  const rawPlatformFee = calculatePlatformFee(effectivePrice, {
    platformFeeRate,
    platformFeeTiers,
    tierMode,
    minPlatformFee,
  });
  const unitPlatformFee = rawPlatformFee * (1 - ret * feeRefundRate);
  const unitReturnCost = ret * retCost;
  const totalUnitVariableCost = baseVc + unitPlatformFee + unitReturnCost;
  const unitContribution = unitNetRevenue - totalUnitVariableCost;

  const grossSales = Q * effectivePrice;
  const netSales = Q * unitNetRevenue;
  const totalVariableCost = Q * totalUnitVariableCost;
  const totalCost = totalVariableCost + F;
  const contributionProfit = Q * unitContribution;
  const profit = contributionProfit - F;

  return {
    price: P,
    effectivePrice,
    quantity: Q,
    unitNetRevenue,
    unitPlatformFee,
    unitReturnCost,
    unitBaseVariableCost: baseVc,
    unitVariableCost: totalUnitVariableCost,
    unitContribution,
    grossSales,
    netSales,
    totalVariableCost,
    fixedCost: F,
    totalCost,
    contributionProfit,
    profit,
  };
}

function getTopFeeRate({ platformFeeRate = 0, platformFeeTiers = [] }) {
  const tiers = normalizeTiers(platformFeeTiers);
  if (tiers.length === 0) return clamp(toFiniteNumber(platformFeeRate, 0), 0, 0.999);
  return tiers[tiers.length - 1].rate;
}

/**
 * Find breakeven list selling price (profit = 0) and first profitable price
 * rounded up to minimal currency unit (e.g. 0.01) for fixed quantity Q > 0.
 */
export function calculateBreakevenPrice(params = {}) {
  const Q = toFiniteNumber(params.quantity, 0);
  const step = toFiniteNumber(params.minCurrencyUnit, 0.01);
  const safeStep = step > 0 ? step : 0.01;
  const disc = clamp(toFiniteNumber(params.discountRate, 0), 0, 0.999);
  const ret = clamp(toFiniteNumber(params.returnRate, 0), 0, 0.999);
  const feeRefundRate = clamp(toFiniteNumber(params.platformFeeRefundRate, 0), 0, 1);

  if (Q <= 0) {
    return {
      formulaVersion: FORMULA_VERSION,
      viable: false,
      quantity: Q,
      minCurrencyUnit: safeStep,
      breakevenPrice: null,
      firstProfitablePrice: null,
      profitAtBreakeven: null,
      profitAtFirstProfitable: null,
      warning: '预计销量 Q 必须大于 0 才能求解保本售价。',
    };
  }

  const evalAt = (p) => evaluatePriceModel({ ...params, price: p });
  const tiers = normalizeTiers(params.platformFeeTiers);
  const isBracket = tiers.length > 0 && params.tierMode === 'bracket';

  let breakevenPrice = null;

  if (isBracket) {
    // Solve piecewise on each bracket interval so fee jumps are handled accurately.
    const factor = 1 - disc;
    let prevEff = 0;
    for (const tier of tiers) {
      const upperEff = Number.isFinite(tier.upTo) ? tier.upTo : 1e9;
      const pLow = prevEff === 0 ? 0 : prevEff / factor + 1e-9;
      const pHigh = Number.isFinite(tier.upTo) ? upperEff / factor : 1e9;
      const netSlopePerDollar =
        factor * ((1 - ret) - tier.rate * (1 - ret * feeRefundRate));

      const lowEval = evalAt(pLow);
      if (lowEval.profit >= -EPS) {
        breakevenPrice = prevEff === 0 ? 0 : prevEff / factor;
        break;
      }

      if (netSlopePerDollar > EPS) {
        const highEval = evalAt(pHigh);
        if (highEval.profit >= -EPS) {
          let lo = pLow;
          let hi = pHigh;
          for (let i = 0; i < 100; i += 1) {
            const mid = (lo + hi) / 2;
            if (evalAt(mid).profit >= 0) hi = mid;
            else lo = mid;
          }
          breakevenPrice = hi;
          break;
        }
      }
      prevEff = upperEff;
    }
  } else {
    const topRate = getTopFeeRate(params);
    const asymptoticSlope =
      (1 - disc) * ((1 - ret) - topRate * (1 - ret * feeRefundRate));
    const atZero = evalAt(0);

    if (atZero.profit >= -EPS) {
      breakevenPrice = 0;
    } else if (asymptoticSlope <= EPS) {
      return {
        formulaVersion: FORMULA_VERSION,
        viable: false,
        quantity: Q,
        minCurrencyUnit: safeStep,
        breakevenPrice: null,
        firstProfitablePrice: null,
        profitAtBreakeven: null,
        profitAtFirstProfitable: null,
        warning:
          '当前折扣、退货率与按售价计取的平台费率合计导致提价无法产生正向边际收益，无法通过提价实现保本。',
      };
    } else {
      let lo = 0;
      let hi = Math.max(10, toFiniteNumber(params.price, 100));
      let guard = 0;
      while (evalAt(hi).profit < 0 && guard < 80) {
        lo = hi;
        hi *= 2;
        guard += 1;
      }
      if (evalAt(hi).profit >= 0) {
        for (let i = 0; i < 100; i += 1) {
          const mid = (lo + hi) / 2;
          if (evalAt(mid).profit >= 0) hi = mid;
          else lo = mid;
        }
        breakevenPrice = hi;
      }
    }
  }

  if (breakevenPrice === null || !Number.isFinite(breakevenPrice)) {
    return {
      formulaVersion: FORMULA_VERSION,
      viable: false,
      quantity: Q,
      minCurrencyUnit: safeStep,
      breakevenPrice: null,
      firstProfitablePrice: null,
      profitAtBreakeven: null,
      profitAtFirstProfitable: null,
      warning: '在当前费率与退货模型下无可行保本售价，请检查退货率、折扣与平台费率设置。',
    };
  }

  // Snap near-exact step multiples to remove IEEE-754 noise.
  const scaled = snapNearInteger(breakevenPrice / safeStep, 1e-7);
  const cleanBe =
    Math.abs(scaled - Math.round(scaled)) <= 1e-7
      ? roundToStep(Math.round(scaled) * safeStep, safeStep)
      : Number(breakevenPrice.toFixed(Math.max(stepDecimals(safeStep) + 4, 6)));

  // First price on minimal currency grid that achieves strictly positive profit (> 0).
  let candidate = roundToStep(Math.ceil(scaled - 1e-9) * safeStep, safeStep);
  if (candidate < 0) candidate = 0;
  let candidateEval = evalAt(candidate);

  let stepGuard = 0;
  while (candidateEval.profit <= 1e-9 && stepGuard < 50000) {
    candidate = roundToStep(candidate + safeStep, safeStep);
    candidateEval = evalAt(candidate);
    stepGuard += 1;
  }

  const beEval = evalAt(cleanBe);
  const profitableFound = candidateEval.profit > 1e-9;

  return {
    formulaVersion: FORMULA_VERSION,
    viable: true,
    quantity: Q,
    minCurrencyUnit: safeStep,
    breakevenPrice: cleanBe,
    firstProfitablePrice: profitableFound ? candidate : null,
    profitAtBreakeven: roundMoney(beEval.profit, 4),
    profitAtFirstProfitable: profitableFound ? roundMoney(candidateEval.profit, 4) : null,
    warning: profitableFound
      ? null
      : '已找到理论保本点，但在阶梯费率约束下暂未在搜索范围内找到严格正盈利价位。',
  };
}

/**
 * Generate data points for the 2D breakeven curve (Revenue, Total Cost, Profit vs Units).
 */
export function generateBreakevenCurve(params = {}, pointsCount = 24) {
  const evalAtOne = evaluatePriceModel({ ...params, quantity: 1 });
  const vol = calculateBreakevenVolume({
    unitNetRevenue: evalAtOne.unitNetRevenue,
    unitVariableCost: evalAtOne.unitVariableCost,
    fixedCost: params.fixedCost,
  });

  const plannedQ = Math.max(0, toFiniteNumber(params.quantity, 0));
  const maxAnchor = Math.max(
    plannedQ * 1.6,
    vol.viable && vol.breakevenUnits ? vol.breakevenUnits * 1.8 : 0,
    20,
  );
  const maxUnits = Math.ceil(maxAnchor);
  const steps = Math.max(6, pointsCount);
  const points = [];

  for (let i = 0; i <= steps; i += 1) {
    const units = Math.round((maxUnits * i) / steps);
    const evaluated = evaluatePriceModel({ ...params, quantity: units });
    points.push({
      units,
      revenue: roundMoney(evaluated.netSales, 2),
      totalCost: roundMoney(evaluated.totalCost, 2),
      fixedCost: roundMoney(evaluated.fixedCost, 2),
      profit: roundMoney(evaluated.profit, 2),
    });
  }

  return {
    maxUnits,
    points,
    breakevenUnits: vol.breakevenUnits,
    firstProfitableUnits: vol.firstProfitableUnits,
    plannedUnits: plannedQ,
    viable: vol.viable,
  };
}

/**
 * Build the 3 required scenarios:
 *   1. Baseline (基准)
 *   2. Freight Increase (运费上涨)
 *   3. Return Rate Increase (退货率上升)
 */
export function buildStandardScenarios(
  baseParams = {},
  {
    freightIncreasePct = 0.15,
    returnRateIncreasePp = 0.03,
    salesMix = null,
  } = {},
) {
  const unitFreight = Math.max(0, toFiniteNumber(baseParams.unitFreight, 0));
  const baseUnitVar = toFiniteNumber(baseParams.unitVariableCost, 0);
  const baseReturnRate = clamp(toFiniteNumber(baseParams.returnRate, 0), 0, 0.99);
  const freightShockPct = Math.max(0, toFiniteNumber(freightIncreasePct, 0.15));
  const returnShockPp = Math.max(0, toFiniteNumber(returnRateIncreasePp, 0.03));

  const freightDeltaPerUnit = unitFreight * freightShockPct;
  const shockedReturnRate = clamp(baseReturnRate + returnShockPp, 0, 0.98);

  const specs = [
    {
      id: 'baseline',
      name: '基准场景',
      tag: 'Baseline',
      deltaSummary: '维持当前售价、费率、运费与退货率',
      assumptions: [
        `售价 ${roundMoney(toFiniteNumber(baseParams.price, 0), 2)}，折扣 ${(clamp(toFiniteNumber(baseParams.discountRate, 0), 0, 1) * 100).toFixed(1)}%`,
        `退货率 ${(baseReturnRate * 100).toFixed(1)}%，单件运费 ${roundMoney(unitFreight, 2)}`,
        `期间固定成本 ${roundMoney(toFiniteNumber(baseParams.fixedCost, 0), 2)}，预计销量 ${toFiniteNumber(baseParams.quantity, 0)} 件`,
      ],
      params: { ...baseParams },
    },
    {
      id: 'freightUp',
      name: '运费上涨场景',
      tag: `运费 +${(freightShockPct * 100).toFixed(1)}%`,
      deltaSummary: `单件物流运费上涨 +${(freightShockPct * 100).toFixed(1)}%（+${roundMoney(freightDeltaPerUnit, 2)}/件）`,
      assumptions: [
        `单件物流运费由 ${roundMoney(unitFreight, 2)} 上涨至 ${roundMoney(unitFreight + freightDeltaPerUnit, 2)}（+${(freightShockPct * 100).toFixed(1)}%）`,
        `单件基础变动成本增加 ${roundMoney(freightDeltaPerUnit, 2)}`,
        '售价、退货率、平台费率与期间固定成本保持不变',
      ],
      params: {
        ...baseParams,
        unitFreight: unitFreight + freightDeltaPerUnit,
        unitVariableCost: baseUnitVar + freightDeltaPerUnit,
      },
    },
    {
      id: 'returnUp',
      name: '退货率上升场景',
      tag: `退货 +${(returnShockPp * 100).toFixed(1)}pp`,
      deltaSummary: `退货率上升 +${(returnShockPp * 100).toFixed(1)} 个百分点（${(baseReturnRate * 100).toFixed(1)}% → ${(shockedReturnRate * 100).toFixed(1)}%）`,
      assumptions: [
        `退货率由 ${(baseReturnRate * 100).toFixed(1)}% 上升至 ${(shockedReturnRate * 100).toFixed(1)}%（+${(returnShockPp * 100).toFixed(1)} pp）`,
        `单件退货处理成本 ${roundMoney(toFiniteNumber(baseParams.returnHandlingCost, 0), 2)} 随退货率线性计入`,
        '售价、运费、平台费率与期间固定成本保持不变',
      ],
      params: {
        ...baseParams,
        returnRate: shockedReturnRate,
      },
    },
  ];

  const evaluated = specs.map((spec) => {
    const atCurrent = evaluatePriceModel(spec.params);
    const volume = calculateBreakevenVolume({
      unitNetRevenue: atCurrent.unitNetRevenue,
      unitVariableCost: atCurrent.unitVariableCost,
      fixedCost: spec.params.fixedCost,
      salesMix,
    });
    const pricing = calculateBreakevenPrice(spec.params);
    const curve = generateBreakevenCurve(spec.params);
    return {
      id: spec.id,
      name: spec.name,
      tag: spec.tag,
      deltaSummary: spec.deltaSummary,
      assumptions: spec.assumptions,
      params: spec.params,
      atCurrent,
      volume,
      pricing,
      curve,
    };
  });

  const base = evaluated[0];
  return evaluated.map((item) => ({
    ...item,
    deltaVsBaseline: {
      profit: roundMoney(item.atCurrent.profit - base.atCurrent.profit, 2),
      unitContribution: roundMoney(
        item.atCurrent.unitContribution - base.atCurrent.unitContribution,
        4,
      ),
      breakevenUnits:
        item.volume.breakevenUnits !== null && base.volume.breakevenUnits !== null
          ? item.volume.breakevenUnits - base.volume.breakevenUnits
          : null,
      breakevenPrice:
        item.pricing.breakevenPrice !== null && base.pricing.breakevenPrice !== null
          ? roundMoney(item.pricing.breakevenPrice - base.pricing.breakevenPrice, 4)
          : null,
    },
  }));
}

/**
 * Derive default scenario inputs from a single-currency ledger summary + lines.
 */
export function deriveScenarioParamsFromSummary(summary, lines = [], options = {}) {
  const units = toFiniteNumber(summary?.units, 0);
  const sales = toFiniteNumber(summary?.sales, 0);
  const netSales = toFiniteNumber(summary?.netSales, 0);
  const costs = summary?.costs || {};
  const returnUnits = toFiniteNumber(summary?.returnUnits, 0);
  const returnRate = clamp(
    summary?.returnRate !== undefined && summary?.returnRate !== null
      ? toFiniteNumber(summary.returnRate, 0)
      : sales > 0
        ? Math.max(0, (sales - netSales) / sales)
        : 0,
    0,
    0.99,
  );

  const grossUnitPrice = units > 0 ? sales / units : 0;
  const unitPurchase = units > 0 ? toFiniteNumber(costs.purchase, 0) / units : 0;
  const unitFreight = units > 0 ? toFiniteNumber(costs.freight, 0) / units : 0;
  const platformFeeRate =
    sales > 0 ? clamp(toFiniteNumber(costs.platform, 0) / sales, 0, 0.9) : 0;
  const returnHandlingCost =
    returnUnits > 0
      ? Math.max(0, toFiniteNumber(costs.returns, 0) / returnUnits)
      : units > 0 && returnRate > 0
        ? Math.max(0, toFiniteNumber(costs.returns, 0) / (units * returnRate))
        : 0;

  // Period fixed costs: storage + agedStorage + ads + other
  const fixedCost =
    toFiniteNumber(costs.storage, 0) +
    toFiniteNumber(costs.agedStorage, 0) +
    toFiniteNumber(costs.ads, 0) +
    toFiniteNumber(costs.other, 0);

  // Build explicit sales mix when multiple SKUs are present
  const skuMap = new Map();
  for (const line of lines) {
    if (!line || !line.sku || (line.sku === '__UNALLOCATED__' || line.sku === '待分摊') || line.unallocated) continue;
    const key = `${line.sid || ''}::${line.sku}`;
    const prev = skuMap.get(key) || {
      sid: line.sid || '',
      sku: line.sku,
      name: line.productName || line.sku,
      currency: line.currency || '',
      units: 0,
      netSales: 0,
      varCost: 0,
    };
    const lUnits = toFiniteNumber(line.units, 0);
    const lNet = toFiniteNumber(line.sales, 0) - toFiniteNumber(line.refund, 0);
    const lVar =
      toFiniteNumber(line.purchase, 0) +
      toFiniteNumber(line.freight, 0) +
      toFiniteNumber(line.platform, 0) +
      toFiniteNumber(line.returns, 0);
    prev.units += lUnits;
    prev.netSales += lNet;
    prev.varCost += lVar;
    skuMap.set(key, prev);
  }

  const mixItems = [...skuMap.values()].filter((x) => x.units > 0);
  const totalMixUnits = mixItems.reduce((s, x) => s + x.units, 0);
  const salesMix =
    mixItems.length > 1 && totalMixUnits > 0
      ? mixItems.map((x) => ({
          sid: x.sid,
          sku: x.sku,
          name: x.name,
          currency: x.currency,
          units: x.units,
          mixShare: x.units / totalMixUnits,
          unitNetRevenue: x.netSales / x.units,
          unitVariableCost: x.varCost / x.units,
        }))
      : null;

  return {
    price: roundMoney(grossUnitPrice, 4) || 0,
    quantity: units,
    fixedCost: roundMoney(fixedCost, 2) || 0,
    unitPurchase: roundMoney(unitPurchase, 4) || 0,
    unitFreight: roundMoney(unitFreight, 4) || 0,
    unitVariableCost: roundMoney(unitPurchase + unitFreight, 4) || 0,
    discountRate: clamp(toFiniteNumber(options.discountRate, 0), 0, 0.99),
    returnRate,
    returnHandlingCost: roundMoney(returnHandlingCost, 4) || 0,
    platformFeeRate,
    platformFeeTiers: Array.isArray(options.platformFeeTiers) ? options.platformFeeTiers : [],
    tierMode: options.tierMode || 'marginal',
    minCurrencyUnit: toFiniteNumber(options.minCurrencyUnit, lines[0]?.currency === 'JPY' ? 1 : 0.01),
    salesMix,
  };
}
