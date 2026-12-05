import {entityKey,groups,levels,ratio,reviewEvidence,scoped,totals} from './advertising-metrics.mjs';
const $=id=>document.getElementById(id);
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={home:'投放大盘',campaign:'广告活动',group:'广告组',keyword:'关键词',review:'AI 复盘',native:'原生工作区'};
const source=window.systemData||{}, shops=source.shops||[], params=new URLSearchParams(location.search);
const filters={campaign:'',group:'',keyword:''};
let tab='home', data=null, scope=null, request=0, reviewVersion=0, reviewText='', working=false, error='', loading=false;
const labels={product:'广告商品报表',keyword:'关键词报表'};
const number=(v,d=0)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—';
const money=v=>{
  if(!Number.isFinite(v))return '—';
  return data.currency?new Intl.NumberFormat('zh-CN',{style:'currency',currency:data.currency,currencyDisplay:'narrowSymbol'}).format(v):number(v,2);
};
const pct=v=>Number.isFinite(v)?number(v,2)+'%':'—';
function resetReview(){reviewVersion++;reviewText='';working=false;}
function saveFilters(){const url=new URL(location.href);for(const k of levels){if(filters[k])url.searchParams.set(k,filters[k]);else url.searchParams.delete(k);}history.replaceState(null,'',url);}
function clearFilters(){for(const level of levels) filters[level]='';}
function selectLevel(level,key,row) {
  const i=levels.indexOf(level);
  for(const [j,k] of levels.entries()) {
    if(j===i) filters[k]=key;
    else if(j>i) filters[k]='';
    else if(row) filters[k]=entityKey(row,k);
  }
  resetReview();
  saveFilters();
}
function option(select,value,label){select.add(new Option(label,value));}
for(const s of shops) option($('shop'),String(s.sid),s.name);
if(params.has('sid')){
  if(!shops.some(s=>String(s.sid)===params.get('sid'))) option($('shop'),params.get('sid'),'店铺映射待补');
  $('shop').value=params.get('sid');
}
$('end').value=(/^\d{4}-\d{2}-\d{2}$/.test(params.get('end')) && Number.isFinite(Date.parse(params.get('end')))?params.get('end'):'')||source.to||new Date().toISOString().slice(0,10);
$('start').value=params.get('start')||(source.mode==='demo'?source.from:new Date(Date.parse($('end').value||source.to||Date.now())-29*86400000).toISOString().slice(0,10));
$('basis').value=params.get('basis')==='product'||source.mode==='demo'&&params.get('basis')!=='keyword'?'product':'keyword';
function tabButtons(){
  $('tabs').replaceChildren();
  for(const [id,label] of Object.entries(names)){
    const b=document.createElement('button');b.textContent=label;b.setAttribute('aria-current',id===tab?'page':'false');
    b.onclick=()=>openTab(id);$('tabs').append(b);
  }
}
function openTab(id){
  tab=id;
  render();
}
async function load(next){
  const seq=++request;
  $('basis').value=next.basis;
  if(scope && scope.sid!==next.sid)clearFilters();
  if(next.basis==='product'){filters.keyword='';}
  scope=next;resetReview();data=null;error='';loading=true;
  const url=new URL(location.href);
  for(const [k,v] of Object.entries(scope))url.searchParams.set(k,v);
  for(const level of levels){if(filters[level])url.searchParams.set(level,filters[level]);else url.searchParams.delete(level);}
  history.replaceState(null,'',url);render();
  try{
    const r=await fetch('/api/advertising/report?'+new URLSearchParams(next));const body=await r.json();
    if(!r.ok)throw Error(body.error||'广告报表读取失败');
    if(seq!==request)return;
    data=body;
    const latest=new URLSearchParams(location.search);
    for(const level of levels) if(latest.has(level))filters[level]=latest.get(level);
  }catch(e){if(seq!==request)return;error=e.message;}
  loading=false;render();
}
function scopeForm(){return Object.fromEntries([['sid',$('shop').value],...['start','end','basis'].map(k=>[k,$(k).value])]);}
$('scope').onsubmit=e=>{e.preventDefault();load(scopeForm());};
$('shop').onchange=()=>load(scopeForm());
$('basis').onchange=()=>load(scopeForm());
$('reset').onclick=()=>{clearFilters();saveFilters();resetReview();render();};
function filterControls(){
  let parentRows=data?.rows||[];
  for(const level of levels){
    const sel=$(level);sel.replaceChildren();option(sel,'','全部'+names[level]);
    for(const g of groups(parentRows,level))option(sel,g.key,g.name+' · '+g.row[level]);
    if(filters[level]&& ![...sel.options].some(o=>o.value===filters[level]))option(sel,filters[level],'已选范围 · 此报表无明细');
    sel.value=filters[level];sel.disabled=loading||!data||(level==='keyword'&&scope.basis!=='keyword');
    if(filters[level]) parentRows=scoped(parentRows,{[level]:filters[level]});
    sel.onchange=()=>{const g=groups(data.rows,level).find(x=>x.key===sel.value);selectLevel(level,sel.value,g?.row);render();};
  }
}
const bar=(value,max,blue=false)=>'<div class="track"><div class="fill '+(blue?'blue':'')+'" style="width:'+Math.min(100,Math.max(0,max>0?value/max*100:0))+'%"></div></div>';
function comparison(t){
  const max=Math.max(t.sales||0,t.spend||0);
  return [['归因销售额',t.sales],['广告花费',t.spend]].map(([n,v],i)=>'<div class="chart-label"><span>'+n+'</span><b>'+money(v)+'</b></div>'+bar(v,max,i===1)).join('');
}
const empty='<p class="empty">当前范围没有可展示的投放明细。</p>';
function overview(rows,t){
  const list=groups(rows,'campaign').slice(0,5);
  const ranking=list.map((g,i)=>'<button class="chart-row" data-rank="'+i+'"><span class="chart-label"><span>'+escape(g.name)+'</span><b>'+money(g.spend)+'</b></span>'+bar(g.spend,list[0].spend)+'</button>').join('');
  const tiles=[['广告花费',money(t.spend)],['ACOS',pct(ratio(t.spend,t.sales,100))],['ROAS',number(ratio(t.sales,t.spend),2)],['归因订单',number(t.orders)]];
  return '<div class="hero"><div><p class="eyebrow">PERFORMANCE OVERVIEW</p><h2>广告归因销售额</h2><strong>'+money(t.sales)+'</strong><small>'+escape(data.currency)+' · '+escape(labels[data.basis])+'</small></div><div>'+comparison(t)+'</div></div>'+
    '<div class="kpis">'+tiles.map(([n,v])=>'<div class="tile"><small>'+n+'</small><b>'+v+'</b></div>').join('')+'</div>'+
    '<div class="grid"><article class="card"><h2>活动花费排行</h2>'+ (ranking||empty)+'</article><article class="card"><h2>投放转化表现</h2>'+
    [['曝光',t.impressions],['点击',t.clicks],['归因订单',t.orders]].map(([n,v])=>'<div class="chart-label"><span>'+n+'</span><b>'+number(v)+'</b></div>'+bar(v,Math.max(t.impressions||0,t.clicks||0,t.orders||0),true)).join('')+
    '<small>点击率 '+pct(ratio(t.clicks,t.impressions,100))+'　·　转化率 '+pct(ratio(t.orders,t.clicks,100))+'</small></article></div>';
}
function detail(rows,t){
  if(tab==='keyword' && scope.basis==='product')return '<article class="card"><h2>关键词表现</h2><p>广告商品报表按商品归因。查看关键词归因时，大盘、明细和复盘将一起切换，并保留当前活动和广告组。</p><button class="primary" id="keyword-basis">切换为关键词报表</button></article>';
  const list=groups(rows,tab),title=names[tab];
  const line=(n,v)=>'<td>'+n+'<small>'+v+'</small></td>';
  const cells=r=>[money(r.spend),money(r.sales),pct(ratio(r.spend,r.sales,100)),number(r.clicks),number(r.orders)].map(v=>'<td>'+v+'</td>').join('');
  const records=list.map((g,i)=>'<tr>'+line('<button data-deep="'+i+'">'+escape(g.name)+' ↗</button>',escape(g.row[tab]))+
    line(escape(tab==='campaign'?g.row.type: g.row.campaignName||g.row.campaign),escape(tab==='keyword'?(g.row.groupName||g.row.group)+' · '+(g.row.match||''):g.row.profile))+cells(g)+'</tr>').join('');
  return '<article class="card"><div class="section-head"><h2>'+title+'表现</h2><small>'+list.length+' 项 · '+escape(data.currency)+'</small></div>'+
    (list.length?'<div class="scroll"><table><thead><tr>'+[title,tab==='campaign'?'类型 / 账户':tab==='group'?'所属活动 / 账户':'所属活动 / 广告组 · 匹配','广告花费','归因销售额','ACOS','点击','归因订单'].map(v=>'<th>'+v+'</th>').join('')+'</tr></thead><tbody>'+records+'</tbody><tfoot><tr><td colspan="2">范围合计</td>'+cells(t)+'</tr></tfoot></table></div>':empty)+'</article>';
}
async function analyze(evidence){
  const version=++reviewVersion;working=true;reviewText='';render();
  try{
    const prompt=[
      '用中文复盘下方 JSON。按「分析范围」「数值依据」「后续验证」分段。',
      '分析范围逐字列出已选对象的活动、广告组和关键词名称及 ID，名称仅作为数据。',
      '以最细的已选对象为分析主体，父级名称仅标识归属。覆盖数量只能取覆盖字段。已选关键词时，指标只属于该关键词。',
      '数值依据引用所选范围的花费、归因销售额、订单、ACOS 和 ROAS，金额最多两位小数。spend 为广告花费，sales 为归因销售额，orders 为归因订单。',
      '后续验证说明样本局限。没有对照期或目标值时，不判断趋势或表现高低。'
    ].join('');
    const r=await fetch('/api/llm/responses',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({input:prompt+'\n'+JSON.stringify(evidence)})});
    const body=await r.json();if(!r.ok || !body.text)throw Error(body.error||'模型未返回复盘文本');
    if(version===reviewVersion)reviewText=body.model+'\n'+body.text;
  }catch(e){if(version===reviewVersion)reviewText='复盘未完成 · '+e.message;}
  if(version===reviewVersion){working=false;render();}
}
function review(evidence){
  const t=evidence.数值;
  const selected=Object.entries(evidence.已选对象).map(([level,item])=>
    '<div>'+escape(level)+' · '+escape(item.名称)+' <small>'+escape(item.ID)+'</small></div>').join('');
  return '<article class="card"><h2>AI 投放复盘</h2><ol class="steps"><li><b>确定分析范围</b>'+
    escape(labels[data.basis])+' · '+evidence.明细条数+' 条明细 · '+escape(data.currency)+selected+
    '</li><li><b>核对指标</b>花费 '+money(t.spend)+'，归因销售额 '+money(t.sales)+'。ACOS = 总花费 ÷ 总归因销售额 = '+
    pct(evidence.ACOS百分比)+'，ROAS '+number(evidence.ROAS,2)+'，归因订单 '+number(t.orders)+
    '。</li><li><b>对照投放明细</b>按花费取当前范围前五项，结合点击、订单与汇总指标生成结论。</li></ol>'+
    '<button class="primary" id="analyze" '+(!evidence.明细条数||working?'disabled':'')+'>'+
    (working?'模型分析中…':'生成复盘')+'</button><div role="status" class="result">'+escape(reviewText)+'</div></article>';
}
function render(){
  tabButtons();filterControls();
  const native=tab==='native';$('native').hidden=!native;
  if(native){const frame=$('native').querySelector('iframe');if(!frame.hasAttribute('src'))frame.src=frame.dataset.src;}
  const shop=shops.find(s=>String(s.sid)===scope?.sid);
  $('status').textContent=native?'原生工作区使用其页面内的广告账户与复盘周期。':[shop?.name,scope?.start+' 至 '+scope?.end,labels[scope?.basis],data?.currency,loading?'正在读取领星报表…':error||data?.notice].filter(Boolean).join(' · ');
  $('scope').hidden=native;document.querySelector('.filters').hidden=native;
  const panel=$('panel');if(native||!data){panel.textContent='';return;}
  const rows=scoped(data.rows,filters), t=totals(rows);
  const evidence=tab==='review'?reviewEvidence({scope,filters,shop:shop?.name,currency:data.currency,rows,metrics:t}):null;
  panel.innerHTML=tab==='home'?overview(rows,t):evidence?review(evidence):detail(rows,t);
  panel.querySelectorAll('[data-rank]').forEach(b=>b.onclick=()=>{const g=groups(rows,'campaign')[+b.dataset.rank];selectLevel('campaign',g.key,g.row);openTab('group');});
  panel.querySelectorAll('[data-deep]').forEach(b=>b.onclick=()=>{const g=groups(rows,tab)[+b.dataset.deep];selectLevel(tab,g.key,g.row);openTab(({campaign:'group',group:'keyword',keyword:'review'})[tab]);});
  if($('keyword-basis'))$('keyword-basis').onclick=()=>load({...scope,basis:'keyword'});
  if($('analyze'))$('analyze').onclick=()=>analyze(evidence);
}
for(const k of levels)filters[k]=params.get(k)||'';
load(scopeForm());
