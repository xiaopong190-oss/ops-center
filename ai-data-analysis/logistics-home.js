const body = document.getElementById('logistics-body');
const hint = document.getElementById('logistics-hint');
let busy = false;

function render(stats) {
  const fields = [['shipmentCount','货件'], ['legCount','运输段'], ['defectRecordCount','缺陷费记录'], ['statementCount','月度对账单']];
  if (!fields.every(([key]) => Number.isSafeInteger(stats?.[key]))) return;
  body.textContent = fields.map(([key,label]) => label + ' ' + stats[key]).join(' · ');
  const stamp=stats.lastSuccessfulSyncAt || stats.lastSyncedAt;
  hint.textContent = stamp
    ? (stats.lastSuccessfulSyncAt?'货件同步成功于 ':'货件采集于 ') + new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) + '（北京时间）' + ' · 全部店铺'
    : '全部店铺 · 尚无货件采集记录';
  if (window.systemData) window.systemData.logistics = stats;
  window.dispatchEvent(new Event('logistics-overview-updated'));
  return true;
}

async function refresh() {
  if (busy || document.hidden) return;
  busy = true;
  try {
    const response = await fetch('/api/logistics/overview', {cache:'no-store',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error();
    render(await response.json());
  } catch {
    hint.textContent = '物流台账更新失败，稍后自动重试';
  } finally {
    busy = false;
  }
}

if (body && hint) {
  if (!render(window.systemData?.logistics)) refresh();
  setInterval(refresh, 15000);
  document.addEventListener('visibilitychange', refresh);
}
