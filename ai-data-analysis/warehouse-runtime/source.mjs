import {randomUUID} from 'node:crypto';
import {readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createWarehouseRefresh, inventorySlot, mskuSlot, refreshDelay, settlementSlot} from '../warehouse-refresh.mjs';
import {inventoryQuantity,lingxingAgeFields,removalFeeAmountCodes,storageVoucherTypes,voucherCategory} from '../warehouse-shared-tabs.mjs';
import {recentWarehouseMonths,shiftMonth,addDays} from '../warehouse-model.mjs';

export const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const businessDay = time => new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Los_Angeles'}).format(time);
const previousMonth = day => new Date(Date.parse(day.slice(0, 7) + '-01') - 86_400_000).toISOString().slice(0, 7);
const pick = (row, fields) => Object.fromEntries(fields.map(field => [field, row[field] ?? null]));

export async function atomicJson(path, value) {
  const temporary = path+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value), {flag:'wx', mode:0o600});
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

function validDate(value) {
  const parsed=Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,10)===value;
}

export async function pages(client, tool, params, length, extract) {
  const rows = [];
  let total;
  do {
    const page = extract(await client.business(tool, {...params, offset:rows.length, length}));
    const batch = page?.list ?? page?.records;
    const size = Number(page?.total ?? NaN);
    if (!Array.isArray(batch) || !Number.isSafeInteger(size) || size < 0 || (total != null && size !== total)) {
      throw Error(tool + ' 分页总数不一致');
    }
    total = size;
    rows.push(...batch);
    if (!batch.length && rows.length < total) throw Error(tool + ' 分页结果缺失');
  } while (rows.length < total);
  if (rows.length !== total) throw Error(tool + ' 分页超出总数');
  return rows;
}

export async function inventory(client, snapshot, _slot, _checkpoint, now=Date.now) {
  const shops = await client.shops();
  const ids = new Set(shops.map(({sid}) => String(sid)));
  if (!ids.size || snapshot.shops.some(({sid}) => !ids.has(String(sid)))) throw Error('领星店铺覆盖不足');
  const stock = await pages(client, 'get_fba_stock_list', {
    is_parant_asin_merge:'0', is_hide_zero_stock:'0', query_fba_storage_quantity_list:true
  }, 500, response => response);
  if (!stock.length && snapshot.inventory.length) throw Error('库存源表意外为空');
  const unique = new Set();
  const fields = [
    'unique_id', 'sid', 'group_by_sid', 'seller_name', 'seller_sku', 'fnsku', 'asin', 'product_name',
    'afn_fulfillable_quantity', 'afn_reserved_quantity', 'afn_unsellable_quantity',
    'afn_inbound_shipped_quantity', ...lingxingAgeFields
  ];
  const rows = stock.map(row => {
    const id = String(row.unique_id ?? '');
    if (!id || unique.has(id)) throw Error('库存分页记录缺失或重复');
    if (!ids.has(String(row.sid))) throw Error('库存所属店铺无法核对');
    const quantityFields=fields.slice(fields.indexOf('afn_fulfillable_quantity'));
    if (quantityFields.some(field => row[field]!=null && row[field]!=='' && inventoryQuantity(row[field])==null)) {
      throw Error('领星库存数量格式异常');
    }
    unique.add(id);
    return pick(row, fields);
  });
  if (rows.length && (!rows.some(row=>inventoryQuantity(row.afn_fulfillable_quantity)!=null) ||
      !rows.some(row=>lingxingAgeFields.some(field=>inventoryQuantity(row[field])!=null)))) {
    throw Error('领星返回的库存缺少库龄字段');
  }
  const retrieved = new Date(now()).toISOString();
  return {cut:businessDay(Date.parse(retrieved)), retrieved, inventory:rows,
    shops:shops.map(shop => pick(shop, ['sid','name','site','currency']))};
}

const ledgerId = row => JSON.stringify([String(row.sid), String(row.id)]);
async function readSettlementRows(client, {startDate,endDate,...filters}, match) {
  const batch = await pages(client, 'settlement_sc_transaction_list', {
    startDate,endDate,currencyCode:'',...filters
  }, 200, response=>response?.data);
  const seen = new Set();
  return batch.map(row=>{
    const id=ledgerId(row), posted=row.postedDateLocale?.slice(0,10);
    if (!row.id || !row.sid || seen.has(id) || !match(row) ||
        !/^[A-Z]{3}$/.test(row.currencyCode) || !/^[+-]?\d+(\.\d{1,2})?$/.test(String(row.currencyAmount)) ||
        !validDate(posted) || posted<startDate || posted>endDate) throw Error('结算流水未通过核对');
    seen.add(id);
    return pick(row,['postedDateLocale','sid','storeName','countryCode','type','eventType','currencyAmount',
      'currencyCode','processingStatus','settlementId','id','sellerSku','fnsku','amazonOrderId','localSku']);
  });
}

