import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {summarizeTrackerCycle} from '../../ai-data-analysis/tracker-intelligence.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const pageHtml=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
try{
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(8000);
  const errors=[],reads=[],modelReads=[],keywordReads=[];
  let scheduledReport,diagnosis;
  page.on('pageerror',error=>errors.push(error.message));
  const master={mode:'live',trackerScoped:true,dataset:'qa',shops:[{sid:'1',name:'QA',site:'UK'}],operatorNames:['运营甲']};
  const key='ai-tracker-designated-v1-qa';
  await context.addInitScript(({key,master})=>{
    window.systemData=master;window.trackerSourceMode='live';
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({'links/link':{id:'link',sid:'1',sku:'QA',asin:'B012345678',store:'QA'}}));
    if(!localStorage.getItem('xp-view'))localStorage.setItem('xp-view','overview');
  },{key,master});
  const dailyRows=(from,to)=>Array.from({length:1+(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>({
    date:new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),order_items:2,volume:2,sessions_total:10,spend:2+i,return_goods_count:0,
    amount:20,nature_order_items:1,ad_order_quantity:1,ad_sales_amount:10,clicks:5,impressions:100,
    bsr:[{level:'major',category:'Home',rank:1000-i},{level:'minor',category:'Kettles',rank:50-i}]}));
  const report=(from='2026-11-06',to='2026-12-03')=>({from,to,syncedAt:new Date().toISOString(),hours:[
    {hour:'08',orders:2,units:3,sales:20},{hour:'01',orders:0,units:0,sales:0},{hour:'17:00',orders:2,units:2,sales:11.5}
  ],
    metrics:{report:{},asin:'B012345678',orders:2,units:3,sessions:10,sales:20,currency:'$',resolvedSku:'QA'},
    trialMetrics:{currency:'CNY',sales:300,units:3,adSpend:123.4567,adOrders:5,returns:1},modules:{
      listingOwners:{rows:['运营甲']},campaignBudgets:{rows:[{key:'1/2',name:'QA 广告',base:10}]},daily:{rows:dailyRows(from,to)},weekly:{rows:[]},
      shipments:{rows:[['FBA-QA','SHIPPED','LAX','QA',3,0],['FBA-CANCELLED','CANCELLED','LAX','QA',1,0]]},
      dispatch:{rows:[['SHIP-1','FBA-QA','TRACK-1','发货']]},logs:{rows:[['2026-11-20','上新'],['2026-11-23','更新']]},
      reviews:{rows:[['2026-11-23',5,'Great','Good'],['2026-11-22',2,'Review','Issue']]},
      warehouses:{rows:[['FBA',30,20,5,5,200,'GBP']]},stockAge:{rows:[['FBA',20,0,0,0,0,20]]},
      campaigns:{rows:[['QA 广告',10,20,30,300]]},keywords:{rows:[['tracked term',2,12,3,50]]},
      fees:{rows:[['平台费',-6,'GBP',1,1]]},settlement:{rows:[['2026-11-23',4,25]]},afterSales:{rows:[['ORDER-1','QA','退货',1,'原因','2026-11-24']]}}});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(['/tracker-trends.mjs','/tracker-intelligence.mjs'].includes(url.pathname))return route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../../ai-data-analysis'+url.pathname,import.meta.url),'utf8')});
    if(url.pathname==='/api/llm/responses'){
      assert.equal(route.request().method(),'POST');
      const input=route.request().postDataJSON().input;
      if(input.includes('convertingTerms')){
        keywordReads.push(input);
        return route.fulfill({json:{model:'qa',text:JSON.stringify({findings:[
          {topic:'sales',insight:'出单搜索词和类目排名同向变化',action:'复查领先日期的流量',evidence:['sales-0-0']}]})}});
      }
      modelReads.push(input);
      return route.fulfill({json:{model:'qa',text:JSON.stringify({findings:[
        {topic:'ads',insight:'广告花费增加，核对流量与转化',action:'查看广告活动',evidence:['spend','cvr']},
        {topic:'bsr',insight:'同类目排名前进',action:'核查排名靠前日期的订单',evidence:['rank1']}
      ]})}});
    }
    if(url.pathname.endsWith('/schedule')){
      assert.equal(route.request().method(),'POST');
      const {links}=route.request().postDataJSON();
      assert.ok(links.every(x=>x.sid==='1'&&(x.id==='link'||x.asin==='B098765432')));
      return route.fulfill({json:{links:links.map(({id,range,since})=>({id,next:range==='custom'?null:'2026-12-03T08:40:00Z',
        error:range==='4w'&&!scheduledReport?'日报未更新':'',
        report:id==='link'&&range==='4w'&&scheduledReport?.syncedAt!==since?scheduledReport:null,
        diagnosis:range==='4w'?diagnosis:null}))}});
    }
    assert.equal(route.request().method(),'GET');
    if(url.pathname==='/board')return route.fulfill({contentType:'text/html; charset=utf-8',body:pageHtml});
    if(url.pathname.endsWith('/hourly')){
      reads.push(url.search);
      return route.fulfill({json:report(url.searchParams.get('from')||undefined,url.searchParams.get('to')||undefined)});
    }
    if(url.pathname.endsWith('/shipments'))throw Error('货件模式须读取共享报表');
    return route.fulfill({json:{products:[],performance:[],rows:[]}});
  });
  const view=v=>page.locator('nav [data-act=view][data-v="'+v+'"]').click();
  const doc=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key))['links/link'],key);
  const header=(table,name)=>table.getByRole('columnheader',{name,exact:true}).getByRole('button');
  const checkSortHeaders=()=>page.locator('#app').evaluate(app=>[...app.querySelectorAll('table,[role=table]')].every(table=>{
    const heads=table.tHead?[...table.tHead.querySelectorAll('th')]:[...table.querySelectorAll('[role=columnheader]')];
    return heads.every(head=>Boolean(head.querySelector('.tracker-sort'))===
      Boolean(head.textContent.trim()&&!head.hasAttribute('data-sort-ignore')&&head.getAttribute('scope')!=='colgroup'&&!(head.colSpan>1)));
  }));
  const url='http://127.0.0.1:4194/board';
  await page.goto(url);
  await page.getByRole('heading',{name:'新品经营大盘',exact:true}).waitFor();
  await view('360');
  await page.getByRole('button',{name:'打开经营数据'}).waitFor();
  assert.equal(reads.length,0);
  const board=await context.newPage();
  board.on('pageerror',error=>errors.push(error.message));
  await board.goto(url);
  await board.getByRole('button',{name:'打开经营数据'}).waitFor();
  await page.getByText(/下次重试.*16:40.*日报未更新/).waitFor();
  await view('perf');
  scheduledReport=report();
  scheduledReport.modules.keywordTracking={version:3,currency:'CNY',excludedGroups:0,naturalRankStatus:'ok',rows:[
    {from:'2026-11-30',to:'2026-12-03',searches:[{text:'converting product term',naturalRank:15,rankDate:'2026-12-03',abaRank:5015,orders:4,impressions:300,clicks:20,spend:10,sales:50}],
      exact:[{text:'precise product target',orders:0,impressions:25,clicks:2,spend:1,sales:0}]},
    {from:'2026-11-23',to:'2026-11-29',searches:[{text:'prior week term',orders:2,impressions:40,clicks:6,spend:2,sales:18}],exact:[],exactIncomplete:true}
  ]};
  scheduledReport.modules.keywordTracking.daily=scheduledReport.modules.daily.rows.slice(-14).map((row,index)=>{
    const orders=index%4;row.nature_order_items=orders+1;row.bsr[0].rank=1100-orders*9;
    return {from:row.date,to:row.date,searches:[{text:'converting product term',orders,impressions:30+index,clicks:7,
      naturalRank:30-orders,rankDate:row.date,naturalRankSource:'xiyou'},
      ...(index===13?[{text:'second converting term',orders:2,impressions:12,clicks:4,naturalRank:55,rankDate:row.date,naturalRankSource:'xiyou'}]:[])],
      exact:index===13?[{text:'precise product target',orders:0,impressions:25,clicks:2}]:[]};
  });
  scheduledReport.modules.daily.rows.forEach((row,index)=>{row.order_items=index<20?9:2;row.sessions_total=index<20?40:20;});
  scheduledReport.modules.dailyCny={rows:scheduledReport.modules.daily.rows.map(({date})=>({date,amount:200,spend:-5,ad_sales_amount:60}))};
  scheduledReport.metrics.orders=scheduledReport.modules.daily.rows.reduce((total,row)=>total+row.order_items,0);
  scheduledReport.metrics.sessions=scheduledReport.modules.daily.rows.reduce((total,row)=>total+row.sessions_total,0);
  diagnosis={...summarizeTrackerCycle(scheduledReport,null,scheduledReport.syncedAt),model:{status:'unconfigured'}};
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await board.getByText('经营数据 · 2026-11-06 至 2026-12-03',{exact:true}).waitFor();
  assert.equal(reads.length,0);
  await board.getByRole('button',{name:'AI 趋势分析',exact:true}).click();
  await board.getByRole('heading',{name:'自动周期总结'}).waitFor();
  await board.locator('article.trend-p0').getByText('订单量急跌').waitFor();
  await board.locator('article.trend-p1').getByText('访客明显减少').waitFor();
  assert.equal(await board.locator('article.trend-p0').evaluate(e=>getComputedStyle(e).getPropertyValue('--priority').trim()),'#ff636f');
  assert.equal(modelReads.length,0);
  const keywords=page.getByRole('region',{name:'关键词周期跟踪'});
  assert.equal(await keywords.count(),0);
  assert.deepEqual((await page.locator('nav[data-ui-tabs] button').allTextContents()).slice(-2),['经营数据','关键词跟踪']);
  await view('keyword');
  await keywords.getByRole('table',{name:'关键词周期概览'}).waitFor();
  const keywordDaily=keywords.getByRole('table',{name:'关键词每日变化'});
  await keywordDaily.waitFor();
  assert.equal(await keywordDaily.locator('tbody tr').count(),14);
  const termSelector=keywords.getByRole('combobox',{name:'跟踪关键词'});
  const lastKeywordRow=keywordDaily.getByRole('row',{name:/^2026-12-03/});
  const lastKeywordCells=()=>lastKeywordRow.getByRole('cell').allTextContents();
  await keywords.getByRole('heading',{name:'关键词每日表现 · converting product term'}).waitFor();
  assert.deepEqual((await lastKeywordCells()).slice(0,5),['43+1','7持平','1+1','14.29%+14.29 个百分点','29西柚前进 1 名']);
  const recent=days=>keywords.getByRole('button',{name:`最近 ${days} 天`,exact:true});
  for(const [days,first,count] of [[7,'2026-11-27',7],[14,'2026-11-20',14],[30,'2026-11-20',14]]){
    await recent(days).click();
    assert.equal(await recent(days).getAttribute('aria-pressed'),'true');
    assert.equal(await keywordDaily.locator('tbody tr').count(),count);
    assert.equal(await keywordDaily.getByRole('rowheader').last().textContent(),first);
  }
  await keywords.getByText('2026-11-04 至 2026-12-03 · 已同步 14 天，其余日期待同步',{exact:true}).waitFor();
  await recent(7).click();
  await keywords.getByRole('button',{name:'放大 SP 点击趋势'}).click();
  const recentChart=page.getByRole('dialog',{name:'SP 点击趋势'});
  assert.equal(await recentChart.getByRole('slider',{name:'查看日期'}).getAttribute('max'),'6');
  await recentChart.getByRole('button',{name:'关闭',exact:true}).click();
  await keywords.getByRole('button',{name:'全部已同步日'}).click();
  assert.ok(await checkSortHeaders());
  const naturalHeader=keywordDaily.getByRole('columnheader',{name:'关键词自然排名',exact:true});
  const rankValues=()=>keywordDaily.locator('tbody tr td:nth-child(6)').evaluateAll(cells=>cells.map(cell=>cell.dataset.sortValue));
  await header(keywordDaily,'关键词自然排名').click();
  assert.equal(await naturalHeader.getAttribute('aria-sort'),'ascending');
  assert.equal((await rankValues())[0],'27');
  await header(keywordDaily,'关键词自然排名').press('Enter');
  assert.equal(await naturalHeader.getAttribute('aria-sort'),'descending');
  assert.equal((await rankValues())[0],'30');
  const linkValues=(await lastKeywordCells()).slice(-3);
  await termSelector.selectOption({label:'second converting term'});
  assert.equal(await naturalHeader.getAttribute('aria-sort'),'descending');
  assert.equal((await rankValues())[0],'55');
  assert.equal((await rankValues()).at(-1),'');
  assert.deepEqual((await lastKeywordCells()).slice(0,5),['12','4','2','50.00%','55西柚']);
  assert.deepEqual((await lastKeywordCells()).slice(-3),linkValues);
  assert.equal(await keywordDaily.getByRole('row',{name:/^2026-12-02/}).getByRole('cell').first().textContent(),'—');
  await termSelector.selectOption({label:'全部出单搜索词汇总'});
  assert.equal(await keywordDaily.getByRole('columnheader',{name:'关键词自然排名'}).count(),0);
  assert.equal((await lastKeywordCells())[1],'11+4');
  await keywords.getByRole('button',{name:'查看 precise product target 每日表现'}).click();
  await keywords.getByRole('heading',{name:'关键词每日表现 · precise product target'}).waitFor();
  assert.deepEqual((await lastKeywordCells()).slice(0,5),['25','2','0','0.00%','—']);
  assert.deepEqual((await lastKeywordCells()).slice(-3),linkValues);
  await keywords.getByRole('button',{name:'查看 converting product term 每日表现'}).click();
  assert.equal(await termSelector.inputValue(),'converting product term');
  await keywords.getByRole('img',{name:'关键词自然排名趋势'}).waitFor();
  const zoom=keywords.getByRole('button',{name:'放大 SP 点击趋势'});
  const compactWidth=(await keywords.getByRole('img',{name:'SP 点击趋势'}).boundingBox()).width;
  await zoom.click();
  const largeChart=page.getByRole('dialog',{name:'SP 点击趋势'});
  await largeChart.waitFor();
  assert.ok((await largeChart.getByRole('img').boundingBox()).width>compactWidth);
  await largeChart.getByText(/converting product term/).waitFor();
  const chartDate=largeChart.getByRole('slider',{name:'查看日期'});
  assert.equal(await chartDate.getAttribute('aria-valuetext'),'2026-12-03 · 7');
  await chartDate.press('Home');
  assert.equal(await chartDate.getAttribute('aria-valuetext'),'2026-11-20 · 7');
  await chartDate.press('Escape');
  await largeChart.waitFor({state:'hidden'});
  assert.ok(await zoom.evaluate(button=>button===document.activeElement));
  await keywords.getByRole('button',{name:'生成 AI 判断'}).click();
  await keywords.getByText('出单搜索词和类目排名同向变化',{exact:true}).waitFor();
  assert.equal(keywordReads.length,1);
  assert.deepEqual(await keywords.getByRole('table',{name:'出单搜索词明细'}).locator('tbody tr td').allTextContents(),['152026-12-03','5,015','300','20','4','20.00%','10.00','50.00']);
  assert.deepEqual(await keywords.getByRole('table',{name:'精确投放词明细'}).locator('tbody tr td').allTextContents(),['—','—','25','2','0','0.00%','1.00','0.00']);
  await keywords.getByRole('button',{name:'2026-11-23 至 2026-11-29'}).click();
  assert.equal(await keywordDaily.locator('tbody tr').count(),7);
  await zoom.press('Enter');
  await largeChart.waitFor();
  assert.equal(await chartDate.getAttribute('max'),'6');
  await largeChart.getByRole('button',{name:'关闭',exact:true}).click();
  await largeChart.waitFor({state:'hidden'});
  assert.equal(await keywords.getByRole('table',{name:'出单搜索词明细'}).getByRole('rowheader',{name:'prior week term'}).count(),1);
  assert.equal(await keywords.getByText('这期暂无可核对的数据。',{exact:true}).count(),1);
  await keywords.getByRole('button',{name:'查看 prior week term 每日表现'}).click();
  await keywords.getByText(/所选关键词在这段日期暂无逐日记录/).waitFor();
  assert.equal(await keywordDaily.locator('tbody tr').count(),7);
  assert.equal(reads.length,0);
  await view('perf');
  await page.getByRole('heading',{name:'分时表现'}).waitFor();
  const hourTable=page.getByRole('table',{name:'分时表现',exact:true});
  await hourTable.waitFor();
  assert.deepEqual(await hourTable.getByRole('columnheader').allTextContents(),['时段','订单量','销量','销售额（$）']);
  assert.equal(await hourTable.locator('tbody tr').count(),24);
  assert.deepEqual(await hourTable.locator('tbody tr').nth(0).getByRole('cell').allTextContents(),['—','—','—']);
  assert.deepEqual(await hourTable.locator('tbody tr').nth(1).getByRole('cell').allTextContents(),['0','0','0.00']);
  assert.deepEqual(await hourTable.locator('tbody tr.hourly-peak th').allTextContents(),['08:00–09:00高峰','17:00–18:00高峰']);
  assert.equal(await hourTable.getByRole('rowheader',{name:'23:00–24:00'}).count(),1);
  const perfHourZone=page.getByRole('region',{name:'经营分时表现'}).getByRole('combobox',{name:'时区',exact:true});
  await perfHourZone.selectOption('shanghai');
  const shanghaiPeak=hourTable.getByRole('row',{name:/^16:00–17:00/});
  assert.deepEqual(await shanghaiPeak.getByRole('cell').allTextContents(),['2','3','20.00']);
  assert.deepEqual(await hourTable.locator('tbody tr.hourly-peak th').allTextContents(),['01:00–02:00高峰','16:00–17:00高峰']);
  await view('360');
  const overviewZone=page.locator('.overview-toolbar').getByRole('combobox',{name:'时区',exact:true});
  await overviewZone.selectOption('site');
  await view('perf');
  assert.equal(await perfHourZone.inputValue(),'site');
  const hourlySales=()=>hourTable.locator('tbody tr td:last-child').allTextContents();
  await header(hourTable,'销售额（$）').click();
  assert.deepEqual((await hourlySales()).slice(0,4),['0.00','11.50','20.00','—']);
  await header(hourTable,'销售额（$）').click();
  assert.deepEqual((await hourlySales()).slice(0,4),['20.00','11.50','0.00','—']);
  await header(hourTable,'时段').click();
  assert.ok(await checkSortHeaders());
  const stickyHeader=await hourTable.evaluate(table=>{
    const box=table.parentElement;
    box.scrollTop=200;
    return {offset:table.tHead.getBoundingClientRect().top,head:table.tHead.rows[0].cells[0].getBoundingClientRect().top,box:box.getBoundingClientRect().top};
  });
  assert.ok(stickyHeader.offset<stickyHeader.box&&Math.abs(stickyHeader.head-stickyHeader.box)<2);
  const econ=key=>page.locator('[data-f="econ.'+key+'"]');
  const perfDates=page.getByRole('group',{name:'经营数据日期范围'});
  assert.deepEqual(await perfDates.getByRole('button').allTextContents(),['近 7 天','近 14 天','近 4 周','近 12 周','全部']);
  assert.equal(await perfDates.getByRole('button').evaluateAll(buttons=>new Set(buttons.map(button=>button.getBoundingClientRect().top)).size),1);
  const perfRows=page.getByRole('table',{name:'周期数据',exact:true}).locator('tbody tr');
  const metricValue=label=>page.locator('[data-perf-kpis] .kpi').filter({has:page.getByText(label,{exact:true})}).locator('.v').textContent();
  await page.getByRole('group',{name:'指标',exact:true}).getByRole('button',{name:'CVR',exact:true}).click();
  for(const [days,from,orders] of [[7,'2026-11-27','14'],[14,'2026-11-20','70']]){
    const button=perfDates.getByRole('button',{name:`近 ${days} 天`,exact:true});
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'),'true');
    assert.equal(await perfDates.locator('[aria-pressed=true]').count(),1);
    assert.equal(await page.locator('[data-perf-active-period]').textContent(),`${from} 至 2026-12-03 · 日报覆盖 ${days} / ${days} 天`);
    assert.equal(await metricValue('订单数'),orders);
    assert.equal(await econ('trialUnits').inputValue(),String(days*2));
    assert.equal(await econ('trialAdSpend').inputValue(),String(days*5));
    assert.equal(await perfRows.count(),days);
    assert.equal(await perfRows.last().locator('td').first().textContent(),from);
    assert.equal(await page.getByRole('img',{name:'CVR 趋势',exact:true}).locator('rect.hit').count(),days);
    assert.equal(await hourTable.locator('tbody tr').count(),24);
  }
  await perfDates.getByRole('button',{name:'近 4 周',exact:true}).click();
  assert.equal(await perfDates.getByRole('button',{name:'近 4 周',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await econ('trialAdSpend').inputValue(),'123.46');
  assert.equal(reads.length,0);
  assert.equal(await econ('price').inputValue(),'100');
  assert.equal(await econ('vatRate').inputValue(),'20');
  assert.match(await page.locator('[data-trial-vat]').innerText(),/销项 VAT ¥16\.67 · 未税收入 ¥83\.33/);
  await econ('vatPriceBasis').selectOption('net');
  assert.equal((await doc()).econ.vatPriceBasis,'net');
  assert.match(await page.locator('[data-trial-vat]').innerText(),/销项 VAT ¥20\.00 · 未税收入 ¥100\.00/);
  await econ('vatPriceBasis').selectOption('gross');
  await econ('vatRate').fill('5');
  await econ('vatRate').press('Tab');
  assert.equal((await doc()).econ.vatRate,5);
  assert.match(await page.locator('[data-trial-vat]').innerText(),/销项 VAT ¥4\.76/);
  await econ('vatRate').fill('');
  await econ('vatRate').press('Tab');
  await page.waitForFunction(()=>document.querySelector('[data-f="econ.vatRate"]')?.value==='20');
  assert.equal(await econ('vatRate').inputValue(),'20');
  assert.equal(await econ('trialAdSpend').inputValue(),'123.46');
  assert.equal(await econ('trialReturnRate').inputValue(),'33.33');
  assert.equal(await econ('cogs').inputValue(),'');
  assert.equal(await econ('fba').inputValue(),'');
  await econ('cogs').fill('80');
  await econ('cogs').press('Tab');
  assert.equal((await doc()).econ.cogs,80);
  assert.equal((await doc()).econ.price,null);
  assert.equal(Object.hasOwn((await doc()).econ,'trialAdSpend'),false);
  await econ('trialAdSpend').fill('101');
  await econ('trialAdSpend').press('Tab');
  assert.equal((await doc()).econ.trialAdSpend,101);
  await econ('vatPriceBasis').selectOption('net');
  for(const [field,value] of Object.entries({commission:0,head:0,fba:0,trialReturnRate:0,trialUnits:100,trialAdOrders:10})){
    await econ(field).fill(String(value));
    await econ(field).press('Tab');
  }
  const switchAdMode=mode=>page.evaluate(mode=>{
    const list=document.querySelector('[data-f="econ.trialAdSpendMode"]');
    list.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    list.value=mode;
    list.dispatchEvent(new Event('change',{bubbles:true}));
    const shown=selector=>Boolean(document.querySelector(selector)?.getClientRects().length);
    const controls={total:shown('[data-f="econ.trialAdSpend"]'),cpa:shown('[data-f="econ.trialCPA"]'),calculated:shown('#perf-trial-ad-spend-output')};
    list.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    return controls;
  },mode);
  assert.deepEqual(await switchAdMode('cpa'),{total:false,cpa:true,calculated:true});
  const calculatedSpend=page.locator('#perf-trial-ad-spend-output');
  assert.equal(await calculatedSpend.innerText(),'—');
  await econ('trialCPA').fill('50');
  assert.equal(await calculatedSpend.innerText(),'¥500.00');
  assert.equal(await econ('trialCPA').evaluate(input=>input===document.activeElement),true);
  await econ('trialCPA').press('Tab');
  assert.equal(await econ('trialAdOrders').evaluate(input=>input===document.activeElement),true);
  const batchRegion=page.getByRole('region',{name:'整批利润试算'});
  const batch=await batchRegion.innerText();
  assert.match(batch,/¥50\.00 × 10 单 = ¥500\.00/);
  assert.match(batch,/经营成本合计\s*¥8000\.00/);
  assert.match(batch,/总成本（含广告）\s*¥8500\.00/);
  assert.match(batch,/试算净利润\s*¥1500\.00/);
  assert.equal((await doc()).econ.trialAdSpend,101);
  await econ('trialAdOrders').fill('11');
  assert.equal(await calculatedSpend.innerText(),'¥550.00');
  await econ('trialAdOrders').fill('10');
  await econ('trialAdOrders').press('Tab');
  const unchangedSnapshot=(await doc()).lingxingUpdate;

  // Exercise an input in the next field before the preceding commit's repaint runs.
  const rapidState=await page.evaluate(()=>{
    const form=document.getElementById('perf-econ-inputs');
    const input=form.querySelector('[data-f="econ.trialAdOrders"]');
    form.querySelector('[data-f="econ.trialCPA"]').dispatchEvent(new Event('change',{bubbles:true}));
    input.focus();
    input.value='101';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    return {attached:input.isConnected,active:document.activeElement?.dataset.f,
      orders:document.querySelector('[data-f="econ.trialAdOrders"]')?.value,
      units:document.querySelector('[data-f="econ.trialUnits"]')?.value,
      warning:document.querySelector('[data-perf-warning]')?.textContent};
  });
  assert.match(rapidState.warning||'',/试算广告订单数不能超过销售件数/,JSON.stringify(rapidState));
  await page.getByRole('alert').filter({hasText:'试算广告订单数不能超过销售件数'}).waitFor();
  assert.equal(await econ('trialAdOrders').inputValue(),'101');
  assert.equal(await econ('trialAdOrders').getAttribute('aria-invalid'),'true');
  assert.match(await batchRegion.innerText(),/¥50\.00 × 10 单 = ¥500\.00/);
  await econ('trialAdOrders').press('Tab');
  assert.equal((await doc()).econ.trialAdOrders,10);
  await econ('trialAdOrders').fill('10.5');
  assert.equal(await econ('trialAdOrders').getAttribute('aria-invalid'),'true');
  await econ('trialAdOrders').press('Tab');
  assert.equal((await doc()).econ.trialAdOrders,10);
  await econ('trialAdOrders').fill('10');
  await econ('trialAdOrders').press('Tab');

  await econ('trialCPA').fill('-1');
  assert.equal(await econ('trialCPA').getAttribute('aria-invalid'),'true');
  await econ('trialCPA').press('Tab');
  assert.equal((await doc()).econ.trialCPA,50);
  await econ('trialCPA').fill('');
  await econ('trialCPA').press('Tab');
  assert.match(await batchRegion.innerText(),/试算净利润\s*—/);
  assert.match(await batchRegion.innerText(),/填写单个广告订单成本和广告订单数/);
  await econ('trialCPA').fill('250');
  await econ('trialCPA').press('Tab');
  assert.equal(await batchRegion.locator('strong.neg').innerText(),'¥-500.00');
  await econ('trialCPA').fill('0');
  await econ('trialCPA').press('Tab');
  assert.match(await batchRegion.innerText(),/¥0\.00 × 10 单 = ¥0\.00/);
  assert.match(await batchRegion.innerText(),/试算净利润\s*¥2000\.00/);
  await econ('trialCPA').fill('50');
  await econ('trialCPA').press('Tab');
  await econ('vatPriceBasis').selectOption('gross');
  await econ('trialReturnRate').fill('10');
  await econ('trialReturnRate').press('Tab');
  const taxedBatch=await batchRegion.innerText();
  assert.match(taxedBatch,/未税销售额（退货前）\s*¥8333\.33/);
  assert.match(taxedBatch,/预计退货损耗\s*¥833\.33/);
  assert.match(taxedBatch,/试算净利润\s*¥-1000\.00/);
  assert.match(await page.locator('[data-perf-break-even] .profit-loss-chart').innerText(),/广告后\s*¥-10\.00/);
  assert.deepEqual((await doc()).lingxingUpdate,unchangedSnapshot);
  assert.equal(reads.length,0);

  assert.deepEqual(await switchAdMode('total'),{total:true,cpa:false,calculated:false});
  assert.equal(await econ('trialAdSpend').inputValue(),'101');
  await econ('vatPriceBasis').selectOption('gross');
  await view('logistics');
  await page.getByRole('heading',{name:'FBA-QA'}).waitFor();
  assert.equal(await page.getByText('FBA-CANCELLED',{exact:true}).count(),0);
  await view('overview');
  await page.getByText('货件已同步 1 / 1 款 · 有效 1 票').waitFor();
  await page.getByRole('img',{name:'订单量趋势',exact:true}).waitFor();
  const order=await page.locator('[data-home-value=orders]').innerText();
  assert.equal(order,scheduledReport.metrics.orders+' 单');
  await page.getByRole('button',{name:'查看订单量明细',exact:true}).click();
  await page.getByRole('img',{name:'订单量趋势',exact:true}).waitFor();
  await page.getByText('经营数据 · 2026-11-06 至 2026-12-03',{exact:true}).waitFor();
  await view('overview');
  await page.locator('.track-alert').filter({hasText:'订单量急跌'}).click();
  await page.getByRole('heading',{name:'自动周期总结'}).waitFor();
  await page.getByRole('button',{name:'指标证据',exact:true}).click();
  await page.getByRole('table',{name:'诊断引用指标',exact:true}).waitFor();
  assert.ok(await checkSortHeaders());
  await page.getByRole('button',{name:'复盘与进化',exact:true}).click();
  await page.getByRole('table',{name:'周期记录',exact:true}).waitFor();
  assert.ok(await checkSortHeaders());
  await view('overview');
  await page.evaluate(()=>localStorage.setItem('xp-ui-version','v1'));
  await page.reload();
  assert.equal((await doc()).lingxingUpdate.syncedAt,scheduledReport.syncedAt);
  await page.getByRole('heading',{name:'新品经营大盘',exact:true}).waitFor();
  assert.equal(await page.getByLabel('界面版本',{exact:true}).count(),0);
  await page.setViewportSize({width:400,height:840});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await view('perf');
  await hourTable.waitFor();
  assert.equal(await hourTable.evaluate(table=>table.parentElement.scrollWidth===table.parentElement.clientWidth),true);
  assert.equal(await page.locator('#perf-econ-inputs').evaluate(panel=>panel.scrollWidth<=panel.clientWidth),true);
  assert.equal(await batchRegion.evaluate(panel=>panel.scrollWidth<=panel.clientWidth),true);
  await page.setViewportSize({width:1280,height:840});
  assert.equal(reads.length,0);
  await view('perf');
  const custom=page.locator('[data-report-dates]');
  await custom.locator('[name=from]').fill('2026-11-09');
  await custom.locator('[name=to]').fill('2026-11-15');
  await custom.getByRole('button').click();
  await board.getByText('经营数据 · 2026-11-09 至 2026-11-15',{exact:true}).waitFor();
  await page.getByText('领星参考周期 2026-11-09 至 2026-11-15（7 天）',{exact:true}).waitFor();
  assert.equal(await econ('trialAdSpend').inputValue(),'101');
  assert.equal(await econ('price').inputValue(),'100');
  assert.equal(reads.length,1);
  await page.locator('[data-act=sync-link]').click();
  await page.getByText('已更新 1 / 1 款',{exact:true}).waitFor();
  assert.equal((await doc()).owner,'运营甲');
  for(const v of ['overview','content','reviews','logistics','perf','promo','360']){
    await view(v);
    assert.ok(await checkSortHeaders(),v);
  }
  for(const section of ['overview','orders','promo','logistics','profit','returns','reviews','content']){
    await page.locator('[data-act=orbit-section][data-v='+section+']').click();
    assert.ok(await checkSortHeaders(),'ASIN 360 '+section);
  }
  await page.locator('[data-act=orbit-section][data-v=orders]').click();
  assert.deepEqual(await hourTable.locator('tbody tr.hourly-peak th').allTextContents(),['08:00–09:00高峰','17:00–18:00高峰']);
  await page.locator('[data-act=orbit-section][data-v=overview]').click();
  await page.locator('[data-act=orbit-budget]').click();
  const budget=page.locator('form[data-form=hour-budget]');
  await budget.locator('[name=h8]').fill('201');
  assert.equal(await budget.evaluate(f=>f.checkValidity()),false);
  await budget.locator('[name=h8]').fill('150');
  const clock=page.getByRole('combobox',{name:'时区',exact:true});
  await clock.selectOption({label:'上海时间'});
  assert.equal(await budget.getByRole('spinbutton',{name:'上海 16:00预算百分比',exact:true}).inputValue(),'150');
  assert.equal(await budget.locator('[data-site-hour="17"] [data-budget-orders]').textContent(),'2 单');
  assert.match(await budget.locator('[data-site-hour="17"]').textContent(),/01:00 次日.*站点 17:00/);
  assert.match(await page.getByRole('img',{name:'订单量按小时分布',exact:true}).locator('title').allTextContents().then(titles=>titles.join(' ')),/16:00/);
  await budget.getByRole('button',{name:'保存本地草稿',exact:true}).click();
  assert.equal((await doc()).campaignBudgetDrafts['1/2'].percentages[8],150);
  await clock.selectOption({label:'站点时间'});
  assert.equal(await budget.getByRole('spinbutton',{name:'8 点预算百分比',exact:true}).inputValue(),'150');
  const trend=page.getByRole('button',{name:'AI 趋势分析',exact:true});
  assert.equal(await trend.evaluate(button=>button.previousElementSibling.textContent),'商品与日志');
  await trend.click();
  await page.getByRole('button',{name:'结论与预警',exact:true}).click();
  await page.getByRole('heading',{name:'AI 经营诊断'}).waitFor();
  const ranking=page.getByRole('heading',{name:'BSR 排名',exact:true,level:3});
  await ranking.waitFor();
  await page.getByRole('button',{name:'小类 · Kettles'}).click();
  await page.getByRole('img',{name:'小类 · Kettles趋势'}).waitFor();
  assert.equal(modelReads.length,0);
  await page.getByRole('button',{name:'生成分析',exact:true}).click();
  await page.getByText('广告花费增加，核对流量与转化',{exact:true}).waitFor();
  await page.getByText('同类目排名前进',{exact:true}).waitFor();
  assert.match(modelReads[0],/2026-11-15/);
  assert.equal(modelReads.length,1);
  await page.locator('[data-act=orbit-section][data-v=content]').click();
  await trend.click();
  await page.getByText('同类目排名前进',{exact:true}).waitFor();
  assert.equal(modelReads.length,1);
  await view('reviews');
  const reviewTable=page.getByRole('table',{name:'差评处理',exact:true});
  const reviewForm=page.locator('form[data-list="reviews.bad"]');
  for(const [date,text] of [['2025-12-20','较早评论'],['2026-01-05','较晚评论']]){
    await reviewForm.locator('[name=date]').fill(date);
    await reviewForm.locator('[name=issue]').fill(text);
    await reviewForm.getByRole('button',{name:'登记差评'}).click();
  }
  await reviewTable.getByRole('row',{name:/较早评论/}).getByRole('textbox',{name:'处理动作'}).fill('保持该行编辑');
  await header(reviewTable,'日期').click();
  assert.equal(await reviewTable.getByRole('columnheader',{name:'日期',exact:true}).getAttribute('aria-sort'),'ascending');
  assert.deepEqual(await reviewTable.locator('tbody tr td:nth-child(3)').allTextContents(),['较早评论','较晚评论']);
  assert.equal((await doc()).reviews.bad.find(row=>row.issue==='较早评论').action,'保持该行编辑');
  await header(reviewTable,'日期').click();
  assert.deepEqual(await reviewTable.locator('tbody tr td:nth-child(3)').allTextContents(),['较晚评论','较早评论']);
  await view('promo');
  let form=page.locator('form[data-list="promo.actions"]');
  await form.locator('[name=text]').fill('测试阶段动作');await form.locator('button').click();
  await page.locator('[data-act=promo-phase-add]').click();
  await page.reload();
  const saved=await doc();assert.equal(saved.promo.history[0].actions[0].text,'测试阶段动作');assert.deepEqual(saved.promo.actions,[]);
  assert.equal(saved.campaignBudgetDrafts['1/2'].percentages[8],150);
  assert.equal(reads.length,2);
  assert.match(reads[1],/from=2026-11-09/);
  assert.match(reads[1],/refresh=1/);

  await view('overview');
  const add=page.getByRole('button',{name:'新增链接',exact:true});
  await add.click();
  const addForm=page.locator('form[data-form=add]');
  const asin=addForm.getByRole('textbox',{name:'指定 ASIN'});
  assert.equal(await asin.evaluate(input=>input===document.activeElement),true);
  await addForm.locator('[name=sid]').selectOption('1');
  await addForm.getByRole('textbox',{name:'品名'}).fill('未保存的新品');
  await asin.fill('B098765432');
  await board.evaluate(key=>{
    const data=JSON.parse(localStorage.getItem(key));
    data['links/link'].name='刷新后的 QA 商品';
    localStorage.setItem(key,JSON.stringify(data));
  },key);
  await addForm.getByRole('heading',{name:'新增链接'}).click();
  await page.getByText('刷新后的 QA 商品',{exact:true}).waitFor();
  assert.equal(await asin.inputValue(),'B098765432');
  assert.equal(await addForm.locator('[name=sid]').inputValue(),'1');
  assert.equal(await addForm.getByRole('textbox',{name:'品名'}).inputValue(),'未保存的新品');

  await addForm.getByRole('button',{name:'取消'}).click();
  await add.click();
  assert.equal(await asin.inputValue(),'');
  await addForm.locator('[name=sid]').selectOption('1');
  await addForm.getByRole('textbox',{name:'Amazon 产品链接'}).fill('b098765432');
  await addForm.getByRole('button',{name:'创建'}).click();
  await page.getByText('已创建 B098765432',{exact:true}).waitFor();
  const added=await page.evaluate(key=>Object.values(JSON.parse(localStorage.getItem(key))).find(link=>link.asin==='B098765432'),key);
  assert.equal(added.sku,'B098765432');
  assert.equal(added.byAsin,true);
  assert.ok(!added.productUrl);
  await view('keyword');
  await keywords.getByText(/B098765432/).waitFor();
  assert.equal(await keywords.getByRole('table',{name:'关键词周期概览'}).count(),0);

  const published=await browser.newContext();
  const publishedReport={...report(),scope:JSON.stringify(['1','B012345678','QA']),range:'4w'};
  await published.addInitScript(({master,publishedReport})=>{
    window.trackerSourceMode='live';window.publishedSnapshotReadonly=true;
    window.systemData={...master,trackerImports:[{id:'link',sid:'1',asin:'B012345678',sku:'QA'}],trackerSnapshots:[publishedReport]};
  },{master,publishedReport});
  const publishedWrites=[];
  await published.route('**/*',route=>{
    if(route.request().method()!=='GET')publishedWrites.push(route.request().url());
    return new URL(route.request().url()).pathname==='/board'?
      route.fulfill({contentType:'text/html; charset=utf-8',body:pageHtml}):route.abort();
  });
  const online=await published.newPage();
  online.on('pageerror',error=>errors.push(error.message));
  await online.goto(url);
  await online.locator('nav [data-act=view][data-v="perf"]').click();
  await online.getByText('试算输入仅在当前页面有效。', {exact:false}).waitFor();
  const publishedEcon=key=>online.locator('[data-f="econ.'+key+'"]');
  assert.equal(await publishedEcon('trialAdSpend').inputValue(),'123.46');
  assert.equal(await publishedEcon('vatRate').inputValue(),'20');
  for(const [field,value] of Object.entries({trialUnits:100,trialAdOrders:10,cogs:20,head:0,fba:0,commission:0,trialReturnRate:0})){
    await publishedEcon(field).fill(String(value));
    await publishedEcon(field).press('Tab');
  }
  await publishedEcon('trialAdSpendMode').selectOption('cpa');
  await publishedEcon('trialCPA').fill('50');
  await publishedEcon('trialCPA').press('Tab');
  assert.match(await online.locator('#perf-trial-ad-spend-output').innerText(),/500\.00/);
  assert.match(await online.locator('[data-perf-batch]').innerText(),/试算净利润\s+¥5833\.33/);
  assert.match(await online.locator('[data-trial-vat]').innerText(),/销项 VAT ¥16\.67 · 未税收入 ¥83\.33/);
  await online.reload();
  await online.locator('nav [data-act=view][data-v="perf"]').click();
  assert.equal(await publishedEcon('trialAdSpend').inputValue(),'123.46');
  assert.deepEqual(publishedWrites,[]);
  await published.close();

  const sharedPrice=await browser.newContext();
  const product={sid:'1',sku:'QA',asin:'B012345678',site:'UK',name:'商品参考价测试',price:25.99,currency:'GBP'};
  const pricedReport={...publishedReport,metrics:{...publishedReport.metrics,currency:'£',sales:25.99}};
  await sharedPrice.addInitScript(({key,master,product,pricedReport})=>{
    window.systemData={...master,trackerScoped:false,products:[product]};window.trackerSourceMode='live';
    const econ={cogs:4,head:0,fba:2,commission:0,trialAdSpend:0,trialReturnRate:0};
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({'links/link':{...product,econ,lingxingUpdate:pricedReport}}));
  },{key,master,product,pricedReport});
  await sharedPrice.route('**/*',route=>new URL(route.request().url()).pathname==='/board'?
    route.fulfill({contentType:'text/html; charset=utf-8',body:pageHtml}):route.abort());
  const trialPage=await sharedPrice.newPage();
  trialPage.on('pageerror',error=>errors.push(error.message));
  await trialPage.goto(url);
  const operatingTab=trialPage.locator('nav [data-act=view][data-v="perf"]');
  await operatingTab.click();
  const price=trialPage.getByRole('spinbutton',{name:'售价（单件试算）',exact:true});
  assert.equal(await price.inputValue(),'25.99');
  assert.equal(await price.isEditable(),true);
  const actual=trialPage.locator('[data-perf-kpis]');
  const originalActual=await actual.innerText();
  await price.fill('31.20');
  assert.match(await trialPage.locator('[data-trial-vat]').innerText(),/销项 VAT GBP 5\.20 · 未税收入 GBP 26\.00/);
  assert.match(await trialPage.locator('[data-perf-batch]').innerText(),/未税销售额（退货前）\s+GBP 78\.00/);
  assert.match(await trialPage.locator('[data-perf-batch]').innerText(),/试算净利润\s+GBP 60\.00/);
  await price.press('Tab');
  await trialPage.waitForFunction(key=>JSON.parse(localStorage.getItem(key))['links/link'].econ?.price===31.2,key);
  await trialPage.reload();
  await operatingTab.click();
  assert.equal(await price.inputValue(),'31.2');
  assert.equal(await actual.innerText(),originalActual);
  await price.fill('');
  await price.press('Tab');
  await trialPage.waitForFunction(key=>JSON.parse(localStorage.getItem(key))['links/link'].econ?.price===null,key);
  await trialPage.waitForFunction(()=>document.querySelector('[data-f="econ.price"]')?.value==='25.99');
  await price.fill('29.99');
  await price.press('Tab');
  await trialPage.waitForFunction(key=>JSON.parse(localStorage.getItem(key))['links/link'].econ?.price===29.99,key);
  assert.equal(await actual.innerText(),originalActual);
  await sharedPrice.close();

  assert.deepEqual(errors,[]);
  console.log('Chrome 已验证单件和整批试算、输入校验、键盘焦点、VAT 与领星快照联动，以及新品跟踪的各 Tab。');
}finally{await browser.close();}
