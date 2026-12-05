import {addDays, fastSellerCoverage, recentWarehouseMonths, shiftMonth, warehousePressureHasInputs, warehouseStoragePressure} from './warehouse-model.mjs';
import {inventoryQuantity} from './warehouse-shared-tabs.mjs';

const businessDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Los_Angeles'});
const businessHour = new Intl.DateTimeFormat('en-GB', {
  timeZone:'America/Los_Angeles', hour:'2-digit', hourCycle:'h23'
});
const day = instant => businessDate.format(instant);
const skuKey = (sid, sku) => JSON.stringify([String(sid), sku]);
const priorityOrder = {P0:0, P1:1};
const fixed = value => Number(value).toLocaleString('zh-CN', {maximumFractionDigits:2});
const feeTypes = {FBAStorageFee:'常规仓储费', FBALongTermStorageFee:'长期库存费'};
const strategyNames = {coverage:'可售天数优先', demand:'兼顾日销量'};
const modelRetry = 10*60_000;
const ruleVersion = 4;

export const reviewSchedule = {
  timezone:'America/Los_Angeles',
  daily:'每天 08:00',
  weekly:'每周一 08:00',
  monthly:'每月 3 日 08:00'
};

export function reviewCycles(now) {
  const local = day(now);
  const daily = Number(businessHour.format(now)) >= 8 ? local : addDays(local,-1);
  const weekday = new Date(daily+'T00:00:00Z').getUTCDay();
  const monday = addDays(daily, -(weekday+6)%7);
  const month = daily.slice(0,7);
  const reportMonth = shiftMonth(month, daily.slice(8) >= '03' ? -1 : -2);
  return {daily, weekly:monday, monthly:reportMonth};
}

function shortfalls(facts, today, inventoryDate) {
  const report = fastSellerCoverage(facts);
  const fresh = inventoryDate===today && report.end >= addDays(today,-1) && report.inventoryAsOf === today;
  if (!fresh || (!report.has7 && !report.has14)) return {alerts:[], fresh:false, end:report.end};
  const alerts = report.rows.filter(row => row.priority==='P0' || row.priority==='P1').map(row => ({
    id:'stock:'+skuKey(row.sid,row.sku), key:skuKey(row.sid,row.sku), kind:'shortage', priority:row.priority,
    sid:row.sid, shop:row.store, product:row.sku,
    title:row.riskDays===0?'畅销 SKU 已无可售库存':'畅销 SKU 可售天数偏低',
    value:fixed(row.riskDays)+' 天 · 可售 '+fixed(row.units)+' 件',
    evidence:'订单截至 '+report.end+' · 库存 '+report.inventoryAsOf,
    action:row.priority==='P0'?'当天核对在途和预计入仓日，安排补货或跨仓调拨。':'确认补货批次和预计入仓日。',
    riskDays:row.riskDays,
    demand:Math.max((row.units7??0)/7,(row.units14??0)/14),
    target:{panel:'fast',sid:row.sid,sku:row.sku}
  }));
  return {alerts,fresh:true,end:report.end};
}

function agedAlerts(aged, shortageKeys) {
  if (!aged) return [];
  return aged.rows.flatMap(row => {
    const billed = row.feeTotals.filter(fee => fee.aged > 0);
    if (!billed.length || !row.items.some(item => !item.zeroOnHand)) return [];
    const protectedStock=row.items.some(item=>shortageKeys.has(skuKey(row.sid,item.sku)));
    return [{
      id:'aged:'+skuKey(row.sid,row.asin), kind:'aged', priority:'P1',
      sid:row.sid, shop:row.shop, product:row.asin, title:'超龄库存仍在库并产生长期库存费',
      value:fixed(row.agedQty)+' 件 · '+billed.map(fee => fee.currency+' '+fixed(fee.aged/100)).join(' / '),
      evidence:'181 天及以上库龄 · '+aged.period+' MSKU 费用',
      action:protectedStock?'同时有缺货风险，先保留安全库存，只评估超出部分。':'核对最近动销和处置成本，比较促销、调拨和移除。',
      protectedStock,
      magnitude:row.agedQty, target:{panel:'aged',sid:row.sid,sku:row.asin}
    }];
  });
}

