const labels={live:'最新预警',daily:'日报',weekly:'周报',monthly:'月报'};
const levelNames={P0:'立即处理',P1:'优先跟进'};
const laneNames={shortage:'断货预警',storage:'仓容与清货'};
const datetime=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'America/Los_Angeles',dateStyle:'short',timeStyle:'short'
});
const number=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const reportSnapshot=report=>(report?.sourceVersion??report?.evidenceVersion)?.split('|')[2];

function element(tag,text,className){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(className)node.className=className;
  return node;
}

function alertLink(alert,report){
  const url=new URL('./warehouse.html',location.href);
  const month=new URL(location.href).searchParams.get('month');
  if(month)url.searchParams.set('month',month);
  const snapshot=reportSnapshot(report);
  if(snapshot)url.searchParams.set('snapshot',snapshot);
  for(const [name,value] of Object.entries(alert.target))url.searchParams.set(name,value);
  return url;
}

function alertRow(alert,report){
  const item=element('li',null,'wh-review-alert');
  const link=element('a',alert.shop+(alert.product?' · '+alert.product:''));
  link.href=alertLink(alert,report);
  const statement=element('p',alert.title+' · '+alert.value,'wh-review-signal');
  const scope=element('p',alert.evidence,'wh-card__desc');
  item.append(link,statement,scope,element('p',alert.action,'wh-review-action'));
  return item;
}

export function groupWarehouseReviewAlerts(alerts) {
  const groups={shortage:{P0:[],P1:[]},storage:{P0:[],P1:[]}};
  for(const alert of alerts){
    if(Object.hasOwn(levelNames,alert.priority))groups[alert.kind==='shortage'?'shortage':'storage'][alert.priority].push(alert);
  }
  return groups;
}

function emptyAlertMessage(lane,level,report) {
  if(lane==='shortage' && report.type==='monthly')return '断货预警见最新预警、日报或周报。';
  if(lane==='shortage' && !report.source.stockRiskFresh)return '订单或库存待更新。';
  if(lane==='storage' && level==='P0' && report.source.pressure && !report.source.pressure.covered)return '仓储费或净销售额待核。';
  return '本期无此级别提醒。';
}

function priorityGroup(lane,level,items,report,expanded,onToggle){
  const group=element('section',null,'wh-review-priority wh-review-priority--'+level.toLowerCase());
  group.dataset.reviewCard=lane+'-'+level;
  group.id='review-card-'+lane+'-'+level;
  group.tabIndex=-1;
  const heading=element('h4',null,'wh-review-level');
  heading.append(element('span',level,'wh-review-badge'),element('span',levelNames[level]),element('strong',items.length+' 项'));
  group.append(heading);
  if(!items.length){
    group.append(element('p',emptyAlertMessage(lane,level,report),'wh-review-empty'));
    return group;
  }
  const list=element('ul',null,'wh-review-alerts');
  list.append(...(expanded?items:items.slice(0,3)).map(alert=>alertRow(alert,report)));
  group.append(list);
  if(items.length>3){
    const toggle=element('button',expanded?'收起':'查看全部 '+items.length+' 项','wh-btn wh-btn--ghost wh-btn--sm');
    toggle.type='button';
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.setAttribute('aria-label',laneNames[lane]+' '+level+' '+toggle.textContent);
    toggle.addEventListener('click',onToggle);
    group.append(toggle);
  }
  return group;
}

function activeSummary(report){
  if(report.type==='monthly'){
    return report.feePeriod+' 已结算实扣 · '+(report.totals.map(row=>
      row.currency+' 常规 '+number.format(row.regular/100)+' / 长期 '+number.format(row.aged/100)).join(' · ')||'待补');
  }
  return report.compare
    ? '较 '+report.compare.previous+'，P0 '+(report.compare.P0>0?'+':'')+report.compare.P0+' 项。'
    : '';
}

