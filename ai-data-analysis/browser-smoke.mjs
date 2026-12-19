import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demoClient} from './demo.mjs';
import {connections} from './shared/connections.mjs';
import {service} from './shared/server.mjs';

async function checkGlobalMenu(page) {
  const originalViewport = page.viewportSize();
  const trigger = page.getByRole('button', {name: '全局菜单', exact: true});
  const panel = page.locator('#global-panel');
  await trigger.waitFor({state: 'visible'});
  assert.equal(await trigger.count(), 1);
  assert.equal(await page.locator('.global-trigger').count(), 0);
  assert.equal(await trigger.textContent(), '');
  assert.equal(await panel.isVisible(), false);
  try {
    for (const viewport of [originalViewport, {width: 375, height: 720}]) {
      await page.setViewportSize(viewport);
      await trigger.click();
      const icon = await trigger.boundingBox();
      const menu = await panel.boundingBox();
      assert.ok(icon && icon.y < 100, '四宫格位于页头');
      assert.ok(menu && menu.y >= icon.y + icon.height, '菜单在图标下方打开');
      assert.ok(Math.abs(menu.x - icon.x) <= 2 && menu.x + menu.width <= viewport.width, '菜单左对齐且在视口内');
      assert.ok(await panel.getByRole('link', {name: '经营首页'}).isVisible());
      assert.ok(await panel.getByRole('link', {name: 'API 与模型接入'}).isVisible());
      assert.equal(await panel.getByRole('button', {name: '同步共享数据'}).count(), page.url().includes('/tracker.html') ? 0 : 1);
      assert.ok(await panel.locator('.fullscreen-toggle').isVisible());
      await page.keyboard.press('Escape');
      assert.equal(await panel.isVisible(), false);
    }
  } finally {
    await page.setViewportSize(originalViewport);
  }
}

async function escapeFullscreenWithFocus(page, control) {
  await page.getByRole('button', {name: '全局菜单', exact: true}).click();
  await page.locator('#global-panel .fullscreen-toggle').click();
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await control.focus();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.fullscreenElement === null, null, {timeout: 5000});
}

async function checkModuleShortcuts(page) {
  const toolbar = page.locator('header dashboard-shortcuts');
  const play = toolbar.locator('[data-dashboard-playback]');
  const fullscreen = toolbar.locator('[data-dashboard-fullscreen]');
  const originalViewport = page.viewportSize();
  for (const viewport of [originalViewport, {width: 375, height: 720}]) {
    await page.setViewportSize(viewport);
    for (const button of [play, fullscreen]) {
      assert.ok(await button.locator('svg').isVisible());
      const box = await button.boundingBox();
      assert.ok(box && box.width === 40 && box.height === 40 &&
        box.x >= 0 && box.x + box.width <= viewport.width, '页头快捷图标保持统一尺寸并位于视口内');
    }
  }
  await page.setViewportSize(originalViewport);

  const isCostReview=page.url().includes('/Main.dc.html');
  const original = await play.getAttribute('aria-pressed');
  const next = original === 'true' ? 'false' : 'true';
  await play.click();
  assert.equal(await play.getAttribute('aria-pressed'), next);
  await page.waitForFunction(value => document.documentElement.dataset.dashboardPlaying === value, next);
  if (isCostReview) {
    await page.locator('#order-workspace').getByText('运营成本复核',{exact:true}).waitFor();
    const motion=await page.locator('.od-net .od-net-line').evaluate(line=>getComputedStyle(line,'::after').animationName);
    assert.equal(motion,next==='true'?'kpi-scan':'none');
    assert.equal(await page.locator('.od-sweep').evaluate(radar=>getComputedStyle(radar).animationName),'none');
  }
  if (page.url().includes('/tracker.html')) {
    await page.waitForFunction(value =>
      document.querySelector('iframe').contentDocument?.documentElement.dataset.dashboardPlaying === value, next);
  }
  await play.click();
  assert.equal(await play.getAttribute('aria-pressed'), original);

  const url = page.url();
  await fullscreen.click();
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await toolbar.getByRole('button', {name: '退出全屏', exact: true}).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.fullscreenElement === null);
  await toolbar.getByRole('button', {name: '进入全屏', exact: true}).waitFor();
  assert.equal(page.url(), url);
}

