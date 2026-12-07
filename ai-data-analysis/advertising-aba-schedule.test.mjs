import assert from 'node:assert/strict';
import test from 'node:test';
import {Readable} from 'node:stream';
import {abaForReview,abaShareEvidence} from './advertising-aba-ui.mjs';
import {abaWeekFromStart,advertisingAbaKeywords} from './shared/advertising-aba-keywords.mjs';
import {createAbaSchedule,recentAbaWeek} from './shared/advertising-aba-schedule.mjs';

function fixture(){
  const files=new Map(),calls=[];
  let clock=Date.parse('2026-11-22T08:00:00Z'),offline=false;
  const now=()=>clock;
  const access={async read(file){if(!files.has(file))throw Object.assign(Error('missing'),{code:'ENOENT'});return structuredClone(files.get(file));},
    async write(file,value){files.set(file,structuredClone(value));},async list(){return [...files.keys()];},now};
  const store=advertisingAbaKeywords({...access,async xiyou(tool,request){
    calls.push([tool,request]);
    if(offline)throw Error('upstream offline');
    return {entities:request.keywords.map(searchTerm=>({country:request.country,searchTerm,trends:[{
      reportFromDate:request.start_week,reportToDate:request.end_week,searchFrequencyRank:98,weeklySearchVolume:441,
      topAsins:[{asin:'B000000001',clickShare:'0.125',conversionShare:'0.25'}]}]}))};
  }});
  const schedule=()=>createAbaSchedule({store,...access});
  async function http(instance,method,args){
    const query=method==='GET'?'?'+new URLSearchParams(args):'';
    const request=Object.assign(Readable.from([Buffer.from(JSON.stringify(args))]),{method,headers:{'content-type':'application/json'}});
    let received;
    assert.equal(await instance.handle(request,new URL('http://127.0.0.1/api/advertising/aba'+query),(status,body)=>{
      received={status,body};
    },{shops:[{sid:'123',site:'US'},{sid:'456',site:'CA'}]}),true);
    return received;
  }
  return {schedule,http,store,calls,clock:value=>{clock=Date.parse(value);},offline:value=>{offline=value;}};
}

test('latest completed ABA week uses market Sunday boundaries including DST changes',()=>{
  assert.equal(recentAbaWeek('US',Date.parse('2026-11-22T07:59:59Z')).start,'2026-11-08');
  assert.equal(recentAbaWeek('US',Date.parse('2026-11-22T08:00:00Z')).start,'2026-11-15');
  assert.equal(recentAbaWeek('JP',Date.parse('2026-11-22T07:59:59Z')).start,'2026-11-15');
  assert.equal(recentAbaWeek('US',Date.parse('2026-03-15T07:00:00Z')).start,'2026-03-08');
  assert.equal(abaWeekFromStart('2026-02-29'),null);
});

test('weekly synchronization survives restarts, retries failures and retains same-site historical records',async()=>{
  const f=fixture(),schedule=f.schedule();
  const args={sid:'123',start:'2026-11-01',end:'2026-12-01',keyword:'blue mug'};
  await f.store({country:'US',period:abaWeekFromStart('2026-11-08'),keywords:['Blue Mug','blue mug']});
  await Promise.all([schedule.tick(),schedule.tick()]);
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1][1].start_week,'2026-11-15');
  assert.deepEqual(f.calls[1][1].keywords,['blue mug']);
  const restarted=f.schedule();
  await restarted.tick();
  assert.equal(f.calls.length,2);
  const initial=(await f.http(restarted,'GET',args)).body;
  assert.equal(initial.period.start,'2026-11-15');
  assert.equal(initial.weekly.lastSuccessWeek.start,'2026-11-15');
  f.clock('2026-11-29T08:00:00Z');f.offline(true);
  await restarted.tick();
  const failed=(await f.http(restarted,'GET',args)).body;
  assert.equal(failed.requested.start,'2026-11-22');
  assert.equal(failed.weekly.lastSuccess,initial.weekly.lastSuccess);
  assert.match(failed.weekly.error,/同步失败/);
  assert.deepEqual(failed.record,initial.record);
  assert.equal(abaForReview(failed).写入时间,failed.record.retrievedAt);
  assert.deepEqual(abaForReview(failed).报告周,failed.period);
  assert.equal(f.calls.length,3);
  await restarted.tick();
  assert.equal(f.calls.length,3);
  f.offline(false);f.clock('2026-11-29T14:00:00Z');
  await restarted.tick();
  const current=(await f.http(restarted,'GET',args)).body;
  assert.equal(current.period.start,'2026-11-22');
  assert.equal(current.weekly.error,'');
  assert.equal(f.calls.length,4);
  assert.equal((await f.http(restarted,'GET',{...args,sid:'456'})).body.record,null);
});