function laneAnalysis(lane,report,modelConfigured) {
  const block=element('div',null,'wh-review-brief');
  const analysis=report.analysis?.[lane];
  const badge=analysis?.mode==='model'?'模型分析':modelConfigured?'规则分析':'规则分析 · 模型待接入';
  const title=lane==='shortage'?'断货分析':'仓容与清货分析';
  block.append(element('h4',title),element('span',badge,'wh-meta-pill'));
  if (!analysis) {
    block.append(element('p','等待分组分析。','wh-card__desc'));
    return block;
  }
  const list=element('ul');
  for(const point of analysis.points){
    const row=report.alerts.find(alert=>alert.id===point.id);
    if(!row)continue;
    const item=element('li');
    const link=element('a',row.shop+' · '+row.product);
    link.href=alertLink(row,report);
    item.append(link,element('span',row.value+'。'+point.action));
    list.append(item);
  }
  if(list.childElementCount)block.append(list);
  if(analysis.gap)block.append(element('p',analysis.gap,'wh-card__desc'));
  else if(!list.childElementCount)block.append(element('p','本期没有可分析的告警。','wh-card__desc'));
  return block;
}

function openHistory(row){
  const entry=element('details');
  entry.append(element('summary',labels[row.type]+' '+row.cycle+' · P0 '+row.counts.P0+' · P1 '+row.counts.P1));
  for(const point of row.highlights??[])entry.append(element('p',[point.shop,point.product,point.title,point.value].join(' · ')));
  return entry;
}

function renderHomeRisk(status) {
  const panel=document.getElementById('whHeroReview');
  if(!panel)return;
  panel.hidden=false;
  const report=status.live;
  const pageSnapshot=window.systemData?.warehouseVersion;
  const matched=Boolean(pageSnapshot && reportSnapshot(report)===pageSnapshot);
  const meta=document.getElementById('whHeroReviewMeta');
  meta.textContent=report ? [matched?'全仓':'最近一次全仓复盘（独立批次）',
    datetime.format(new Date(report.generatedAt))+'（洛杉矶）',
    !report.source.stockRiskFresh&&report.source.inventory?'断货预警库存截至 '+report.source.inventory:'',
    !report.source.pressure?.covered?'仓压 P0 数据待核':''].filter(Boolean).join(' · ') : '等待首轮全仓复盘。';
  const link=panel.querySelector('[data-review-shortcut]');
  const url=new URL(location.href);
  url.searchParams.set('panel','review');
  url.searchParams.set('ui','v2');
  if(pageSnapshot)url.searchParams.set('snapshot',pageSnapshot);
  url.hash='';
  link.href=url;
  const groups=groupWarehouseReviewAlerts(report?.alerts ?? []);
  const storageP1Ready=report?.source.inventory===report?.cycle && report?.source.agedFees && report.totals?.length;
  const badges=Object.entries(groups).flatMap(([lane,levels])=>Object.entries(levels).map(([level,rows])=>{
    const target=new URL(url);
    target.hash='review-card-'+lane+'-'+level;
    const card=element('a',null,'wh-risk-count wh-risk-count--'+level.toLowerCase());
    card.href=target;
    card.dataset.panelShortcut='review';
    const ready=report && (lane==='shortage'?report.source.stockRiskFresh:
      level==='P1'?storageP1Ready:report.source.pressure?.covered);
    card.append(element('span',laneNames[lane]),element('small',level,'wh-review-badge'),
      element('strong',rows.length || (ready?'0':'待核')));
    return card;
  }));
  document.getElementById('whHeroReviewCounts').replaceChildren(...badges);
}

function renderReviewInputs(host,report) {
  const source=report?.source;
  host.hidden=!source;
  if(!source)return;
  const pressure=source.pressure;
  const period=report.feePeriod??pressure?.period??source.agedFees;
  const readiness=pressure?.covered?(pressure.pending?pressure.pending+' 组待核':'已具备对账数据'):'仓储费或销售额待核';
  host.replaceChildren(...[
    ['库存快照',source.inventory??'待补'],['订单截至',source.orders??'待补'],['仓储费用账期',period??'待补'],
    ['复盘状态',report.provisional?'待来源补齐':readiness]
  ].map(([label,value])=>{
    const row=element('div');
    row.append(element('dt',label),element('dd',value));
    return row;
  }));
}

