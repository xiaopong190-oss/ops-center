import {termCandidates,thresholds} from './advertising-keyword-analysis.mjs';

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const matchNames={negativeExact:'精准否定',negativePhrase:'词组否定'};
const levelNames={group:'广告组',campaign:'广告活动'};
const statuses={preview:'等待确认',queued:'已保存到本机 · 待自动同步',sending:'正在提交领星',approval:'等待领星审批或执行',unknown:'结果待核对',
  executed:'领星执行完成 · 逐词回执待核对',created:'领星返回创建成功',partial:'部分创建成功',rejected:'领星未创建',blocked:'需要重新确认'};
const canRefresh=new Set(['sending','approval','unknown','executed']);
const number=(value,digits=0)=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:digits}):'—';
const endpoint='/api/advertising/negatives';
const rowScope=({sid,profile,campaign,group})=>({sid,profile,campaign,group});

async function getJSON(url,options){
  const response=await fetch(url,options);
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'领星连接暂不可用');
  return result;
}

export async function loadNegativeSuggestions(container,target){
  container.innerHTML='<h3>否词建议</h3><p class="sub" role="status">正在读取成熟搜索词报表…</p>';
  try{
    const q=new URLSearchParams({...rowScope(target),start:target.start,end:target.end,keyword:target.keyword,name:target.name});
    const evidence=await getJSON('/api/advertising/keyword-evidence/terms?'+q);
    if(!container.isConnected)return;
    const rows=termCandidates(evidence.rows,target.name).filter(row=>row.kind==='negative');
    const period=evidence.end>=evidence.start?evidence.start+' 至 '+evidence.end:'等待归因窗口成熟';
    const empty=evidence.rows.length?'当前成熟报表没有达到建议门槛的搜索词。':'所选关键词暂无可核对的成熟搜索词。';
    container.innerHTML=`<h3>否词建议 <small>${rows.length} 条</small></h3>
      <p class="sub">客户搜索词 · ${escape(period)} · 至少 ${thresholds.negativeClicks} 次点击且零订单。请结合商品用途核对相关性。</p>
      ${rows.length?`<div class="scroll"><table><thead><tr><th>客户搜索词</th><th>点击</th><th>花费</th><th>归因订单</th><th>建议</th></tr></thead>
        <tbody>${rows.map((row,index)=>`<tr><td>${escape(row.query)}</td><td>${number(row.clicks)}</td>
          <td>${number(row.spend,2)} ${escape(target.currency)}</td><td>${number(row.orders)}</td>
          <td><button type="button" data-use-negative="${index}">带入精准否定</button></td></tr>`).join('')}</tbody></table></div>`:
        '<p class="sub">'+empty+' 可用关键词行的「添加否定关键词」手动录入。</p>'}`;
    for(const button of container.querySelectorAll('[data-use-negative]'))button.onclick=()=>
      openNegativeEditor(target,rows[Number(button.dataset.useNegative)].query);
  }catch(e){
    if(!container.isConnected)return;
    container.innerHTML=`<h3>否词建议</h3><p class="sub" role="status">${escape(e.message)}</p><button type="button">重试查询</button>`;
    container.querySelector('button').onclick=()=>loadNegativeSuggestions(container,target);
  }
}

function scopeFact(target,level){
  const campaign=escape(target.campaignName||target.campaign)+' · '+escape(target.campaign);
  const group=escape(target.groupName||target.group)+' · '+escape(target.group);
  return `<dl class="negative-scope"><div><dt>店铺</dt><dd>${escape(target.shop||target.sid)}</dd></div>
    <div><dt>广告活动</dt><dd>${campaign}</dd></div>${level==='group'?'<div><dt>广告组</dt><dd>'+group+'</dd></div>':''}</dl>`;
}

