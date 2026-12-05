function reply(result) {
  if (result.isError) throw Error('领星 MCP 请求失败');
  const data=result.structuredContent ?? JSON.parse(result.content.find(item=>item.type==='text')?.text??'null');
  if (!data || data.success===false || (data.code!=null&&!['0','1','200'].includes(String(data.code)))) {
    throw Error('领星 MCP 返回失败');
  }
  return data.data;
}

export async function openWarehouseBusiness(env=process.env) {
  const url=new URL(env.LINGXING_MCP_URL);
  if (url.protocol!=='https:' || url.hostname!=='openmcp.lingxing.com') throw Error('仓库领星 MCP 地址无效');
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
  const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const headers=env.LINGXING_MCP_TOKEN?{Authorization:'Bearer '+env.LINGXING_MCP_TOKEN}:{};
  const client=new Client({name:'ops-center-warehouse',version:'1.0.0'});
  const transport=new StreamableHTTPClientTransport(url,{requestInit:{headers}});
  try {
    await client.connect(transport);
    const {tools}=await client.listTools();
    const toolName=suffix=>{
      const found=tools.filter(item=>item.name===suffix||item.name.endsWith('__'+suffix));
      if (found.length!==1) throw Error('领星 MCP 接口不完整');
      return found[0].name;
    };
    const api=Object.fromEntries(['help','search','action'].map(suffix=>[suffix,toolName(suffix)]));
    const call=async (key,args)=>reply(await client.callTool({name:api[key],arguments:args},undefined,{timeout:45_000}));
    const schemas=new Set();
    async function business(toolId,params) {
      if (!schemas.has(toolId)) {
        const help=await call('help',{query:toolId,limit:50});
        if (!help?.tools?.some(item=>item.toolId===toolId&&item.toolType==='read')) throw Error('领星只读权限缺失');
        const schema=await call('search',{toolId});
        if (schema?.toolType!=='read') throw Error('领星只读契约不一致');
        schemas.add(toolId);
      }
      const result=await call('action',{toolId,params});
      if (!result || result.success===false || (result.code!=null&&!['0','1','200'].includes(String(result.code)))) {
        throw Error('领星业务查询失败');
      }
      return result;
    }
    return {business,async shops(){
      const data=await business('customer_review_country_sellers',{});
      if (!Array.isArray(data?.sellers)) throw Error('领星店铺清单异常');
      return data.sellers.map(row=>({sid:String(row.sid),name:row.seller_simple_name,site:
        data.markets?.find(market=>market.country_id===row.country_id)?.code??row.country,currency:row.currency_code}));
    },close:()=>client.close()};
  } catch (error) {
    await client.close().catch(()=>{});
    throw error;
  }
}
