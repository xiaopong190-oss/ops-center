const filter = document.querySelector('#shop-filter');
function renderWarehouseHighlight() {
  const sid = filter.value || 'all';
  const item = window.systemData?.warehouseHighlights?.[sid === 'all' ? 'ALL' : sid];
  const query = new URLSearchParams();
  if (sid !== 'all') query.set('sid', sid);
  if (item?.periodMonth) query.set('month', item.periodMonth);
  document.querySelector('#warehouse-link').href = './warehouse.html?' + query;
  const amounts = Object.entries(item?.byCurrency || {}).map(([currency, value]) =>
    currency + ' ' + value.toLocaleString('zh-CN', {maximumFractionDigits: 2}));
  document.querySelector('#warehouse-highlight').textContent = amounts.join('　') || '仓储账单待补';
  document.querySelector('#warehouse-period').textContent = item ? [
    item.periodMonth, item.momPct == null ? '环比待补' : '环比 ' + item.momPct + '%'
  ].join(' · ') : '';
}
filter.addEventListener('change', renderWarehouseHighlight);
renderWarehouseHighlight();
