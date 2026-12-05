import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {claimDailyRead, LOGISTICS_DAY_MS, startDailyReads} from './cadence.mjs';

test('automatic reads share a persistent 24-hour limit per source', () => {
  const directory = mkdtempSync(join(tmpdir(), 'logistics-cadence-'));
  let store = openLogisticsStore(directory);
  try {
    const now = Date.now();
    assert.equal(claimDailyRead(store,'shipments',now),true);
    assert.equal(claimDailyRead(store,'shipments',now),false);
    assert.equal(claimDailyRead(store,'fees',now),true);
    store.close();
    store = openLogisticsStore(directory);
    assert.equal(claimDailyRead(store,'shipments',now+LOGISTICS_DAY_MS-1),false);
    assert.equal(claimDailyRead(store,'shipments',now+LOGISTICS_DAY_MS),true);
    store.saveCursor('all','old-freight',{lastOffset:0,completed:true});
    assert.equal(claimDailyRead(store,'freight',Date.now(),'old-freight'),false);
  } finally {
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('并发触发、上游异常及忙碌期间共用同一更新额度', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'logistics-jobs-'));
  const store = openLogisticsStore(directory);
  let busy = true, reads = 0, fees = 0, release;
  const wait = new Promise(resolve => { release = resolve; });
  const status = {};
  const worker = startDailyReads({store,busy:() => busy,configured:() => true,status,stopping:{value:false},
    jobs:[
      ['shipments',null,'error',async () => {reads++; await wait; throw Error('模拟上游失败');}],
      ['fees',null,'feeError',async () => {fees++;}]
    ]});
  try {
    await worker.tick();
    assert.equal(reads,0);
    busy = false;
    const first = worker.tick();
    assert.equal(worker.tick(),first);
    release();
    await first;
    await worker.tick();
    assert.equal(status.error,'模拟上游失败');
    assert.equal(fees,1);
    assert.equal(reads,1);
  } finally {
    release();
    await worker.stop();
    store.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