export function openNegativeEditor(target,seed=''){
  const dialog=document.createElement('dialog');
  dialog.className='manage-dialog negative-dialog';
  dialog.setAttribute('aria-labelledby','negative-title');
  dialog.innerHTML=`<section class="manage-shell">
    <div class="section-head"><div><h2 id="negative-title">添加否定关键词</h2><p class="sub">SP 商品推广 · 通过领星 MCP 提交</p></div>
      <button type="button" data-close title="关闭" aria-label="关闭">×</button></div>
    <form class="negative-form">
      <fieldset><legend>否定层级</legend>
        <label><input type="radio" name="level" value="group" checked> 当前广告组</label>
        <label><input type="radio" name="level" value="campaign"> 整个广告活动</label>
      </fieldset>
      <div class="negative-destination">${scopeFact(target,'group')}</div>
      <p class="sub" data-scope-tip>影响当前广告组内的匹配搜索。</p>
      <label>匹配方式<select name="match"><option value="negativeExact">精准否定</option><option value="negativePhrase">词组否定</option></select></label>
      <p class="sub" data-match-tip>排除字面相同或近似变体的搜索。每条最多 10 个词、80 个字符。</p>
      <label>否定关键词（每行一条）<textarea name="text" rows="4" required placeholder="输入要排除的客户搜索词">${escape(seed)}</textarea></label>
      <button type="submit">预览否词</button>
    </form>
    <p data-status role="status"></p>
    <div data-preview></div>
    <section data-recent hidden></section></section>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const form=find('form'),status=find('[data-status]'),preview=find('[data-preview]');
  const recent=find('[data-recent]');
  const scope=rowScope(target);
  let record=null,working=false;
  find('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
  (seed?form.querySelector('button'):form.elements.text).focus();

  function post(action,payload){
    return getJSON(endpoint+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...scope,...payload})});
  }
  function editTips(){
    const level=form.elements.level.value;
    find('.negative-destination').innerHTML=scopeFact(target,level);
    find('[data-scope-tip]').textContent=level==='campaign'?'影响该活动下所有广告组的匹配搜索。':'影响当前广告组内的匹配搜索。';
    find('[data-match-tip]').textContent=form.elements.match.value==='negativePhrase'?
      '排除包含完整词组或其近似变体的搜索。每条最多 4 个词、80 个字符。':
      '排除字面相同或近似变体的搜索。每条最多 10 个词、80 个字符。';
  }
  form.oninput=()=>{
    editTips();
    if(record?.status==='preview'){record=null;preview.replaceChildren();status.textContent='内容已修改，请重新预览。';}
  };

  function renderRecord(){
    if(!record)return;
    const draft=record.status==='preview';
    const verb=record.level==='campaign'?'活动内所有广告组':'当前广告组';
    const results=new Map(record.results?.map(item=>[item.text,item])??[]);
    preview.innerHTML=`<section class="manage-confirm negative-confirm">
      <h3>${draft?'确认否词范围和词条':escape(statuses[record.status]??record.status)}</h3>
      ${scopeFact(record.target,record.level)}
      <p>${levelNames[record.level]}级 · ${matchNames[record.match]} · ${record.terms.length} 条 · 启用</p>
      <ul class="negative-terms">${record.terms.map(text=>{
        const result=results.get(text);
        return `<li><span>${escape(text)}</span>${result?
          `<small>${result.status==='created'?'已创建 · '+escape(result.targetId):
            result.status==='rejected'?'未创建 '+escape(result.code):'待核对'}</small>`:''}</li>`;
      }).join('')}</ul>
      ${draft?`<label class="negative-ack"><input type="checkbox" data-ack> 我确认在${verb}添加上述已启用的否定关键词。记录先保存到本机，再自动同步领星。</label>
        <button class="primary" type="button" data-confirm disabled>确认保存并自动同步</button>`:
        canRefresh.has(record.status)?`<p class="sub">可刷新查询；结果待核对时请先检查领星记录。</p>
        <button type="button" data-refresh>刷新提交状态</button>
        ${record.status==='approval'?'<a href="https://erp.lingxing.com/" target="_blank" rel="noopener">打开领星 ERP ↗</a>':''}`:''}
      ${draft?'':`<p class="sub">本地记录 ${escape(record.id)} · ${escape(record.updatedAt)}</p>`}
      ${record.reason?`<p role="status">${escape(record.reason)}</p>`:''}</section>`;
    const confirm=find('[data-confirm]');
    if(confirm){
      find('[data-ack]').onchange=event=>{confirm.disabled=!event.target.checked;};
      confirm.onclick=()=>run(async()=>{
        const result=await post('confirm',{id:record.id,confirmed:true});
        record=result.record;renderRecord();loadRecent();
      },'正在保存本地同步记录…');
    }
    if(find('[data-refresh]'))find('[data-refresh]').onclick=()=>run(async()=>{
      record=(await post('status',{id:record.id})).record;renderRecord();loadRecent();
    },'正在查询领星审批和执行结果…');
  }
  let recentRecords=[],polling=false;
  async function loadRecent(){
    try{
      const result=await getJSON(endpoint+'?'+new URLSearchParams(scope));
      if(!dialog.isConnected||JSON.stringify(recentRecords)===JSON.stringify(result.records))return;
      recentRecords=result.records;
      const updated=record&&result.records.find(item=>item.id===record.id);
      if(updated&&JSON.stringify(updated)!==JSON.stringify(record)){record=updated;renderRecord();}
      recent.hidden=!result.records.length;
      recent.innerHTML=`<details><summary>最近的否词提交</summary><ul class="negative-recent">${result.records.map((item,index)=>
        `<li><button type="button" class="link" data-record="${index}">${escape(statuses[item.status])} · ${item.terms.length} 条 · ${levelNames[item.level]}级</button></li>`).join('')}</ul></details>`;
      for(const button of recent.querySelectorAll('[data-record]'))button.onclick=()=>{
        if(!working){record=result.records[Number(button.dataset.record)];renderRecord();}
      };
    }catch{if(dialog.isConnected)recent.hidden=true;}
  }
  async function run(job,busyText){
    if(working)return;
    working=true;status.textContent=busyText;form.inert=true;preview.inert=true;
    try{await job();status.textContent='';}
    catch(e){status.textContent=e.message;}
    finally{working=false;form.inert=false;preview.inert=false;}
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(form));
    run(async()=>{
      record=(await post('preview',values)).record;
      renderRecord();
    },'正在核对领星活动与广告组…').then(()=>find('[data-ack]')?.focus());
  };
  loadRecent();
  const timer=setInterval(async()=>{
    if(polling||working||!recentRecords.some(item=>item.status==='queued'||canRefresh.has(item.status)))return;
    polling=true;
    try{await loadRecent();}finally{polling=false;}
  },5000);
  dialog.addEventListener('close',()=>clearInterval(timer),{once:true});
}
