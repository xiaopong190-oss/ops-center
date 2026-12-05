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

export function reviewEvidence({scope,filters,shop,currency,rows,metrics}){
  const names={campaign:'广告活动',group:'广告组',keyword:'关键词'};
  const selected=Object.fromEntries(levels.filter(level=>filters[level]&&rows.length).map(level=>[
    names[level],{ID:rows[0][level],名称:rows[0][level+'Name']||rows[0][level]}
  ]));
  return {
    店铺:shop,范围:{...scope},币种:currency,筛选:{...filters},已选对象:selected,
    覆盖:Object.fromEntries(levels.map(level=>[names[level],groups(rows,level).length])),
    明细条数:rows.length,数值:metrics,
    ACOS百分比:ratio(metrics.spend,metrics.sales,100),ROAS:ratio(metrics.sales,metrics.spend),
    花费前五项:groups(rows,scope.basis==='keyword'?'keyword':'group').slice(0,5).map(g=>({
      活动:g.row.campaignName||g.row.campaign,组:g.row.groupName||g.row.group,名称:g.name,花费:g.spend,销售:g.sales
    }))
  };
}
