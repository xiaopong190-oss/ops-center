import {groups,ratio} from './advertising-metrics.mjs';

const dayMs=86400000;
export const matureThrough=(now=Date.now())=>new Date(now-15*dayMs).toISOString().slice(0,10);
export const isSp=row=>['sp','sponsoredproducts'].includes(String(row.type).toLowerCase().replace(/[^a-z]/g,''));
export const priorityNames={P0:'优先处置',P1:'安排核查',P2:'继续观察'};
export const defaults={acos:50,roas:1.5,zeroClicks:20,discoveryShare:60};
export const thresholds={
  acos:{label:'P0 ACOS 高于（%）',min:1,max:10000,step:0.1},
  roas:{label:'P0 ROAS 低于',min:0.01,max:100,step:0.01},
  zeroClicks:{label:'零单核查点击数',min:5,max:500,step:1},
  discoveryShare:{label:'探索来源点击占比（%）',min:51,max:100,step:1}
};
export function normalizeSettings(values={}){
  return Object.fromEntries(Object.entries(thresholds).map(([key,{min,max,step}])=>{
    const value=Number(values[key]);
    return [key,value>=min&&value<=max&&(step!==1||Number.isInteger(value))?value:defaults[key]];
  }));
}
const thresholdNear=value=>Math.ceil(value/2);
export function confirmSiteEvent(event,siteTime){
  const match=String(siteTime).match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/);
  if(!event||!match)return null;
  const value=new Date(match[1]+'T00:00:00Z').toJSON();
  if(value?.slice(0,10)!==match[1]||Math.abs(Date.parse(match[1])-Date.parse(event.date))>dayMs)return null;
  return {date:match[1],time:siteTime.replace('T',' '),minuteOfDay:Number(match[2])*60+Number(match[3]),
    verifiedSiteTime:true,reportedTime:event.time};
}
const destination=(level,row)=>({level,profile:row.profile,campaign:row.campaign,
  ...(level!=='campaign'&&row.group?{group:row.group}:{}),
  ...(level==='keyword'&&row.keyword?{keyword:row.keyword}:{})});
const observed=({spend,sales,clicks,orders})=>({spend,sales,clicks,orders,acos:ratio(spend,sales,100),roas:ratio(sales,spend)});
function zeroSignal(m,settled,settings){
  if(m.orders!==0||!Number.isFinite(m.clicks)||m.clicks<thresholdNear(settings.zeroClicks))return null;
  return settled&&m.clicks>=settings.zeroClicks?'P1':'P2';
}

export function reportAlerts({rows,scope,filters,settings,cutoff}){
  const settled=scope.end<=cutoff;
  const alerts=[];
  const level=filters.keyword?'keyword':filters.group?'group':'campaign';
  for(const item of groups(rows,level)){
    const m=observed(item);
    if(!(m.spend>0)||m.roas==null)continue;
    let priority;
    if(m.sales===0){
      if(settled&&m.orders===0&&m.clicks>=settings.zeroClicks)priority='P0';
    }else if(m.sales>0){
      if(m.acos>settings.acos||m.roas<settings.roas)priority='P0';
      else if(m.acos>=settings.acos*0.8||m.roas<=settings.roas*4/3)priority='P1';
    }
    if(!priority)continue;
    alerts.push({priority,kind:'回报率',title:m.sales===0?'成熟花费未产生归因销售':priority==='P0'?'回报率越过阈值':'回报率接近阈值',
      subject:item.name,target:destination(level,item.row),metrics:m,
      note:[!settled?'报告含未满归因观察期的日期。':'',
        m.clicks<settings.zeroClicks?'样本少，先核对流量和归因。':'',
        m.sales===0?'ROAS 为 0，ACOS 无法计算。':''].join(''),
      action:'按花费从高到低检查投放对象，核对转化和调整记录，再决定是否降出价、收紧匹配或观察。'});
  }
  if(scope.basis==='keyword'){
    for(const item of groups(rows.filter(isSp),'keyword')){
      const m=observed(item),priority=zeroSignal(m,settled,settings);
      if(!priority)continue;
      alerts.push({priority,kind:'关键词',title:priority==='P1'?'关键词高点击零单':'关键词零单观察',
        subject:item.name,target:destination('keyword',item.row),metrics:m,
        note:settled?'零单是效率信号，语义相关性需要搜索词和商品用途来核对。':'日期含归因观察期，先核查成熟搜索词或等待回补。',
        action:'展开实际搜索词，先区分相关但未转化与用途不相关的词。'});
    }
  }
  return sortAlerts(alerts);
}

