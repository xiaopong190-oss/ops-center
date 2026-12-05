import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {matchesProduct,parseProductScope,productOrderRegistry,productUrl,projectProductFinance,projectProductWarehouse} from './product-scope.mjs';
import {openSharedData} from './shared/shared-data.mjs';

const target={sid:'12',sku:'ABC + / # 中',asin:'B000000001'};
const anotherSku={...target,sku:'OTHER'};
const anotherShop={...target,sid:'13'};
const anotherAsin={...target,asin:'B000000002'};

test('product URLs preserve the exact tuple and reject missing or duplicate parameters',()=>{
  const url=new URL(productUrl('advertising.html',target),'http://localhost');
  assert.deepEqual(parseProductScope(url.searchParams),target);
  url.searchParams.append('productSid','13');
  assert.ok(parseProductScope(url.searchParams).error);
  assert.ok(parseProductScope(new URLSearchParams({productSku:target.sku})).error);
  assert.equal(parseProductScope(new URLSearchParams({sid:'13'})),null);
});

test('SQLite resolves cross-shop, sibling SKU and same-shop ambiguous SKU independently',t=>{
  const dir=mkdtempSync(join(tmpdir(),'product-scope-'));
  const db=openSharedData(dir);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.saveWorkspace({products:[target,anotherSku,anotherShop],rows:[anotherAsin,anotherShop]});
  assert.equal(db.searchProducts(target.asin.toLowerCase()).items.length,3);
  assert.equal(db.searchProducts(target.asin,'12').items.length,2);
  assert.equal(db.searchProducts(target.sku).items.length,3);
  assert.equal(db.searchProducts('abc + / # 中').items.length,0);
  assert.equal(db.resolveProduct(target).skuUnique,false);
  assert.equal(db.resolveProduct(anotherSku).skuUnique,true);
  assert.equal(db.resolveProduct(target).asinUnique,false);
  assert.equal(db.resolveProduct(anotherShop).asinUnique,true);
  assert.equal(db.resolveProduct({...target,sid:'98'}),null);
  assert.equal(db.resolveProduct({...target,sku:'FORGED'}),null);
});

test('a conflicting ASIN is never attributed and ASIN-less facts require an unambiguous SKU',()=>{
  const partial={sid:target.sid,sku:target.sku};
  assert.equal(matchesProduct(partial,target,{allowMissingAsin:true}),false);
  assert.equal(matchesProduct(partial,{...target,skuUnique:true},{allowMissingAsin:true}),true);
  const facts={shops:[target,anotherShop],orders:[target,anotherSku,anotherShop],inventorySnapshots:[partial,anotherAsin]};
  assert.deepEqual(projectProductWarehouse(facts,target).orders,[target]);
  assert.deepEqual(projectProductWarehouse(facts,target).inventorySnapshots,[]);
  assert.deepEqual(projectProductWarehouse(facts,{...target,skuUnique:true}).inventorySnapshots,[]);
  assert.deepEqual(projectProductWarehouse({...facts,inventorySnapshots:[partial]},{...target,skuUnique:true}).inventorySnapshots,[partial]);
  const fin={lines:[{...target,month:'2026-12'}]};
  assert.deepEqual(projectProductFinance(fin,target).lines,[]);
  assert.equal(projectProductFinance(fin,{...target,skuUnique:true}).lines.length,1);
});

test('cost registry keeps the whole matching order and rejects an identical ID in another shop',()=>{
  const keep={sid:'12',orderId:'same',lines:[{...target},anotherSku]};
  const enrolled={sid:'12',orderId:'pending',lines:[target]};
  const foreign={sid:'13',orderId:'same',lines:[anotherShop]};
  const excluded={sid:'12',orderId:'other',lines:[anotherAsin]};
  const result=productOrderRegistry([keep,enrolled,foreign,excluded],[{...target,orderId:'same'}],target);
  assert.deepEqual(result,[keep,enrolled]);
  assert.equal(result[0].lines.length,2);
});
