import {trackerTrendFacts,trendPrompt,parseTrendFindings,trendSignals,trackerKeywordTrend,keywordReviewPrompt,parseKeywordReview} from './tracker-trends.mjs';

const day=86_400_000,week=7*day;
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const severity={P0:0,P1:1};
const thresholds=[0.2,0.3,0.4];
const defaultThreshold=0.3;
const rate=f=>f?.baseline>0&&f.change!=null?f.change/f.baseline:null;

function closedWeeks(snapshot){
  const end=Date.parse(snapshot.to)-(snapshot.closedThrough===snapshot.to?0:day),start=Date.parse(snapshot.from);
  if(!Number.isFinite(end)||!Number.isFinite(start)||end<start||end-start>91*day)return [];
  const rows=new Map((snapshot.modules?.daily?.rows||[]).map(row=>[row.date,row.order_items]));
  const weekday=new Date(end).getUTCDay();
  const sunday=end-weekday*day;
  const totals=[];
  for(let last=sunday;last-6*day>=start;last-=week){
    const orders=Array.from({length:7},(_,i)=>rows.get(iso(last-(6-i)*day)));
    if(orders.every(n=>Number.isFinite(n)&&n>=0))totals.push({end:iso(last),orders:orders.reduce((sum,n)=>sum+n,0)});
  }
  return totals;
}

function score(threshold,samples){
  const result={hits:0,falseAlarms:0,misses:0,quiet:0};
  for(const item of samples){
    const alert=item.drop>=threshold;
    if(item.persisted)result[alert?'hits':'misses']++;
    else result[alert?'falseAlarms':'quiet']++;
  }
  return result;
}

export function evolveTrackerThreshold(previous,snapshot){
  const book=new Map((previous?.weeks||[]).map(row=>[row.end,row.orders]));
  for(const row of closedWeeks(snapshot))book.set(row.end,row.orders);
  const weeks=[...book].sort(([a],[b])=>a.localeCompare(b)).slice(-18).map(([end,orders])=>({end,orders}));
  const samples=[];
  for(const {end,orders} of weeks){
    const date=Date.parse(end),before=book.get(iso(date-week)),after=book.get(iso(date+week));
    if(before>=5&&Number.isFinite(after)){
      samples.push({end,drop:(before-orders)/before,persisted:(before-after)/before>=0.2});
    }
  }
  const active=previous?.threshold??defaultThreshold,version=previous?.version??1;
  const history=previous?.history||[],eligible=samples.length>=10;
  const holdout=eligible?samples.slice(-4):[];
  const training=eligible?samples.filter(s=>Date.parse(s.end)+2*week<Date.parse(holdout[0].end)):[];
  const hasBoth=rows=>rows.some(s=>s.persisted)&&rows.some(s=>!s.persisted);
  const effective=training.length>=4&&hasBoth(training)&&hasBoth(holdout);
  const better=(candidate,baseline)=>candidate.falseAlarms<=baseline.falseAlarms&&candidate.misses<=baseline.misses&&
    candidate.hits+candidate.quiet>baseline.hits+baseline.quiet;
  const reference=score(active,training);
  const candidate=thresholds.filter(value=>value!==active)
    .map(value=>({value,result:score(value,training)}))
    .filter(({result})=>better(result,reference))
    .sort((a,b)=>(b.result.hits+b.result.quiet)-(a.result.hits+a.result.quiet)||Math.abs(a.value-active)-Math.abs(b.value-active))[0];
  const validationEnd=holdout.at(-1)?.end;
  const candidateScore=candidate?score(candidate.value,holdout):null,baselineScore=score(active,holdout);
  const promote=effective&&candidate&&previous?.evaluatedThrough!==validationEnd&&better(candidateScore,baselineScore);
  return {weeks,samples:samples.length,threshold:promote?candidate.value:active,version:version+(promote?1:0),
    evaluatedThrough:validationEnd||previous?.evaluatedThrough||null,
    holdout:{count:holdout.length,from:holdout[0]?.end||null,to:validationEnd||null,baseline:baselineScore,candidate:candidateScore,
      decision:promote?'promoted':effective?'held':'collecting'},
    history:promote?[{version:version+1,from:active,to:candidate.value,through:validationEnd,baseline:baselineScore,candidate:candidateScore},...history].slice(0,8):history};
}

