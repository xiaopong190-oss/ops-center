import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const pageHtml=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(8000);
  const errors=[],reads=[];
  let scheduledReport;
  page.on('pageerror',error=>errors.push(error.message));
  const master={mode:'live',trackerScoped:true,dataset:'qa',shops:[{sid:'1',name:'QA',site:'US'}],operatorNames:['运营甲']};
  const key='ai-tracker-designated-v1-qa';
  await context.addInitScript(({key,master})=>{
    window.systemData=master;window.trackerSourceMode='live';
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({'links/link':{id:'link',sid:'1',sku:'QA',asin:'B012345678',store:'QA'}}));
    if(!localStorage.getItem('xp-view'))localStorage.setItem('xp-view','overview');
  },{key,master});
  const report=(from='2026-11-06',to='2026-12-03')=>({from,to,syncedAt:new Date().toISOString(),hours:[{hour:'08',orders:2,units:3,sales:20}],
    metrics:{report:{},asin:'B012345678',orders:2,units:3,sessions:10,sales:20,currency:'$',resolvedSku:'QA'},modules:{
      listingOwners:{rows:['运营甲']},campaignBudgets:{rows:[{key:'1/2',name:'QA 广告',base:10}]},daily:{rows:[]},weekly:{rows:[]},
      shipments:{rows:[['FBA-QA','SHIPPED','LAX','QA',3,0],['FBA-CANCELLED','CANCELLED','LAX','QA',1,0]]}}});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/schedule')){
      assert.equal(route.request().method(),'POST');
      const {links}=route.request().postDataJSON();
      assert.ok(links.every(x=>x.id==='link'&&x.sid==='1'));
      return route.fulfill({json:{links:links.map(({id,range,since})=>({id,next:range==='custom'?null:'2026-12-03T08:40:00Z',
        error:range==='4w'&&!scheduledReport?'日报未更新':'',
        report:range==='4w'&&scheduledReport?.syncedAt!==since?scheduledReport:null}))}});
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
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await board.getByText('经营数据 · 2026-11-06 至 2026-12-03',{exact:true}).waitFor();
  assert.equal(reads.length,0);
  await page.getByRole('heading',{name:'分时表现'}).waitFor();
  await view('logistics');
  await page.getByRole('heading',{name:'FBA-QA'}).waitFor();
  assert.equal(await page.getByText('FBA-CANCELLED',{exact:true}).count(),0);
  await view('overview');
  await page.getByText('货件已同步 1 / 1 款 · 有效 1 票').waitFor();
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
  await page.locator('[data-act=orbit-budget]').click();
  const budget=page.locator('form[data-form=hour-budget]');
  await budget.locator('[name=h8]').fill('201');
  assert.equal(await budget.evaluate(f=>f.checkValidity()),false);
  await budget.locator('[name=h8]').fill('150');await budget.locator('button').click();
  assert.equal((await doc()).campaignBudgetDrafts['1/2'].percentages[8],150);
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
  console.log('Chrome 已验证七个入口只复用共享数据、大屏跨页面同步日期与货件、手动再取、运营回写、预算及推广流程。');
}finally{await browser.close();}