async function checkHomeShortcuts(page) {
  const toolbar = page.locator('.home-toolbar-actions');
  const play = toolbar.locator('#home-playback');
  const api = toolbar.getByRole('link', {name: 'API 与模型接入', exact: true});
  const fullscreen = toolbar.locator('#home-fullscreen');
  const menu = page.locator('#global-panel');
  const menuFullscreen = menu.locator('.fullscreen-toggle');
  const originalViewport = page.viewportSize();

  for (const viewport of [originalViewport, {width: 375, height: 720}]) {
    await page.setViewportSize(viewport);
    for (const shortcut of [play, api, fullscreen]) {
      assert.equal((await shortcut.textContent()).trim(), '');
      assert.ok(await shortcut.locator('svg').isVisible());
      const box = await shortcut.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width, '快捷图标在视口内');
    }
  }
  await page.setViewportSize(originalViewport);

  assert.equal(await play.getAttribute('aria-label'), '播放全部');
  await play.click();
  assert.equal(await play.getAttribute('aria-label'), '暂停全部');
  assert.equal(await page.locator('.page-shell').getAttribute('data-home-playing'), 'true');
  assert.ok(await play.locator('[data-icon="pause"]').isVisible());
  await play.click();
  assert.equal(await play.getAttribute('aria-label'), '播放全部');
  assert.equal(await page.locator('.page-shell').getAttribute('data-home-playing'), 'false');
  assert.ok(await play.locator('[data-icon="play"]').isVisible());

  async function checkFullscreen(active) {
    await page.waitForFunction(expected => {
      const button = document.getElementById('home-fullscreen');
      return (document.fullscreenElement === document.documentElement) === expected &&
        button.dataset.fullscreen === String(expected);
    }, active);
    const label = active ? '退出全屏' : '进入全屏';
    assert.equal(await fullscreen.getAttribute('aria-label'), label);
    assert.ok((await menuFullscreen.textContent()).includes(label));
    assert.ok(await fullscreen.locator(active ? '[data-icon="contract"]' : '[data-icon="expand"]').isVisible());
  }

  await checkFullscreen(false);
  assert.ok(await fullscreen.isEnabled(), '测试浏览器必须支持真实的全屏 API');
  await fullscreen.click();
  await checkFullscreen(true);
  await page.keyboard.press('Escape');
  await checkFullscreen(false);

  await page.getByRole('button', {name: '全局菜单', exact: true}).click();
  await menuFullscreen.click();
  await checkFullscreen(true);
  await menu.waitFor({state: 'hidden'});
  await fullscreen.click();
  await checkFullscreen(false);

  await api.click();
  await page.waitForURL('**/system/connections.html');
  await page.locator('#providers button').first().waitFor();
  await page.goBack();
  await toolbar.waitFor();
}

async function checkFilterStyle(control) {
  await control.waitFor();
  const style = await control.evaluate(el => {
    const css = getComputedStyle(el);
    return [css.borderRadius,css.backgroundColor,css.borderColor];
  });
  assert.deepEqual(style,['7px','rgb(16, 30, 42)','rgb(52, 75, 90)']);
}

