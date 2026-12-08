import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizeAds,summarizeOrders,summarizeProducts,homeProductSummary,summarizeCostReview,summarizeAdDetail} from './home.js';

test('首页保留完整历史快照，服务费仅扣一次并保留待核状态',()=>{
  const orderId='111-7735505-8765838';
  const line={sid:'8074',orderId,quantity:1,orderCurrency:'USD',sales:15.99,purchase:-1.61,firstLeg:-.94,commission:0,fba:-4.36,profit:9.08,refundTotal:0,sourceCustomFee:0};
  const data={trackedOrders:[{sid:'8074',orderId,provider:'静静',syncStatus:'incomplete',lastSuccessAt:'2026-12-01',lines:[line]}],serviceOrderRows:[line],fees:{['8074:'+orderId]:{amount:'25.30',currency:'USD'}}};
  let result=summarizeCostReview(data,'all');assert.equal(result.totalOrders,1);assert.equal(result.pendingOrders,1);assert.equal(result.items[0].profitTotal,-16.22);
  data.trackedOrders[0].syncStatus='error';result=summarizeCostReview(data,'8074');assert.equal(result.items[0].profitTotal,-16.22);
  delete data.trackedOrders[0].lastSuccessAt;assert.equal(summarizeCostReview(data,'all').totalOrders,0);
});

test('首页 ACOS 按币种加权，分母为零或指标不全时不计算',()=>{
  const products=[{id:'a',sid:'1',currency:'USD'},{id:'b',sid:'2',currency:'JPY'}];
  const performance=[{linkId:'a',adSpend:4,adSales:40},{linkId:'a',adSpend:6,adSales:10},{linkId:'b',adSpend:2,adSales:0}];
  const summary=()=>summarizeAds({products,performance},'all',new Map()).items;
  assert.equal(summary().find(x=>x.currency==='USD').acos,.2);
  assert.equal(summary().find(x=>x.currency==='JPY').acos,null);
  performance[1].adSpend=null;
  assert.equal(summary().find(x=>x.currency==='USD').acos,null);
});

test('首页同单多行只扣一次费用，费用币种不匹配时盈亏待核对',()=>{
  const rows=[4,5].map(profit=>({orderId:'A',sid:'1',orderCurrency:'USD',profit}));
  const fee={amount:'10',currency:'USD'};
  const summary=()=>summarizeOrders({rows,fees:{'1:A':fee}},'1').items[0];
  assert.equal(summary().provisionalProfit,-1);
  assert.equal(summary().lossOrderCount,1);
  fee.currency='GBP';
  assert.equal(summary().provisionalProfit,null);
  assert.equal(summary().lossOrderCount,null);
});

test('首页按店铺筛选新品，只有已知销量为零的链接计入零销量',()=>{
  const products=['a','b','c','d'].map((id,i)=>({id,sid:i===3?'2':'1'}));
  const performance=[{linkId:'a',units:1},{linkId:'b',units:0},{linkId:'c',units:null,sales:0},{linkId:'d',units:0}];
  const s=summarizeProducts({products,performance},'1');
  assert.deepEqual([s.totalCount,s.zeroSalesCount,s.withSalesCount,s.missingCount],[3,1,1,1]);
});

test('运营成本复核按登记店铺与订单匹配，待同步订单不计盈亏',()=>{
  const row=(sid,orderId,profit)=>({sid,orderId,orderCurrency:'USD',profit});
  const registration=(sid,orderId,syncStatus)=>({sid,orderId,syncStatus,provider:'服务商'});
  const data={
    rows:[row('1','normal',99)],serviceOrderRows:[row('1','A',4),row('1','A',5),row('2','A',99),row('1','B',99)],
    trackedOrders:[registration('1','A','synced'),registration('1','B','error')],
    fees:{'1:A':{amount:'10',currency:'USD'}}
  };
  const result=summarizeCostReview(data,'all');
  assert.deepEqual([result.registeredOrders,result.pendingOrders,result.totalOrders],[2,1,1]);
  assert.equal(result.items[0].profitTotal,-1);
  assert.equal(summarizeCostReview(data,'2').registeredOrders,0);
  assert.equal(summarizeCostReview({...data,fees:{}},'1').items[0].missingProfitOrders,1);
});

