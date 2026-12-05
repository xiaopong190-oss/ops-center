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
