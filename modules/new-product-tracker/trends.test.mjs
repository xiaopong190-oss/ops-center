import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTrendFindings,trackerTrendFacts,trendPrompt,trendSignals} from '../../ai-data-analysis/tracker-trends.mjs';

const snapshot=rows=>({from:'2026-11-01',to:'2026-11-04',metrics:{currency:'£'},modules:{daily:{rows}}});
const row=(n,extra)=>({date:'2026-11-0'+n,order_items:n,sessions_total:n*10,spend:-n,ad_sales_amount:n*10,
  amount:n*20,ad_order_quantity:0,clicks:n,impressions:n*100,...extra});

test('趋势比较使用等长窗口和分子分母合计，保留零值、缺值与绝对广告花费',()=>{
  const data=trackerTrendFacts(snapshot([row(1),row(2),row(3,{sessions_total:10}),row(4)]));
  assert.deepEqual(data.comparison,{previous:['2026-11-01','2026-11-02'],recent:['2026-11-03','2026-11-04']});
  const fact=id=>data.facts.find(f=>f.id===id);
  assert.deepEqual([fact('spend').baseline,fact('spend').value,fact('spend').unit],[3,7,'£']);
  assert.deepEqual([fact('cvr').baseline,fact('cvr').value],[10,14]);
  assert.equal(fact('adOrders').value,0);
  assert.match(trendSignals(data).find(item=>item.topic==='ads').insight,/广告订单没有同步增长/);
  const gap=trackerTrendFacts(snapshot([row(1),row(2),row(3,{nature_order_items:-2})]));
  assert.equal(gap.facts.find(f=>f.id==='orders').value,null);
  assert.equal(gap.series.orders.rows.at(-1).value,null);
  assert.equal(gap.series.organicOrders.rows[2].value,null);
});

test('BSR 只在同级同类目比较，缺失日期不补点，单点与名次前进分别显示',()=>{
  const bsr=(level,category,rank)=>({level,category,rank});
  const data=trackerTrendFacts(snapshot([
    row(1,{bsr:[bsr('major','Home',900),bsr('minor','Kettles',80)]}),
    row(2,{bsr:[bsr('major','Tools',500)]}),
    row(4,{bsr:[bsr('major','Home',850),bsr('minor','Kitchen',25),bsr('minor','Kitchen',24)]})
  ]));
  const home=data.rankSeries.find(x=>x.label==='大类 · Home');
  assert.deepEqual(home.rows.map(x=>x.value),[900,null,null,850]);
  assert.equal(data.facts.find(x=>x.id===home.id).change,50);
  assert.equal(data.facts.find(x=>x.label==='大类 · Tools').change,null);
  assert.ok(!data.rankSeries.some(x=>x.label.includes('Kitchen')));
});

test('模型只收到聚合指标，结果必须引用本周期同领域的可用证据',()=>{
  const data=trackerTrendFacts(snapshot([row(1),row(2),row(3),row(4)]));
  const prompt=trendPrompt(data);
  assert.ok(prompt.input.length<8000);
  assert.doesNotMatch(prompt.input,/商品秘钥|原始订单号/);
  const response={findings:[
    {topic:'ads',insight:'花费增长，核对转化是否跟上',action:'查看高花费活动',evidence:['spend','cvr']},
    {topic:'bsr',insight:'排名上涨',action:'保持投放',evidence:['rank9']},
    {topic:'orders',insight:'凭空多了99单',action:'查看报表',evidence:['orders']},
    {topic:'traffic',insight:'流量变多',action:'核查转化率',evidence:['orders']}
  ]};
  const [result,...others]=parseTrendFindings(JSON.stringify(response),prompt.facts);
  assert.equal(result.topic,'ads');assert.equal(others.length,0);
  assert.equal(result.evidence[0].value,7);
  assert.throws(()=>parseTrendFindings('{"findings":[]}',prompt.facts),/可以核对/);
});
