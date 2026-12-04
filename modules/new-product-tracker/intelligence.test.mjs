import test from 'node:test';
import assert from 'node:assert/strict';
import {evolveTrackerThreshold,summarizeTrackerCycle,addTrackerModelSummary} from '../../ai-data-analysis/tracker-intelligence.mjs';

const day=86_400_000;
const from='2026-11-01',to='2026-11-15';
const snapshot=(syncedAt='2026-11-15T08:30:00Z')=>({from,to,syncedAt,metrics:{currency:'$'},modules:{daily:{rows:
  Array.from({length:15},(_,i)=>{
    const before=i<7,partial=i===14;
    return {date:new Date(Date.parse(from)+i*day).toISOString().slice(0,10),order_items:partial?200:before?3:1,
      sessions_total:before?40:22,spend:before?10:18,ad_order_quantity:before?2:0,ad_sales_amount:before?40:10,
      bsr:[{level:'major',category:'Home',rank:before?100:160}]};
  })}}});

test('自动总结排除最后一个未结日，P0 优先，BSR 按同类目样本判断',()=>{
  const result=summarizeTrackerCycle(snapshot(),null,to);
  assert.equal(result.comparison.recent[1],'2026-11-14');
  assert.deepEqual(result.alerts.map(a=>[a.priority,a.topic]),[['P0','orders'],['P0','ads'],['P1','traffic'],['P1','bsr']]);
  assert.equal(result.alerts[0].evidence[0].value,7);
  assert.equal(result.model.status,'queued');
  const incomplete=snapshot();
  incomplete.modules.daily.rows=incomplete.modules.daily.rows.filter((row,i)=>i<7);
  assert.equal(summarizeTrackerCycle(incomplete,null,to).alerts.length,0);
});

test('保留经验证的同周期 AI 总结，模型未配置时仍输出规则，验证不要求广告写入',async()=>{
  const first=summarizeTrackerCycle(snapshot(),null,to);
  assert.deepEqual(await addTrackerModelSummary(snapshot(),()=>null),{status:'unconfigured'});
  const model=await addTrackerModelSummary(snapshot(),input=>{
    assert.match(input,/2026-11-14/);
    return {text:JSON.stringify({findings:[{topic:'orders',insight:'订单走弱',action:'核查商品流量',evidence:['orders','sessions']}]})};
  });
  assert.equal(model.status,'ready');
  const next=summarizeTrackerCycle(snapshot('2026-11-15T21:30:00Z'),{...first,model},to);
  assert.deepEqual(next.model,model);assert.equal(next.cycles.length,1);
});

test('样本不足不进化，训练和留出跨周分离，晋级后同一留出窗不重复变更',()=>{
  const cycle=position=>[100,65,100,50,50,100][position%6];
  const weeks=Array.from({length:17},(_,i)=>({end:new Date(Date.parse('2026-07-19')+i*7*day).toISOString().slice(0,10),orders:cycle(i)}));
  const empty={from,to,modules:{daily:{rows:[]}}};
  const cold=evolveTrackerThreshold({weeks:weeks.slice(0,8)},empty);
  assert.equal(cold.version,1);assert.equal(cold.holdout.decision,'collecting');
  const evolved=evolveTrackerThreshold({weeks},empty);
  assert.ok(evolved.samples>=10);
  assert.equal(evolved.holdout.decision,'promoted');
  assert.equal(evolved.threshold,.4);assert.equal(evolved.version,2);
  assert.ok(evolved.holdout.candidate.falseAlarms<evolved.holdout.baseline.falseAlarms);
  const repeated=evolveTrackerThreshold(evolved,empty);
  assert.equal(repeated.version,2);assert.equal(repeated.history.length,1);
});
