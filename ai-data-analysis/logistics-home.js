const body = document.getElementById('logistics-body');
const hint = document.getElementById('logistics-hint');
let busy = false;

function render(stats) {
  const fields = [['shipmentCount','货件'], ['legCount','运输段'], ['feeCount','缺陷费记录'], ['statementCount','月度对账单']];
  if (!fields.every(([key]) => Number.isSafeInteger(stats?.[key]))) return;
  body.textContent = fields.map(([key,label]) => label + ' ' + stats[key]).join(' · ');
  hint.textContent = stats.lastSyncedAt
    ? '货件采集于 ' + new Date(stats.lastSyncedAt).toLocaleString('zh-CN') + ' · 全部店铺'
    : '全部店铺 · 尚无货件采集记录';
  if (window.systemData) window.systemData.logistics = stats;
}

async function refresh() {
  if (busy || document.hidden) return;
  busy = true;
  try {
    const response = await fetch('/api/logistics/overview', {cache:'no-store',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error();
    const {shipmentCount,legCount,feeCount,statementCount,lastSyncedAt,dataMode} = await response.json();
    render({shipmentCount,legCount,feeCount,statementCount,lastSyncedAt,dataMode});
  } catch {
    hint.textContent = '物流台账更新失败，稍后自动重试';
  } finally {
    busy = false;
  }
}

if (body && hint) {
  render(window.systemData?.logistics);
  refresh();
  setInterval(refresh, 15000);
  document.addEventListener('visibilitychange', refresh);
}
