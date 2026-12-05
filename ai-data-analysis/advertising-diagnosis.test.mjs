import assert from 'node:assert/strict';
import test from 'node:test';
import {adDiagnosisScope,amazonProductUrl,diagnosisOptions,diagnosisPrompt,parseDiagnosisDecision,summarizeDiagnosisTerms} from './advertising-diagnosis.mjs';
import {entityKey,scoped,totals} from './advertising-metrics.mjs';
import {fullAbaWeek,productDiagnosisEvidence} from './shared/advertising-diagnosis-evidence.mjs';
import {advertisingAbaKeywords} from './shared/advertising-aba-keywords.mjs';
import {abaTermsPath} from './shared/lingxing.mjs';

const scope={sid:'5',start:'2026-11-01',end:'2026-11-20',basis:'keyword'};
const row={profile:'36',campaign:'52',group:'68',keyword:'70',impressions:100,clicks:10,orders:2,spend:7,sales:20};
const allRows=[row,{...row,keyword:'71',clicks:30,orders:1},{...row,group:'69',keyword:'72'},{...row,profile:'37'}];
const abaWeek={start:'2026-11-08',end:'2026-11-14'};

const abaEntity=(word,volume=1000,country='US',period=abaWeek,asin='B000000002')=>({country,searchTerm:word,trends:[{
  reportFromDate:period.start,reportToDate:period.end,searchFrequencyRank:90,weeklySearchVolume:volume,
  topAsins:[{asin,clickShare:'0.125',conversionShare:'0.181'}]}]});

function localSnapshot(){
  const files=new Map();
  return {files,async read(file){if(!files.has(file))throw Object.assign(Error('missing'),{code:'ENOENT'});
    return structuredClone(files.get(file));},async write(file,value){files.set(file,structuredClone(value));}};
}

test('diagnosis uses the advertising snapshot and isolates profiles, hierarchy and report basis',()=>{
  for(const [i,level] of ['campaign','group','keyword'].entries()){
    const filters=Object.fromEntries(['campaign','group','keyword'].slice(0,i+1).map(key=>[key,entityKey(row,key)]));
    const selection=adDiagnosisScope({scope,filters,allRows,retrievedAt:'2026-11-20T09:00:00Z'});
    assert.equal(selection.context.profile,'36');
    assert.equal(selection.context.keyword,level==='keyword'?'70':'');
    assert.equal(selection.breakdown.at(-1).facts.clicks,totals(scoped(allRows,filters)).clicks);
    assert.equal(selection.breakdown[0].facts.clicks,50);
    if(level!=='campaign')assert.equal(selection.breakdown[1].facts.cvr,7.5);
  }
  assert.equal(adDiagnosisScope({scope,filters:{campaign:'["37","99"]'},allRows}),null);
  assert.equal(amazonProductUrl('US','B000000001'),'https://www.amazon.com/dp/B000000001');
  assert.equal(amazonProductUrl('US','/a'),null);
});

test('search term shares weight clicks, exclude ASINs and preserve missing denominators',()=>{
  const word=(query,clicks,orders)=>({...row,query,clicks,orders});
  const terms=summarizeDiagnosisTerms([word(' Blue Mug ',10,1),word('blue mug',30,2),word('big mug',10,1),word('B000000001',1000,12)]);
  assert.equal(terms.count,2);
  assert.equal(terms.clicks,50);
  assert.equal(terms.words[0].clickShare,80);
  assert.equal(terms.words[0].cvr,7.5);
  const missing=summarizeDiagnosisTerms([word('one',null,0),word('two',3,0)]);
  assert.equal(missing.clicks,null);
  assert.equal(missing.words[0].clickShare,null);
  assert.equal(missing.words[0].cvr,0);
});

test('ABA reports use one complete Sunday–Saturday week inside the ad period',()=>{
  assert.deepEqual(fullAbaWeek('2026-11-01','2026-11-20'),{start:'2026-11-08',end:'2026-11-14'});
  assert.deepEqual(fullAbaWeek('2026-11-08','2026-11-14'),{start:'2026-11-08',end:'2026-11-14'});
  assert.equal(fullAbaWeek('2026-11-09','2026-11-14'),null);
});

