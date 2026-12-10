import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {service} from '../shared/server.mjs';
import {createWarehouseNativeReview} from '../warehouse-native-review.mjs';
import {addDays,buildWarehouseFacts} from '../warehouse-model.mjs';
import {atomicJson} from './source.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const date='2026-12-03';
const period='2026-11';
const time=Date.parse(date+'T17:30:00Z');
const warehouseDir=await mkdtemp(join(tmpdir(),'warehouse-browser-'));
const shops=[{sid:'1',name:'测试店一',site:'US',currency:'USD'},{sid:'2',name:'测试店二',site:'US',currency:'USD'}];
const warehouses=shops.map(shop=>({sid:shop.sid,warehouseId:'FBA-'+shop.sid,name:shop.name,type:'FBA'}));
const products=[
  {sid:'1',sku:'HOT-1',asin:'B000000001',available:0,aged:0},
  {sid:'1',sku:'AGED-1',asin:'B000000002',available:12,aged:8},
  {sid:'2',sku:'HOT-2',asin:'B000000003',available:160,aged:110}
];
const inventory=products.map(({sid,sku,asin,available,aged})=>({
  sid,unique_id:sku,seller_sku:sku,asin,afn_fulfillable_quantity:available,afn_reserved_quantity:0,
  afn_unsellable_quantity:0,inv_age_0_to_90_days:available-aged,inv_age_91_to_180_days:sku==='AGED-1'?2:0,
  inv_age_181_to_270_days:aged,inv_age_271_to_365_days:0,inv_age_365_plus_days:0
}));
const bills=[
  {id:'ledger-1',sid:'1',storeName:'测试店一',postedDateLocale:'2026-11-17',currencyCode:'USD',
    currencyAmount:'-8.25',type:'FBALongTermStorageFee',processingStatus:'Closed'},
  {id:'ledger-2',sid:'1',storeName:'测试店一',postedDateLocale:'2026-10-15',currencyCode:'USD',
    currencyAmount:'-12.50',type:'FBALongTermStorageFee',processingStatus:'Closed'}
];
const annual={cut:date,retrieved:new Date(time).toISOString(),shops,inventory,bills,
  counts:[{period:'2026-10',end:'2026-10-31',count:1},{period,end:'2026-11-30',count:1}],
  voucherBills:[
    {...bills[0],id:'move-1',type:'FBARemovalFee',currencyAmount:'-42.60',processingStatus:'Open',amazonOrderId:'REMOVE-1'},
    {...bills[0],id:'dispose-1',sid:'2',storeName:'测试店二',type:'FBADisposalFee',currencyCode:'GBP',currencyAmount:'-2.48',fnsku:'FN-DISPOSE'},
    {...bills[1],id:'low-1',type:'FBALowInventoryLevelFee',currencyAmount:'-0.36',sellerSku:'HOT-1'}
  ],
  voucherCoverage:{[period]:{through:'2026-11-30',types:['FBARemovalFee','FBADisposalFee']}},
  refresh:{inventory:{slot:time-30*60_000,completedAt:new Date(time).toISOString()}},
  msku:{[period]:[['1',[{currency_code:'USD',fba_storage_fee:-3.5,long_term_storage_fee:-8.25,gross_profit:47.25,
    price_list:[{sid:'1',seller_sku:'AGED-1',asin:'B000000002'}]}]]]}
};
const rows=products.filter(row=>row.sku.startsWith('HOT')).flatMap(({sid,sku,asin})=>
  Array.from({length:28},(_,i)=>({sid,sku,asin,orderId:sku+i,itemId:'1',date:addDays(date,-(i%7)),
    quantity:1,sales:10,status:'shipped',channel:'AFN',orderCurrency:'USD'})));
const master={from:'2026-11-01',to:date,shops,rows,products:[{sid:'1',sku:'AGED-1',asin:'B000000002',operatorName:'运营甲'}],warehouse:buildWarehouseFacts({
  stores:shops,warehouses,products:[],orders:[],returnEvents:[],feeEntries:[],inventorySnapshots:[],asOf:date,sourceMode:'live'
})};
let chatModelEnabled=false;
const providers={describe:()=>({providers:chatModelEnabled?[{id:'llm',configured:true,model:'test-chat'}]:[]}),
  async generate(){return {model:'test-chat',text:JSON.stringify({answer:'长期库存费是 USD 8.25【E2】。',refs:['E2']})};}};