test('首页区分已配置新品名单与真实商品目录，按报表期间统计上架',()=>{
  const products=[
    {id:'a',sid:'1',asin:'B000000001',sku:'A',listedAt:'2026-12-02 10:00:00'},
    {id:'b',sid:'1',asin:'B000000002',sku:'B',listedAt:'2026-11-15'},
    {id:'c',sid:'2',asin:'B000000003',sku:'C',listedAt:'2026-12-04'}
  ];
  const data={products,performance:[{linkId:'a',units:3},{linkId:'b',units:0}],from:'2026-12-01',to:'2026-12-07'};
  const catalog=homeProductSummary(data,'1');
  assert.deepEqual([catalog.productScope,catalog.totalCount,catalog.newlyListedCount,catalog.withSalesCount],['共享商品目录',2,1,1]);
  const tracker=homeProductSummary({...data,trackerImports:[{sid:'1',asin:products[1].asin,sku:'B'}]},'1');
  assert.deepEqual([tracker.productScope,tracker.totalCount,tracker.newlyListedCount,tracker.zeroSalesCount],['新品跟踪名单',1,0,1]);
});

test('成本和周盈亏按登记范围和币种汇总，整单服务费不重复，保留冲回和待核',()=>{
  const line=(sid,orderId,orderCurrency,fees)=>({sid,orderId,orderCurrency,profit:1,date:'2026-12-06',...fees});
  const entry=(sid,orderId,syncStatus='synced')=>({sid,orderId,syncStatus,provider:'已登记'});
  const data={
    trackedOrders:[entry('1','A'),entry('2','A'),entry('1','B','error')],
    serviceOrderRows:[
      line('1','A','USD',{purchase:-3,firstLeg:2,commission:-1,fba:-1}),
      line('1','A','USD',{purchase:-5,firstLeg:0,commission:-3,fba:0}),
      line('2','A','EUR',{purchase:-4,firstLeg:null,commission:-1,fba:0}),
      line('1','B','USD',{purchase:-999}),line('1','未登记','USD',{purchase:-999})
    ],
    fees:{'1:A':{amount:'10',currency:'USD'},'2:A':{amount:8,currency:'USD'}}
  };
  assert.deepEqual(summarizeCostReview(data,'all').costGroups,[
    {currency:'EUR',amounts:[4,null,1,null]},{currency:'USD',amounts:[8,-2,5,10]}
  ]);
  assert.deepEqual(summarizeCostReview(data,'1').costGroups,[{currency:'USD',amounts:[8,-2,5,10]}]);
  assert.deepEqual(summarizeCostReview(data,'3').costGroups,[]);
  assert.deepEqual(summarizeCostReview(data,'all').profitTrend,[
    {currency:'EUR',weeks:[['2026-11-30',null]]},{currency:'USD',weeks:[['2026-11-30',-8]]}
  ]);
});

test('广告活动按账户和活动归并，转化比率使用完整的同口径数据',()=>{
  const row=(profile,campaign,spend,impressions,clicks,orders)=>({profile,campaign,campaignName:'活动 '+campaign,
    spend,sales:spend*2,impressions,clicks,orders});
  const rows=[row('1','a',10,100,5,1),row('1','a',13,300,15,3),row('2','a',20,100,5,1)];
  const result=summarizeAdDetail(rows);
  assert.deepEqual([result.spend,result.sales,result.impressions,result.clicks,result.orders],[43,86,500,25,5]);
  assert.deepEqual(result.campaigns.map(item=>item.spend),[23,20]);
  assert.deepEqual([result.acos,result.roas,result.ctr,result.cvr],[.5,2,.05,.2]);
  const partial=summarizeAdDetail(rows.map((item,index)=>index?item:{...item,clicks:null}));
  assert.equal(partial.clicks,null);assert.equal(partial.ctr,null);assert.equal(partial.cvr,null);
});
