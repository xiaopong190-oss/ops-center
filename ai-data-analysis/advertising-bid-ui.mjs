import {bidPlan,planKey,segments,economics} from './advertising-bid-plan.mjs';
import {groups,ratio} from './advertising-metrics.mjs';
import {bidPrompt,campaignProducts,decisionPlan,matureRange,orderEstimate,readBidDecision,stages,stocks} from './advertising-bid-decision.mjs';
import {generateModelReview,modelReviewProgress} from './advertising-review-model.mjs';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=v=>Number.isFinite(v)?v.toFixed(2):'—';
const input=(label,name,placeholder,value,step='any')=>`<label>${label}
  <input type="number" min="0" step="${step}" data-field="${name}" placeholder="${placeholder}" value="${esc(value)}"></label>`;

function dropdown(label,field,choices,current){
  return `<label>${label}<select data-field="${field}">${Object.entries(choices).map(([id,text])=>
    `<option value="${id}" ${id===current?'selected':''}>${text}</option>`).join('')}</select></label>`;
}

function productPanel(context,products,product,draft){
  const {scope,currency,money}=context;
  const choice=`<label>投放商品 · ASIN / SKU<select data-product>
    ${product?'':'<option value="">选择商品查看实绩</option>'}
    ${products.items.map((item,i)=>`<option value="${i}" ${item===product?'selected':''}>${esc(item.asin)} · ${esc(item.sku||'未提供 SKU')}</option>`).join('')}
    </select></label>`;
  if(!product)return `<div class="bp-box">${choice}<p>当前范围关联多款商品，请先选择一款。切换商品会清空试算。</p></div>`;
  const m=product.metrics,estimate=orderEstimate(context,product);
  return `<section class="bp-box bp-product">
    <div class="bp-title"><h3>商品与经营目标</h3><span>可直接请求判断，所有参数选填</span></div>
    <div class="bp-factors">${choice}${dropdown('经营阶段','stage',stages,draft.stage)}${dropdown('库存状况','stock',stocks,draft.stock)}</div>
    <p class="bp-facts">${scope.basis==='keyword'?'同范围商品报表 · 不含关键词筛选':'所选商品'}　花费 ${money(m.spend)}　归因销售额 ${money(m.sales)}　${m.clicks??'—'} 点击　${m.orders??'—'} 单　转化率 ${num(ratio(m.orders,m.clicks,100))}%　ROAS ${num(ratio(m.sales,m.spend))}</p>
    <div class="bp-economics">
      ${input('广告前贡献率 %','margin','扣除非广告成本后',draft.margin)}
      ${input('保留利润率 %','keep','留空按保本试算',draft.keep)}
      ${input('自定目标 ROAS','target','可覆盖推算值',draft.target)}
      ${input('当前基础出价 · '+esc(currency),'base','按组或关键词',draft.base)}
    </div>
    ${estimate?`<p>本机同款同期 ${estimate.count} 条订单明细，扣采购、头程、履约和佣金后估算，未扣仓储等其他费用。
      <button class="link" data-estimate="${estimate.margin}">采用参考贡献率 ${estimate.margin}%</button></p>`:''}
    <div data-limit></div>
    <div data-maturity hidden><button class="link" data-mature></button> <small>沿用店铺与投放筛选，切换日期会清空试算。</small></div>
    <div class="bp-decision">
      <div class="bp-title"><h3>AI 竞价判断</h3><button class="primary" data-judge>生成 AI 判断</button></div>
      <div data-judgment role="status"></div>
      <p>点击后仅将汇总比率、样本状态、经营选项和试算方向交给已配置的模型。商品标识、订单明细和原始出价留在本机。只读建议，不提交调整。</p>
    </div>
  </section>`;
}

