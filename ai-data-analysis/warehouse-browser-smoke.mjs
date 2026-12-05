// Run against the local October 2026 demo service. Set PLAYWRIGHT_PATH to an installed Playwright package.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const base=process.env.WAREHOUSE_DEMO_URL||'http://127.0.0.1:4187';
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const response=await page.request.get(base+'/api/workspace');
  assert.ok(response.ok());
  const ws=await response.json(), facts=ws.warehouse;
  assert.equal(facts.sourceMode,'demo');
  const period='2026-10';
  const bill=facts.feeEntries.find(b=>b.period===period && b.feeType==='long_term_storage' && b.amount>0 && b.ageBucket==='181-270');
  assert.ok(bill);
  const product=facts.products.find(p=>p.sid===bill.sid && p.sku===bill.sku);
  const dashboard=base+'/system/warehouse.html';
  await page.goto(base+'/system/');
  await page.locator('#shop-filter').selectOption(bill.sid);
  const card = page.locator('#warehouse-link');
  const link = new URL(await card.getAttribute('href'), page.url());
  assert.equal(link.searchParams.get('sid'), bill.sid);
  assert.equal(link.searchParams.get('month'), period);
  assert.ok((await page.locator('#warehouse-highlight').innerText()).includes(bill.currency));
  await card.click();
  await page.waitForURL(link.href);
  assert.equal(await page.locator('#filterStore').inputValue(), bill.sid);
  await page.goto(dashboard+'?month='+period);
  await page.locator('#filterStore').selectOption(bill.sid);
  await page.locator('#filterWarehouse').selectOption(bill.warehouseId);
  await page.locator('#filterAgeBucket').selectOption(bill.ageBucket);
  await page.locator('#filterSku').fill(product.asin.toLowerCase());
  const expected=facts.feeEntries.filter(b=>b.sid===bill.sid&&b.warehouseId===bill.warehouseId&&b.sku===bill.sku&&b.feeType===bill.feeType&&b.period===period&&b.ageBucket===bill.ageBucket).reduce((n,b)=>n+b.amount,0);
  const params={sid:bill.sid,warehouse:bill.warehouseId,age:bill.ageBucket,sku:product.asin.toLowerCase(),month:period};
  await page.reload();
  const metricViews={'long-term-fees':'fees','storage-margin':'margin','inventory-age':'inventory','return-orders':'orders','fast-sellers':'fast'};
  const openCard=async view=>{
    await page.locator('a.wh-kpi-card[href$="metric='+metricViews[view]+'"]').click();
    assert.equal(new URL(page.url()).searchParams.get('view'),'metric-data');
    await page.getByText(/代入/).first().waitFor();
    await page.locator('main a[href$="view='+view+'"]').click();
  };
  for(const view of Object.keys(metricViews)){
    const link=page.locator('a.wh-kpi-card[href$="metric='+metricViews[view]+'"]');
    if(view==='long-term-fees')assert.ok((await link.innerText()).includes(expected.toFixed(2)));
    await openCard(view);
    for(const [key,value] of Object.entries(params))assert.equal(new URL(page.url()).searchParams.get(key),value);
    if(view==='long-term-fees'){
      const table=page.locator('main table').first();
      await table.getByRole('button',{name:/长期库存费/}).click();
      assert.ok((await table.locator('tbody').innerText()).includes(expected.toFixed(2)));
      await table.getByRole('button',{name:'比较方案'}).first().click();
      assert.ok((await page.locator('main section h2').innerText()).includes(product.asin));
    }else if(view==='storage-margin'){
      await page.getByRole('button',{name:/SKU GMV/}).first().click();
      assert.ok((await page.locator('main').innerText()).includes(product.sku));
    }else if(view==='inventory-age'){
      const snaps=facts.inventorySnapshots.filter(s=>s.sid===bill.sid&&s.sku===bill.sku&&s.warehouseId===bill.warehouseId&&s.date<='2026-10-31');
      const last=snaps.map(s=>s.date).sort().at(-1);
      const qty=snaps.filter(s=>s.date===last&&s.ageBucket===bill.ageBucket).reduce((n,s)=>n+s.availableQty,0);
      assert.ok((await page.locator('.age-totals').innerText()).includes('合计 '+qty.toLocaleString('en-US')+' 件'));
      await page.locator('th button[data-key=sku]').click();
    }else if(view==='return-orders'){
      await page.locator('.basis').selectOption('order');
      await page.locator('.category').selectOption('退款后亏损');
      assert.ok((await page.locator('.order-groups').innerText()).length);
    }else{
      await page.getByText(/库存缺失或过期时标为待核/).waitFor();
    }
    await page.getByRole('link',{name:/← 仓库经营分析/}).click();
    await page.locator('a.wh-kpi-card').first().waitFor();
    assert.equal(await page.locator('#filterSku').inputValue(),params.sku);
    assert.equal(await page.locator('#filterWarehouse').inputValue(),params.warehouse);
    assert.equal(await page.locator('#filterAgeBucket').inputValue(),params.age);
  }
  await page.locator('#btnResetFilters').click();
  assert.equal(await page.locator('#filterSku').inputValue(),'');
  await openCard('fast-sellers');
  const head=page.locator('[data-key="dailyOrders7"]');
  await head.click();await head.click();
  const values=(await page.locator('tbody td:nth-child(7)').allTextContents()).map(Number);
  assert.ok(values.length>1);assert.deepEqual(values,[...values].sort((a,b)=>b-a));
  await page.locator('[data-key="days7"]').click({modifiers:['Shift']});
  assert.equal(await page.locator('.age-levels > div').count(),2);
  await page.getByRole('link',{name:/← 仓库经营分析/}).click();
  await openCard('return-orders');
  await page.locator('.months').selectOption('ALL');
  const table=page.locator('.order-groups table').first();
  await table.locator('thead button[data-key="profit"]').click();
  await table.locator('tbody button').first().click();
  assert.ok((await table.innerText()).includes('商品行'));
  await page.getByRole('link',{name:/← 仓库经营分析/}).click();
  await page.locator('a.wh-kpi-card').first().waitFor();
  await page.locator('#filterSku').fill('__NO_MATCH__');
  assert.match(await page.locator('#warehouseTableBody').textContent(),/暂无/);
  await openCard('inventory-age');
  assert.match(await page.locator('.age-totals').innerText(),/0 条/);
  assert.deepEqual(errors,[]);
  console.log('五个仓库入口、组合筛选、刷新与返回、费用与库存对账、操作绑定、重置及数字多列排序全部通过。');
} finally {await browser.close();}
