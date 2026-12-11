import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {request} from 'node:https';
import {isIPv4} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {promisify} from 'node:util';

const exec=promisify(execFile),origin='https://mcp.xydc.com';
export const xiyouAbaTool='get_keyword_aba_trends';
export const xiyouTermsTool='get_asin_keywords_daily';
export const xiyouTrendTool='get_asin_traffic_trends';
export const xiyouKeywordRankTool='get_asin_keyword_rank_trends';
const allowed=new Set([xiyouAbaTool,xiyouTermsTool,xiyouTrendTool,xiyouKeywordRankTool]);
const configScript="import json,sys,tomllib;s=tomllib.load(open(sys.argv[1],'rb'))['mcp_servers']['xydc-mcp'];print(json.dumps({'url':s['url'],'headers':s.get('http_headers',{})}))";

function directFetch(ip){
  return (input,options={})=>{
    const url=new URL(input instanceof Request?input.url:input);
    if(url.origin!==origin)throw Error('西柚 MCP 域名校验失败');
    const signal=AbortSignal.any([AbortSignal.timeout(18000),...(options.signal?[options.signal]:[])]);
    const headers=Object.fromEntries(new Headers(options.headers));
    if(options.body!=null)headers['content-length']=Buffer.byteLength(options.body);
    return new Promise((resolve,reject)=>{
      // Only the address lookup is overridden. HTTPS verifies the original vendor hostname.
      const req=request(url,{method:options.method,headers,signal,agent:false,lookup(_host,options,callback){
        if(options.all)callback(null,[{address:ip,family:4}]);else callback(null,ip,4);
      }},res=>{
        const headers=new Headers();
        for(const [name,value] of Object.entries(res.headers))if(value)headers.set(name,Array.isArray(value)?value.join(', '):value);
        const body=[204,205,304].includes(res.statusCode)?null:Readable.toWeb(res);
        if(!body)res.resume();
        resolve(new Response(body,{status:res.statusCode,headers}));
      });
      req.on('error',reject);req.end(options.body);
    });
  };
}

export function localXiyouMarket(directory){
  let session;
  async function connect(){
    const {stdout}=await exec('python',['-c',configScript,join(homedir(),'.codex','config.toml')],{windowsHide:true,maxBuffer:32768});
    const {url,headers}=JSON.parse(stdout),endpoint=new URL(url);
    if(endpoint.origin!==origin||endpoint.username||endpoint.password||endpoint.pathname!=='/mcp')throw Error('西柚 MCP 配置无效');
    const local=await readFile(join(directory,'xiyou-mcp-network.json'),'utf8').catch(error=>{
      if(error.code==='ENOENT')return '{}';throw error;
    });
    const ip=process.env.XYDC_MCP_CONNECT_IP||JSON.parse(local).connectIp;
    if(ip&&!isIPv4(ip))throw Error('西柚 MCP 连接地址无效');
    const [{Client},{StreamableHTTPClientTransport}]=await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),import('@modelcontextprotocol/sdk/client/streamableHttp.js')]);
    const client=new Client({name:'advertising-market-evidence',version:'1.0.0'});
    try{
      await client.connect(new StreamableHTTPClientTransport(endpoint,{requestInit:{headers,redirect:'error'},
        ...(ip?{fetch:directFetch(ip)}:{}),reconnectionOptions:{maxRetries:1}}),{timeout:20000});
      return client;
    }catch(error){await client.close();throw error;}
  }
  return async(name,parameters)=>{
    if(!allowed.has(name))throw Error('未开放该西柚市场查询');
    try{
      session??=connect().catch(error=>{session=null;throw error;});
      const client=await session;
      const reply=await client.callTool({name,arguments:parameters},undefined,{timeout:25000});
      if(reply.isError)throw Error('西柚 MCP 未返回可用报表');
      const content=reply.structuredContent??JSON.parse(reply.content?.find(item=>item.type==='text')?.text??'null');
      if(!content?.data)throw Error('西柚 MCP 未返回可用报表');
      return content.data;
    }catch{throw Error('西柚 MCP 查询失败，请检查本机连接、额度或可用日期');}
  };
}
