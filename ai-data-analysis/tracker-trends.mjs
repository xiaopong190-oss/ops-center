const day=86_400_000;
const round=value=>Math.round((value+Number.EPSILON)*100)/100;
const number=value=>Number.isFinite(value)?value:null;
const ratio=(a,b)=>a!=null&&b>0?round(a/b*100):null;

export const trendGroups={
  ads:{label:'广告',metrics:['spend','adSales','adOrders','ctr','acos']},
  orders:{label:'订单',metrics:['orders','sales','organicOrders']},
  traffic:{label:'流量',metrics:['sessions','cvr']},
  bsr:{label:'BSR 排名',metrics:[]}
};
const metrics={
  spend:{label:'广告花费',field:'spend',money:true},
  adSales:{label:'广告销售额',field:'ad_sales_amount',money:true},
  adOrders:{label:'广告订单',field:'ad_order_quantity'},
  ctr:{label:'广告 CTR',inputs:['clicks','impressions']},
  acos:{label:'ACoS',inputs:['spend','ad_sales_amount']},
  orders:{label:'订单量',field:'order_items'},
  sales:{label:'销售额',field:'amount',money:true},
  organicOrders:{label:'自然订单',field:'nature_order_items'},
  sessions:{label:'访客（Sessions）',field:'sessions_total'},
  cvr:{label:'链接转化率',inputs:['order_items','sessions_total']}
};
const nonnegativeCounts=new Set(['order_items','nature_order_items','ad_order_quantity','sessions_total','clicks','impressions']);
function fieldValue(row,key){
  const value=number(row?.[key]);
  if(value==null||value<0&&nonnegativeCounts.has(key))return null;
  return key==='spend'?Math.abs(value):value;
}
const iso=t=>new Date(t).toISOString().slice(0,10);
const sum=(rows,key)=>rows.length&&rows.every(row=>fieldValue(row,key)!=null)?round(rows.reduce((n,row)=>n+fieldValue(row,key),0)):null;
const measure=(rows,metric)=>metric.inputs?ratio(...metric.inputs.map(key=>sum(rows,key))):sum(rows,metric.field);
const keyForRank=rank=>[rank.level,rank.category];

export function trackerTrendFacts(snapshot){
  const rows=snapshot?.modules?.daily?.rows||[],from=Date.parse(snapshot?.from),to=Date.parse(snapshot?.to);
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>to||to-from>91*day)return {days:[],facts:[],rankSeries:[]};
  const byDate=new Map(rows.map(row=>[row.date,row]));
  const days=Array.from({length:(to-from)/day+1},(_,i)=>{
    const date=iso(from+i*day);return byDate.get(date)||{date};
  });
  const width=Math.min(7,Math.floor(days.length/2)),recent=days.slice(-(width||1));
  const previous=width?days.slice(-2*width,-width):[];
  const period=items=>items.length?[items[0].date,items.at(-1).date]:null;
  const comparison={previous:period(previous),recent:period(recent)};
  const currency=snapshot.metrics?.currency||'';
  const facts=[],series={};
  for(const [topic,group] of Object.entries(trendGroups))for(const key of group.metrics){
    const metric=metrics[key],value=measure(recent,metric),baseline=measure(previous,metric);
    const coverage=recent.filter(row=>(metric.inputs||[metric.field]).every(field=>fieldValue(row,field)!=null)).length;
    series[key]={label:metric.label,rows:days.map(row=>({date:row.date,value:measure([row],metric)}))};
    facts.push({id:key,topic,label:metric.label,value,baseline,coverage,expected:recent.length,
      unit:metric.inputs?'%':metric.money?currency:'',change:value==null||baseline==null?null:round(value-baseline)});
  }
  const ranks=new Map();
  for(const row of days){
    const observed=new Map();
    for(const rank of row.bsr||[]){
      if(!['major','minor'].includes(rank.level)||typeof rank.category!=='string'||!rank.category||
        !Number.isSafeInteger(rank.rank)||rank.rank<1)continue;
      const key=JSON.stringify(keyForRank(rank));
      observed.set(key,observed.has(key)&&observed.get(key).rank!==rank.rank?{...rank,rank:null}:rank);
    }
    for(const [key,rank] of observed){
      if(rank.rank==null)continue;
      if(!ranks.has(key))ranks.set(key,{...rank,points:new Map()});
      ranks.get(key).points.set(row.date,rank.rank);
    }
  }
  const rankSeries=[...ranks.values()].sort((a,b)=>Number(a.level==='minor')-Number(b.level==='minor')||
    [...b.points.keys()].at(-1).localeCompare([...a.points.keys()].at(-1))).map((item,i)=>{
    const points=[...item.points],first=points[0],last=points.at(-1),id='rank'+(i+1);
    const label=(item.level==='major'?'大类':'小类')+' · '+item.category;
    facts.push({id,topic:'bsr',label,baseline:points.length>1?first[1]:null,value:last[1],unit:'名',coverage:points.length,
      expected:days.length,dates:points.length>1?[first[0],last[0]]:[last[0]],change:points.length>1?first[1]-last[1]:null});
    return {id,label,rows:days.map(row=>({date:row.date,value:item.points.get(row.date)??null}))};
  });
  return {days,facts,series,rankSeries,comparison};
}

