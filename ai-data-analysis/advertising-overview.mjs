import {groups,levels,ratio,totals} from './advertising-metrics.mjs';

const labels={campaign:'广告活动',group:'广告组',keyword:'关键词'};
const destinations={campaign:'group',group:'keyword',keyword:'review'};
const rankMetrics={spend:'广告花费',sales:'归因销售额',orders:'归因订单'};
const types={sp:['SP','商品推广'],sb:['SB','品牌推广'],sd:['SD','展示型推广'],sbv:['SBV','品牌视频'],other:['其他','其他或未标记']};
const typeCodes={sponsoredproducts:'sp',sponsoredbrands:'sb',sponsoreddisplay:'sd',sponsoredbrandsvideo:'sbv'};
const text=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=(value,digits=0)=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:digits}):'—';
const pct=value=>Number.isFinite(value)?number(value,2)+'%':'—';
const extent=values=>Math.max(0,...values.filter(Number.isFinite));
const width=(value,max)=>Number.isFinite(value)&&max>0?Math.max(0,Math.min(100,value/max*100)):0;

function adType(value){
  const code=String(value??'').toLowerCase().replace(/[^a-z]/g,'');
  return Object.hasOwn(types,code)?code:typeCodes[code]??'other';
}

export function overviewData(rows,metrics,scope,filters){
  const {spend,sales,orders,clicks,impressions}=metrics;
  const kept=levels.filter(level=>level!=='keyword'||scope.basis==='keyword');
  const depth=kept.findIndex(level=>!filters[level]);
  const level=kept[depth<0?kept.length-1:depth];
  const typeRows=Object.groupBy(rows,row=>adType(row.type));
  const sources=Object.keys(types).filter(code=>typeRows[code]).map(code=>({code,...totals(typeRows[code])}));
  const path=kept.filter(key=>filters[key]).map(key=>rows[0]&&(rows[0][key+'Name']||rows[0][key])).filter(Boolean);
  return {level,path,ranking:groups(rows,level),sources,acos:ratio(spend,sales,100),roas:ratio(sales,spend),
    ctr:ratio(clicks,impressions,100),cvr:ratio(orders,clicks,100),cpc:ratio(spend,clicks),cpa:ratio(spend,orders)};
}

function amountChart({sales,spend},money){
  const max=extent([sales,spend]);
  const columns=[['归因销售额',sales,'sales'],['广告花费',spend,'spend']];
  return '<figure class="overview-amount" aria-label="归因销售额与广告花费对比"><figcaption><strong>销售额与花费</strong></figcaption>'+
    '<div class="overview-amount-plot"><div class="overview-axis" aria-hidden="true">'+
    (max>0?[max,max/2,0].map(value=>'<span>'+text(money(value))+'</span>').join(''):'')+'</div>'+
    '<div class="overview-columns">'+columns.map(([label,value,tone])=>'<div class="overview-column" data-tone="'+tone+'">'+
      '<div class="overview-column-stage" aria-hidden="true"><span style="--bar:'+width(value,max)+'%"></span></div>'+
      '<div class="overview-column-label"><span>'+label+'</span><b>'+text(money(value))+'</b></div></div>').join('')+'</div></div></figure>';
}

function funnel(metrics,derived){
  const stages=[['曝光',metrics.impressions],['点击',metrics.clicks],['归因订单',metrics.orders]];
  const rates=[['点击率',derived.ctr],['转化率',derived.cvr]];
  return '<article class="card overview-card overview-funnel"><h2>投放转化漏斗</h2><ol>'+stages.map(([label,value],index)=>
    '<li>'+(index?'<div class="overview-funnel-rate"><span aria-hidden="true">↓</span>'+rates[index-1][0]+
      ' <b>'+pct(rates[index-1][1])+'</b></div>':'')+
    '<div class="overview-stage"><span>'+label+'</span><strong>'+number(value)+'</strong></div></li>').join('')+'</ol></article>';
}

function distribution(sources,metrics,money){
  const series=['spend','sales'];
  const complete=key=>Number.isFinite(metrics[key])&&metrics[key]>0&&sources.every(row=>Number.isFinite(row[key])&&row[key]>=0);
  if(!sources.length)return '';
  return '<article class="card overview-card overview-mix"><h2>广告类型构成</h2><div class="overview-mix-charts">'+series.map(key=>
    '<div class="overview-mix-line"><div><span>'+rankMetrics[key]+'</span><b>'+text(money(metrics[key]))+'</b></div>'+
    '<div class="overview-stack" aria-hidden="true">'+(complete(key)?sources.map(row=>
      '<i data-type="'+row.code+'" style="--bar:'+width(row[key],metrics[key])+'%"></i>').join(''):'')+'</div></div>').join('')+'</div>'+
    '<ul class="overview-mix-legend">'+sources.map(row=>'<li data-type="'+row.code+'"><i aria-hidden="true"></i><strong>'+
      types[row.code][0]+'</strong><span>'+types[row.code][1]+'</span><small>花费 '+(complete('spend')?pct(ratio(row.spend,metrics.spend,100)):'—')+
      ' · 销售额 '+(complete('sales')?pct(ratio(row.sales,metrics.sales,100)):'—')+'</small></li>').join('')+'</ul></article>';
}

