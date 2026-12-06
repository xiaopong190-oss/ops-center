import {financeResponseFormat} from './finance-response-format.mjs';
import {missingCapability,quotaExceeded} from './mcp-errors.mjs';
import {hourlyPath,performancePath,reportRequest} from './tracker-reports.mjs';
import {globalSource} from './source.mjs';
import {savedModelSettings} from './openai-vault.mjs';

const settings={
  api:['LINGXING_APP_ID','LINGXING_APP_SECRET'],
  mcp:['LINGXING_MCP_URL','LINGXING_MCP_SHOPS_TOOL','LINGXING_MCP_ORDERS_TOOL','LINGXING_MCP_DETAILS_TOOL'],
  llm:['OPENAI_API_KEY','OPENAI_MODEL']
};
const labels={api:'领星 API',mcp:'领星 MCP',llm:'OpenAI 模型 API'};
function modelStatus(values){
  const key=values.OPENAI_API_KEY?.trim();
  const id=values.OPENAI_MODEL?.trim();
  // A key pasted into the model field must not become public metadata or a URL.
  const model=id && /^[\w.:-]+$/.test(id) && !/^(?:key_|sk[-_])/i.test(id) && id!==key ? id : undefined;
  const missing=[];
  if(!key)missing.push('OPENAI_API_KEY');
  if(!model)missing.push('OPENAI_MODEL');
  return {key,model,missing};
}
export function connections(env=process.env,{fetchImpl=fetch,sourceFactory=globalSource,businessMcp}={}){
  const selected=businessMcp || env.LINGXING_MCP_URL?.trim() && env.LINGXING_MCP_SHOPS_TOOL?.trim() ? 'mcp' : env.LINGXING_TRANSPORT||'api';
  const clients=new Map();
  function modelSettings(){
    const configured=modelStatus(env);
    if(env!==process.env || !configured.missing.length)return configured;
    const saved=savedModelSettings();
    return saved?modelStatus(saved):configured;
  }
  function status(id){
    if(id==='mcp'&&businessMcp)return {id,label:labels[id],configured:true,missing:[],business:true};
    if(id==='llm'){
      const {model,missing}=modelSettings();
      return {id,label:labels[id],configured:!missing.length,missing,model};
    }
    const missing=settings[id].filter(key=>!env[key]?.trim());
    return {id,label:labels[id],configured:!missing.length,missing};
  }
  function requireSettings(id){
    if(!Object.hasOwn(settings,id))throw Error('未知的接入服务');
    if(!status(id).configured)throw Error(labels[id]+' 缺少服务端配置');
  }
  function dataClient(id=selected){
    if(id==='mcp'&&businessMcp)return businessMcp;
    if(!['api','mcp'].includes(id))throw Error('未知的数据通道');
    requireSettings(id);
    if(!clients.has(id))clients.set(id,sourceFactory({...env,LINGXING_TRANSPORT:id}));
    return clients.get(id);
  }
  async function withFallback(primary, backup){
    if(selected!=='mcp')return backup();
    try{return await primary();}
    catch(error){
      const recoverable=['MCP_UNSUPPORTED','MCP_QUOTA'].includes(error.code) || quotaExceeded(error) ||
        /fetch failed|terminated|socket hang up|ECONNRESET|ETIMEDOUT|MCP 会话连接失败|timed? ?out|网络请求失败/i.test(error.message);
      if(!status('api').configured || !recoverable)throw error;
      return backup(error);
    }
  }
  async function readApiReport(tool,args,originalError){
    const api=dataClient('api');
    if(typeof api.business==='function')return api.business(tool,args);
    if(tool==='query_product_performance_asin_lists'){
      const {sids,query_order_profit,...body}=args;
      return api.read(performancePath,{...body,sid:sids});
    }
    if(tool==='analytics_trend_hour_info'){
      const {...body}=args;
      delete body[args.summary_field];
      return api.read(hourlyPath,body);
    }
    if(tool==='erp_listing')return api.readListing(args);
    throw Object.assign(Error('领星 OpenAPI 未提供已验证的同口径报表：'+tool,{cause:originalError}),{code:'API_REPORT_UNSUPPORTED'});
  }
  function report(tool,args){
    return withFallback(()=>{
      const mcp=dataClient('mcp');
      if(typeof mcp.business!=='function')throw missingCapability();
      return mcp.business(tool,args);
    },error=>readApiReport(tool,args,error));
  }
  function trackerRead(path,args){
    const {args:params,tool}=reportRequest(path,args);
    return withFallback(()=>{
      const mcp=dataClient('mcp');
      return typeof mcp.business==='function'?mcp.business(tool,params):mcp.read(path,params);
    },()=>dataClient('api').read(path,args));
  }
  function requireModel(){
    const values=modelSettings();
    if(values.missing.length)throw Error(labels.llm+' 缺少服务端配置');
    return values;
  }
  async function openai(key,path,options){
    const response=await fetchImpl('https://api.openai.com/v1/'+path,{...options,redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'}});
    if(!response.ok)throw Error('OpenAI HTTP '+response.status);
    return response.json();
  }
  return {
    freightApi:()=>dataClient('api'),
    describe:()=>({selected,priority:['mcp','api'],providers:Object.keys(settings).map(status)}),
    source:{...(businessMcp || status('api').configured ? {report} : {}),
      ...(businessMcp?.writeAdvertising && {writeAdvertising:(...args)=>businessMcp.writeAdvertising(...args)}),
      ...(businessMcp?.advertisingApprovalStatus && {advertisingApprovalStatus:ref=>businessMcp.advertisingApprovalStatus(ref)}),
      trackerTool:report,trackerRead,transport:selected.toUpperCase(),
      read:(...args)=>withFallback(()=>dataClient('mcp').read(...args),()=>dataClient('api').read(...args)),
      orderDetails:(...args)=>withFallback(()=>dataClient('mcp').orderDetails(...args),()=>dataClient('api').orderDetails(...args)),
      convertServiceFee:(...args)=>dataClient().convertServiceFee(...args)},
    async check(id){
      if(id==='llm'){
        const {key,model}=requireModel();
        await openai(key,'models/'+encodeURIComponent(model),{method:'GET'});
      }else{
        requireSettings(id);
        await dataClient(id).read('/erp/sc/data/seller/lists',{});
      }
      return {ok:true};
    },
    async generate(input, research, format){
      const domains=['com','co.uk','co.jp','ca','de','fr','it','es','com.au','com.mx'].flatMap(site=>['sell.amazon.'+site,'sellercentral.amazon.'+site]);
      const lookup=research==='warehouse-amazon';
      const search=lookup ? {tools:[{type:'web_search',filters:{allowed_domains:domains}}],tool_choice:'required'} : {};
      const {key,model}=requireModel();
      const structured = !lookup && format==='finance-attribution';
      const textConfig = structured ? {text:{format:financeResponseFormat(input)}} : {};
      const result=await openai(key,'responses',{method:'POST',body:JSON.stringify({model,input,...search,...textConfig,store:false,max_output_tokens:2048})});
      const content=result.output?.filter(o=>o.type==='message').flatMap(o=>o.content||[]) || [];
      const text=content.filter(c=>c.type==='output_text').map(c=>c.text).join('\n') ||
        (structured ? content.find(c=>c.type==='refusal')?.refusal : '');
      if ((!structured && result.status!=='completed') || !text) throw Error('模型未返回完整文本');
      const answer={text,model:result.model||model};
      if (lookup) {
        const searched=result.output.some(o=>o.type==='web_search_call' && o.status==='completed');
        const citations=result.output.flatMap(o=>o.content||[]).flatMap(c=>c.annotations||[]);
        answer.sources=citations.filter(c=>{
          if(c.type!=='url_citation')return false;
          try {const u=new URL(c.url);return u.protocol==='https:' && domains.includes(u.hostname) && !u.pathname.includes('/seller-forums');}
          catch{return false;}
        }).map(({title,url})=>({title,url}));
        if(!searched || !answer.sources.length)throw Error('Amazon citation missing');
      }
      return answer;
    }
  };
}
