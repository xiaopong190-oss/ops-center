import {summarizeVoucherFees,voucherAmount,voucherLabels} from '../warehouse-shared-tabs.mjs';
import {shiftMonth,VALID_ORDER_EXCLUDE_STATUSES} from '../warehouse-model.mjs';

const money=value=>value==null?null:Math.round(value*100)/100;
const key=(...parts)=>JSON.stringify(parts);
const skuOf=row=>String(row.sku??row.seller_sku??'');
const ownerLabel='未匹配运营';

export function monthlyWarehouseDetail(snapshot,month,sid,currency='') {
  const {workspace,annual,legacy}=snapshot;
  const shop=annual.shops.find(row=>String(row.sid)===sid);
  const monthEnd=shiftMonth(month,1)+'-01';
  const lastDay=new Date(Date.parse(monthEnd)-86400000).toISOString().slice(0,10);
  const allOrders=legacy?.period===month&&String(legacy.sourceSync??'').slice(0,10)>=monthEnd&&Array.isArray(legacy.rows)
    ? legacy.rows : workspace.warehouse.orders??[];
  const archive=allOrders===legacy?.rows;
  const directSource=workspace.warehouse.orderCoverage;
  const fullOrderMonth=archive||Boolean(directSource?.from<=month+'-01'&&directSource?.to>=lastDay);
  const fits=row=>String(row.sid)===sid;
  const listing=new Map();
  const reportRows=annual.msku?.[month]?.find(([store])=>String(store)===sid)?.[1]??[];
  const identities=[...(annual.inventory??[]),...allOrders,
    ...reportRows.flatMap(row=>row.price_list??[]),
    ...(workspace.products??[])];
  for(const row of identities) {
    if(!fits(row)||!skuOf(row))continue;
    const sku=skuOf(row), item=listing.get(sku)??{asins:new Set(),owners:new Map(),name:''};
    const asin=String(row.asin??'').trim();
    if(asin)item.asins.add(asin);
    if(asin&&row.operatorName){
      const owners=item.owners.get(asin)??new Set();
      for(const name of String(row.operatorName).split('、').map(value=>value.trim()).filter(Boolean))owners.add(name);
      item.owners.set(asin,owners);
    }
    item.name=row.name||row.productName||row.product_name||item.name;
    listing.set(sku,item);
  }
  const groups=new Map();
  function group(sku,asin,ccy) {
    const item=listing.get(sku);
    const resolved=asin?.trim()||(item?.asins.size===1?[...item.asins][0]:'');
    const owners=resolved?[...(item?.owners.get(resolved)??[])].sort():[];
    const owner=owners.join('、')||ownerLabel;
    const id=key(resolved||sku,owner,ccy);
    if(!groups.has(id))groups.set(id,{asin:resolved,owner,currency:ccy,name:item?.name??'',skus:new Set(),
      regular:null,aged:null,reportProfit:null,profit:null,profitRows:0,missingProfit:0});
    const result=groups.get(id);
    if(sku)result.skus.add(sku);
    return result;
  }
  for(const row of reportRows){
    const amount=voucherAmount(row.gross_profit), ccy=row.currency_code;
    if(amount==null||!ccy||currency&&ccy!==currency)continue;
    const listings=(row.price_list??[]).filter(fits);
    const skus=[...new Set(listings.map(skuOf).filter(Boolean))];
    const asins=[...new Set(listings.map(item=>item.asin).filter(Boolean))];
    if(skus.length!==1||asins.length>1)continue;
    const item=group(skus[0],asins[0],ccy);
    item.reportProfit=(item.reportProfit??0)+amount;
  }
  const feeTypes={regular_storage:'regular',long_term_storage:'aged'};
  for(const row of workspace.warehouse.feeEntries??[]) {
    const fee=feeTypes[row.feeType], amount=voucherAmount(row.amount);
    if(!fits(row)||row.period!==month||!fee||amount==null||!row.currency)continue;
    if(currency&&row.currency!==currency)continue;
    const item=group(skuOf(row),row.asin,row.currency);
    item[fee]=(item[fee]??0)+amount;
  }
  const used=new Set();
  for(const row of allOrders) {
    const ccy=row.currency??row.orderCurrency;
    if(!fits(row)||!String(row.orderDate??row.date).startsWith(month)||!ccy||
      currency&&ccy!==currency||VALID_ORDER_EXCLUDE_STATUSES.has(String(row.status??'').toLowerCase())||
      String(row.status??'').toLowerCase()==='pending')continue;
    const identity=row.orderId&&row.itemId?key(row.orderId,row.itemId):null;
    if(identity&&used.has(identity))continue;
    used.add(identity);
    const item=group(skuOf(row),row.asin,ccy), profit=voucherAmount(row.profit);
    if(profit==null)item.missingProfit++;
    else {
      item.profit=(item.profit??0)+profit;
      item.profitRows++;
    }
  }
  const rows=[...groups.values()].map(row=>({...row,skus:[...row.skus].sort().join('、'),
    regular:money(row.regular),aged:money(row.aged),reportProfit:money(row.reportProfit),profit:money(row.profit)}));
  const owners=[...Map.groupBy(rows,row=>key(row.owner,row.currency)).values()].map(items=>{
    const sum=field=>items.some(row=>row[field]!=null)?money(items.reduce((total,row)=>total+(row[field]??0),0)):null;
    return {owner:items[0].owner,currency:items[0].currency,asins:new Set(items.map(row=>row.asin).filter(Boolean)).size,
      regular:sum('regular'),aged:sum('aged'),reportProfit:sum('reportProfit'),profit:sum('profit'),
      profitRows:items.reduce((n,row)=>n+row.profitRows,0),missingProfit:items.reduce((n,row)=>n+row.missingProfit,0)};
  });
  return {month,sid,shop:shop?.name??sid,rows,owners,fullOrderMonth,
    orderSource:archive?'领星整月订单归档':'共享订单快照',
    orderCoverage:archive?{from:month+'-01',to:lastDay}:directSource??null,
    feeSource:'领星 MSKU 月利润报表'};
}