async function checkFinanceAsinSearch(page) {
  const select=page.locator('#ledger-asin');
  const search=page.getByRole('combobox',{name:'搜索 ASIN'});
  const options=page.getByRole('listbox',{name:'可选 ASIN'}).getByRole('option');
  const {asin}=demoClient.products.find(p=>p.sid==='102');
  const query=asin.slice(-2).toLowerCase();
  await page.selectOption('#filter-shop','ALL');
  await page.selectOption('#filter-currency','ALL');
  await page.selectOption('#filter-month','ALL');
  const scope=page.locator('#fin-scope-summary');
  const before=await scope.textContent();
  await select.click();
  await search.fill(query[0]);
  assert.ok(await options.count()>2);
  await search.fill(query);
  assert.deepEqual(await options.allTextContents(),['全部 ASIN',asin]);
  assert.equal(await scope.textContent(),before,'输入时不改变财务范围');
  await search.press('Enter');
  assert.equal(await select.inputValue(),asin);
  assert.notEqual(await scope.textContent(),before);
  await select.click();
  await search.fill('no-match');
  await search.press('Enter');
  await search.press('Escape');
  assert.equal(await select.inputValue(),asin,'无匹配或取消不清空原筛选');
  await page.reload();
  await select.click();
  assert.equal(await options.nth(1).textContent(),asin+'最近');
  await options.nth(1).click();
  await page.selectOption('#filter-shop','101');
  assert.equal(await select.inputValue(),'');
  await select.click();
  assert.equal(await options.filter({hasText:asin}).count(),0,'跨店铺不显示范围外历史');
  await options.first().click();
  assert.equal(await select.inputValue(),'');
}

async function checkWorkspaceControls(page,path) {
  const fields={
    '/system/advertising.html':'#shop',
    '/system/Main.dc.html':'[aria-label="筛选服务商"]',
    '/system/warehouse.html':'#filterStore',
    '/system/finance.html':'#filter-shop',
    '/system/logistics.html':'#filter-status',
  };
  if (path.endsWith('/tracker.html')) {
    const board=page.frameLocator('iframe');
    await checkFilterStyle(board.locator('[data-orbit-product]'));
    const tab=board.locator('[data-ui-tabs] [aria-current=page]');
    assert.match((await tab.evaluate(el=>getComputedStyle(el).boxShadow)),/rgb\(112, 229, 196\)/);
  } else if (fields[path]) await checkFilterStyle(page.locator(fields[path]));

  if (path.endsWith('/finance.html')) await checkFinanceAsinSearch(page);

  if (path.endsWith('/logistics.html')) {
    await page.locator('#tab-ledger').click();
    const sort=page.locator('#ledger-head .ui-sort-button').first();
    await sort.press('Enter');
    assert.equal(await sort.getAttribute('data-sort-direction'),'ascending');
    await sort.click();
    assert.equal(await sort.locator('..').getAttribute('aria-sort'),'descending');
  }

  if (path.endsWith('/warehouse.html')) {
    await page.locator('#filterSku').fill('NO-RESULT-SKU');
    await page.locator('#btnResetFilters').click();
    assert.equal(await page.locator('#filterSku').inputValue(),'');
    await page.locator('#btnToggleTableView').click();
    const sort=page.locator('#tableView').getByRole('button',{name:'排序SKU / ASIN',exact:true});
    await sort.press('Enter');
    assert.equal(await sort.getAttribute('data-sort-direction'),'ascending');
    await sort.click();
    assert.equal(await sort.getAttribute('data-sort-direction'),'descending');
    assert.equal(await sort.locator('..').getAttribute('aria-sort'),'descending');
  }
}

