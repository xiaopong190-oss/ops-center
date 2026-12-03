import test from 'node:test';
import assert from 'node:assert/strict';
import {BusinessLingxingMcp,financialItem,parseMcpReply,convertedServiceFee} from './lingxing-business-mcp.mjs';

const wrap=value=>({content:[{type:'text',text:JSON.stringify({code:1,success:true,data:value})}]});
const orderId='111-1234567-1234567';
test('actual nested code=1 MCP envelopes accepted; errors are not empty successes',()=>{
  assert.equal(parseMcpReply(wrap({code:1,data:{}})).code,1);
  assert.throws(()=>parseMcpReply({isError:true}));
  assert.throws(()=>parseMcpReply({content:[{type:'text',text:'{"code":1,"success":false}'}]}));
});
test('signed transaction totals use purchase/logistics totals, retain refunds, not current unit prices',()=>{
  const item={sellerSku:'A',asin:'B012345678',quantityOrdered:2};
  const txn=[{sellerSku:'A',asin:item.asin,eventSource:'Order',productSales:40,purchaseCostsTotal:-8,logisticsCostsTotal:-2,sellingFees:-6,fbaFees:-4,settlementGrossProfit:20,customOrderFeeTotal:0,cgPrice:999},
    {sellerSku:'A',asin:item.asin,eventSource:'Refund',productSales:-20,purchaseCostsTotal:4,logisticsCostsTotal:0,sellingFees:2,fbaFees:0,settlementGrossProfit:-14,customOrderFeeTotal:0}];
  const actual=financialItem(item,txn);assert.equal(actual.cg_price,-4);assert.equal(actual.profit,6);assert.equal(actual.sales_price_amount,40);assert.equal(actual.cg_transport_costs,-2);
  assert.equal(financialItem(item,[]).profit,null);txn[1].purchaseCostsTotal=null;assert.equal(financialItem(item,txn).cg_price,null);
});
function fixture(){
  const calls=[];const transactions=[{id:'a',sid:'7',orderId,sellerSku:'SKU',asin:'B012345678',eventSource:'Order',productSales:40,purchaseCostsTotal:-8,logisticsCostsTotal:-2,sellingFees:-6,fbaFees:-4,settlementGrossProfit:20,customOrderFeeTotal:0,currencyCode:'USD',settlementStatus:'Closed'}];
  const client={listTools:async()=>({tools:['help','search','action'].map(name=>({name}))}),close:async()=>{},callTool:async({name,arguments:a})=>{
    calls.push({name,a});
    if(name==='help')return wrap({total:1,tools:[{toolId:a.query,toolType:'read'}]});
    if(name==='search')return wrap({toolType:'read',inputSchema:{type:'object'}});
    if(a.toolId==='customer_review_country_sellers')return wrap({code:1,sellers:[{sid:7,seller_simple_name:'真实店铺',country_id:1,currency_code:'USD'}],markets:[{country_id:1,code:'US'}]});
    if(a.toolId==='amazon_sales_order_list')return wrap({code:1,data:{total:1,data:[{sid:7,amazonOrderId:orderId,purchaseDateLocal:'2026-11-01',slist:[{sellerSku:'SKU',asin:'B012345678',quantityOrdered:1},{sellerSku:'SKU',asin:'B012345678',quantityOrdered:1}]}]}});
    if(a.toolId==='finance_order_transcation_list')return wrap({code:1,data:{total:2,records:[...transactions,...transactions]}});
    if(a.toolId==='amazon_after_sales_order_list')return wrap({code:1,data:{isLast:true,data:[{sid:7,amazonOrderId:orderId,totalRefundAmountNumber:'-20.00',totalRefundCostNumber:'0.30',itemList:[{afterType:'退货',returnStatus:'Approved',afterQuantity:1}]}]}});
  }};
  return {c:new BusinessLingxingMcp({connect:async()=>client,now:()=>new Date('2026-12-01')}),calls,transactions};
}
test('business protocol schemas, exact shop+order matching, no repeated costs for duplicate SKU lines',async()=>{
  const {c,calls}=fixture();const shops=await c.shops();assert.equal(shops.length,1);
  const d=await c.orderDetails([orderId],{sid:'7'});assert.equal(d.data.length,1);assert.equal(d.data[0].item_list.length,1);assert.equal(d.data[0].item_list[0].quantity_ordered,2);assert.equal(d.data[0].item_list[0].profit,20);
  const after=await c.read('/erp/sc/routing/amzod/order/afterSaleList',{sid:'7',amazon_order_id_list:[orderId],start_date:'2026-11-01',end_date:'2026-12-02',offset:0,length:1000});
  assert.equal(after.data[0].total_refund_amount_number,'-20.00');assert.equal(after.data[0].item_list[0].after_type,'退货');
  assert(calls.find(x=>x.name==='search'&&x.a.toolId==='amazon_sales_order_list'));
  await assert.rejects(()=>c.read('/write',{}));await c.close();
});
test('cross-shop financial records fail closed',async()=>{
  const {c,transactions}=fixture();transactions[0].sid='99';await assert.rejects(()=>c.orderDetails([orderId],{sid:'7'}),/跨店铺/);
});
test('cross-currency service fee preserves original and snapshots verified Lingxing custom rates',()=>{
  const rates=[{code:'CNY',target_code:'CNY',date:'2026-12',my_rate:'1'},{code:'USD',target_code:'CNY',date:'2026-12',my_rate:'7.1534'}];
  const fee=convertedServiceFee('181','CNY','USD',rates,'2026-12-01T00:00:00Z');
  assert.equal(fee.amount,'25.30');assert.equal(fee.currency,'USD');assert.equal(fee.fx.originalAmount,'181');assert.equal(fee.fx.originalCurrency,'CNY');assert.equal(fee.fx.targetRate,'7.1534');
  rates[1].date='2026-11';assert.throws(()=>convertedServiceFee('181','CNY','USD',rates,'now'),/同期间/);
});