function mentionedMonths(text,reportingMonths) {
  const latest=reportingMonths[0]??'';
  return [...new Set([...text.matchAll(/(?:(20\d{2})\s*[-年/]\s*(0?[1-9]|1[0-2])(?!\d)|(0?[1-9]|1[0-2])\s*月)/g)]
    .map(([,year,part,short])=>{
      const month=(part??short).padStart(2,'0');
      return year?year+'-'+month:reportingMonths.find(value=>value.endsWith('-'+month))??latest.slice(0,4)+'-'+month;
    }))];
}

export function warehouseChatEvidence(details,question,history,{sid='ALL',month}={}) {
  const {reportingMonths}=details;
  const currentMonths=mentionedMonths(question,reportingMonths);
  const previous=history.filter(row=>row.role==='user').slice().reverse()
    .map(row=>mentionedMonths(row.text,reportingMonths)).find(months=>months.length>0);
  const asked=(currentMonths.length?currentMonths:previous??[month??reportingMonths[1]]).filter(Boolean);
  const end=[...asked].sort().at(-1);
  const start=asked.length>1?[...asked].sort().at(-2):end&&shiftMonth(end,-1);
  const feeSummary=summarizeVoucherFees(details,{sid});
  const before=feeSummary.months.get(start),after=feeSummary.months.get(end);
  const currencies=[...new Set([...(before?.keys()??[]),...(after?.keys()??[])])].sort();
  const describe=(ccy,cents)=>ccy+' '+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const lines=[];
  for(const currency of currencies) {
    const previous=before?.get(currency), latest=after?.get(currency);
    if(previous?.closedCents==null||latest?.closedCents==null){
      lines.push(currency+' 至少一个月缺少已结算凭证，无法可靠比较。');
      continue;
    }
    const change=latest.closedCents-previous.closedCents;
    const drivers=[...new Set([...previous.byType.keys(),...latest.byType.keys()])].map(type=>
      [voucherLabels.get(type)??type,(latest.byType.get(type)??0)-(previous.byType.get(type)??0)])
      .filter(([,amount])=>amount!==0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,4);
    lines.push(currency+' 已结算库存费用净额：'+start+' '+describe(currency,previous.closedCents)+' → '+end+' '+
      describe(currency,latest.closedCents)+'，'+(change===0?'持平':(change>0?'增加 ':'减少 ')+describe(currency,Math.abs(change)))+'。');
    if(drivers.length)lines.push('主要账单差额：'+drivers.map(([type,amount])=>
      type+' '+(amount>0?'+':'−')+describe(currency,Math.abs(amount))).join('，')+'。');
  }
  const through=[start,end].map(period=>{
    const ledger=details.counts?.find(row=>row.period===period)?.end;
    const vouchers=details.voucherCoverage?.[period]?.through;
    return period+' 常规及长期仓储账单截至 '+(ledger??'待补')+'，其他库存扣费截至 '+(vouchers??'待补');
  });
  return {start,end,lines:lines.length?lines:['所选账期没有可对比的库存扣费凭证。'],through};
}

