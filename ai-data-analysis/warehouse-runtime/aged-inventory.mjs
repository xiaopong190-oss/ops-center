import {join} from 'node:path';
import {inventoryQuantity,lingxingAgeFields} from '../warehouse-shared-tabs.mjs';
import {readJson} from './source.mjs';

const ageFields = lingxingAgeFields.slice(2);
const key = (sid, asin) => JSON.stringify([String(sid), asin]);
const identifiedAsin = value => /^[A-Z0-9]{10}$/.test(value || '');
const quantity = inventoryQuantity;
const feeAmount = value => /^-?\d+(\.\d{1,2})?$/.test(String(value)) ? Math.round(-Number(value) * 100) : null;

export function buildAgedInventory(stock, reports, period) {
  const shops = new Map(stock.shops.map(shop => [String(shop.sid), shop]));
  const feeByAsin = new Map();
  let unresolvedFeeRows = 0;
  for (const [sid, rows] of reports) {
    for (const row of rows) {
      const listings = row.price_list.filter(item => String(item.sid) === sid);
      const asins = new Set(listings.map(item => item.asin));
      const skus = new Set(listings.map(item => item.seller_sku));
      const [asin] = asins;
      const [sku] = skus;
      if (asins.size !== 1 || !identifiedAsin(asin) || skus.size !== 1 || !sku || !/^[A-Z]{3}$/.test(row.currency_code)) {
        if (feeAmount(row.long_term_storage_fee) || feeAmount(row.fba_storage_fee)) unresolvedFeeRows++;
        continue;
      }
      const id = key(sid, asin);
      const fees = feeByAsin.get(id) || [];
      fees.push({
        sku, currency: row.currency_code,
        regular: feeAmount(row.fba_storage_fee),
        aged: feeAmount(row.long_term_storage_fee)
      });
      feeByAsin.set(id, fees);
    }
  }

  const agedByAsin = new Map();
  let unresolvedStockRows = 0;
  for (const row of stock.inventory) {
    const ages = ageFields.map(field => quantity(row[field]));
    if (!ages.some(count => count > 0)) continue;
    const sid = String(row.sid);
    if (!shops.has(sid) || !identifiedAsin(row.asin)) {
      unresolvedStockRows++;
      continue;
    }
    const id = key(sid, row.asin);
    const group = agedByAsin.get(id) || {
      sid, shop: shops.get(sid).name, asin: row.asin, items: []
    };
    const available = quantity(row.afn_fulfillable_quantity);
    const zeroOnHand = [available, quantity(row.afn_reserved_quantity), quantity(row.afn_unsellable_quantity)]
      .every(count => count === 0);
    group.items.push({
      name: row.product_name, sku: row.seller_sku, fnsku: row.fnsku,
      ages, agedQty: ages.reduce((sum, count) => sum + (count ?? 0), 0),
      available, zeroOnHand,
      shared: Boolean(row.group_by_sid && String(row.group_by_sid) !== sid)
    });
    agedByAsin.set(id, group);
  }

  const rows = Array.from(agedByAsin, ([id, group]) => {
    const fees = feeByAsin.get(id) || [];
    const byCurrency = Map.groupBy(fees, fee => fee.currency);
    const feeTotals = Array.from(byCurrency, ([currency, entries]) => {
      const sum = field => entries.every(entry => entry[field] != null)
        ? entries.reduce((total, entry) => total + entry[field], 0) : null;
      return {currency, regular: sum('regular'), aged: sum('aged')};
    });
    const ages = ageFields.map((_, index) => group.items.every(item => item.ages[index] != null)
      ? group.items.reduce((sum, item) => sum + item.ages[index], 0) : null);
    const agedQty = group.items.reduce((sum, item) => sum + item.agedQty, 0);
    return {...group, ages, agedQty, fees, feeTotals};
  }).sort((a, b) => b.agedQty - a.agedQty || a.asin.localeCompare(b.asin));
  return {retrieved: stock.retrieved, period, rows, unresolvedFeeRows, unresolvedStockRows};
}

export async function loadAgedInventory(directory, sourceStock = null) {
  const read = file => readJson(join(directory,file));
  const stock=sourceStock || await read('annual-details.json');
  const latest = Object.keys(stock.msku ?? {}).sort().at(-1);
  if (latest) return buildAgedInventory(stock, stock.msku[latest], latest);
  const month=await read('month-facts.json').catch(error=>{if(error.code!=='ENOENT')throw error});
  if (!month) return buildAgedInventory(stock,[],null);
  const reports = await Promise.all(stock.shops.map(async ({sid}) => [String(sid), await read('fees-' + sid + '.json')]));
  return buildAgedInventory(stock, reports, month.period);
}
