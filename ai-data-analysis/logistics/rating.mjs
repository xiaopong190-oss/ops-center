// Carrier rating query backed by the shared computeCarrierRatings() in domain.mjs.

import { computeCarrierRatings, evaluateArrival, toLocalCalendarDay } from './domain.mjs';

export function queryCarrierRatings(store, { periodFrom = null, periodTo = null, now = new Date().toISOString() } = {}) {
  const cfg = store.getConfig();
  const tz = cfg.settlementTimezone || 'Asia/Shanghai';

  const end = toLocalCalendarDay(now, tz);
  if (!end) throw Error('评级统计日期无效');
  const [year, month, day] = end.split('-').map(Number);
  const startDate = new Date(Date.UTC(year, month - 4, 1));
  const monthEnd = new Date(Date.UTC(year, month - 3, 0)).getUTCDate();
  startDate.setUTCDate(Math.min(day, monthEnd));
  const start = startDate.toISOString().slice(0, 10);
  const carriers = store.listCarriers();
  const byId = new Map(carriers.map(c => [c.id, c]));
  const nameKey = name => String(name || '').trim().replace(/\s+/g,' ').toLowerCase();
  const byName = new Map(carriers.map(c => [nameKey(c.name), c]));
  const archived = new Set(store.db.prepare('SELECT id FROM carriers WHERE archived = 1').all().map(c => c.id));

  const rows = store.db.prepare(`
    SELECT
      s.sid, s.fba_shipment_id, s.created_day, s.dest_timezone, s.route_lane AS s_lane, s.service_level AS s_service,
      s.promised_start, s.promised_end, s.signed_at, s.first_received_at, s.putaway_at,
      s.actual_delivered_at, s.actual_event_source,
      l.id AS leg_id,
      COALESCE(b.carrier_id, l.carrier_id) AS carrier_id,
      COALESCE(b.carrier_name, l.carrier_name) AS carrier_name,
      l.route_lane AS l_lane, l.service_level AS l_service,
      l.weight_formatted, l.weight_unit,
      p.currency AS p_currency, p.effective_amount AS p_effective_amount
    FROM shipments s
    JOIN shipment_legs l ON l.sid = s.sid AND l.fba_shipment_id = s.fba_shipment_id
    LEFT JOIN leg_carrier_bindings b ON b.leg_id = l.id
    LEFT JOIN leg_pricing p ON p.leg_id = l.id
  `).all();

  // Verified liable defect shipments (deduplicated by sid:fba_shipment_id, excluding reversed-out fees)
  const defectRows = store.db.prepare(`
    SELECT a.sid, a.fba_shipment_id, a.carrier_id,
      SUM(CAST(a.allocated_minor AS INTEGER)) AS net_minor
    FROM defect_fee_allocations a
    JOIN defect_fees f ON f.id = a.fee_id
    WHERE f.status IN ('verified', 'reversed')
    GROUP BY a.sid, a.fba_shipment_id, a.carrier_id
  `).all();

  const liableSet = new Set();
  for (const d of defectRows) {
    if (Number(d.net_minor) > 0) {
      liableSet.add(`${d.sid}:${d.fba_shipment_id}:${d.carrier_id || ''}`);
    }
  }

  const records = [];
  for (const r of rows) {
    const refDay = r.created_day || toLocalCalendarDay(r.actual_delivered_at, tz) || r.promised_end;
    if (!refDay || refDay < start || refDay > end) continue;
    const month = refDay.slice(0, 7);
    if ((periodFrom && month < periodFrom) || (periodTo && month > periodTo)) continue;
    if (archived.has(r.carrier_id)) continue;
    const carrier = byId.get(r.carrier_id) || byName.get(nameKey(r.carrier_name));
    if (!carrier) continue;

    const arrival = evaluateArrival({
      promisedStart: r.promised_start,
      promisedEnd: r.promised_end,
      destTimezone: r.dest_timezone,
      signedAt: r.signed_at,
      firstReceivedAt: r.first_received_at,
      putawayAt: r.putaway_at,
      actualDeliveredAt: r.actual_delivered_at,
      actualEventSource: r.actual_event_source,
      now
    });

    const shipmentKey = `${r.sid}:${r.fba_shipment_id}`;
    records.push({
      shipmentKey,
      carrierId: carrier.id,
      carrierName: carrier.name,
      routeLane: r.l_lane || r.s_lane,
      serviceLevel: r.l_service || r.s_service,
      weightUnit: r.weight_unit || 'UNKNOWN_UNIT',
      currency: r.p_currency || 'UNKNOWN_CUR',
      arrivalStatus: arrival.status,
      weightNum: r.weight_formatted != null ? Number(r.weight_formatted) : 0,
      effectiveFreightNum: r.p_effective_amount != null ? Number(r.p_effective_amount) : null,
      hasVerifiedLiableDefect: liableSet.has(`${shipmentKey}:${carrier.id}`) ||
        (r.carrier_id !== 'UNASSIGNED' && liableSet.has(`${shipmentKey}:${r.carrier_id}`))
    });
  }

  const samplePeriod = `${start} 至 ${end}` + (periodFrom || periodTo
    ? `（月份筛选 ${periodFrom || start.slice(0,7)} 至 ${periodTo || end.slice(0,7)}）` : '');

  return {
    config: {
      ratingWeights: cfg.ratingWeights,
      minSampleSize: cfg.minSampleSize,
      gradeThresholds: cfg.gradeThresholds
    },
    samplePeriod,
    ratings: computeCarrierRatings(records, cfg, samplePeriod)
  };
}

