import {normalizeAsin, validAsin, validSid, validSku} from '../product-scope.mjs';
import {trackerDocuments} from './tracker-documents.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const canonical = value => JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item);
const cacheKey = (provider, operation, args) =>
  createHash('sha256').update(canonical([provider, operation, args])).digest('hex');

export function openSharedData(directory, {demo = false, now = Date.now} = {}) {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const db = new DatabaseSync(join(directory, demo ? 'shared-data-demo.sqlite' : 'shared-data.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS snapshots(name TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_facts(
      kind TEXT NOT NULL, ordinal INTEGER NOT NULL, sid TEXT NOT NULL, sku TEXT NOT NULL, asin TEXT NOT NULL,
      link_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,ordinal)
    );
    CREATE INDEX IF NOT EXISTS workspace_sku ON workspace_facts(kind,sid,sku,asin);
    CREATE INDEX IF NOT EXISTS workspace_asin ON workspace_facts(kind,sid,asin);
    CREATE INDEX IF NOT EXISTS workspace_product_asin ON workspace_facts(asin,kind,sid,sku);
    CREATE INDEX IF NOT EXISTS workspace_product_sku ON workspace_facts(sku,kind,sid,asin);
    CREATE INDEX IF NOT EXISTS workspace_link ON workspace_facts(kind,link_id);
    CREATE TABLE IF NOT EXISTS source_cache(
      key TEXT PRIMARY KEY, expires INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS source_cache_expiry ON source_cache(expires);
    CREATE TABLE IF NOT EXISTS source_usage(
      provider TEXT NOT NULL, operation TEXT NOT NULL, outcome TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(provider,operation,outcome)
    );
  `);
  const snapshot = db.prepare('SELECT payload FROM snapshots WHERE name=?');
  const save = db.prepare('INSERT OR REPLACE INTO snapshots VALUES (?,?)');
  const add = db.prepare('INSERT INTO workspace_facts VALUES (?,?,?,?,?,?,?)');
  const list = db.prepare('SELECT payload FROM workspace_facts WHERE kind=? ORDER BY ordinal');
  const bySku = db.prepare('SELECT payload FROM workspace_facts WHERE kind=? AND sid=? AND sku=? ORDER BY ordinal');
  const byAsin = db.prepare('SELECT payload FROM workspace_facts WHERE kind=? AND sid=? AND asin=? ORDER BY ordinal');
  const findProducts = db.prepare(`
    WITH candidates AS (
      SELECT kind, ordinal, sid, sku, asin FROM workspace_facts
      WHERE sku=? AND kind IN ('products','rows') AND (?='' OR sid=?)
      UNION
      SELECT kind, ordinal, sid, sku, asin FROM workspace_facts
      WHERE asin=? AND kind IN ('products','rows') AND (?='' OR sid=?)
    ), distinct_products AS (
      SELECT *, ROW_NUMBER() OVER(PARTITION BY sid,sku,asin ORDER BY kind,ordinal) AS preference
      FROM candidates
      WHERE length(asin)=10 AND asin NOT GLOB '*[^A-Z0-9]*' AND sku<>'' AND sid<>''
    )
    SELECT w.payload FROM distinct_products p JOIN workspace_facts w USING(kind,ordinal)
    WHERE p.preference=1 ORDER BY p.sid,p.asin,p.sku LIMIT 51`);
  const siblingSku = db.prepare(`
    SELECT 1 FROM workspace_facts WHERE kind IN ('products','rows') AND sid=? AND asin=? AND sku<>'' AND sku<>? LIMIT 1`);
  const resolveProducts = db.prepare(`
    SELECT payload,asin FROM workspace_facts
    WHERE kind IN ('products','rows') AND sid=? AND sku=? AND asin<>'' ORDER BY kind,ordinal`);
  const byLink = db.prepare("SELECT ordinal,payload FROM workspace_facts WHERE kind='performance' AND link_id=?");
  const find = db.prepare('SELECT payload FROM source_cache WHERE key=? AND expires>?');
  const put = db.prepare('INSERT OR REPLACE INTO source_cache VALUES (?,?,?)');
  const prune = db.prepare('DELETE FROM source_cache WHERE expires<=?');
  const record = db.prepare(`INSERT INTO source_usage VALUES (?,?,?,1)
    ON CONFLICT(provider,operation,outcome) DO UPDATE SET count=count+1`);
  const pending = new Map();
  const refresh = new AsyncLocalStorage();
  let lastPrune = -Infinity;
  let closed = false;
  const keys = ['products', 'rows', 'performance'];
  const parse = row => JSON.parse(row.payload);

  function get(name) {
    const row = snapshot.get(name);
    return row ? parse(row) : null;
  }
  function saveWorkspace(master) {
    const {products, rows, performance, ...meta} = master;
    const fields = {products, rows, performance};
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM workspace_facts');
      for (const kind of keys) {
        fields[kind]?.forEach((item, ordinal) => {
          const {sid, sku, asin, linkId} = item ?? {};
          add.run(kind, ordinal, String(sid ?? ''), String(sku ?? ''), normalizeAsin(asin), String(linkId ?? ''), JSON.stringify(item));
        });
      }
      save.run('workspace', JSON.stringify({meta, kinds: keys.filter(key => Array.isArray(fields[key]))}));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function workspace() {
    const saved = get('workspace');
    if (!saved) return null;
    for (const kind of saved.kinds) saved.meta[kind] = list.all(kind).map(parse);
    return saved.meta;
  }
  function product({sid, sku, asin, byAsin: useAsin}) {
    const facts = kind => (useAsin ? byAsin.all(kind, sid, asin) : bySku.all(kind, sid, sku))
      .map(parse).filter(row => !asin || row.asin === asin);
    const products = facts('products');
    const rows = facts('rows');
    const performance = [...new Set(products.map(row => String(row.id)))]
      .flatMap(id => byLink.all(id)).sort((a, b) => a.ordinal - b.ordinal).map(parse);
    return {products, rows, performance};
  }
  function searchProducts(query, sid = '') {
    const asin = normalizeAsin(query);
    const items = findProducts.all(query,sid,sid,validAsin(asin)?asin:null,sid,sid)
      .map(parse).filter(row => validSid(String(row.sid)) && validSku(row.sku));
    return {items:items.slice(0,50), more:items.length>50};
  }
  function resolveProduct({sid, sku, asin}) {
    const candidates = resolveProducts.all(sid,sku);
    const match = candidates.find(row => row.asin === asin);
    if (!match) return null;
    return {...parse(match), sid, sku, asin, skuUnique:candidates.every(row => row.asin === asin), asinUnique:!siblingSku.get(sid,asin,sku)};
  }
  function peek(provider, operation, args) {
    const row = find.get(cacheKey(provider, operation, args), now());
    return row ? parse(row) : undefined;
  }
  async function read(provider, operation, args, ttl, load, {valid = value => value != null, force = false} = {}) {
    const key = cacheKey(provider, operation, args);
    if (pending.has(key)) {
      record.run(provider, operation, 'joined');
      return structuredClone(await pending.get(key));
    }
    const row = !force && !refresh.getStore() && find.get(key, now());
    if (row) {
      record.run(provider, operation, 'hit');
      return parse(row);
    }
    const task = Promise.resolve().then(async () => {
      record.run(provider, operation, 'upstream');
      try {
        const value = await load();
        if (!closed && valid(value)) {
          const time = now();
          if (time - lastPrune >= 3600000) {
            prune.run(time);
            lastPrune = time;
          }
          put.run(key, time + ttl, JSON.stringify(value));
        }
        return value;
      } catch (error) {
        if (!closed) record.run(provider, operation, 'error');
        throw error;
      }
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return structuredClone(await task);
  }
  return {
    tracker: trackerDocuments(db),
    get, save(name, value) { save.run(name, JSON.stringify(value)); }, saveWorkspace, workspace, product, searchProducts, resolveProduct, peek, read,
    remember(provider, operation, args, ttl, value) { put.run(cacheKey(provider,operation,args),now()+ttl,JSON.stringify(value)); },
    note: (provider, operation, outcome) => record.run(provider, operation, outcome),
    refresh: load => refresh.run(true,load), refreshing: () => Boolean(refresh.getStore()),
    close() { closed = true; db.close(); }
  };
}
