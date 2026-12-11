import test from 'node:test';
import assert from 'node:assert/strict';
import {applyXiyouKeywordRanks,loadTrackerKeywordPeriods} from './tracker-keyword-tracking.mjs';
import {loadSellerSpriteRanks} from './sellersprite-keyword-rank.mjs';

const scope={sid:'1',asin:'B012345678',msku:'ITEM-UK',byAsin:true,start:'2026-11-29',end:'2026-12-08',currency:'GBP',site:'UK'};
const accounts=async()=>({data:[{sid:2,profile_id:'9'},{sid:1,profile_id:'8'},{sid:1,profile_id:'8'}]});
const ad=(campaign,group,patch={})=>({profile_id:8,campaign_id:campaign,ad_group_id:group,asin:scope.asin,sku:scope.msku,sponsored_type:'sp',...patch});

test('西柚只补指定站点 ASIN 的日自然位，保留真实空值和领星优先级',async()=>{
  const [start,end]=['2026-12-07','2026-12-08'],key='window camera';
  const product={...scope,start,end};
  const day=(date,orders)=>({from:date,to:date,searches:[{text:key,orders}],exact:[]});
  const original={version:3,rows:[{from:start,to:end,searches:[{text:key,orders:3},{text:'other term',orders:1}],exact:[]}],
    daily:[day(start,1),day(end,2)],rankHistory:[{text:key,day:start,rank:39,source:'lingxing'}]};
  const requests=[];
  const response=(topic,args)=>{
    requests.push([topic,args]);
    return {asin:scope.asin,country:args.keyword===key?'UK':'US',searchTerm:args.keyword,trends:[
      {date:start,displayPositions:[{displayPosition:'or',totalRank:8}]},
      {date:end,displayPositions:[{displayPosition:'sp',totalRank:1},{displayPosition:'or',totalRank:26}]},
      {date:'2026-12-09',displayPositions:[{displayPosition:'or',totalRank:4}]}]};
  };
  const filled=await applyXiyouKeywordRanks(original,product,response,'2026-12-10T01:00:00Z');
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0].slice(0,1),['get_asin_keyword_rank_trends']);
  assert.deepEqual([requests[0][1].start_date,requests[0][1].end_date],[end,end]);
  assert.deepEqual(filled.daily.map(period=>[period.searches[0].naturalRank,period.searches[0].naturalRankSource,period.searches[0].orders]),
    [[39,undefined,1],[26,'xiyou',2]]);
  assert.equal(filled.rows[0].searches[1].naturalRank,undefined);
  assert.equal(filled.xiyouRankStatus,'partial');
  assert.equal(filled.xiyouRankThrough,end);
  assert.deepEqual(filled.xiyouChecked,[{day:end,terms:[key]}]);
  const previous=await applyXiyouKeywordRanks(filled,product,response);
  assert.equal(requests.length,3);
  assert.equal(requests[2][1].keyword,'other term');
  assert.equal(previous.daily[1].searches[0].naturalRank,26);
});

test('卖家精灵只补同站点 ASIN、已跟踪词和有效的源端排名日期',async()=>{
  const calls=[];
  const actual=await loadSellerSpriteRanks(async args=>{
    calls.push(args);
    return args.cursor?{items:[{keyword:'Precise term',updatedTime:'2026-12-03T03:14:00+00:00',matchedAsins:[{asin:scope.asin,rank:26}]}]}:{
      items:[{keyword:'window camera',updatedTime:'2026-12-01',matchedAsins:[{asin:'B000000000',rank:1},{asin:scope.asin,rank:31}]},
        {keyword:'a word with no date',matchedAsins:[{asin:scope.asin,rank:6}]},{keyword:'another term',updatedTime:'2026-12-01',matchedAsins:[{asin:scope.asin,rank:2}]}],
      page:{hasMore:true,nextCursor:100}};
  },scope,new Set(['window camera','precise term','a word with no date']));
  assert.deepEqual(calls.map(args=>[args.marketplace,args.cursor]),[['UK',0],['UK',100]]);
  assert.deepEqual(actual,[{text:'window camera',day:'2026-12-01',rank:31,source:'sellersprite'},
    {text:'Precise term',day:'2026-12-03',rank:26,source:'sellersprite'}]);
});

