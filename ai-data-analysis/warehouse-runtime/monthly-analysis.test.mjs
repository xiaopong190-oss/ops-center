import test from 'node:test';
import assert from 'node:assert/strict';
import {answerWarehouseQuestion,monthlyWarehouseDetail,warehouseChatEvidence} from './monthly-analysis.mjs';

const month='2026-11', sid='1';
const listing={sid,sku:'S1',asin:'A1',operatorName:'运营乙、运营甲'};
const sale={sid,sku:'S1',asin:'A1',orderId:'1',itemId:'1',date:'2026-11-12',orderCurrency:'USD',profit:25,status:'Shipped'};
test('月度下钻使用盘点后的归档，以店铺、ASIN、运营和币种分组，共同负责人只计算一次',()=>{
  const snapshot={annual:{shops:[{sid,name:'店铺'}],inventory:[]},legacy:{period:month,sourceSync:'2026-12-03',rows:[
    sale,sale,{...sale,orderId:'2',profit:null},{...sale,orderId:'3',profit:200,status:'Canceled'},
    {...sale,orderId:'4',sid:'2',profit:900},{...sale,orderId:'5',sku:'S2',asin:'A2',orderCurrency:'GBP',profit:7}
  ]},workspace:{products:[listing],warehouse:{feeEntries:[{sid,sku:'S1',period:month,currency:'USD',feeType:'regular_storage',amount:3}],
    orders:[],orderCoverage:{from:'2026-12-01',to:'2026-12-10'}}}};
  const result=monthlyWarehouseDetail(snapshot,month,sid);
  assert.equal(result.fullOrderMonth,true);
  assert.deepEqual(result.orderCoverage,{from:'2026-11-01',to:'2026-11-30'});
  const known=result.rows.find(row=>row.asin==='A1');
  assert.deepEqual([known.owner,known.regular,known.aged,known.profit,known.profitRows,known.missingProfit],
    ['运营乙、运营甲',3,null,25,1,1]);
  assert.equal(result.rows.find(row=>row.asin==='A2').owner,'未匹配运营');
  assert.equal(monthlyWarehouseDetail(snapshot,month,sid,'USD').owners.length,1);
});

test('问答从相同币种的已结算凭证拆解月份差额，追问复用上次月份',()=>{
  const bill=(postedDateLocale,currencyAmount,type,currencyCode='USD',processingStatus='Closed')=>
    ({sid,postedDateLocale,currencyAmount,type,currencyCode,processingStatus});
  const details={reportingMonths:['2026-12','2026-11','2026-10'],inventory:[],counts:[],voucherCoverage:{},bills:[
    bill('2026-10-03',-5,'FBAStorageFee'),bill('2026-11-03',-8,'FBAStorageFee'),
    bill('2026-11-04',-4,'FBARemovalFee'),bill('2026-11-04',-9,'FBAStorageFee','GBP'),
    bill('2026-11-04',-100,'FBAStorageFee','USD','Open')
  ]};
  const first=warehouseChatEvidence(details,'11月的库存费为什么比10月高？',[],{sid});
  assert.deepEqual([first.start,first.end],['2026-10','2026-11']);
  assert.match(first.lines.join(' '),/GBP.*无法可靠比较.*增加 USD 7\.00.*FBA 移除费 \+USD 4\.00/);
  assert.deepEqual(warehouseChatEvidence(details,'主要是哪几个费用？',[{role:'user',text:'11月和10月对比'}],{sid}),first);
  assert.match(warehouseChatEvidence(details,'9月和10月',[],{sid}).lines.join(' '),/无法可靠比较/);
});

test('问答按店铺及准确 ASIN 归属费用与利润，商品报表单列',()=>{
  const asin='B000000001', other='B000000002';
  const shops=[{sid,name:'店铺一'},{sid:'2',name:'店铺二'}];
  const inventory=[{sid,asin,seller_sku:'S1',fnsku:'FN-A'},
    {sid,asin:other,seller_sku:'S2'},{sid:'2',asin:other,seller_sku:'S1'}];
  const bills=[{sid,sellerSku:'S1',postedDateLocale:'2026-10-03',currencyAmount:-5},
    {sid,fnsku:'FN-A',postedDateLocale:'2026-11-03',currencyAmount:-8},
    {sid,postedDateLocale:'2026-11-04',currencyAmount:-999},
    {sid:'2',sellerSku:'S1',postedDateLocale:'2026-11-05',currencyAmount:-999}]
    .map(row=>({...row,processingStatus:'Closed',currencyCode:'USD',type:'FBAStorageFee'}));
  const fees=[{sid,sku:'S1',period:month,currency:'USD',feeType:'regular_storage',amount:12.5,
    allocationBasis:'领星 MSKU 月利润报表 fba_storage_fee'}];
  const orders=[{...sale,asin},{...sale,sku:'S2',asin:other,orderId:'2',profit:999},
    {...sale,sid:'2',asin:other,orderId:'3',profit:999}];
  const products=[{...listing,asin}];
  const snapshot={details:{shops,inventory,bills,reportingMonths:[month,'2026-10'],counts:[],voucherCoverage:{}},
    annual:{shops,inventory},workspace:{products,warehouse:{orders,feeEntries:fees}}};
  const scoped=(question,store=sid,history=[])=>answerWarehouseQuestion(snapshot,{question,history,asin},{sid:store,month});
  const feesReply=scoped('店铺二的11月和10月库存费');
  assert.match(feesReply.answer,/店铺一.*B000000001/);
  assert.match(feesReply.evidence.lines.join(' '),/USD 5\.00.*USD 8\.00.*增加 USD 3\.00.*MSKU.*USD 12\.50/);
  assert.doesNotMatch(scoped('11月和10月库存费','ALL').evidence.lines.join(' '),/999/);
  assert.deepEqual(scoped('费用从哪里来？',sid,[{role:'user',text:'11月和10月库存费'}]).evidence,feesReply.evidence);
  const absent=scoped('11月和10月库存费','2');
  assert.match(absent.evidence.lines.join(' '),/没有可归属到该 ASIN/);
  assert.doesNotMatch(absent.evidence.lines.join(' '),/999|12\.50/);
  const profit=scoped('11月赚了多少？','ALL');
  assert.match(profit.evidence.lines.join(' '),/运营乙、运营甲.*已知订单利润 25\.00/);
  assert.doesNotMatch(profit.evidence.lines.join(' '),/999|店铺二/);
});
