const labels={live:'最新预警',daily:'日报',weekly:'周报',monthly:'月报'};
const levelNames={P0:'立即处理',P1:'优先跟进'};
const datetime=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'America/Los_Angeles',dateStyle:'short',timeStyle:'short'
});
const number=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});

function element(tag,text,className){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(className)node.className=className;
  return node;
}

function alertLink(alert){
  const url=new URL('./warehouse.html',location.href);
  const month=new URL(location.href).searchParams.get('month');
  if(month)url.searchParams.set('month',month);
  for(const [name,value] of Object.entries(alert.target))url.searchParams.set(name,value);
  return url;
}

function alertRow(alert){
  const item=element('li',null,'wh-review-alert');
  const link=element('a',alert.shop+(alert.product?' · '+alert.product:''));
  link.href=alertLink(alert);
  const statement=element('p',alert.title+' · '+alert.value,'wh-review-signal');
  const scope=element('p',alert.evidence,'wh-card__desc');
  item.append(link,statement,scope,element('p',alert.action,'wh-review-action'));
  return item;
}

function priorityGroup(level,report,expanded,onToggle){
  const items=report.alerts.filter(alert=>alert.priority===level);
  const group=element('section',null,'wh-review-priority wh-review-priority--'+level.toLowerCase());
  const heading=element('h3',null,'wh-review-level');
  heading.append(element('span',level,'wh-review-badge'),element('span',levelNames[level]),element('strong',items.length+' 项'));
  group.append(heading);
  const pressure=items.filter(alert=>alert.kind==='pressure');
  if (level==='P0' && pressure.length) {
    group.append(element('p','仓储压力 '+pressure.length+' 项 · 缺货 '+(items.length-pressure.length)+' 项','wh-review-signal'));
  }
  if(!items.length){
    const empty=level==='P0'&&!report.source.stockRiskFresh&&report.type!=='monthly'?'订单或库存未达到取数条件，等待快照。':'本期无此级别提醒。';
    group.append(element('p',empty,'wh-review-empty'));
    return group;
  }
  const list=element('ul',null,'wh-review-alerts');
  const preview=items.slice(0,3);
  if (pressure.length && !preview.some(row=>row.kind==='pressure')) preview[2]=pressure[0];
  list.append(...(expanded?items:preview).map(alertRow));
  group.append(list);
  if(items.length>3){
    const toggle=element('button',expanded?'收起':'查看全部 '+items.length+' 项','wh-btn wh-btn--ghost wh-btn--sm');
    toggle.type='button';
    toggle.setAttribute('aria-expanded',String(expanded));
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
  const keyPoints=report.focus.flatMap(id=>{
    const row=report.alerts.find(item=>item.id===id);
    return row?[row.shop+' '+row.product+' '+row.value]:[];
  });
  const comparison=report.compare
    ? '较 '+report.compare.previous+'，P0 '+(report.compare.P0>0?'+':'')+report.compare.P0+' 项。'
    : '';
  return comparison+(keyPoints.length?'优先看 '+keyPoints.join('；')+'。':'库存、费用与畅销 SKU 已按当前覆盖复核。');
}

function openHistory(row){
  const entry=element('details');
  entry.append(element('summary',labels[row.type]+' '+row.cycle+' · P0 '+row.counts.P0+' · P1 '+row.counts.P1));
  for(const point of row.highlights??[])entry.append(element('p',[point.shop,point.product,point.title,point.value].join(' · ')));
  return entry;
}

const root=document.getElementById('warehouseNativeReview');
if(root&&window.systemData?.warehouseNativeReview){
  const chooser=document.getElementById('whReviewCycle');
  const run=document.getElementById('whReviewRun');
  const summary=document.getElementById('whReviewSummary');
  const priorities=document.getElementById('whReviewPriorities');
  const evolution=document.getElementById('whReviewEvolution');
  const audit=document.getElementById('whReviewAudit');
  const history=document.getElementById('whReviewHistory');
  const historyRows=document.getElementById('whReviewHistoryRows');
  const expanded=new Set();
  let status,signature;
  root.hidden=false;

  function render(){
    if(!status)return;
    const report=chooser.value==='live'?status.live:status.reports[chooser.value];
    if(!report){
      run.textContent=status.running?'正在生成复盘报告…':'等待首轮复盘。';
      summary.hidden=true;
      priorities.replaceChildren();
    }else{
      const mode=report.modelState||(status.modelConfigured?'后台规则预警':'后台规则预警 · 模型待接入');
      const inventory='库存 '+report.source.inventory;
      const orders='订单 '+(report.source.orders??'待补');
      const pressure=report.source.pressure;
      const readiness=pressure && (!pressure.covered || pressure.pending)
        ? '仓储压力 '+pressure.period+' '+(pressure.covered?pressure.pending+' 组待核':'数据待核') : '';
      run.textContent=['全仓','生成 '+datetime.format(new Date(report.generatedAt))+'（洛杉矶）',inventory,orders,readiness,mode].filter(Boolean).join(' · ');
      summary.textContent=activeSummary(report);
      summary.hidden=false;
      priorities.replaceChildren(...Object.keys(levelNames).map(level=>priorityGroup(level,report,expanded.has(level),()=>{
        if(expanded.has(level))expanded.delete(level);else expanded.add(level);
        render();
        priorities.querySelector('.wh-review-priority--'+level.toLowerCase()+' button')?.focus();
      })));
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
      render();
    }catch{
      if(!status)run.textContent='复盘服务暂不可用。';
    }
  }
  chooser.addEventListener('change',()=>{expanded.clear();render();});
  void load();
  setInterval(load,30_000);
}