function buildAlerts(data,evolution){
  const f=Object.fromEntries(data.facts.map(item=>[item.id,item]));
  const alerts=[];
  const add=(priority,topic,title,action,...facts)=>alerts.push({priority,topic,title,action,evidence:facts.filter(x=>x?.change!=null)});
  const orders=rate(f.orders),sessions=rate(f.sessions),spend=rate(f.spend),ads=rate(f.adOrders),cvr=rate(f.cvr);
  if(f.orders?.baseline>=10&&orders<=-0.5&&orders!=null){
    add('P0','orders','订单量急跌','优先核查商品是否可售、流量或转化是否同步下滑。',f.orders,f.sessions,f.cvr);
  }else if(f.orders?.baseline>=5&&orders!=null&&orders<=-evolution.threshold){
    add('P1','orders','订单量持续下滑风险','拆分自然订单与广告订单，下一周期核查是否回升。',f.orders,f.organicOrders,f.adOrders);
  }
  if(spend!=null&&spend>=0.4&&f.adOrders?.baseline>=5&&ads!=null&&ads<=-0.5){
    add('P0','ads','广告放量但广告订单急跌','检查活动流量、归因延迟及高花费投放，确认后再决定调整。',f.spend,f.adOrders,f.acos);
  }else if(f.adOrders?.baseline>=3&&f.acos?.change>=10){
    add('P1','ads','ACoS 上升','检查花费占比高的活动，并对照广告订单变化。',f.acos,f.spend,f.adOrders);
  }
  if(f.sessions?.baseline>=80&&sessions!=null&&sessions<=-0.25){
    add('P1','traffic','访客明显减少','核查流量来源、广告曝光和商品可售状态。',f.sessions,f.cvr);
  }else if(f.sessions?.baseline>=50&&f.sessions.value>=50&&cvr!=null&&cvr<=-0.2){
    add('P1','traffic','链接转化率走低','核查流量结构、价格和页面近期变更。',f.cvr,f.sessions,f.orders);
  }
  const rank=data.facts.find(fact=>fact.topic==='bsr'&&fact.recentCount>=3&&fact.previousCount>=3&&
    fact.baseline>0&&-fact.change/fact.baseline>=0.3);
  if(rank)add('P1','bsr','同类目 BSR 后退','按实际排名日期核对订单与流量。',rank);
  return alerts.sort((a,b)=>severity[a.priority]-severity[b.priority]);
}

function closedTrendData(snapshot){
  const to=snapshot.closedThrough===snapshot.to?snapshot.to:iso(Date.parse(snapshot.to)-day);
  const window={...snapshot,to};
  const data=trackerTrendFacts(window);
  for(const rank of data.rankSeries){
    const fact=data.facts.find(f=>f.id===rank.id);
    const [prior,recent]=['previous','recent'].map(key=>{
      const dates=data.comparison[key];
      return dates?rank.rows.filter(row=>row.date>=dates[0]&&row.date<=dates[1]&&row.value!=null):[];
    });
    Object.assign(fact,{previousCount:prior.length,recentCount:recent.length,baseline:prior.at(-1)?.value??null,
      value:recent.at(-1)?.value??null,dates:[prior.at(-1)?.date,recent.at(-1)?.date].filter(Boolean),
      change:prior.length&&recent.length?prior.at(-1).value-recent.at(-1).value:null});
  }
  return {data,to};
}

export function summarizeTrackerCycle(snapshot,previous,generatedAt){
  const {data,to}=closedTrendData(snapshot);
  const evolution=evolveTrackerThreshold(previous?.evolution,snapshot);
  const alerts=buildAlerts(data,evolution),findings=trendSignals(data),prompt=trendPrompt(data);
  const keywords=snapshot.modules?.keywordTracking?.version===3?keywordReviewPrompt(trackerKeywordTrend(snapshot)):null;
  const signature=JSON.stringify([evolution.version,data.comparison,prompt?.facts,keywords?.facts]);
  const reused=previous?.signature===signature&&previous.model?.status==='ready';
  const model=reused?previous.model:prompt?{status:'queued'}:{status:'insufficient'};
  const coverage=data.facts.filter(fact=>fact.change!=null).length;
  const summary=coverage?alerts.length?'已发现需要运营核查的变化。':'已覆盖的指标中未触发 P0 或 P1。':'可比数据不足，继续积累下一周期数据。';
  const entry={through:to,generatedAt,version:evolution.version,summary,titles:alerts.map(a=>a.title),
    p0:alerts.filter(a=>a.priority==='P0').length,p1:alerts.filter(a=>a.priority==='P1').length};
  const cycles=[entry,...(previous?.cycles||[]).filter(c=>c.through!==to)].slice(0,14);
  return {sourceSyncedAt:snapshot.syncedAt,generatedAt,comparison:data.comparison,summary,alerts,findings,evolution,cycles,model,signature};
}

export async function addTrackerModelSummary(snapshot,generate){
  const {data}=closedTrendData(snapshot),prompt=trendPrompt(data);
  if(!prompt)return {status:'insufficient'};
  try{
    const response=await generate(prompt.input+'\n本任务只提供解读与核查步骤，告警优先级已由业务规则计算。');
    if(!response)return {status:'unconfigured'};
    const model={status:'ready',findings:parseTrendFindings(response.text,prompt.facts)};
    const keywordData=snapshot.modules?.keywordTracking?.version===3?trackerKeywordTrend(snapshot):null;
    const keywordPrompt=keywordData&&keywordReviewPrompt(keywordData);
    if(keywordPrompt){
      try{
        const review=await generate(keywordPrompt.input);
        if(review)model.keywordReview={category:keywordData.category,rankUpdatedAt:snapshot.modules.keywordTracking?.xiyouUpdatedAt??null,
          findings:parseKeywordReview(review.text,keywordPrompt.facts)};
      }catch{}
    }
    return model;
  }catch{return {status:'failed'};}
}

export function publicTrackerDiagnosis(diagnosis){
  if(!diagnosis)return null;
  const {signature,evolution,...visible}=diagnosis;
  const {weeks,...validation}=evolution;
  return {...visible,evolution:validation};
}
