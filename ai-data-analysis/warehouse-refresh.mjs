const minute = 60_000;
const hour = 60 * minute;
const delayMinutes = 30;
const retryMinutes = 10;
const inventoryUpstreamHours = [5, 13, 20];
const mskuUpstreamHour = 2;
const mskuTimeZone = 'Asia/Shanghai';
export const refreshDelay = delayMinutes * minute;
export const retryDelay = retryMinutes * minute;

const twoDigits = value => String(value).padStart(2,'0');
function localTime(hour, delay = 0) {
  const minutesFromMidnight = (hour * 60 + delay) % (24 * 60);
  return `${twoDigits(Math.floor(minutesFromMidnight / 60))}:${twoDigits(minutesFromMidnight % 60)}`;
}

export const warehouseRefreshPolicy = Object.freeze({
  delayMinutes,
  retryMinutes,
  inventoryLocalTimes: Object.freeze(inventoryUpstreamHours.map(hour=>localTime(hour,delayMinutes))),
  settlementMinute: delayMinutes % 60,
  mskuLocalTime: localTime(mskuUpstreamHour,delayMinutes),
  mskuTimeZone
});

const europe = {
  BE: 'Europe/Brussels', DE: 'Europe/Berlin', ES: 'Europe/Madrid', FR: 'Europe/Paris',
  IE: 'Europe/Dublin', IT: 'Europe/Rome', NL: 'Europe/Amsterdam', PL: 'Europe/Warsaw',
  SE: 'Europe/Stockholm', UK: 'Europe/London', GB: 'Europe/London'
};
const siteZones = {
  ...europe, US: 'America/Los_Angeles', CA: 'America/Los_Angeles', MX: 'America/Mexico_City',
  BR: 'America/Sao_Paulo', AU: 'Australia/Sydney', JP: 'Asia/Tokyo',
  IN: 'Asia/Kolkata', SG: 'Asia/Singapore', AE: 'Asia/Dubai', SA: 'Asia/Riyadh',
  TR: 'Europe/Istanbul', EG: 'Africa/Cairo'
};
const inventoryHours = new Set(inventoryUpstreamHours.map(hour=>localTime(hour)));
const clocks = new Map();

function clock(timestamp, zone) {
  if (!clocks.has(zone)) {
    clocks.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }));
  }
  return clocks.get(zone).format(timestamp);
}

function latestDailySlot(now, isUpstreamSlot) {
  const eligible = Math.floor((now - refreshDelay) / (15 * minute)) * 15 * minute;
  for (let time = eligible; time > eligible - 26 * hour; time -= 15 * minute) {
    if (isUpstreamSlot(time)) return time;
  }
  throw Error('无法确定领星的计划批次');
}

export function inventorySlot(now, shops) {
  const zones = new Set(shops.map(({site}) => siteZones[site] ?? 'America/Los_Angeles'));
  if (!zones.size) zones.add('America/Los_Angeles');
  return latestDailySlot(now, time => [...zones].some(zone => inventoryHours.has(clock(time, zone))));
}

export function settlementSlot(now) {
  // Lingxing publishes the frequency, without the minute. Use the hour as the planning reference.
  return Math.floor((now - refreshDelay) / hour) * hour;
}

export function mskuSlot(now) {
  // Lingxing describes an overnight recalculation. 02:00 China time is the planning reference.
  return latestDailySlot(now, time => clock(time, mskuTimeZone) === localTime(mskuUpstreamHour));
}

export function createWarehouseRefresh({tasks, read, publish, readRetries, saveRetries, now = Date.now, reportFailure}) {
  let dispatch, commitQueue=Promise.resolve();
  const active=new Map();

  function commit(operation) {
    const result=commitQueue.then(operation);
    commitQueue=result.catch(()=>{});
    return result;
  }

  async function status() {
    const snapshot = await read();
    const retries = await readRetries();
    return Object.fromEntries(Object.keys(tasks).map(id => {
      const last = snapshot.refresh?.[id];
      const retry = pendingRetry(retries[id], last) ? retries[id] : null;
      return [id, {last: last?.completedAt ?? null, plannedUpstreamAt: last?.slot ?? null, retry, running:active.has(id)}];
    }));
  }

  function pendingRetry(retry, last) {
    return retry && (retry.slot == null || retry.slot > (last?.slot ?? -1));
  }

  async function attempt(id,task,snapshot,retry) {
    const last=snapshot.refresh?.[id];
    const time=now();
    let slot=null;
    try {
      slot=await task.slot(time,snapshot);
      const due=Number.isFinite(slot) && slot>(last?.slot??-1) && time>=slot+refreshDelay &&
        (last || !task.baseline || !(Date.parse(task.baseline(snapshot))>=slot+refreshDelay));
      if (!due) return;
      const patch=await task.collect({snapshot,slot});
      const completedAt=new Date(now()).toISOString();
      await commit(async()=>{
        const latest=await read();
        await publish({...latest,...patch,refresh:{...latest.refresh,[id]:{slot,completedAt}}});
      });
    } catch (error) {
      await commit(async()=>{
        const retries=await readRetries();
        retries[id]={slot,at:now()+retryDelay,attempts:(retry?.attempts??0)+1};
        await saveRetries(retries);
      });
      reportFailure?.(id,error);
      return;
    }
    if (retry && (Number.isFinite(slot) || retry.slot==null)) {
      await commit(async()=>{
        const retries=await readRetries();
        delete retries[id];
        await saveRetries(retries);
      });
    }
  }

  async function schedule() {
    const [snapshot,retries]=await Promise.all([read(),readRetries()]);
    for(const [id,task] of Object.entries(tasks)){
      if(active.has(id))continue;
      const retry=pendingRetry(retries[id],snapshot.refresh?.[id])?retries[id]:null;
      if(retry && now()<retry.at)continue;
      active.set(id,attempt(id,task,snapshot,retry).finally(()=>active.delete(id)));
    }
    return [...active.values()];
  }

  return {
    status,
    runDue() {
      dispatch??=schedule().finally(()=>{dispatch=null;});
      return dispatch.then(batch=>Promise.all(batch));
    }
  };
}