export function createBidPlanner(){
  let key='',draft={},active='top',selected={},loadRequest,aiRequest;
  function cancel(){
    loadRequest?.abort();aiRequest?.abort();
    loadRequest=aiRequest=null;
  }
  function reset(){draft={};active='top';}
  async function mount(panel,context,force=false){
    cancel();
    const {filters,scope,blocked,report,readReport}=context;
    const next=planKey(context);
    if(key!==next){key=next;selected={};reset();}
    if(!filters.campaign||!context.rows.length)return draw(panel,context);
    if(blocked)return draw(panel,context,null,'等待当前报表成功同步后再判断。');
    const request=loadRequest=new AbortController();
    panel.innerHTML='<article class="card" role="status">正在核对同一店铺和日期的投放商品…</article>';
    let products;
    try{
      const response=scope.basis==='product'?report:await readReport({...scope,basis:'product'},{signal:request.signal,force});
      if(request.signal.aborted)return;
      products=campaignProducts(context,response);
      if(!products.items.length)throw Error('当前范围缺少可识别的 ASIN，请同步广告商品报表。');
    }catch(error){
      if(request.signal.aborted)return;
      return draw(panel,context,null,error.message);
    }
    const version=JSON.stringify([products.retrievedAt,products.items.map(p=>p.key)]);
    if(selected.version!==version){
      selected={version,product:products.items.length===1?products.items[0].key:null};
      reset();
    }
    draw(panel,context,products);
  }
  function draw(panel,context,products,problem=''){
    const {metrics,filters,rows,scope,currency,shop,money,blocked,review,select,back}=context;
    const product=products?.items.find(item=>item.key===selected.product);
    const digits=currency?new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits:2;
    const stats=economics(metrics,null);
    const path=[shop,...['campaign','group','keyword'].filter(k=>filters[k]).map(k=>rows[0]?.[k+'Name']||rows[0]?.[k])].join(' / ');
    const headline=`<span class="bp-path">${esc(path)} · ${esc(scope.start)} 至 ${esc(scope.end)} · ${esc(currency)}</span>`;
    if(!rows.length){
      panel.innerHTML='<article class="card">当前范围没有可用于竞价的明细，请切换报表或筛选条件。</article>';
      return;
    }
    const campaigns=groups(rows,'campaign');
    const finder=!filters.campaign;
    const level=scope.basis==='keyword'?'keyword':'group';
    const candidates=filters[level]?[]:groups(level==='group'&&product?product.rows:rows,level).slice(0,10);
    panel.innerHTML=`<section class="bp" aria-label="竞价方案">
      <div class="bp-summary">
        <div class="bp-title"><div>${headline}<h2 tabindex="-1">竞价方案</h2></div>
          <div><button type="button" data-back>← 广告活动</button> <button type="button" data-review>同范围 AI 复盘 ↗</button></div></div>
        <div class="bp-kpis">${[['花费',money(metrics.spend)],['归因销售额',money(metrics.sales)],['订单',metrics.orders??'—'],
        ['实际 ROAS',num(stats.roas)],['平均 CPC',money(stats.cpc)]].map(([label,value])=>
          `<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>

      </div>
      ${finder?`<div class="bp-box"><h3>选择一个广告活动开始试算</h3><p>按花费排序，选择后沿用当前日期和报表。</p>
        <div class="scroll"><table><thead><tr><th>广告活动</th><th>点击</th><th>订单</th><th>花费</th><th>ROAS</th></tr></thead>
        <tbody>${campaigns.map((g,i)=>`<tr><td><button data-pick="${i}">${esc(g.name)} · ${esc(g.row.campaign)} ↗</button></td><td>${g.clicks??'—'}</td>
        <td>${g.orders??'—'}</td><td>${money(g.spend)}</td><td>${num(g.spend>0&&g.sales!=null?g.sales/g.spend:null)}</td></tr>`).join('')}</tbody></table></div></div>`:
        problem?`<article class="bp-box"><p class="bp-warn">${esc(problem)}</p>${!blocked&&scope.basis==='keyword'?'<button data-retry>重新读取商品报表</button>':''}</article>`:
        productPanel(context,products,product,draft)}
      ${product?`<div class="bp-title"><h3>独立分项试算</h3><button data-clear>清空试算</button></div>
        <div class="bp-layout"><div class="bp-box">
          <div class="bp-title"><h3>广告位、受众与视频</h3><span>手动试算 · 各项独立</span></div>
          <p>选择一行，补录同范围成效。蓝条为静态出价，绿线为该项目标 CPC。</p>
          <div class="bp-matrix" data-matrix></div>
          <p>位置、企业购和受众可能重叠，不相加。视频单独计价。实际扣费和动态调价可能不同。</p>
        </div>
        <div class="bp-box bp-edit" data-editor></div></div>
        <div class="bp-box bp-result" aria-live="polite" data-result></div>
        <div data-ranking></div>
        <details class="bp-box"><summary>查看公式、样本门槛与验证方法</summary>
          <p>保本 ROAS = 100 ÷ 广告前贡献率（%）。推算 ROAS = 100 ÷（广告前贡献率 − 保留利润率）。贡献率应计入采购、物流、平台费、退款和其他非广告成本。自定目标优先。</p>
          <p>目标 CPC = 归因销售额 ÷ 点击 ÷ 目标 ROAS。静态出价 = 基础出价 ×（1 + 单项加价比例）。假设每次点击带来的销售额不变，仅作成本参照。</p>
          <p>试算规则为至少 20 次点击且 3 单。比例向下取整，单次最多上调 5 或下调 10 个百分点，范围 0–900%。基础出价和视频独立出价单次最多上调 5% 或下调 10%。实际 ROAS 未达标时不加价。</p>
          <p>优先核对超过目标 CPC 的静态出价，同类按花费排序。一次只验证一项，待归因完整后按相同天数复查订单和 ROAS。若回报下降且订单未增加，撤回试验。试算不包含动态竞价及叠加规则。</p>
          <p>切换商品、筛选范围或报表版本会清空手填值。归因观察期按报表读取日前 15 天划线。分项仅用于模拟，不代表实际扣费或最优出价。</p>
        </details>`:''}
    </section>`;
    const find=selector=>panel.querySelector(selector);
    find('[data-review]').onclick=review;
    find('[data-back]').onclick=back;
    if(problem){
      if(find('[data-retry]'))find('[data-retry]').onclick=()=>mount(panel,context,true);
      return;
    }
    if(finder){
      panel.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>select(campaigns[+b.dataset.pick]));
      return;
    }
    find('[data-product]').onchange=event=>{
      cancel();
      selected.product=products.items[Number(event.target.value)].key;
      reset();draw(panel,context,products);
    };
    if(!product)return;
    const judge=find('[data-judge]'),judgment=find('[data-judgment]');
    const decide=()=>decisionPlan(context,products,product,draft,digits);
    const period=matureRange(scope,decide().cutoff);
    if(period&&context.source.mode!=='demo'&&!window.publishedSnapshotReadonly){
      find('[data-maturity]').hidden=false;
      find('[data-mature]').textContent='切换到等长成熟期 · '+period.start+' 至 '+period.end;
      find('[data-mature]').onclick=()=>context.changeRange(period);
    }
    const price=(test,v)=>['video','base'].includes(test.id)?money(v):v+'%';
    judge.onclick=async()=>{
      const decision=decide();
      const request=aiRequest=new AbortController();
      judge.disabled=true;
      judge.setAttribute('aria-busy','true');
      judgment.textContent='正在对照商品表现和可选方案…';
      try{
        const body=await generateModelReview(bidPrompt(decision),{signal:request.signal,onProgress(event){
          if(!request.signal.aborted)judgment.textContent=modelReviewProgress(event);
        }});
        if(request.signal.aborted)return;
        const {title,test,evidence,verify}=readBidDecision(body.text,decision);
        const change=test?'　'+price(test,test.before)+' → '+price(test,test.after):'';
        judgment.innerHTML=`<strong>${esc(title+change)}</strong><p>${esc(evidence.join(' '))}</p>
          <p>验证方式　${esc(verify)}</p><small>${esc(body.model||'已配置模型')} · 仅供人工复核</small>`;
      }catch(error){
        if(!request.signal.aborted)judgment.textContent='AI 判断未完成 · '+error.message;
      }finally{
        if(!request.signal.aborted){
          aiRequest=null;judge.disabled=false;judge.textContent='重新判断';judge.removeAttribute('aria-busy');
        }
      }
    };
    const fieldValue=(r,val)=>val==null?'—':r.id==='video'?money(val):val+'%';
    const change=r=>fieldValue(r,r.id==='video'?r.current:r.uplift)+' → '+fieldValue(r,r.next);
    function update(){
      aiRequest?.abort();aiRequest=null;
      judge.removeAttribute('aria-busy');
      judge.textContent='生成 AI 判断';
      const {plan,cost,reasons,tests,mixed,singleBid,recent}=decide();
      const {summary,rows:items,target,base,first}=plan;
      judge.disabled=Boolean(cost.error||window.publishedSnapshotReadonly);
      judgment.textContent=window.publishedSnapshotReadonly?'只读快照不连接模型。':
        [cost.error,reasons.mixed,reasons.partial,reasons.recent,reasons.loss,draft.stock==='low'?'库存紧张，暂停加价。':''].filter(Boolean).join(' ')||
        (tests.length?'可比较 '+tests.length+' 项试验，也可选择维持观察。':'根据当前商品表现选择下一步，证据不足时暂缓调价。');
      const comparison=mixed&&scope.basis==='keyword'?null:target;
      if(candidates.length){
        find('[data-ranking]').innerHTML=`<div class="bp-box"><h3>报表实绩 · ${level==='keyword'?'关键词':'广告组'}</h3>
          <p>当前范围花费前 10 项，按实际点击成本与目标比较。点击名称进入该项，手填试算会清空。</p>
          <div class="scroll"><table><thead><tr><th>投放对象</th><th>点击</th><th>订单</th><th>花费</th><th>ROAS</th><th>实际 CPC</th><th>目标 CPC</th><th>建议</th></tr></thead>
          <tbody>${candidates.map((g,i)=>{
            const s=economics(g,comparison);
            const action=mixed?'需拆分':recent?'待回补':!target?'待定成本线':g.clicks>=20&&g.orders===0?'排查零单':!s.ready?'继续采样':
              s.cpc>s.limit?'优先控价':'达标 · 保持';
            return `<tr><td><button data-focus="${i}">${esc(g.name)} · ${esc(g.row[level])} ↗${level==='keyword'?'<small>'+esc(g.row.groupName||g.row.group)+' · '+esc(g.row.group)+'</small>':''}</button></td>
              <td>${g.clicks??'—'}</td><td>${g.orders??'—'}</td><td>${money(g.spend)}</td><td>${num(s.roas)}</td>
              <td>${money(s.cpc)}</td><td>${money(s.limit)}</td><td>${action}</td></tr>`;
          }).join('')}</tbody></table></div></div>`;
        panel.querySelectorAll('[data-focus]').forEach(b=>b.onclick=()=>select(candidates[+b.dataset.focus],level));
      }
      const baseTest=tests.find(t=>t.id==='base');
      const baseNote=baseTest?'基础出价试算 '+money(base)+' → '+money(baseTest.after):
        !singleBid?'下钻到'+(scope.basis==='keyword'?'关键词':'广告组')+'后评估基础出价':
        '基础出价暂不调整';
      find('[data-limit]').innerHTML=`<span>保本 ROAS <b>${num(cost.breakeven)}</b></span>
        <span>${cost.label} <b>${num(target)}</b></span>
        <span>${scope.basis==='keyword'?'关键词':'商品'}参考 CPC <b>${money(comparison?summary.limit:null)}</b></span>
        <span>${baseNote}</span>`;
      const scale=Math.max(.01,...items.flatMap(r=>[r.current||0,r.limit||0]));
      find('[data-matrix]').innerHTML=items.map(r=>`<button type="button" data-segment="${r.id}" aria-pressed="${active===r.id}">
        <b>${r.label}</b><span class="bp-gauge" aria-hidden="true"><i style="width:${100*(r.current||0)/scale}%"></i>
        ${r.limit==null?'':'<em style="left:'+100*r.limit/scale+'%"></em>'}</span>
        <span>${money(r.current)}</span><span class="bp-action">${r.next===null?r.action:change(r)}</span></button>`).join('');
      panel.querySelectorAll('[data-segment]').forEach(b=>b.onclick=()=>{
        active=b.dataset.segment;
        panel.querySelectorAll('[data-segment]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));
        editor();
        paint(items.find(i=>i.id===active));
      });
      paint(items.find(i=>i.id===active));
      find('[data-result]').innerHTML=first?`<strong>本地试算 · ${first.label}　${change(first)}</strong>
        <p>手填花费 ${money(first.sample.spend)} · ${first.sample.clicks} 点击 · ${first.sample.orders} 单 · ROAS ${num(first.roas)}。静态出价 ${money(first.current)}，目标 CPC ${money(first.limit)}。试算后静态出价 ${money(first.id==='video'?first.next:base*(1+first.next/100))}。仅比较已补齐且可调整的项目。</p>`:
        '<strong>暂无可验证的分项调整</strong><p>核对归因期、商品成本、当前出价和各项独立报表。总表不能判断哪个位置、受众或视频表现更好。</p>';
    }
    function editor(){
      const [,title,hint]=segments.find(([id])=>id===active),s=draft[active]||{};
      find('[data-editor]').innerHTML=`<h3>${title} · 单项试算</h3><p>${hint}</p><div class="bp-fields">
        ${active==='video'?input('视频独立出价','bid','金额',s.bid):input('当前加价 %','uplift','0–900',s.uplift,1)}
        ${input('点击','clicks','次数',s.clicks,1)}${input('订单','orders','单数',s.orders,1)}
        ${input('花费','spend','金额',s.spend)}${input('归因销售额','sales','金额',s.sales)}
        </div><div data-readout></div>`;
    }
    function paint(r){
      find('[data-readout]').innerHTML=`<b>${r.action} ${r.next===null?'':change(r)}</b>
        <p>ROAS ${num(r.roas)}　实际 CPC ${money(r.cpc)}　目标 CPC ${money(r.limit)}</p>`;
    }
    find('.bp').oninput=e=>{
      const field=e.target.dataset.field;
      if(!field)return;
      const target=e.target.closest('[data-editor]')?(draft[active]??={}):draft;
      target[field]=e.target.value;
      update();
    };
    const estimate=find('[data-estimate]');
    if(estimate)estimate.onclick=()=>{
      draft.margin=estimate.dataset.estimate;
      find('[data-field="margin"]').value=draft.margin;
      update();
    };
    find('[data-clear]').onclick=()=>{cancel();reset();draw(panel,context,products);};
    editor();update();
  }
  mount.cancel=cancel;
  return mount;
}
