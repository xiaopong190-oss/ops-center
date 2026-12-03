import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const base = process.env.LOGISTICS_BASE || 'http://127.0.0.1:4194';
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const api = async path => {
  const res = await page.request.get(base+'/api/logistics/'+path);
  assert.equal(res.status(),200,path);
  return res.json();
};
try {
  await page.goto(base+'/system/logistics.html');
  await page.waitForSelector('#filter-account option:nth-child(2)',{state:'attached'});
  const [overview,all,fees,ratings,carriers] = await Promise.all([
    api('overview'),api('board'),api('inbound-defect-fees'),api('ratings'),api('carriers')
  ]);
  assert.equal(all.rows.length,overview.shipmentCount);
  assert.equal(overview.automaticUpdates.intervalHours,24);
  assert.ok(all.rows.every(r => !['CANCELLED','CANCELED'].includes(r.status)));
  const names = new Set(carriers.carriers.map(c=>c.name));
  assert.ok(ratings.ratings.every(r=>names.has(r.carrierName)));
  const seen = new Set();
  for (const account of overview.accounts) {
    const q = new URLSearchParams({account:account.id});
    const {rows} = await api('board?'+q);
    assert.equal(rows.length,account.count);
    for (const row of rows) {
      const key = row.sid+'|'+row.id;
      assert.ok(!seen.has(key),key);
      seen.add(key);
    }
    for (const status of new Set(rows.map(r=>r.status))) {
      const result = await api('shipments?'+q+'&limit=1&sourceStatus='+encodeURIComponent(status));
      assert.equal(result.total,rows.filter(r=>r.status===status).length);
    }
    const pending = await api('shipments?'+q+'&pendingExpense=1&limit=1');
    assert.equal(pending.total,rows.filter(r=>r.total==null).length);
  }
  assert.equal(seen.size,all.rows.length);
  await page.evaluate(()=>{location.hash='ledger?group=expense&view=all&account=all';});
  const pendingRows=all.rows.filter(r=>r.missing.length);
  assert.equal(pendingRows.length,all.rows.filter(r=>r.total==null).length);
  await page.locator('#ledger-pending').check();
  const count=()=>page.locator('#ledger-total').innerText();
  assert.ok((await count()).includes('匹配 '+pendingRows.length+' 票'));
  for(const field of new Set(pendingRows.flatMap(r=>r.missing))){
    await page.locator('#ledger-head select[data-filter-col="4"]').selectOption(field);
    assert.ok((await count()).includes('匹配 '+pendingRows.filter(r=>r.missing.includes(field)).length+' 票'));
    const cells=await page.locator('#ledger-body tr td:nth-child(5)').allTextContents();
    assert.ok(cells.length && cells.every(cell=>cell.split('、').includes(field)));
  }
  await page.locator('#ledger-clear').click();
  assert.equal(await page.locator('#ledger-pending').isChecked(),false);
  assert.equal(parseInt(await count()),all.rows.length);
  assert.equal((await api('board?account=nonexistent-test-account')).rows.length,0);
  for (const tab of ['fulfillment','ledger','defects','settlements','ratings']) {
    await page.locator('#tab-'+tab).click();
    assert.ok(await page.locator('#panel-'+tab).isVisible(),tab);
  }
  assert.ok((await page.locator('#rating-period').innerText()).includes(ratings.samplePeriod));
  for (const [group,filter,expected] of [
    ['transport','IN_TRANSIT',all.rows.filter(r=>r.status==='IN_TRANSIT').length],
    ['receipt','',all.rows.length],['partner','',all.rows.length],
    ['expense','待补录',all.rows.filter(r=>r.total==null).length],['freight','',all.rows.length],
    ['defect','',fees.lines.length]
  ]) {
    await page.evaluate(hash=>{location.hash=hash},'ledger?'+new URLSearchParams({group,filter,account:'all'}));
    await page.waitForFunction(({group,expected})=>document.querySelector('#ledger-group').value===group &&
      parseInt(document.querySelector('#ledger-total').textContent)===expected,{group,expected});
    await page.locator('#ledger-head button[data-col="0"]').click();
    if(expected>50) {
      await page.locator('#ledger-next').click();
      assert.match(await page.locator('#ledger-page').innerText(),/^2 \/ /);
    }
    await page.locator('#ledger-search').fill('NO_MATCH_TEST_6942');
    assert.match(await page.locator('#ledger-total').innerText(),/匹配 0/);
    if(group==='defect') assert.doesNotMatch(await page.locator('#ledger-total').innerText(),/净扣费/);
  }
  if (fees.lines.length) {
    const line = fees.lines[0];
    await page.locator('#ledger-search').fill(line.line_id);
    const signed = Number(line.amount);
    const amount = (-signed).toFixed((line.amount.split('.')[1] || '').length);
    assert.ok((await page.locator('#ledger-total').innerText()).includes('净扣费 '+line.currency+' '+amount));
    await page.locator('#tab-defects').click();
    await page.locator('#inbound-fee-account').selectOption(line.account_id);
    await page.locator('#inbound-fee-search').fill(line.line_id);
    assert.ok((await page.locator('#inbound-fee-summary').innerText()).includes('1 条 · 净扣费 '+line.currency+' '+amount));
  }
  const moving = all.rows.filter(r=>['IN_TRANSIT','SHIPPED'].includes(r.status));
  const withReceipt = all.rows.filter(r=>r.received>0);
  await page.evaluate(()=>{location.hash='ledger?group=transport&view=all&account=all'});
  await page.waitForSelector('#ledger-head select[aria-label="筛选FBA 收货"]');
  assert.equal(parseInt(await page.locator('#ledger-total').innerText()),all.rows.length);
  const shop = all.rows.find(r=>r.shop)?.shop;
  const shopRows = all.rows.filter(r=>r.shop===shop);
  if(shopRows.length) {
    await page.locator('#ledger-head select[aria-label="筛选店铺名称"]').selectOption(shop);
    assert.ok((await page.locator('#ledger-total').innerText()).includes('匹配 '+shopRows.length+' 票'));
    await page.locator('#ledger-clear').click();
  }
  assert.equal(await page.locator('#ledger-head select[aria-label="筛选最近确认地点"]').count(),all.rows.some(r=>r.location)?1:0);
  assert.equal(await page.locator('#hero-actual').evaluate(el=>el.parentElement.hidden),!moving.some(r=>r.location));
  assert.equal(await page.locator('#ledger-head select[aria-label="筛选运单号"]').count(),0);
  if (withReceipt.length) {
    await page.locator('#ledger-head select[aria-label="筛选FBA 收货"]').selectOption('已有接收');
    assert.ok((await page.locator('#ledger-total').innerText()).includes('匹配 '+withReceipt.length+' 票'));
    assert.ok((await page.locator('#ledger-body').innerText()).includes(withReceipt[0].id));
  }
  const account = overview.accounts[0];
  const scoped = await api('board?account='+encodeURIComponent(account.id));
  await page.locator('#tab-fulfillment').click();
  await Promise.all([
    page.waitForResponse(r => r.url().includes('/api/logistics/board?account='+encodeURIComponent(account.id))),
    page.locator('#filter-account').selectOption(account.id)
  ]);
  const transport = scoped.rows.filter(r=>r.status==='IN_TRANSIT');
  await page.evaluate(hash=>{location.hash=hash},'ledger?'+new URLSearchParams({group:'transport',filter:'IN_TRANSIT',account:account.id}));
  await page.waitForFunction(n=>document.querySelector('#ledger-group').value==='transport' &&
    parseInt(document.querySelector('#ledger-total').textContent)===n,transport.length);
  if(transport.length) {
    await page.locator('#ledger-head select[data-filter-col="0"]').selectOption({label:transport[0].id});
    assert.match(await page.locator('#ledger-total').innerText(),/匹配 1 票/);
    assert.ok((await page.locator('#ledger-body').innerText()).includes(transport[0].id));
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({accounts:overview.accounts.length,shipments:seen.size,feeLines:fees.lines.length,ratingPeriod:ratings.samplePeriod,updates:overview.automaticUpdates}));
} finally {await browser.close();}
