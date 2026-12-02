import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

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
