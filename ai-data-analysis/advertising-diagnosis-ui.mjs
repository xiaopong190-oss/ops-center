import {adDiagnosisScope,amazonProductUrl,diagnosisOptions,diagnosisPrompt,parseDiagnosisDecision} from './advertising-diagnosis.mjs';

const states=new Map();
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=(v,d=0)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—';
const percent=v=>Number.isFinite(v)?number(v,2)+'%':'—';
const money=(v,c)=>Number.isFinite(v)?number(v,2)+(c?' '+esc(c):''):'—';
const time=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'});
const readTime=v=>Number.isFinite(Date.parse(v))?time.format(new Date(v)):'—';
const names={'1':'投放商品关联','2':'Listing 基本属性','3':'链接全量流量与转化','4':'类目与 BSR 快照',
  '5':'当前广告搜索词','6':'链接关联 SP 搜索词','7':'ABA 市场搜索词份额','8':'类目转化与来源覆盖','8a':'链接自然词流量得分'};
const status={ok:'已取证',missing:'暂无证据',unavailable:'读取失败'};
const entries=items=>'<dl class="diagnosis-facts">'+items.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(label=>'<th scope="col">'+label+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(value=>'<td>'+value+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const pv=value=>esc(value||'—');
const wordKey=value=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');

function terms(data,note){
  return '<p class="sub">'+note+'。共 '+number(data.count)+' 个文本词，'+number(data.clicks)+' 次点击。下表按点击排序，最多显示 15 个。</p>'+
    table(['搜索词','点击','归因订单','广告 CVR','点击占比'],data.words.map(word=>[esc(word.query),number(word.clicks),
      number(word.orders),percent(word.cvr),'<span class="diagnosis-share"><meter max="100" min="0" value="'+
        (word.clickShare??0)+'" aria-label="点击占比"></meter>'+percent(word.clickShare)+'</span>']));
}

function showStep(card,dataHtml=''){
  const date=card.period?card.period.start+' 至 '+card.period.end:card.id==='4'?'来源 BSR 快照时间见下方':'领星当前快照';
  const timeLabel=card.id==='7'&&card.data?' · 最早来源时间 ':' · 读取 ';
  return '<article class="card diagnosis-step" id="diagnosis-step-'+card.id+'"><div class="section-head"><h3><small>'+card.id+'</small> '+names[card.id]+'</h3><span class="diagnosis-state" data-state="'+card.status+'">'+status[card.status]+'</span></div>'+
    '<p class="sub diagnosis-source">'+esc(card.source.provider??'领星')+' '+esc(card.source.channel)+' · <code>'+esc([card.source.id,...(card.source.related??[])].join(' / '))+'</code> · '+esc(date)+timeLabel+esc(readTime(card.retrievedAt))+'</p>'+
    (card.reason?'<p class="diagnosis-note">'+esc(card.reason)+'</p>':'')+dataHtml+'</article>';
}

function marketReport(data){
  const {mode,syncedCount,retainedCount}=data.storage;
  const update=syncedCount?'已写入本机 ABA 关键词库 '+number(syncedCount)+' 条。':
    mode==='previous'?'正在显示本机上次成功记录。':'从本机 ABA 关键词库回读。';
  return '<p class="sub">'+update+(retainedCount&&syncedCount?' '+number(retainedCount)+' 条沿用本机上次成功记录。':'')+
    ' 点击份额以该查询全部市场点击为分母，购买份额以全部市场购买为分母。已匹配 '+number(data.rows.length)+' / '+number(data.requested)+
    ' 个候选买家搜索词。所选 ASIN 未出现在返回的前三商品时，份额显示为未知。</p>'+
    table(['市场查询','ABA 排名','周搜索量','所选 ASIN 点击份额','所选 ASIN 购买份额','头部 ASIN（点击 / 购买）','同步时间'],data.rows.map(row=>[
      esc(row.query),number(row.rank),number(row.searchVolume),row.reportedAsin?percent(row.clickShare):'未知',row.reportedAsin?percent(row.conversionShare):'未知',
      row.leaders.length?row.leaders.map(leader=>esc(leader.asin)+' '+percent(leader.clickShare)+' / '+percent(leader.conversionShare)).join('<br>'):'—',
      esc(readTime(row.retrievedAt))]));
}

function showAds({breakdown,retrievedAt,currency,context}){
  return '<article class="card diagnosis-step" id="diagnosis-step-0"><h3><small>0</small> 当前投放报表</h3><p class="sub">'+
    (context.basis==='keyword'?'关键词报表':'广告商品报表')+' · 和大盘及投放明细共用数据 · '+
    esc(context.start)+' 至 '+esc(context.end)+' · 读取 '+esc(readTime(retrievedAt))+'</p>'+
    table(['层级','对象 / ID','展示','点击','归因订单','广告 CVR','广告花费','归因销售额','ACOS','ROAS'],breakdown.map((item,index)=>{
      const f=item.facts;
      return [item.label+'<small>'+(index===breakdown.length-1?'当前分析范围':'父级全量参考')+'</small>',esc(item.name)+'<small>'+esc(item.id)+'</small>',number(f.impressions),number(f.clicks),number(f.orders),percent(f.cvr),
        money(f.spend,currency),money(f.sales,currency),percent(f.acos),number(f.roas,2)];
    }))+'<p class="sub">广告 CVR = 广告归因订单 ÷ 广告点击。当前范围与其余 Tab 共用筛选结果。父级参考按活动或广告组全量汇总。</p></article>';
}

function compareWords(cards){
  const active=cards.find(c=>c.id==='5')?.data?.words??[],paid=cards.find(c=>c.id==='6')?.data?.words??[];
  const market=cards.find(c=>c.id==='7')?.data?.rows??[];
  if(!active.length||!paid.length&&!market.length)return '';
  const linked=new Map(paid.map(word=>[wordKey(word.query),word])),aba=new Map(market.map(word=>[wordKey(word.query),word]));
  const rows=active.flatMap(word=>{
    const key=wordKey(word.query),p=linked.get(key),a=aba.get(key);
    return p||a?[[esc(word.query),number(word.clicks),percent(word.cvr),number(p?.clicks),percent(p?.cvr),
      percent(a?.clickShare),percent(a?.conversionShare)]]:[];
  });
  return '<article class="card diagnosis-step"><h3>同名搜索词对照</h3><p class="sub">匹配步骤 5、6 的买家搜索词及步骤 7 的市场查询。保留各报表的点击分母及 ABA 周范围。</p>'+
    (rows.length?table(['搜索词','当前广告点击','当前广告 CVR','链接关联付费点击','链接关联付费 CVR','ABA 点击份额','ABA 转化份额'],rows):
      '<p>已展示的词中未发现同名记录。</p>')+'</article>';
}

function stepBody(card,currency,product,context){
  const d=card.data;
  if(!d)return '';
  if(card.id==='2')return entries([['标题',pv(d.title)],['品牌',pv(d.brand)],['MSKU',pv(d.sku)],['父 ASIN',pv(d.parentAsin)],
    ['类目',pv(d.category)],['价格',money(d.price,d.currency)],['状态',pv(d.status)],['配送',pv(d.fulfillment)],
    ['星级',number(d.stars,1)],['评论数',number(d.reviews)]]);
  if(card.id==='3')return entries([['Sessions',number(d.sessions)],['页面浏览',number(d.views)],['订单量',number(d.orderItems)],
    ['销量',number(d.units)],['链接销售额',money(d.sales,d.currency)],['链接下单率',percent(d.orderRate)]])+
    '<p class="sub">链接下单率 = 领星产品表现订单量（order_items）÷ Sessions。同站点、同店铺、同 ASIN，包含各来源流量。'+
    (d.currency&&currency&&d.currency!==currency?' 链接与广告报表币种分别为 '+esc(d.currency)+'、'+esc(currency)+'。':'')+'</p>';
  if(card.id==='4')return entries(d.ranks.map(rank=>[esc(rank.level)+' · '+esc(rank.category),'#'+number(rank.rank)]))+
    '<p class="sub">领星 BSR 更新时间 '+pv(d.rankedAt)+'。排名是时点快照，广告指标按所选期间汇总。</p>';
  if(card.id==='5')return terms(d,context.keyword?'按已选关键词或投放对象 ID 筛选，同名文本汇总':'按已选投放层级和报告日期汇总文本搜索词');
  if(card.id==='6')return terms(d,'领星按 ASIN 查找关联广告组并汇总 SP 搜索词，可能包含组内其他商品的流量');
  if(card.id==='7')return marketReport(d);
  if(card.id==='8a')return '<p class="sub">ASIN '+esc(product.asin)+' · 西柚观测自然词 '+number(d.organicCount)+' 个 · 同期 ASIN 自然流量总得分 '+number(d.organicScore)+'。'+
    '词占比 = 该词自然流量得分 ÷ ASIN 同期自然流量总得分。得分以搜索结果展示估算，单位与点击、Sessions 各自独立。</p>'+
    table(['搜索词','自然流量得分','ASIN 自然得分分母','自然得分占比'],d.rows.map(r=>[esc(r.query),number(r.score),number(d.organicScore),percent(r.share)]));
  return '';
}

function productOptions(body,selected){
  const choices=body?.association.data?.candidates??[];
  return choices.length?'<label class="diagnosis-product">投放商品（ASIN / MSKU）<select data-diagnosis-product><option value="">请选择投放商品</option>'+
    choices.map((p,i)=>'<option value="'+i+'"'+(p.asin===selected?.asin&&p.sku===selected.sku?' selected':'')+'>'+esc(p.asin+' / '+(p.sku||'MSKU 未返回')+' · '+p.title)+'</option>').join('')+'</select></label>':'';
}

function showDecision({model,generatedAt,decision}){
  const kind={signal:'待核查的投放信号',context:'数据依据',gap:'数据覆盖'};
  const refs=steps=>' '+steps.map(step=>'<a class="diagnosis-ref" href="#diagnosis-step-'+step+'">步骤 '+step+'</a>').join(' · ');
  return '<p class="sub">'+pv(model)+' · '+esc(readTime(generatedAt))+'</p><div class="diagnosis-result" role="status">'+
    '<p><b>判断</b> · '+(decision.findings.some(f=>f.kind==='signal')?'当前范围有需要核查的投放信号。':'当前证据不足以认定投放异常。')+'</p>'+
    '<ol>'+decision.findings.map(f=>'<li><b>'+esc(kind[f.kind]+' · '+f.title)+'</b>'+refs(f.steps)+'<div>'+esc(f.detail)+'</div></li>').join('')+'</ol>'+
    '<h4>验证动作</h4><ol>'+decision.actions.map(f=>'<li>'+esc(f.action)+refs(f.steps)+'</li>').join('')+'</ol></div>';
}

export function mountDiagnosis(panel,input){
  panel.innerHTML='<section class="diagnosis" aria-label="商品与类目诊断"></section>';
  const view=panel.firstElementChild;
  const scope=adDiagnosisScope(input);
  const header='<div><h2>商品与类目诊断</h2><p class="sub">从投放范围核对商品、链接流量、搜索词和类目证据，再用当前全局模型判断。</p></div>';
  if(!scope){
    view.innerHTML='<article class="card">'+header+'<p>请先从广告活动选择有数据的活动，再按需下钻广告组或关键词。</p>'+
      '<button type="button" class="primary" data-diagnosis-campaign>查看广告活动</button></article>';
    view.querySelector('button').onclick=()=>input.go('campaign');
    return;
  }
  const {context,breakdown,retrievedAt}=scope;
  const key=JSON.stringify([context,retrievedAt]);
  if(!states.has(key)){
    if(states.size>=16)states.delete(states.keys().next().value);
    states.set(key,{base:null,result:null,product:null,busy:'',serial:0,error:'',ai:null});
  }
  const state=states.get(key);
  async function load(product,refresh=false){
    const serial=++state.serial;
    Object.assign(state,{busy:'data',product,result:null,error:'',ai:null});
    if(!product)state.base=null;
    state.paint();
    try{
      const query=new URLSearchParams({...context,...(product?{asin:product.asin,sku:product.sku}:{}),...(refresh?{refresh:'1'}:{})});
      const response=await fetch('/api/advertising/product-diagnosis?'+query);
      const body=await response.json();
      if(!response.ok)throw Error(body.error||'诊断证据读取失败');
      if(Object.keys(context).some(k=>String(body.context?.[k]??'')!==String(context[k]??'')))throw Error('诊断证据返回了不同的范围');
      if(product&&(body.product?.asin!==product.asin||body.product?.sku!==product.sku))throw Error('诊断证据返回了不同的商品');
      if(serial!==state.serial)return;
      state.base=body;
      if(product)state.result=body;
      const candidates=body.association.data?.candidates;
      if(!product&&candidates?.length===1)return load(candidates[0],refresh);
    }catch(error){if(serial===state.serial)state.error=error.message;}
    finally{if(serial===state.serial){state.busy='';state.paint();}}
  }
  function prompt(cards,options){
    return diagnosisPrompt({scope:context,shop:input.shop,currency:input.currency,breakdown,reportAt:retrievedAt,
      product:state.result.product,matureThrough:state.result.matureThrough,region:state.result.region,
      cards,options});
  }
  async function analyze(){
    const cards=[state.result.association,...state.result.steps];
    const options=diagnosisOptions({breakdown,cards,scope:context,matureThrough:state.result.matureThrough});
    const serial=++state.serial,inputText=prompt(cards,options);
    Object.assign(state,{busy:'ai',ai:null,error:''});state.paint();
    try{
      const response=await fetch('/api/llm/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input:inputText})});
      const body=await response.json();
      if(!response.ok||!body.text)throw Error(body.error||'模型未返回分析');
      const decision=parseDiagnosisDecision(body.text,options);
      if(serial===state.serial)state.ai={model:body.model,text:body.text,decision,generatedAt:new Date().toISOString(),input:inputText};
    }catch(error){if(serial===state.serial)state.error=error.message;}
    finally{if(serial===state.serial){state.busy='';state.paint();}}
  }
  function exportEvidence(){
    const evidence={context,shop:input.shop,currency:input.currency,advertising:{retrievedAt,breakdown},
      evidence:state.result??state.base,ai:state.ai};
    const url=URL.createObjectURL(new Blob([JSON.stringify(evidence,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='广告诊断-'+context.campaign+'-'+context.end+'.json';
    link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  state.paint=()=>{
    if(!view.isConnected)return;
    const {base,result,busy,product,ai,error}=state;
    const link=product&&amazonProductUrl(base?.region,product.asin);
    const freshest=base?.matureThrough&&context.end>base.matureThrough;
    const association=base?.association;
    const candidates=association?.data?.candidates??[];
    const compare=result?.product?.facts;
    view.innerHTML='<article class="card diagnosis-head"><div class="section-head">'+header+'<div class="write-shortcuts">'+
      '<button type="button" class="primary" data-diagnosis-read '+(busy?'disabled':'')+'>'+(base?'刷新诊断证据':'读取诊断证据')+'</button>'+
      (base?'<button type="button" class="link" data-diagnosis-export>导出证据</button>':'')+'</div></div>'+
      '<p>'+pv(input.shop)+(base?.region?' · '+esc(base.region):'')+' · 店铺 '+esc(context.sid)+' · '+esc(context.start)+' 至 '+esc(context.end)+' · Profile '+esc(context.profile)+'</p><div class="diagnosis-path">'+
      breakdown.map(item=>'<button type="button" class="link" data-diagnosis-go="'+item.level+'" title="保留当前范围并打开'+item.label+'">'+item.label+' '+esc(item.name)+'<small>'+esc(item.id)+'</small></button>').join('')+
      '</div>'+(input.loading||input.reportError?'<p class="diagnosis-note">当前显示上次成功读取的广告报表，请核对步骤 0 的读取时间。</p>':'')+
      (freshest?'<p class="diagnosis-note">'+esc(base.matureThrough)+' 之后仍在该系统采用的广告归因观察期，订单和转化可能回补。</p>':'')+
      (input.demo?'<p class="diagnosis-note">演示报表只能查看投放范围摘要。诊断取证需要真实领星连接。</p>':'')+
      (busy==='data'?'<p role="status" class="sub">正在读取诊断证据…</p>':'')+(error?'<p role="alert" class="diagnosis-note">'+esc(error)+'</p>':'')+'</article>'+
      showAds({...scope,currency:input.currency})+
      (association?showStep(association,productOptions(base,product)+(link?'<a class="diagnosis-listing" href="'+link+'" target="_blank" rel="noopener noreferrer">Amazon 商品链接 '+esc(product.asin)+' ↗</a>':'')+
        (compare?entries([['所选商品归因 · 广告点击',number(compare.clicks)],['所选商品归因 · 订单',number(compare.orders)],
          ['所选商品归因 · 广告 CVR',percent(compare.cvr)],['所选商品归因 · 花费',money(compare.spend,input.currency)],
          ['所选商品归因 · 销售额',money(compare.sales,input.currency)]])+'<p class="sub">按广告商品报表汇总所选 ASIN / MSKU。'+
          (context.keyword?'关键词层级沿用父广告组的商品证据；步骤 0 和步骤 5 保留关键词级报表口径。':'与步骤 0 的当前投放口径分别展示。')+
          (candidates.length>1?' 当前范围关联多个商品。':'')+'</p>':'')+(candidates.length>1&&!product?'<p class="sub">当前范围关联多个商品，请选择后继续对照。</p>':'')): '')+
      (result?result.steps.map(card=>showStep(card,stepBody(card,input.currency,result.product,context))).join('')+compareWords(result.steps)+
        '<article class="card diagnosis-step"><div class="section-head"><h3><small>9</small> AI 广告诊断</h3><div class="write-shortcuts"><button type="button" class="link" data-diagnosis-go="review">打开 AI 复盘</button><button type="button" class="primary" data-diagnosis-ai '+(busy?'disabled':'')+'>'+ (busy==='ai'?'AI 诊断中…':'生成 AI 诊断')+'</button></div></div>'+
        '<p class="sub">系统核算证据和分母，模型负责判断优先级及选择验证动作。导出可查模型实际输入及返回结果。</p>'+
        (ai?showDecision(ai):'')+'</article>':'');
    view.querySelector('[data-diagnosis-read]').onclick=()=>!input.demo&&load(product,Boolean(base));
    if(input.demo)view.querySelector('[data-diagnosis-read]').disabled=true;
    view.querySelectorAll('[data-diagnosis-go]').forEach(button=>button.onclick=()=>input.go(button.dataset.diagnosisGo));
    const select=view.querySelector('[data-diagnosis-product]');
    if(select){select.disabled=Boolean(busy);select.onchange=()=>{
      if(select.value!=='')load(candidates[Number(select.value)]);
      else {Object.assign(state,{product:null,result:null,ai:null,error:''});state.paint();}
    };}
    const exportButton=view.querySelector('[data-diagnosis-export]');if(exportButton)exportButton.onclick=exportEvidence;
    const aiButton=view.querySelector('[data-diagnosis-ai]');if(aiButton)aiButton.onclick=analyze;
  };
  state.paint();
}