test('西柚有效空记录只查一次，损坏日期记录保持待补且重试时不改写广告零值',async()=>{
  const [start,end]=['2026-12-07','2026-12-08'],text='window camera';
  const product={...scope,start,end};
  const rows=[{from:start,to:end,searches:[{text,orders:1}],exact:[]}];
  const daily=[start,end].map(day=>({from:day,to:day,searches:[{text,orders:0,clicks:2}],exact:[]}));
  const payload={asin:scope.asin,country:scope.site,searchTerm:text};
  const prior=await applyXiyouKeywordRanks({version:3,rows,daily},product,async()=>({...payload,trends:[
    null,{date:start,displayPositions:[]},{date:end,displayPositions:{displayPosition:'or',totalRank:12}}
  ]}));
  assert.equal(prior.xiyouRankStatus,'waiting');
  assert.deepEqual(prior.xiyouChecked,[{day:start,terms:[text]}]);
  assert.deepEqual(prior.daily,daily);
  const next=await applyXiyouKeywordRanks(prior,product,async(_tool,args)=>{
    assert.deepEqual([args.start_date,args.end_date],[end,end]);
    return {...payload,trends:[{date:end,displayPositions:[null,{displayPosition:'sp',totalRank:1},{displayPosition:'or',totalRank:12}]}]};
  });
  assert.equal(next.xiyouRankStatus,'ok');
  assert.deepEqual(next.daily[1].searches[0],{text,orders:0,clicks:2,naturalRank:12,rankDate:end,naturalRankSource:'xiyou'});
});

test('关键词取最近30个自然日，较早周仍按周汇总',async()=>{
  const dates=[];
  const report=await loadTrackerKeywordPeriods(async(tool,args)=>{
    if(tool==='ad_campaign_product_report')return {data:[ad('10','21')]};
    if(tool==='ad_campaign_keyword_report')dates.push(args.report_date);
    return {data:[]};
  },{...scope,start:'2026-11-01'},accounts,async()=>[ad('10','21')]);
  assert.equal(report.daily.length,30);
  assert.deepEqual([report.daily[0].from,report.daily.at(-1).to],['2026-11-09','2026-12-08']);
  assert.ok(dates.includes('2026-11-09 - 2026-11-09'));
  assert.ok(dates.includes('2026-11-02 - 2026-11-08'));
  assert.ok(report.rows.some(row=>row.from==='2026-11-02'&&row.to==='2026-11-08'));
});

