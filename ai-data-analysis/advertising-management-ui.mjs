const fields={budget:'日预算',state:'状态',bid:'默认竞价',name:'广告组名称',strategy:'竞价策略',top:'搜索顶部加价',
  rest:'搜索其余位置加价',detail:'商品页加价',business:'企业购加价'};
const states={enabled:'启用',paused:'暂停'};
const strategies={LEGACY_FOR_SALES:'动态竞价 · 只降低',AUTO_FOR_SALES:'动态竞价 · 提高和降低',MANUAL:'固定竞价'};
const statuses={preview:'待确认',queued:'已保存到本机 · 待自动同步',sending:'正在提交领星',submitted:'领星已受理，待回读',unknown:'提交结果待核对',
  approval:'待领星审批',rejected:'领星未执行',blocked:'需要重新确认',readback:'领星回读一致'};
const placementFields=['top','rest','detail','business'];
const esc=value=>String(value??'').replace(/[&<>"']/g,key=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[key]));
const format=(field,value,currency)=>{
  if(value==null)return '—';
  if(field==='state')return states[value]||String(value);
  if(field==='strategy')return strategies[value]||String(value);
  if(field==='name')return String(value);
  return placementFields.includes(field)?value+'%':value+' '+currency;
};
const historyRows=rows=>rows.map(row=>'<li><b>'+esc(row.type)+' · '+esc(row.at)+'</b><small>'+
  esc(row.before)+' → '+esc(row.after)+'</small></li>').join('');
const platformHistory=(title,value)=>'<details class="manage-history"><summary>'+title+'</summary>'+
  (value?.error?'<p>'+esc(value.error)+'</p>':value?.rows?.length?'<ul>'+historyRows(value.rows)+'</ul>':
    '<p>近两周没有该对象的记录。</p>')+'</details>';

async function request(action,target,extra){
  const write=action&&action!=='status';
  const endpoint='/api/advertising/manage'+(action?'/'+action:'')+(write?'':'?'+new URLSearchParams(target));
  const response=await fetch(endpoint,write?{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...target,...extra})}:undefined);
  const content=await response.json();
  if(!response.ok)throw Error(content.error||'广告操作请求失败');
  return content;
}