async function checkAdvertisingSort(context,origin) {
  const page=await context.newPage();
  try {
    await page.route('**/api/advertising/report?*',route=>{
      const scope=Object.fromEntries(new URL(route.request().url()).searchParams);
      const rows=[
        {campaign:'11',campaignName:'Spend first',spend:90,sales:100},
        {campaign:'22',campaignName:'Sales first',spend:30,sales:400},
        {campaign:'33',campaignName:'Sales missing',spend:10,sales:null},
      ].map(row=>({...row,profile:'100',group:'1',type:'sb',clicks:12,impressions:70,orders:2}));
      return route.fulfill({json:{...scope,currency:'USD',retrievedAt:'2026-12-05T00:00:00Z',rows}});
    });
    await page.goto(origin+'/system/advertising.html?sid=101&basis=product&view=campaign');
    const table=page.locator('[data-ad-report]');
    const displayOrder=()=>table.locator('[data-deep]').allTextContents();
    const sales=table.getByRole('button',{name:'排序归因销售额',exact:true});
    await sales.waitFor();
    assert.match((await displayOrder())[0],/Spend first/);
    await sales.press('Enter');
    assert.equal(await sales.locator('..').getAttribute('aria-sort'),'descending');
    assert.match((await displayOrder())[0],/Sales first/);
    assert.match((await displayOrder()).at(-1),/Sales missing/);
    await sales.click();
    assert.equal(await sales.locator('..').getAttribute('aria-sort'),'ascending');
    assert.match((await displayOrder())[0],/Spend first/);
    await sales.click();
    await table.getByRole('button',{name:/Sales first/}).click();
    assert.equal(await page.locator('#campaign').inputValue(),'["100","22"]');
  } finally {
    await page.close();
  }
}