const root=typeof document==='undefined'?null:document.getElementById('warehouseNativeReview');
if(root&&window.systemData?.warehouseNativeReview&&!new URLSearchParams(location.search).has('view')){
  const chooser=document.getElementById('whReviewCycle');
  const run=document.getElementById('whReviewRun');
  const summary=document.getElementById('whReviewSummary');
  const inputs=document.getElementById('whReviewInputs');
  const priorities=document.getElementById('whReviewPriorities');
  const evolution=document.getElementById('whReviewEvolution');
  const audit=document.getElementById('whReviewAudit');
  const history=document.getElementById('whReviewHistory');
  const historyRows=document.getElementById('whReviewHistoryRows');
  const expanded=new Set();
  let status,signature,focusedLink;
  root.hidden=false;

  function render(){
    if(!status)return;
    const report=chooser.value==='live'?status.live:status.reports[chooser.value];
    renderReviewInputs(inputs,report);
    if(!report){
      run.textContent=status.running?'正在生成复盘报告…':'等待首轮复盘。';
      summary.hidden=true;
      priorities.replaceChildren();
    }else{
      const mode=report.modelState||(status.modelConfigured?'后台规则预警':'后台规则预警 · 模型待接入');
      const inventory='库存 '+(report.source.inventory??'待补');
      const orders='订单 '+(report.source.orders??'待补');
      const pressure=report.source.pressure;
      const readiness=pressure && (!pressure.covered || pressure.pending)
        ? '仓储压力 '+pressure.period+' '+(pressure.covered?pressure.pending+' 组待核':'数据待核') : '';
      run.textContent=['全仓','生成 '+datetime.format(new Date(report.generatedAt))+'（洛杉矶）',inventory,orders,readiness,mode].filter(Boolean).join(' · ');
      summary.textContent=activeSummary(report);
      summary.hidden=!summary.textContent;
      const groups=groupWarehouseReviewAlerts(report.alerts);
      priorities.replaceChildren(...Object.entries(groups).map(([lane,levels])=>{
        const section=element('section',null,'wh-review-lane');
        const heading=element('h3',laneNames[lane],'wh-review-lane__title');
        heading.id='whReviewLane-'+lane;
        section.setAttribute('aria-labelledby',heading.id);
        const cards=element('div',null,'wh-review-priorities');
        cards.append(...Object.entries(levels).map(([level,items])=>{
          const key=lane+'-'+level;
          return priorityGroup(lane,level,items,report,expanded.has(key),()=>{
            if(expanded.has(key))expanded.delete(key);else expanded.add(key);
            render();
            priorities.querySelector('[data-review-card="'+key+'"] button')?.focus();
          });
        }));
        section.append(heading,laneAnalysis(lane,report,status.modelConfigured),cards);
        return section;
      }));
      const hash=location.hash;
      if(hash!==focusedLink&&hash.startsWith('#review-card-')&&!root.closest('[hidden]')) {
        document.getElementById(hash.slice(1))?.focus();
        focusedLink=hash;
      }
    }
    const ranking=status.ranking;
    evolution.textContent='当前排序 '+ranking.name+' · '+ranking.result+' · 训练 '+(ranking.readyTraining??0)+'/14 日 · 验证 '+(ranking.readyHoldout??0)+'/7 日';
    audit.replaceChildren(...status.audit.map(row=>element('p',row.on+' · '+row.result+' · '+row.from+' → '+row.to)));
    history.hidden=!status.history.length;
    historyRows.replaceChildren(...status.history.map(openHistory));
  }

  async function load(){
    try{
      const response=await fetch('/api/warehouse-ai-review');
      if(!response.ok)throw Error();
      const value=await response.json();
      const version=JSON.stringify([value.live?.generatedAt,Object.values(value.reports).map(report=>[report.generatedAt,report.modelAttemptedAt]),value.modelConfigured]);
      if(version===signature && status?.running===value.running)return;
      signature=version;
      status=value;
      renderHomeRisk(status);
      render();
    }catch{
      if(!status) {
        run.textContent='复盘服务暂不可用。';
        renderHomeRisk({});
        document.getElementById('whHeroReviewMeta').textContent=run.textContent;
      }
    }
  }
  chooser.addEventListener('change',()=>{expanded.clear();render();});
  void load();
  setInterval(load,30_000);
}