export function openManagement(target,initialField,{onReadback}={}){
  const dialog=document.createElement('dialog');
  dialog.className='manage-dialog';
  dialog.setAttribute('aria-labelledby','manage-title');
  document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  let data,suggestion,record,message='',busy=false,field=initialField,value='';
  const lockedField=target.channel==='mcp'&&initialField!=='history'?initialField:null;
  const pending=['sending','approval','submitted','unknown'];
  const processing=status=>status==='queued'||pending.includes(status);

  function price(value){
    return esc(format(field,value,data?.target.currency||''));
  }
  function renderForm(){
    const live=data.current.fields;
    const choices=Object.keys(live).filter(key=>live[key]!=null);
    if(lockedField&&!choices.includes(lockedField))
      return '<p>领星未返回可核对的'+esc(fields[lockedField])+'当前值。</p>';
    if(!choices.length)return '<p>领星没有返回可修改的当前值。</p>';
    if(!choices.includes(field))field=choices[0];
    const fieldOptions=choices.map(key=>'<option value="'+key+'"'+(key===field?' selected':'')+'>'+fields[key]+'</option>').join('');
    const options=field==='state'?states:field==='strategy'?strategies:null;
    const input=options?'<select name="value" required><option value="">请选择</option>'+
      Object.entries(options).map(([key,label])=>'<option value="'+key+'"'+(key===value?' selected':'')+'>'+label+'</option>').join('')+'</select>':
      field==='name'?'<input name="value" type="text" value="'+esc(value)+'" required>':
      '<input name="value" type="number" min="0" step="'+(placementFields.includes(field)?'1':'any')+'" '+
      (placementFields.includes(field)?'max="900" ':'')+'value="'+esc(value)+'" required>';
    const selector=lockedField?'<div><small>修改项</small><p>'+fields[field]+'</p></div>':
      '<label>修改项<select name="field">'+fieldOptions+'</select></label>';
    return '<form id="manage-form">'+selector+
      '<div><small>领星当前值</small><p>'+price(live[field])+'</p></div><label>新值'+input+'</label>'+
      '<button '+(busy?'disabled':'')+'>预览改动</button></form>';
  }
  function renderRecord(){
    if(!record)return '';
    const {field:key,before,after,status}=record;
    return '<section class="manage-confirm"><h3>'+esc(statuses[status])+'</h3><p>'+esc(fields[key])+' · '+
      esc(format(key,before,data.target.currency))+' → '+esc(format(key,after,data.target.currency))+'</p>'+
      (status==='preview'?'<p class="sub">确认后先保存到本机，由本机自动同步领星。'+(record.channel==='mcp'?
        '领星审批通过后提交至 Amazon Ads。':'同步使用领星 API。')+'</p>'+
        '<button type="button" class="primary" id="manage-confirm" '+(busy?'disabled':'')+'>确认保存并自动同步</button>':
      pending.includes(status)?(status==='approval'?'<p class="sub"><a href="https://erp.lingxing.com/" target="_blank" rel="noopener">打开领星 ERP 处理审批 ↗</a></p>':'')+
        '<button type="button" data-reconcile="'+esc(record.id)+'" '+(busy?'disabled':'')+'>刷新审批与回读</button>':'')+
        (status==='preview'?'':'<p class="sub">本地记录 '+esc(record.id)+' · '+esc(record.updatedAt)+'</p>')+
        (record.reason?'<p role="status">'+esc(record.reason)+'</p>':'')+'</section>';
  }
  function render(){
    const level=target.group?'广告组':'广告活动';
    const local=data?.local||[];
    dialog.innerHTML='<div class="manage-shell"><div class="section-head"><div><h2 id="manage-title">'+level+' · '+(lockedField?fields[lockedField]:'历史与 AI 复盘')+'</h2>'+
      '<p class="sub">'+esc(data?.current.name||'')+' · '+esc(target.group||target.campaign)+'</p></div>'+
      '<button type="button" id="manage-close" aria-label="关闭">×</button></div>'+
      '<p class="sub">'+esc(data?.target.shop||'')+' · Profile '+esc(target.profile)+' · '+esc(data?.target.currency||'')+
      (data?.current.channel?' · '+(data.current.channel==='mcp'?'领星 MCP':'领星 API'):'')+'</p>'+
      '<p id="manage-status" role="status">'+esc(message)+'</p>'+
      (data?'<div class="manage-history-grid">'+platformHistory('领星操作日志',data.history.lingxing)+
        platformHistory('Amazon Ads 变更历史',data.history.amazon)+
        '<details class="manage-history"><summary>智控台提交记录</summary>'+
        (local.length?'<ul>'+local.map(row=>'<li><b>'+esc(fields[row.field])+' · '+esc(statuses[row.status])+'</b><small>'+
          esc(format(row.field,row.before,data.target.currency))+' → '+esc(format(row.field,row.after,data.target.currency))+' · '+esc(row.updatedAt)+
          '</small>'+(row.reason?'<small>'+esc(row.reason)+'</small>':'')+(pending.includes(row.status)?'<button data-reconcile="'+esc(row.id)+'" '+(busy?'disabled':'')+'>刷新审批与回读</button>':'')+'</li>').join('')+
          '</ul>':'<p>此对象暂无智控台提交记录。</p>')+'</details></div>'+
        '<div class="manage-ai"><button type="button" id="manage-recommend" '+(busy?'disabled':'')+'>用历史生成 AI 建议</button>'+
        '<small>报表周期 '+esc(target.start)+' 至 '+esc(target.end)+'</small></div>'+
        (suggestion?'<section class="manage-suggestion"><h3>AI 修改建议</h3><p>'+esc(suggestion.summary)+'</p>'+
          '<p>'+esc(suggestion.verification)+'</p><small>'+esc(suggestion.evidence?.source)+' · '+
          esc(suggestion.evidence?.retrievedAt)+'</small>'+(suggestion.proposal&&(!lockedField||suggestion.proposal.field===lockedField)?
            '<button type="button" id="manage-use" '+(busy?'disabled':'')+'>带入建议值</button>':
            '<small>本次没有可带入当前项目的修改值。</small>')+'</section>':'')+renderForm()+renderRecord():'')+'</div>';
    const find=id=>dialog.querySelector('#'+id);
    find('manage-close').onclick=()=>dialog.close();
    if(find('manage-recommend'))find('manage-recommend').onclick=()=>run('正在核对历史并生成建议…',async()=>{
      suggestion=await request('recommend',target,lockedField?{field:lockedField}:undefined);
    });
    if(find('manage-use'))find('manage-use').onclick=()=>{
      field=suggestion.proposal.field;value=String(suggestion.proposal.after);record=null;render();
    };
    const form=find('manage-form');
    if(form){
      if(form.elements.field)form.elements.field.onchange=event=>{field=event.target.value;value='';record=null;render();};
      form.elements.value.oninput=event=>{
        value=event.target.value;
        if(record?.status==='preview'){record=null;dialog.querySelector('.manage-confirm')?.remove();}
      };
      form.onsubmit=event=>{
        event.preventDefault();
        run('正在回读最新值并准备预览…',async()=>{
          record=(await request('preview',target,{field,value})).record;
          data.current.fields[field]=record.before;
        });
      };
    }
    if(find('manage-confirm'))find('manage-confirm').onclick=()=>run('正在保存本地同步记录…',async()=>{
      record=(await request('confirm',target,{id:record.id,confirmed:true})).record;
      data.local=[record,...data.local.filter(row=>row.id!==record.id)];
    });
    dialog.querySelectorAll('[data-reconcile]').forEach(button=>button.onclick=()=>run('正在回读当前值…',async()=>{
      record=(await request('reconcile',target,{id:button.dataset.reconcile})).record;
      await refreshAfter();
    }));
  }

  async function refreshAfter(){
    if(record.status==='readback')data.current.fields[record.field]=record.after;
    const fresh=await request('',target).catch(()=>null);
    if(fresh)data=fresh;
    if(record.status==='readback')onReadback?.();
  }
  async function run(label,operation){
    if(busy)return;
    busy=true;message=label;render();
    try{await operation();message='';}catch(error){message=error.message;}
    busy=false;if(dialog.open)render();
  }

  let polling=false;
  const timer=setInterval(async()=>{
    if(polling||busy||!dialog.open||!data?.local.some(row=>processing(row.status)))return;
    polling=true;
    try{
      const {local}=await request('status',target);
      if(busy||!dialog.open||JSON.stringify(data.local)===JSON.stringify(local))return;
      const previous=data.local;
      data.local=local;
      if(record&&record.status!=='preview')record=local.find(row=>row.id===record.id)||record;
      for(const row of local)if(row.status==='readback'&&previous.some(old=>old.id===row.id&&old.status!=='readback')){
        data.current.fields[row.field]=row.after;
        onReadback?.();
      }
      render();
    }catch{}finally{polling=false;}
  },5000);
  dialog.addEventListener('close',()=>clearInterval(timer),{once:true});

  dialog.showModal();
  run('正在读取领星当前值和操作历史…',async()=>{data=await request('',target);});
}

