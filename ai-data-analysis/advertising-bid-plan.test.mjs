import {test} from 'node:test';
import assert from 'node:assert/strict';
import {economics,bidPlan,planKey,segments} from './advertising-bid-plan.mjs';

const good={clicks:100,orders:8,spend:100,sales:800};
const draft={base:1,target:4,top:{...good,uplift:10},business:{...good,sales:160,uplift:15},
  video:{...good,bid:1},audience:{...good,uplift:0}};
test('目标由销售额和点击计算，企业购、受众及视频分别试算且不重复加总',()=>{
  const {summary,rows,first}=bidPlan(good,draft);
  assert.equal(summary.limit,2);
  assert.equal(summary.roas,8);
  assert.equal(rows.length,segments.length);
  assert.deepEqual(rows.map(r=>r.next),[15,null,null,5,5,1.05]);
  assert.equal(first.id,'business');
  assert.equal(rows[0].current,1.1);
  assert.equal(rows[3].limit,.4);
  assert.equal(rows[4].current,1);
});
test('空白、零单、小样本、异常报表和缺少目标均不能触发加价',()=>{
  for(const input of [{clicks:''},{orders:0,sales:0},{orders:2},{clicks:19},{spend:null},{sales:-1},
    {clicks:21.1},{uplift:901},{uplift:''},{orders:0},{sales:0}]){
    assert.equal(bidPlan(good,{...draft,top:{...draft.top,...input}}).rows[0].next,null);
  }
  for(const target of [null,'',0,-1,Infinity])assert.equal(bidPlan(good,{...draft,target}).first,undefined);
  assert.equal(bidPlan(good,draft,true).first,undefined);
  assert.equal(bidPlan(good,{base:1.005,target:4,top:draft.top}).first,undefined);
  assert.equal(economics({...good,sales:null},4).limit,null);
  assert.equal(bidPlan(good,{base:1,target:4}).first,undefined);
});
test('ROAS 未达标时不加价，视频遵循币种精度，位置不得越过零和上限',()=>{
  const rows=bidPlan(good,{...draft,top:{...good,uplift:0,spend:300},rest:{...good,uplift:900,sales:1e5},
    detail:{...good,sales:10,uplift:0},video:{...good,bid:100}},false,0).rows;
  assert.equal(rows[0].next,null);
  assert.equal(rows[1].next,null);
  assert.equal(rows[2].next,null);
  assert.equal(rows[5].next,90);
});
test('切换店铺、日期、报表、对象、币种或版本必须隔离输入',()=>{
  const report={scope:{sid:'1',start:'a',end:'b',basis:'keyword'},filters:{campaign:'c',group:'g',keyword:'k'},currency:'USD',retrievedAt:'v1'};
  for(const field of ['scope','filters'])for(const key of Object.keys(report[field])){
    assert.notEqual(planKey(report),planKey({...report,[field]:{...report[field],[key]:'other'}}));
  }
  for(const field of ['currency','retrievedAt'])assert.notEqual(planKey(report),planKey({...report,[field]:'other'}));
});
