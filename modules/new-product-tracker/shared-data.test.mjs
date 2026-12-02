import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('live snapshots retain tracking edits and distinguish shop, ASIN and SKU', () => {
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
  const next=hydrate();
  assert.equal(next['links/unselected'],undefined);
  assert.equal(next['links/edited'].owner,'负责人');
  assert.equal(next['links/referenced'].asin,'A');
  assert.equal(next['ships/one'].linkId,'referenced');
  master.syncedAt='second';
  assert.deepEqual(Object.keys(hydrate()),Object.keys(next));
});
