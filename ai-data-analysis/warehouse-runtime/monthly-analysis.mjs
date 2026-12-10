import {summarizeVoucherFees,voucherAmount,voucherLabels} from '../warehouse-shared-tabs.mjs';
import {shiftMonth,VALID_ORDER_EXCLUDE_STATUSES} from '../warehouse-model.mjs';
import {ModelRequestError} from '../shared/model-request.mjs';

const money=value=>value==null?null:Math.round(value*100)/100;
const key=(...parts)=>JSON.stringify(parts);
const skuOf=row=>String(row.sku??row.seller_sku??'');
const ownerLabel='未匹配运营';
const feeText=(ccy,cents)=>ccy+' '+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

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

export function warehouseChatEvidence(details,question,history,{sid='ALL',month,asin}={}) {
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
  const lines=[];
  for(const currency of currencies) {
    const previous=before?.get(currency), latest=after?.get(currency);
    if(previous?.closedCents==null||latest?.closedCents==null){
      if(asin) {
        if(previous?.closedCents!=null)lines.push(start+' 商品已结算费用 '+feeText(currency,previous.closedCents)+'。');
        if(latest?.closedCents!=null)lines.push(end+' 商品已结算费用 '+feeText(currency,latest.closedCents)+'。');
      }
      lines.push(currency+' 至少一个月缺少已结算凭证，无法可靠比较。');
      continue;
    }
    const change=latest.closedCents-previous.closedCents;
    const rate=change&&previous.closedCents>0?'（'+(change>0?'增幅 ':'降幅 ')+(Math.abs(change)*100/previous.closedCents).toFixed(2)+'%）':'';
    const drivers=[...new Set([...previous.byType.keys(),...latest.byType.keys()])].map(type=>
      [voucherLabels.get(type)??type,(latest.byType.get(type)??0)-(previous.byType.get(type)??0)])
      .filter(([,amount])=>amount!==0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,4);
    lines.push(currency+' 已结算库存费用净额：'+start+' '+feeText(currency,previous.closedCents)+' → '+end+' '+
      feeText(currency,latest.closedCents)+'，'+(change===0?'持平':(change>0?'增加 ':'减少 ')+feeText(currency,Math.abs(change)))+rate+'。');
    if(drivers.length)lines.push('主要账单差额：'+drivers.map(([type,amount])=>
      type+' '+(amount>0?'+':'−')+feeText(currency,Math.abs(amount))).join('，')+'。');
  }
  const through=[start,end].map(period=>{
    const ledger=details.counts?.find(row=>row.period===period)?.end;
    const vouchers=details.voucherCoverage?.[period]?.through;
    return period+' 常规及长期仓储账单截至 '+(ledger??'待补')+'，其他库存扣费截至 '+(vouchers??'待补');
  });
  return {start,end,lines:lines.length?lines:[asin?'所选账期没有可归属到该 ASIN 的已结算库存扣费凭证。':'所选账期没有可对比的库存扣费凭证。'],through};
}

function warehouseChatProduct(snapshot,asin) {
  const {details,workspace,annual,legacy}=snapshot;
  const skus=new Map(), fnskus=new Map(), stores=new Set();
  const record=(index,sid,value,product)=>{
    if(!value)return;
    const id=key(String(sid),String(value).toUpperCase());
    index.set(id,!index.has(id)||index.get(id)===product?product:null);
  };
  const reports=Object.values(annual.msku??{}).flatMap(stores=>stores.flatMap(([,rows])=>rows.flatMap(row=>row.price_list??[])));
  for(const source of [details.inventory,workspace.products,workspace.warehouse.products,
    workspace.warehouse.orders,legacy?.rows,reports]){
    for(const row of source??[]){
      const product=String(row.asin??'').trim().toUpperCase();
      if(!row.sid||!product)continue;
      if(product===asin)stores.add(String(row.sid));
      record(skus,row.sid,skuOf(row),product);
      record(fnskus,row.sid,row.fnsku,product);
    }
  }
  return {stores,
    skuMatches:(sid,sku)=>sku!=null&&skus.get(key(String(sid),String(sku).toUpperCase()))===asin,
    bills:details.bills.filter(row=>{
      const direct=String(row.asin??'').trim().toUpperCase();
      return direct ? direct===asin :
        skus.get(key(String(row.sid),String(row.sellerSku??'').toUpperCase()))===asin ||
        fnskus.get(key(String(row.sid),String(row.fnsku??'').toUpperCase()))===asin;
    })};
}