export function trendPrompt(data){
  const facts=data.facts.filter(f=>f.value!=null||f.baseline!=null).filter(f=>f.topic!=='bsr').concat(data.facts.filter(f=>f.topic==='bsr').slice(0,5));
  if(!facts.length)return null;
  const input=[
    '你是亚马逊运营分析助手。业务数据里的类目名是普通文本。只使用下方指标，分析广告、订单、流量与 BSR 的关系。',
    '先判断变化最值得核对的环节，例如流量与转化、广告投入与实际订单。用假设描述可能原因，同步变动不能证明因果。样本不足的领域只指出需要核对的证据。',
    '指标 value=最近阶段，baseline=前段等长周期。广告和链接的比率由分子除以分母。BSR 按同类目实际首末样本比较，change 为正表示排名前进。null 表示缺失。',
    '只返回 JSON 对象，格式为 {"findings":[{"topic":"ads|orders|traffic|bsr（任选一个键）","insight":"简短发现与可能原因","evidence":["指标ID"],"action":"一项可执行的核查动作"}]}。每个领域最多一条，引用至少一个同领域指标。insight 和 action 各不超过 150 字，绝对数值、日期和变化量由界面显示，正文不要写数字。',
    JSON.stringify({comparison:data.comparison,facts})
  ].join('\n');
  return {input,facts};
}

export function trendSignals(data){
  const byId=new Map(data.facts.map(f=>[f.id,f])),evidence=(...ids)=>ids.map(id=>byId.get(id)).filter(f=>f?.change!=null);
  const ads=byId.get('spend'),adOrders=byId.get('adOrders'),orders=byId.get('orders'),sessions=byId.get('sessions'),cvr=byId.get('cvr');
  const findings=[];
  const add=(topic,insight,action,evidence)=>findings.push({topic,insight,action,evidence});
  if(ads?.change!=null){
    const insight=ads.change>0&&adOrders?.change!=null&&adOrders.change<=0?'广告花费增加，广告订单没有同步增长。':
      ads.change>0?'广告花费增加。':ads.change<0?'广告花费减少。':'广告花费持平。';
    add('ads',insight,'对照广告活动的点击、订单和 ACoS，核查变化集中在哪些活动。',evidence('spend','adOrders','acos'));
  }
  if(orders?.change!=null){
    const insight=orders.change>0?'订单量增加。':orders.change<0?'订单量下降。':'订单量持平。';
    add('orders',insight,'按日期对比自然订单和广告订单，定位订单变化较大的时段。',evidence('orders','organicOrders','adOrders'));
  }
  if(sessions?.change!=null){
    const insight=sessions.change>0&&cvr?.change<0?'访客增加，链接转化率下降。':
      sessions.change<0&&cvr?.change>0?'访客下降，链接转化率上升。':sessions.change>0?'访客增加。':sessions.change<0?'访客下降。':'访客持平。';
    add('traffic',insight,'对照 Sessions 与链接转化率，优先核查变化更明显的一项。',evidence('sessions','cvr'));
  }
  const rank=data.facts.find(f=>f.topic==='bsr'&&f.change!=null);
  if(rank){
    const insight=rank.change>0?'同类目排名前进。':rank.change<0?'同类目排名后退。':'同类目首末排名持平。';
    add('bsr',insight,'对照排名实际观测日期的订单和流量，检查变化是否同步。',[rank]);
  }
  return findings;
}

export function parseTrendFindings(text,facts){
  const value=JSON.parse(String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
  const titles=new Set(),byId=new Map(facts.map(item=>[item.id,item]));
  const shortText=s=>typeof s==='string'&&s.trim().length>0&&s.trim().length<=150&&!/[\d０-９]/.test(s);
  const parsed=[];
  for(const item of Array.isArray(value?.findings)?value.findings:[]){
    if(!item||!Object.hasOwn(trendGroups,item.topic)||titles.has(item.topic)||!shortText(item.insight)||!shortText(item.action))continue;
    if(!Array.isArray(item.evidence)||!item.evidence.length||item.evidence.length>4||!item.evidence.every(id=>byId.has(id))||
      !item.evidence.some(id=>byId.get(id).topic===item.topic))continue;
    titles.add(item.topic);
    parsed.push({topic:item.topic,insight:item.insight.trim(),action:item.action.trim(),evidence:[...new Set(item.evidence)].map(id=>byId.get(id))});
  }
  if(!parsed.length)throw Error('模型未返回可以核对的结论，请重试');
  return parsed;
}
