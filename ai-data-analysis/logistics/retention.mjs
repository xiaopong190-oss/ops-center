export function retentionWindow(now = Date.now()) {
  const end = new Date(Number(now) + 8 * 3600000).toISOString().slice(0, 10);
  const [year, month, day] = end.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 7, 1));
  const lastDay = new Date(Date.UTC(year, month - 6, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, lastDay));
  return {start: start.toISOString().slice(0, 10), end};
}

export function shipmentCreatedDay(row) {
  const value = row.gmt_create || row.create_date || row.create_time;
  return /^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(value || '') ? value.slice(0,10) : null;
}

export function isCancelledShipment(status) {
  return ['CANCELLED','CANCELED'].includes(String(status || '').trim().toUpperCase());
}