const server=service({directory:join(warehouseDir,'system'),loadModel:async()=>master,providers,
  warehouseSource:()=>{throw Error('浏览器回归不可调用领星');},
  warehouseDirectory:warehouseDir,warehouseNow:()=>time,enableWarehouseScheduler:false});

let browser;
try{
  await atomicJson(join(warehouseDir,'annual-details.json'),annual);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const get=async path=>{
    const response=await fetch(base+path);
    assert.equal(response.status,200,path);
    return response.json();
  };
  const workspace=await get('/api/workspace');
  const snapshot=workspace.warehouseVersion;
  const aged=await get('/system/aged-inventory.json?snapshot='+snapshot);
  await createWarehouseNativeReview({
    now:()=>time,load:async()=>({workspace,aged,sourceVersion:snapshot}),read:async()=>null,
    save:value=>atomicJson(join(warehouseDir,'warehouse-native-review-state.json'),value)
  }).runDue();

  browser=await chromium.launch({headless:true,...(process.env.WAREHOUSE_CHROME_CHANNEL
    ? {channel:process.env.WAREHOUSE_CHROME_CHANNEL} : {})});
  const page=await browser.newPage({viewport:{width:1024,height:800}});
  page.setDefaultTimeout(7000);
  const errors=[], upstream=[], detailFetches=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().includes('lingxing'))upstream.push(request.url());});
  page.on('request',request=>{if(request.url().includes('/annual-details.json'))detailFetches.push(request.url());});
  const overview=base+'/system/warehouse.html?month='+period;
  const choose=name=>page.getByRole('tab',{name,exact:true});
  const tab=key=>page.frameLocator('#'+key+'-panel iframe');
  const expectVisible=locator=>locator.waitFor({state:'visible'});
  const expectText=async(locator,expected)=>{
    await expectVisible(locator.filter({hasText:expected}));
    assert.match(await locator.innerText(),expected);
  };
  const sameSnapshot=async key=>{
    const url=new URL(await page.locator('#'+key+'-panel iframe').getAttribute('src'));
    assert.equal(url.searchParams.get('snapshot'),snapshot,key);
  };
  const kpi=page.locator('.wh-kpi-card');

  await page.goto(overview);
  await kpi.first().waitFor();
  assert.equal(await page.getByRole('tab').count(),7);
  assert.equal(await page.locator('#filterMonth option').count(),6);
  assert.equal(await kpi.count(),5);
  await expectText(page.locator('#whHeroAvailable'),/^172$/);
  await expectText(page.locator('#whHeroAgeBasis'),/库龄合计 174 件.*不同字段/);
  assert.equal(await page.locator('#whHeroAgeLegend button').count(),5);
  const feeTotals=page.locator('#whFeeTotals');
  const feeVouchers=tab('vouchers');
  await expectText(feeTotals,/已结算净扣费.*8\.25 USD/s);
  await expectText(page.locator('#whFeeScope'),/已结算 1 条，未结算 1 条/);
  assert.equal(await page.locator('#whProductFees').isVisible(),false);
  await page.locator('#whFeeCurrency').selectOption('GBP');
  await expectText(feeTotals,/已结算净扣费.*2\.48 GBP/s);
  await page.locator('#whFeeBreakdown').getByRole('link',{name:/FBA 弃置费/}).click();
  await expectText(feeVouchers.locator('tbody'),/dispose-1/);
  await sameSnapshot('vouchers');
  assert.equal(await feeVouchers.locator('#voucherStatus').inputValue(),'Closed');
  assert.equal(await feeVouchers.locator('#currency').inputValue(),'GBP');
  assert.equal(await feeVouchers.locator('#feeType').inputValue(),'FBADisposalFee');
  assert.equal(detailFetches.length,1);
  await choose('经营概览').click();
  await page.locator('#whFeeCurrency').selectOption('USD');
  await page.locator('[data-fee-month="2026-10"]').click();
  assert.equal(await page.locator('#filterMonth').inputValue(),'2026-10');
  await expectText(feeTotals,/已结算净扣费.*12\.86 USD/s);
  await page.locator('#filterSku').fill('B000000001');
  await expectText(feeTotals,/已结算净扣费.*0\.36 USD/s);
  await page.locator('#whFeeBreakdown').getByRole('link',{name:/低库存水平费/}).click();
  await expectText(feeVouchers.locator('tbody'),/low-1/);
  assert.equal(await feeVouchers.locator('#find').inputValue(),'B000000001');
  assert.equal(detailFetches.length,1);

  await page.goto(base+'/system/warehouse.html?month=2026-12&sid=1&sku=B000000002');
  await expectText(page.locator('#whHeroAvailable'),/^12$/);
  await expectText(page.locator('#whHeroAged'),/181 天及以上库龄.*8 件/);
  await expectText(page.locator('#whHeroAgeBasis'),/库龄合计 14 件/);
  await expectText(page.locator('#whHeroAgeChart'),/57\.1%/);
  await expectText(page.locator('#whFeeScope'),/本月无可归属到当前商品的扣费凭证/);
  await expectText(page.locator('#whProductFees'),/2026-12.*暂无匹配的商品报表.*2026-11.*3\.50.*8\.25/s);
  await page.locator('#whProductFees').getByRole('link',{name:/2026-11 的 ASIN/}).click();
  await expectText(tab('monthly').locator('#monthlyProducts tbody'),/B000000002.*3\.50.*8\.25/s);
  await sameSnapshot('monthly');
  assert.equal(await tab('monthly').locator('#monthlySearch').inputValue(),'B000000002');

  await page.route('**/api/warehouse-ai-review',async route=>{
    const response=await route.fetch();
    const status=await response.json();
    const version=status.live.sourceVersion.split('|');
    version[2]='previous-review-snapshot';
    status.live.sourceVersion=version.join('|');
    await route.fulfill({response,json:status});
  });
  await page.goto(overview);
  await expectText(page.locator('#whHeroReviewMeta'),/最近一次全仓复盘（独立批次）/);
  await expectText(page.locator('#whHeroReviewCounts a[href$="#review-card-storage-P0"]'),/仓容与清货.*P0.*1/s);
  await page.unroute('**/api/warehouse-ai-review');
  await page.goto(overview);
  await expectText(page.locator('#whFeeBreakdown').getByRole('link',{name:/低库存水平费/}),/待核/);
  const ageToggle=page.locator('#whHeroAgeLegend [data-age-bucket="181-270"]');
  await ageToggle.click();
  assert.equal(await ageToggle.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#filterAgeBucket').inputValue(),'181-270');
  await ageToggle.click();
  assert.equal(await page.locator('#filterAgeBucket').inputValue(),'ALL');
  const risk=page.locator('#whHeroReviewCounts a[href$="#review-card-storage-P0"]');
  await expectText(risk,/仓容与清货.*P0.*1/s);
  await risk.click();
  assert.equal(await choose('AI 复盘').getAttribute('aria-selected'),'true');
  assert.equal(new URL(page.url()).hash,'#review-card-storage-P0');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'review-card-storage-P0');
  await expectVisible(page.getByRole('heading',{name:'AI 仓库复盘与预警'}));
  await expectText(page.locator('#whReviewInputs'),/库存快照.*2026-12-03.*仓储费用账期.*2026-11/s);
  await page.getByText('分析过程与证据核对',{exact:true}).click();
  await expectVisible(page.getByText('计算并分级',{exact:true}));
  await expectText(page.locator('[data-review-card="shortage-P0"]'),/HOT-1/);
  await expectText(page.locator('[data-review-card="storage-P0"]'),/AGED-1/);
  assert.equal(await page.locator('[data-review-card]').count(),4);
  await page.locator('#whReviewCycle').selectOption('monthly');
  await expectText(page.locator('[data-review-card="shortage-P0"]'),/断货预警见最新预警/);
  await page.locator('#whReviewCycle').selectOption('daily');
  await expectText(page.locator('[data-review-card="shortage-P0"]'),/HOT-1/);
  await page.locator('#whReviewCycle').selectOption('weekly');
  await expectText(page.locator('[data-review-card="shortage-P0"]'),/HOT-1/);
  await page.locator('#whReviewCycle').selectOption('live');
  await page.locator('#whChatExample').click();
  await page.locator('#whChatSend').click();
  await expectText(page.locator('#whChatLog .wh-chat__message').last(),/数据依据.*USD 4\.61/s);
  await page.locator('#whChatQuestion').fill('主要是哪几个费用？');
  await page.locator('#whChatSend').click();
  await expectText(page.locator('#whChatLog .wh-chat__message').last(),/2026-10.*2026-11/s);
  assert.equal(await page.locator('#whChatLog .wh-chat__message').count(),4);
  const ask=async question=>{
    await page.locator('#whChatQuestion').fill(question);
    await page.locator('#whChatSend').click();
  };
  const lastAnswer=page.locator('#whChatLog .wh-chat__message:not(.wh-chat__message--user)').last();
  const chatShop=page.locator('#review-panel').getByLabel('店铺',{exact:true});
  const chatAsin=page.locator('#review-panel').getByLabel('ASIN',{exact:true});
  await chatShop.selectOption('1');
  assert.equal(await page.locator('#whChatLog .wh-chat__message').count(),0);
  assert.deepEqual(await page.locator('#whChatAsins option').evaluateAll(options=>options.map(option=>option.value)),['B000000001','B000000002']);
  await chatAsin.fill('b000000002');
  await ask('11月和10月库存费？');
  await expectText(page.locator('#whChatScope'),/测试店一.*ASIN B000000002/);
  await expectText(lastAnswer,/测试店一.*ASIN B000000002.*没有可归属.*MSKU.*USD 3\.50.*USD 8\.25/s);
  await expectText(page.locator('#whChatStatus'),/AI API 待配置/);
  chatModelEnabled=true;
  await ask('费用是多少？');
  await expectText(lastAnswer,/AI 分析 · test-chat.*长期库存费是 USD 8\.25.*数据依据.*【E2】.*MSKU/s);
  assert.equal(await page.locator('#whChatStatus').innerText(),'');
  chatModelEnabled=false;
  await chatShop.selectOption('2');
  await expectText(page.locator('#whChatStatus'),/筛选已更新/);
  await ask('测试店一 11月和10月库存费？');
  await expectText(lastAnswer,/测试店二.*ASIN B000000002.*没有可归属/s);
  assert.doesNotMatch(await lastAnswer.innerText(),/USD 8\.25/);
  await chatAsin.fill('INVALID');
  await ask('11月费用？');
  await expectText(page.locator('#whChatStatus'),/请输入 10 位/);
  const invalidResponse=await page.request.post(base+'/api/warehouse-chat?sid=1&month='+period,
    {data:{question:'11月费用？',history:[],asin:'INVALID'}});
  assert.equal(invalidResponse.status(),400);
  await page.getByText('数据同步口径与状态',{exact:true}).click();
  await expectText(page.locator('#whSyncStatus p').filter({hasText:'库存与库龄'}),/最近成功/);
  await expectText(page.locator('#whSyncPolicy'),/05:30、13:30、20:30.*每小时第 30 分钟.*北京时间 02:30.*每隔 10 分钟/s);

  const pressure=page.locator('[data-review-card="storage-P0"] a').first();
  const pressureUrl=new URL(await pressure.getAttribute('href'));
  assert.equal(pressureUrl.searchParams.get('snapshot'),snapshot);
  await pressure.click();
  await expectText(page.locator('#mainContent table'),/USD 11\.75/);
  await page.getByText('测算清货与直接弃置',{exact:true}).click();
  const inputs=page.locator('#mainContent details input');
  for(const [index,value] of ['12','8','-1','3','1','2'].entries())await inputs.nth(index).fill(value);
  await expectText(page.locator('#mainContent details [role=status]'),/清货方案多回收 USD 17\.00/);

  await page.goto(overview);
  await kpi.filter({hasText:'本期长期库存费'}).click();
  await expectText(page.locator('#mainContent'),/长期库存费 = Σ 当月已结算长期库存费/);
  await page.getByRole('link',{name:/看同月结算中心实扣凭证/}).click();
  await expectText(tab('vouchers').locator('tbody'),/ledger-1/);
  assert.equal(await tab('vouchers').locator('#month').inputValue(),period);
  assert.equal(await tab('vouchers').locator('#feeType').inputValue(),'FBALongTermStorageFee');
  assert.doesNotMatch(await tab('vouchers').locator('tbody').innerText(),/move-1/);
  await sameSnapshot('vouchers');
  await tab('vouchers').locator('th button[data-key="amount"]').click();
  await tab('vouchers').locator('#reset').click();
  await expectText(tab('vouchers').locator('tbody'),/ledger-2/);
  const vouchers=tab('vouchers');
  await vouchers.locator('#month').selectOption(period);
  await vouchers.locator('#feeType').selectOption('LowInventoryLevelFee');
  await expectText(vouchers.locator('#voucherCount'),/低库存水平费待核/);
  await vouchers.locator('#month').selectOption('2026-10');
  await expectText(vouchers.locator('tbody'),/低库存水平费.*-0\.36.*HOT-1.*low-1/s);
  await vouchers.locator('#month').selectOption(period);
  await vouchers.locator('#feeType').selectOption('FBARemovalFee');
  await vouchers.locator('#voucherStatus').selectOption('Open');
  await vouchers.locator('#voucherFind').fill('REMOVE-1');
  await expectText(vouchers.locator('tbody'),/FBA 移除费.*-42\.60.*未结算/s);
  await page.goto(overview+'&panel=vouchers&sid=2&warehouse=FBA-2&currency=GBP&feeType=FBADisposalFee&voucher=FN-DISPOSE');
  await expectText(vouchers.locator('tbody'),/FBA 弃置费.*GBP.*-2\.48.*dispose-1/s);
  assert.equal(await vouchers.locator('#feeType').inputValue(),'FBADisposalFee');
  assert.equal(await vouchers.locator('#currency').inputValue(),'GBP');
  await sameSnapshot('vouchers');

  await page.goto(overview);
  await choose('经营概览').click();
  await page.locator('#filterWarehouse').selectOption('FBA-1');
  await choose('月度仓储费').click();
  const monthly=tab('monthly');
  await expectText(monthly.locator('#monthly tbody'),/8\.25/);
  assert.doesNotMatch(await monthly.locator('#monthly tbody').innerText(),/42\.60|2\.48/);
  await monthly.getByRole('button',{name:'查看 2026-11 的 ASIN 和运营明细'}).click();
  await expectText(monthly.locator('#monthlyOperators tbody'),/运营甲.*47\.25/s);
  await monthly.locator('#monthlyOwner').selectOption('运营甲');
  await expectText(monthly.locator('#monthlyProducts tbody'),/B000000002.*AGED-1.*47\.25/s);
  assert.equal(await monthly.locator('#monthlyShop').inputValue(),'1');
  await monthly.locator('#monthlyShop').selectOption('2');
  await expectText(monthly.locator('#monthlyDetailState'),/测试店二.*2026-11/);
  assert.equal(await monthly.locator('#shop').inputValue(),'2');
  assert.equal(await monthly.locator('#warehouse').inputValue(),'');
  assert.equal(await monthly.locator('#month').inputValue(),period);
  assert.equal(await monthly.locator('#currency').inputValue(),'USD');
  await monthly.locator('#shop').selectOption('1');
  assert.equal(await monthly.locator('#monthlyShop').inputValue(),'1');
  await monthly.locator('#warehouse').selectOption('FBA-1');
  assert.equal(await tab('monthly').locator('#month').inputValue(),period);
  assert.equal(await tab('monthly').locator('#warehouse').inputValue(),'FBA-1');
  await monthly.locator('#monthly th button[data-key="aged"]').click({modifiers:['Shift']});
  await tab('monthly').locator('#reset').click();
  await expectText(monthly.locator('#monthly tbody'),/12\.50/);

  await choose('当前库存').click();
  await sameSnapshot('stock');
  await expectText(tab('stock').locator('tbody'),/AGED-1/);
  assert.doesNotMatch(await tab('stock').locator('tbody').innerText(),/HOT-2/);
  await tab('stock').locator('#reset').click();
  await expectText(tab('stock').locator('tbody'),/HOT-2/);
  await tab('stock').locator('th button[data-key="afn_fulfillable_quantity"]').click();
  await expectText(tab('stock').locator('tbody tr').first(),/AGED-1/);

  await choose('经营概览').click();
  const agedSegment=page.locator('#warehouseAgeChart button[data-block-id="FBA-1::181-270"]');
  await agedSegment.click();
  assert.equal(await agedSegment.getAttribute('aria-pressed'),'true');
  await expectText(page.locator('#precisionSidebar'),/8 件/);
  const selectedAgedLink=new URL(await page.locator('#precisionSidebar a').getAttribute('href'),overview);
  assert.equal(selectedAgedLink.searchParams.get('panel'),'aged');
  assert.equal(selectedAgedLink.searchParams.get('warehouse'),'FBA-1');
  assert.equal(selectedAgedLink.searchParams.get('age'),'181-270');
  assert.equal(selectedAgedLink.searchParams.get('snapshot'),snapshot);
  await page.locator('#btnClearSelection').click();
  const agedCard=kpi.filter({hasText:'当前可售库存 / 高库龄'});
  await expectText(agedCard,/181天\+高库龄：8 件/);
  assert.equal(new URL(await agedCard.getAttribute('href'),overview).searchParams.get('snapshot'),snapshot);
  await agedCard.click();
  await sameSnapshot('aged');
  await expectText(tab('aged').locator('#rows'),/B000000002.*USD 8\.25.*USD 3\.50/s);
  await tab('aged').locator('#find').fill('missing-asin');
  await expectText(tab('aged').locator('#count'),/暂无超龄库存/);
  await tab('aged').locator('#reset').click();
  await tab('aged').locator('th button[data-key="agedQty"]').click();
  await expectText(tab('aged').locator('#rows tr').first(),/B000000002/);

  await choose('经营概览').click();
  await page.locator('#filterSku').fill('B000000001');
  const fastCard=kpi.filter({hasText:'整体可售天数'});
  await expectText(fastCard,/最短 0/);
  await fastCard.click();
  await sameSnapshot('fast');
  const fast=tab('fast');
  await expectText(fast.locator('tbody'),/HOT-1.*B000000001.*P0/s);
  await fast.getByRole('button',{name:'重置筛选与排序'}).click();
  await expectText(fast.locator('tbody'),/HOT-2/);
  await fast.getByLabel('补货等级').selectOption('P1');
  await expectText(fast.locator('tbody'),/HOT-2.*P1/s);
  await fast.locator('th button[data-key="orders7"]').click({modifiers:['Shift']});

  await choose('畅销 SKU').press('Home');
  assert.equal(await choose('经营概览').getAttribute('aria-selected'),'true');
  await page.locator('#btnResetFilters').click();
  await kpi.filter({hasText:'仓储费占净销售额'}).click();
  await expectText(page.locator('#mainContent'),/仓储费占净销售额 =/);
  await page.getByRole('link',{name:'← 返回经营概览'}).click();
  await kpi.filter({hasText:'有效月销量 / 退货'}).click();
  await expectText(page.locator('#mainContent'),/纳入计算的退货及退款事件/);

  await page.setViewportSize({width:390,height:844});
  await page.goto(overview+'&panel=review&sid=1&sku=B000000002');
  await expectText(page.locator('#whChatScope'),/测试店一.*ASIN B000000002/);
  assert.equal(await page.locator('#whChatShop').inputValue(),'1');
  assert.equal(await page.locator('#whChatAsin').inputValue(),'B000000002');
  await page.goto(overview);
  await kpi.first().waitFor();
  const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);
  assert.equal(await fits(),true,'仓库经营概览窄屏不应出现整页横向滚动');
  await choose('当前库存').click();
  await expectText(tab('stock').locator('tbody'),/AGED-1/);
  assert.equal(await fits(),true,'宽表格应在明细内滚动');
  await page.evaluate(()=>localStorage.setItem('warehouse.ui','v1'));
  await page.goto(overview+'&ui=v1&panel=stock&sid=1&snapshot='+snapshot);
  await page.waitForURL(url=>!url.searchParams.has('ui'));
  assert.equal(await page.getByRole('tab').count(),7);
  assert.equal(await page.locator('[data-warehouse-ui-switch]').count(),0);
  assert.equal(await page.locator('html').getAttribute('data-warehouse-ui'),'v2');
  await expectText(tab('stock').locator('tbody'),/AGED-1/);
  await sameSnapshot('stock');
  assert.equal(await tab('stock').locator('#shop').inputValue(),'1');
  await choose('经营概览').click();
  await expectText(page.locator('#whHeroAvailable'),/^12$/);
  await expectVisible(page.getByRole('tab',{name:'AI 复盘'}));
  assert.equal(new URL(page.url()).searchParams.get('snapshot'),snapshot);
  assert.deepEqual(upstream,[]);
  assert.deepEqual(errors,[]);
  console.log('仓库大屏、费用凭证组合筛选、低库存实扣与待核、同快照口径、AI 证据及旧链接进入 V2 均通过。');
}finally{
  await browser?.close();
  server.closeAllConnections();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await rm(warehouseDir,{recursive:true,force:true});
}
