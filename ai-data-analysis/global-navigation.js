const globalPanel = document.getElementById('global-panel');
const globalTrigger = document.getElementById('global-trigger');
if (globalTrigger) {
  function positionGlobalMenu() {
    const {bottom, left} = globalTrigger.getBoundingClientRect();
    globalPanel.style.setProperty('--menu-top', Math.max(8, bottom + 8) + 'px');
    const rightEdge = document.documentElement.clientWidth - Math.min(292, document.documentElement.clientWidth - 24) - 12;
    globalPanel.style.setProperty('--menu-left', Math.max(12, Math.min(left, rightEdge)) + 'px');
  }
  globalPanel.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') positionGlobalMenu();
  });
  function repositionOpenMenu() {
    if (globalPanel.matches(':popover-open')) positionGlobalMenu();
  }
  window.addEventListener('resize', repositionOpenMenu);
  window.addEventListener('scroll', repositionOpenMenu, {passive: true});
}
if (!globalPanel.querySelector('a[href="./finance.html"]')) {
  const link = document.createElement('a');
  link.href = './finance.html';
  link.textContent = '财务经营分析';
  globalPanel.append(link);
}
if (!globalPanel.querySelector('a[href="./warehouse.html"]')) {
  const warehouseLink = document.createElement('a');
  warehouseLink.href = './warehouse.html';
  warehouseLink.textContent = '仓库经营分析';
  globalPanel.append(warehouseLink);
}
globalPanel.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const destination = document.getElementById(link.hash.slice(1));
  if (!destination) return;
  event.preventDefault();
  globalPanel.hidePopover();
  destination.focus({ preventScroll: true });
  destination.scrollIntoView({ block: 'start' });
});

const fullscreenButton = document.createElement('button');
fullscreenButton.type = 'button';
const fullscreenLabel = document.createElement('span');
const escapeHint = document.createElement('kbd');
escapeHint.textContent = 'Esc 退出';
fullscreenButton.className = 'fullscreen-toggle';
fullscreenButton.append(fullscreenLabel, escapeHint);
globalPanel.prepend(fullscreenButton);

const fullscreenShortcut = document.getElementById('home-fullscreen');
function setFullscreenLabel(label) {
  fullscreenLabel.textContent = label;
  if (fullscreenShortcut) {
    fullscreenShortcut.setAttribute('aria-label', label);
    fullscreenShortcut.title = label;
  }
}

function updateFullscreenButton() {
  const enabled = document.fullscreenEnabled;
  const active = Boolean(document.fullscreenElement);
  fullscreenButton.disabled = !enabled;
  escapeHint.hidden = !enabled;
  if (fullscreenShortcut) {
    fullscreenShortcut.disabled = !enabled;
    fullscreenShortcut.dataset.fullscreen = String(active);
  }
  setFullscreenLabel(!enabled ? '浏览器未开放全屏' : active ? '退出全屏' : '进入全屏');
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    if (globalPanel.matches(':popover-open')) globalPanel.hidePopover();
  } catch {
    setFullscreenLabel('全屏切换失败，点击重试');
  }
}

updateFullscreenButton();
document.addEventListener('fullscreenchange', updateFullscreenButton);
fullscreenButton.addEventListener('click', toggleFullscreen);
fullscreenShortcut?.addEventListener('click', toggleFullscreen);
// Browsers also handle Escape natively when focus is inside a module iframe.
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.fullscreenElement) {
    document.exitFullscreen().catch(updateFullscreenButton);
  }
});

const source = window.systemNavigationData || window.systemData;
if (source) {
  const heading = document.createElement('h2');
  heading.textContent = '全局数据源 · ' + (source.dataset ? '共享演示模型' : source.mode === 'demo' ? '模拟领星' : '领星 '+(source.transport||'API'));
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '同步共享数据';
  let version = source.syncedAt ? '数据版本 ' + new Date(source.syncedAt).toLocaleString('zh-CN') : '尚无已同步数据';
  status.textContent = [version, source.syncError].filter(Boolean).join(' · ');
  const settingsLink=document.createElement('a');
  settingsLink.href='./connections.html';
  settingsLink.textContent='API 与模型接入';
  globalPanel.append(heading, status, settingsLink);
  if (!source.trackerScoped) globalPanel.append(button);
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('workspace-sync') : null;
  async function update(result) {
    if (result.error) {
      status.textContent = '同步失败 · ' + result.error + ' · ' + version;
    } else if (result.syncedAt && result.syncedAt !== source.syncedAt) {
      const app=document.querySelector('iframe');
      if(source.trackerScoped || document.getElementById('ad-dashboard')){location.reload();return;}
      if(app){
        const response=await fetch('/api/workspace');
        if(!response.ok)throw Error('共享版本读取失败');
        const latest=await response.json();
        Object.assign(source,latest);
        version='数据版本 '+new Date(latest.syncedAt).toLocaleString('zh-CN');
        status.textContent=version;
        app.contentWindow.location.reload();
      }else location.reload();
    }
  }
  if (channel) channel.onmessage = event => update(event.data).catch(error=>{status.textContent=error.message;});
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = '正在同步所有店铺…';
    try {
      const response = await fetch('/api/workspace/sync', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      const result = await response.json();
      if (!response.ok && !result.error) throw Error('共享服务暂时不可用');
      channel?.postMessage(result);
      await update(result);
    } catch (error) {
      update({error:error.message});
    } finally {
      button.disabled = false;
    }
  };
}
