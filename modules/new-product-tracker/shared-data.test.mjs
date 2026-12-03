import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function syncScript(html,end){
  return html.slice(html.indexOf('function syncedReport('),html.indexOf('function perfOf('))
    +html.slice(html.indexOf('const syncPending='),html.indexOf(end));
}

test('旧目录、人工编辑与历史货件不进入新名单，重新指定的款跨刷新保留', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const factory = html.slice(html.indexOf('function localDb(){')).split('return{')[0];
  const storage = new Map();
  const master = {trackerScoped:true, mode:'live', syncedAt:'first', products:[]};
  const window = {trackerSourceMode:'live',systemData:master};
  const hydrate = () => vm.runInNewContext(factory + 'return data;} localDb()', {
    window, localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
  });
  master.products = ['1','2'].flatMap(sid=>['A','B'].map(asin=>({sid,asin,sku:'S/01',id:[sid,asin,'S/01'].join('/')})));
  assert.equal(Object.keys(hydrate()).length,0);
  const record={sid:'1',sku:'S/01',asin:'A'};
  const previous={catalogVersion:'first','links/unselected':record,
    'links/edited':{...record,owner:'负责人'},'links/referenced':record,'ships/one':{linkId:'referenced'}};
  storage.set('ai-tracker-live',JSON.stringify(previous));
  assert.deepEqual(Object.keys(hydrate()),[]);
  assert.deepEqual(JSON.parse(storage.get('ai-tracker-live')),previous);
  const designated={'links/designated':record};
  storage.set('ai-tracker-designated-v1-live',JSON.stringify(designated));
  master.syncedAt='second';
  assert.deepEqual(JSON.parse(JSON.stringify(hydrate())),designated);
});

test('链接指定单品后点击更新，查询只包含选定店铺和 ASIN，失败保留上次结果',async()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const script=syncScript(html,'function header(){');
  const link={id:'selected',sid:'101',sku:'S1',asin:'B00000000A'};
  const state={links:[link]};
  const calls=[];
  let fail=false;
  const context=vm.createContext({window:{trackerSourceMode:'live'},state,URL,URLSearchParams,
    filtered:()=>state.links,current:list=>list[0],render:()=>{},esc:String,
    save:(id,patch)=>Object.assign(state.links.find(item=>item.id===id),patch),
    fetch:async url=>{
      calls.push(new URL(url,'http://localhost'));
      return {ok:!fail,json:async()=>fail?{error:'断线'}:{metrics:{orders:3,units:4,sales:12.5},hours:[{orders:3,units:4,sales:'12.5'}],currency:'$',syncedAt:'2026-12-02T12:00:00Z'}};
    }});
  vm.runInContext(script,context);
  assert.equal(context.linkAsin('https://www.amazon.com/dp/B00000000A?ref=test'),link.asin);
  assert.equal(context.linkAsin('https://example.com/dp/B00000000A'),'');
  assert.equal(calls.length,0);
  await context.syncLink();
  assert.equal(calls[0].searchParams.get('latest'),'1');
  assert.equal(calls[0].searchParams.get('asin'),link.asin);
  assert.equal(calls[0].searchParams.get('sid'),link.sid);
  assert.match(context.syncControl(),/订单 3/);
  const previous=link.lingxingUpdate;
  fail=true;await context.syncLink(undefined,false,link,true);
  assert.equal(link.lingxingUpdate,previous);
  assert.match(context.syncControl(),/同步失败/);
  state.links=[];await context.syncLink();
  assert.equal(calls.length,2);assert.match(context.syncControl(),/disabled/);
});
test('批量同步覆盖筛选外的跟踪款，SKU 待选择时保留共同负责人并继续更新其余款',async()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const links=[{id:'fb',sid:'8185',sku:'FB100'},{id:'wsc',sid:'12766',sku:'WSC01'}];
  const scope=vm.createContext({window:{trackerSourceMode:'live'},state:{links},URLSearchParams,
    filtered:()=>links.slice(0,1),current:list=>list[0],render:()=>{},esc:String,
    save:(id,patch)=>Object.assign(links.find(l=>l.id===id),patch),
    fetch:async url=>url.includes('FB100')?{status:409,ok:false,json:async()=>({error:'选择 ASIN',candidates:[
      {asin:'B0GH78L65N',msku:'FB100-HS-US',owner:'张玉堂'},{asin:'B0GWCLDZ2K',msku:'FB100-HS-US-V',owner:'张玉堂'}]})}:
      {status:200,ok:true,json:async()=>({syncedAt:'2026-12-03T12:00:00Z',hours:[],metrics:{},modules:{listingOwners:{rows:[]}}})}});
  vm.runInContext(syncScript(html,'function header(){'),scope);
  await scope.syncAllTracked();
  assert.equal(links[0].owner,'张玉堂');assert.equal(links[0].lingxingUpdate,undefined);
  assert.equal(links[1].lingxingUpdate.range,'4w');assert.match(scope.syncControl(),/已更新 1 \/ 2 款/);
  assert.match(scope.syncControl(),/B0GWCLDZ2K/);
});