function feeReview(tabs, month) {
  const prior = shiftMonth(month,-1);
  const shops = new Map(tabs.shops.map(({sid,name}) => [String(sid),name]));
  const ledger = tabs.ledger.filter(row => row.period === month || row.period === prior);
  const groups = Map.groupBy(ledger, row => JSON.stringify([row.sid,row.currency,row.type]));
  const alerts = [];
  const totals = new Map();
  for (const group of groups.values()) {
    const {sid,currency,type}=group[0];
    const current = group.find(row => row.period===month)?.cents;
    const previous = group.find(row => row.period===prior)?.cents;
    if (current == null) continue;
    const fees = totals.get(currency) ?? {currency,regular:0,aged:0};
    fees[type==='FBAStorageFee'?'regular':'aged']+=current;
    totals.set(currency,fees);
    const increase = previous > 0 ? (current-previous)/previous : null;
    if (increase == null || increase < 0.30) continue;
    alerts.push({
      id:'fee:'+JSON.stringify([sid,currency,type]), kind:'fee', priority:'P1',
      sid, shop:shops.get(sid)??sid, product:currency, title:feeTypes[type]+'环比增加',
      value:'+'+fixed(increase*100)+'% · '+currency+' '+fixed(current/100),
      evidence:month+' 对比 '+prior+' · 同店铺、同币种、同费用类型已结算实扣',
      action:'打开扣费凭证，核对账期、收费类型与冲回。',
      magnitude:increase, target:{panel:'vouchers',sid,month,currency,feeType:type}
    });
  }
  return {month,alerts,totals:[...totals.values()]};
}

function pressureAlerts(pressure, shops, version, shortageKeys) {
  const names=new Map(shops.map(row=>[String(row.sid),row.name]));
  return pressure.comparisons.filter(row=>row.triggered).map(row=>({
    id:'pressure:'+JSON.stringify([row.sid,row.sku,row.currency,row.month]),kind:'pressure',priority:'P0',
    sid:row.sid,shop:names.get(row.sid)??row.sid,product:row.sku,title:'仓储费已超过商品净销售额',
    value:row.currency+' '+fixed(row.total)+' 仓储费 · 净销售额 '+fixed(row.netSales),
    evidence:row.month+' · 常规 '+fixed(row.regular)+' + 长期 '+fixed(row.aged)+' · 超出 '+row.currency+' '+fixed(row.excess),
    action:shortageKeys.has(skuKey(row.sid,row.sku))?'同时有缺货风险，先保留安全库存，只评估超出部分。':'核对可处置数量，比较降价、移除和弃置的净回收。',
    protectedStock:shortageKeys.has(skuKey(row.sid,row.sku)),
    noRevenue:row.netSales<=0,magnitude:row.netSales>0?row.total/row.netSales:0,
    target:{view:'metric-data',metric:'pressure',month:row.month,sid:row.sid,sku:row.sku,
      currency:row.currency,...(version?{snapshot:version}:{})}
  }));
}

export function rankWarehouseAlerts(alerts, strategy='coverage') {
  const kindOrder={shortage:0,pressure:1,aged:2,fee:3};
  return alerts.slice().sort((a,b) => {
    const category = priorityOrder[a.priority]-priorityOrder[b.priority] || kindOrder[a.kind]-kindOrder[b.kind];
    if (category) return category;
    if (a.kind==='pressure') return Number(b.noRevenue)-Number(a.noRevenue) || b.magnitude-a.magnitude || a.id.localeCompare(b.id);
    if (a.kind!=='shortage') return b.magnitude-a.magnitude || a.id.localeCompare(b.id);
    const zero = Number(b.riskDays===0)-Number(a.riskDays===0);
    const score = item => strategy==='demand'
      ? item.riskDays-5*Math.log10(1+item.demand)
      : item.riskDays;
    return zero || score(a)-score(b) || b.demand-a.demand || a.id.localeCompare(b.id);
  });
}

function dailyObservation(tabs, shortages) {
  const stock = {};
  for (const row of tabs.inventory) {
    if (!row.seller_sku) continue;
    const key=skuKey(row.sid,row.seller_sku);
    const quantity=inventoryQuantity(row.afn_fulfillable_quantity);
    stock[key]=quantity==null || stock[key]===null ? null : (stock[key]??0)+quantity;
  }
  return {stock,shortages:shortages.map(({id,key,kind,priority,riskDays,demand}) =>
    ({id,key,kind,priority,riskDays,demand}))};
}

function labeledDays(observations) {
  const days = [];
  for (const date of Object.keys(observations).sort()) {
    const future = Array.from({length:7},(_,i) => observations[addDays(date,i+1)]?.stock);
    if (future.some(stock => !stock)) continue;
    const rows = observations[date].shortages.flatMap(alert => {
      const quantities=future.map(stock => stock[alert.key]);
      if (quantities.some(value => !Number.isFinite(value))) return [];
      return [{...alert,stockout:quantities.some(value => value===0)}];
    });
    if (rows.length>=5 && rows.some(row => row.stockout)) days.push({date,rows});
  }
  return days;
}

