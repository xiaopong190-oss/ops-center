const day=86400000;
const metrics=['impressions','clicks','spend','sales','orders'];
export const thresholds={negativeClicks:30,windowClicks:20,windowOrders:3,windowOrderDays:2};
const div=(a,b,f=1)=>Number.isFinite(a)&&b>0?a/b*f:null;
const normalize=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const date=value=>new Date(value).toISOString().slice(0,10);
const empty=()=>Object.fromEntries(metrics.map(key=>[key,0]));

export function daysBetween(start,end){
  if(!start||!end)return [];
  const days=[];
  for(let time=Date.parse(start);time<=Date.parse(end);time+=day)days.push(date(time));
  return days;
}

function add(t,row){
  for(const k of metrics)t[k]=t[k]==null||!Number.isFinite(row[k])?null:t[k]+row[k];
}
function rates(t){return {...t,cpc:div(t.spend,t.clicks),cvr:div(t.orders,t.clicks,100),cpa:div(t.spend,t.orders),acos:div(t.spend,t.sales,100)};}

export function termCandidates(rows,seed,targetCpa){
  const terms=new Map();
  const keySeed=normalize(seed);
  for(const row of rows){
    const key=normalize(row.query);
    if(!key||row.isAsin||/^b0[a-z0-9]{8}$/i.test(key))continue;
    if(!terms.has(key))terms.set(key,{query:row.query,match:new Set(),...empty()});
    const term=terms.get(key);
    add(term,row);
    term.match.add(normalize(row.match));
  }
  return [...terms.values()].map(({match,...term})=>{
    const key=normalize(term.query);
    const kind=key===keySeed?'seed':term.orders===0&&term.clicks>=thresholds.negativeClicks&&term.spend>0&&
      (!(targetCpa>0)||term.spend>=targetCpa)?'negative':
      term.orders>0&&[...match].some(m=>['broad','phrase'].includes(m))?'expansion':'observe';
    return {...rates(term),kind,match:[...match].join(' / ')};
  }).sort((a,b)=>(b.orders??-1)-(a.orders??-1)||(b.spend??-1)-(a.spend??-1)||a.query.localeCompare(b.query));
}

export function summarizeHours(records,requestedDays,matureThrough,targetAcos){
  const dates=new Map(records.map(record=>[record.date,record.rows]));
  const eligible=requestedDays.filter(d=>d<=matureThrough);
  const hours=Array.from({length:24},(_,hour)=>({hour,...empty(),mature:empty()}));
  const windows=Array.from({length:12},(_,i)=>({start:i*2,...empty(),orderDays:new Set()}));
  const daily=[];
  for(const d of requestedDays){
    const rows=dates.get(d);
    if(!rows){daily.push({date:d,available:false});continue;}
    const totals=empty();
    for(const row of rows){
      const h=hours[row.hour];
      if(!h)continue;
      add(h,row);add(totals,row);
      if(d<=matureThrough){
        add(h.mature,row);
        const w=windows[Math.floor(row.hour/2)];
        add(w,row);
        if(row.orders>0)w.orderDays.add(d);
      }
    }
    daily.push({date:d,available:true,...rates(totals)});
  }
  const complete=eligible.length>0&&eligible.every(d=>dates.has(d));
  const ranked=windows.map(({orderDays,...slot})=>({...rates(slot),orderDays:orderDays.size}))
    .filter(w=>w.clicks>=thresholds.windowClicks&&w.orders>=thresholds.windowOrders&&w.orderDays>=thresholds.windowOrderDays&&
      w.cpa!=null&&(!(targetAcos>0)||w.acos!=null&&w.acos<=targetAcos))
    .sort((a,b)=>a.cpa-b.cpa||b.orders-a.orders||b.cvr-a.cvr||a.start-b.start);
  return {hours:hours.map(({mature,...h})=>({...rates(h),mature:rates(mature)})),daily,
    eligibleDays:eligible.length,loadedEligibleDays:eligible.filter(d=>dates.has(d)).length,
    loadedDays:requestedDays.filter(d=>dates.has(d)).length,complete,candidates:complete?ranked:[]};
}
