import { compareClearanceAndDisposal, fastSellerCoverage, recentWarehouseMonths, summarizeWarehouse, warehouseMetricInputs, warehouseProductMatch, warehouseStoragePressure } from './warehouse-model.mjs';
import { drawSortHeaders, sortWarehouseTableRows } from './warehouse-table.mjs';
import { overviewSettledFees } from './warehouse-shared-tabs.mjs';

const metrics = {
  fees: ['长期库存费', 'long-term-fees', '查看 ASIN 处理方案'],
  margin: ['仓储费占净销售额', 'storage-margin', '查看 SKU 利润和旺季情景'],
  pressure: ['仓储压力与商品净销售额'],
  inventory: ['期末可售库存与库龄', 'inventory-age', '查看分仓库存与库龄分布'],
  orders: ['有效月销量与退货', 'return-orders', '查看退款单号与损益'],
  fast: ['畅销 SKU 可售天数', 'fast-sellers', '查看补货优先级和排序'],
  trend: ['月销量与仓储费趋势'],
  all: ['经营概览计算与来源'],
};

const count = value => value == null ? '待补' : Number(value).toLocaleString('zh-CN');
const fixed = value => value == null ? '待补' : Number(value).toFixed(2);
const nativeMoney = money => Object.entries(money.byCurrency).map(([currency, value]) => currency + ' ' + fixed(value)).join(' · ') || '待补';
const ratio = (numerator, denominator) => numerator != null && denominator > 0 ? fixed(100 * numerator / denominator) + '%' : '待补';

export function currentInventoryTotals(snapshot, aged, {sid, warehouseId, skuQuery}) {
  const query = skuQuery.trim().toLowerCase();
  const matchesShop = row => (sid === 'ALL' || String(row.sid) === sid) &&
    (warehouseId === 'ALL' || 'FBA-' + row.sid === warehouseId);
  const matchesProduct = fields => fields.some(value => String(value ?? '').toLowerCase().includes(query));
  const inventory = snapshot.inventory.filter(row => matchesShop(row) &&
    matchesProduct([row.seller_sku, row.asin, row.fnsku, row.product_name]));
  const groups = aged.rows.filter(row => matchesShop(row) &&
    matchesProduct([row.asin, ...row.items.flatMap(item => [item.sku, item.fnsku, item.name]), ...row.fees.map(fee => fee.sku)]));
  const inStock = inventory.filter(row => row.afn_fulfillable_quantity != null && row.afn_fulfillable_quantity !== '');
  return {
    available: inventory.length && !inStock.length ? null : inStock.reduce((sum, row) => sum + Number(row.afn_fulfillable_quantity), 0),
    aged: groups.reduce((sum, row) => sum + row.agedQty, 0),
    pending: groups.flatMap(row => row.items).filter(item => item.zeroOnHand).length
  };
}

export function warehouseScopeFacts(facts, query) {
  if (!query.trim()) return facts;
  const match = warehouseProductMatch(facts.products, query);
  return {
    ...facts,
    ...Object.fromEntries(['orders', 'feeEntries', 'inventorySnapshots', 'returnEvents', 'products']
      .filter(key => Array.isArray(facts[key]))
      .map(key => [key, facts[key].filter(match)]))
  };
}

function text(host, tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  host.append(el);
  return el;
}

function link(host, label, url) {
  const a = text(host, 'a', label);
  a.href = url;
  return a;
}