function rankingScores(days, strategy) {
  let hits=0,total=0,positives=0;
  for (const {rows} of days) {
    const top=rankWarehouseAlerts(rows,strategy).slice(0,5);
    hits+=top.filter(row => row.stockout).length;
    total+=top.length;
    positives+=rows.filter(row => row.stockout).length;
  }
  return {precision:hits/total,recall:hits/positives};
}

export function evolveWarehouseRanking(observations, current, evaluatedOn) {
  const days=labeledDays(observations);
  const holdout=days.slice(-7);
  const training=days.filter(row => addDays(row.date,7)<(holdout[0]?.date??'')).slice(-14);
  const progress={readyTraining:training.length,readyHoldout:holdout.length,lastEvaluated:evaluatedOn};
  if (training.length<14 || holdout.length<7) {
    return {...current,...progress,result:'观察中'};
  }
  const alternative=current.active==='coverage'?'demand':'coverage';
  const base=rankingScores(holdout,current.active);
  const candidate=rankingScores(holdout,alternative);
  const evidence={through:holdout.at(-1).date,base,candidate};
  if (current.previous && holdout[0].date>current.changedOn && holdout[0].date>addDays(current.lastHoldout,7)) {
    const misses=candidate.precision>base.precision ? (current.misses??0)+1 : 0;
    if (misses>=2) {
      return {...current,...progress,active:current.previous,previous:null,changedOn:evaluatedOn,misses:0,
        result:'已自动回退',lastHoldout:evidence.through,evidence};
    }
    return {...current,...progress,misses,result:'监控已上线排序',lastHoldout:evidence.through,evidence};
  }
  if (current.previous || evidence.through===current.lastHoldout) return {...current,...progress};
  const trainingGain=rankingScores(training,alternative).precision-rankingScores(training,current.active).precision;
  const eligible=trainingGain>0 && candidate.precision-base.precision>=0.05 && candidate.recall>=base.recall;
  return {...current,...progress,lastHoldout:evidence.through,evidence,
    ...(eligible?{active:alternative,previous:current.active,changedOn:evaluatedOn,misses:0}:{}),
    result:eligible?'已自动更新同级排序':'维持现行排序'};
}

const reviewActions={
  inbound:'核对在途和预计入仓日，确认能否在断货前补上。',
  transfer:'核对可调拨库存和到仓时间，再决定是否跨仓调拨。',
  clearance:'对比降价销售、移除和弃置的净现金回收，再选处置方案。',
  quote:'先取该站点、尺寸和计费重量对应的移除及弃置报价。',
  bill:'核对同店铺、同币种的扣费凭证、账期和冲回。',
  protect:'同款有缺货风险，先保留安全库存，只对超出部分测算清货。'
};

function actionsFor(row) {
  if (row.kind==='shortage') return ['inbound','transfer'];
  if (row.kind==='fee') return ['bill'];
  return row.protectedStock?['protect']:['clearance','quote'];
}

function prepareAnalysis(alerts,source,type,provisional) {
  const laneRows={shortage:[],storage:[]};
  for(const row of alerts) laneRows[row.kind==='shortage'?'shortage':'storage'].push(row);
  return Object.fromEntries(Object.entries(laneRows).map(([lane,rows])=>{
    const ready=lane==='shortage'?type!=='monthly'&&source.stockRiskFresh:type!=='monthly'||!provisional;
    const prefix=lane==='shortage'?'S':'W';
    const eligible=ready?rows.slice(0,8).map((row,index)=>({row,ref:prefix+(index+1),actions:actionsFor(row)})):[];
    return [lane,{ready,rows:eligible}];
  }));
}

function buildAnalysis(lanes,source,type,modelResult={},modelName) {
  return Object.fromEntries(Object.entries(lanes).map(([lane,entry])=>{
    const modelItems=modelResult[lane];
    const plan=modelItems??entry.rows.slice(0,2).map(item=>({ref:item.ref,action:item.actions[0]}));
    const points=plan.map(item=>({id:entry.rows.find(row=>row.ref===item.ref).row.id,action:reviewActions[item.action]}));
    const gap=lane==='shortage'
      ? type==='monthly'?'缺货依据按近 7/14 天滚动，见最新预警、日报或周报。':
        !source.stockRiskFresh?'订单或可售库存覆盖不足，等待共享快照。':''
      : !entry.ready?'结算复盘月覆盖不足，等待账单。':
        '实际超容需核对容量上限和已用体积。清货净回收需预计销量和处置报价。';
    return [lane,{mode:modelItems?'model':'rules',...(modelItems?{model:modelName}:{}),points,gap}];
  }));
}

