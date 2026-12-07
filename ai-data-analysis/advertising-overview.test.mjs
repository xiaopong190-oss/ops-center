import assert from 'node:assert/strict';
import test from 'node:test';
import {entityKey,scoped,totals} from './advertising-metrics.mjs';
import {overviewData} from './advertising-overview.mjs';

const sample={profile:'10',campaign:'20',campaignName:'Sample campaign',group:'30',groupName:'Sample group',keyword:'40',keywordName:'sample keyword',
  type:'Sponsored Products',spend:20,sales:100,orders:4,clicks:50,impressions:1000};
const rows=[sample,{...sample,group:'31',keyword:'41',sales:30,orders:1,clicks:25},{...sample,
  profile:'11',type:'sb',sales:10,orders:0,clicks:25}];

test('overview uses weighted totals and selects a drilldown within the current scope',()=>{
  const basis={basis:'keyword'};
  const all=overviewData(rows,totals(rows),basis,{});
  assert.equal(all.level,'campaign');
  assert.equal(all.ranking.length,2);
  assert.equal(all.cvr,5);
  assert.equal(all.ctr,100/3000*100);
  assert.equal(all.cpc,0.6);
  assert.equal(all.cpa,12);
  assert.deepEqual(all.sources.map(row=>[row.code,row.spend,row.sales]),[['sp',40,130],['sb',20,10]]);
  const filters={campaign:entityKey(sample,'campaign'),group:entityKey(sample,'group')};
  const slice=scoped(rows,filters);
  const selected=overviewData(slice,totals(slice),basis,filters);
  assert.deepEqual(selected.path,['Sample campaign','Sample group']);
  assert.equal(selected.level,'keyword');
  assert.equal(selected.ranking[0].key,entityKey(sample,'keyword'));
  assert.equal(selected.roas,5);
  assert.equal(overviewData(slice,totals(slice),{basis:'product'},filters).level,'group');
});

test('overview leaves unavailable ratios blank and retains genuine zeroes',()=>{
  const input=[{...sample,impressions:0,clicks:0,orders:0,sales:null,spend:0,type:null}];
  const result=overviewData(input,totals(input),{basis:'keyword'},{});
  assert.equal(result.ctr,null);
  assert.equal(result.cvr,null);
  assert.equal(result.roas,null);
  assert.equal(result.sources[0].code,'other');
  assert.equal(result.sources[0].spend,0);
  assert.equal(result.sources[0].sales,null);
});