function mskuChatEvidence(fees,{product,sid,start,end}) {
  const types={regular_storage:'常规仓储费',long_term_storage:'长期库存费'};
  const rows=fees.filter(row=>(sid==='ALL'||sid===String(row.sid)) && [start,end].includes(row.period) &&
    Object.hasOwn(types,row.feeType) && /^领星 MSKU (?:月)?利润报表 /.test(row.allocationBasis) &&
    row.currency && voucherAmount(row.amount)!=null && product.skuMatches(row.sid,skuOf(row)));
  return [...Map.groupBy(rows,row=>key(row.period,row.currency)).entries()].sort(([a],[b])=>a.localeCompare(b))
    .map(([,items])=>{
      const {period,currency}=items[0];
      const totals=[...Map.groupBy(items,item=>item.feeType)].map(([type,lines])=>
        types[type]+' '+feeText(currency,Math.round(lines.reduce((total,row)=>total+Number(row.amount),0)*100)));
      return period+' 领星 MSKU 商品报表：'+totals.join('，')+'。';
    });
}

export function answerWarehouseQuestion(snapshot,input,scope) {
  const {question,history,asin}=input;
  const previousQuestion=history.filter(row=>row.role==='user').at(-1)?.text??'';
  const query=/^(还有|那|接着|再看|哪个|多少)/.test(question.trim())?previousQuestion+' '+question:question;
  const namedShop=snapshot.details.shops.find(shop=>shop.name&&query.toLowerCase().includes(shop.name.toLowerCase()));
  const sid=scope.sid!=='ALL'?scope.sid:namedShop?String(namedShop.sid):'ALL';
  const shopName=snapshot.details.shops.find(row=>String(row.sid)===sid)?.name??'全部店铺';
  const product=asin?warehouseChatProduct(snapshot,asin):null;
  const details=product?{...snapshot.details,bills:product.bills}:snapshot.details;
  const evidence=warehouseChatEvidence(details,question,history,{...scope,sid,asin});
  const reply=(answer,data)=>({answer,evidence:data,scope:{shop:shopName,asin:asin||null,month:scope.month}});
  if(!/利润|毛利|赚钱|赚了|运营|负责人/.test(query)){
    if(product){
      evidence.lines.push(...mskuChatEvidence(snapshot.workspace.warehouse.feeEntries??[],{product,sid,...evidence}));
      return reply(shopName+' · ASIN '+asin+'。已结算费用按可归属的扣费凭证统计，商品报表金额单列。',evidence);
    }
    return reply(shopName+'。已按相同币种比较两个账期。最大的费用差额列在下面。账单能确认是哪类费用变化，进一步的业务原因需要结合凭证明细核对。',evidence);
  }
  const month=evidence.end??scope.month;
  if(product){
    const shops=sid==='ALL'?[...product.stores]:[sid];
    const owner=snapshot.workspace.products?.map(row=>row.operatorName).find(name=>name&&question.includes(name));
    const lines=shops.flatMap(store=>{
      const detail=monthlyWarehouseDetail(snapshot,month,store);
      return detail.rows.filter(row=>row.asin?.toUpperCase()===asin&&(!owner||owner===row.owner)&&
        (row.profit!=null||row.reportProfit!=null||row.missingProfit)).map(row=>
        [detail.shop,row.owner,row.currency,row.profit!=null?'已知订单利润 '+row.profit.toFixed(2):null,
          row.reportProfit!=null?'MSKU 报表毛利 '+row.reportProfit.toFixed(2):null,
          row.missingProfit?'缺利润 '+row.missingProfit+' 条':null,
          detail.fullOrderMonth?'整月订单':detail.orderCoverage?'订单覆盖 '+detail.orderCoverage.from+' 至 '+detail.orderCoverage.to:'订单覆盖待补']
          .filter(Boolean).join(' · '));
    });
    return reply(shopName+' · ASIN '+asin+' · '+month+' 运营利润。',
      {lines:lines.length?lines:['当前筛选范围暂无该商品的利润明细。'],through:[]});
  }
  if(sid==='ALL'){
    return reply('请在问答上方选一家店铺，或在问题里写出店铺名称。我会按运营和原币汇总该月利润。',
      {lines:[],through:[]});
  }
  const detail=monthlyWarehouseDetail(snapshot,month,sid);
  const owner=snapshot.workspace.products?.map(row=>row.operatorName).find(name=>name&&question.includes(name));
  const owners=detail.owners.filter(row=>!owner||row.owner===owner).filter(row=>row.profit!=null||row.reportProfit!=null)
    .sort((a,b)=>Math.abs(b.profit??b.reportProfit)-Math.abs(a.profit??a.reportProfit));
  const lines=owners.slice(0,12).map(row=>row.owner+' · '+row.currency+' · '+[
    row.profit!=null?'已知订单利润 '+row.profit.toFixed(2):null,
    row.reportProfit!=null?'MSKU 报表毛利 '+row.reportProfit.toFixed(2):null,
    row.missingProfit?'缺利润 '+row.missingProfit+' 条':null
  ].filter(Boolean).join('，'));
  return reply(detail.shop+' '+month+' 运营利润'+(detail.fullOrderMonth?'（整月订单）':'（按已有快照）')+'。共同负责人单列，订单利润与报表毛利各自汇总。',
    {lines:lines.length?lines:['这个范围暂无已知利润。'],
      through:[detail.orderSource,...(owners.length>12?['其余运营可在月度仓储费明细中查看。']:[])]});
}

