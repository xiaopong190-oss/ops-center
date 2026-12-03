import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLogisticsStore} from './store.mjs';
import {claimDailyRead, LOGISTICS_DAY_MS} from './cadence.mjs';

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
