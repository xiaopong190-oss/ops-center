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

const homeFullscreenShortcut = document.getElementById('home-fullscreen');
const dashboardFrame = document.querySelector('iframe[data-fullscreen-keys]');
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
let dashboardPlaying = !motionPreference.matches &&
  !document.querySelector('dashboard-shortcuts[data-playback-default="paused"]');

function syncFramePlayback() {
  const root = dashboardFrame?.contentDocument?.documentElement;
  if (root) root.dataset.dashboardPlaying = String(dashboardPlaying);
}

function labelShortcut(button, label) {
  button.setAttribute('aria-label', label);
  button.title = label;
}

function updatePlaybackShortcut(button) {
  button.setAttribute('aria-pressed', String(dashboardPlaying));
  labelShortcut(button, dashboardPlaying ? '暂停全部' : '播放全部');
}

function updateShortcuts(action, update) {
  for (const toolbar of document.querySelectorAll('dashboard-shortcuts')) {
    const control = (toolbar.shadowRoot ?? toolbar).querySelector('[data-dashboard-' + action + ']');
    if (control) update(control);
  }
}

window.dashboardPlayback = {
  get playing() { return dashboardPlaying; },
  setPlaying(playing) {
    if (dashboardPlaying === playing) return;
    dashboardPlaying = playing;
    document.documentElement.dataset.dashboardPlaying = String(playing);
    syncFramePlayback();
    updateShortcuts('playback', updatePlaybackShortcut);
    window.dispatchEvent(new CustomEvent('dashboardplaybackchange', {detail: playing}));
  },
};
document.documentElement.dataset.dashboardPlaying = String(dashboardPlaying);
motionPreference.addEventListener('change', event => {
  if (event.matches) window.dashboardPlayback.setPlaying(false);
});

function updateFullscreenShortcut(button, label, active = Boolean(document.fullscreenElement)) {
  button.disabled = !document.fullscreenEnabled;
  button.dataset.fullscreen = String(active);
  button.setAttribute('aria-pressed', String(active));
  labelShortcut(button, label);
}

function currentFullscreenLabel() {
  if (!document.fullscreenEnabled) return '浏览器未开放全屏';
  return document.fullscreenElement ? '退出全屏' : '进入全屏';
}

function updateFullscreenButton(label = currentFullscreenLabel()) {
  fullscreenButton.disabled = !document.fullscreenEnabled;
  escapeHint.hidden = fullscreenButton.disabled;
  fullscreenLabel.textContent = label;
  updateShortcuts('fullscreen', button => updateFullscreenShortcut(button, label));
  if (homeFullscreenShortcut) updateFullscreenShortcut(homeFullscreenShortcut, label);
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    if (globalPanel.matches(':popover-open')) globalPanel.hidePopover();
  } catch {
    updateFullscreenButton('全屏切换失败，点击重试');
  }
}

const shortcutIcons = {
  playback: '<path data-icon="play" d="M8 5.5 19 12 8 18.5Z"/><path data-icon="pause" d="M9 5v14m6-14v14"/>',
  fullscreen: '<path data-icon="expand" d="M9 4H4v5m11-5h5v5m0 6v5h-5m-6 0H4v-5"/><path data-icon="contract" d="M4 9h5V4m11 5h-5V4m0 16v-5h5m-11 5v-5H4"/>',
};

function buildShortcut(action, id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'toolbar-icon';
  button.setAttribute('data-dashboard-' + action, '');
  if (id) button.id = id;
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + shortcutIcons[action] + '</svg>';
  return button;
}

customElements.define('dashboard-shortcuts', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot || this.querySelector('[data-dashboard-playback]')) return;
    let toolbar = this;
    if (this.hasAttribute('data-isolate-controls')) {
      // The cost template reconciles light DOM children during each render.
      toolbar = this.attachShadow({mode: 'open'});
      const stylesheet = document.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = './global-navigation.css';
      toolbar.append(stylesheet);
    }
    this.setAttribute('role', 'group');
    this.setAttribute('aria-label', '播放与全屏');
    const playback = buildShortcut('playback', this.dataset.playbackId);
    if (this.dataset.playbackControls) playback.setAttribute('aria-controls', this.dataset.playbackControls);
    updatePlaybackShortcut(playback);
    playback.addEventListener('click', () => window.dashboardPlayback.setPlaying(!dashboardPlaying));
    const fullscreen = buildShortcut('fullscreen', this.dataset.fullscreenId);
    updateFullscreenShortcut(fullscreen, currentFullscreenLabel());
    fullscreen.addEventListener('click', toggleFullscreen);
    toolbar.prepend(playback);
    toolbar.append(fullscreen);
  }
});

updateFullscreenButton();
document.addEventListener('fullscreenchange', () => updateFullscreenButton());
fullscreenButton.addEventListener('click', toggleFullscreen);
homeFullscreenShortcut?.addEventListener('click', toggleFullscreen);
function exitFullscreenOnEscape(event) {
  if (event.key !== 'Escape' || !document.fullscreenElement) return;
  // Handle Esc before a module or a search input uses it to clear a filter.
  event.preventDefault();
  event.stopImmediatePropagation();
  document.exitFullscreen().catch(() => updateFullscreenButton());
}

window.addEventListener('keydown', exitFullscreenOnEscape, true);
if (dashboardFrame) {
  const bindFrameShortcuts = () => {
    dashboardFrame.contentDocument?.defaultView?.addEventListener('keydown', exitFullscreenOnEscape, true);
    syncFramePlayback();
  };
  dashboardFrame.addEventListener('load', bindFrameShortcuts);
  bindFrameShortcuts();
}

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
