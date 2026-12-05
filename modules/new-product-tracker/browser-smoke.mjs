import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {summarizeTrackerCycle} from '../../ai-data-analysis/tracker-intelligence.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const pageHtml=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(8000);
  const errors=[],reads=[],modelReads=[];
  let scheduledReport,diagnosis;
  page.on('pageerror',error=>errors.push(error.message));
  const master={mode:'live',trackerScoped:true,dataset:'qa',shops:[{sid:'1',name:'QA',site:'US'}],operatorNames:['运营甲']};
  const key='ai-tracker-designated-v1-qa';
  await context.addInitScript(({key,master})=>{
    window.systemData=master;window.trackerSourceMode='live';
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({'links/link':{id:'link',sid:'1',sku:'QA',asin:'B012345678',store:'QA'}}));
    if(!localStorage.getItem('xp-view'))localStorage.setItem('xp-view','overview');
  },{key,master});
  const dailyRows=(from,to)=>Array.from({length:1+(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>({
    date:new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),order_items:2,sessions_total:10,spend:2+i,
    amount:20,nature_order_items:1,ad_order_quantity:1,ad_sales_amount:10,clicks:5,impressions:100,
    bsr:[{level:'major',category:'Home',rank:1000-i},{level:'minor',category:'Kettles',rank:50-i}]}));
  const report=(from='2026-11-06',to='2026-12-03')=>({from,to,syncedAt:new Date().toISOString(),hours:[{hour:'08',orders:2,units:3,sales:20}],
    metrics:{report:{},asin:'B012345678',orders:2,units:3,sessions:10,sales:20,currency:'$',resolvedSku:'QA'},modules:{
      listingOwners:{rows:['运营甲']},campaignBudgets:{rows:[{key:'1/2',name:'QA 广告',base:10}]},daily:{rows:dailyRows(from,to)},weekly:{rows:[]},
      shipments:{rows:[['FBA-QA','SHIPPED','LAX','QA',3,0],['FBA-CANCELLED','CANCELLED','LAX','QA',1,0]]}}});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(['/tracker-trends.mjs','/tracker-intelligence.mjs'].includes(url.pathname))return route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../../ai-data-analysis'+url.pathname,import.meta.url),'utf8')});
    if(url.pathname==='/api/llm/responses'){
      assert.equal(route.request().method(),'POST');
      modelReads.push(route.request().postDataJSON().input);
      return route.fulfill({json:{model:'qa',text:JSON.stringify({findings:[
        {topic:'ads',insight:'广告花费增加，核对流量与转化',action:'查看广告活动',evidence:['spend','cvr']},
        {topic:'bsr',insight:'同类目排名前进',action:'核查排名靠前日期的订单',evidence:['rank1']}
      ]})}});
    }
    if(url.pathname.endsWith('/schedule')){
      assert.equal(route.request().method(),'POST');
      const {links}=route.request().postDataJSON();
      assert.ok(links.every(x=>x.id==='link'&&x.sid==='1'));
      return route.fulfill({json:{links:links.map(({id,range,since})=>({id,next:range==='custom'?null:'2026-12-03T08:40:00Z',
        error:range==='4w'&&!scheduledReport?'日报未更新':'',
        report:range==='4w'&&scheduledReport?.syncedAt!==since?scheduledReport:null,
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
  scheduledReport.modules.daily.rows.forEach((row,index)=>{row.order_items=index<20?9:2;row.sessions_total=index<20?40:20;});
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
  await page.getByRole('heading',{name:'分时表现'}).waitFor();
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
  await page.getByRole('button',{name:'复盘与进化',exact:true}).click();
  await page.getByRole('table',{name:'周期记录',exact:true}).waitFor();
  await view('overview');
  const version=page.getByLabel('界面版本',{exact:true});
  await version.selectOption('v1');
  await page.getByRole('heading',{name:'新品跟踪大屏',exact:true}).waitFor();
  await page.reload();
  await page.getByRole('heading',{name:'新品跟踪大屏',exact:true}).waitFor();
  assert.equal((await doc()).lingxingUpdate.syncedAt,scheduledReport.syncedAt);
  await version.selectOption('v2');
  await page.getByRole('heading',{name:'新品经营大盘',exact:true}).waitFor();
  await page.setViewportSize({width:400,height:840});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.setViewportSize({width:1280,height:840});
  assert.equal(reads.length,0);
  await view('perf');
  const custom=page.locator('[data-report-dates]');
  await custom.locator('[name=from]').fill('2026-11-09');
  await custom.locator('[name=to]').fill('2026-11-15');
  await custom.getByRole('button').click();
  await board.getByText('经营数据 · 2026-11-09 至 2026-11-15',{exact:true}).waitFor();
  assert.equal(reads.length,1);
  await page.locator('[data-act=sync-link]').click();
  await page.getByText('已更新 1 / 1 款',{exact:true}).waitFor();
  assert.equal((await doc()).owner,'运营甲');
  for(const v of ['overview','content','reviews','logistics','perf','promo','360'])await view(v);
  await page.locator('[data-act=orbit-section][data-v=overview]').click();
  await page.locator('[data-act=orbit-budget]').click();
  const budget=page.locator('form[data-form=hour-budget]');
  await budget.locator('[name=h8]').fill('201');
  assert.equal(await budget.evaluate(f=>f.checkValidity()),false);
  await budget.locator('[name=h8]').fill('150');await budget.locator('button').click();
  assert.equal((await doc()).campaignBudgetDrafts['1/2'].percentages[8],150);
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
  assert.deepEqual(errors,[]);
  console.log('Chrome 已验证首页和明细共享快照、图表与预警下钻、AI 证据与复盘、经典版回退以及移动布局。');
}finally{await browser.close();}
