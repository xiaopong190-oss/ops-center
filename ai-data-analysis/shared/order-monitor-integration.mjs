import {createOrderMonitor} from './service-order-monitor.mjs';
import {attachOrderNames} from './order-names.mjs';
import {reconcileServiceOrders} from '../order-safety.mjs';

export function orderFee(order){return {amount:order.convertedFee?.amount??order.amount,currency:order.convertedFee?.currency??order.currency,originalAmount:order.amount,originalCurrency:order.currency,fx:order.convertedFee?.fx,version:order.feeVersion??0,updatedAt:order.updatedAt||order.registeredAt};}
export function orderIntegration({directory,client,demo,getMaster,getFees,now,pause}){
  const monitor=createOrderMonitor({directory,client,demo,getMaster,legacyFees:getFees,now,pause});
  let monitorError=null,timer,closed=false,scanning=false;
  const scan=async()=>{if(scanning||closed)return;scanning=true;try{await monitor.runDue();monitorError=null;}catch{monitorError='订单监测任务失败，请检查本地存储或领星连接';}finally{scanning=false;}};
  return {
    monitor,
    start(){if(closed)return;scan();timer=setInterval(scan,60000);timer.unref();},
    close(){closed=true;clearInterval(timer);},
    async project(master,fees){
      const trackedOrders=await monitor.list();
      const canonicalFees={...fees,...Object.fromEntries(trackedOrders.map(r=>[r.sid+':'+r.orderId,orderFee(r)]))};
      const serviceOrderRows=attachOrderNames(trackedOrders.flatMap(r=>r.lines||[]),master.products);
      const orderReconciliation=reconcileServiceOrders(trackedOrders,canonicalFees,serviceOrderRows);
      return {...master,trackedOrders,serviceOrderRows,orderReconciliation,orderMonitorEnabled:true,orderMonitorError:monitorError,
        fees:canonicalFees};
    },
    async handle(req,path,send){
      if(path==='/api/service-orders/workspace'&&req.method==='GET'){if(req.headers['sec-fetch-site']==='cross-site'){send(403,{error:'需要同源请求'});return true;}const master=await getMaster();const {shops,products,from,to,mode,transport,syncedAt}=master;send(200,await this.project({shops,products,from,to,mode,transport,syncedAt},await getFees()));return true;}
      const servicePath=path==='/api/service-orders',retry=path==='/api/service-orders/retry',fee=path==='/api/order-fee';
      if(!servicePath&&!retry&&!fee)return false;
      if(servicePath&&req.method==='GET'){if(req.headers['sec-fetch-site']==='cross-site'){send(403,{error:'需要同源请求'});return true;}send(200,{orders:await monitor.list(),error:monitorError});return true;}
      if(fee&&req.method!=='POST')return false;
      if(!['POST',...(servicePath?['PATCH']:[])].includes(req.method)){send(405,{error:'请求方法不支持'});return true;}
      if(req.headers['sec-fetch-site']==='cross-site'||!req.headers['content-type']?.startsWith('application/json')){send(403,{error:'需要同源 JSON 请求'});return true;}
      // Legacy ordinary-order fee writes stay in the existing route without consuming their stream.
      if(fee){
        const chunks=[];for await(const c of req){chunks.push(c);if(chunks.reduce((n,c)=>n+c.length,0)>4096){send(413,{error:'请求过大'});return true;}}
        req.orderFeeBody=Buffer.concat(chunks).toString();
      }
      let p;
      try{
        let body=req.orderFeeBody;
        if(body===undefined){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>4096){send(413,{error:'请求过大'});return true;}chunks.push(c);}body=Buffer.concat(chunks).toString();}
        try{p=JSON.parse(body);}catch{send(400,{error:'JSON 无效'});return true;}
        if(!p||typeof p!=='object'||Array.isArray(p)){send(400,{error:'请求格式错误'});return true;}
        if(fee){
          if(p.id)return false;
          const record=(await monitor.list()).find(r=>r.sid===String(p.sid)&&r.orderId===p.orderId);
          if(!record)return false;
          if(p.amount===undefined){send(400,{error:'缺少服务费金额'});return true;}
          const order=await monitor.update({sid:p.sid,orderId:p.orderId,amount:p.amount,currency:p.currency,version:p.version});send(200,orderFee(order));return true;
        }
        const order=retry?await monitor.retry(String(p.sid),p.orderId):req.method==='PATCH'?await monitor.update(p):await monitor.register(p);
        send(req.method==='PATCH'?200:order.syncStatus==='error'?502:order.syncStatus==='incomplete'?422:200,{order,error:req.method==='PATCH'?null:order.error});
      }catch(error){send(error.status||400,{error:error.message});}
      return true;
    }
  };
}
