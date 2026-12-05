export const LOGISTICS_DAY_MS = 24 * 60 * 60_000;

// Claim each automatic read before contacting Lingxing, including across service restarts.
export function claimDailyRead(store, key, now = Date.now(), previousKey = null) {
  return store.transaction(() => {
    const cursor = store.getCursor('all', 'daily:' + key);
    const previous = cursor ? Number(cursor.last_source_updated_at)
      : Date.parse(previousKey && store.getCursor('all', previousKey)?.updated_at);
    if (Number.isFinite(previous) && now < previous + LOGISTICS_DAY_MS) return false;
    store.saveCursor('all', 'daily:' + key, {lastOffset:0, lastSourceUpdatedAt:String(now)});
    return true;
  });
}

export function startDailyReads({store, busy, configured, jobs, status, stopping}) {
  let running;
  async function check() {
    for (const [key, previousKey, errorKey, collect] of jobs) {
      if (stopping.value || busy() || !configured()) break;
      if (!claimDailyRead(store,key,Date.now(),previousKey)) continue;
      try {
        await collect();
        if (stopping.value) break;
        status[errorKey] = null;
        if (key === 'shipments') status.lastCheckedAt = store.getCursor('all',previousKey)?.updated_at ?? status.lastCheckedAt;
      } catch (error) {
        status[errorKey] = error.message;
      }
    }
  }
  function tick() {
    running ??= check().catch(error => {status.error = error.message;}).finally(() => {running = null;});
    return running;
  }
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
  return {status, tick, async stop(){stopping.value = true; clearInterval(timer); await running;}};
}