async function checkSharedTracker(browser) {
  const directory=await mkdtemp(join(tmpdir(),'analysis-shared-tracker-browser-'));
  const shops=[{sid:'101',name:'Test US',site:'US',currency:'USD'},{sid:'102',name:'Test UK',site:'UK',currency:'GBP'}];
  const listings=[{id:'fb100',sid:'101',sku:'FB100',asin:'B000000001',orders:3,currency:'$'},
    {id:'wsc01',sid:'102',sku:'WSC01',asin:'B000000002',orders:7,currency:'£'}];
  const start=Date.parse('2026-11-09'),clock=Date.parse('2026-12-06T14:00:00Z');
  const from='2026-11-09',to='2026-12-06';
  let reportReads=0;
  const client={trackerRead:()=>{reportReads++;throw Error('已同步的快照无需再取报表');}};
  const server=service({directory,client,providers:{source:client},trackerClock:()=>clock,
    loadModel:async()=>({shops,products:listings,rows:[],from,to}),warehouseDirectory:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext();
  try{
    for(const {id,sid,asin,sku,orders,currency} of listings){
      const days=Array.from({length:28},(_,index)=>({date:new Date(start+index*86_400_000).toISOString().slice(0,10),
        order_items:index?0:orders,volume:index?0:orders,sessions_total:index?0:20,amount:index?0:80,spend:0}));
      const report={from,to,range:'4w',scope:JSON.stringify([sid,asin,sku]),syncedAt:new Date(clock).toISOString(),
        metrics:{asin,orders,currency,units:orders,sessions:20,sales:80,adSpend:0,report:{}},modules:{daily:{rows:days}},hours:[]};
      const response=await context.request.post(origin+'/api/tracker/documents',{data:{op:'set',path:'links/'+id,value:{sid,asin,sku,lingxingUpdate:report}}});
      assert.equal(response.status(),200);
      const {status}=await response.json();
      assert.equal(status.find(item=>item.id===id).next,'2026-12-06T21:30:00.000Z');
    }
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage();
    let pageReads=0;
    page.on('request',request=>{if(new URL(request.url()).pathname==='/api/tracker/hourly')pageReads++;});
    await page.goto(origin+'/system/');
    await page.locator('#products-heading a').click();
    const board=page.frameLocator('iframe[title="新品跟踪工作区"]');
    for(const {id,asin,orders} of listings){
      await board.locator('[data-orbit-product]').selectOption(id);
      await board.locator('[data-act="dashboard-period"][data-v="28"]').click();
      assert.equal(await board.locator('.track-scope > span').textContent(),from+' 至 '+to);
      assert.equal(await board.locator('.track-stat[data-v="orders"] strong').textContent(),orders+' 单');
      assert.equal(await board.locator('.track-stat[data-v="sessions"] strong').textContent(),'20 次');
      await board.locator('[data-act="view"][data-v="360"]').first().click();
      await board.locator('.hero360 h2').filter({hasText:asin}).waitFor();
      assert.equal((await board.locator('.metrics360 .metric360 b').allTextContents())[2],String(orders));
      await board.getByRole('button',{name:'大盘首页',exact:true}).click();
    }
    assert.equal(pageReads,0);
    assert.equal(reportReads,0);
    console.log('PASS 主首页新品入口、两款共享快照与无重复取数');
  }finally{
    await context.close();
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
}

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const directory = await mkdtemp(join(tmpdir(), 'analysis-browser-'));
const shopLabel = '演示 <b>品牌</b> & 门店';
const client = {
  ...demoClient,
  async read(path, params) {
    const response = await demoClient.read(path, params);
    if (path.endsWith('/seller/lists')) {
      return {data: response.data.map(shop => String(shop.sid) === '101' ? {...shop, name: shopLabel} : shop)};
    }
    return response;
  }
};
const server = service({directory, demo: true, client, providers: connections({})});
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true});
  const context = await browser.newContext({reducedMotion: 'reduce'});
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const home = await context.newPage();
  await home.goto(origin + '/system/');
  await checkGlobalMenu(home);
  await checkHomeShortcuts(home);
  await checkFilterStyle(home.locator('#shop-filter'));
  console.log('PASS /system/ · 首页图标、全屏与 Esc');
  const animationLabels=['广告投放','运营成本复核','新品跟踪','物流履约与对账','仓库经营分析','财务经营分析'];
  const animationButtons=home.locator('.metric-animation');
  const globalPlayback=home.locator('#home-playback');
  assert.equal(await home.locator('.metric-chart-legend .chart-caption').count(),6);
  assert.equal(await home.locator('.metric-number + .metric-kpi-scan').count(),6);
  assert.match(await home.locator('#orders-chart-legend').textContent(),/每一笔成本，都有去向/);
  assert.deepEqual(await home.locator('#products-chart-legend .chart-key').allTextContents(),['有销量','零销量','销量待补']);
  assert.deepEqual(await home.locator('#logistics-chart-legend .chart-key').allTextContents(),['货件数量','运输段','缺陷费记录','月度对账单']);
  const globeSpin=home.getByRole('button',{name:'地球自转',exact:true});
  const globeCanvas=globeSpin.locator('canvas');
  const animationHomeUrl=home.url();
  async function checkAnimations(playing, globalLabel){
    const actual=await animationButtons.evaluateAll(buttons=>buttons.map(button=>({
      pressed:button.getAttribute('aria-pressed'),
      running:[...button.querySelectorAll('.flight,.orbit,.route')].every(element=>{
        const style=getComputedStyle(element);
        return style.animationName!=='none' && style.animationPlayState==='running';
      })
    })));
    assert.deepEqual(actual,animationLabels.map((_,index)=>({
      pressed:String(playing.includes(index)),running:playing.includes(index)
    })));
    const sweep=await home.locator('.metric-number + .metric-kpi-scan').evaluateAll(lines=>lines.map(line=>{
      const style=getComputedStyle(line,'::after');
      return [style.animationName,style.animationDuration,style.animationPlayState];
    }));
    assert.deepEqual(sweep,animationLabels.map((_,index)=>['kpi-scan','4s',playing.includes(index)?'running':'paused']));
    assert.equal(await globalPlayback.getAttribute('aria-label'),globalLabel);
    assert.equal(home.url(),animationHomeUrl,'点击动画图标应留在经营首页');
  }
  const stillGlobe=await globeCanvas.evaluate(canvas=>canvas.toDataURL());
  await globeSpin.click();
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'true');
  assert.equal(await home.locator('#atlas-sites .metric-kpi-scan').first().evaluate(line=>getComputedStyle(line,'::after').animationPlayState),'running');
  await checkAnimations([],'播放全部');
  await home.waitForFunction(still=>document.getElementById('atlas-globe').toDataURL()!==still,stillGlobe);
  await globeSpin.press('Space');
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'false');
  assert.equal(await home.locator('#atlas-sites .metric-kpi-scan').first().evaluate(line=>getComputedStyle(line,'::after').animationPlayState),'paused');
  assert.ok(await globeCanvas.evaluate(async canvas=>{
    const paused=canvas.toDataURL();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return paused===canvas.toDataURL();
  }));
  await checkAnimations([],'播放全部');
  for(const [index,label] of animationLabels.entries()){
    const icon=home.getByRole('button',{name:label+'动画',exact:true});
    await icon.click();
    await checkAnimations([index],'播放全部');
    assert.equal(await globeSpin.getAttribute('aria-pressed'),'false');
    await icon.press('Space');
    await checkAnimations([],'播放全部');
  }
  await animationButtons.nth(0).click();
  await animationButtons.nth(1).click();
  await checkAnimations([0,1],'播放全部');
  await globalPlayback.click();
  await checkAnimations([0,1,2,3,4,5],'暂停全部');
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'true');
  await globeSpin.click();
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'false');
  await checkAnimations([0,1,2,3,4,5],'暂停全部');
  await globeSpin.click();
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'true');
  await animationButtons.nth(3).click();
  await checkAnimations([0,1,2,4,5],'暂停全部');
  await globalPlayback.click();
  await checkAnimations([],'播放全部');
  assert.equal(await globeSpin.getAttribute('aria-pressed'),'false');
  console.log('PASS /system/ · 地球和六张卡片独立播放暂停、无跳转，全局播放与暂停');
  await home.selectOption('#shop-filter', '101');
  assert.match(await home.locator('#ads-chart-legend .chart-caption').textContent(),/花费与归因销售 · USD/);
  assert.equal(await home.locator('#module-ads .metric-fill').count(),2);
  const links = await home.locator('.module-link').evaluateAll(nodes => nodes.map(n => n.href));
  assert.equal(new Set(links).size, 6);
  const homeUrl=home.url();
  const firstCard=home.locator('.module-card').first();
  let requests=0;
  const mockAdReport=async route=>{
    requests++;
    const parameters=Object.fromEntries(new URL(route.request().url()).searchParams);
    assert.equal(parameters.sid,'101');
    return route.fulfill({json:{...parameters,currency:'USD',rows:[
      {profile:'1',campaign:'1',campaignName:'首页回归活动',spend:20,sales:40,impressions:100,clicks:20,orders:2}
    ]}});
  };
  await home.route('**/api/advertising/report?*',mockAdReport);
  const metricPosition=firstCard.locator('.metric-controls span');
  const initialMetric=await metricPosition.textContent();
  await firstCard.getByRole('button',{name:'下一个指标'}).click();
  assert.notEqual(await metricPosition.textContent(),initialMetric);
  await firstCard.locator('summary').click();
  assert.equal(await firstCard.locator('details').evaluate(element=>element.open),true);
  await firstCard.getByText('首页回归活动',{exact:true}).waitFor();
  assert.match(await firstCard.locator('#ads-report-charts').textContent(),/点击率 20\.0% · 转化率 10\.0%/);
  await firstCard.locator('summary').click();
  await firstCard.locator('summary').click();
  await firstCard.getByText('首页回归活动',{exact:true}).waitFor();
  assert.equal(requests,1);
  await home.unroute('**/api/advertising/report?*',mockAdReport);
  assert.equal(home.url(),homeUrl);
  await firstCard.locator('.module-link').focus();
  const keyboardPath=new URL(links[0]).pathname;
  await Promise.all([
    home.waitForURL(url=>url.pathname===keyboardPath),
    home.keyboard.press('Enter')
  ]);
  console.log('PASS /system/ · 卡片键盘跳转、指标切换与独立展开');
  for (const [index,url] of [...links, origin + '/system/connections.html'].entries()) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const path = new URL(url).pathname;
      let response;
      if(index<links.length){
        await page.goto(homeUrl);
        const card=page.locator('.module-card').nth(index);
        const stage=card.locator('.metric-stage');
        await stage.scrollIntoViewIfNeeded();
        const box=await stage.boundingBox();
        assert.ok(box);
        [response]=await Promise.all([
          page.waitForNavigation({waitUntil:'networkidle'}),
          page.mouse.click(box.x+24,box.y+18)
        ]);
        assert.equal(new URL(page.url()).pathname,path);
      }else response=await page.goto(url,{waitUntil:'networkidle'});
      assert.equal(response.status(), 200);
      if (path.endsWith('/warehouse.html')) await page.locator('#kpiGrid > *').first().waitFor();
      if (path.endsWith('/finance.html')) await page.waitForFunction(() => document.querySelector('#fin-snapshot-id')?.textContent.includes('FIN-'));
      if (path.endsWith('/connections.html')) await page.locator('#providers button').first().waitFor();
      else {
        await checkGlobalMenu(page);
        await checkModuleShortcuts(page);
        await checkWorkspaceControls(page,path);
      }
      if (path.endsWith('/logistics.html')) {
        await page.click('#tab-ratings');
        assert.equal(await page.locator('#tab-ratings').getAttribute('aria-selected'), 'true');
      }
      if (path.endsWith('/tracker.html')) {
        const board = page.frameLocator('iframe');
        await board.getByRole('button', {name: '新增链接', exact: true}).first().click();
        const add = board.locator('form[data-form="add"]');
        const product = demoClient.products.find(item => item.sid === '101');
        await add.locator('[name="sku"]').fill(product.sku);
        await add.locator('[name="asin"]').fill(product.asin);
        await add.locator('[name="sid"]').selectOption(product.sid);
        await add.getByRole('button', {name: '创建'}).click();
        await board.getByRole('button', {name: '大盘首页', exact: true}).click();
        const label = board.locator('.track-hero-copy > p').first();
        assert.ok((await label.textContent()).includes(shopLabel));
        assert.equal(await label.locator('*').count(), 0);
      }
      assert.deepEqual(errors, []);
      console.log('PASS', path);
    } catch (error) {
      console.error('FAIL', url, error.message, errors);
      process.exitCode = 1;
    } finally {
      await page.close();
    }
  }
  await checkAdvertisingSort(context,origin);
  console.log('PASS 广告升降序、空值位置和排序后活动定位');
  const product=demoClient.products.find(item=>item.sid==='101');
  const focused=await context.newPage();
  const focusedErrors=[];
  focused.on('pageerror',error=>focusedErrors.push(error.message));
  await focused.goto(origin+'/system/');
  await focused.getByRole('textbox',{name:'完整 ASIN 或 SKU'}).fill(product.sku);
  await focused.getByRole('button',{name:'查找商品'}).click();
  const matches=focused.locator('[data-product-candidate]');
  await matches.first().waitFor();
  const matchingShop=matches.filter({hasText:shopLabel});
  assert.equal(await matchingShop.count(),1);
  await matchingShop.click();
  const scope=focused.locator('#product-scope');
  const navigation=scope.getByRole('navigation',{name:'商品关联模块'});
  await navigation.getByRole('link',{name:'新品跟踪'}).click();
  const board=focused.frameLocator('iframe');
  const actions=board.getByRole('navigation',{name:'当前新品的关联模块'});
  const contentTab=board.locator('button[data-act="view"][data-v="content"]').first();
  await contentTab.click();
  await escapeFullscreenWithFocus(focused,contentTab);
  assert.equal(await contentTab.getAttribute('aria-current'),'page','内嵌新品页的当前视图保留');
  assert.equal(await actions.count(),0,'关联模块仅出现在 ASIN 360');
  await board.locator('[data-ui-tabs] [data-v="360"]').click();
  await actions.getByRole('link',{name:'广告投放'}).click();
  await focused.waitForURL(/advertising\.html/);
  await focused.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('广告商品报表'));
  assert.equal(await focused.locator('#shop').inputValue(),product.sid);
  assert.equal(await focused.locator('#basis').inputValue(),'product');
  await checkGlobalMenu(focused);
  await navigation.getByRole('link',{name:'新品跟踪'}).click();
  await board.locator('[data-ui-tabs] [data-v="360"]').click();
  await actions.getByRole('link',{name:'运营成本复核'}).click();
  await focused.waitForURL(/Main\.dc\.html/);
  await focused.getByText('暂无包含此商品的已登记订单').waitFor();
  for(const [label,path] of [['仓库经营分析','warehouse.html'],['财务分析','finance.html'],['物流履约与对账','logistics.html']]) {
    await navigation.getByRole('link',{name:label}).click();
    const url=new URL(focused.url());
    assert.ok(url.pathname.endsWith(path));
    assert.deepEqual(['productSid','productAsin','productSku'].map(key=>url.searchParams.get(key)),[product.sid,product.asin,product.sku]);
    const skuFilter = {'warehouse.html':'#filterSku','finance.html':'#filter-sku-input'}[path];
    if(skuFilter){
      if(path==='warehouse.html')await focused.locator('#kpiGrid > *').first().waitFor();
      else await focused.waitForFunction(()=>document.querySelector('#fin-snapshot-id')?.textContent.includes('FIN-'));
      const field=focused.locator(skuFilter);
      await field.fill(product.sku);
      await focused.waitForFunction(sku=>new URL(location.href).searchParams.get('sku')===sku,product.sku);
      const urlBeforeEscape=focused.url();
      await escapeFullscreenWithFocus(focused,field);
      assert.equal(await field.inputValue(),product.sku,label+'的 SKU 搜索条件保留');
      assert.equal(focused.url(),urlBeforeEscape,label+'的商品范围和筛选 URL 保留');
    }
    await checkGlobalMenu(focused);
  }
  await focused.getByRole('heading',{name:'关联 FBA 货件'}).waitFor();
  assert.equal(await focused.locator('#tab-fulfillment').isVisible(),false);
  await scope.getByRole('link',{name:'退出商品联查'}).click();
  await focused.locator('#tab-fulfillment').waitFor();
  assert.deepEqual(focusedErrors,[]);
  console.log('PASS ASIN / SKU 跨模块联查与退出');

  const scheduleProbe=await context.newPage();
  let scheduleWrites=0;
  await scheduleProbe.route('**/api/tracker/schedule',route=>{
    scheduleWrites++;
    return route.fulfill({json:{links:[]}});
  });
  await scheduleProbe.route('**/system/board?*',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace('window.trackerSourceMode=window.systemData.mode;', 'window.trackerSourceMode="live";');
    await route.fulfill({response,body});
  });
  await scheduleProbe.goto(origin+'/system/');
  await scheduleProbe.evaluate(({sid,sku,asin})=>{
    const key='ai-tracker-designated-v1-'+(window.systemData?.dataset||'live');
    localStorage.setItem(key,JSON.stringify({'links/schedule-regression':{sid,sku,asin}}));
  },product);
  const identity=new URLSearchParams({productSid:product.sid,productAsin:product.asin,productSku:product.sku});
  await scheduleProbe.goto(origin+'/system/tracker.html?'+identity);
  const scheduleBoard=scheduleProbe.frameLocator('iframe');
  await scheduleBoard.locator('[data-ui-tabs] [data-v="360"]').click();
  await scheduleBoard.getByRole('navigation',{name:'当前新品的关联模块'}).waitFor();
  assert.equal(await scheduleProbe.locator('iframe').evaluate(frame=>frame.contentWindow.trackerSourceMode),'live');
  await scheduleProbe.waitForLoadState('networkidle');
  assert.equal(scheduleWrites,0,'只打开一个新品时不得覆盖完整的定时跟踪名单');
  console.log('PASS 商品联查不修改新品定时配置');
  await checkSharedTracker(browser);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(directory, {recursive: true, force: true});
}