const normalizeQuery=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const sourceType=row=>['auto_target','targeting_expression_predefined'].includes(String(row.source).toLowerCase())
  ||['close-match','loose-match','substitutes','complements'].includes(String(row.match).toLowerCase())
  ?'auto':String(row.match??'').toLowerCase();
const explore=row=>['auto','broad','phrase'].includes(sourceType(row));
const addMetrics=(rows)=>Object.fromEntries(['clicks','orders','spend','sales'].map(key=>[key,
  rows.every(row=>Number.isFinite(row[key]))?rows.reduce((sum,row)=>sum+row[key],0):null
]));
const termTarget=(campaign,row)=>destination(row.isKeyword?'keyword':row.group?'group':'campaign',{...campaign,...row});

export function searchAlerts({rows,campaign,settings,inScope=()=>true}){
  const alerts=[],queries=new Map();
  for(const row of rows){
    if(!row.isAsin){
      const key=normalizeQuery(row.query);
      if(!queries.has(key))queries.set(key,[]);
      queries.get(key).push(row);
    }
    // ASINs may be valid product targets, so do not present them as negative keyword candidates.
    if(!inScope(row)||row.isAsin)continue;
    const priority=zeroSignal(row,true,settings);
    if(priority)alerts.push({priority,kind:'搜索词',title:priority==='P1'?'搜索词高点击零单':'搜索词零单观察',subject:row.query,
      target:termTarget(campaign,row),metrics:observed(row),detail:{source:sourceType(row),targetText:row.targetText},
      note:explore(row)?'来自自动、广泛或短语探索。结合商品用途确认是否相关。':'来自成熟搜索词报告。',
      action:'用途明确无关时核对否定精准；相关词先检查页面、出价和归因。'});
  }
  for(const terms of queries.values()){
    if(!terms.every(row=>Number.isFinite(row.clicks)&&Number.isFinite(row.orders)))continue;
    const core=terms.filter(row=>row.isKeyword&&sourceType(row)==='exact'&&normalizeQuery(row.query)===normalizeQuery(row.targetText));
    const discovery=terms.filter(explore);
    const a=addMetrics(core),b=addMetrics(discovery),total=addMetrics(terms);
    const share=ratio(b.clicks,total.clicks,100);
    if(a.orders>=3&&a.clicks>0&&b.clicks>=settings.zeroClicks&&share>=settings.discoveryShare&&
      ratio(b.orders,b.clicks)<ratio(a.orders,a.clicks)/2&&[...core,...discovery].some(inScope)){
      const focus=discovery.filter(inScope).sort((x,y)=>y.clicks-x.clicks)[0]||core.filter(inScope)[0];
      alerts.push({priority:'P1',kind:'流量分流',title:'核心词疑似被探索来源分流',subject:focus.query,
        target:termTarget(campaign,focus),metrics:observed(total),
        detail:{coreClicks:a.clicks,coreOrders:a.orders,discoveryClicks:b.clicks,discoveryOrders:b.orders,share},
        note:'同一活动内同一搜索词的来源分布。占比和转化差形成线索，抢量因果仍需验证。',
        action:'先核对精准组承接和探索来源；仅在探索来源做一次隔离实验，保留对照。'});
    }
    if(total.orders>=3&&total.clicks>=settings.zeroClicks&&total.sales>0&&
      total.spend>0&&ratio(total.spend,total.sales,100)<=settings.acos&&terms.every(explore)&&terms.some(inScope)){
      const focus=terms.filter(inScope).sort((x,y)=>y.orders-x.orders)[0];
      alerts.push({priority:'P2',kind:'拓词',title:'发现有转化的拓词候选',subject:focus.query,
        target:termTarget(campaign,focus),metrics:observed(total),detail:{source:sourceType(focus),targetText:focus.targetText},
        note:'所查活动中该搜索词来自探索来源，归因订单至少 3 单。',action:'全店查重后，用精准匹配小流量验证，记录出价和归因窗口。'});
    }
  }
  return sortAlerts(alerts);
}