async function modelAnalysis(alerts,source,type,provisional,generate,available) {
  const lanes=prepareAnalysis(alerts,source,type,provisional);
  const active=Object.entries(lanes).filter(([,lane])=>lane.rows.length);
  const ruleResult=state=>({mode:'rules',state,analysis:buildAnalysis(lanes,source,type)});
  if (!available) return ruleResult('模型待接入');
  if (!active.length) return ruleResult(provisional?'等待数据覆盖':'本轮无可排序告警');
  const evidence=Object.fromEntries(active.map(([lane,entry])=>[lane,entry.rows.map(({row,ref,actions})=>({
    ref,priority:row.priority,kind:row.kind,days:row.riskDays,scale:row.magnitude,signal:row.title,actions
  }))]));
  try {
    const response=await generate('分开分析断货 shortage 与仓容清货 storage。各选 1 到 2 项本组证据，优先 P0，'
      +'再从该条 actions 选择一个核实或处置动作。只返回 JSON，例如 {"shortage":[{"ref":"S1","action":"inbound"}],'
      +'"storage":[{"ref":"W1","action":"quote"}]}。用实际输入的编号和动作替换示例，无证据的组不要返回。'+JSON.stringify(evidence));
    const parsed=JSON.parse(response.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g,''));
    const checked={};
    for (const [lane,entry] of active) {
      const items=parsed?.[lane];
      if (!Array.isArray(items) || !items.length || items.length>2 || new Set(items.map(item=>item?.ref)).size!==items.length) continue;
      const first=entry.rows.find(row=>row.ref===items[0]?.ref);
      if (entry.rows.some(item=>item.row.priority==='P0') && first?.row.priority!=='P0') continue;
      if (items.every(item=>entry.rows.some(row=>item?.ref===row.ref && row.actions.includes(item.action)))) checked[lane]=items;
    }
    const complete=Object.keys(checked).length===active.length;
    return {mode:complete?'model':'rules',state:complete?'模型摘要已核对':'模型摘要待重试',
      name:response.model,analysis:buildAnalysis(lanes,source,type,checked,response.model)};
  } catch {
    return ruleResult('模型摘要待重试');
  }
}

function countByPriority(alerts) {
  return {P0:alerts.filter(alert => alert.priority==='P0').length,P1:alerts.filter(alert => alert.priority==='P1').length};
}

