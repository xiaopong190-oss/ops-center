import test from 'node:test';
import assert from 'node:assert/strict';
import {monthlyWarehouseDetail,warehouseChatEvidence} from './monthly-analysis.mjs';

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
