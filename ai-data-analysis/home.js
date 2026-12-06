import {initScreen} from './home-screen.js';

function instrumentArt(kind) {
  const box=(x,y,w,h)=>`<g transform="translate(${x} ${y})"><path class="face-top" d="M0 0l${w} ${-w/2} ${w} ${w/2} -${w} ${w/2}z"/><path class="face-front" d="M0 0l${w} ${w/2}v${h}L0 ${h}z"/><path class="face-side" d="M${w} ${w/2}l${w} ${-w/2}v${h}l-${w} ${w/2}z"/></g>`;
  const ring=(x,y,r,h)=>`<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${h}"/>`;
  const illustrations={
    ads:`<g transform="rotate(-24 96 57)">${[37,27,16,5].map(r=>ring(96,57,r,r*.85)).join('')}<path class="beam" d="M96 57l48-19m-5-5 7 4-3 8"/></g>`,
    orders:`<path class="beam" d="M95 23v65m-23 5 23-5 24 5M53 42l77-16"/><path d="m53 42-16 25h32zm77-16-16 25h32z"/><path class="face-top" d="M37 67q16 21 32 0zm77-16q16 21 32 0z"/>`,
    products:`<path class="face-top" d="M70 67q14-41 57-48-3 37-44 62z"/><path d="m73 55-17 4-8 15 21-4m30 1-2 16-16 11 2-18"/>${ring(103,44,6,6)}<path class="beam" d="m67 78-18 14m24-9-10 13"/>`,
    logistics:`${box(80,38,21,23)}<path d="m45 67 25 14 36-16 35 8"/><circle cx="45" cy="67" r="4"/><circle cx="141" cy="73" r="4"/><path class="route" d="m45 67 25 14 36-16 35 8"/>`,
    warehouse:box(61,57,17,19)+box(96,56,17,19)+box(78,66,17,19)+box(78,42,17,19),
    finance:[72,66,60,54,48].map(y=>`<path class="face-front" d="M62 ${y}a34 12 0 0 0 68 0v6a34 12 0 0 1-68 0z"/>${ring(96,y,34,12)}`).join('')+'<path class="beam" d="m82 48 10 3 15-6"/>'
  };
  return `<svg viewBox="0 0 180 112" aria-hidden="true" focusable="false"><g class="platform">${ring(95,86,66,17)}${ring(95,86,55,13)}</g><g class="flight">${illustrations[kind]}</g><ellipse class="orbit" cx="95" cy="87" rx="66" ry="17"/></svg>`;
}

function operatingPanel(stage,kind,title) {
  const illustration='<button class="metric-animation" type="button" aria-pressed="false">'+instrumentArt(kind)+'</button>';
  stage.innerHTML='<div class="metric-read"><span class="metric-label"></span><strong class="metric-number"></strong><small class="metric-context"></small></div>'+illustration+'<div class="metric-controls"><button type="button" aria-label="上一个指标">‹</button><span></span><button type="button" aria-label="下一个指标">›</button></div>';
  const get=s=>stage.querySelector(s);
  const buttons=stage.querySelectorAll('.metric-controls button');
  const animationButton=get('.metric-animation');
  animationButton.setAttribute('aria-label',title+'动画');
  function setAnimationPlaying(playing){
    animationButton.setAttribute('aria-pressed',String(playing));
    animationButton.title=(playing?'暂停':'播放')+title+'动画';
  }
  animationButton.addEventListener('click',()=>setAnimationPlaying(animationButton.getAttribute('aria-pressed')!=='true'));
  let items=[],index=0;
  function draw(){
    const [label,value,context]=items[index]||['数据待补','—','请查看模块明细'];
    get('.metric-label').textContent=label;get('.metric-number').textContent=value;
    get('.metric-context').textContent=context;get('.metric-controls span').textContent=items.length?(index+1)+' / '+items.length:'—';
    buttons[0].disabled=buttons[1].disabled=items.length<2;
  }
  function step(dir){if(items.length>1){index=(index+dir+items.length)%items.length;draw();}}
  buttons[0].onclick=()=>step(-1);buttons[1].onclick=()=>step(1);
  return {
    advance(){step(1);},
    setAnimationPlaying,
    setItems(next,reset=false){
      const current=items[index];
      const matching=reset||!current?-1:next.findIndex(([label,,context])=>label===current[0]&&context===current[2]);
      items=next;index=Math.max(0,matching);draw();
    }
  };
}

