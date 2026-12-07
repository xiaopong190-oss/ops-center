import test from 'node:test';
import assert from 'node:assert/strict';
import {
  financeOriginUrl, financeSourceEntries, publishedFinanceAdviceEvidence, publishedFinanceEntryKey,
} from './finance-ledger.mjs';

const origin='https://finance.example.test';
const path='/api/finance/source';

test('published voucher links preserve the same-origin view version and the exact voucher kind',()=>{
  for (const kind of ['order','refund','warehouse']) {
    const query=path+'?kind='+kind+'&sid=1&id=SN-abc&viewVersion=2026-tag';
    const relative=financeOriginUrl(query,origin);
    const pinned=financeOriginUrl(origin+query,origin);
    assert.equal(relative.href,pinned.href);
    assert.equal(pinned.searchParams.get('viewVersion'),'2026-tag');
    assert.equal(pinned.searchParams.get('id'),'SN-abc');
  }
  for (const link of [
    'https://elsewhere.test'+path+'?kind=order&sid=1&id=SN-abc',
    'https://user@finance.example.test'+path+'?kind=order&sid=1&id=SN-abc',
    '/api/other?kind=order&sid=1&id=SN-abc',
    path+'?kind=order&sid=1',
    path+'?kind=order&sid=1&id=SN-abc#different',
    null,
  ]) assert.equal(financeOriginUrl(link,origin),null);
});

const prodA='B0TEST0001';
const prodB='B0TEST0002';
const scope={month:'2026-12',sid:'1',currency:'USD'};
const line=(fields={})=>({
  ...scope,sku:'fixture-item',asin:prodA,
  incomeSources:[
    {type:'sales',order:'SN-order',reference:'SN-sales-line',amount:100},
    {type:'refund',order:'SN-order',sourceKind:'refund',sourceId:'SN-refund',reference:'SN-refund-line',amount:-12},
  ],
  costSources:[
    {type:'purchase',order:'SN-order',reference:'SN-purchase-line',amount:25},
    {type:'purchase',order:'SN-order-second',reference:'SN-purchase-line-2',amount:null},
    {type:'head',order:'SN-order',reference:'SN-head-line',amount:4},
    {type:'storage',sourceKind:'warehouse',sourceId:'SN-storage',reference:'SN-storage-line',amount:2.08},
    {type:'ads',date:'2026-12',reference:'SN-ad',amount:6},
  ],
  ...fields,
});

test('published source rows retain amounts, product attribution and unique scoped references',()=>{
  const [order,refund]=financeSourceEntries([line()],'incomeSources');
  const [,missing,,warehouse,advertising]=financeSourceEntries([line()],'costSources');
  assert.equal(order.order,'SN-order');
  assert.equal(refund.sourceId,'SN-refund');
  assert.equal(missing.amount,null);
  assert.equal(warehouse.sourceKind,'warehouse');
  assert.equal(advertising.currency,'USD');
  assert.notEqual(publishedFinanceEntryKey(advertising),publishedFinanceEntryKey({...advertising,sku:'other-sku'}));
  assert.notEqual(publishedFinanceEntryKey(advertising),publishedFinanceEntryKey({...advertising,month:'2026-11'}));
});

test('published advice matches only scoped ledger ASINs and named fees, retaining reversals and pending rows',()=>{
  const {basis,entries}=publishedFinanceAdviceEvidence(
    {action:'核查 '+prodA+' 的商品采购、头程、退款和仓储费用。'},
    [line(),line({asin:prodB}),line({sid:'2'}),line({month:'2026-11'}),line({currency:'GBP'})],scope);
  assert.equal(basis,'mentioned-accounts');
  assert.deepEqual(entries.map(({sid,asin,fee,amount,missing})=>[sid,asin,fee,amount,missing]),[
    ['1',prodA,'purchase',25,1],['1',prodA,'head',4,0],
    ['1',prodA,'storage',2.08,0],['1',prodA,'refund',12,0],
  ]);
  assert.equal(entries.find(x=>x.fee==='refund').rows[0].sourceId,'SN-refund');
  assert.equal(entries.find(x=>x.fee==='storage').rows[0].sourceId,'SN-storage');
});

test('a named but absent ASIN or fee does not borrow an unrelated voucher',()=>{
  assert.equal(publishedFinanceAdviceEvidence({action:'核查 '+prodB+' 的仓储。'},[line()],scope).entries.length,0);
  assert.equal(publishedFinanceAdviceEvidence({action:'核查长期仓储。'},[line()],scope).entries.length,0);
  assert.equal(publishedFinanceAdviceEvidence({action:'核查尾程配送。'},[line()],scope).entries.length,0);
  const generic=publishedFinanceAdviceEvidence({action:'核对账目。'},[line()],scope);
  assert.equal(generic.basis,'ledger-context');
  assert.equal(generic.entries[0].fee,'purchase');
  const advertising=publishedFinanceAdviceEvidence({action:'复核广告投放效果。'},[line()],scope);
  assert.deepEqual(advertising.entries.map(x=>x.fee),['ads']);
});

test('a named SKU and a specific freight leg exclude other products and the other leg',()=>{
  const other=line({asin:prodB,sku:'OTHER-SKU',costSources:[
    {type:'head',order:'SN-other',reference:'SN-other',amount:50},
  ]});
  const original=line();
  original.costSources.push({type:'fulfillment',order:'SN-order',reference:'SN-tail',amount:16});
  const checked=publishedFinanceAdviceEvidence({action:'核对 fixture-item 的头程运费。'},[original,other],scope);
  assert.deepEqual(checked.entries.map(({asin,fee,amount})=>[asin,fee,amount]),[[prodA,'head',4]]);
});
