import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWarehouseRefresh, inventorySlot, mskuSlot, refreshDelay, retryDelay, settlementSlot} from './warehouse-refresh.mjs';

const at = value => Date.parse(value);

test('库存按站点本地时间延后半小时，含夏令时及多个同批站点', () => {
  const sites = [{site:'US'},{site:'CA'}];
  assert.equal(inventorySlot(at('2026-12-03T13:29:59Z'), sites), at('2026-12-03T04:00:00Z'));
  assert.equal(inventorySlot(at('2026-12-03T13:30:00Z'), sites), at('2026-12-03T13:00:00Z'));
  assert.equal(inventorySlot(at('2026-07-03T12:30:00Z'), sites), at('2026-07-03T12:00:00Z'));
  assert.equal(inventorySlot(at('2026-12-03T12:30:00Z'), [...sites,{site:'DE'},{site:'FR'}]), at('2026-12-03T12:00:00Z'));
  assert.equal(settlementSlot(at('2026-12-03T12:29:59Z')), at('2026-12-03T11:00:00Z'));
  assert.equal(settlementSlot(at('2026-12-03T12:30:00Z')), at('2026-12-03T12:00:00Z'));
  assert.equal(mskuSlot(at('2026-12-03T18:30:00Z')), at('2026-12-03T18:00:00Z'));
});

test('保留上次成功快照，每十分钟重试，服务重启后恢复且成功批次只发布一次', async () => {
  const slot = at('2026-12-03T13:00:00Z');
  let now = slot + refreshDelay - 1;
  let snapshot = {inventory:[1]}, retries = {}, calls = 0;
  const create = () => createWarehouseRefresh({
    tasks:{inventory:{slot:() => slot, collect:async () => {
      if (++calls <= 3) throw Error('bad page');
      return {inventory:[2]};
    }}},
    now:() => now, read:async () => snapshot, publish:async value => {snapshot = value;},
    readRetries:async () => structuredClone(retries), saveRetries:async value => {retries = structuredClone(value);}
  });
  let worker = create();
  await worker.runDue();
  assert.equal(calls, 0);
  now++;
  await Promise.all([worker.runDue(), worker.runDue()]);
  assert.equal(calls, 1);
  assert.deepEqual(snapshot.inventory, [1]);
  assert.equal(retries.inventory.at, now + retryDelay);
  worker = create();
  now += retryDelay - 1;
  await worker.runDue();
  assert.equal(calls, 1);
  now++;
  await worker.runDue();
  assert.equal(calls, 2);
  assert.deepEqual(snapshot.inventory, [1]);
  now += retryDelay;
  await worker.runDue();
  assert.equal(retries.inventory.attempts, 3);
  now += retryDelay;
  await worker.runDue();
  assert.equal(calls, 4);
  assert.deepEqual(snapshot.inventory, [2]);
  assert.equal(Object.keys(retries).length, 0);
  await create().runDue();
  assert.equal(calls, 4);
});

test('一个来源失败时其他来源仍可更新', async () => {
  let snapshot = {}, retries = {};
  const worker = createWarehouseRefresh({
    tasks:{
      orders:{slot:async () => {throw Error('共享文件读取中断');}},
      ledger:{slot:() => 0, collect:async () => ({bills:[5]})}
    },
    now:() => refreshDelay, read:async () => snapshot, publish:async value => {snapshot = value;},
    readRetries:async () => retries, saveRetries:async value => {retries = value;}
  });
  await worker.runDue();
  assert.deepEqual(snapshot.bills, [5]);
  assert.equal((await worker.status()).orders.retry.at, refreshDelay + retryDelay);
});
