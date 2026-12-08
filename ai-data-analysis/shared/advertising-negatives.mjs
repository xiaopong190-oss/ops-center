import {randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {claimAdvertisingDispatch,createAdvertisingOutbox} from './advertising-outbox.mjs';

const tool='advertising_add_negative_keywords';
const matchLimits={negativeExact:10,negativePhrase:4};
const pending=new Set(['queued','sending','approval','unknown','executed']);
const rejected=new Set(['rejected','denied','failed','canceled','cancelled','expired']);
const completed=new Set(['executed','success','succeeded','completed']);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxRows=1000;
const maxBytes=350000;
const fail=(status,message)=>Object.assign(Error(message),{status});
const termKey=value=>String(value).normalize('NFKC').toLowerCase();
const publicRecord=({approvalRef,...record})=>record;

function keywordItems(input){
  if(!Object.hasOwn(matchLimits,input.match)||!['group','campaign'].includes(input.level)||
    typeof input.text!=='string')throw fail(400,'请选择否定层级、匹配方式并输入搜索词');
  const terms=new Map();
  for(const raw of input.text.split(/\r?\n/)){
    const keyword=raw.trim().replace(/\s+/gu,' ');
    if(!keyword)continue;
    if(/[\p{Cc}\p{Cf}]/u.test(keyword)||[...keyword].length>80||keyword.split(' ').length>matchLimits[input.match])
      throw fail(400,`每条否词最多 ${matchLimits[input.match]} 个词、80 个字符，且不能含控制字符`);
    if(/^B0[A-Z0-9]{8}$/i.test(keyword))throw fail(400,'ASIN 请通过否定商品投放处理');
    if(!terms.has(termKey(keyword)))terms.set(termKey(keyword),keyword);
  }
  if(!terms.size||terms.size>maxRows)throw fail(400,`请输入 1 至 ${maxRows} 条否定关键词`);
  return [...terms.values()];
}

function request(record){
  const {target,level,terms,match}=record;
  return {profileId:Number(target.profile),negativeKeywords:terms.map(keyword=>({
    campaignId:target.campaign,...(level==='group'?{adGroupId:target.group}:{}),
    keyword,matchType:match,state:'ENABLED'
  }))};
}

function receipt(reply,record){
  // MCP may return the OpenAPI body directly or wrap it in an execution result after approval.
  const candidates=[reply,reply?.data,reply?.result,reply?.execution_result,
    reply?.execution?.result,reply?.business_result];
  const bodies=candidates.flatMap(value=>{
    let body=value;
    if(typeof value==='string')try{body=JSON.parse(value);}catch{return [];}
    return [body,body?.data,body?.result?.data];
  }).filter(Boolean);
  const body=bodies.find(v=>Array.isArray(v.success)&&Array.isArray(v.error));
  if(!body)return null;
  const unique=items=>new Set(items.map(item=>item?.index)).size===items.length;
  if(!unique([...body.success,...body.error])||[...body.success,...body.error].some(item=>
    !Number.isInteger(item?.index)||item.index<0||item.index>=record.terms.length))return null;
  const success=new Map(body.success.map(item=>[item.index,item.target]));
  const errors=new Map(body.error.map(item=>[item.index,item.errors]));
  return record.terms.map((text,index)=>{
    const target=success.get(index);
    const group=String(target?.adGroupId??'');
    const level=record.level==='group'?'AD_GROUP':'CAMPAIGN';
    if(target&&/^\d{1,30}$/.test(String(target.targetId))&&String(target.campaignId)===record.target.campaign&&
      (record.level==='group'?group===record.target.group:group===''||group==='0')&&
      (!target.targetLevel||target.targetLevel===level)&&target.state==='ENABLED'&&target.targetType==='KEYWORD')
      return {text,status:'created',targetId:String(target.targetId)};
    if(errors.has(index)){
      const code=String(errors.get(index)?.[0]?.code??'');
      return {text,status:'rejected',code:/^[A-Z0-9_-]{1,60}$/i.test(code)?code:''};
    }
    return {text,status:'unknown'};
  });
}

export function advertisingNegatives({directory,now,mcpWrite,approvalStatus,resolve,verifyGroup}){
  const locks=new Set();
  const campaignKey=target=>[target.sid,target.profile,target.campaign].join('-');
  const folder=target=>join(directory,'advertising-negative-keywords',campaignKey(target));
  const file=(target,id)=>join(folder(target),id+'.json');

  async function save(record){
    const dir=folder(record.target),temp=join(dir,randomUUID()+'.tmp');
    await mkdir(dir,{recursive:true,mode:0o700});
    await writeFile(temp,JSON.stringify(record),{mode:0o600,flag:'wx',flush:true});
    await rename(temp,file(record.target,record.id));
    return record;
  }
  function change(record,status,extra={}){
    return save({...record,...extra,status,updatedAt:new Date(now()).toISOString()});
  }
  async function records(target){
    let names;
    try{names=await readdir(folder(target));}catch(e){if(e.code==='ENOENT')return [];throw e;}
    const items=await Promise.all(names.filter(name=>name.endsWith('.json')).map(name=>
      readFile(join(folder(target),name),'utf8').then(JSON.parse)));
    return items.filter(item=>item.status!=='preview').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  }
  async function load(target,id){
    if(!uuid.test(id??''))throw fail(400,'请选择有效的否词预览或提交记录');
    let previous;
    try{previous=JSON.parse(await readFile(file(target,id),'utf8'));}
    catch(e){if(e.code==='ENOENT')throw fail(404,'未找到该否词请求');throw e;}
    if(previous.target.group!==target.group)throw fail(404,'否词请求不属于当前广告组');
    return previous;
  }
  async function locked(target,work){
    const key=campaignKey(target);
    if(locks.has(key))throw fail(409,'此广告活动已有否词请求正在处理，请稍后查询');
    locks.add(key);
    try{return await work();}finally{locks.delete(key);}
  }
  function settle(record,reply){
    const results=receipt(reply,record);
    if(!results)return null;
    const states=new Set(results.map(item=>item.status));
    const status=states.has('unknown')?'unknown':states.size>1?'partial':states.has('created')?'created':'rejected';
    return change(record,status,{results});
  }
  async function confirm(target,record){
    if(record.status!=='preview')return record;
    if(now()-Date.parse(record.updatedAt)>15*60*1000)throw fail(409,'预览已过期，请重新预览');
    const selected=new Set(record.terms.map(termKey));
    const overlaps=item=>item.level==='campaign'||record.level==='campaign'||item.target.group===record.target.group;
    if((await records(target)).some(item=>pending.has(item.status)&&overlaps(item)&&item.match===record.match&&
      item.terms.some(term=>selected.has(termKey(term)))))
      throw fail(409,'相同范围有相关词条正在审批或待核对，请先刷新提交记录');
    return change(record,'queued',{confirmedAt:new Date(now()).toISOString()});
  }
  async function dispatch(master,record){
    if(now()-Date.parse(record.confirmedAt)>15*60_000)
      return change(record,'blocked',{reason:'本地待同步已超过 15 分钟，请重新确认否词'});
    try{
      const target=await resolve(master,record.target);
      await verifyGroup(target);
    }catch(error){
      const blocked=error.status>=400&&error.status<500&&error.status!==429;
      return change(record,blocked?'blocked':'queued',{reason:blocked?error.message:'暂时无法核对领星广告组，稍后会重试',
        nextAttemptAt:new Date(now()+30_000).toISOString()});
    }
    if(!mcpWrite)return change(record,'blocked',{reason:'本机未接入领星 MCP 否词写入'});
    if(!await claimAdvertisingDispatch(file(record.target,record.id)))return record;
    record=await change(record,'sending',{reason:'',nextAttemptAt:null});
    let reply;
    try{reply=await mcpWrite(tool,request(record));}
    catch{return change(record,'unknown',{reason:'提交结果不明确，系统不会重复提交，请核对领星记录'});}
    if(uuid.test(reply?.approval_ref??''))return change(record,'approval',{approvalRef:reply.approval_ref});
    return settle(record,reply)??change(record,'unknown');
  }
  async function refresh(record){
    if(!['approval','executed','unknown'].includes(record.status)||!record.approvalRef||!approvalStatus)return record;
    const reply=await approvalStatus(record.approvalRef);
    const approval=String(reply?.approval_status??reply?.approvalStatus??reply?.approval?.status??'').toLowerCase();
    const execution=String(reply?.execution_status??reply?.executionStatus??reply?.execution?.status??'').toLowerCase();
    if(rejected.has(approval)||rejected.has(execution))return change(record,'rejected');
    if(completed.has(execution))return settle(record,reply)??change(record,'executed');
    return record;
  }
  const tick=createAdvertisingOutbox(join(directory,'advertising-negative-keywords'),{now,
    canReconcile:record=>Boolean(record.approvalRef)&&['approval','executed','unknown'].includes(record.status),
    process:(master,record)=>locked(record.target,async()=>{
      const previous=await load(record.target,record.id);
      if(previous.status==='queued')return dispatch(master,previous);
      return refresh(previous);
    })});
  return {
    tick,
    async handle(req,url,send,master,origin){
      const match=url.pathname.match(/^\/api\/advertising\/negatives(?:\/(preview|confirm|status))?$/);
      if(!match)return false;
      const action=match[1],respond=(code,body)=>{send(code,body);return true;};
      if(req.headers['sec-fetch-site']==='cross-site')return respond(403,{error:'需要系统同源访问'});
      if(req.method!==(action?'POST':'GET'))return respond(405,{error:'不支持的请求方法'});
      try{
        let p=Object.fromEntries(url.searchParams);
        if(action){
          if(req.headers.origin!==origin||req.headers['content-type']?.split(';')[0].trim()!=='application/json')
            throw fail(403,'需要系统同源 JSON 请求');
          let size=0;
          const chunks=[];
          for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw fail(413,'请求过长');chunks.push(chunk);}
          try{p=JSON.parse(Buffer.concat(chunks).toString());}catch{throw fail(400,'请求格式无效');}
        }
        if(!p||typeof p!=='object'||typeof p.group!=='string'||!p.group)
          throw fail(400,'请从关键词报表行选择所属广告组');
        if(!mcpWrite)throw fail(503,'当前系统未接入领星 MCP 否词写入');
        const target=await resolve(master,p,{localOnly:action==='confirm'||!action});
        if(!action)return respond(200,{records:(await records(target)).filter(r=>r.target.group===target.group).slice(0,8).map(publicRecord)});
        if(action==='preview'){
          const terms=keywordItems(p),names=await verifyGroup(target);
          const record=await change({id:randomUUID(),target:{...target,...names},level:p.level,match:p.match,terms},'preview');
          return respond(200,{record:publicRecord(record)});
        }
        if(action==='confirm'&&p.confirmed!==true)throw fail(400,'请先确认所选范围和否词');
        const record=await locked(target,async()=>{
          const previous=await load(target,p.id);
          return action==='confirm'?confirm(target,previous):refresh(previous);
        });
        return respond(200,{record:publicRecord(record)});
      }catch(e){return respond(e.status||502,{error:e.status?e.message:'领星否词请求暂不可用，请稍后核对'});}
    }
  };
}