export function orderPeak(days,before){
  const eligible=days.filter(day=>day.date<before&&day.rows.length>0);
  if(eligible.length<3)return null;
  const windows=Array.from({length:23},(_,start)=>{
    const orders=eligible.map(day=>day.rows.filter(row=>row.hour>=start&&row.hour<start+2)
      .reduce((sum,row)=>sum+row.orders,0));
    return {start,end:start+2,orders:orders.reduce((sum,n)=>sum+n,0),
      orderDays:orders.filter(n=>n>0).length,sampleDays:eligible.length};
  });
  return windows.filter(w=>w.orders>=3&&w.orderDays>=2).sort((a,b)=>b.orders-a.orders||b.orderDays-a.orderDays)[0]??null;
}

export function budgetAlerts({evidence,campaign,scope,report}){
  const {config,hourDays,hourErrors}=evidence;
  if(!config)return [];
  const event=config.event;
  const peak=orderPeak(hourErrors.length?[]:hourDays,event?.date??'9999-12-31');
  const withinPeriod=event&&event.date>=scope.start&&event.date<=scope.end;
  const common={kind:'预算',subject:campaign.campaignName||campaign.campaign,target:destination('campaign',campaign),
    ...(report?{metrics:observed(report)}:{}),
    detail:{event:withinPeriod?event:null,peak,dailyBudget:config.dailyBudget,servingStatus:config.servingStatus,
      region:config.region,availability:config.availability}};
  if(withinPeriod&&peak&&event.verifiedSiteTime&&event.minuteOfDay<peak.start*60){
    return [{...common,priority:'P0',title:'历史出单高峰前出现预算耗尽',
      note:'领星记录的最近一次耗尽时间早于该活动的历史出单高峰。需核查高峰时是否恢复投放。',
      action:'先结合回报率核对活动能否承接预算，再排查分时、预算规则及高花费低转化来源。'}];
  }
  if(withinPeriod){
    return [{...common,priority:'P1',title:'已发现预算耗尽记录',
      note:peak&&event.verifiedSiteTime?'已记录站点耗尽时间，早于峰值条件未触发。':'请核对站点时区的耗尽时间及成熟高峰样本。',
      action:'核对预算耗尽记录、预算规则和站点时间。'}];
  }
  const availability=config.availability;
  if(availability&&availability.start>=scope.start&&availability.end<=scope.end&&availability.fraction<0.8){
    return [{...common,priority:'P1',title:'活动在预算内的时间偏少',
      note:'领星提供的预算观察期落在选定日期内，在预算内的时间少于 80%。',
      action:'分日核对预算耗尽和恢复记录，再判断需调整时段还是收紧低效流量。'}];
  }
  return [];
}

export function sortAlerts(items){
  const urgentBudget=item=>Number(item.priority==='P0'&&item.kind==='预算');
  return [...items].sort((a,b)=>a.priority.localeCompare(b.priority)||
    urgentBudget(b)-urgentBudget(a)||(b.metrics?.spend??0)-(a.metrics?.spend??0));
}
