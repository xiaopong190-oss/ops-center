import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('live snapshots retain tracking edits and distinguish shop, ASIN and SKU', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const factory = html.slice(html.indexOf('function localDb(){')).split('return{')[0];
  const storage = new Map();
  const master = {mode:'live', syncedAt:'first', products:[]};
  const window = {trackerSourceMode:'live',systemData:master};
  const hydrate = () => vm.runInNewContext(factory + 'return data;} localDb()', {
    window, localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
  });
  master.products = ['1','2'].flatMap(sid=>['A','B'].map(asin=>({sid,asin,sku:'S/01',id:[sid,asin,'S/01'].join('/')})));
  const first = hydrate();
  const keys = Object.keys(first).filter(k=>k.startsWith('links/'));
  assert.equal(keys.length,4);
  assert.ok(keys.every(k=>k.split('/').length===2));
  first[keys[0]].owner='负责人';
  storage.set('ai-tracker-live',JSON.stringify(first));
  master.syncedAt='second';
  const next=hydrate();
  assert.equal(next.catalogVersion,'second');
  assert.equal(next[keys[0]].owner,'负责人');
  assert.equal(Object.keys(next).length,Object.keys(first).length);
});
