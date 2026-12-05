// Reproducible synthetic-only browser acceptance fixture. Never opens Lingxing or production storage.
import {service} from '../shared/server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
const directory=await mkdtemp(join(tmpdir(),'order-review-'));
const rows=[
  {sid:'1',orderId:'999-1111111-1111111',sku:'SYN-A',asin:'B000000001',profit:-10,sales:40,purchase:10,firstLeg:-5,commission:-15,fba:0,refundTotal:20,quantity:1,date:'2026-11-20',orderCurrency:'USD',beforeRefundProfit:10,refundProfitImpact:20},
  {sid:'1',orderId:'999-1111111-1111111',sku:'SYN-B',asin:'B000000002',profit:70,sales:100,purchase:-10,firstLeg:-5,commission:-15,fba:0,refundTotal:20,quantity:1,date:'2026-11-20',orderCurrency:'USD',beforeRefundProfit:70,refundProfitImpact:0},
  {sid:'1',orderId:'999-2222222-2222222',sku:'SYN-C',asin:'B000000003',profit:12,sales:30,purchase:-8,firstLeg:-2,commission:-5,fba:-3,refundTotal:0,quantity:1,date:'2026-12-02',orderCurrency:'USD',beforeRefundProfit:12,refundProfitImpact:0},
  {sid:'2',orderId:'999-3333333-3333333',sku:'SYN-D',asin:'B000000004',profit:30,sales:60,purchase:-15,firstLeg:-5,commission:-10,fba:0,refundTotal:0,quantity:1,date:'2026-12-01',orderCurrency:'EUR',beforeRefundProfit:30,refundProfitImpact:0}
].map(r=>({...r,productName:'合成验收产品 '+r.sku,operatorName:'测试运营',isSettled:1}));
const model={shops:[{sid:'1',name:'回归测试-US',site:'US',currency:'USD'},{sid:'2',name:'回归测试-DE',site:'DE',currency:'EUR'}],rows,products:[],from:'2026-11-01',to:'2026-12-04'};
const server=service({directory,demo:true,loadModel:async()=>structuredClone(model)});
const port=Number(process.env.ORDER_REVIEW_PORT||4195);server.listen(port,'127.0.0.1');await once(server,'listening');
for(const r of [{sid:'1',orderId:rows[0].orderId,provider:'星桥服务（测试）',amount:'75.00',currency:'USD'},{sid:'1',orderId:rows[2].orderId,provider:'远帆服务（测试）',amount:'2.00',currency:'USD'},{sid:'2',orderId:rows[3].orderId,provider:'星桥服务（测试）',amount:'5.00',currency:'EUR'},{sid:'1',orderId:'999-4444444-4444444',provider:'远帆服务（测试）',amount:'3.00',currency:'USD'}]){
  const res=await fetch('http://127.0.0.1:'+port+'/api/service-orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)});if(res.status!==200&&res.status!==502)throw Error('Synthetic enrollment failed');
}
console.log('Synthetic order review http://127.0.0.1:'+port+'/system/Main.dc.html');
async function close(){await new Promise(r=>server.close(r));if(dirname(directory)!==tmpdir())throw Error('Unexpected temporary path');await rm(directory,{recursive:true,force:true});}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>close());
