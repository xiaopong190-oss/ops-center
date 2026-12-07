const clampRows=(rows,limit)=>Array.isArray(rows)?rows.slice(-limit):[];

function text(value){
  if(typeof value!=='string')return undefined;
  const safe=value.trim();
  if(!safe||/(?:https?:\/\/|\b\d{3}-\d{7}-\d{7}\b|\bsk-[\w-]{8,}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|[\u0000-\u0008\u000b\u000c\u000e-\u001f])/i.test(safe))return undefined;
  return safe.slice(0,800);
}

const number=value=>Number.isFinite(value)?value:undefined;
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:undefined;
const state=(value,options)=>options.includes(value)?value:undefined;
const readFields=(source,fields,read)=>Object.fromEntries(fields.flatMap(key=>{
  const value=read(source?.[key]);
  return value===undefined?[]:[[key,value]];
}));
const assets=['copy','image','video'];
const itemStates=['wait','doing','done','late'];
const actionStates=['wait','doing','done','delay'];

function listingUrl(value,asin){
  try{
    const url=new URL(value);
    const hosts=/(^|\.)amazon\.(com|ca|co\.uk|de|fr|it|es|nl|pl|se|com\.au|co\.jp|co\.za|com\.br|com\.mx|in|sg|ae|sa|com\.tr|eg|be|com\.be|ie)$/i;
    const match=url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z0-9]{10})(?:\/|$)/i);
    if(url.protocol==='https:'&&!url.username&&!url.password&&hosts.test(url.hostname)&&match?.[1].toUpperCase()===asin){
      return url.origin+'/dp/'+asin;
    }
  }catch{}
}

function actions(rows){
  return clampRows(rows,100).filter(row=>row&&typeof row==='object').map(row=>({
    ...readFields(row,['text','who','originalPhase'],text),date:date(row.date),status:state(row.status,actionStates),
    phase:row.phase!=null&&row.phase!==''?number(Number(row.phase)):undefined
  }));
}

function plan(value){
  return {
    ...readFields(value,['name','tactics','goal','reviewer','rank','vine','range','currency'],text),
    ...readFields(value,['budget','acosTarget','ordersTarget','spent','acosActual','orders7d'],number),
    ...readFields(value,['start','end'],date),
    status:state(value.status,['未开始','方案编写中','待审核','执行中','已结束','wait','doing','done']),
    actions:actions(value.actions)
  };
}

export function publishedTrackerStages(link){
  const {content,promo,reviews}=link;
  const stages=readFields(link,['issue'],text);
  if(content){
    const review=readFields(content.review,['mgr','gm'],record=>typeof record?.ok==='boolean'?{
      ok:record.ok,at:date(typeof record.at==='string'?record.at.slice(0,10):''),note:text(record.note)
    }:undefined);
    stages.content={
      ...readFields(content,assets,items=>Array.isArray(items)?items.slice(0,40).map(value=>state(value,itemStates)||'wait'):undefined),
      owners:readFields(content.owners,assets,text),dues:readFields(content.dues,assets,date),
      frontUrl:listingUrl(content.frontUrl,link.asin),note:text(content.note),review
    };
  }
  if(promo){
    const history=clampRows(promo.history,50).filter(row=>row&&typeof row==='object').map(plan);
    const legacy=Array.isArray(promo.legacy)?clampRows(promo.legacy,20).filter(row=>row&&typeof row==='object').map(plan):undefined;
    const phases=legacy?undefined:clampRows(promo.phases,20).map(row=>row?plan(row):null);
    stages.promo={...plan(promo),history,legacy,phases};
  }
  if(reviews){
    stages.reviews={
      ...readFields(reviews,['rating','count','target','vineSent','vineReviewed','rar'],number),
      dist:Array.isArray(reviews.dist)?reviews.dist.slice(0,5).map(number):undefined,
      plan:actions(reviews.plan),
      bad:clampRows(reviews.bad,100).filter(row=>row&&typeof row==='object').map(row=>({
        ...readFields(row,['issue','action'],text),star:number(Number(row.star)),date:date(row.date),status:state(row.status,['open','doing','closed'])
      }))
    };
  }
  return stages;
}
