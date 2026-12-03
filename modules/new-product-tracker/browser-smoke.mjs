import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const pageHtml=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors=[],reads=[];
  page.on('pageerror',error=>errors.push(error.message));
  const master={mode:'live',trackerScoped:true,dataset:'qa',shops:[{sid:'1',name:'QA',site:'US'}],operatorNames:['运营甲']};
  const key='ai-tracker-designated-v1-qa';
  await page.addInitScript(({key,master})=>{
    window.systemData=master;window.trackerSourceMode='live';
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({'links/link':{id:'link',sid:'1',sku:'QA',asin:'B012345678',store:'QA'}}));
  },{key,master});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    assert.equal(route.request().method(),'GET');
    if(url.pathname==='/board')return route.fulfill({contentType:'text/html; charset=utf-8',body:pageHtml});
    if(url.pathname.endsWith('/hourly')){
      reads.push(url.search);
      return route.fulfill({json:{from:'2026-11-06',to:'2026-12-03',syncedAt:'2026-12-03T12:00:00Z',hours:[{hour:'08',orders:2,units:3,sales:20}],
        metrics:{report:{},asin:'B012345678',orders:2,units:3,sessions:10,sales:20,currency:'$',resolvedSku:'QA'},modules:{
          listingOwners:{rows:['运营甲']},campaignBudgets:{rows:[{key:'1/2',name:'QA 广告',base:10}]},daily:{rows:[]},weekly:{rows:[]}}}});
    }
    return route.fulfill({json:{products:[],performance:[],rows:[]}});
  });
  const view=v=>page.locator('nav [data-act=view][data-v="'+v+'"]').click();
  const doc=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key))['links/link'],key);
  await page.goto('http://tracker.test/board');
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
  assert.ok(reads.length>0);assert.deepEqual(errors,[]);
  console.log('Chrome 已验证七个入口、同步及运营回写、预算范围和本地保存、阶段切换及刷新回读。');
}finally{await browser.close();}
