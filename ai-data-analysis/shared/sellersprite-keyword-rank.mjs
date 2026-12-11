import {execFile} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
const endpoint='https://mcp.sellersprite.com/v2/mcp';
const allowed=new Set(['AE','AU','BR','CA','DE','ES','FR','IN','IT','JP','MX','NL','PL','SA','SE','SG','TR','UK','US']);
const termKey=text=>typeof text==='string'?text.trim().toLowerCase():'';
const sourceDay=stamp=>typeof stamp==='string'&&/^\d{4}-\d{2}-\d{2}/.test(stamp)&&Number.isFinite(Date.parse(stamp))?stamp.slice(0,10):null;

async function configuredKey(){
  if(process.env.SELLERSPRITE_SECRET_KEY?.trim())return process.env.SELLERSPRITE_SECRET_KEY.trim();
  const script="import sys,tomllib,urllib.parse;d=tomllib.load(open(sys.argv[1],'rb'));s=next((a for a in d.get('mcp_servers',{}).values() if urllib.parse.urlparse(a.get('url','')).hostname=='mcp.sellersprite.com' and a.get('enabled') is not False),{});print(s.get('http_headers',{}).get('secret-key',''))";
  try{
    const {stdout}=await run('python',['-c',script,join(homedir(),'.codex','config.toml')],{windowsHide:true,timeout:10000,maxBuffer:4096});
    return stdout.trim()||null;
  }catch{return null;}
}

export async function callSellerSpriteRanks({asin,marketplace,cursor=0},getKey=configuredKey){
  if(!/^B[A-Z0-9]{9}$/.test(asin)||!allowed.has(marketplace))throw Error('卖家精灵商品或站点无效');
  const secret=await getKey();
  if(!secret)throw Error('卖家精灵 MCP 未配置');
  let client,phase='connect';
  try{
    const [{Client},{StreamableHTTPClientTransport}]=await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),import('@modelcontextprotocol/sdk/client/streamableHttp.js')]);
    client=new Client({name:'tracker-keyword-rank',version:'1.0.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{'secret-key':secret}},
      fetch:(url,options)=>fetch(url,{...options,redirect:'error'}),reconnectionOptions:{maxRetries:0}}),{timeout:15000});
    phase='query';
    const {tools}=await client.listTools(undefined,{timeout:12000});
    const capability=tools.find(tool=>['keyword.asin.list','keyword_asin_list'].includes(tool.name)&&tool.inputSchema?.properties?.asins);
    if(!capability)throw Object.assign(Error('卖家精灵 MCP 未开放 ASIN 关键词排名'),{code:'TOOL_UNAVAILABLE'});
    const reply=await client.callTool({name:capability.name,arguments:{asins:[asin],marketplace,dataRange:'LAST_30_DAYS',
      includeFields:['keyword','updatedTime','matchedAsins'],page:{cursor,size:100}}},undefined,{timeout:25000});
    const body=reply.structuredContent??JSON.parse(reply.content?.find(part=>part.type==='text')?.text||'null');
    if(/NO_REMAINING_QUOTA|QUOTA_EXHAUSTED|额度不足/.test([body?.code,body?.message].join(' ')))
      throw Object.assign(Error('卖家精灵额度不足'),{code:'NO_QUOTA'});
    if(reply.isError)throw Error('卖家精灵未返回可用自然排名');
    const value=Array.isArray(body?.items)?body:body?.data;
    if(!Array.isArray(value?.items))throw Error('卖家精灵返回格式异常');
    return value;
  }catch(error){
    if(/^卖家精灵/.test(error.message))throw error;
    const code=error.code??error.cause?.code;
    const quota=/NO_REMAINING_QUOTA|QUOTA_EXHAUSTED|quota.{0,22}(?:exhausted|insufficient)|额度.{0,4}(?:不足|用尽)|余额不足/i.test(error.message);
    throw Object.assign(Error(quota?'卖家精灵额度不足':'卖家精灵 MCP '+(phase==='connect'?'连接或授权失败':'排名查询失败')),
      {code:quota?'NO_QUOTA':/^[A-Z_0-9-]+$/.test(String(code))?code:undefined,phase});
  }finally{if(client)await client.close().catch(()=>{});}
}

export async function loadSellerSpriteRanks(call,{asin,site},terms){
  const remaining=new Set(terms),items=[];
  if(!remaining.size||!allowed.has(site))return [];
  let cursor=0;
  // The provider charges per page. Two pages cover the top 200 traffic terms of the listing.
  for(let page=0;page<2;page++){
    const report=await call({asin,marketplace:site,cursor});
    for(const row of report.items){
      const key=termKey(row.keyword);
      if(!remaining.has(key))continue;
      const match=row.matchedAsins?.find(item=>item.asin===asin);
      const value=match?.rank,day=sourceDay(row.updatedTime);
      if(!day||!Number.isSafeInteger(value)||value<1)continue;
      remaining.delete(key);items.push({text:row.keyword.trim(),day,rank:value,source:'sellersprite'});
    }
    if(!remaining.size||!report.page?.hasMore||!Number.isSafeInteger(report.page.nextCursor)||report.page.nextCursor<=cursor)break;
    cursor=report.page.nextCursor;
  }
  return items;
}
