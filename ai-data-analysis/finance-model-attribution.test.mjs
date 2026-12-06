import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAnalysisSnapshot,buildLlmPayload,parseAndVerifyAiResponse,recheckFinanceCostEvidence,requestFinanceAnalysis} from './finance-ai.mjs';

const scope={month:'2026-12',sid:'101',currency:'USD'}, asin='B000000001';
const lines=[{...scope,asin,sku:'TEST-SKU',costSources:[
  {type:'purchase',asin,order:'LOCAL-PURCHASE',amount:20},{type:'head',asin,order:'LOCAL-HEAD',amount:5},
]}];
const rows=['LOCAL-ORDER-A','LOCAL-ORDER-B','LOCAL-ORDER-C'].flatMap((order,i)=>[
  {type:'sales',amount:i===0?68.2:34.1},{type:'fulfillment',amount:i===0?-14.38:-7.19},
  {type:'platform',amount:i===0?-10.24:-5.12},
].map(row=>({...row,sid:scope.sid,order,kind:'backfill'})));
const comparison={before:{profit:30.38,netSales:1261.39},after:{profit:117.54,netSales:1397.79},
  profitDelta:87.16,backfill:87.16,reconciled:87.16,unattributed:0,rows};
const costGaps={purchase:[{status:'零值待核',recognizedSale:true},{status:'金额待补'}],
  head:[{status:'零值待核',recognizedSale:true},{status:'零值待核',recognizedSale:true}]};
const snapshot=(baseline=comparison)=>buildAnalysisSnapshot({scope,lines,summary:{profit:117.54,netSales:1397.79},
  review:{comparison:baseline,costGaps}});
const packet=snap=>JSON.parse(buildLlmPayload(snap,undefined,{requireEvidence:true}).payload.input);
function response(input,changes={}) {
  return {...input.requiredAttribution,recommendations:[{id:'rec-source',judgment:'核对采购与头程',
    scope:asin,action:'建议按 ASIN 核对采购及头程。',uncertainty:'部分金额待核。',reviewDate:'2027-01-01',
    metricRefs:['FIN.PROFIT'],citedValues:{'FIN.PROFIT':117.54},evidence:{id:'A1',fee:'purchase',amount:20},
    additionalEvidence:[{id:'A1',fee:'head',amount:5}],
    expectedEffect:{metricId:'FIN.PROFIT',baseline:117.54,predictedMin:110,predictedMax:120},...changes}]};
}
function mock(answers,calls) {
  return async (_url,options)=>{
    const input=JSON.parse(JSON.parse(options.body).input);
    const i=calls.push(input)-1;
    assert.ok(i<answers.length,'unexpected extra generation');
    return Response.json({model:'fixture',text:JSON.stringify(answers[i](input))});
  };
}

test('raw attribution reconciles three anonymized vouchers, signed amounts and separate cost gaps',()=>{
  const cur=snapshot(),input=packet(cur),a=input.requiredAttribution;
  assert.match(a.summary,/3 笔补账订单对利润的影响为 \$87\.16/);
  assert.match(a.summary,/采购待核 1 项零值、1 项缺金额。头程待核 2 项零值、0 项缺金额/);
  assert.deepEqual(a.attribution.backfillEvidence.map(r=>r.impact),[43.58,21.79,21.79]);
  assert.deepEqual(a.attribution.bookingByAccount,{sales:136.4,fulfillment:-28.76,platform:-20.48});
  assert.ok(!JSON.stringify(input).includes('LOCAL-'));
  const raw=JSON.stringify(response(input)),v=parseAndVerifyAiResponse(raw,cur,{requireEvidence:true});
  assert.equal(v.attribution.verified,true);
  assert.equal(v.rawResponse,raw);
  assert.deepEqual(v.items[0].costEvidenceRows.map(x=>[x.asin,x.fee,x.amount]),[[asin,'purchase',20],[asin,'head',5]]);
  const changed=recheckFinanceCostEvidence(v,snapshot(null));
  assert.equal(changed.attribution.verified,false);
  assert.equal(changed.items[0].verified,false);
});

test('misattribution and a reversed range share one full regeneration, which preserves the new raw reply',async()=>{
  const calls=[],notices=[];
  const result=await requestFinanceAnalysis(snapshot(),{requireEvidence:true,onRegenerate:(count,kind)=>notices.push([count,kind]),
    fetchImpl:mock([
      input=>({...response(input,{expectedEffect:{metricId:'FIN.PROFIT',baseline:117.54,predictedMin:130,predictedMax:100}}),
        summary:'利润改善主要来自调价和销售结构调整。'}),
      input=>response(input),
    ],calls)});
  assert.equal(calls.length,2);
  assert.deepEqual(notices,[[0,'attribution']]);
  assert.match(calls[1].retryReview,/原始凭证/);
  assert.ok(!calls[1].repair);
  assert.deepEqual(calls[1].requiredAttribution,calls[0].requiredAttribution);
  assert.equal(result.attributionRepair.verified,true);
  assert.match(result.attributionRepair.rejectedRaw,/销售结构调整/);
  assert.doesNotMatch(result.rawText,/销售结构调整/);
  assert.equal(result.rawText,result.verification.rawResponse);
  assert.equal(result.verification.attribution.verified,true);
  assert.equal(result.verification.stats.verifiedCount,1);
});

