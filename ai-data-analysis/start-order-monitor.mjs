import {service} from './shared/server.mjs';
import {sharedDemo} from './shared/demo-model.mjs';
import {fileURLToPath} from 'node:url';

const directory=fileURLToPath(new URL('../order-monitor-runtime/',import.meta.url));
const server=service({directory,demo:true,loadModel:sharedDemo});
server.listen(4193,'127.0.0.1',()=>console.log('服务商订单监测 http://127.0.0.1:4193/system/Main.dc.html'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
