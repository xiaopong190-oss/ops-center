export const productRoutes = Object.freeze({
  'home.html': '经营首页',
  'tracker.html': '新品跟踪',
  'advertising.html': '广告投放',
  'Main.dc.html': '运营成本复核',
  'warehouse.html': '仓库经营分析',
  'finance.html': '财务分析',
  'logistics.html': '物流履约与对账',
});

export const productKeys = ['productSid', 'productAsin', 'productSku'];
export const validSid = value => typeof value === 'string' && /^\d{1,24}$/.test(value);
export const validAsin = value => typeof value === 'string' && /^[A-Z0-9]{10}$/.test(value);
export const validSku = value => typeof value === 'string' && value.length <= 200 &&
  Boolean(value.trim()) && !/[\u0000-\u001f\u007f]/.test(value);
export const normalizeAsin = value => String(value ?? '').trim().toUpperCase();

export function designatedTrackerLinks(items=[], products=[], shops) {
  const allowed=shops&&new Set(shops.map(shop=>String(shop.sid)));
  const catalog=Map.groupBy(products.filter(Boolean),row=>JSON.stringify([String(row.sid),normalizeAsin(row.asin)]));
  const links=new Map();
  for(const item of items){
    const sid=String(item?.sid??''),asin=normalizeAsin(item?.asin),sku=item?.sku;
    if(!validSid(sid)||!validAsin(asin)||!validSku(sku)||(allowed&&!allowed.has(sid)))continue;
    const candidates=sku===asin?catalog.get(JSON.stringify([sid,asin])):null;
    const matched=candidates?.map(row=>row.sku).filter(validSku);
    for(const [index,listing] of (matched?.length?[...new Set(matched)]:[sku]).entries()){
      const key=JSON.stringify([sid,asin,listing]);
      const id=matched?.length>1?`${item.id||'asin'}-${index+1}`:item.id;
      if(!links.has(key))links.set(key,{...item,sid,asin,sku:listing,id});
    }
  }
  return [...links.values()];
}

export function parseProductScope(params) {
  if (!productKeys.some(key => params.has(key))) return null;
  const [sid, inputAsin, sku] = productKeys.map(key => params.get(key));
  const asin = normalizeAsin(inputAsin);
  if (productKeys.some(key => params.getAll(key).length !== 1) ||
      !validSid(sid) || !validAsin(asin) || !validSku(sku)) {
    return {error: '商品链接不完整或无效，请重新选择商品。'};
  }
  return {sid, asin, sku};
}

export function writeProductScope(params, product) {
  if (product && !product.error) {
    params.set('productSid', product.sid);
    params.set('productAsin', product.asin);
    params.set('productSku', product.sku);
  }
  return params;
}

export function productUrl(page, product) {
  if (!Object.hasOwn(productRoutes, page)) throw new Error('未知的商品联查模块');
  const params = writeProductScope(new URLSearchParams(), product);
  const detail = page === 'Main.dc.html' && params.size ? '#order-lookup' : '';
  return '/system/' + (page === 'home.html' ? '' : page) + (params.size ? '?' + params : '') + detail;
}

export function productDrillUrl(page, {sid, asin, sku}) {
  sid=String(sid??'');
  asin=normalizeAsin(asin);
  if(!validSid(sid)||!validSku(sku))return '';
  if(validAsin(asin))return productUrl(page,{sid,asin,sku});
  return productUrl(page,null)+'?'+new URLSearchParams({findSku:sku,findSid:sid})+'#product-lookup';
}

export function matchesProduct(row, scope, {allowMissingAsin = false} = {}) {
  if (!scope || scope.error || String(row.sid ?? '') !== scope.sid || row.sku !== scope.sku) return false;
  const asin = normalizeAsin(row.asin);
  return asin === scope.asin || (!asin && allowMissingAsin && scope.skuUnique === true);
}

export function productOrderRegistry(registry, lines, scope) {
  if (!scope) return registry;
  const key = row => JSON.stringify([String(row.sid), row.orderId]);
  const matching = new Set(lines.filter(row => matchesProduct(row, scope)).map(key));
  return registry.filter(entry => matching.has(key(entry)) || entry.lines?.some(row =>
    matchesProduct({...row, sid: entry.sid}, scope)));
}

const warehouseCollections=['products','orders','inventorySnapshots','feeEntries','returnEvents','purchaseBatches'];

export function refineProductScope(scope, facts) {
  if(!facts||!scope?.skuUnique)return scope;
  const conflict=warehouseCollections.some(field=>facts[field]?.some(row=>
    String(row.sid)===scope.sid && row.sku===scope.sku && normalizeAsin(row.asin) && normalizeAsin(row.asin)!==scope.asin));
  return conflict?{...scope,skuUnique:false}:scope;
}

export function projectProductWarehouse(facts, scope) {
  if (!facts || !scope) return facts;
  scope=refineProductScope(scope,facts);
  const stores=facts.stores?.filter(row => String(row.sid) === scope.sid);
  const sites=new Set(stores?.map(row=>row.site));
  const scoped={...facts, stores, warehouses:facts.warehouses?.filter(row=>sites.has(row.site))};
  for(const key of warehouseCollections) {
    scoped[key]=facts[key]?.filter(row=>matchesProduct(row,scope,{allowMissingAsin:true}));
  }
  return scoped;
}

export function projectProductFinance(finance, scope) {
  if (!finance || !scope) return finance;
  const lines = scope.skuUnique ? finance.lines.filter(row => matchesProduct(row, scope, {allowMissingAsin: true})) : [];
  return {...finance, lines, months: [...new Set(lines.map(row => row.month))].sort(),
    shops: finance.shops?.filter(row => String(row.sid) === scope.sid)};
}


export function projectProductOrders(workspace, scope) {
  if (!scope) return workspace;
  const serviceRows = workspace.serviceOrderRows ?? [];
  const orders = productOrderRegistry(workspace.trackedOrders ?? [], serviceRows, scope);
  const keys = new Set(orders.map(row => String(row.sid) + ':' + row.orderId));
  return {
    ...workspace,
    shops: workspace.shops.filter(row => String(row.sid) === scope.sid),
    rows: workspace.rows?.filter(row => matchesProduct(row, scope)),
    trackedOrders: orders,
    serviceOrderRows: serviceRows.filter(row => keys.has(String(row.sid) + ':' + row.orderId)),
    fees: Object.fromEntries(Object.entries(workspace.fees ?? {}).filter(([key]) => keys.has(key))),
  };
}
