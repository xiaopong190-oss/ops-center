import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {currencyDecimals,formatMinor,parseCurrencyToMinor} from './decimal.mjs';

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
  if(overview.automaticUpdates)assert.equal(overview.automaticUpdates.intervalHours,24);
  assert.ok(all.rows.every(r => !['CANCELLED','CANCELED'].includes(r.status)));
  const names = new Set(carriers.carriers.map(c=>c.name));
  assert.ok(ratings.ratings.every(r=>names.has(r.carrierName)));
  const select=page.locator('#filter-account'),siteSelect=page.locator('#filter-account-site');
  const amounts=page.locator('#hero-expense a');
  const anomalyCategories=[
    ['已录入未分摊',row=>row.expense.dispatchStatus==='已录入未分摊'],
    ['到仓时效异常',row=>row.anomaly||['delayed','overdue'].includes(row.arrivalStatus)],
    ['收货数量差异',row=>['超收','SKU 收货差异'].includes(row.receipt)||(row.status==='CLOSED'&&row.short>0)]
  ];
  const anyAnomaly=row=>anomalyCategories.some(([,matches])=>matches(row));
  async function verifyScope(label,rows,expected,period='近半年'){
    const settled=rows.filter(r=>r.total!=null);
    const scope=label+' · '+period;
    const caption=scope+' · '+settled.length+' / '+rows.length+' 票已核算';
    await page.waitForFunction(text=>document.querySelector('#expense-scope').textContent===text,caption);
    assert.deepEqual((await amounts.allTextContents()).sort(),[...expected].sort());
    assert.equal(await page.locator('#receipt-scope').innerText(),scope+' · '+rows.length+' 票货件');
    const receiptCounts=await page.locator('#receipt-bars strong').allTextContents();
    assert.equal(receiptCounts.reduce((sum,count)=>sum+Number(count),0),rows.length);
    if(!expected.length)assert.equal(await page.locator('#hero-expense').innerText(),'暂无已核算金额');
    assert.equal(await page.locator('#hero-anomaly-total').innerText(),rows.filter(anyAnomaly).length+' 票异常货件');
    assert.equal(await page.locator('#anomaly-scope').innerText(),scope);
    for(const label of ['未关联发货单','未录入运费','已录入未分摊']){
      const count=page.locator('#dispatch-breakdown a').filter({hasText:label}).locator('strong');
      assert.equal(await count.innerText(),rows.filter(row=>row.expense.dispatchStatus===label).length+' 票');
    }
    for(const [label,matches] of anomalyCategories){
      const count=page.locator('#hero-anomaly-breakdown a').filter({hasText:label}).locator('strong');
      assert.equal(await count.innerText(),rows.filter(matches).length+' 票');
    }
  }
  assert.equal(await page.locator('#account-expenses').count(),0);
  await verifyScope('全部账号',all.rows,all.expenses);
  const layout=()=>page.evaluate(()=>{
    const expense=document.getElementById('expense-panel').getBoundingClientRect();
    const anomaly=document.getElementById('anomaly-panel').getBoundingClientRect();
    return {aligned:Math.abs(expense.top-anomaly.top)<1,onRight:anomaly.left>=expense.right,stacked:anomaly.top>=expense.bottom};
  });
  const desktop=await layout();
  assert.ok(desktop.aligned && desktop.onRight,'异常订单在费用卡右侧');
  const originalViewport=page.viewportSize();
  await page.setViewportSize({width:390,height:844});
  assert.ok((await layout()).stacked,'窄屏时异常订单位于费用卡下方');
  await page.setViewportSize(originalViewport);
  for(const [selector,title,matches] of [
    ['#hero-anomaly-total a','全部异常',anyAnomaly],
    ...anomalyCategories.map(([label,rule])=>['#hero-anomaly-breakdown a',label,rule])
  ]){
    await page.locator(selector).filter({hasText:title==='全部异常'?'票异常货件':title}).click();
    await page.locator('#panel-ledger').waitFor({state:'visible'});
    assert.match(await page.locator('#ledger-title').innerText(),new RegExp(title));
    assert.equal(parseInt(await page.locator('#ledger-total').innerText()),all.rows.filter(matches).length);
    await page.locator('#ledger-return').click();
  }
  for(const label of ['未关联发货单','未录入运费','已录入未分摊']){
    const rows=all.rows.filter(row=>row.expense.dispatchStatus===label);
    await page.locator('#dispatch-breakdown a').filter({hasText:label}).click();
    await page.locator('#panel-ledger').waitFor({state:'visible'});
    assert.equal(await page.locator('#ledger-group').inputValue(),'expense');
    const total=await page.locator('#ledger-total').innerText();
    assert.equal(parseInt(total),rows.length);
    if(rows.length)assert.equal(await page.locator('#ledger-body tr td:nth-child(3)').first().innerText(),label);
    if(label==='已录入未分摊' && rows.length===1){
      assert.ok(total.includes(rows[0].currency+' '+rows[0].total));
      assert.equal(await page.locator('#ledger-body tr td:nth-child(6)').first().innerText(),rows[0].expense.dispatchRefs);
    }
    await page.locator('#ledger-return').click();
  }
  const sitesTab=page.getByRole('tab',{name:'站点概览',exact:true});
  const siteTable=page.locator('#operations-sites table');
  assert.equal(await page.locator('#panel-fulfillment #operations-sites').count(),0);
  assert.equal(await siteTable.isVisible(),false);
  await sitesTab.click();
  await siteTable.waitFor();
  const siteCount=new Set(all.rows.map(r=>String(r.sid))).size;
  assert.equal(await siteTable.locator('tbody tr').count(),siteCount);
  const monthSelect=page.locator('#sites-month'),homeMonth=page.locator('#filter-account-month');
  const shipmentMonth=all.rows.find(r=>r.createdDay)?.createdDay.slice(0,7);
  if(shipmentMonth){
    const monthRows=all.rows.filter(r=>r.createdDay?.startsWith(shipmentMonth));
    const period=shipmentMonth.slice(0,4)+' 年 '+Number(shipmentMonth.slice(5))+' 月';
    const monthExpenses=rows=>{
      const sums=new Map();
      for(const r of rows.filter(r=>r.total!=null)){
        sums.set(r.currency,(sums.get(r.currency)||0n)+parseCurrencyToMinor(r.total,r.currency,{allowNegative:true}));
      }
      return [...sums].map(([c,n])=>c+' '+formatMinor(n,currencyDecimals(c)));
    };
    const pageLetter=await api('shipments?month='+shipmentMonth+'&limit=1');
    assert.equal(pageLetter.total,monthRows.length);
    assert.equal(pageLetter.pendingExpenseCount,monthRows.filter(r=>r.total==null).length);
    assert.ok(pageLetter.items.every(r=>r.createdDay?.startsWith(shipmentMonth)));
    assert.equal((await page.request.get(base+'/api/logistics/shipments?month=2026-13')).status(),400);
    const monthSiteCount=new Set(monthRows.map(r=>String(r.sid))).size;
    const monthFeeCount=(sid,lines)=>{
      const ids=new Set(monthRows.filter(r=>String(r.sid)===sid).map(r=>r.id));
      return new Set(lines.filter(r=>String(r.sid)===sid && r.matched && Number(r.amount)<0 && ids.has(r.source_ref)).map(r=>r.source_ref)).size;
    };
    const requests=[];
    const record=request=>{if(new URL(request.url()).pathname.startsWith('/api/logistics/'))requests.push(request.url());};
    page.on('request',record);
    await page.locator('#panel-sites [data-home-tab="fulfillment"]').click();
    await homeMonth.selectOption(shipmentMonth);
    await verifyScope('全部账号',monthRows,monthExpenses(monthRows),period);
    assert.equal(await monthSelect.inputValue(),shipmentMonth);
    assert.equal(Number(await page.locator('#kpi-shipments').innerText()),monthRows.length);
    assert.ok(!(await page.locator('#hero-anomaly-total a').getAttribute('href')).includes('site='));
    const anomalyHref=await page.locator('#hero-anomaly-total a').getAttribute('href');
    assert.equal(new URLSearchParams(anomalyHref.split('?')[1]).get('month'),shipmentMonth);
    await page.locator('#hero-anomaly-total a').click();
    await page.locator('#panel-ledger').waitFor({state:'visible'});
    assert.match(await page.locator('#ledger-scope').innerText(),new RegExp(period));
    assert.equal(parseInt(await page.locator('#ledger-total').innerText()),monthRows.filter(anyAnomaly).length);
    await page.locator('#ledger-return').click();
    await sitesTab.click();
    assert.match(await page.locator('#sites-scope').innerText(),new RegExp(monthRows.length+' 票货件$'));
    assert.equal(await siteTable.locator('tbody tr').count(),monthSiteCount);
    for(const row of await siteTable.locator('tbody tr').all()){
      const sid=await row.locator('button').getAttribute('data-overview-site');
      const cells=await row.getByRole('cell').allTextContents();
      assert.equal(Number(cells.at(-2)),monthFeeCount(sid,fees.lines));
      assert.equal(Number(cells.at(-1)),monthFeeCount(sid,fees.placement.lines));
    }
    assert.deepEqual([...new Set(requests.map(url=>new URL(url).pathname).filter(path=>!path.endsWith('/transport-events')))].sort(),
      ['/api/logistics/batches','/api/logistics/shipments']);
    page.off('request',record);
    const monthSite=siteTable.locator('tbody button').first();
    const sid=await monthSite.getAttribute('data-overview-site');
    await monthSite.click();
    await page.locator('#panel-fulfillment').waitFor({state:'visible'});
    assert.equal(await homeMonth.inputValue(),shipmentMonth);
    assert.equal(Number(await page.locator('#kpi-shipments').innerText()),monthRows.filter(r=>String(r.sid)===sid).length);
    const scopedRows=monthRows.filter(r=>String(r.sid)===sid);
    const scopedExpenses=monthExpenses(scopedRows);
    assert.deepEqual((await amounts.allTextContents()).sort(),scopedExpenses.sort());
    if(scopedExpenses.length){
      const value=await amounts.first().innerText();
      await amounts.first().click();
      await page.locator('#panel-ledger').waitFor({state:'visible'});
      assert.ok((await page.locator('#ledger-total').innerText()).includes(value));
      assert.equal(await homeMonth.inputValue(),shipmentMonth);
      assert.equal(await select.inputValue(),scopedRows[0].accountId);
      // For an account with a single site the selector is hidden. Check the actual ledger rows.
      const listed=await page.locator('#ledger-body [data-id]').evaluateAll(buttons=>buttons.map(b=>[b.dataset.sid,b.dataset.id]));
      assert.ok(listed.length>0 && listed.every(([site,id])=>site===sid && scopedRows.some(r=>r.id===id)));
      await page.locator('#ledger-return').click();
    }
    await sitesTab.click();
    assert.equal(await monthSelect.inputValue(),shipmentMonth);
    assert.match(await page.locator('#sites-scope').innerText(),new RegExp(monthRows.filter(r=>String(r.sid)===sid).length+' 票货件$'));
    await page.getByRole('button',{name:'查看全部站点',exact:true}).click();
    await page.waitForFunction(n=>document.querySelectorAll('#operations-sites tbody tr').length===n,monthSiteCount);
    assert.equal(await monthSelect.inputValue(),shipmentMonth);
    await monthSelect.selectOption('');
    await page.waitForFunction(n=>document.querySelectorAll('#operations-sites tbody tr').length===n,siteCount);
    assert.equal(await homeMonth.inputValue(),'');
  }
  const firstSite=siteTable.locator('tbody button').first();
  if(await firstSite.count()){
    const sid=await firstSite.getAttribute('data-overview-site');
    await firstSite.click();
    await page.locator('#panel-fulfillment').waitFor({state:'visible'});
    assert.equal(Number(await page.locator('#kpi-shipments').innerText()),all.rows.filter(r=>String(r.sid)===sid).length);
    await sitesTab.click();
    assert.equal(await siteTable.locator('tbody tr').count(),1);
    await page.getByRole('button',{name:'查看全部站点',exact:true}).click();
    await page.waitForFunction(n=>document.querySelectorAll('#operations-sites tbody tr').length===n,siteCount);
  }
  await page.locator('#panel-sites [data-home-tab="fulfillment"]').click();
  assert.equal(await siteTable.isVisible(),false);
  assert.equal(await page.getByRole('tab').count(),7);
  const card=name=>page.locator('#command-cards .command-card').filter({has:page.getByRole('heading',{name,exact:true})});
  for(const [title,holds] of [
    ['支出待补录',r=>r.total==null],
    ['已确认到港',r=>r.portArrivedAt],
    ['迟到 ≥30 天',r=>r.arrivalStatus==='delayed'&&r.deviationDays>=30],
    ['时效待核',r=>!r.arrivalStatus||r.arrivalStatus==='unknown']
  ]){
    const expected=all.rows.filter(holds).length;
    assert.equal(Number(await card(title).locator('strong').innerText()),expected,title);
    await card(title).click();
    await page.locator('#panel-ledger').waitFor({state:'visible'});
    assert.equal(parseInt(await page.locator('#ledger-total').innerText()),expected,title);
    await page.locator('#ledger-return').click();
  }
  const keys=new Set(all.rows.map(r=>JSON.stringify([String(r.sid),r.id])));
  for(const [tab,title,source] of [
    ['defects','缺陷费扣费',fees.lines],['placement','入库配置费扣费',fees.placement.lines]
  ]){
    const found=new Set(source.filter(r=>r.matched && Number(r.amount)<0).map(r=>JSON.stringify([String(r.sid),r.source_ref])).filter(k=>keys.has(k)));
    assert.equal(Number(await card(title).locator('strong').innerText()),found.size,title);
    await card(title).click();
    await page.locator('#panel-'+tab).waitFor({state:'visible'});
    assert.match(await page.locator(tab==='defects'?'#inbound-fee-summary':'#placement-summary').innerText(),/仅扣费记录/);
    if(found.size){
      const shipment=page.locator('#panel-'+tab+' [data-fee-fba]').first();
      const id=await shipment.innerText();
      await shipment.click();
      await page.waitForFunction(id=>document.querySelector('#timeline-scope').textContent.includes(id),id);
      assert.ok(await page.getByRole('heading',{name:'货件商品'}).isVisible());
    }
    await page.locator('#tab-fulfillment').click();
  }
  const seen = new Set();
  for (const account of overview.accounts) {
    const q = new URLSearchParams({account:account.id});
    const {rows,expenses} = await api('board?'+q);
    await select.selectOption(account.id);
    await verifyScope(account.shops.split(',').join(' / '),rows,expenses);
    const sites=new Map(rows.map(r=>[String(r.sid),r.shop || String(r.sid)]));
    if(sites.size>1){
      for(const [sid,label] of sites){
        const subset=rows.filter(r=>String(r.sid)===sid);
        const sums=new Map();
        for(const r of subset.filter(r=>r.total!=null)){
          sums.set(r.currency,(sums.get(r.currency)||0n)+parseCurrencyToMinor(r.total,r.currency,{allowNegative:true}));
        }
        await siteSelect.selectOption(sid);
        await verifyScope(label,subset,[...sums].map(([c,n])=>c+' '+formatMinor(n,currencyDecimals(c))));
        const receiptLink=page.locator('#receipt-bars a').first();
        await receiptLink.click();
        await page.locator('#panel-ledger').waitFor({state:'visible'});
        const keys=await page.locator('#ledger-body tr[data-exp-key]').evaluateAll(rs=>rs.map(r=>JSON.parse(r.dataset.expKey)[0]));
        assert.ok(keys.length && keys.every(value=>String(value)===sid));
        await page.locator('#tab-fulfillment').click();
      }
    }else if(expenses.length){
      await amounts.first().click();
      await page.locator('#panel-ledger').waitFor({state:'visible'});
      const currency=expenses[0].split(' ')[0];
      assert.equal(parseInt(await page.locator('#ledger-total').innerText()),rows.filter(r=>r.total!=null && r.currency===currency).length);
      await page.locator('#tab-fulfillment').click();
    }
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
  await select.selectOption('all');
  await verifyScope('全部账号',all.rows,all.expenses);
  await page.evaluate(()=>{location.hash='ledger?group=expense&view=all&account=all';});
  const pendingRows=all.rows.filter(r=>r.missing.length);
  assert.equal(pendingRows.length,all.rows.filter(r=>r.total==null).length);
  await page.locator('#ledger-pending').waitFor();
  for(const sum of all.expenses)assert.ok((await page.locator('#ledger-total').innerText()).includes(sum));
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
  for (const tab of ['fulfillment','ledger','defects','placement','settlements','ratings']) {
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
  assert.equal(await card('运输地点待确认').count(),0);
  assert.equal(await card('物流商待回复').count(),0);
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
  await page.locator('#tab-fulfillment').click();
  const summary=page.locator('#module-summary-grid button'),tabs=await summary.evaluateAll(nodes=>nodes.map(n=>n.dataset.homeTab));
  assert.deepEqual(tabs,['fulfillment','ledger','defects','placement','settlements','ratings']);
  for(const tab of tabs){
    await page.locator('#module-summary-grid [data-home-tab="'+tab+'"]').click();
    assert.ok(await page.locator('#panel-'+tab).isVisible());
    await page.locator('#tab-fulfillment').click();
  }
  await page.locator('#module-summary-grid [data-home-tab="placement"]').click();
  const placementRows=fees.placement.lines.filter(r=>r.account_id===account.id);
  assert.match(await page.locator('#placement-summary').innerText(),new RegExp(placementRows.length+' 条账单'));
  const cols=page.locator('#panel-placement th button');
  await cols.nth(4).click();await cols.nth(0).click({modifiers:['Shift']});
  const secondary=cols.nth(0);
  assert.match(await secondary.innerText(),/2$/);
  assert.ok(await secondary.getAttribute('data-sort-direction')==='ascending' || (await secondary.innerText()).includes('↑'));
  if(placementRows.length){
    const r=placementRows[0];
    await page.locator('#placement-search').fill(r.line_id);
    assert.ok((await page.locator('#placement-rows').innerText()).includes(r.line_id));
  }
  await page.locator('#panel-placement .report-tools button').click();
  assert.equal(await page.locator('#placement-search').inputValue(),'');
  await page.locator('#tab-fulfillment').click();
  await Promise.all([page.waitForResponse(r=>r.url().includes('/api/logistics/board?account=all')),
    page.locator('#filter-account').selectOption('all')]);
  const placement=fees.placement.lines;
  const totals=new Map();
  for(const r of placement){
    const digits=r.amount.split('.')[1]?.length||0;
    const value=(totals.get(r.currency)?.value||0n)-BigInt(r.amount.replace('.',''));
    totals.set(r.currency,{digits,value});
  }
  const feeCard=page.locator('#module-summary-grid [data-home-tab="placement"]');
  await page.waitForFunction(n=>document.querySelector('#module-summary-grid [data-home-tab="placement"]').innerText.includes(n+' 条账单'),placement.length);
  for(const [currency,{value,digits}] of totals){
    const raw=(value<0n?-value:value).toString().padStart(digits+1,'0');
    const amount=(value<0n?'-':'')+(digits?raw.slice(0,-digits)+'.'+raw.slice(-digits):raw);
    assert.ok((await feeCard.innerText()).includes(currency+' '+amount));
  }
  await feeCard.click();
  if(placement.length){
    const line=placement[0];
    await page.locator('#placement-search').fill(line.line_id);
    assert.ok((await page.locator('#placement-rows').innerText()).includes(line.settlement_id));
    await page.locator('#panel-placement .report-tools button').click();
  }
  for(const [tab,body] of [['defects','inbound-fee-rows'],['defects','defects-tbody'],['placement','placement-rows'],['settlements','statements-tbody'],['ratings','ratings-tbody']]){
    await page.locator('#tab-'+tab).click();
    const table=page.locator('table').filter({has:page.locator('#'+body)});
    const head=table.locator('thead');
    await head.locator('button').first().click();
    assert.equal(await head.locator('th').first().getAttribute('aria-sort'),'ascending');
    await head.locator('button').first().click();
    assert.equal(await head.locator('th').first().getAttribute('aria-sort'),'descending');
    const filter=head.locator('select').first(),options=filter.locator('option');
    if(await options.count()>1){
      const value=await options.nth(1).innerText();
      await filter.selectOption({label:value});
      assert.equal(await filter.inputValue(),value);
    }
    await table.locator('xpath=../preceding-sibling::*[1]').getByRole('button',{name:'重置表格'}).click();
    assert.equal(await head.locator('[aria-sort]').count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({accounts:overview.accounts.length,shipments:seen.size,feeLines:fees.lines.length,placementLines:placement.length,tabs:await page.getByRole('tab').count(),ratingPeriod:ratings.samplePeriod,updates:overview.automaticUpdates}));
} finally {await browser.close();}
