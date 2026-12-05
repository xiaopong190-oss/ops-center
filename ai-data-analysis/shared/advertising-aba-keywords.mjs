import {xiyouAbaTool} from './xiyou-market-mcp.mjs';

const day=86_400_000;
export const xiyouMarketSites=new Set(['US','CA','MX','BR','UK','DE','FR','IT','ES','JP','AU','AE','SA']);
export const abaKeyword=value=>typeof value==='string'?value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ').slice(0,500):'';
export const abaDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toJSON()?.slice(0,10)===value;
export const abaCountry=value=>String(value??'').toUpperCase()==='GB'?'UK':String(value??'').toUpperCase();
const date=ms=>new Date(ms).toISOString().slice(0,10);
export function abaWeekFromStart(start){
  if(!abaDate(start)||new Date(start).getUTCDay()!==0)return null;
  return {start,end:date(Date.parse(start)+6*day)};
}
export function fullAbaWeek(start,end){
  if(!abaDate(end))return null;
  const d=new Date(end);
  const first=date(d.valueOf()-((d.getUTCDay()+1)%7+6)*day);
  return first>=start?abaWeekFromStart(first):null;
}
const snapshotFile=(country,period)=>'advertising-aba-'+country+'-'+period.start+'.json';
const snapshotName=/^advertising-aba-([A-Z]{2})-(\d{4}-\d{2}-\d{2})\.json$/;
const validAsin=value=>typeof value==='string'&&/^[A-Z0-9]{10}$/.test(value);
const numeric=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;
const share=value=>{const n=numeric(value);return n!==null&&n<=1?n*100:null;};
const validShare=value=>value===null||Number.isFinite(value)&&value>=0&&value<=100;
const validLeader=item=>validAsin(item?.asin)&&validShare(item.clickShare)&&validShare(item.conversionShare);
const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));

function xyRows(result,country,period,keywords,retrievedAt){
  if(!Array.isArray(result?.entities))throw Error('西柚 ABA 周报响应无法核对');
  const rows=new Map();
  for(const entity of result.entities){
    const query=abaKeyword(entity?.searchTerm);
    if(entity?.country!==country||!keywords.includes(query)||!Array.isArray(entity.trends))continue;
    const matches=entity.trends.filter(row=>row?.reportFromDate===period.start&&row?.reportToDate===period.end);
    if(!matches.length)continue;
    if(matches.length!==1||rows.has(query))throw Error('西柚 ABA 周报包含重复关键词记录');
    const report=matches[0];
    const leaders=(Array.isArray(report.topAsins)?report.topAsins:[]).filter(item=>validAsin(item?.asin)).map(item=>({
      asin:item.asin,clickShare:share(item.clickShare),conversionShare:share(item.conversionShare)}));
    if(new Set(leaders.map(item=>item.asin)).size!==leaders.length)throw Error('西柚 ABA 周报包含重复商品记录');
    const rank=numeric(report.searchFrequencyRank),searchVolume=numeric(report.weeklySearchVolume);
    if(rank!==null||searchVolume!==null||leaders.length)rows.set(query,{query,rank,searchVolume,leaders,retrievedAt});
  }
  return rows;
}

export function advertisingAbaKeywords({read,write,list=async()=>[],xiyou,now=Date.now}){
  const pending=new Map();
  async function records(file,country,period){
    let snapshot;
    try{snapshot=await read(file);}catch(error){if(error.code==='ENOENT')return new Map();throw error;}
    if(snapshot?.version!==1||snapshot.source!==xiyouAbaTool||snapshot.country!==country||snapshot.week?.start!==period.start||
      snapshot.week?.end!==period.end||!Array.isArray(snapshot.records))throw Error('本机 ABA 关键词库范围无法核对');
    const rows=new Map();
    for(const item of snapshot.records){
      if(!item?.query||abaKeyword(item.query)!==item.query||rows.has(item.query)||!stamp(item.retrievedAt)||
        !Array.isArray(item.leaders)||!item.leaders.every(validLeader)||
        ![item.rank,item.searchVolume].every(value=>value===null||Number.isFinite(value)&&value>=0))
        throw Error('本机 ABA 关键词库包含无效记录');
      rows.set(item.query,item);
    }
    return rows;
  }
  async function readWeek(country,period){
    if(!xiyouMarketSites.has(country)||abaWeekFromStart(period?.start)?.end!==period?.end||!period?.end)
      throw Error('西柚 ABA 站点或报告周无效');
    return records(snapshotFile(country,period),country,period);
  }
  async function knownKeywords(){
    const tracked=new Map();
    for(const name of await list()){
      const match=snapshotName.exec(name);
      if(!match||!xiyouMarketSites.has(match[1]))continue;
      const week=abaWeekFromStart(match[2]);
      if(!week)continue;
      // Read each local file defensively so one damaged archive cannot pause unrelated sites.
      const rows=await readWeek(match[1],week).catch(()=>null);
      if(!rows?.size)continue;
      if(!tracked.has(match[1]))tracked.set(match[1],new Set());
      for(const query of rows.keys())tracked.get(match[1]).add(query);
    }
    return tracked;
  }
  async function sync({country,period,keywords,refresh=false}){
    if(!xiyouMarketSites.has(country)||abaWeekFromStart(period?.start)?.end!==period?.end||!period?.end)
      throw Error('西柚 ABA 站点或报告周无效');
    const queries=[...new Set(keywords.map(abaKeyword).filter(Boolean))];
    const file=snapshotFile(country,period);
    const previous=pending.get(file)??Promise.resolve();
    const task=previous.catch(()=>{}).then(async()=>{
      const saved=await records(file,country,period);
      const needed=queries.filter(query=>refresh||!saved.has(query));
      let imported=new Map(),syncError='';
      if(needed.length){
        try{
          const result=await xiyou(xiyouAbaTool,{country,keywords:needed,start_week:period.start,end_week:period.end});
          imported=xyRows(result,country,period,needed,new Date(now()).toISOString());
        }catch{syncError='西柚 ABA 周报本次同步失败';}
        if(imported.size){
          for(const [key,row] of imported)saved.set(key,row);
          try{await write(file,{version:1,source:xiyouAbaTool,country,week:period,records:[...saved.values()]});}
          catch{throw Error('本机 ABA 关键词库写入失败');}
        }
      }
      const retainedCount=needed.filter(query=>saved.has(query)&&!imported.has(query)).length;
      return {records:queries.flatMap(query=>saved.has(query)?[saved.get(query)]:[]),syncError,
        storage:{mode:retainedCount?'previous':imported.size?'synced':'saved',syncedCount:imported.size,retainedCount}};
    });
    pending.set(file,task);
    try{return await task;}finally{if(pending.get(file)===task)pending.delete(file);}
  }
  return Object.assign(sync,{readWeek,knownKeywords});
}
