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
  console.log('PASS /system/');
  await home.selectOption('#shop-filter', '101');
  const links = await home.locator('.module-link').evaluateAll(nodes => nodes.map(n => n.href));
  assert.equal(new Set(links).size, 6);
  for (const url of [...links, origin + '/system/connections.html']) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const response = await page.goto(url, {waitUntil: 'networkidle'});
      assert.equal(response.status(), 200);
      const path = new URL(url).pathname;
      if (path.endsWith('/warehouse.html')) await page.locator('#kpiGrid > *').first().waitFor();
      if (path.endsWith('/finance.html')) await page.waitForFunction(() => document.querySelector('#fin-snapshot-id')?.textContent.includes('FIN-'));
      if (path.endsWith('/connections.html')) await page.locator('#providers button').first().waitFor();
      else await checkGlobalMenu(page);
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
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(directory, {recursive: true, force: true});
}