export function answerWarehouseQuestion(snapshot,input,scope) {
  const {question,history}=input;
  const previousQuestion=history.filter(row=>row.role==='user').at(-1)?.text??'';
  const query=/^(还有|那|接着|再看|哪个|多少)/.test(question.trim())?previousQuestion+' '+question:question;
  const namedShop=snapshot.details.shops.find(shop=>shop.name&&query.toLowerCase().includes(shop.name.toLowerCase()));
  const sid=namedShop?String(namedShop.sid):scope.sid;
  const evidence=warehouseChatEvidence(snapshot.details,question,history,{...scope,sid});
  if(!/利润|毛利|赚钱|赚了|运营|负责人/.test(query)){
    return {answer:'已按相同币种比较两个账期。最大的费用差额列在下面。账单能确认是哪类费用变化，进一步的业务原因需要结合凭证明细核对。',evidence};
  }
  if(sid==='ALL'){
    return {answer:'请在经营概览选一家店铺，或在问题里写出店铺名称。我会按运营和原币汇总该月利润。',
      evidence:{lines:[],through:[]}};
  }
  const month=evidence.end??scope.month;
  const detail=monthlyWarehouseDetail(snapshot,month,sid);
  const owner=snapshot.workspace.products?.map(row=>row.operatorName).find(name=>name&&question.includes(name));
  const owners=detail.owners.filter(row=>!owner||row.owner===owner).filter(row=>row.profit!=null||row.reportProfit!=null)
    .sort((a,b)=>Math.abs(b.profit??b.reportProfit)-Math.abs(a.profit??a.reportProfit));
  const lines=owners.slice(0,12).map(row=>row.owner+' · '+row.currency+' · '+[
    row.profit!=null?'已知订单利润 '+row.profit.toFixed(2):null,
    row.reportProfit!=null?'MSKU 报表毛利 '+row.reportProfit.toFixed(2):null,
    row.missingProfit?'缺利润 '+row.missingProfit+' 条':null
  ].filter(Boolean).join('，'));
  return {answer:detail.shop+' '+month+' 运营利润'+(detail.fullOrderMonth?'（整月订单）':'（按已有快照）')+'。共同负责人单列，订单利润与报表毛利各自汇总。',
    evidence:{lines:lines.length?lines:['这个范围暂无已知利润。'],
      through:[detail.orderSource,...(owners.length>12?['其余运营可在月度仓储费明细中查看。']:[])]}};
}

export async function readWarehouseChatRequest(request) {
  if(!request.headers['content-type']?.startsWith('application/json'))throw Object.assign(new Error('请使用同源 JSON 请求'),{status:415});
  const chunks=[];
  let size=0;
  for await(const chunk of request) {
    size+=chunk.length;
    if(size>18000)throw Object.assign(new Error('对话内容过长'),{status:413});
    chunks.push(chunk);
  }
  const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(typeof input?.question!=='string'||!input.question.trim()||input.question.length>1000||
     !Array.isArray(input.history)||input.history.length>8||input.history.some(row=>
       !['user','assistant'].includes(row?.role)||typeof row.text!=='string'||row.text.length>900))throw Error('请输入 1 到 1000 个字符');
  return input;
}