test('按原经营周切分，只有本品独占广告组中的直接出单词与精确投放词进入报表',async()=>{
  const calls=[];
  const call=async(tool,args)=>{
    calls.push([tool,args]);
    if(tool==='ad_campaign_product_report'){
      assert.equal(args.profile_id,8);assert.equal(args.search_text,undefined);
      const rows=args.campaign_id==='10'?[ad('10','21'),ad('10','22')]:[ad('11','23'),ad('11','23',{asin:'B000000001'})];
      return {data:[{profile_id:null},...rows],recordsFiltered:rows.length};
    }
    if(tool==='ad_campaign_search_term_report'){
      assert.equal(args.asin,scope.asin);assert.deepEqual(args.profile_ids,[8]);assert.equal(args.group_type,'query');
      assert.ok(['21','22'].includes(args.ad_group_id));
      const rows=args.report_date==='2026-12-01 - 2026-12-01'&&args.ad_group_id==='21'?
        [{query:'Window Camera',orders:5,direct_orders:4,impressions:1000,clicks:20,spends:'32.50',direct_sales:'80',searchrank:5015},
        {query:'related purchase',orders:2,direct_orders:0},{query:'B000000001',direct_orders:1},
        {query:'unverified conversion',orders:1}]:args.report_date==='2026-12-03 - 2026-12-03'&&args.ad_group_id==='21'?
        [{query:'window camera',direct_orders:0,impressions:75,clicks:2,spends:0,direct_sales:0},{query:'never ordered',direct_orders:0}]:[];
      return {data:rows.map(row=>({...ad('10',args.ad_group_id),...row})),recordsFiltered:rows.length};
    }
    assert.deepEqual(args.ad_group_id,['21','22']);
    assert.equal(tool,'ad_campaign_keyword_report');assert.deepEqual(args.match_type,['exact']);
    assert.deepEqual(args.profile_ids,[8]);
    const data=args.report_date==='2026-12-01 - 2026-12-01'?
      [{...ad('10','21'),keyword_id:'1',keyword_text:'Window Camera',match_type:'exact',direct_orders:4,impressions:900,clicks:20,spends:'32.50',direct_sales:'80'},
        {...ad('10','22'),keyword_id:'2',keyword_text:'window camera',match_type:'EXACT',direct_orders:1,impressions:150,clicks:5,spends:'2.50',direct_sales:'20'},
        {...ad('10','22'),keyword_id:'3',keyword_text:'Exact Zero',match_type:'exact',direct_orders:0,impressions:0,clicks:0,spends:0,direct_sales:0},
        {...ad('10','22'),keyword_id:'4',keyword_text:'Broad Term',match_type:'broad',direct_orders:11}]:[];
    return {data:[{profile_id:null},...data],recordsFiltered:data.length};
  };
  const withHistory={...scope,keywordHistory:{rankHistory:[{text:'window camera',day:'2026-12-02',rank:13}]}};
  const result=await loadTrackerKeywordPeriods(call,withHistory,accounts,async profile=>{
    assert.equal(profile,'8');return [ad('10','21'),ad('10','22'),ad('11','23'),ad('12','24',{sponsored_type:'sb'})];
  },async(path,args)=>{
    assert.match(path,/getKeywordList$/);assert.equal(args.start_date,scope.start);
    const hit={asin:scope.asin,country:'英国',is_sponsored:0,type:1,key_word:'window camera',rank:16,monitor_time:'2026-12-04 11:00'};
    return {total:7,data:[hit,{...hit,rank:19},{...hit,rank:4,monitor_time:'2026-12-01 11:00'},
      {...hit,type:2,rank:2},{...hit,is_sponsored:1,rank:1},{...hit,country:'美国',rank:3},{...hit,asin:'B000000001',rank:5}]};
  });
  assert.equal(result.currency,'GBP');assert.equal(result.excludedGroups,1);
  assert.deepEqual(result.rows.map(({from,to})=>[from,to]),[
    ['2026-12-07','2026-12-08'],['2026-11-30','2026-12-06'],['2026-11-29','2026-11-29']]);
  assert.equal(result.version,3);
  assert.deepEqual(result.rows[1].searches,[{text:'Window Camera',orders:4,impressions:1075,clicks:22,spend:32.5,sales:80,abaRank:5015,naturalRank:16,rankDate:'2026-12-04'}]);
  assert.deepEqual(result.daily.find(row=>row.from==='2026-12-03').searches.map(({text,orders,clicks})=>[text,orders,clicks]),[['window camera',0,2]]);
  assert.equal(result.daily.find(row=>row.from==='2026-12-02').searches[0].naturalRank,13);
  assert.deepEqual(result.daily.find(row=>row.from==='2026-12-04').searches.map(({text,naturalRank,orders})=>[text,naturalRank,orders]),[['window camera',16,undefined]]);
  assert.deepEqual(result.rows[1].exact,[{text:'Window Camera',orders:5,impressions:1050,clicks:25,spend:35,sales:100,abaRank:5015,naturalRank:16,rankDate:'2026-12-04'},
    {text:'Exact Zero',orders:0,impressions:0,clicks:0,spend:0,sales:0,abaRank:null,naturalRank:null,rankDate:null}]);
  assert.deepEqual(calls.filter(([tool])=>tool==='ad_campaign_product_report').map(([,args])=>args.campaign_id),['10','11']);
});

test('按 SKU 区分同 ASIN 的其它商品项，错误周期保留为未知并独立展示',async()=>{
  const scopeSKU={...scope,byAsin:false,start:'2026-11-30',end:'2026-12-06'};
  const mixed=[ad('10','21'),ad('10','22'),ad('10','22',{sku:'OTHER-UK'})];
  const result=await loadTrackerKeywordPeriods(async (tool,args)=>{
    if(tool==='ad_campaign_product_report')return {data:mixed,recordsFiltered:3};
    if(tool==='query_erp_keyword_ranking_asin'){
      assert.equal(args.search_value,scope.asin);return {total:0,list:[]};
    }
    if(tool==='ad_campaign_search_term_report'){
      assert.equal(args.ad_group_id,'21');assert.equal(args.sku,scope.msku);
      return args.report_date.startsWith('2026-11-30')?{data:[{...ad('10','21'),query:'safe query',direct_orders:1}],recordsFiltered:1}:{data:[],recordsFiltered:0};
    }
    assert.deepEqual(args.ad_group_id,['21']);
    return {data:[{...ad('10','22'),keyword_id:'1',keyword_text:'wrong group',match_type:'exact',direct_orders:8}],recordsFiltered:1};
  },scopeSKU,accounts,async()=>mixed.slice(0,2));
  assert.equal(result.excludedGroups,1);
  assert.equal(result.naturalRankStatus,'empty');
  assert.deepEqual(result.rows[0],{from:scopeSKU.start,to:scopeSKU.end,
    searches:[{text:'safe query',orders:1,impressions:null,clicks:null,spend:null,sales:null,abaRank:null,naturalRank:null,rankDate:null}],exact:[],searchIncomplete:false,exactIncomplete:true});
  const unavailable=await loadTrackerKeywordPeriods(null,scope,async()=>({data:[]}));
  assert.deepEqual(unavailable,{rows:[],status:'unlinked'});
});
