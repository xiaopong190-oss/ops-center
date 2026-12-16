import {ratio} from './advertising-metrics.mjs';

export const segments=[
  ['top','搜索首页首位','先验证高曝光位置能否带来更多订单。'],
  ['rest','搜索其余位置','与首页首位分开比较点击成本和转化。'],
  ['detail','商品页面','按同一批商品投放目标核对订单。'],
  ['business','企业购','单独核对企业买家的订单与客单价。'],
  ['audience','受众','限定同一人群包，用未加价组作对照。'],
  ['video','视频广告','固定商品和定向，仅替换视频素材，比较每次点击带来的销售额。']
];

export function planKey({scope,filters,currency,retrievedAt}){
  return JSON.stringify([scope.sid,scope.start,scope.end,scope.basis,filters.campaign,filters.group,filters.keyword,currency,retrievedAt]);
}

export function value(input){
  if(typeof input!=='number'&&typeof input!=='string'||String(input).trim()==='')return null;
  const n=Number(input);
  return Number.isFinite(n)&&n>=0?n:null;
}

export function economics(metrics,target){
  const {sales,spend,clicks,orders}=metrics;
  const roas=ratio(sales,spend),cpc=ratio(spend,clicks);
  const valid=[sales,spend,clicks,orders].every(v=>Number.isFinite(v)&&v>=0)
    &&Number.isSafeInteger(clicks)&&Number.isSafeInteger(orders)&&clicks>0&&spend>0
    &&(sales>0)===(orders>0);
  const raw=valid&&target>0?sales/clicks/target:null;
  const limit=Number.isFinite(raw)?raw:null;
  const ready=valid&&clicks>=20&&orders>=3&&limit>0&&Number.isFinite(limit);
  return {roas,cpc,limit,ready};
}

function testPrice(current,limit,scale){
  const next=Math.max(Math.ceil(current*.9*scale-1e-8),Math.floor(Math.min(current*1.05,limit)*scale+1e-8))/scale;
  return next<=0||next===current||next>current*1.05+1e-9?null:next;
}

// One independent experiment per row. Never infer a segment from the campaign total.
export function bidPlan(metrics,draft,blocked=false,digits=2){
  const target=value(draft.target),base=value(draft.base);
  const scale=10**digits;
  const priceOK=n=>n>0&&Number.isSafeInteger(Math.round(n*scale))&&Math.abs(n*scale-Math.round(n*scale))<1e-6;
  const summary=economics(metrics,target);
  const baseNext=!blocked&&summary.ready&&priceOK(base)
    ?testPrice(base,summary.roas<target?Math.min(base,summary.limit):summary.limit,scale):null;
  const rows=segments.map(([id,label,hint])=>{
    const input=draft[id]||{};
    const uplift=value(input.uplift);
    const current=id==='video'?value(input.bid):base>0&&uplift!==null&&Number.isInteger(uplift)&&uplift<=900
      ?base*(1+uplift/100):null;
    const sample=Object.fromEntries(['spend','sales','clicks','orders'].map(k=>[k,value(input[k])]));
    const stats=economics(sample,target);
    const row={id,label,hint,current,uplift,sample,...stats,next:null};
    if(blocked)return {...row,action:'报表待核对'};
    if(!(target>0))return {...row,action:'待定成本线'};
    if(Object.values(sample).some(x=>x===null))return {...row,action:'待补明细'};
    if(!(sample.spend>0&&sample.clicks>0&&Number.isSafeInteger(sample.clicks)&&Number.isSafeInteger(sample.orders))
      ||(sample.sales>0)!==(sample.orders>0))return {...row,action:'核对输入'};
    if(!sample.orders&&sample.clicks>=20)return {...row,action:'零单 · 暂缓加价'};
    if(!stats.ready)return {...row,action:'继续采样'};
    if(!(current>0)||!priceOK(id==='video'?current:base))
      return {...row,action:id==='video'?'核对视频出价':'核对基础价和加价'};
    const upper=stats.roas<target?Math.min(current,stats.limit):stats.limit;
    // Test one small change, using the static bid as a conservative cost proxy.
    if(id==='video'){
      const next=testPrice(current,upper,scale);
      if(next===null)return {...row,action:'维持观察'};
      return {...row,next,action:next>current?'小幅试投':'下调试投'};
    }
    const cap=Math.floor((upper/base-1)*100+1e-8);
    const next=Math.max(0,Math.min(900,uplift+5,Math.max(uplift-10,cap)));
    if(next===uplift)return {...row,action:cap<0?'先降基础价':'维持观察'};
    return {...row,next,action:next>uplift?'试提高':'试下调'};
  });
  return {target,base,baseNext,summary,rows,first:firstExperiment(rows)};
}

export function firstExperiment(rows){
  return rows.filter(row=>row.next!==null).sort((a,b)=>
    (b.current>b.limit)-(a.current>a.limit)||b.sample.spend-a.sample.spend)[0];
}