export function openCampaignGroups(panel,target,report){
  const byId=new Map(report.map(row=>[String(row.row.group),row]));
  const number=value=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
  const groupStates={...states,archived:'已归档'};
  function paint(groups,currency){
    const money=value=>Number.isFinite(value)?number(value)+(currency?' '+esc(currency):''):'—';
    const rows=groups.map((group,i)=>{
      const stat=byId.get(String(group.id));
      const controls=[['bid','默认竞价'],['state','状态'],['name','组名称'],['history','历史与 AI']];
      return '<article class="campaign-group-item"><div class="campaign-group-title"><strong>'+esc(group.name)+'</strong>'+
        '<small>'+esc(group.id)+' · '+esc(groupStates[group.state]||group.state||'状态待回读')+'</small></div>'+
        '<div class="campaign-group-facts"><span>当前竞价 <b>'+money(group.bid)+'</b></span>'+
        '<span>报表花费 <b>'+money(stat?.spend)+'</b></span><span>归因订单 <b>'+number(stat?.orders)+'</b></span></div>'+
        '<div class="manage-row-actions">'+controls.map(([field,label])=>
          '<button type="button" data-group-index="'+i+'" data-group-field="'+field+'" '+
          (field==='history'||group.available.includes(field)?'':'disabled ')+'>'+label+'</button>').join('')+'</div></article>';
    }).join('');
    panel.innerHTML='<div class="campaign-group-head"><div><h3>广告组调整 · '+groups.length+' 组</h3>'+
      '<p class="sub">领星 MCP 当前设置 · 投放周期 '+esc(target.start)+' 至 '+esc(target.end)+'</p></div>'+
      '<button type="button" data-refresh-groups>刷新广告组</button></div>'+
      (rows||'<p class="sub">领星当前列表没有返回此活动的 SP 广告组。</p>');
    panel.querySelector('[data-refresh-groups]').onclick=load;
    panel.querySelectorAll('[data-group-index]').forEach(button=>button.onclick=()=>{
      const group=groups[Number(button.dataset.groupIndex)];
      openManagement({...target,group:String(group.id)},button.dataset.groupField,{onReadback:load});
    });
  }
  async function load(){
    panel.innerHTML='<p role="status">正在从领星 MCP 读取广告组…</p>';
    try{
      const response=await fetch('/api/advertising/manage/groups?'+new URLSearchParams(target));
      const body=await response.json();
      if(!response.ok)throw Error(body.error||'广告组读取失败');
      if(panel.isConnected)paint(body.groups,body.currency);
    }catch(e){
      if(!panel.isConnected)return;
      panel.innerHTML='<p role="status">'+esc(e.message)+'</p><button type="button">重试</button>';
      panel.querySelector('button').onclick=load;
    }
  }
  load();
}