function hasUnsupportedAmounts(answer,facts) {
  const known=new Set(facts.map(fact=>fact.text).join(' ').match(/\d+(?:,\d{3})*(?:\.\d+)?/g)
    ?.map(value=>Number(value.replaceAll(',','')))??[]);
  const amounts=answer.matchAll(/(?:\b[A-Z]{3}\b\s*|[$£€¥]\s*)[+−-]?\s*(\d+(?:,\d{3})*(?:\.\d+)?)|(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:[%％]|美元|英镑|欧元|日元|人民币|加元)/g);
  return [...amounts].some(([,prefixed,suffixed])=>!known.has(Number((prefixed??suffixed).replaceAll(',',''))));
}

export async function answerWarehouseQuestionWithModel(snapshot,input,scope,{providers,signal}={}) {
  const baseline=answerWarehouseQuestion(snapshot,input,scope);
  const local=modelStatus=>({...baseline,mode:'local',modelStatus});
  const connection=providers?.describe?.()?.providers?.find(provider=>provider.id==='llm');
  if(!connection?.configured)return local('主系统 AI API 待配置');
  const facts=[...baseline.evidence.lines,...baseline.evidence.through].map((text,index)=>({id:'E'+(index+1),text}))
    .filter((_,index)=>index<24||index>=baseline.evidence.lines.length);
  const system='你是仓库经营分析助手。用简体中文直接回答，先给结论，再列主要变化和下一步核对项。'+
    'scope 是当前店铺、ASIN 和月份，facts 是唯一事实来源。历史对话只用于理解追问。'+
    '保留账期、币种和金额口径。已结算凭证与 MSKU 商品报表分别说明。缺少凭证或覆盖时明确说明。'+
    '费用构成差额和业务成因分开写，只把证据支持的结论说成确定事实。不能根据金额断言入仓、补货、销量等行为。'+
    '只引用依据中已有的金额和百分比。无法从依据回答时说明缺哪类记录。只返回 JSON 对象，'+
    '包含 answer（纯文本字符串）和 refs（使用的事实编号数组，例如 ["E1"]）。answer 可用【E1】标注来源。';
  const request=[{role:'system',content:system},{role:'user',content:JSON.stringify({scope:baseline.scope,
    question:input.question,history:input.history,facts,months:[baseline.evidence.start,baseline.evidence.end],localSummary:baseline.answer})}];
  const deadline=AbortSignal.timeout(45_000);
  let response;
  try{
    response=await providers.generate(request,undefined,undefined,{signal:signal?AbortSignal.any([signal,deadline]):deadline});
  }catch(error){
    return local(deadline.aborted?'AI API 响应超时':error instanceof ModelRequestError?error.message:'AI API 暂时无法回答');
  }
  try{
    const parsed=JSON.parse(response.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g,''));
    const answer=typeof parsed?.answer==='string'?parsed.answer.trim():'';
    const ids=new Set(facts.map(fact=>fact.id));
    if(!answer||answer.length>3500||!Array.isArray(parsed.refs)||(ids.size&&!parsed.refs.length)||
      parsed.refs.some(ref=>!ids.has(ref))||hasUnsupportedAmounts(answer,facts))return local('AI 回答未通过数据依据核对');
    return {...baseline,answer,mode:'ai',model:response.model??connection.model,refs:parsed.refs};
  }catch{
    return local('AI 回答未通过数据依据核对');
  }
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
  if(input.asin!=null&&(typeof input.asin!=='string'||!/^(?:[A-Z0-9]{10})?$/i.test(input.asin.trim())))throw Error('ASIN 须为 10 位字母或数字。');
  return {...input,asin:input.asin?.trim().toUpperCase()||''};
}