function table(host, title, headers, rows) {
  text(host, 'h2', title);
  if (!rows.length) {
    text(host, 'p', '当前范围无可核对的记录。');
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'wh-table-scroll';
  const grid = document.createElement('table');
  grid.className = 'wh-table';
  wrap.append(grid);
  const head = grid.createTHead().insertRow();
  for (const label of headers) text(head, 'th', label).scope = 'col';
  const body = grid.createTBody();
  let offset = 0;
  const size = 100;
  function render() {
    body.replaceChildren();
    for (const row of rows.slice(offset, offset + size)) {
      const tr = body.insertRow();
      for (const value of row) text(tr, 'td', value ?? '待补');
    }
    previous.disabled = offset === 0;
    next.disabled = offset + size >= rows.length;
    status.textContent = ' ' + (offset + 1) + '–' + Math.min(offset + size, rows.length) + ' / ' + rows.length + ' 条 ';
  }
  host.append(wrap);
  const controls = text(host, 'p', '');
  const previous = text(controls, 'button', '上一页');
  const status = text(controls, 'span', '');
  const next = text(controls, 'button', '下一页');
  for (const button of [previous, next]) { button.type = 'button'; button.className = 'wh-btn'; }
  controls.hidden = rows.length <= size;
  previous.onclick = () => { offset -= size; render(); };
  next.onclick = () => { offset += size; render(); };
  render();
}

function fastSellerTable(page, facts, filters) {
  const columns = [
    ['store','店铺'], ['sku','SKU'], ['asin','ASIN'], ['units','当前可售',count],
    ['orders7','7 天单数',count], ['units7','7 天销量',count], ['days7','7 天可售天数',fixed],
    ['orders14','14 天单数',count], ['units14','14 天销量',count], ['days14','14 天可售天数',fixed],
    ['riskDays','保守可售天数',fixed], ['priority','补货等级']
  ];
  const filtersForWarehouse = warehouseId => fastSellerCoverage(facts,{warehouseId});
  let report = filtersForWarehouse(filters.warehouseId);
  const formula = text(page,'p','');
  text(page,'p','按截至 ' + report.end + ' 的近 7/14 天订单计算。任一完整窗口日均订单数大于 3 单即入选。取两个有效窗口中较短的可售天数。');
  text(page,'h2','畅销 SKU 计算输入');
  const form = text(page,'div','');
  form.className = 'wh-filter-bar';
  form.setAttribute('role','group');
  form.setAttribute('aria-label','畅销 SKU 筛选');
  function field(label, element, className) {
    const wrap = text(form,'label','');
    wrap.className = 'wh-field';
    text(wrap,'span',label).className = 'wh-field__label';
    const input = text(wrap,element,'');
    input.className = className;
    return input;
  }
  const store = field('店铺','select','wh-select');
  const stores = new Map(facts.stores.map(row=>[String(row.sid),row.name]));
  store.add(new Option('全部店铺',''));
  for (const [sid,name] of stores) store.add(new Option(name,sid));
  if (filters.sid !== 'ALL' && !stores.has(filters.sid)) store.add(new Option('店铺 ' + filters.sid,filters.sid));
  store.value = filters.sid === 'ALL' ? '' : filters.sid;
  const warehouse = field('仓库','select','wh-select');
  const warehouses = new Map(facts.warehouses.map(row=>[row.warehouseId,row.name]));
  warehouse.add(new Option('全部仓库','ALL'));
  for (const [id,name] of warehouses) warehouse.add(new Option(name,id));
  if (filters.warehouseId !== 'ALL' && !warehouses.has(filters.warehouseId)) {
    warehouse.add(new Option(filters.warehouseId,filters.warehouseId));
  }
  warehouse.value = filters.warehouseId;
  const priority = field('补货等级','select','wh-select');
  priority.add(new Option('全部等级',''));
  for (const grade of ['P0','P1','P2','待核']) priority.add(new Option(grade,grade));
  const product = field('SKU / ASIN 搜索','input','wh-input');
  product.type = 'search';
  product.placeholder = '输入 SKU、ASIN 或品名';
  product.value = filters.skuQuery;
  const actions = text(form,'div','');
  actions.className = 'wh-field wh-field--actions';
  const reset = text(actions,'button','重置筛选与排序');
  reset.type = 'button';
  reset.className = 'wh-btn wh-btn--ghost';
  text(page,'p','点击表头切换升降序，Shift + 点击可追加排序。').className = 'wh-card__desc';
  const status = text(page,'p','');
  status.setAttribute('aria-live','polite');
  const wrap = text(page,'div','');
  wrap.className = 'wh-table-scroll';
  const grid = text(wrap,'table','');
  grid.className = 'wh-table';
  const head = grid.createTHead().insertRow(), body = grid.createTBody();
  const defaultSort = () => ({key:'riskDays',descending:false});
  const levels = [defaultSort()];

  function render() {
    const query = product.value.trim().toLowerCase();
    const rows = report.rows.filter(row=>(!store.value || String(row.sid)===store.value) &&
      (!priority.value || row.priority===priority.value) &&
      [row.sku,row.asin,row.title].some(value=>String(value??'').toLowerCase().includes(query)));
    const shortest = rows.find(row=>row.riskDays!=null)?.riskDays;
    const result = !rows.length ? '无匹配记录' : shortest == null ? '待核' : fixed(Math.floor(shortest * 100) / 100) + ' 天';
    formula.textContent = '可售天数 = 当前可售库存 ÷（窗口有效销量 ÷ 窗口天数）。代入结果（当前筛选最短）：' + result + '。';
    status.textContent = rows.length + ' 个 SKU';
    drawSortHeaders(head,columns,levels,render);
    body.replaceChildren();
    for (const row of sortWarehouseTableRows(rows,levels)) {
      const tr = body.insertRow();
      for (const [key,,format] of columns) {
        const cell = text(tr,'td',format ? format(row[key]) : row[key] ?? '—');
        if (format) cell.className = 'num';
        if (key==='priority' && ['P0','P1'].includes(row.priority)) {
          cell.textContent='';
          text(cell,'span',row.priority).className='wh-review-badge wh-review-badge--'+row.priority.toLowerCase();
        }
      }
    }
    if (!rows.length) {
      text(body.insertRow(),'td','当前筛选下无符合条件的 SKU。').colSpan = columns.length;
    }
  }
  form.addEventListener('input',event=>{
    if (event.target === warehouse) report = filtersForWarehouse(warehouse.value);
    render();
  });
  reset.onclick = () => {
    store.value = '';
    warehouse.value = 'ALL';
    report = filtersForWarehouse(warehouse.value);
    product.value = '';
    priority.value = '';
    levels.splice(0,levels.length,defaultSort());
    render();
  };
  render();
}

function periodCoverage(coverage, period) {
  if (!coverage || coverage.to < period.startDate || coverage.from > period.cutoffDate) return '待补';
  return [coverage.from > period.startDate ? coverage.from : period.startDate,
    coverage.to < period.cutoffDate ? coverage.to : period.cutoffDate].join(' 至 ');
}

function storageOperands(summary, inputs) {
  const currency = summary.primaryCurrency;
  const single = summary.currenciesInScope.length === 1;
  const convert = money => single ? money.byCurrency[currency] ?? (money.hasData ? 0 : null) : money.baseAmount;
  return {
    currency,
    regular: convert(inputs.regularFeeMoney), aged: convert(inputs.ltsfMoney),
    total: convert(inputs.totalStorageMoney), net: convert(inputs.netSalesMoney)
  };
}

function clearanceScenario(page,currency) {
  const details=text(page,'details','');
  text(details,'summary','测算清货与直接弃置');
  text(details,'p','填入有报价的金额。同款有缺货风险时，先扣除应保留的安全库存。清货未卖完的部分按弃置计。');
  const form=text(details,'div','');
  form.className='wh-filter-bar';
  const fields=[
    ['quantity','可处置数量（件）',true,1],['sold','清货期内预计卖出（件）',true,0],
    ['netPerUnit','清货每件净回款（扣销售费用，'+currency+'）',false,null],
    ['disposalPerUnit','每件弃置费（'+currency+'）',false,0],
    ['clearanceStorage','清货期间预计新增仓储费（'+currency+'）',false,0],
    ['disposalStorage','直接弃置前预计新增仓储费（'+currency+'）',false,0]
  ];
  const inputs=fields.map(([key,label,integer,min])=>{
    const field=text(form,'label','');
    field.className='wh-field';
    text(field,'span',label).className='wh-field__label';
    const input=text(field,'input','');
    input.className='wh-input';
    input.type='number';
    input.step=integer?'1':'any';
    if(min!=null)input.min=String(min);
    return [key,input];
  });
  const result=text(details,'p','填齐数量和报价后显示两种方案的差额。');
  result.setAttribute('role','status');
  form.addEventListener('input',()=>{
    const values=Object.fromEntries(inputs.map(([key,input])=>[key,input.valueAsNumber]));
    const scenario=compareClearanceAndDisposal(values,currency);
    if(!scenario){
      result.textContent='请补齐数据。预计卖出件数须在 0 和可处置数量之间。';
      return;
    }
    const format=amount=>currency+' '+fixed(amount);
    const difference=scenario.difference===0?'两种方案的净回收相同。':
      (scenario.difference>0?'清货方案多回收 ':'直接弃置方案多回收 ')+format(Math.abs(scenario.difference))+'。';
    result.textContent='清货净回收 '+format(scenario.clearance)+'，直接弃置净回收 '+format(scenario.disposal)+'。'+difference+
      (scenario.floor==null?'':'每件净回款至少达到 '+format(scenario.floor)+' 时，清货净回收可与直接弃置持平或更高。');
  });
}

export function showWarehouseMetricData(shell, workspace, filters) {
  const query = new URL(location.href);
  const id = Object.hasOwn(metrics, query.searchParams.get('metric')) ? query.searchParams.get('metric') : 'all';
  const embedded = id === 'fast' && query.searchParams.get('embedded') === 'fast' && window.parent !== window;
  const [title, destination, destinationLabel] = metrics[id];
  document.title = title + ' · 仓库经营分析';
  query.searchParams.delete('view');
  query.searchParams.delete('metric');
  query.searchParams.delete('embedded');
  const page = document.createElement('main');
  page.className = 'wh-card fee-review age-detail';
  page.id = 'mainContent';
  shell.replaceChildren(page);
  if (!embedded) link(page, '← 返回经营概览', query);
  text(page, 'h1', title);
  if (!workspace.warehouse) { text(page, 'p', '仓库数据待补。'); return; }

  const facts = warehouseScopeFacts(workspace.warehouse, filters.skuQuery);
  const months = facts.reportingMonths ?? recentWarehouseMonths(facts.dataAsOf);
  const selectedMonth = months.includes(filters.month) ? filters.month : months[1];
  if (id==='pressure') {
    const currency=query.searchParams.get('currency');
    const result=warehouseStoragePressure(workspace.warehouse,selectedMonth);
    const row=result.comparisons.find(item=>item.sid===filters.sid&&item.sku===filters.skuQuery&&item.currency===currency);
    const name=workspace.warehouse.stores.find(store=>String(store.sid)===filters.sid)?.name??filters.sid;
    text(page,'p',[selectedMonth,name,filters.skuQuery,currency].filter(Boolean).join(' · '));
    text(page,'p','常规仓储费 + 长期库存费 > 商品净销售额时触发 P0。净销售额按有效订单销售额扣除分摊退款。');
    if (!row) {
      text(page,'p','当前快照的订单或仓储费覆盖不足，金额待核。');
    } else {
      const state=text(page,'p',row.triggered?'P0 仓储压力 · 费用超过净销售额':'仓储费用未超过净销售额');
      if(row.triggered)state.className='wh-review-badge wh-review-badge--p0';
      table(page,'对账明细',['常规仓储费','长期库存费','仓储费合计','净销售额','仓储费减净销售额'],
        [[row.regular,row.aged,row.total,row.netSales,row.excess].map(value=>row.currency+' '+fixed(value))]);
      clearanceScenario(page,row.currency);
    }
    const detail=new URL(location.href);
    detail.searchParams.set('metric','margin');
    link(text(page,'p',''),'查看订单和费用来源 →',detail);
    return;
  }
  const summary = summarizeWarehouse(facts, {...filters,month:selectedMonth});
  query.searchParams.set('month', selectedMonth);
  const inputs = warehouseMetricInputs(facts, summary.filters);
  const k = summary.kpis;
  const month = summary.period.month;
  const coverage = periodCoverage(facts.orderCoverage, summary.period);
  const returnCoverage = periodCoverage(facts.returnCoverage, summary.period);
  const settled = overviewSettledFees(workspace.warehouseTabs,summary,filters.skuQuery);
  const fees = settled || k;
  const amounts = settled ? {...settled,aged:settled.longTerm} : storageOperands(summary, inputs);
  const currency = amounts.currency;
  const netMissing = inputs.periodOrders.filter(row => row.netSales == null).length;
  const stockKnown = inputs.endingSnapshots.some(row => row.availableQty != null);
  const ageKnown = stockKnown && !inputs.endingSnapshots.some(row => row.ageBucket === 'unknown' && Number(row.availableQty) > 0);
  const money = value => value == null ? '待补' : currency + ' ' + fixed(value);
  const store = sid => inputs.storeMap.get(sid)?.name ?? sid;
  const product = row => inputs.productMap.get(row.sid + '|' + row.sku)?.asin || row.asin;
  const warehouse = id => inputs.warehouseMap.get(id)?.name ?? id;
  const linked = (key, value) => {
    const url = new URL(query);
    url.searchParams.set(key, value);
    return url;
  };
  const warehouseScope = filters.warehouseId === 'ALL' ? '全部仓库' : warehouse(filters.warehouseId);
  text(page,'p',id === 'fast' ? '近 7/14 天订单覆盖' :
    [month,'统计至 ' + summary.period.cutoffDate,filters.sid === 'ALL' ? '全部店铺' : store(filters.sid),
      warehouseScope,filters.ageBucket === 'ALL' ? '全部库龄' : filters.ageBucket,filters.skuQuery].filter(Boolean).join(' · '));
  if (destination) {
    const detail = link(text(page,'p',''), destinationLabel + ' →', linked('view', destination));
    if (embedded) detail.target = '_parent';
  }
  const formula = (metric, expression, substitution) =>
    text(page, 'p', metric + ' = ' + expression + '。代入：' + substitution + '。');
  const includes = (...ids) => id === 'all' || ids.includes(id);

  if (includes('fees', 'margin', 'trend')) {
    text(page, 'h2', '仓储费取数与公式');
    formula('长期库存费', settled?'Σ 当月已结算长期库存费':'Σ 当月长期库存费明细', nativeMoney(fees.longTermStorageFee) + '；汇总 ' + money(amounts.aged));
    formula('常规仓储费', settled?'Σ 当月已结算常规仓储费':'Σ 当月常规仓储费明细', nativeMoney(fees.regularStorageFee) + '；汇总 ' + money(amounts.regular));
    formula('总仓储费', '常规仓储费 + 长期库存费', money(amounts.total));
    formula('长期库存费环比', '（本月 − 上月）÷ 上月 × 100%', money(fees.longTermStorageFee.primaryAmount) +
      ' 对比 ' + money(fees.longTermStorageFee.previousPrimaryAmount) + ' → ' + (fees.longTermStorageFee.momPct == null ? '待补' : fees.longTermStorageFee.momPct + '%'));
    if (includes('fees')) {
      formula('下期长期费预估', 'Σ（预计各库龄段计费件数 × 单件体积 × 适用费率 × 仓型系数）',
        money(k.nextPeriodLtsfEstimate.primaryAmount) + '，待补 ' + k.nextPeriodLtsfEstimate.missingRowCount + ' 项');
    }
    if (summary.currenciesInScope.length > 1) {
      const rates = summary.currenciesInScope.map(code => code + ' × ' + (summary.fx.rates[code] ?? '待补')).join('；');
      text(page, 'p', '折算到 ' + summary.fx.baseCurrency + '，按原币净额乘对应汇率后汇总。' + rates + '。' + (summary.fx.source ?? ''));
    }
    if (workspace.warehouseDetailTabs) {
      const ledger = linked('panel', 'vouchers');
      if (id==='fees') ledger.searchParams.set('feeType','FBALongTermStorageFee');
      link(text(page, 'p', ''), '看同月结算中心实扣凭证（店铺级） →', ledger);
    }
    text(page, 'p', settled ? '此范围与「月度仓储费」共用领星已结算流水，按入账月份和店铺汇总。' :
      '商品级金额来自领星 MSKU 利润报表。结算中心凭证按入账月份和店铺核对。');
  }

  if (includes('margin')) {
    formula('净销售额', 'Σ 已匹配商品行（销售额 − 分摊整单退款）',
      nativeMoney(k.netSales) + '；汇总 ' + money(amounts.net));
    formula('仓储费占净销售额', '（常规仓储费 + 长期库存费）÷ 净销售额 × 100%',
      money(amounts.total) + ' ÷ ' + money(amounts.net) + ' → ' + fees.storageFeeRatio.display);
    formula('长期库存费占仓储费', '长期库存费 ÷ 总仓储费 × 100%', money(amounts.aged) +
      ' ÷ ' + money(amounts.total) + ' → ' + fees.storageFeeRatio.ltsfShareDisplay);
    text(page, 'p', '有效订单商品行 ' + count(inputs.periodOrders.length) + ' 条，其中 ' + count(netMissing) +
      ' 条净销售额待补。占比仅使用已匹配金额。');
  }
  if (includes('fees', 'margin', 'trend') && settled) {
    table(page,'本期已结算仓储费汇总',['入账月份','店铺','费用项目','原币','净扣费'],
      settled.rows.filter(row=>id!=='fees'||row.type==='FBALongTermStorageFee').map(row=>[
        row.period,store(row.sid),row.type==='FBAStorageFee'?'常规仓储费':'长期库存费',row.currency,fixed(row.cents/100)
      ]));
  } else if (includes('fees', 'margin', 'trend')) {
    const feeRows = inputs.periodFees.filter(row => id !== 'fees' || row.feeType === 'long_term_storage');
    table(page, '本期仓储费来源行', ['月份', '店铺', '仓库', 'MSKU', 'ASIN', '项目', '原币', '金额', '来源', '来源明细 ID'],
      feeRows.map(row => [row.period, store(row.sid), warehouse(row.warehouseId), row.sku, product(row),
        row.feeType === 'long_term_storage' ? '长期库存费' : '常规仓储费', row.currency, fixed(row.amount), row.allocationBasis || row.source, row.sourceDetailId]));
  }

  if (includes('inventory')) {
    formula('期末可售件数', 'Σ 截止日或之前各店铺、仓库、SKU 的最新库存快照可售件数',
      stockKnown ? count(k.endingUnits) + ' 件' : '缺少截止日或之前的可售库存快照');
    formula('181 天以上占比', '（181–270 天 + 271–365 天 + 365 天以上）件数 ÷ 期末可售件数 × 100%',
      ageKnown ? count(k.agedUnits) + ' ÷ ' + count(k.endingUnits) + ' → ' + ratio(k.agedUnits, k.endingUnits) : '缺少可核对的库龄数量');
    if (workspace.warehouseDetailTabs) link(text(page, 'p', ''), '查看当前超龄库存与 ASIN 费用 →', linked('panel', 'aged'));
    table(page, '纳入计算的库存快照', ['快照日期', '店铺', '仓库', 'MSKU', 'ASIN', '库龄段', '可售件数'],
      inputs.endingSnapshots.map(row => [row.date, store(row.sid), warehouse(row.warehouseId), row.sku, product(row), row.ageBucket, count(row.availableQty)]));
  }

  if (includes('orders', 'margin', 'trend')) {
    formula('有效月销量', 'Σ 当月有效且去重的订单商品行件数', coverage === '待补' ? '没有订单覆盖' : count(k.monthlySalesUnits) + ' 件');
    formula('退货件数', 'Σ 当月实际退货事件件数，退款单独记录', returnCoverage === '待补' && facts.sourceMode !== 'demo' ? '缺少可确认的退货覆盖' : count(k.returnUnits) + ' 件');
    text(page, 'p', '订单覆盖 ' + coverage + '；退货覆盖 ' + returnCoverage + '。库龄筛选不分摊订单及退货。');
    table(page, '纳入计算的订单商品行', ['下单日', '店铺', '归属仓', '订单号', 'MSKU', 'ASIN', '状态', '件数', '原币', '商品销售额', '净销售额'],
      inputs.periodOrders.map(row => [row.localDate, store(row.sid), warehouse(row.resolvedWarehouseId), row.orderId,
        row.sku, product(row), row.status, count(row.quantity), row.currency, fixed(row.sales), fixed(row.netSales)]));
    if (includes('orders')) {
      table(page, '纳入计算的退货及退款事件', ['事件日', '店铺', '归属仓', '订单号', 'MSKU', 'ASIN', '退货件数', '原币', '退款额'],
        inputs.periodReturns.map(row => [row.localDate, store(row.sid), warehouse(row.resolvedWarehouseId), row.orderId,
          row.sku, product(row), count(row.qty), row.currency, fixed(row.refundAmount)]));
    }
  }

  if (includes('fast')) {
    fastSellerTable(page,workspace.warehouse,filters);
  }
  if (id === 'trend') {
    const monthLinks = months.map(month => {
      const url = linked('view', 'metric-data');
      url.searchParams.set('metric', 'trend');
      url.searchParams.set('month', month);
      return url;
    });
    text(page, 'h2', '趋势月份');
    for (const url of monthLinks) { link(page, url.searchParams.get('month'), url); text(page, 'span', '　'); }
  }
}
