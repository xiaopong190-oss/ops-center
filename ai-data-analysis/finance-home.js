const filter=document.getElementById('shop-filter');
function renderFinance() {
  const sid=filter.value || 'all';
  const overview=window.systemData?.financeHighlights?.[sid] || [];
  const link=document.getElementById('finance-link');
  const query=new URLSearchParams();
  if(sid!=='all') query.set('sid',sid);
  if(overview[0]) query.set('month',overview[0].month);
  link.href='./finance.html?'+query;
  document.getElementById('finance-highlight').textContent=overview.map(r=>
    r.currency+' '+r.profit.toLocaleString('zh-CN',{maximumFractionDigits:2})+(r.provisional?'（暂估）':'')
  ).join('　') || '财务数据待补';
  document.getElementById('finance-period').textContent=overview.length ?
    overview[0].month+' · '+overview.map(r=>r.currency+' 最大成本项 '+r.largest).join(' / ') : '';
}
filter.addEventListener('change',renderFinance);
renderFinance();