test('AI can prioritize verified claims and actions, and cannot supply unsupported sections or omit all ad signals',()=>{
  const breakdown=[{level:'keyword',name:'example',facts:{orders:9,clicks:99,cvr:9.09,acos:41,roas:2.44}}];
  const cards=[{id:'3',data:{orderItems:36,sessions:800,orderRate:4.5}},
    {id:'4',data:{ranks:[{category:'Mugs',rank:20}]}},
    {id:'5',data:{clicks:95,orders:9,words:[{query:'pink mug',clicks:30,orders:1,cvr:100/30}]}},
    {id:'7',status:'unavailable',data:null}];
  const options=diagnosisOptions({scope,breakdown,cards,matureThrough:'2026-11-25'});
  assert.match(options.find(o=>o.id==='conversion-scopes').detail,/36 单 ÷ 800 Sessions = 4.5%/);
  assert.match(options.find(o=>o.id==='rank-context').detail,/Mugs #20/);
  const input=JSON.stringify({findings:['term-difference','conversion-scopes','rank-context','market-coverage'],actions:['term-difference']});
  const validation=parseDiagnosisDecision(input,options);
  assert.match(validation.findings[0].detail,/其余文本词 8 单 ÷ 65 次点击 = 12.31%/);
  assert.throws(()=>parseDiagnosisDecision('{"findings":["estimated-ad-share"],"actions":["market-coverage"]}',options),/无法核对/);
  assert.throws(()=>parseDiagnosisDecision('{"findings":["rank-context"],"actions":["market-coverage"]}',options),/无法核对/);
  assert.throws(()=>parseDiagnosisDecision('{"findings":["term-difference"],"actions":["rank-context"]}',options),/无法核对/);
});

function fixture({abaFailure=false,crossGroup=false,fallback=false,xiyou}={}){
  const asin='B000000001',sku='example-one',calls=[];
  const identity={profile_id:36,campaign_id:'52',ad_group_id:'68'};
  const metric={impressions:100,clicks:10,orders:2,spends:'7',sales:'20'};
  const performance={data:{list:[{asins:[{sid:5,asin}],sids:[5],sessions_total:70,page_views_total:90,order_items:7,volume:8,
    amount:'90',currency_code:'USD',rank_category:'Home & Kitchen',cate_rank:900,small_cate_rank:[{category:'Mugs',rank:20}],
    ranking_update_time:'2026-11-21 08:00:00'}]}};
  const client={async business(tool,params){
    calls.push([tool,params]);
    if(tool==='ad_auth_shops')return [{sid:5,profile_id:36,store_country:'US'}];
    if(tool==='ad_campaign_product_report')return {recordsFiltered:1,data:[{profile_id:null},
      {...identity,...metric,asin,sku,ad_group_id:crossGroup?'69':'68'}]};
    if(tool==='erp_listing')return {data:{list:[{store_id:5,asin,msku:'other',item_name:'Other variant'},
      {store_id:5,asin,msku:sku,item_name:'Exact listing',listing_price:'25.99',listing_price_currency_code:'USD'}]}};
    if(tool==='query_product_performance_asin_lists'){
      if(fallback)throw new Error('MCP unavailable');
      return performance;
    }
    if(tool==='ad_campaign_search_term_report')return {recordsFiltered:3,data:[{profile_id:null},
      {...identity,...metric,keyword_id:'70',query:'blue mug',record_id:'1'},
      {...identity,...metric,keyword_id:'71',query:'other',record_id:'2'},
      {...identity,...metric,keyword_id:'70',query:'blue large mug',record_id:'3',clicks:5,orders:0}]};
    if(tool==='advertising_ad_analyze_keyword')return {data:{total:1,list:[{...metric,keyword_text:'blue mug'}]}};
    throw new Error('Unexpected MCP '+tool);
  }};
  const providers={freightApi:()=>({async read(path,params){
    calls.push([path,params]);
    if(path!==abaTermsPath)return performance;
    throw Error('ABA must not call the Lingxing API');
  }})};
  const now=()=>Date.parse('2026-11-30T10:00:00Z');
  const abaKeywords=advertisingAbaKeywords({...localSnapshot(),now,async xiyou(tool,args){
    calls.push([tool,args]);
    if(abaFailure)throw Error('西柚连接失败');
    return xiyou?xiyou(tool,args):{entities:[abaEntity('blue mug',1000,'US',abaWeek,asin)]};
  }});
  const evidence=productDiagnosisEvidence({client,providers,xiyou,abaKeywords,now});
  async function get(params={},method='GET'){
    const url=new URL('http://localhost/api/advertising/product-diagnosis?'+new URLSearchParams({...scope,profile:'36',campaign:'52',group:'68',keyword:'70',...params}));
    let result;
    assert.equal(await evidence.handle({method,headers:{}},url,(code,body)=>{result={code,body};},{shops:[{sid:5,site:'US',currency:'USD'},{sid:6}]}),true);
    return result;
  }
  return {get,calls,asin,sku};
}

test('diagnosis verifies scope, traces listing and BSR and never equates the different conversion rates',async()=>{
  const {get,calls,asin,sku}=fixture();
  const base=await get();
  assert.equal(base.code,200);
  assert.deepEqual(base.body.association.data.candidates.map(p=>[p.asin,p.sku]),[[asin,sku]]);
  assert.equal(calls.length,2);
  assert.equal((await get({asin,sku:'other'})).code,409);
  const {code,body}=await get({asin,sku});
  assert.equal(code,200);
  assert.equal(calls.filter(([tool])=>tool==='ad_campaign_product_report').length,1);
  const cards=Object.fromEntries(body.steps.map(c=>[c.id,c]));
  assert.equal(cards[2].data.title,'Exact listing');
  assert.equal(cards[3].data.orderRate,10);
  assert.equal(cards[4].period,null);
  assert.deepEqual(cards[4].data.ranks.map(r=>r.rank),[900,20]);
  assert.equal(cards[5].data.clicks,15);
  assert.deepEqual(cards[5].data.words.map(w=>w.query),['blue mug','blue large mug']);
  assert.ok(Math.abs(cards[7].data.rows[0].conversionShare-18.1)<1e-9);
  assert.equal(cards[8].status,'missing');
  assert.equal(body.product.facts.cvr,20);
  assert.equal(calls.find(([tool])=>tool==='get_keyword_aba_trends')[1].start_week,'2026-11-08');
  assert.equal(calls.some(([tool])=>tool===abaTermsPath),false);
  assert.equal(calls.find(([tool])=>tool==='query_product_performance_asin_lists')[1].currency_code,'USD');
  const prompt=diagnosisPrompt({scope:body.context,breakdown:[],product:body.product,cards:[body.association,...body.steps]});
  const sent=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
  assert.ok(prompt.length<8000);
  assert.match(prompt,/禁止直接相减/);
  assert.equal(sent.steps.at(-1).status,'missing');
});

test('blocks mismatched accounts, scope and method without pulling unrelated data',async()=>{
  const {get,calls}=fixture({crossGroup:true});
  assert.equal((await get({sid:'6'})).code,403);
  assert.equal((await get({basis:'product'})).code,400);
  assert.equal((await get({},'POST')).code,405);
  assert.equal(calls.length,1);
  assert.equal((await get()).body.association.status,'unavailable');
  assert.equal((await get({asin:'B000000001',sku:'example-one'})).code,409);
});

test('partial failures preserve MCP evidence and expose fallback API provenance',async()=>{
  const {get,asin,sku}=fixture({fallback:true,abaFailure:true});
  const {body}=await get({asin,sku});
  const cards=Object.fromEntries(body.steps.map(c=>[c.id,c]));
  assert.equal(cards[3].source.channel,'API');
  assert.equal(cards[7].status,'unavailable');
  assert.equal(cards[7].data,null);
  assert.equal(cards[5].status,'ok');
});

test('Xiyou supplies the local ABA records and preserves the natural score denominator in the same ad scope',async()=>{
  const selected='B000000001';
  async function xiyou(tool,args){
    assert.equal(args.country,'US');
    if(tool==='get_keyword_aba_trends'){
      assert.equal(args.start_week,'2026-11-08');
      assert.equal(args.end_week,'2026-11-14');
      assert.ok(args.keywords.includes('blue mug'));
      return {entities:[{country:'US',searchTerm:'blue mug',trends:[{reportFromDate:'2026-11-08',reportToDate:'2026-11-14',
        searchFrequencyRank:90,weeklySearchVolume:1000,topAsins:[{asin:'B000000002',clickShare:'0.125',conversionShare:'0.15'}]}]}]};
    }
    assert.equal(args.asin,selected);
    assert.equal(args.start_date,'2026-11-01');
    assert.equal(args.end_date,'2026-11-20');
    if(tool==='get_asin_keywords_daily')return {queryPeriod:{startDate:args.start_date,endDate:args.end_date},
      searchTermCount:[{type:'organic',count:4}],list:[{country:'US',searchTerm:'blue mug',
        trafficSummary:{traffic:{organic:50},trafficRatio:{organic:0.25}}}]};
    assert.equal(tool,'get_asin_traffic_trends');
    return {country:'US',asin:selected,trends:Array.from({length:20},(_,i)=>({date:'2026-11-'+String(i+1).padStart(2,'0'),summaryTraffic:{organic:10}}))};
  }
  const {get,asin,sku}=fixture({xiyou});
  const {code,body}=await get({asin,sku});
  assert.equal(code,200);
  const cards=Object.fromEntries(body.steps.map(c=>[c.id,c]));
  assert.equal(cards[7].source.provider,'西柚洞察');
  assert.equal(cards[7].data.storage.mode,'synced');
  assert.equal(cards[7].data.rows[0].clickShare,null);
  assert.equal(cards[7].data.rows[0].reportedAsin,false);
  assert.equal(cards[7].data.rows[0].leaders[0].clickShare,12.5);
  assert.equal(cards['8a'].data.organicScore,200);
  assert.equal(cards['8a'].data.rows[0].share,25);
  assert.equal(cards[8].status,'missing');
  const options=diagnosisOptions({breakdown:[],cards:body.steps,scope:body.context,matureThrough:body.matureThrough});
  assert.throws(()=>parseDiagnosisDecision('{"findings":["market-coverage"],"actions":["market-coverage"]}',options),/无法核对/);
  assert.equal(parseDiagnosisDecision('{"findings":["market-benchmark","organic-benchmark"],"actions":["market-coverage"]}',options)
    .findings[1].steps[0],'8a');
});

test('ABA snapshots persist across readers, merge overlapping keyword requests and retain the previous version on partial sync',async()=>{
  const disk=localSnapshot();
  let seconds=Date.parse('2026-11-21T10:00:00Z'),callCount=0,mode='normal';
  const make=()=>advertisingAbaKeywords({...disk,now:()=>seconds,async xiyou(tool,params){
    assert.equal(tool,'get_keyword_aba_trends');
    assert.equal(params.country,'US');
    callCount++;
    if(mode==='offline')throw Error('upstream unavailable');
    const valid=params.keywords.filter(query=>mode!=='partial'||query==='blue mug');
    return {entities:[...valid.map(query=>abaEntity(query,mode==='partial'?2000:1000)),
      abaEntity('black mug',99999,'CA'),abaEntity('other',99999,'US',{start:'2026-11-15',end:'2026-11-21'})]};
  }});
  const params={country:'US',period:abaWeek};
  const lookup=make();
  await Promise.all([lookup({...params,keywords:[' Blue Mug ']}),lookup({...params,keywords:['blue mug','black mug']})]);
  assert.equal(disk.files.size,1);
  assert.equal([...disk.files.values()][0].records.length,2);
  const next=await make()({...params,keywords:['black mug','blue mug']});
  assert.equal(callCount,2);
  assert.equal(next.storage.mode,'saved');
  assert.deepEqual(next.records.map(record=>[record.query,record.searchVolume]),[['black mug',1000],['blue mug',1000]]);
  seconds+=1000;
  mode='partial';
  const partial=await lookup({...params,keywords:['black mug','blue mug'],refresh:true});
  assert.deepEqual(partial.storage,{mode:'previous',syncedCount:1,retainedCount:1});
  assert.deepEqual(partial.records.map(row=>row.searchVolume),[1000,2000]);
  assert.notEqual(partial.records[0].retrievedAt,partial.records[1].retrievedAt);
  mode='offline';
  const failed=await lookup({...params,keywords:['black mug','blue mug'],refresh:true});
  assert.match(failed.syncError,/同步失败/);
  assert.deepEqual(failed.records,partial.records);
  assert.equal(failed.storage.syncedCount,0);
});
