import {reportRequest} from './tracker-reports.mjs';
import {globalSource} from './source.mjs';

const settings={
  api:['LINGXING_APP_ID','LINGXING_APP_SECRET'],
  mcp:['LINGXING_MCP_URL','LINGXING_MCP_SHOPS_TOOL','LINGXING_MCP_ORDERS_TOOL','LINGXING_MCP_DETAILS_TOOL'],
  llm:['OPENAI_API_KEY','OPENAI_MODEL']
};
const labels={api:'领星 API',mcp:'领星 MCP',llm:'OpenAI 模型 API'};
export function connections(env=process.env,{fetchImpl=fetch,sourceFactory=globalSource,businessMcp}={}){
  const selected=businessMcp?'mcp':env.LINGXING_TRANSPORT||'api', clients=new Map();
  function status(id){
    if(id==='mcp'&&businessMcp)return {id,label:labels[id],configured:true,missing:[],business:true};
    const missing=settings[id].filter(key=>!env[key]?.trim());
    return {id,label:labels[id],configured:!missing.length,missing,model:id==='llm'?env.OPENAI_MODEL:undefined};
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
  async function trackerRead(path,args){
    if(selected==='mcp'){
      const {args:params}=reportRequest(path,args);
      try{return await dataClient('mcp').read(path,params);}catch(error){if(!status('api').configured)throw error;}
    }
    return dataClient('api').read(path,args);
  }
  async function openai(path,options){
    requireSettings('llm');
    const response=await fetchImpl('https://api.openai.com/v1/'+path,{...options,redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'}});
    if(!response.ok)throw Error('OpenAI HTTP '+response.status);
    return response.json();
  }
  return {
    freightApi:()=>dataClient('api'),
    describe:()=>({selected,providers:Object.keys(settings).map(status)}),
    source:{...(businessMcp && {report:(...args)=>businessMcp.business(...args)}),trackerTool:(tool,args)=>dataClient('mcp').trackerTool(tool,args),trackerRead,transport:selected.toUpperCase(),
      read:(...args)=>dataClient().read(...args),orderDetails:(...args)=>dataClient().orderDetails(...args),
      convertServiceFee:(...args)=>dataClient().convertServiceFee(...args)},
    async check(id){
      requireSettings(id);
      if(id==='llm')await openai('models/'+encodeURIComponent(env.OPENAI_MODEL),{method:'GET'});
      else await dataClient(id).read('/erp/sc/data/seller/lists',{});
      return {ok:true};
    },
    async generate(input, research){
      const domains=['com','co.uk','co.jp','ca','de','fr','it','es','com.au','com.mx'].flatMap(site=>['sell.amazon.'+site,'sellercentral.amazon.'+site]);
      const lookup=research==='warehouse-amazon';
      const search=lookup ? {tools:[{type:'web_search',filters:{allowed_domains:domains}}],tool_choice:'required'} : {};
      const result=await openai('responses',{method:'POST',body:JSON.stringify({model:env.OPENAI_MODEL,input,...search,store:false,max_output_tokens:2048})});
      const text=result.output?.filter(o=>o.type==='message').flatMap(o=>o.content||[]).filter(c=>c.type==='output_text').map(c=>c.text).join('\n');
      if(result.status!=='completed'||!text)throw Error('模型未返回完整文本');
      const answer={text,model:result.model||env.OPENAI_MODEL};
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
