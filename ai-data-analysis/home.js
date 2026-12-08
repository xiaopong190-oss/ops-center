import {initScreen} from './home-screen.js';
import {hasOrderSnapshot} from './order-safety.mjs';
import {designatedTrackerLinks} from './product-scope.mjs';
import {trackerDailyOverview} from './tracker-trends.mjs';

const chartColors=['#4ddfc3','#729cff','#b399ff','#f6b563'];

function drawMetricChart(visual,legend,chart){
  const {label='图表待补',center='—',centerLabel='',parts=[],ring=false,compare=true,note=''}=chart||{};
  const values=parts.filter(part=>Number.isFinite(part.value));
  const complete=values.length===parts.length;
  const total=ring&&complete?values.reduce((sum,part)=>sum+Math.max(0,part.value),0):0;
  const plot=el('span','metric-plot flight');
  visual.dataset.chart=ring?'ring':'bars';
  if(ring||!values.length){
    const disc=el('span','metric-disc');
    let start=0;
    if(total>0){
      const slices=[];
      for(const [index,part] of parts.entries()){
        if(part.value<=0)continue;
        const end=start+100*part.value/total;
        slices.push(`${chartColors[index]} ${start}% ${end}%`);
        start=end;
      }
      disc.style.setProperty('--slices',`conic-gradient(${slices.join(',')})`);
    }
    const middle=el('span','metric-disc-center');
    if(centerLabel)middle.append(el('small','metric-disc-label',centerLabel));
    middle.append(el('b','metric-disc-value',center));
    disc.append(middle);
    plot.append(disc);
  }else{
    const signed=values.some(part=>part.value<0)||!compare;
    const max=Math.max(...values.map(part=>Math.abs(part.value)))||1;
    const bars=el('span','metric-bars');
    if(signed)bars.classList.add('is-signed');
    for(const [index,part] of parts.entries()){
      const track=el('span','metric-track');
      const value=part.value;
      if(Number.isFinite(value)){
        const fill=el('span','metric-fill');
        const length=Math.abs(value)/max*(signed?50:100);
        fill.style.setProperty('--fill',`${length}%`);
        fill.style.setProperty('--left',`${signed?(value<0?50-length:50):0}%`);
        fill.style.setProperty('--bar-color',value<0?'#ff8d92':chartColors[index]);
        if(value===0)fill.classList.add('is-zero');
        track.append(fill);
      }else track.classList.add('is-missing');
      bars.append(track);
    }
    plot.append(bars);
  }
  visual.replaceChildren(plot,el('span','metric-scan orbit'));
  legend.replaceChildren(el('strong','chart-caption',label));
  if(parts.length){
    const list=el('ul','chart-parts');
    for(const [index,part] of parts.entries()){
      const row=el('li','chart-part');
      row.style.setProperty('--part-color',!ring&&part.value<0?'#ff8d92':chartColors[index]);
      let value=part.text;
      if(ring&&part.value<0)value+=' · 冲回';
      else if(ring&&total>0)value+=' · '+formatPercent(part.value/total);
      row.append(el('span','chart-key',part.label),el('b','chart-value',value));
      list.append(row);
    }
    legend.append(list);
  }
  if(note)legend.append(el('small','chart-note',note));
}