function bindHomePlayback(atlas,panels) {
  const shell=document.querySelector('.page-shell');
  let timer=null;
  function setPlaying(playing){
    clearInterval(timer);
    timer=playing?setInterval(()=>{
      if(document.hidden)return;
      atlas.advance();
      for(const panel of panels)panel.advance();
    },5800):null;
    shell.dataset.homePlaying=String(playing);
    for(const panel of panels)panel.setAnimationPlaying(playing);
    atlas.setPlaying(playing);
  }
  window.addEventListener('dashboardplaybackchange',event=>setPlaying(event.detail));
  setPlaying(window.dashboardPlayback?.playing ?? false);
}


const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND']);
const MISSING_CURRENCY = '__MISSING__';
const DASH = '—';

function toFiniteNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function cleanFloat(value) {
  return Math.round(value * 1e6) / 1e6;
}

function normalizeCurrency(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return code || null;
}

function currencyKey(code) {
  return code || MISSING_CURRENCY;
}

function currencyLabel(key) {
  return key === MISSING_CURRENCY ? '未标币种' : key;
}

function formatAmount(value, currencyCode) {
  if (value === null || !Number.isFinite(value)) return DASH;
  const digits = currencyCode && ZERO_DECIMAL_CURRENCIES.has(currencyCode) ? 0 : 2;
  const rounded = Object.is(Number(value.toFixed(digits)), -0) ? 0 : value;
  const formatted = rounded.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
  return currencyCode && currencyCode !== MISSING_CURRENCY
    ? `${currencyCode} ${formatted}`
    : formatted;
}

function formatSignedAmount(value, currencyCode) {
  if (value === null || !Number.isFinite(value)) return DASH;
  const digits = currencyCode && ZERO_DECIMAL_CURRENCIES.has(currencyCode) ? 0 : 2;
  const abs = Math.abs(value);
  const fixedAbs = Number(abs.toFixed(digits));
  const sign = fixedAbs === 0 ? '' : value > 0 ? '+' : '-';
  const formatted = fixedAbs.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
  return currencyCode && currencyCode !== MISSING_CURRENCY
    ? `${currencyCode} ${sign}${formatted}`
    : `${sign}${formatted}`;
}

function formatPercent(ratio) {
  if (ratio === null || !Number.isFinite(ratio)) return DASH;
  const pct = ratio * 100;
  const normalized = Object.is(Number(pct.toFixed(1)), -0) ? 0 : pct;
  return `${normalized.toFixed(1)}%`;
}

