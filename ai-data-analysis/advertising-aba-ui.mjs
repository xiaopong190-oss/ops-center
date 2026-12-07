const endpoint='/api/advertising/aba';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatter=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'});
const time=value=>value?formatter.format(new Date(value)):'暂无';
const week=value=>value?value.start+' 至 '+value.end:'—';
const number=value=>Number.isFinite(value)?value.toLocaleString('zh-CN'):'—';
const percentage=value=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:6})+'%':'—';

async function request(url,options){
  const response=await fetch(url,options);
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'ABA 周报请求失败');
  return result;
}
export function readAbaEvidence({scope,keyword}){
  return request(endpoint+'?'+new URLSearchParams({sid:scope.sid,start:scope.start,end:scope.end,keyword:keyword||''}));
}

export function abaForReview(result){
  if(!result?.record)return null;
  const {query,rank,searchVolume,retrievedAt}=result.record;
  return {来源:result.source,站点:result.country,报告周:result.period,关键词:query,写入时间:retrievedAt,
    ABA排名:rank,市场周搜索量:searchVolume};
}

export function abaShareEvidence(result){
  if(!result?.record)return '';
  const {leaders}=result.record;
  const source=[result.source?.provider,result.source?.tool].filter(Boolean).join(' · ')||'—';
  const period=week(result.period);
  const rows=leaders.map(({asin,clickShare,conversionShare})=>'<tr><th scope="row">'+esc(asin)+
    '</th><td>'+percentage(clickShare)+'</td><td>'+percentage(conversionShare)+'</td><td>'+esc(source)+
    '</td><td>'+esc(period)+'</td></tr>').join('');
  return '<section class="bid-diagnosis"><h3 id="aba-share-title">西柚 ABA 商品份额</h3>'+
    (rows?'<p class="sub">按西柚周报原顺序列出。— 表示该字段缺值。</p><div class="scroll">'+
      '<table aria-labelledby="aba-share-title"><thead><tr><th scope="col">ASIN</th><th scope="col">点击份额</th>'+
      '<th scope="col">转化份额</th><th scope="col">来源</th><th scope="col">报告周</th></tr></thead><tbody>'+rows+
      '</tbody></table></div>':'<p class="sub">这期西柚周报暂无 ASIN 份额记录。</p>')+'</section>';
}

function syncStatus(label,status){
  if(!status)return '<p class="sub">'+label+' · 暂无同步记录</p>';
  return '<p class="sub">'+label+' · '+esc(week(status.week))+' · 最后成功 '+esc(time(status.lastSuccess))+
    (status.lastSuccessWeek&&status.lastSuccessWeek.start!==status.week.start?'（'+esc(week(status.lastSuccessWeek))+'）':'')+
    ' · 最后尝试 '+esc(time(status.lastAttempt))+'</p>'+
    (status.error?'<p class="diagnosis-note">'+label+'失败原因 · '+esc(status.error)+'</p>':'');
}

export function mountAbaPanel(root,{scope,keyword,editable,evidence}){
  let result=evidence,busy=false,notice='',failed=false;
  async function read(){
    try{result=await readAbaEvidence({scope,keyword});}catch(error){failed=true;notice=error.message;}
    paint();
  }
  async function write(reportWeek){
    busy=true;notice='';failed=false;paint();
    try{
      const sync=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({sid:scope.sid,keyword,week:reportWeek})});
      failed=Boolean(sync.error);
      notice=week(sync.week)+' · '+(sync.error?'同步失败 · '+sync.error+'。上次记录仍可回读。':'已同步 '+number(sync.synced)+' 条关键词记录');
      await read();
    }catch(error){failed=true;notice=error.message;}
    finally{busy=false;paint();}
  }
  function paint(){
    if(!root.isConnected)return;
    const record=result?.record;
    const report=record?'<dl class="bid-facts"><div><dt>关键词</dt><dd>'+esc(record.query)+'</dd></div><div><dt>ABA 排名</dt><dd>'+number(record.rank)+
      '</dd></div><div><dt>市场周搜索量</dt><dd>'+number(record.searchVolume)+'</dd></div><div><dt>数据写入时间</dt><dd>'+esc(time(record.retrievedAt))+
      '</dd></div></dl><p class="sub">西柚 MCP · '+esc(week(result.period))+
      (result.requested?.start!==result.period.start?' · 当前周暂无数据，显示所选日期内的上次记录':'')+'</p>':'';
    const controls=editable&&keyword&&result?'<div class="write-shortcuts"><button type="button" class="link" data-aba-refresh '+(busy?'disabled':'')+'>'+
      (busy?'同步中…':'刷新最近完整周')+'</button><form data-aba-history class="aba-history"><label>历史报告周（周日）<input name="week" type="date" max="'+
      esc(result.latest.start)+'" '+(busy?'disabled':'required')+'></label><button type="submit" class="link" '+(busy?'disabled':'')+'>历史补录</button></form></div>':'';
    root.innerHTML='<article class="card"><div class="section-head"><h2>ABA 关键词周报</h2>'+controls+'</div>'+
      (result?'<p class="sub">'+esc(result.country)+' · 最近完整周 '+esc(week(result.latest))+'</p>'+syncStatus('每周自动同步',result.weekly)+
        (result.manual?syncStatus('所选报告周手动同步',result.manual):'')+report+
        (!record?'<p class="sub">'+(keyword?'所选日期内暂无已保存的完整周记录。':'选择具体关键词后查看、刷新或补录周报。')+'</p>':''):
        (!failed?'<p role="status" class="sub">正在回读本机 ABA 数据…</p>':''))+
      (notice?'<p '+(failed?'role="alert" class="diagnosis-note"':'role="status"')+'>'+esc(notice)+'</p>':'')+'</article>';
    const refresh=root.querySelector('[data-aba-refresh]');if(refresh)refresh.onclick=()=>write('');
    const history=root.querySelector('[data-aba-history]');if(history)history.onsubmit=event=>{
      event.preventDefault();write(new FormData(history).get('week'));
    };
  }
  paint();if(!result)read();
}