export async function settlement(client, snapshot, slot, checkpoint, now=Date.now) {
  const cut = businessDay(slot + refreshDelay);
  const period = cut.slice(0, 7);
  const lastMonth = previousMonth(cut);
  const counts = new Map(snapshot.counts.map(entry => [entry.period, entry]));
  const recent = [{period, end:cut}];
  if (snapshot.ledgerCut !== cut) {
    recent.unshift({period:lastMonth, end:new Date(Date.parse(period + '-01') - 86_400_000).toISOString().slice(0, 10)});
  }
  if (!counts.size) {
    const archivedMonth=previousMonth(lastMonth+'-01');
    recent.unshift({period:archivedMonth,end:new Date(Date.parse(lastMonth+'-01')-86_400_000).toISOString().slice(0,10)});
  }
  const bills = new Map(snapshot.bills.map(row => [ledgerId(row), row]));
  for (const entry of recent) {
    const startDate = entry.period + '-01';
    const rows = await checkpoint(entry.period, () => readSettlementRows(client, {
      startDate,endDate:entry.end,type:[...storageVoucherTypes].join(',')
    },row=>storageVoucherTypes.has(row.type)));
    for (const [id,row] of bills) {
      const posted=row.postedDateLocale.slice(0,10);
      if (posted>=startDate && posted<=entry.end) bills.delete(id);
    }
    for (const row of rows) bills.set(ledgerId(row), row);
    counts.set(entry.period, {...entry, count:0});
  }
  const totals = new Map();
  for (const row of bills.values()) {
    const month = row.postedDateLocale.slice(0, 7);
    totals.set(month, (totals.get(month) ?? 0) + 1);
  }
  return {ledgerCut:cut, ledgerRetrieved:new Date(now()).toISOString(), bills:[...bills.values()],
    counts:[...counts.values()].sort((a,b) => a.period.localeCompare(b.period)).map(entry => ({
      ...entry, count:totals.get(entry.period) ?? 0
    }))};
}

export async function inventoryVouchers(client, snapshot, slot, checkpoint) {
  const cut=businessDay(slot+refreshDelay);
  const months=recentWarehouseMonths(cut);
  const catalog=await checkpoint('types',async()=>{
    const result=await client.business('settlement_sc_transaction_types',{});
    if (!Array.isArray(result?.data?.type) || !result.data.type.length) throw Error('结算费用类型未通过核对');
    return result.data;
  });
  const advertised=[...new Set(catalog.type)].sort();
  const extra=advertised.filter(code=>{
    const category=voucherCategory(code);
    return category&&!storageVoucherTypes.has(category);
  });
  const checkpoints=[];
  if (extra.length) {
    checkpoints.push({type:extra.join(','),includes:row=>extra.includes(row.type)});
  }
  const removalCodes=advertised.filter(code=>removalFeeAmountCodes.has(code));
  const eventMap=['RemovalShipment','RemovalShipmentAdjustment']
    .filter(event=>typeof catalog.eventType?.[event]==='string')
    .map(event=>[event,catalog.eventType[event]]);
  if (removalCodes.length&&eventMap.length) {
    const events=new Set(eventMap.flat());
    checkpoints.push({type:removalCodes.join(','),eventType:eventMap.map(([,value])=>value).join(','),
      includes:row=>removalCodes.includes(row.type)&&events.has(row.eventType)&&Boolean(voucherCategory(row.type,row.eventType))});
  }
  const queryKey=JSON.stringify(checkpoints.map(({type,eventType})=>[type,eventType]));
  const coveredTypes=[...new Set([...extra.map(code=>voucherCategory(code)),
    ...(removalCodes.length&&eventMap.length?['FBALiquidationFee']:[])])];
  const eligibleMonths=new Set(months);
  const voucherCoverage=Object.fromEntries(Object.entries(snapshot.voucherCoverage??{}).filter(([month])=>eligibleMonths.has(month)));
  const existing=(snapshot.voucherBills??[]).filter(row=>eligibleMonths.has(row.postedDateLocale.slice(0,7)));
  const bills=new Map(existing.map(row=>[ledgerId(row),row]));
  for (const [index,month] of months.entries()) {
    const startDate=month+'-01';
    const endDate=index===0?cut:addDays(shiftMonth(month,1)+'-01',-1);
    const saved=voucherCoverage[month];
    if (index>1&&saved?.through===endDate&&saved.queryKey===queryKey) continue;

    const rows=[];
    for (const [group,{includes,...filters}] of checkpoints.entries()) {
      rows.push(...await checkpoint(month+':'+group,()=>readSettlementRows(client,{startDate,endDate,...filters},includes)));
    }
    for (const [id,row] of bills) {
      const posted=row.postedDateLocale.slice(0,10);
      if (posted>=startDate&&posted<=endDate&&checkpoints.some(({includes})=>includes(row))) bills.delete(id);
    }
    for (const row of rows) {
      const id=ledgerId(row);
      if (bills.has(id)) throw Error('扩展凭证出现重复流水');
      bills.set(id,row);
    }
    voucherCoverage[month]={through:endDate,types:coveredTypes,queryKey};
  }
  return {voucherBills:[...bills.values()],voucherCoverage};
}

