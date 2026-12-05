import {service} from './shared/server.mjs';
import {localBusinessMcp} from './shared/lingxing-business-mcp.mjs';
import {connections} from './shared/connections.mjs';
import {fileURLToPath} from 'node:url';

const client=await localBusinessMcp();
const providers=connections(process.env,{businessMcp:client});
const directory=process.env.LINGXING_ORDER_DATA_DIR||fileURLToPath(new URL('../order-monitor-live/',import.meta.url));
const server=service({directory,client,providers,demo:false,loadModel:async()=>{
  const shops=await client.shops(),day=new Date().toISOString().slice(0,10);
  return {shops,products:[],rows:[],from:day,to:day,transport:'MCP'};
}});
const port=Number(process.env.LINGXING_ORDER_PORT||4194);
server.listen(port,'127.0.0.1',()=>console.log('领星 MCP 订单核算 http://127.0.0.1:'+port+'/system/Main.dc.html'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>client.close()));