export function mountAdvertisingOverview(root,{rows,metrics,scope,filters,basisLabel,currency,money,onDrill,alerts=''}){
  const derived=overviewData(rows,metrics,scope,filters);
  const {level,ranking,path}=derived;
  const tiles=[['广告花费',money(metrics.spend),'spend'],['归因订单',number(metrics.orders),'sales'],
    ['点击率',pct(derived.ctr),'click'],['转化率',pct(derived.cvr),'sales'],
    ['平均点击成本',money(derived.cpc),'spend'],['单均广告成本',money(derived.cpa),'spend']];
  root.innerHTML='<section class="overview" aria-label="投放大盘">'+
    '<article class="overview-banner"><div class="overview-main"><p class="overview-path">'+text(path.join(' / ')||'全部投放')+'</p>'+
    '<h2>广告归因销售额</h2><strong class="overview-sale">'+text(money(metrics.sales))+'</strong><p class="overview-unit">'+
    text([currency,basisLabel].filter(Boolean).join(' · '))+'</p><dl class="overview-efficiency">'+
    '<div><dt>ROAS</dt><dd>'+number(derived.roas,2)+(Number.isFinite(derived.roas)?'<small> ×</small>':'')+'</dd></div>'+
    '<div><dt>ACOS</dt><dd>'+pct(derived.acos)+'</dd></div></dl></div>'+amountChart(metrics,money)+'</article>'+
    '<dl class="overview-kpis">'+tiles.map(([label,value,tone])=>'<div data-tone="'+tone+'"><dt>'+label+'</dt><dd>'+text(value)+'</dd></div>').join('')+'</dl>'+
    '<div class="overview-grid"><article class="card overview-card overview-ranking"><div class="section-head"><div><h2>'+labels[level]+'表现</h2>'+
    '<p class="sub">'+number(ranking.length)+' 个'+labels[level]+(ranking.length>6?' · 前 6 项':'')+'</p></div>'+
    (ranking.length?'<div class="overview-switch" aria-label="排行指标">'+Object.entries(rankMetrics).map(([key,label])=>
      '<button type="button" aria-pressed="'+(key==='spend')+'" data-overview-metric="'+key+'">'+label+'</button>').join('')+'</div>':'')+
    '</div><div class="overview-ranks"></div></article>'+funnel(metrics,derived)+'</div>'+
    distribution(derived.sources,metrics,money)+alerts+'</section>';

  const list=root.querySelector('.overview-ranks');
  function paintRanking(metric){
    const sorted=[...ranking].sort((a,b)=>(b[metric]??-Infinity)-(a[metric]??-Infinity)).slice(0,6);
    const max=extent(sorted.map(item=>item[metric]));
    list.innerHTML=sorted.length?'<ol>'+sorted.map(({name,...item},index)=>{
      const value=text(metric==='orders'?number(item[metric]):money(item[metric]));
      const tone=' data-tone="'+(metric==='orders'?'click':metric)+'"';
      const start=onDrill?'<button type="button" data-rank-index="'+index+'" aria-label="查看'+text(name)+' · '+rankMetrics[metric]+' '+value+'"':'<div';
      return '<li>'+start+' class="overview-rank-row"'+tone+'><span><b title="'+text(name)+'">'+text(name)+'</b><strong>'+value+'</strong>'+
        (onDrill?'<i aria-hidden="true">↗</i>':'')+'</span><span class="overview-rank-track" aria-hidden="true"><i style="--bar:'+
        width(item[metric],max)+'%"></i></span>'+(onDrill?'</button>':'</div>')+'</li>';
    }).join('')+'</ol>':
      '<p class="empty">当前范围没有可展示的投放明细。</p>';
    for(const button of list.querySelectorAll('[data-rank-index]'))button.onclick=()=>onDrill(level,sorted[Number(button.dataset.rankIndex)],destinations[level]);
  }
  for(const button of root.querySelectorAll('[data-overview-metric]'))button.onclick=()=>{
    for(const item of root.querySelectorAll('[data-overview-metric]'))item.setAttribute('aria-pressed',String(item===button));
    paintRanking(button.dataset.overviewMetric);
  };
  paintRanking('spend');
}