export async function mskuReports(client, snapshot, slot, checkpoint) {
  const day = businessDay(slot + refreshDelay);
  const period = previousMonth(day);
  const end = new Date(Date.parse(day.slice(0, 7) + '-01') - 86_400_000).toISOString().slice(0, 10);
  const reports = [];
  if (!snapshot.shops.length) throw Error('等待领星店铺清单');
  for (const {sid} of snapshot.shops) {
    const former = snapshot.msku?.[period]?.find(([id]) => id === String(sid))?.[1];
    const rows = await checkpoint(sid, () => pages(client, 'finance_page_list_msku', {
      sids:[String(sid)], start_date:period+'-01', end_date:end,
      purchase_status:'0', stock_fee_config:'0', summary_field:'msku'
    }, 500, response => response?.data).then(batch => {
      if (batch.some(row => !Array.isArray(row.price_list))) throw Error('MSKU 报表商品归属字段缺失');
      if (former?.length && !batch.length) throw Error('最近完整月的 MSKU 数据意外为空');
      return batch.map(row => ({...pick(row,['currency_code','fba_storage_fee','long_term_storage_fee','gross_profit']),
        price_list:row.price_list.map(item => pick(item, ['sid','seller_sku','asin']))}));
    }));
    reports.push([String(sid), rows]);
  }
  return {msku:{...snapshot.msku, [period]:reports}};
}

function withLingxing(collect,openBusiness,now) {
  let checkpointSlot, pieces = new Map();
  return async ({snapshot, slot}) => {
    if (checkpointSlot !== slot) {
      checkpointSlot = slot;
      pieces = new Map();
    }
    const checkpoint = async (key, load) => {
      if (!pieces.has(key)) pieces.set(key, await load());
      return pieces.get(key);
    };
    const client = await openBusiness();
    try {
      return await collect(client, snapshot, slot, checkpoint, now);
    } finally {
      await Promise.resolve(client.close?.()).catch(() => {});
    }
  };
}

export function validateOrderSnapshot(orderSource, prior) {
  const {from,to,rows,warehouse}=orderSource;
  if (!validDate(from) || !validDate(to) || from>to || !Array.isArray(rows) || prior?.to>to ||
      rows.some(row=>!row?.orderId || row.sid==null || !row.sku ||
        !validDate(String(row.date).slice(0,10)) || String(row.date).slice(0,10)<from ||
        String(row.date).slice(0,10)>to || inventoryQuantity(row.quantity)==null)) {
    throw Error('共享订单快照未通过核对');
  }
  if (!rows.length && !orderSource.orderSyncedAt) throw Error('空订单快照缺少来源时间');
  return {from,to,rows,returnEvents:Array.isArray(warehouse?.returnEvents)?warehouse.returnEvents:null,
    returnCoverage:warehouse?.returnCoverage??null};
}

export function createWarehouseDataSource({directory,loadOrders,openBusiness,now=Date.now}) {
  const snapshotPath=join(directory,'annual-details.json'), retries=join(directory,'refresh-retries.json');
  const empty={shops:[],inventory:[],counts:[],bills:[]};
  let orderSource;
  let snapshotVersion, snapshot;
  async function readSnapshot() {
    const info = await stat(snapshotPath).catch(error=>{
      if(error.code!=='ENOENT')throw error;
    });
    if(!info)return empty;
    const version = info.mtimeMs + ':' + info.size;
    if (snapshotVersion !== version) {
      snapshot = await readJson(snapshotPath);
      snapshotVersion = version;
    }
    return snapshot;
  }
  const sourceTasks=openBusiness?{
    inventory:{slot:(time,snapshot) => inventorySlot(time,snapshot.shops),baseline:snapshot=>snapshot.retrieved,
      collect:withLingxing(inventory,openBusiness,now)},
    ledger:{slot:settlementSlot,collect:withLingxing(settlement,openBusiness,now)},
    vouchers:{slot:settlementSlot,collect:withLingxing(inventoryVouchers,openBusiness,now)},
    msku:{slot:mskuSlot,collect:withLingxing(mskuReports,openBusiness,now)}
  }:{};
  const runner=createWarehouseRefresh({
    tasks:{
      ...sourceTasks,
      orders:{
        async slot() {
          orderSource=await loadOrders();
          return Date.parse(orderSource?.orderSyncedAt??'');
        },
        async collect({slot,snapshot}) {
          return {orders:{...validateOrderSnapshot(orderSource,snapshot.orders),slot}};
        }
      }
    },
    read:readSnapshot,
    publish:value => atomicJson(snapshotPath, value),
    readRetries:() => readJson(retries).catch(error => {
      if (error.code === 'ENOENT') return {};
      throw error;
    }),
    saveRetries:value => atomicJson(retries, value),
    now,
    reportFailure:id => console.error('仓库同步待重试，来源 %s', id)
  });
  return {...runner,readSnapshot};
}