function operatingPanel(stage,kind,title) {
  stage.innerHTML='<div class="metric-read"><span class="metric-label"></span><strong class="metric-number"></strong><span class="od-net-line metric-kpi-scan" aria-hidden="true"></span><small class="metric-context"></small></div><button class="metric-animation" type="button" aria-pressed="false"><span class="metric-chart" aria-hidden="true"></span></button><div class="metric-controls"><button type="button" aria-label="上一个指标">‹</button><span></span><button type="button" aria-label="下一个指标">›</button></div>';
  const get=s=>stage.querySelector(s);
  const buttons=stage.querySelectorAll('.metric-controls button');
  const animationButton=get('.metric-animation');
  const visual=get('.metric-chart');
  const legend=el('div','metric-chart-legend');
  legend.id=kind+'-chart-legend';
  stage.after(legend);
  animationButton.setAttribute('aria-label',title+'动画');
  animationButton.setAttribute('aria-describedby',legend.id);
  function setAnimationPlaying(playing){
    animationButton.setAttribute('aria-pressed',String(playing));
    animationButton.title=(playing?'暂停':'播放')+title+'动画';
  }
  animationButton.addEventListener('click',()=>setAnimationPlaying(animationButton.getAttribute('aria-pressed')!=='true'));
  let items=[],index=0,displayedChart;
  function draw(){
    const [label,value,context,chart=null]=items[index]||['数据待补','—','请查看模块明细'];
    get('.metric-label').textContent=label;get('.metric-number').textContent=value;
    get('.metric-context').textContent=context;get('.metric-controls span').textContent=items.length?(index+1)+' / '+items.length:'—';
    buttons[0].disabled=buttons[1].disabled=items.length<2;
    if(chart!==displayedChart){
      drawMetricChart(visual,legend,chart);
      displayedChart=chart;
    }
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

function summarizeCostReview(data,selectedSid){
  const key=row=>String(row.sid)+':'+row.orderId;
  const registrations=(data.trackedOrders??[]).filter(row=>row?.orderId&&row.provider?.trim()&&
    (selectedSid==='all'||String(row.sid)===selectedSid));
  const registered=new Set(registrations.map(key));
  const synced=new Set(registrations.filter(hasOrderSnapshot).map(key));
  const rows=(data.serviceOrderRows??[]).filter(row=>row&&synced.has(key(row)));
  const fees=Object.fromEntries([...synced].map(id=>[id,data.fees?.[id]??{amount:null,currency:null}]));
  const summary=summarizeOrders({rows,fees},selectedSid);
  return {...summary,registeredOrders:registered.size,pendingOrders:registered.size-summary.totalOrders+registrations.filter(row=>row.syncStatus!=='synced'&&hasOrderSnapshot(row)).length,
    costGroups:reviewCostGroups(rows,fees),profitTrend:reviewProfitTrend(rows,fees)};
}

function reviewCostGroups(rows,fees){
  const groups=new Map();
  const byOrder=Map.groupBy(rows,row=>`${row.sid}:${row.orderId}`);
  for(const [key,lines] of byOrder){
    const currency=normalizeCurrency(lines[0].orderCurrency);
    if(!currency||lines.some(row=>normalizeCurrency(row.orderCurrency)!==currency))continue;
    if(!groups.has(currency))groups.set(currency,[0,0,0,0]);
    const group=groups.get(currency);
    const fee=fees[key];
    const feeAmount=normalizeCurrency(fee?.currency)===currency?toFiniteNumber(fee.amount):null;
    const add=(index,amount)=>{group[index]=group[index]===null||amount===null?null:cleanFloat(group[index]+amount);};
    for(const row of lines){
      const purchase=toFiniteNumber(row.purchase),freight=toFiniteNumber(row.firstLeg);
      const commission=toFiniteNumber(row.commission),fba=toFiniteNumber(row.fba);
      add(0,purchase===null?null:-purchase);
      add(1,freight===null?null:-freight);
      add(2,commission===null||fba===null?null:-commission-fba);
    }
    add(3,feeAmount);
  }
  return sortCurrencyKeys(groups.keys()).map(currency=>({currency,amounts:groups.get(currency)}));
}

function reviewProfitTrend(rows,fees){
  const groups=new Map();
  for(const [key,lines] of Map.groupBy(rows,row=>`${row.sid}:${row.orderId}`)){
    const currency=normalizeCurrency(lines[0].orderCurrency);
    if(!currency||lines.some(row=>normalizeCurrency(row.orderCurrency)!==currency))continue;
    const day=lines.map(row=>String(row.date??row.orderDate??'').slice(0,10))
      .filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&new Date(date+'T00:00:00Z').toJSON()?.slice(0,10)===date).sort()[0];
    if(!day)continue;
    const monday=new Date(day+'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);
    const week=monday.toISOString().slice(0,10);
    if(!groups.has(currency))groups.set(currency,new Map());
    const weeks=groups.get(currency);
    const fee=fees[key];
    const amount=normalizeCurrency(fee?.currency)===currency?toFiniteNumber(fee.amount):null;
    const profits=lines.map(line=>toFiniteNumber(line.profit));
    const previous=weeks.has(week)?weeks.get(week):0;
    const net=amount===null||profits.includes(null)?null:profits.reduce((sum,profit)=>sum+profit,0)-amount;
    weeks.set(week,previous===null||net===null?null:cleanFloat(previous+net));
  }
  return sortCurrencyKeys(groups.keys()).map(currency=>({currency,weeks:[...groups.get(currency)].sort(([a],[b])=>a.localeCompare(b))}));
}

function summarizeAdDetail(rows){
  const sum=(items,field)=>{
    const values=items.map(item=>toFiniteNumber(item[field]));
    return !values.length||values.includes(null)?null:cleanFloat(values.reduce((total,value)=>total+value,0));
  };
  const spend=sum(rows,'spend'),sales=sum(rows,'sales');
  const impressions=sum(rows,'impressions'),clicks=sum(rows,'clicks'),orders=sum(rows,'orders');
  const byCampaign=Map.groupBy(rows.filter(row=>row.profile!=null&&row.campaign!=null),row=>JSON.stringify([row.profile,row.campaign]));
  const campaigns=[...byCampaign.values()].map(items=>({
    name:items.find(row=>row.campaignName?.trim())?.campaignName||String(items[0].campaign),spend:sum(items,'spend')
  })).filter(item=>item.spend>0).sort((a,b)=>b.spend-a.spend).slice(0,5);
  return {spend,sales,impressions,clicks,orders,campaigns,
    acos:spend!==null&&sales>0?spend/sales:null,roas:sales!==null&&spend>0?sales/spend:null,
    ctr:clicks!==null&&impressions>0?clicks/impressions:null,cvr:orders!==null&&clicks>0?orders/clicks:null};
}

function amountChartPart(label,value,currency){
  return {label,value,text:value===null?'待核':formatAmount(value,currency)};
}

function detailBar(label,value,text,max){
  const row=el('li','home-detail-bar');
  const track=el('span','home-detail-track');
  track.setAttribute('aria-hidden','true');
  if(value>0&&max>0){
    const fill=el('i','od-net-line metric-kpi-scan home-detail-fill');
    fill.style.width=Math.min(100,value/max*100)+'%';
    track.append(fill);
  }
  row.append(el('span','home-detail-label',label),el('b','home-detail-value',text),track);
  return row;
}

function renderAdDetail(target,report,shopName){
  const {currency,start,end,rows}=report;
  const {spend,sales,impressions,clicks,orders,campaigns,acos,roas,ctr,cvr}=summarizeAdDetail(rows);
  const count=value=>value===null?'待补':value.toLocaleString('zh-CN');
  const scope=el('p','chart-note',[shopName,currency,'商品广告报表',start+' 至 '+end].join(' · '));
  const summary=el('div','home-ad-kpis');
  for(const [label,text] of [['归因销售额',formatAmount(sales,currency)],['广告花费',formatAmount(spend,currency)],
    ['ACOS',formatPercent(acos)],['ROAS',roas===null?'—':roas.toFixed(2)],['归因订单',count(orders)]]){
    const item=el('div','home-ad-kpi');
    item.append(el('span','',label),el('b','',text));summary.append(item);
  }
  const ranked=el('ul','home-detail-bars');
  for(const item of campaigns)ranked.append(detailBar(item.name,item.spend,formatAmount(item.spend,currency),campaigns[0].spend));
  const funnel=el('ul','home-detail-bars');
  const stages=[['曝光',impressions],['点击',clicks],['归因订单',orders]];
  const max=Math.max(0,...stages.map(([,value])=>value??0));
  for(const [label,value] of stages)funnel.append(detailBar(label,value,count(value),max));
  target.replaceChildren(scope,summary,el('h3','','活动花费排行'),campaigns.length?ranked:el('p','chart-note','当前范围暂无正向活动花费'),
    el('h3','','投放转化表现'),funnel,el('p','chart-note','点击率 '+formatPercent(ctr)+' · 转化率 '+formatPercent(cvr)));
}

function renderProfitTrend(target,groups){
  target.replaceChildren(el('h3','','盈亏随时间展开'),el('p','chart-note','按下单日期归周 · 红色为亏损'));
  if(!groups.length){target.append(el('p','chart-note','当前范围暂无可展示的已登记订单周况'));return;}
  for(const {currency,weeks} of groups){
    const bars=el('ul','home-profit-weeks');
    const max=Math.max(0,...weeks.map(([,value])=>Math.abs(value??0)));
    for(const [week,value] of weeks){
      const bar=el('li','home-profit-week');
      const track=el('span','home-profit-track');
      if(value!==null){
        const fill=el('i','od-net-line metric-kpi-scan home-profit-fill');
        if(value<0)fill.classList.add('is-loss');
        fill.style.height=value===0?'2px':Math.abs(value)/max*100+'%';
        track.append(fill);
      }
      track.setAttribute('aria-hidden','true');
      bar.append(el('b','home-profit-value',value===null?'待核':formatSignedAmount(value,currency)),track,el('small','home-profit-date',week));
      bars.append(bar);
    }
    target.append(el('strong','home-profit-currency',currency),bars);
  }
}

function orderCostChart({currency,amounts}){
  const labels=['采购成本','头程成本','平台费用','服务费'];
  const parts=amounts.map((value,index)=>amountChartPart(labels[index],value,currency));
  const complete=amounts.every(value=>value!==null);
  const net=complete?amounts.reduce((sum,value)=>sum+value,0):null;
  const positive=complete?amounts.reduce((sum,value)=>sum+Math.max(0,value),0):null;
  const note=complete?'净成本 '+formatAmount(net,currency):'费用待核齐，暂不计算占比';
  const center=complete?formatAmount(positive,currency).slice(currency.length+1):'待核';
  return {label:'每一笔成本，都有去向 · '+currency,center,centerLabel:currency+' 正向成本',ring:true,parts,note};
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
  let newlyListedCount = 0;
  const zeroProducts = [];

  for (const product of filtered) {
    const listedAt = String(product.listedAt ?? '').slice(0,10);
    if (data.from && data.to && /^\d{4}-\d{2}-\d{2}$/.test(listedAt) && listedAt >= data.from && listedAt <= data.to) newlyListedCount++;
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
    newlyListedCount,
    zeroProducts
  };
}

function homeProductSummary(data, sid) {
  const identity = row => JSON.stringify([String(row.sid),row.asin,row.sku]);
  const catalog = data.products??[];
  const byIdentity = new Map(catalog.filter(Boolean).map(product=>[identity(product),product]));
  const roster = designatedTrackerLinks(data.trackerImports??[],catalog,data.shops)
    .filter(product=>sid==='all'||product.sid===sid);
  const shared = Array.isArray(data.trackerReports);
  if(!shared&&!roster.length)return {...summarizeProducts(data,sid),productScope:'共享商品目录'};
  const performance = shared?[]:[...(data.performance??[])];
  const products = roster.map((link,index)=>{
    const product=byIdentity.get(identity(link))??link;
    if(!shared)return product;
    const id='tracker-daily-'+index;
    const report=data.trackerReports.find(row=>identity(row)===identity(link));
    const days=report?.days??[];
    const from=data.from??days[0]?.date,to=data.to??days.at(-1)?.date;
    const units=trackerDailyOverview(report?[report]:[],[link],from,to)?.units;
    if(Number.isFinite(units))performance.push({linkId:id,units});
    return {...product,id};
  });
  return {...summarizeProducts({...data,products,performance},sid),productScope:'新品跟踪名单'};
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
    renderEmptyState(bodyEl, DASH, summary.registeredOrders?'已登记订单等待核算同步':'当前筛选范围暂无运营登记订单');
    hintEl.textContent = '待核算 '+summary.pendingOrders+' 单';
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

    const displayProfit = item.validProfitOrders ? item.profitTotal : null;
    const tone = displayProfit === null ? 'tone-missing' : displayProfit < 0 ? 'tone-negative' : 'tone-positive';

    const hero = el(
      'div',
      `hero-metric${compact ? ' is-compact' : ''} ${tone}`,
      formatSignedAmount(displayProfit, item.currency)
    );
    top.append(hero, badge);
    block.append(top);
    if (item.validProfitOrders && item.missingProfitOrders) {
      block.append(el('div','hero-caption',`已核算 ${item.validProfitOrders} / ${item.orderCount} 单`));
    }

    const subs = el('div', 'sub-metrics');

    const lossBox = el('div', 'sub-item');
    const knownLosses = item.validProfitOrders ? item.lossOrders : null;
    const lossText = knownLosses === null ? DASH : `${knownLosses} 单`;
    const lossTone = knownLosses === null
      ? ' tone-missing'
      : knownLosses > 0
        ? ' tone-negative'
        : ' tone-positive';
    lossBox.append(
      el('span', 'sub-label', '已核算亏损单'),
      el('span', `sub-value${lossTone}`, lossText)
    );

    const countBox = el('div', 'sub-item');
    countBox.append(
      el('span', 'sub-label', '登记订单快照 / 已扣服务费'),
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
  const catalog=summary.productScope==='共享商品目录';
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
    el('div', 'hero-caption', summary.zeroSalesCount === null ? '本期销量数据缺失' : catalog?'共享目录本期零销量':'本期零销量跟踪商品')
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
    el('span', 'sub-label', catalog?'目录商品总数':'跟踪商品总数'),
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

  hintEl.textContent = summary.productScope+' · '+(summary.zeroSalesCount === null
    ? `共 ${summary.totalCount} 款 · 待补齐销量数据`
    : `零销量 ${summary.zeroSalesCount} 款 · 有销量 ${summary.withSalesCount} / ${summary.totalCount}`);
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
  const adsDisclosure=adsBody.closest('details');
  const adsDetail=el('div','home-detail-chart');
  adsDetail.id='ads-report-charts';
  adsBody.after(adsDetail);
  const orderTrend=el('div','home-detail-chart');
  orderTrend.id='order-profit-timeline';
  ordersBody.after(orderTrend);
  const adsReports=new Map();
  let activeAdScope,renderedAdScope;

  async function showAdReport(){
    if(!adsDisclosure.open)return;
    const scope=activeAdScope;
    if(!scope){adsDetail.replaceChildren(el('p','chart-note','选择有广告数据的店铺后查看活动排行和转化'));return;}
    if(renderedAdScope===scope.key)return;
    const status=el('p','chart-note','正在读取此店铺的广告报表…');
    status.setAttribute('role','status');
    adsDetail.replaceChildren(status);
    if(!adsReports.has(scope.key)){
      if(adsReports.size>=32)adsReports.delete(adsReports.keys().next().value);
      const response=fetch('/api/advertising/report?'+scope.query,{cache:'no-store',signal:AbortSignal.timeout(12000)})
        .then(async result=>{
          if(!result.ok)throw Error('报表暂不可用');
          const report=await result.json();
          const {sid,start,end}=scope.params;
          if(String(report.sid)!==sid||report.start!==start||report.end!==end||report.basis!=='product'||!Array.isArray(report.rows))throw Error('报表范围不符');
          return report;
        });
      adsReports.set(scope.key,response);
    }
    try{
      const report=await adsReports.get(scope.key);
      if(activeAdScope?.key!==scope.key||!adsDisclosure.open)return;
      renderedAdScope=scope.key;
      if(!report.rows.length){
        adsDetail.replaceChildren(el('p','chart-note',scope.shopName+' · '+(report.notice||'当前报表暂无广告活动明细')));
        return;
      }
      renderAdDetail(adsDetail,report,scope.shopName);
    }catch{
      adsReports.delete(scope.key);
      if(activeAdScope?.key===scope.key&&adsDisclosure.open)status.textContent='活动和转化明细暂不可用，重新展开可重试';
    }
  }
  adsDisclosure.addEventListener('toggle',showAdReport);

  const panels={};
  for(const kind of ['ads','orders','products','logistics','warehouse','finance']){
    const heading=document.getElementById(kind+'-heading');
    const stage=heading?.closest('section')?.querySelector('.metric-stage');
    if(stage)panels[kind]=operatingPanel(stage,kind,heading.textContent.trim());
  }
  function showLogistics(reset=false){
    const sid=select.value||'all';
    const stats=data.homeLogistics?.sid===sid?data.homeLogistics.stats:sid==='all'?data.logistics:undefined;
    const source=sid==='all'?'物流台账 · 全部店铺':'物流台账 · '+(shopBySid.get(sid)?.name||'当前店铺');
    const parts=[['shipmentCount','货件数量','票'],['legCount','运输段','段'],['defectRecordCount','缺陷费记录','条'],['statementCount','月度对账单','张']]
      .map(([key,label,unit])=>{
        const value=Number.isSafeInteger(stats?.[key])&&stats[key]>=0?stats[key]:null;
        return {label,value,text:value===null?'待补':value.toLocaleString('zh-CN')+' '+unit};
      });
    const chart={label:'履约与对账台账',parts};
    const counts=parts.filter(part=>part.value>0).map(({label,text})=>[label,text,source,chart]);
    panels.logistics?.setItems(counts.length?counts:[['货件数量',parts[0].value===null?DASH:parts[0].text,source,chart]],reset);
  }
  window.addEventListener('logistics-overview-updated',()=>showLogistics());
  let liveAds=null;
  function renderAll(reset=false) {
    const sid = select.value || 'all',scope=sid==='all'?'全部店铺':shopBySid.get(sid)?.name||sid;
    const reports=liveAds?[...liveAds.rows]:[];
    const accounts=data.liveAdvertisingAccounts||data.advertisingAccounts;
    for(const [shopId,account] of Object.entries(!liveAds && accounts||{})){
      if(!Array.isArray(account.facts))continue;
      const scale=10**account.minorUnits,currency=shopBySid.get(shopId)?.currency;
      if(account.totals){reports.push({sid:shopId,currency,...account.totals});continue;}
      for(const fact of account.facts)reports.push({sid:shopId,currency,adSpend:Number.isSafeInteger(fact.spend)?fact.spend/scale:null,adSales:Number.isSafeInteger(fact.sales)?fact.sales/scale:null});
      if(!account.facts.length)reports.push({sid:shopId,currency,adSpend:0,adSales:0});
    }
    const adsSource=data.mode==='live' && (liveAds||accounts)?{...data,performance:reports}:data;
    const a=summarizeAds(adsSource,sid,shopBySid);
    a.items.sort((x,y)=>Number(y.acos!=null)-Number(x.acos!=null));
    const o=summarizeCostReview(data,sid);
    const p=homeProductSummary(data,sid);
    const adEntry=document.querySelector('#module-ads .module-link');
    if(adEntry){
      const params=new URLSearchParams({basis:'product',start:liveAds?.from||data.from,end:liveAds?.to||data.to});
      const first=sid==='all'?(reports.find(r=>r.adSpend>0)?.sid||data.performance?.find(r=>r.adSpend>0&&r.sid!=null)?.sid):sid;
      if(first)params.set('sid',first);
      adEntry.href='./advertising.html?'+params;
      const scopeParams=Object.fromEntries(params);
      activeAdScope=first&&scopeParams.start&&scopeParams.end?{
        params:scopeParams,query:params.toString(),key:params.toString()+'|'+(liveAds?.retrievedAt||data.syncedAt||''),
        shopName:shopBySid.get(String(first))?.name||'当前店铺'
      }:null;
      if(renderedAdScope!==activeAdScope?.key){
        renderedAdScope=null;
        adsDetail.replaceChildren();
        showAdReport();
      }
    }
    renderAdsCard(a,adsBody,adsHint);
    if(liveAds)adsHint.textContent+=' · '+liveAds.from+' 至 '+liveAds.to+' · 更新于 '+new Date(liveAds.retrievedAt).toLocaleString('zh-CN');
    renderOrdersCard(o,ordersBody,ordersHint);renderProductsCard(p,productsBody,productsHint);
    renderProfitTrend(orderTrend,o.profitTrend);
    const context=r=>scope+' · '+currencyLabel(r.currencyKey);
    const adContext=r=>context(r)+(liveAds?' · '+liveAds.from+' 至 '+liveAds.to:'');
    const adViews=a.items.filter(r=>r.currency&&(r.spend!==null||r.adSales!==null)).map(r=>{
      const parts=[amountChartPart('广告花费',r.spend,r.currency),amountChartPart('归因销售额',r.adSales,r.currency)];
      return {r,chart:{label:'花费与归因销售 · '+r.currency,parts}};
    });
    const ads=adViews.flatMap(({r,chart})=>[
      ...chart.parts.filter(part=>part.value>0).map(({label,text})=>[label,text,adContext(r),chart]),
      ...(r.acos!=null?[['广告 ACOS',formatPercent(r.acos),adContext(r),chart]]:[])
    ]);
    panels.ads?.setItems(ads.length?ads:[['广告报表',a.matchedRecords?a.matchedRecords+' 条':DASH,
      scope+(a.matchedRecords?' · 当前无正投放数值':' · 等待可用报表'),adViews[0]?.chart||{label:'广告数据待补'}]],reset);
    const costCharts=new Map(o.costGroups.map(group=>[group.currency,orderCostChart(group)]));
    const firstCostChart=costCharts.values().next().value||{label:'每一笔成本，都有去向',ring:true,center:'—',note:'当前范围暂无可展示的已登记订单费用'};
    const ledgerCurrencies=new Set();
    const ledger=o.items.filter(r=>r.validProfitOrders>0).flatMap(r=>{
      const coverage=context(r)+' · '+r.validProfitOrders+'/'+r.orderCount+' 单有可用盈亏';
      const chart=costCharts.get(r.currency)||firstCostChart;
      ledgerCurrencies.add(r.currency);
      return [['已核算订单盈亏',formatSignedAmount(r.profitTotal,r.currency),coverage,chart],
        ...(r.lossOrders>0?[['已核算亏损单',r.lossOrders+' 单',coverage,chart]]:[])];
    });
    const otherCosts=o.costGroups.filter(({currency})=>!ledgerCurrencies.has(currency)&&costCharts.get(currency)!==firstCostChart)
      .map(({currency,amounts})=>['订单费用',amounts.some(value=>value===null)?'待核':formatAmount(amounts.reduce((sum,value)=>sum+value,0),currency),scope+' · '+currency,costCharts.get(currency)]);
    panels.orders?.setItems([['运营已登记订单',o.registeredOrders.toLocaleString('zh-CN')+' 单',scope+' · 有核算快照 '+o.totalOrders+' 单 · 待核 '+o.pendingOrders+' 单',firstCostChart],
      ...(o.pendingOrders?[['待核算登记订单',o.pendingOrders+' 单',scope,firstCostChart]]:[]),...ledger,...otherCosts],reset);
    const catalog=p.productScope==='共享商品目录';
    const productChart={label:p.productScope+' · 动销分布',ring:true,center:String(p.totalCount),parts:[
      ['有销量',p.withSalesCount??0],['零销量',p.zeroSalesCount??0],['销量待补',p.missingCount]
    ].map(([label,value])=>({label,value,text:value.toLocaleString('zh-CN')+' 款'}))};
    const productCounts=[['有销量商品',p.withSalesCount],['本期上架',p.newlyListedCount],
      [catalog?'目录商品':'跟踪商品',p.totalCount],['零销量商品',p.zeroSalesCount],['销量待补',p.missingCount]]
      .filter(([,value])=>value>0).map(([label,value])=>[label,value.toLocaleString('zh-CN')+' 款',scope+' · '+p.productScope,productChart]);
    panels.products?.setItems(productCounts.length?productCounts:[['商品记录','0 款',scope+' · '+p.productScope,productChart]],reset);
    const wh=data.warehouseHighlights?.[sid==='all'?'ALL':sid];
    const feeRows=Object.entries(wh?.byCurrency||{}).map(([currency,raw])=>[currency,toFiniteNumber(raw)]).filter(([,value])=>value!==null);
    const warehouseCharts=new Map(feeRows.map(([currency,value])=>{
      const previous=wh.currency===currency&&toFiniteNumber(wh.currentAmount)===value?toFiniteNumber(wh.previousAmount):null;
      const parts=[amountChartPart('本期长期库存费',value,currency)];
      if(previous!==null)parts.push(amountChartPart('上期长期库存费',previous,currency));
      return [currency,{label:'长期库存费 · '+currency,parts,note:wh.periodMonth}];
    }));
    const firstWarehouseChart=warehouseCharts.get(wh?.currency)||warehouseCharts.values().next().value||{label:'长期库存费',note:'仓储账单待补'};
    const fees=feeRows.filter(([,value])=>value!==0)
      .map(([currency,value])=>['长期库存费',formatAmount(value,currency),[scope,wh.periodMonth,currency].join(' · '),warehouseCharts.get(currency)]);
    if(wh?.momPct!=null)fees.push(['长期库存费环比',wh.momPct+'%',scope+' · '+wh.periodMonth,firstWarehouseChart]);
    const inventory=(data.warehouse?.inventorySnapshots||[]).filter(r=>sid==='all'||String(r.sid)===sid);
    const stocked=new Set(inventory.filter(r=>r.availableQty>0&&r.sku).map(r=>JSON.stringify([String(r.sid),r.sku,r.asin])));
    if(stocked.size)fees.push(['FBA 有库存 SKU',stocked.size.toLocaleString('zh-CN')+' 款',scope+' · 领星库存快照',firstWarehouseChart]);
    const noWarehouseMetric=feeRows.length
      ? ['长期库存费',formatAmount(0,feeRows[0][0]),scope+' · '+wh.periodMonth,warehouseCharts.get(feeRows[0][0])]
      : ['长期库存费',DASH,scope+' · 仓储账单待补',firstWarehouseChart];
    panels.warehouse?.setItems(fees.length?fees:[noWarehouseMetric],reset);
    const finance=(data.financeHighlights?.[sid]||[]).flatMap(r=>{
      const context=[scope,r.month,r.currency].join(' · ');
      const hasCost=Boolean(r.largest&&r.largest!==DASH);
      const profit=toFiniteNumber(r.profit);
      const chart={label:'经营盈亏方向 · '+r.currency,compare:false,
        parts:[{label:r.provisional?'期间利润 · 暂估':'期间利润',value:profit,text:profit===null?'待核':formatSignedAmount(profit,r.currency)}],
        note:hasCost?'最大成本项 '+r.largest:''};
      return [
        ...(profit!==null&&(profit!==0||hasCost)?[[r.provisional?'期间经营利润 · 暂估':'期间经营利润',formatSignedAmount(profit,r.currency),context,chart]]:[]),
        ...(hasCost?[['最大成本项',r.largest,context,chart]]:[])
      ];
    });
    panels.finance?.setItems(finance.length?finance:[['期间经营利润',DASH,scope+' · 无可核算财务记录',{label:'经营盈亏待补'}]],reset);
    showLogistics(reset);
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
export {summarizeAds,summarizeOrders,summarizeCostReview,summarizeProducts,summarizeAdDetail,homeProductSummary};
