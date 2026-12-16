import {bidPlan,planKey,segments,economics} from './advertising-bid-plan.mjs';
import {groups} from './advertising-metrics.mjs';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=v=>Number.isFinite(v)?v.toFixed(2):'—';
const input=(label,name,placeholder,value,step='any')=>`<label>${label}
  <input type="number" min="0" step="${step}" data-field="${name}" placeholder="${placeholder}" value="${esc(value)}"></label>`;

export function createBidPlanner(){
  let key='',draft={},active='top';
  function mount(panel,context){
    const {metrics,filters,rows,scope,currency,shop,money,blocked,review,select}=context;
    const next=planKey(context);
    if(key!==next){key=next;draft={};active='top';}
    const digits=currency?new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits:2;
    const compute=()=>bidPlan(metrics,draft,blocked,digits);
    const path=[shop,...['campaign','group','keyword'].filter(k=>filters[k]).map(k=>rows[0]?.[k+'Name']||rows[0]?.[k])].join(' / ');
    const headline=`<span class="bp-path">${esc(path)} · ${esc(scope.start)} 至 ${esc(scope.end)} · ${esc(currency)}</span>`;
    if(!rows.length){
      panel.innerHTML='<article class="card">当前范围没有可用于竞价的明细，请切换报表或筛选条件。</article>';
      return;
    }
    const campaigns=groups(rows,'campaign');
    const finder=!filters.campaign;
    const level=scope.basis==='keyword'?'keyword':'group';
    const candidates=filters[level]?[]:groups(rows,level).slice(0,10);
    panel.innerHTML=`<section class="bp" aria-label="竞价方案">
      <div class="bp-summary">
        <div class="bp-title"><div>${headline}<h2>竞价方案</h2></div>
          <button type="button" data-review>查看同范围 AI 复盘 ↗</button></div>
        <div class="bp-kpis">${[['花费',money(metrics.spend)],['归因销售额',money(metrics.sales)],['订单',metrics.orders??'—'],
        ['实际 ROAS',num(compute().summary.roas)],['平均 CPC',money(compute().summary.cpc)]].map(([label,value])=>
          `<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>
        ${blocked?'<p class="bp-warn">报表更新中或同步异常，暂缓给出调整建议。</p>':''}
      </div>
      ${finder?`<div class="bp-box"><h3>选择一个广告活动开始试算</h3><p>按花费排序，选择后沿用当前日期和报表。</p>
        <div class="scroll"><table><thead><tr><th>广告活动</th><th>点击</th><th>订单</th><th>花费</th><th>ROAS</th></tr></thead>
        <tbody>${campaigns.map((g,i)=>`<tr><td><button data-pick="${i}">${esc(g.name)} · ${esc(g.row.campaign)} ↗</button></td><td>${g.clicks??'—'}</td>
        <td>${g.orders??'—'}</td><td>${money(g.spend)}</td><td>${num(g.spend>0&&g.sales!=null?g.sales/g.spend:null)}</td></tr>`).join('')}</tbody></table></div></div>`:
        `<div class="bp-controls"><div class="bp-fields">${input('目标 ROAS','target','例 3.50',draft.target)}
          ${input('基础出价 · '+esc(currency),'base','当前出价',draft.base)}</div>
          <div data-limit></div><button data-clear>清空试算</button></div>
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
          <p>目标 CPC = 归因销售额 ÷ 点击 ÷ 目标 ROAS。静态出价 = 基础出价 ×（1 + 单项加价比例）。假设每次点击带来的销售额不变，仅作成本参照。</p>
          <p>试算规则为至少 20 次点击且 3 单。比例向下取整，单次最多上调 5 或下调 10 个百分点，范围 0–900%。视频独立出价单次最多上调 5% 或下调 10%。实际 ROAS 未达标时不加价。</p>
          <p>优先核对超过目标 CPC 的静态出价，同类按花费排序。一次只验证一项，待归因完整后按相同天数复查订单和 ROAS。若回报下降且订单未增加，撤回试验。试算不包含动态竞价及叠加规则。</p>
          <p>手填值仅保留在当前页面，切换范围或报表版本会清空。AI 复盘沿用原报表，不接收本页手填数据。没有自动提交或开启广告。</p>
        </details>`}
    </section>`;
    const find=selector=>panel.querySelector(selector);
    find('[data-review]').onclick=review;
    if(finder){
      panel.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>select(campaigns[+b.dataset.pick]));
      return;
    }
    const fieldValue=(r,val)=>val==null?'—':r.id==='video'?money(val):val+'%';
    const change=r=>fieldValue(r,r.id==='video'?r.current:r.uplift)+' → '+fieldValue(r,r.next);
    function update(){
      const {summary,rows:items,first,target,base}=compute();
      if(candidates.length){
        find('[data-ranking]').innerHTML=`<div class="bp-box"><h3>报表实绩 · ${level==='keyword'?'关键词':'广告组'}</h3>
          <p>当前范围花费前 10 项，按实际点击成本与目标比较。点击名称进入该项，手填试算会清空。</p>
          <div class="scroll"><table><thead><tr><th>投放对象</th><th>点击</th><th>订单</th><th>花费</th><th>ROAS</th><th>实际 CPC</th><th>目标 CPC</th><th>建议</th></tr></thead>
          <tbody>${candidates.map((g,i)=>{
            const s=economics(g,target);
            const action=blocked?'待核对':!target?'设置目标':g.clicks>=20&&g.orders===0?'排查零单':!s.ready?'继续采样':
              s.cpc>s.limit?'优先控价':'达标 · 保持';
            return `<tr><td><button data-focus="${i}">${esc(g.name)} · ${esc(g.row[level])} ↗${level==='keyword'?'<small>'+esc(g.row.groupName||g.row.group)+' · '+esc(g.row.group)+'</small>':''}</button></td>
              <td>${g.clicks??'—'}</td><td>${g.orders??'—'}</td><td>${money(g.spend)}</td><td>${num(s.roas)}</td>
              <td>${money(s.cpc)}</td><td>${money(s.limit)}</td><td>${action}</td></tr>`;
          }).join('')}</tbody></table></div></div>`;
        panel.querySelectorAll('[data-focus]').forEach(b=>b.onclick=()=>select(candidates[+b.dataset.focus],level));
      }
      find('[data-limit]').innerHTML='<small>当前范围目标 CPC</small><strong>'+money(summary.limit)+'</strong>'+
        '<span>'+(summary.ready?'按历史每次点击销售额折算':'需有效目标和足够样本，仅供参考')+'</span>';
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
      find('[data-result]').innerHTML=first?`<strong>优先试验 · ${first.label}　${change(first)}</strong>
        <p>手填花费 ${money(first.sample.spend)} · ${first.sample.clicks} 点击 · ${first.sample.orders} 单 · ROAS ${num(first.roas)}。静态出价 ${money(first.current)}，目标 CPC ${money(first.limit)}。试算后静态出价 ${money(first.id==='video'?first.next:base*(1+first.next/100))}。仅比较已补齐且可调整的项目。</p>`:
        '<strong>暂不调整</strong><p>先核对目标和当前出价，再补充各项独立报表。总表不能判断哪个位置、受众或视频表现更好。</p>';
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
      const target=field==='base'||field==='target'?draft:(draft[active]??={});
      target[field]=e.target.value;
      update();
    };
    find('[data-clear]').onclick=()=>{draft={};mount(panel,context);};
    editor();update();
  }
  return mount;
}