export function createWarehouseNativeReview({load,read,save,generate,modelAvailable=()=>false,now=Date.now}) {
  let pending, current, opening;
  async function loadState() {
    if (current) return current;
    opening??=read().then(saved => current??=saved??{
      reports:{},history:{},observations:{},ranking:{active:'coverage',result:'观察中'},audit:[]
    }).finally(()=>{opening=null;});
    return opening;
  }
  return {
    async status() {
      const store=await loadState();
      return {schedule:reviewSchedule,live:store.live,reports:store.reports,history:Object.values(store.history).slice(-18).reverse(),
        ranking:{...store.ranking,name:strategyNames[store.ranking.active]},audit:store.audit.slice(-6).reverse(),
        modelConfigured:modelAvailable(),running:Boolean(pending)};
    },
    runDue() {
      pending??=(async () => {
        const store=await loadState();
        const time=now(), today=day(time), cycles=reviewCycles(time);
        const enabled=modelAvailable();
        const newCycles=Object.keys(cycles).filter(type => store.reports[type]?.cycle!==cycles[type] ||
          store.reports[type]?.ruleVersion!==ruleVersion);
        const {workspace,aged,sourceVersion}=await load();
        const version=[ruleVersion,today,sourceVersion,aged?.period??'pending'].join('|');
        if (!workspace.warehouse || !Array.isArray(workspace.warehouseTabs?.inventory)) throw Error('warehouse input unavailable');
        const tabs=workspace.warehouseTabs;
        const stock=shortfalls(workspace.warehouse,today,tabs.cut);
        const fees=feeReview(tabs,cycles.monthly);
        const ledgerThrough=tabs.counts.find(row=>row.period===cycles.monthly)?.end;
        const monthlyCovered=ledgerThrough===addDays(shiftMonth(cycles.monthly,1)+'-01',-1);
        const coverage={daily:stock.fresh,weekly:stock.fresh,
          monthly:monthlyCovered&&warehousePressureHasInputs(workspace.warehouse,cycles.monthly)};
        const repair=Object.keys(cycles).filter(type=>store.reports[type]?.provisional && coverage[type]);
        const publishTypes=[...new Set([...newCycles,...repair])];
        const retryTypes=Object.keys(cycles).filter(type=>{
          const report=store.reports[type];
          return !publishTypes.includes(type) && enabled && report &&
            (report.modelState==='模型待接入' || (report.modelState==='模型摘要待重试' &&
              time>=Date.parse(report.modelAttemptedAt??report.generatedAt)+modelRetry));
        });
        if (!publishTypes.length && !retryTypes.length && store.live?.sourceVersion===version) return;
        const cutoff=recentWarehouseMonths(today).at(-1);
        const observations=Object.fromEntries(Object.entries(store.observations).filter(([date])=>date.slice(0,7)>=cutoff));
        if (tabs.cut===today) {
          observations[today]=dailyObservation(tabs,stock.alerts);
        }
        const nextRanking=publishTypes.includes('weekly')&&stock.fresh?evolveWarehouseRanking(observations,store.ranking,today):store.ranking;
        const audit=nextRanking.active!==store.ranking.active
          ? [...store.audit.slice(-23),{on:today,from:strategyNames[store.ranking.active],to:strategyNames[nextRanking.active],result:nextRanking.result}]
          : store.audit;
        const shortageKeys=new Set(stock.alerts.map(row=>row.key));
        const agedSignals=tabs.cut===today?agedAlerts(aged,shortageKeys):[];
        const pressure=warehouseStoragePressure(workspace.warehouse,cycles.monthly);
        const pressureSignals=pressureAlerts(pressure,tabs.shops,sourceVersion,shortageKeys);
        const alerts=rankWarehouseAlerts([...stock.alerts,...pressureSignals,...agedSignals,...fees.alerts],nextRanking.active);
        const source={inventory:tabs.cut,orders:stock.end,agedFees:aged?.period??null,stockRiskFresh:stock.fresh,
          pressure:{period:cycles.monthly,covered:pressure.covered,pending:pressure.pending}};
        const reports={...store.reports}, history={...store.history};
        async function modelSummary(scoped,reportSource,type,provisional) {
          const result=await modelAnalysis(scoped,reportSource,type,provisional,generate,enabled);
          return {analysis:result.analysis,focus:Object.values(result.analysis).flatMap(lane=>lane.points.map(row=>row.id)),
            mode:result.mode,modelState:result.state,model:result.name,modelAttemptedAt:new Date(now()).toISOString()};
        }
        for (const type of publishTypes) {
          const scoped=type==='monthly'
            ? alerts.filter(row=>row.kind==='pressure'||row.kind==='fee'||(row.kind==='aged'&&aged.period===fees.month))
            : alerts;
          const counts=countByPriority(scoped);
          const completedAt=new Date(now()).toISOString();
          const sameCycle=store.reports[type]?.cycle===cycles[type];
          const previous=sameCycle?store.reports[type].previous:store.reports[type];
          const compare=type==='weekly' && previous?.source.stockRiskFresh && stock.fresh
            ? {previous:previous.cycle,P0:counts.P0-previous.counts.P0}
            : null;
          const provisional=!coverage[type];
          const report={type,cycle:cycles[type],ruleVersion,evidenceVersion:version,generatedAt:completedAt,counts,alerts:scoped,
            feePeriod:fees.month,totals:fees.totals,provisional,
            source,
            compare,previous:previous?{cycle:previous.cycle,source:previous.source,counts:previous.counts}:null,
            ...await modelSummary(scoped,source,type,provisional)};
          reports[type]=report;
          history[type+':'+report.cycle]={type,cycle:report.cycle,counts,generatedAt:completedAt,
            highlights:report.focus.map(id=>scoped.find(row=>row.id===id)).map(({title,shop,product,value})=>({title,shop,product,value}))};
        }
        for (const type of retryTypes) {
          const report=reports[type];
          reports[type]={...report,...await modelSummary(report.alerts,report.source,type,report.provisional)};
        }
        const trimmed=Object.fromEntries(Object.entries(history).filter(([,report])=>report.cycle.slice(0,7)>=cutoff));
        const scheduledAnalysis=reports.daily?.evidenceVersion===version?reports.daily.analysis:null;
        const analysis=scheduledAnalysis??buildAnalysis(prepareAnalysis(alerts,source,'live',false),source,'live');
        const live={type:'live',cycle:today,sourceVersion:version,generatedAt:new Date(now()).toISOString(),counts:countByPriority(alerts),
          alerts,feePeriod:fees.month,totals:fees.totals,analysis,
          source};
        const next={live,reports,history:trimmed,observations,ranking:nextRanking,audit};
        await save(next);
        current=next;
      })().finally(()=>{pending=null;});
      return pending;
    }
  };
}
