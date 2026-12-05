export const fields=['spend','sales','clicks','impressions','orders'];
export const levels=['campaign','group','keyword'];
export function entityKey(row,level) {
  return JSON.stringify([row.profile,...levels.slice(0,levels.indexOf(level)+1).map(k=>row[k])]);
}
export function scoped(rows,filters) {
  return rows.filter(r=>levels.every(k=>!filters[k] || entityKey(r,k)===filters[k]));
}
export function totals(rows) {
  return Object.fromEntries(fields.map(k=>[k,rows.length && rows.every(r=>Number.isFinite(r[k])) ? rows.reduce((v,r)=>v+r[k],0) : null]));
}
export function groups(rows,level) {
  const result=new Map();
  for (const row of rows) {
    if (!row[level]) continue;
    const key=entityKey(row,level);
    if (!result.has(key)) result.set(key,{key,row,rows:[]});
    result.get(key).rows.push(row);
  }
  return [...result.values()].map(({key,row,rows})=>({key,row,name:row[level+'Name']||row[level],...totals(rows)}))
    .sort((a,b)=>(b.spend??-Infinity)-(a.spend??-Infinity));
}
export function ratio(a,b,factor=1) {return Number.isFinite(a)&&b>0 ? a/b*factor : null;}

export const biddingZones={precise:'精准区',fuzzy:'模糊区',waste:'浪费区'};
export function biddingDiagnosis({rows,metrics,scope,filters},input={}){
  const {clicks,impressions,spend,orders}=metrics;
  const observed={ctr:ratio(clicks,impressions,100),cpc:ratio(spend,clicks),
    cvr:ratio(orders,clicks,100),cpa:ratio(spend,orders)};
  const supported=scope.basis==='keyword' && Boolean(filters.keyword) && rows.length>0 &&
    rows.every(row=>['sp','sponsoredproducts'].includes(String(row.type).toLowerCase().replace(/[^a-z]/g,'')));
  if(!supported)return {observed,supported};

  const provided=key=>input[key]!=null && String(input[key]).trim()!=='';
  const numeric=key=>provided(key)?Number(input[key]):NaN;
  const price=numeric('price'), targetAcos=numeric('targetAcos');
  const allowedSpend=price*(targetAcos/100);
  const validTarget=price>0 && targetAcos>0 && Number.isFinite(allowedSpend) && allowedSpend>0;
  const threshold=cpc=>{
    const cvr=cpc/allowedSpend*100;
    return Number.isFinite(cpc) && cpc>=0 && Number.isFinite(cvr)?cvr:null;
  };
  const scenario=validTarget?{price,targetAcos,targetCvr:threshold(observed.cpc),
    cpcCeiling:observed.cvr==null?null:observed.cvr/100*allowedSpend}:null;
  const entered=['marginalCpc','lower','upper','lever'].some(provided);
  if(!validTarget)return {observed,supported,scenario,experiment:null,
    status:entered||['price','targetAcos'].some(provided)?'missing-target':'not-configured'};
  if(!entered)return {observed,supported,scenario,experiment:null,status:'needs-experiment'};

  const marginalCpc=numeric('marginalCpc'),lower=numeric('lower'),upper=numeric('upper');
  const targetCvr=threshold(marginalCpc);
  if(!['bid','placement'].includes(input.lever) || targetCvr==null || !Number.isFinite(targetCvr) ||
    !(lower>=0 && upper<=100 && upper>=lower))
    return {observed,supported,scenario,experiment:null,status:'invalid-experiment'};

  // Normalize round-off at the exact interval boundaries before comparing percentage points.
  const round=value=>Number(value.toFixed(10));
  const zone=round(lower)>=round(targetCvr)?'precise':round(upper)<round(targetCvr)?'waste':'fuzzy';
  return {observed,supported,scenario,status:'classified',
    experiment:{lever:input.lever,marginalCpc,lower,upper,targetCvr,zone}};
}

export function reviewEvidence({scope,filters,shop,currency,rows,metrics,retrievedAt}){
  const names={campaign:'广告活动',group:'广告组',keyword:'关键词'};
  const selected=Object.fromEntries(levels.filter(level=>filters[level]&&rows.length).map(level=>[
    names[level],{ID:rows[0][level],名称:rows[0][level+'Name']||rows[0][level]}
  ]));
  return {
    店铺:shop,范围:{...scope},币种:currency,筛选:{...filters},已选对象:selected,
    ...(retrievedAt?{报表读取时间:retrievedAt}:{}),
    覆盖:Object.fromEntries(levels.map(level=>[names[level],groups(rows,level).length])),
    明细条数:rows.length,数值:metrics,
    ACOS百分比:ratio(metrics.spend,metrics.sales,100),ROAS:ratio(metrics.sales,metrics.spend),
    花费前五项:groups(rows,scope.basis==='keyword'?'keyword':'group').slice(0,5).map(g=>({
      活动:g.row.campaignName||g.row.campaign,组:g.row.groupName||g.row.group,名称:g.name,花费:g.spend,销售:g.sales
    }))
  };
}
