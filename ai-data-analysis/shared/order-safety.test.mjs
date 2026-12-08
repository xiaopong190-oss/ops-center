import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {orderBookStore} from './order-book-store.mjs';
import {reconcileServiceOrders} from '../order-safety.mjs';

const entry={sid:'1',orderId:'111-1234567-1234567',provider:'静静',amount:'181.00',currency:'CNY',expiresAt:'2027-03-01',syncStatus:'synced',lines:[{sid:'1',orderId:'111-1234567-1234567',orderCurrency:'USD',profit:9.08}]};
test('verified backup restores fees and order identity after primary file corruption',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'order-backup-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=orderBookStore(dir),book={version:1,orders:[structuredClone(entry)]};
  await store.save(book);book.orders[0].amount='182.00';await store.save(book);
  const backup=join(dir,'order-backups',(await readdir(join(dir,'order-backups')))[0]);
  assert.equal(JSON.parse(await readFile(backup)).orders[0].amount,'181.00');
  await writeFile(join(dir,'service-orders.json'),'{broken');
  await assert.rejects(()=>store.save(book));assert.equal(await readFile(join(dir,'service-orders.json'),'utf8'),'{broken');
  await store.restore(backup);assert.equal((await store.read()).orders[0].amount,'181.00');
  await assert.rejects(()=>store.save({version:1,orders:[entry,entry]}),/唯一性/);
});
test('reconciliation separates currencies, deducts one fee per order and reports corrupted projections',()=>{
  const a=structuredClone(entry),b={...structuredClone(entry),sid:'2',currency:'EUR',lines:[{...entry.lines[0],sid:'2',orderCurrency:'EUR',profit:4}]};
  a.lines.push({...a.lines[0],profit:1});
  const fees={['1:'+a.orderId]:{currency:'USD',amount:'25.30'},['2:'+b.orderId]:{currency:'EUR',amount:'2.00'}};
  const rows=[...a.lines,...b.lines],result=reconcileServiceOrders([a,b],fees,rows);
  assert.equal(result.groups.USD.net,-15.22);assert.equal(result.groups.USD.service,25.3);assert.equal(result.groups.EUR.net,2);assert.equal(result.balanced,true);
  assert.equal(reconcileServiceOrders([a],fees,[{...a.lines[0],profit:100}]).balanced,false);
  fees['1:'+a.orderId].currency='CNY';assert.equal(reconcileServiceOrders([a],fees,a.lines).counted,0);
});