function sortCurrencyKeys(keys) {
  return [...keys].sort((a, b) => {
    if (a === MISSING_CURRENCY) return 1;
    if (b === MISSING_CURRENCY) return -1;
    return a.localeCompare(b, 'en');
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildShopList(data) {
  const map = new Map();
  const shops = Array.isArray(data.shops) ? data.shops : [];
  for (const shop of shops) {
    if (shop && shop.sid != null && String(shop.sid).trim() !== '') {
      const sid = String(shop.sid);
      map.set(sid, {
        sid,
        name: shop.name || sid,
        site: shop.site || '',
        currency: normalizeCurrency(shop.currency)
      });
    }
  }
  const products = Array.isArray(data.products) ? data.products : [];
  for (const product of products) {
    if (product && product.sid != null && !map.has(String(product.sid))) {
      const sid = String(product.sid);
      map.set(sid, {
        sid,
        name: `店铺 ${sid}`,
        site: product.site || '',
        currency: normalizeCurrency(product.currency)
      });
    }
  }
  const rows = Array.isArray(data.rows) ? data.rows : [];
  for (const row of rows) {
    if (row && row.sid != null && !map.has(String(row.sid))) {
      const sid = String(row.sid);
      map.set(sid, {
        sid,
        name: `店铺 ${sid}`,
        site: '',
        currency: normalizeCurrency(row.orderCurrency)
      });
    }
  }
  return [...map.values()];
}

function summarizeAds(data, selectedSid, shopBySid) {
  const products = Array.isArray(data.products) ? data.products : [];
  const performance = Array.isArray(data.performance) ? data.performance : [];
  const productById = new Map();
  for (const p of products) {
    if (p && p.id != null) productById.set(String(p.id), p);
  }

  const groups = new Map();
  let matchedRecords = 0;

  for (const record of performance) {
    if (!record || typeof record !== 'object') continue;
    const product = record.linkId != null ? productById.get(String(record.linkId)) : null;
    const sid = record.sid != null
      ? String(record.sid)
      : (product && product.sid != null ? String(product.sid) : null);
    if (selectedSid !== 'all' && sid !== selectedSid) continue;

    matchedRecords += 1;
    const currency = normalizeCurrency(record.currency)
      || (product ? normalizeCurrency(product.currency) : null)
      || (sid && shopBySid.get(sid) ? shopBySid.get(sid).currency : null);
    const key = currencyKey(currency);
    if (!groups.has(key)) {
      groups.set(key, {
        currencyKey: key,
        currency,
        spendSum: 0,
        spendValid: 0,
        spendMissing: 0,
        adSalesSum: 0,
        adSalesValid: 0,
        adSalesMissing: 0,
        records: 0
      });
    }
    const bucket = groups.get(key);
    bucket.records += 1;

    const spend = toFiniteNumber(record.adSpend);
    if (spend === null) {
      bucket.spendMissing += 1;
    } else {
      bucket.spendSum = cleanFloat(bucket.spendSum + spend);
      bucket.spendValid += 1;
    }

    const adSales = toFiniteNumber(record.adSales);
    if (adSales === null) {
      bucket.adSalesMissing += 1;
    } else {
      bucket.adSalesSum = cleanFloat(bucket.adSalesSum + adSales);
      bucket.adSalesValid += 1;
    }
  }

  const items = sortCurrencyKeys(groups.keys()).map(key => {
    const g = groups.get(key);
    const spend = g.currency && !g.spendMissing && g.spendValid > 0 ? g.spendSum : null;
    const adSales = g.currency && !g.adSalesMissing && g.adSalesValid > 0 ? g.adSalesSum : null;
    let acos = null;
    let acosNote = '';
    if (spend === null || adSales === null) {
      acosNote = '花费或归因销售额缺失';
    } else if (adSales === 0) {
      acosNote = spend > 0 ? '有花费但归因销售额为 0' : '花费与归因销售额均为 0';
    } else {
      acos = spend / adSales;
    }
    return {
      ...g,
      spend,
      adSales,
      acos,
      acosNote
    };
  });

  return { items, matchedRecords };
}

function summarizeOrders(data, selectedSid) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const fees = data.fees && typeof data.fees === 'object' ? data.fees : {};
  const orderMap = new Map();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const sid = row.sid != null ? String(row.sid) : '';
    if (selectedSid !== 'all' && sid !== selectedSid) continue;
    const orderId = row.orderId != null ? String(row.orderId) : '';
    const key = `${sid}:${orderId}`;

    if (!orderMap.has(key)) {
      orderMap.set(key, {
        key,
        sid,
        orderId,
        currency: null,
        mixedCurrency: false,
        profitSum: 0,
        profitMissing: false,
        rowCount: 0
      });
    }
    const order = orderMap.get(key);
    order.rowCount += 1;

    const rowCurrency = normalizeCurrency(row.orderCurrency);
    if (rowCurrency) {
      if (order.currency && order.currency !== rowCurrency) {
        order.mixedCurrency = true;
      } else {
        order.currency = rowCurrency;
      }
    }

    if(!rowCurrency)order.mixedCurrency=true;
    const profit = toFiniteNumber(row.profit);
    if (profit === null) {
      order.profitMissing = true;
    } else {
      order.profitSum = cleanFloat(order.profitSum + profit);
    }
  }

  const groups = new Map();

  for (const order of orderMap.values()) {
    const currency = order.mixedCurrency ? null : order.currency;
    const key = currencyKey(currency);
    if (!groups.has(key)) {
      groups.set(key, {
        currencyKey: key,
        currency,
        orderCount: 0,
        validProfitOrders: 0,
        missingProfitOrders: 0,
        profitTotal: 0,
        lossOrders: 0,
        feeTotal: 0,
        feeOrders: 0,
        crossCurrencyFeeOrders: 0
      });
    }
    const bucket = groups.get(key);
    bucket.orderCount += 1;

    let serviceFee = 0;
    let feeKnown=true;
    if (Object.prototype.hasOwnProperty.call(fees, order.key)) {
      const feeEntry = fees[order.key];
      const feeAmount = feeEntry ? toFiniteNumber(feeEntry.amount) : null;
      const feeCurrency = feeEntry ? normalizeCurrency(feeEntry.currency) : null;
      if (feeAmount !== null) {
        if (currency && feeCurrency === currency) {
          serviceFee = feeAmount;
          bucket.feeTotal = cleanFloat(bucket.feeTotal + feeAmount);
          bucket.feeOrders += 1;
        } else {
          feeKnown=false;
          bucket.crossCurrencyFeeOrders += 1;
        }
      }else feeKnown=false;
    }

    if (order.profitMissing || !currency || !feeKnown) {
      bucket.missingProfitOrders += 1;
    } else {
      const net = cleanFloat(order.profitSum - serviceFee);
      bucket.validProfitOrders += 1;
      bucket.profitTotal = cleanFloat(bucket.profitTotal + net);
      if (net < 0) {
        bucket.lossOrders += 1;
      }
    }
  }

  const items = sortCurrencyKeys(groups.keys()).map(key => {
    const g = groups.get(key);
    return {
      ...g,
      provisionalProfit: !g.missingProfitOrders && g.validProfitOrders > 0 ? g.profitTotal : null,
      lossOrderCount: !g.missingProfitOrders && g.validProfitOrders > 0 ? g.lossOrders : null
    };
  });

  return { items, totalOrders: orderMap.size };
}

function summarizeProducts(data, selectedSid) {
  const products = Array.isArray(data.products) ? data.products : [];
  const hasPerformanceArray = Array.isArray(data.performance);
  const performance = hasPerformanceArray ? data.performance : [];

  const filtered = products.filter(p => {
    if (!p || typeof p !== 'object') return false;
    if (selectedSid === 'all') return true;
    return p.sid != null && String(p.sid) === selectedSid;
  });

  const perfByLink = new Map();
  for (const record of performance) {
    if (!record || record.linkId == null) continue;
    const id = String(record.linkId);
    if (!perfByLink.has(id)) perfByLink.set(id, []);
    perfByLink.get(id).push(record);
  }

  let withSalesCount = 0;
  let zeroSalesCount = 0;
  let missingCount = 0;
  const zeroProducts = [];

  for (const product of filtered) {
    const id = product.id != null ? String(product.id) : '';
    const records = perfByLink.get(id) || [];
    if (!hasPerformanceArray || records.length === 0) {
      missingCount += 1;
      continue;
    }

    let unitsSum = 0;
    let unitsValid = 0;
    for(const rec of records){
      const units=toFiniteNumber(rec.units);
      if(units!==null && units>=0){unitsSum+=units;unitsValid++;}
    }
    if(unitsSum>0){
      withSalesCount++;
    }else if(unitsValid!==records.length){
      missingCount++;
    }else{
      zeroSalesCount += 1;
      zeroProducts.push({
        name: product.name || product.sku || product.asin || id,
        sku: product.sku || '',
        asin: product.asin || '',
        site: product.site || ''
      });
    }
  }

  const totalCount = filtered.length;
  const knownCount = withSalesCount + zeroSalesCount;

  return {
    totalCount,
    withSalesCount: knownCount > 0 ? withSalesCount : null,
    zeroSalesCount: knownCount > 0 ? zeroSalesCount : null,
    missingCount,
    zeroProducts
  };
}

function renderEmptyState(container, title, detail) {
  const box = el('div', 'empty-state');
  box.append(el('strong', '', title), el('span', '', detail));
  container.append(box);
}

function renderAdsCard(summary, bodyEl, hintEl) {
  bodyEl.replaceChildren();
  if (summary.items.length === 0) {
    renderEmptyState(bodyEl, DASH, '当前筛选范围内暂无广告绩效数据');
    hintEl.textContent = '0 条绩效记录';
    return;
  }

  const list = el('div', 'currency-list');
  const compact = summary.items.length > 1;

  for (const item of summary.items) {
    const block = el('div', 'currency-block');
    const top = el('div', 'currency-top');

    const badge = el(
      'span',
      `currency-badge${item.currencyKey === MISSING_CURRENCY ? ' is-missing' : ''}`,
      currencyLabel(item.currencyKey)
    );

    let tone = 'tone-cyan';
    if (item.acos === null) tone = 'tone-missing';


    const hero = el(
      'div',
      `hero-metric${compact ? ' is-compact' : ''} ${tone}`,
      formatPercent(item.acos)
    );
    top.append(hero, badge);
    block.append(top);

    if (item.acosNote) {
      block.append(el('div', 'hero-caption', item.acosNote));
    }

    const subs = el('div', 'sub-metrics');

    const spendBox = el('div', 'sub-item');
    spendBox.append(
      el('span', 'sub-label', '广告花费'),
      el(
        'span',
        `sub-value${item.spend === null ? ' tone-missing' : ''}`,
        formatAmount(item.spend, item.currency)
      )
    );

    const salesBox = el('div', 'sub-item');
    salesBox.append(
      el('span', 'sub-label', '归因销售额'),
      el(
        'span',
        `sub-value${item.adSales === null ? ' tone-missing' : ''}`,
        formatAmount(item.adSales, item.currency)
      )
    );

    subs.append(spendBox, salesBox);
    block.append(subs);

    const notes = [];
    if (item.spendMissing > 0) notes.push(`含 ${item.spendMissing} 条缺花费`);
    if (item.adSalesMissing > 0) notes.push(`含 ${item.adSalesMissing} 条缺归因销售`);
    if (notes.length > 0) {
      const pills = el('div', 'note-pills');
      for (const text of notes) pills.append(el('span', 'note-pill', text));
      block.append(pills);
    }

    list.append(block);
  }

  bodyEl.append(list);
  hintEl.textContent = `${summary.items.length} 个币种分组 · ${summary.matchedRecords} 条记录`;
}

function renderOrdersCard(summary, bodyEl, hintEl) {
  bodyEl.replaceChildren();
  if (summary.items.length === 0) {
    renderEmptyState(bodyEl, DASH, '当前筛选范围内暂无订单数据');
    hintEl.textContent = '0 笔订单';
    return;
  }

  const list = el('div', 'currency-list');
  const compact = summary.items.length > 1;

  for (const item of summary.items) {
    const block = el('div', 'currency-block');
    const top = el('div', 'currency-top');

    const badge = el(
      'span',
      `currency-badge${item.currencyKey === MISSING_CURRENCY ? ' is-missing' : ''}`,
      currencyLabel(item.currencyKey)
    );

    let tone = 'tone-missing';
    if (item.provisionalProfit !== null) {
      tone = item.provisionalProfit < 0 ? 'tone-negative' : 'tone-positive';
    }

    const hero = el(
      'div',
      `hero-metric${compact ? ' is-compact' : ''} ${tone}`,
      formatSignedAmount(item.provisionalProfit, item.currency)
    );
    top.append(hero, badge);
    block.append(top);

    const subs = el('div', 'sub-metrics');

    const lossBox = el('div', 'sub-item');
    const lossText = item.lossOrderCount === null ? DASH : `${item.lossOrderCount} 单`;
    const lossTone = item.lossOrderCount === null
      ? ' tone-missing'
      : item.lossOrderCount > 0
        ? ' tone-negative'
        : ' tone-positive';
    lossBox.append(
      el('span', 'sub-label', '亏损单数'),
      el('span', `sub-value${lossTone}`, lossText)
    );

    const countBox = el('div', 'sub-item');
    countBox.append(
      el('span', 'sub-label', '订单总数 / 已扣服务费'),
      el(
        'span',
        'sub-value',
        item.feeOrders > 0
          ? `${item.orderCount} 单 · -${formatAmount(item.feeTotal, item.currency)}`
          : `${item.orderCount} 单`
      )
    );

    subs.append(lossBox, countBox);
    block.append(subs);

    const notes = [];
    if (item.missingProfitOrders > 0) notes.push(`含 ${item.missingProfitOrders} 单盈亏待核实`);
    if (item.crossCurrencyFeeOrders > 0) notes.push(`含 ${item.crossCurrencyFeeOrders} 单服务费币种待核对`);
    if (notes.length > 0) {
      const pills = el('div', 'note-pills');
      for (const text of notes) pills.append(el('span', 'note-pill', text));
      block.append(pills);
    }

    list.append(block);
  }

  bodyEl.append(list);
  hintEl.textContent = `${summary.items.length} 个币种分组 · 共 ${summary.totalOrders} 笔订单`;
}

function renderProductsCard(summary, bodyEl, hintEl) {
  bodyEl.replaceChildren();
  if (summary.totalCount === 0) {
    renderEmptyState(bodyEl, DASH, '当前筛选范围内暂无跟踪商品');
    hintEl.textContent = '0 款跟踪商品';
    return;
  }

  const box = el('div', 'product-summary');
  const heroRow = el('div', 'product-hero-row');

  const zeroLeft = el('div');
  let zeroTone = 'tone-missing';
  let zeroText = DASH;
  if (summary.zeroSalesCount !== null) {
    zeroText = `${summary.zeroSalesCount} 款`;
    zeroTone = summary.zeroSalesCount > 0 ? 'tone-warn' : 'tone-positive';
  }
  zeroLeft.append(
    el('div', `hero-metric ${zeroTone}`, zeroText),
    el('div', 'hero-caption', summary.zeroSalesCount === null ? '本期销量数据缺失' : '本期零销量跟踪商品')
  );

  const ratioRight = el('div', 'product-ratio');
  const withSalesText = summary.withSalesCount === null ? DASH : String(summary.withSalesCount);
  ratioRight.append(
    el('strong', '', `${withSalesText} / ${summary.totalCount}`),
    el('span', '', '有销量 / 总数')
  );

  heroRow.append(zeroLeft, ratioRight);
  box.append(heroRow);

  const subs = el('div', 'sub-metrics');
  const activeBox = el('div', 'sub-item');
  activeBox.append(
    el('span', 'sub-label', '本期有销量'),
    el(
      'span',
      `sub-value${summary.withSalesCount === null ? ' tone-missing' : ' tone-positive'}`,
      summary.withSalesCount === null ? DASH : `${summary.withSalesCount} 款`
    )
  );

  const totalBox = el('div', 'sub-item');
  totalBox.append(
    el('span', 'sub-label', '跟踪商品总数'),
    el('span', 'sub-value', `${summary.totalCount} 款`)
  );
  subs.append(activeBox, totalBox);
  box.append(subs);

  if (summary.missingCount > 0) {
    const pills = el('div', 'note-pills');
    pills.append(el('span', 'note-pill', `数据缺失 ${summary.missingCount} 款（未计为零销量）`));
    box.append(pills);
  }

  bodyEl.append(box);

  if (summary.zeroProducts.length > 0) {
    const ul = el('ul', 'zero-list');
    const maxShown = 4;
    for (const item of summary.zeroProducts.slice(0, maxShown)) {
      const li = el('li');
      li.append(
        el('span', 'zero-name', item.name),
        el('span', 'zero-meta', [item.site, item.sku || item.asin].filter(Boolean).join(' · '))
      );
      ul.append(li);
    }
    if (summary.zeroProducts.length > maxShown) {
      const more = el('li');
      more.append(
        el('span', 'zero-name', `另有 ${summary.zeroProducts.length - maxShown} 款零销量商品`),
        el('span', 'zero-meta', '见新品跟踪')
      );
      ul.append(more);
    }
    bodyEl.append(ul);
  }

  hintEl.textContent = summary.zeroSalesCount === null
    ? `共 ${summary.totalCount} 款 · 待补齐销量数据`
    : `零销量 ${summary.zeroSalesCount} 款 · 有销量 ${summary.withSalesCount} / ${summary.totalCount}`;
}

function renderHeader(data, shops) {
  const metaEl = document.getElementById('source-meta');
  const bannerEl = document.getElementById('sync-banner');
  metaEl.replaceChildren();

  const hasError = Boolean(data.error);
  const incomplete = Object.keys(data.reportCoverage?.issues || {}).join("、");
  const hasSyncWarn = Boolean(data.syncError || incomplete);
  const dot = el('span', `meta-dot${hasError ? ' is-error' : hasSyncWarn ? ' is-warn' : ''}`);
  metaEl.append(dot);

  const sourceLabel = data.dataset
    ? '共享演示模型'
    : data.mode === 'demo'
      ? '模拟领星数据'
      : `领星 ${data.transport || 'API'}`;
  const periodLabel = data.from && data.to ? `${data.from} 至 ${data.to}` : '统计周期未同步';
  const syncLabel = data.syncedAt
    ? `更新于 ${new Date(data.syncedAt).toLocaleString('zh-CN')}`
    : '尚未同步';

  metaEl.append(
    document.createTextNode(`${sourceLabel} · ${periodLabel} · ${shops.length} 个店铺 · ${syncLabel}`)
  );

  if (data.error || data.syncError || incomplete) {
    bannerEl.hidden = false;
    bannerEl.className = `sync-banner${data.error ? ' is-error' : ''}`;
    bannerEl.textContent = data.error
      ? `数据尚未就绪：${data.error}`
      : incomplete && !data.syncError ? `部分报表待更新 · ${incomplete}`
      : `上次同步异常（当前仍展示最近可用版本）：${data.syncError}`;
  } else {
    bannerEl.hidden = true;
    bannerEl.textContent = '';
  }
}

function init() {
  const raw = window.systemData;
  const data = raw && typeof raw === 'object'
    ? raw
    : { shops: [], rows: [], products: [], performance: [], fees: {}, error: '未检测到共享数据，请从系统入口访问' };

  const shops = buildShopList(data);
  const shopBySid = new Map(shops.map(s => [s.sid, s]));
  const select = document.getElementById('shop-filter');

  select.replaceChildren();
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = shops.length > 0 ? `全部店铺（${shops.length}）` : '全部店铺';
  select.append(allOpt);

  for (const shop of shops) {
    const opt = document.createElement('option');
    opt.value = shop.sid;
    opt.textContent = [shop.name, shop.site, shop.currency].filter(Boolean).join(' · ');
    select.append(opt);
  }

  renderHeader(data, shops);

  const adsBody = document.getElementById('ads-body');
  const adsHint = document.getElementById('ads-hint');
  const ordersBody = document.getElementById('orders-body');
  const ordersHint = document.getElementById('orders-hint');
  const productsBody = document.getElementById('products-body');
  const productsHint = document.getElementById('products-hint');

  const panels={};
  for(const kind of ['ads','orders','products','logistics','warehouse','finance']){
    const heading=document.getElementById(kind+'-heading');
    const stage=heading?.closest('section')?.querySelector('.metric-stage');
    if(stage)panels[kind]=operatingPanel(stage,kind,heading.textContent.trim());
  }
  function showLogistics(){
    const stats=data.logistics||{};
    panels.logistics?.setItems([['shipmentCount','货件数量','票'],['legCount','运输段','段'],['defectRecordCount','缺陷费记录','条'],['statementCount','月度对账单','张']]
      .map(([key,label,unit])=>[label,stats[key]==null?DASH:stats[key].toLocaleString('zh-CN')+' '+unit,'物流台账 · 全部店铺']));
  }
  window.addEventListener('logistics-overview-updated',showLogistics);
  let liveAds=null;
  function renderAll(reset=false) {
    const sid = select.value || 'all',scope=sid==='all'?'全部店铺':shopBySid.get(sid)?.name||sid;
    const reports=liveAds?[...liveAds.rows]:[];
    for(const [shopId,account] of Object.entries(!liveAds && data.advertisingAccounts||{})){
      if(!Array.isArray(account.facts))continue;
      const scale=10**account.minorUnits,currency=shopBySid.get(shopId)?.currency;
      if(account.totals){reports.push({sid:shopId,currency,...account.totals});continue;}
      for(const fact of account.facts)reports.push({sid:shopId,currency,adSpend:Number.isSafeInteger(fact.spend)?fact.spend/scale:null,adSales:Number.isSafeInteger(fact.sales)?fact.sales/scale:null});
      if(!account.facts.length)reports.push({sid:shopId,currency,adSpend:0,adSales:0});
    }
    const adsSource=data.mode==='live' && (liveAds||data.advertisingAccounts)?{...data,performance:reports}:data;
    const a=summarizeAds(adsSource,sid,shopBySid);
    a.items.sort((x,y)=>Number(y.acos!=null)-Number(x.acos!=null));
    const o=summarizeOrders(data.orderMonitorEnabled?{...data,rows:data.serviceOrderRows||[]}:data,sid);
    const p=summarizeProducts(data,sid);
    const adEntry=document.querySelector('#module-ads .module-link');
    if(adEntry){
      const params=new URLSearchParams({basis:'product',start:liveAds?.from||data.from,end:liveAds?.to||data.to});
      const first=sid==='all'?reports.find(r=>r.adSpend>0)?.sid:sid;
      if(first)params.set('sid',first);
      adEntry.href='./advertising.html?'+params;
    }
    renderAdsCard(a,adsBody,adsHint);
    if(liveAds)adsHint.textContent+=' · '+liveAds.from+' 至 '+liveAds.to+' · 更新于 '+new Date(liveAds.retrievedAt).toLocaleString('zh-CN');
    renderOrdersCard(o,ordersBody,ordersHint);renderProductsCard(p,productsBody,productsHint);
    const context=r=>scope+' · '+currencyLabel(r.currencyKey);
    const adContext=r=>context(r)+(liveAds?' · '+liveAds.from+' 至 '+liveAds.to:'');
    panels.ads?.setItems(a.items.flatMap(r=>[['广告 ACOS',formatPercent(r.acos),adContext(r)],['广告花费',formatAmount(r.spend,r.currency),adContext(r)],['归因销售额',formatAmount(r.adSales,r.currency),adContext(r)]]).concat(a.items.length?[]:[['广告 ACOS',DASH,'当前范围广告报表待补']]),reset);
    panels.orders?.setItems(o.items.flatMap(r=>[['订单暂计盈亏',formatSignedAmount(r.provisionalProfit,r.currency),context(r)],['亏损订单',r.lossOrderCount==null?DASH:r.lossOrderCount+' 单',context(r)],['核算订单',r.orderCount+' 单',context(r)]]).concat(o.items.length?[]:[['订单暂计盈亏',DASH,scope+' · 暂无可核算订单']]),reset);
    panels.products?.setItems([['零销量商品',p.zeroSalesCount],['有销量商品',p.withSalesCount],['跟踪商品',p.totalCount],['销量待补',p.missingCount]].map(([l,v])=>[l,v==null?DASH:v+' 款',scope]),reset);
    const wh=data.warehouseHighlights?.[sid==='all'?'ALL':sid];
    const fees=Object.entries(wh?.byCurrency||{}).map(([cc,v])=>['长期库存费',formatAmount(v,cc),[scope,wh.periodMonth,cc].join(' · ')]);
    if(wh?.momPct!=null)fees.push(['长期库存费环比',wh.momPct+'%',scope+' · '+wh.periodMonth]);
    panels.warehouse?.setItems(fees.length?fees:[['长期库存费',DASH,scope+' · 仓储账单待补']],reset);
    panels.finance?.setItems((data.financeHighlights?.[sid]||[]).flatMap(r=>[[r.provisional?'期间经营利润 · 暂估':'期间经营利润',formatSignedAmount(r.profit,r.currency),[scope,r.month,r.currency].join(' · ')],['最大成本项',r.largest||DASH,[scope,r.month,r.currency].join(' · ')]]),reset);
    showLogistics();
  }

  async function refreshAds(){
    try{
      if(!document.hidden){
        const response=await fetch('/api/advertising/summary',{cache:'no-store',signal:AbortSignal.timeout(12000)});
        if(response.ok){
          const {snapshot,error}=await response.json();
          if(snapshot?.retrievedAt && snapshot.retrievedAt!==liveAds?.retrievedAt){
            liveAds=snapshot;renderAll();
            const issues={...data.reportCoverage?.issues};delete issues['广告报表'];
            renderHeader({...data,reportCoverage:{...data.reportCoverage,issues}},shops);
          }
          if(error)adsHint.textContent='广告更新失败 · '+(liveAds?'保留上次报表':'等待重试');
        }
      }
    }finally{setTimeout(()=>refreshAds().catch(()=>{}),30000);}
  }
  if(data.mode==='live')refreshAds().catch(()=>{});
  const atlas=initScreen(data,select);
  bindHomePlayback(atlas,Object.values(panels));
  select.addEventListener('change',()=>renderAll(true));
  renderAll();
}

if(typeof document!=='undefined'){
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);
  else init();
}
export {summarizeAds,summarizeOrders,summarizeProducts};