test('wrong receipt totals, contradicted cost gaps, unsupported advice and prose outside JSON fail',()=>{
  const cur=snapshot(),input=packet(cur),good=response(input);
  const cases=[
    JSON.stringify({...good,attribution:{...good.attribution,backfillOrders:2}}),
    JSON.stringify({...good,attribution:{...good.attribution,backfillEvidence:[{ref:'V1',impact:87.16}]}}),
    JSON.stringify({...good,attribution:{...good.attribution,pendingCosts:{...good.attribution.pendingCosts,head:{zero:0,missing:0}}}}),
    JSON.stringify(response(input,{action:'建议保持调价策略'})),
    '利润源于结构优化。'+JSON.stringify(good),
  ];
  for(const raw of cases){
    const checked=parseAndVerifyAiResponse(raw,cur,{requireEvidence:true});
    assert.equal(checked.attribution.verified,false);
    assert.equal(checked.stats.verifiedCount,0);
    assert.equal(checked.rawResponse,raw);
  }
});

test('a rejected second reply remains pending and retains both originals without a third request',async()=>{
  const calls=[];
  const result=await requestFinanceAnalysis(snapshot(),{requireEvidence:true,fetchImpl:mock([
    input=>({...response(input),summary:'首轮错误归因'}),
    input=>({...response(input),summary:'第二轮错误归因'}),
  ],calls)});
  assert.equal(calls.length,2);
  assert.equal(result.attributionRepair.verified,false);
  assert.match(result.attributionRepair.rejectedRaw,/首轮错误归因/);
  assert.match(result.rawText,/第二轮错误归因/);
  assert.equal(result.verification.items[0].actionable,false);
  assert.equal(recheckFinanceCostEvidence(result.verification,snapshot()).items[0].verified,false);
});

test('valid attribution with only a reversed interval still uses the existing single slot repair',async()=>{
  const calls=[];
  const result=await requestFinanceAnalysis(snapshot(),{requireEvidence:true,fetchImpl:mock([
    input=>response(input,{expectedEffect:{metricId:'FIN.PROFIT',baseline:117.54,predictedMin:140,predictedMax:130}}),
    input=>response(input,{repairSlot:1}),
  ],calls)});
  assert.equal(calls.length,2);
  assert.equal(calls[1].repair.items[0].repairSlot,1);
  assert.equal(result.rangeRepair.repaired,1);
  assert.equal(result.verification.attribution.verified,true);
  assert.equal(result.verification.items[0].regeneratedRange,true);
});

test('when there is no comparable snapshot the validated original states the historical gap',()=>{
  const cur=snapshot(null),input=packet(cur);
  assert.equal(input.requiredAttribution.attribution.basis,'no_baseline');
  assert.match(input.requiredAttribution.summary,/缺少可比历史快照/);
  assert.equal(parseAndVerifyAiResponse(JSON.stringify(response(input)),cur).attribution.verified,true);
});

test('structured Responses API requests require the receipt facts and leave ordinary model requests unchanged',async()=>{
  const {connections}=await import('./shared/connections.mjs');
  const snap=snapshot(),body=buildLlmPayload(snap,undefined,{requireEvidence:true}).payload;
  const input=JSON.parse(body.input),expected=input.requiredAttribution;
  const recorded=[];
  const providers=connections({OPENAI_API_KEY:'fixture-key',OPENAI_MODEL:'gpt-4.1-mini'},{
    fetchImpl:async(url,options)=>{
      assert.ok(url.endsWith('/v1/responses'));
      const request=JSON.parse(options.body);
      recorded.push(request);
      const text=request.text ? JSON.stringify(response(input,{citedValues:[{id:'FIN.PROFIT',value:117.54}]})) : 'general answer';
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
    },
  });
  const answer=await providers.generate(body.input,undefined,body.format);
  const {format}=recorded[0].text;
  assert.equal(format.type,'json_schema');
  assert.equal(format.strict,true);
  assert.deepEqual(format.schema.properties.summary.enum,[expected.summary]);
  const proof=format.schema.properties.attribution.properties;
  assert.equal(proof.backfillOrders.minimum,3);
  assert.equal(proof.backfill.maximum,87.16);
  assert.equal(proof.backfillEvidence.minItems,3);
  assert.equal(proof.backfillEvidence.items.anyOf[0].properties.impact.minimum,43.58);
  assert.ok(JSON.stringify(recorded[0]).includes('V1'));
  assert.ok(!JSON.stringify(recorded[0]).includes('LOCAL-'));
  const verified=parseAndVerifyAiResponse(answer.text,snap,{requireEvidence:true});
  assert.equal(verified.attribution.verified,true);
  assert.deepEqual(verified.items[0].citedValues,{'FIN.PROFIT':117.54});
  assert.equal(verified.items[0].verified,true);
  await providers.generate('general question');
  assert.ok(!Object.hasOwn(recorded[1],'text'));
});

test('audited malformed responses take priority over legacy successful cache and both originals survive persistence',async()=>{
  const {loadAiState,rememberFinanceAnalysis,saveAiState}=await import('./finance-ai.mjs');
  const cur=snapshot();
  const state=loadAiState(null),scopeKey='scope';
  let data='';
  const storage={getItem:()=>data,setItem:(_key,value)=>{data=value;}};
  const legacy={ok:true,verification:{parsedOk:true,rawResponse:'legacy'}};
  rememberFinanceAnalysis(state,scopeKey,legacy);
  saveAiState(state,storage);
  const result={ok:true,verification:parseAndVerifyAiResponse('truncated second JSON',cur),
    attributionRepair:{verified:false,rejectedRaw:'truncated first JSON'}};
  rememberFinanceAnalysis(state,scopeKey,result);
  saveAiState(state,storage);
  const restored=loadAiState(storage).analysisHistory[0];
  assert.equal(restored.verification.parsedOk,false);
  assert.equal(restored.verification.rawResponse,'truncated second JSON');
  assert.equal(restored.attributionRepair.rejectedRaw,'truncated first JSON');
  assert.equal(restored.verification.attribution.verified,false);
});