test('manual refresh and historical backfill retain per-keyword status and share pure reads with AI',async()=>{
  const f=fixture(),schedule=f.schedule();
  assert.equal((await f.http(schedule,'POST',{sid:'123',keyword:'blue mug',week:'2026-11-22'})).status,400);
  assert.equal((await f.http(schedule,'POST',{sid:'123',keyword:'blue mug',week:'2026-11-09'})).status,400);
  const historical={sid:'123',keyword:'Blue Mug',week:'2026-11-01'};
  assert.equal((await f.http(schedule,'POST',historical)).body.synced,1);
  const args={sid:'123',start:'2026-11-01',end:'2026-11-07',keyword:'blue mug'};
  const keywordPage=(await f.http(schedule,'GET',args)).body;
  const aiPage=abaForReview((await f.http(schedule,'GET',args)).body);
  assert.equal(f.calls.length,1);
  assert.equal(keywordPage.record.rank,aiPage.ABA排名);
  assert.equal(keywordPage.record.searchVolume,aiPage.市场周搜索量);
  assert.match(abaShareEvidence(keywordPage),/<td>12\.5%<\/td><td>25%<\/td><td>西柚洞察 · get_keyword_aba_trends<\/td><td>2026-11-01 至 2026-11-07<\/td>/);
  assert.equal(keywordPage.manual.lastSuccess,keywordPage.record.retrievedAt);
  f.offline(true);
  assert.match((await f.http(schedule,'POST',historical)).body.error,/同步失败/);
  const failed=(await f.http(schedule,'GET',args)).body;
  assert.equal(failed.manual.lastSuccess,keywordPage.manual.lastSuccess);
  assert.deepEqual(failed.record,keywordPage.record);
  assert.equal((await f.http(schedule,'GET',{...args,keyword:'other mug'})).body.manual,null);
  f.offline(false);
  const recent=(await f.http(schedule,'POST',{sid:'123',keyword:'blue mug'})).body;
  assert.equal(recent.week.start,'2026-11-15');
  assert.equal(recent.synced,1);
});

test('review displays every source ASIN in provider order and keeps share rows out of model input',()=>{
  const result={source:{provider:'西柚洞察',tool:'get_keyword_aba_trends'},country:'US',period:abaWeekFromStart('2026-11-08'),
    record:{query:'blue mug',leaders:[{asin:'B000000001',clickShare:18.35,conversionShare:13.21},
      {asin:'B000000002',clickShare:8.129999999999999,conversionShare:3.47},
      {asin:'B000000003',clickShare:6.45,conversionShare:6.55},
      {asin:'B000000004',clickShare:0,conversionShare:null}]}};
  const markup=abaShareEvidence(result);
  const shares=[...markup.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td>([^<]+)<\/td><td>([^<]+)<\/td><td>([^<]+)<\/td>/g)]
    .map(row=>row.slice(1));
  assert.deepEqual(shares,[['B000000001','18.35%','13.21%'],['B000000002','8.13%','3.47%'],
    ['B000000003','6.45%','6.55%'],['B000000004','0%','—']].map(row=>
    [...row,'西柚洞察 · get_keyword_aba_trends','2026-11-08 至 2026-11-14']));
  assert.doesNotMatch(markup,/前三|排名/);
  assert.doesNotMatch(JSON.stringify(abaForReview(result)),/B000000001|clickShare|conversionShare|头部商品/);
  assert.equal(abaShareEvidence(null),'');
  assert.match(abaShareEvidence({...result,record:{...result.record,leaders:[]}}),/暂无 ASIN 份额记录/);
});
