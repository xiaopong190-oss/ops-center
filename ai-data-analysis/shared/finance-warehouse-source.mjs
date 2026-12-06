import {readFile,writeFile,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

const month = date => String(date).slice(0,7);
const key = (...parts) => JSON.stringify(parts);
const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

export async function collectAfterSales(client, shops, from, to) {
  const stores = new Map(shops.map(shop => [String(shop.sid),shop.currency]));
  const events = new Map();
  for (let pageNo = 1; pageNo <= 500; pageNo++) {
    const response = await client.business('amazon_after_sales_order_list',{
      storeIds:[...stores.keys()].join(','), startDate:from, endDate:to, searchFieldTime:'1',
      afterType:'1,2', pageSize:100, pageNo
    });
    const page = response?.data;
    if (!Array.isArray(page?.data) || typeof page.isLast !== 'boolean') throw Error('领星售后分页格式异常');
    for (const order of page.data) {
      const sid = String(order.sid);
      if (!stores.has(sid) || !order.amazonOrderId || !Array.isArray(order.itemList)) throw Error('售后来源归属不完整');
      for (const item of order.itemList) {
        const date = item.afterTime?.slice(0,10);
        if (!date || date<from || date>to || !['退款','退货'].includes(item.afterType)) continue;
        const id = item.md5New || item.md5 || key(item.msku,item.afterType,item.afterTime,item.fid);
        const returnId = key(sid,order.amazonOrderId,id);
        const currency = item.currencyCode || stores.get(sid);
        const refund = item.afterType==='退款' && item.currencyCode ? number(String(item.refundAmount??'').trim().replace(/^[^0-9+.-]+/,'').replaceAll(',','')) : null;
        const event = {returnId,sid,orderId:order.amazonOrderId,sku:item.msku,asin:item.asin,currency,
          eventDate:date,eventKind:item.afterType,qty:item.afterType==='退货'?number(item.afterQuantity):0,
          refundAmount:refund==null?null:Math.abs(refund)};
        if (events.has(returnId) && JSON.stringify(events.get(returnId))!==JSON.stringify(event)) throw Error('领星售后流水重复且内容冲突');
        events.set(returnId,event);
      }
    }
    if (page.isLast) return {from,to,events:[...events.values()]};
    if (!page.data.length) throw Error('领星售后分页中断');
  }
  throw Error('领星售后超出分页上限');
}

async function optional(file) {
  try {return JSON.parse(await readFile(file,'utf8'));}
  catch (error) {if(error.code!=='ENOENT') throw error;}
}

// The warehouse's closed monthly order and fee books supersede the overlapping rolling extract.
export async function financeWarehouseSource(master, archiveDirectory, recentFile) {
  const [closed,annual,recent] = await Promise.all([
    optional(join(archiveDirectory,'month-facts.json')), optional(join(archiveDirectory,'annual-details.json')),optional(recentFile)
  ]);
  const period = closed?.period;
  const warehouse = master.warehouse || {};
  const fees = [...(closed?.feeEntries || []),...(warehouse.feeEntries || []).filter(f=>f.period!==period)];
  if (period) {
    for (const shop of master.shops) {
      const sid = String(shop.sid);
      const sheet = annual?.msku?.[period]?.find(([id])=>String(id)===sid)?.[1];
      // Detailed warehouse exports retain the fee components omitted by the condensed monthly cache.
      const report = await optional(join(archiveDirectory,'fees-'+sid+'.json')) || sheet || [];
      fees.push(...returnFees(sid,period,report));
    }
  }
  // Shop-level closed bills control the total. Only the difference from the MSKU
  // allocations enters the unallocated account, including negative adjustments.
  const posted = new Map(), allocated = new Map();
  for (const fee of fees) {
    const id=key(String(fee.sid),fee.period,fee.currency,fee.feeType);
    allocated.set(id,(allocated.get(id)||0)+fee.amount);
  }
  const bills=new Map((annual?.bills || []).map(b=>[key(String(b.sid),b.id),b]));
  for (const bill of bills.values()) {
    const type={FBAStorageFee:'regular_storage',FBALongTermStorageFee:'long_term_storage'}[bill.type];
    const amount=number(bill.currencyAmount), postedMonth=month(bill.postedDateLocale);
    if (!type || postedMonth!==period || bill.processingStatus!=='Closed' || amount==null) continue;
    const id=key(String(bill.sid),postedMonth,bill.currencyCode,type);
    const bucket=posted.get(id)||{total:0,ids:[]};
    bucket.total-=amount; bucket.ids.push(String(bill.id)); posted.set(id,bucket);
  }
  for (const [id,bucket] of posted) {
    const [sid,period,currency,feeType]=JSON.parse(id);
    const amount=Number((bucket.total-(allocated.get(id)||0)).toFixed(6));
    if (amount) fees.push({sid,period,currency,feeType,amount,sku:null,sourceDetailId:key('仓库已结算差额',id),
      settlementIds:bucket.ids,allocationBasis:'店铺已结算凭证减 MSKU 已归属金额 · '+bucket.ids.join(', ')});
  }
  fees.push(...(recent?.fees || []).filter(f=>f.period!==period && recent.to<=master.to));
  const rows = [...(closed?.rows || []),...(master.rows || []).filter(r=>month(r.date)!==period)];
  const events = [...(closed?.returnEvents || []),...(recent?.events || []).filter(e=>month(e.eventDate)!==period && e.eventDate<=master.to)];
  const covered = [];
  if (period) covered.push({from:period+'-01',to:new Date(Date.UTC(Number(period.slice(0,4)),Number(period.slice(5)),0)).toISOString().slice(0,10)});
  if (recent) covered.push({from:recent.from,to:recent.to < master.to ? recent.to : master.to});
  return {...master,from:[master.from,period && period+'-01'].filter(Boolean).sort()[0],rows,
    financeOrderCoverage:[...(period?[covered[0]]:[]),{from:master.from,to:master.to}],
    warehouse:{...warehouse,feeEntries:fees,returnEvents:events,financeAfterSalesCoverage:covered}};
}

function returnFees(sid,period,report) {
  const fees = [];
  for (const [index,item] of report.entries()) {
    const skus = new Set((item.price_list || []).filter(x=>String(x.sid)===sid).map(x=>x.seller_sku).filter(Boolean));
    const amount = number(item.shared_fba_transaction_customer_return_fee);
    if (amount==null || !item.currency_code) continue;
    const sku = skus.size===1 ? [...skus][0] : null;
    fees.push({sid,sku,period,currency:item.currency_code,feeType:'return_processing',amount:-amount,
      sourceDetailId:key('MSKU退货处理费',sid,period,sku,index),allocationBasis:'领星 MSKU shared_fba_transaction_customer_return_fee'});
  }
  return fees;
}

export async function refreshFinanceSources(client,shops,to,file) {
  const from = month(to)+'-01';
  const recent = await collectAfterSales(client,shops,from,to);
  const save = async data => {
    const temporary=file+'.'+randomUUID()+'.tmp';
    await writeFile(temporary,JSON.stringify(data),{mode:0o600});
    await rename(temporary,file);
  };
  const previous = await optional(file);
  await save({...recent,fees:previous?.from===from ? previous.fees : [],feesThrough:previous?.from===from ? previous.feesThrough : null});
  const fees = [];
  for(const shop of shops) {
    const sid=String(shop.sid), report=[];
    for(let offset=0;;) {
      const result=await client.business('finance_page_list_msku',{sids:[sid],start_date:from,end_date:to,
        purchase_status:'0',stock_fee_config:'0',summary_field:'msku',length:100,offset});
      const batch=result?.data?.list, total=Number(result?.data?.total);
      if(!Array.isArray(batch)||!Number.isSafeInteger(total)||total<0) throw Error('领星退货处理费分页异常');
      report.push(...batch);offset+=batch.length;
      if(offset>=total) break;
      if(!batch.length) throw Error('领星退货处理费分页中断');
    }
    fees.push(...returnFees(sid,month(to),report));
  }
  await save({...recent,fees,feesThrough:to});
  return {from,to,events:recent.events.length,feeRows:fees.length};
}
