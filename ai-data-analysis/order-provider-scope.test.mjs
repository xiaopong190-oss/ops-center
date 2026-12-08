import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';


const html=readFileSync(new URL('./Main.dc.html',import.meta.url),'utf8');
const logic=html.match(/<script type="text\/x-dc"[^>]*>([\s\S]*?)<\/script>/)[1];
function fixture(mode='live') {
  const rows=[1,2,3].map(i=>({sid:'1',orderId:`111-1111111-${String(i).padStart(7,'0')}`,orderCurrency:'USD',quantity:1,sales:100,purchase:-20,firstLeg:-5,commission:-10,fba:-5,profit:60,refundTotal:i===3?40:0,date:'2026-11-20',sku:'SKU'+i,asin:'B00000000'+i}));
  const trackedOrders=rows.slice(0,2).map((r,i)=>({sid:r.sid,orderId:r.orderId,provider:i?'服务商B':'服务商A',syncStatus:'synced',monitorStatus:'active',expiresAt:'2027-02-28',lines:[r]}));
  const source={mode,rows,serviceOrderRows:rows.slice(0,2),trackedOrders,orderMonitorEnabled:true,shops:[{sid:'1',name:'店铺A',currency:'USD'}],fees:Object.fromEntries(rows.slice(0,2).map(r=>['1:'+r.orderId,{amount:'0.00',currency:'USD',version:1}]))};
  let saved={'order-profit-refund-extras-v1':JSON.stringify({['1:'+rows[0].orderId]:{provider:'服务商A'},['1:'+rows[1].orderId]:{provider:'服务商B'}})};
  const localStorage={getItem:k=>saved[k]||null,setItem:(k,v)=>{saved[k]=v;}};
  const listeners={},timers=[],location={hash:''};let remote=source;const window={systemData:source,dispatchEvent:()=>{},addEventListener:(k,fn)=>{listeners['window-'+k]=fn;},removeEventListener:()=>{}};const document={addEventListener:(k,fn)=>{listeners[k]=fn;},removeEventListener:k=>{delete listeners[k];}};const setTimeout=fn=>{timers.push(fn);return timers.length;},clearTimeout=()=>{};
  class DCLogic {constructor(props){this.props=props;}setState(v){Object.assign(this.state,v);}}
  let overrideFetch;
  const fetch=async(url,options)=>{
    if(overrideFetch)return overrideFetch(url,options);
    if(url==='/api/workspace'||url==='/api/service-orders/workspace')return {ok:true,json:async()=>remote};
    const d=JSON.parse(options.body);
    if(url==='/api/order-fee'){source.fees[d.sid+':'+d.orderId]={amount:d.amount,currency:d.currency,version:d.version+1};return {ok:true,json:async()=>source.fees[d.sid+':'+d.orderId]};}
    if(url==='/api/service-orders'&&options.method==='PATCH'){const r=source.trackedOrders.find(r=>r.sid===d.sid&&r.orderId===d.orderId);r.provider=d.provider;return {ok:true,json:async()=>({order:r})};}
    if(url==='/api/service-orders'){
      const line=rows.find(r=>r.orderId===d.orderId);const order={...d,syncStatus:'synced',monitorStatus:'active',expiresAt:'2027-02-28',lines:[line]};
      source.trackedOrders.push(order);source.serviceOrderRows.push(line);source.fees[d.sid+':'+d.orderId]={amount:d.amount,currency:d.currency,version:0};
      return {ok:true,json:async()=>({order})};
    }
    return {ok:false,json:async()=>({error:'unexpected API'})};
  };
  const C=new Function('DCLogic','window','localStorage','fetch','document','location','setTimeout','clearTimeout',logic+';return Component;')(DCLogic,window,localStorage,fetch,document,location,setTimeout,clearTimeout);
  return {c:new C({}),source,listeners,timers,setFetch:v=>{overrideFetch=v;},setRemote:v=>{remote=v;}};
}

test('newly observed refunds stay highlighted and filterable while financial amounts await an update',()=>{
  const {c,source}=fixture(),r=source.trackedOrders[0];r.syncStatus='incomplete';r.lastSuccessAt='2026-12-01';r.lines[0].sourceCustomFee=0;
  r.latestAfterSales={fetchedAt:'2026-12-08',hasRefund:true,hasReturn:true};const oldNet=c.renderVals().netValue;
  c.setState({page:'refunds',filter:'refunded'});let v=c.renderVals();assert.equal(v.refundOrders,1);assert.equal(v.rows.length,1);assert.match(v.rows[0].rowStyle,/#F87171/);assert.match(v.rows[0].refundF,/待更新/);assert.equal(v.netValue,oldNet);assert.equal(v.refundRows.length,1);
  assert.match(v.kpis.find(k=>k.label==='退款金额').value,/待更新/);
  r.lastSuccessAt='2026-12-09';r.syncStatus='synced';assert.equal(c.renderVals().refundOrders,0,'superseded aftersales evidence cannot override newer financial data');
});
test('first-sync failures with a confirmed aftersales refund appear without invented money',()=>{
  const {c,source}=fixture(),r=source.trackedOrders[0];r.syncStatus='incomplete';r.lines=[];source.serviceOrderRows=source.serviceOrderRows.slice(1);r.latestAfterSales={fetchedAt:'2026-12-08',hasRefund:true};
  c.setState({page:'refunds',filter:'refunded'});const v=c.renderVals();assert.equal(v.refundOrders,1);assert.equal(v.rows.length,1);assert.equal(v.rows[0].finalF,'待同步');assert.match(v.rows[0].rowStyle,/#F87171/);assert.equal(v.refundRows.length,1);
});
test('provider is the inclusion rule even when fee is zero; ordinary refunded orders excluded',()=>{
  const {c}=fixture();const v=c.renderVals();
  assert.equal(v.rows.length,2);
  assert.equal(v.kpis.find(k=>k.label==='订单数').value,'2');
  assert.equal(v.kpis.find(k=>k.label==='销售额').value,'USD 200.00');
  assert.equal(v.kpis.find(k=>k.label==='服务费').value,'USD 0.00');
  assert.equal(v.kpis.find(k=>k.label==='退款金额').value,'USD 0.00');
  assert.equal(v.summaryRows.reduce((n,g)=>n+g.count,0),2);
  assert(v.rows.every(r=>r.provider));
  c.setState({tracked:Object.fromEntries(v.sourceOrders.map(r=>[r.key,true]))});
  assert.equal(c.renderVals().refundRows.length,2);
  c.renderVals().changeProviderFilter({target:{value:'服务商A'}});
  assert.equal(c.renderVals().rows.length,1);
});
test('existing ordinary order can be enrolled with provider without duplicate import',async()=>{
  const {c,source}=fixture();
  c.setState({draft:{id:source.rows[2].orderId,sid:'1',shop:'店铺A',provider:'服务商A',fee:'5.00',currency:'USD'}});
  await c.saveNewOrder({preventDefault(){}});
  const v=c.renderVals();assert.equal(v.pendingCount,0);assert.equal(v.rows.length,1);
  assert.equal(v.rows[0].provider,'服务商A');assert.equal(v.rows[0].finalF,'USD 55.00');
  v.clearOrderQuery();assert.equal(c.renderVals().rows.length,3);
});

test('demo remains manual-only: source rows without enrollment are never counted',()=>{
  const {c}=fixture('demo');assert.equal(c.renderVals().rows.length,2);
  assert(!html.includes('<option value="unassigned">'));
});

test('dashboard, details, trends and summaries share scope and currency boundaries',()=>{
  const {c,source}=fixture();
  let v=c.renderVals();assert.equal(v.netValue,'USD 120.00');
  assert.equal(v.trendCharts[0].bars[0].value,'USD 120.00');
  v.changeProviderFilter({target:{value:'服务商A'}});v=c.renderVals();
  assert.equal(v.netValue,'USD 60.00');assert.equal(v.rows.length,1);assert.equal(v.summaryRows[0].net,v.netValue);assert.equal(v.monitorRows.length,1);
  v.changeDateFrom({target:{value:'2026-11-21'}});v=c.renderVals();
  assert.equal(v.orderValue,0);assert.equal(v.rows.length,0);assert.equal(v.summaryRows.length,0);assert.equal(v.monitorRows.length,0);assert.equal(v.emptyDashboard,true);
  v.resetScope();source.serviceOrderRows[1].orderCurrency='EUR';source.fees['1:'+source.serviceOrderRows[1].orderId].currency='EUR';v=c.renderVals();
  assert.equal(v.costCharts.length,2);assert.equal(v.trendCharts.length,2);assert.match(v.netValue,/EUR 60.00\nUSD 60.00/);
  v.changeCurrency({target:{value:'USD'}});v=c.renderVals();assert.equal(v.netValue,'USD 60.00');assert.equal(v.rows.length,1);assert.equal(v.monitorRows.length,1);
});

test('fee edits and chart drilldowns stay linked without double counting order fee',async()=>{
  const {c,source}=fixture();const order=source.serviceOrderRows[0];source.fees['1:'+order.orderId]={amount:'10.00',currency:'USD'};
  c.updateExtra('1:'+order.orderId,'extraFee','15.00');assert.equal(c.renderVals().netValue,'USD 110.00');await c.saveFee({key:'1:'+order.orderId,id:order.orderId,sid:'1',first:true,serviceCurrency:'USD'});let v=c.renderVals();
  assert.equal(v.netValue,'USD 105.00');assert.equal(v.summaryRows.reduce((s,g)=>s+Number(g.net.split(' ')[1]),0),105);
  assert.equal(v.costCharts[0].parts.find(p=>p.label==='服务费').value,'USD 15.00');
  v.heroKpis[2].pick();v=c.renderVals();assert.equal(v.showLedger,true);assert.equal(v.isRefunds,true);assert.equal(v.refundRows.length,0);
  v.workspaceTabs.find(t=>t.label==='经营大盘').pick();v=c.renderVals();v.trendCharts[0].bars[0].pick();v=c.renderVals();
  assert.equal(v.showSummary,true);assert.equal(v.dateFrom,'2026-11-16');assert.equal(v.dateTo,'2026-11-22');assert.equal(v.netValue,'USD 105.00');
});

test('missing financial values are unknown across dashboard and summaries',()=>{
  const {c,source}=fixture();source.serviceOrderRows[0].profit=null;
  const v=c.renderVals();assert.match(v.netValue,/待核/);assert.equal(v.summaryRows.some(g=>g.net==='—'),true);assert.equal(v.providerCharts.find(p=>p.name==='服务商A').value,'—');
});


test('multi-SKU orders use one order loss decision, fee and refund marker',()=>{
  const {c,source}=fixture();const first=source.serviceOrderRows[0];source.serviceOrderRows=[{...first,profit:-10,refundTotal:20},{...first,sku:'SECOND',asin:'B999999999',profit:70,refundTotal:20}];source.trackedOrders=source.trackedOrders.slice(0,1);
  let v=c.renderVals();assert.equal(v.netValue,'USD 60.00');assert.equal(v.orderValue,1);assert.equal(v.kpis.find(k=>k.label==='亏损订单合计').value,'USD 0.00');assert.equal(v.summaryRows[0].loss,'USD 0.00');
  assert(v.rows.every(r=>r.rowStyle.includes('248,113,113')));assert.equal(v.rows[1].feeReadOnly,true);assert.equal(v.rows[1].extraFeeInput,'0.00');assert.equal(v.rowCount,1);assert.equal(v.lineCount,2);v.drillLoss();assert.equal(c.renderVals().rows.length,0);
  source.fees['1:'+first.orderId].amount='80.00';v=c.renderVals();assert.equal(v.rows.length,2);assert.equal(v.kpis.find(k=>k.label==='亏损订单合计').value,'USD -20.00');assert.equal(v.summaryRows[0].loss,'USD -20.00');
});

test('refund profit impact uses transaction profit, never gross refunded sales',()=>{
  const {c,source}=fixture();source.serviceOrderRows=source.serviceOrderRows.slice(0,1);source.serviceOrderRows[0]={...source.serviceOrderRows[0],profit:6,refundTotal:20,beforeRefundProfit:20,refundProfitImpact:14};
  let v=c.renderVals();assert.equal(v.rows[0].beforeRefundF,'USD 20.00');assert.match(v.rows[0].refundImpact,/USD -14.00/);
  delete source.serviceOrderRows[0].beforeRefundProfit;delete source.serviceOrderRows[0].refundProfitImpact;v=c.renderVals();assert.equal(v.rows[0].beforeRefundF,'—');assert.match(v.rows[0].refundImpact,/待核/);
});

test('currency and date filters keep failed records with known historical purchase date',()=>{
  const {c,source}=fixture();source.trackedOrders[1]={...source.trackedOrders[1],syncStatus:'error',error:'network',lines:[source.serviceOrderRows[1]]};
  c.setState({currencyFilter:'USD',dateFrom:'2026-11-01',dateTo:'2026-11-30'});let v=c.renderVals();assert.equal(v.pendingCount,1);assert.equal(v.monitorRows.length,2);assert.equal(v.rows.length,2);assert.equal(v.orderValue,1);
  v.changeProviderFilter({target:{value:'服务商B'}});v=c.renderVals();assert.equal(v.orderValue,0);assert.equal(v.pendingCount,1);assert.equal(v.monitorRows.length,1);assert.equal(v.rows.length,1);
});

test('all monetary columns sort by raw numeric value inside each currency',()=>{
  const {c,source}=fixture();source.serviceOrderRows[0].sales=9;source.serviceOrderRows[1].sales=101;
  c.setState({sortKey:'salesF',sortDirection:'desc'});assert.deepEqual(c.renderVals().rows.map(r=>r.salesF),['USD 101.00','USD 9.00']);
  source.serviceOrderRows[1].sales=null;c.setState({sortDirection:'asc'});assert.equal(c.renderVals().rows.at(-1).salesF,'—');
});

test('cost credit adjustments are separate from positive pie shares',()=>{
  const {c,source}=fixture();source.serviceOrderRows=source.serviceOrderRows.slice(0,1);Object.assign(source.serviceOrderRows[0],{purchase:10,firstLeg:-5,commission:-15,fba:0});
  const g=c.renderVals().costCharts[0];assert.equal(g.total,'20.00');assert.equal(g.netTotal,'USD 10.00');assert.equal(g.parts[0].percent,'成本冲回');assert.equal(g.parts[1].percent,'25.0%');assert.equal(g.parts[2].percent,'75.0%');assert(!g.gradient.includes('200%'));
});

test('failed order provider changes persist through the shared server refresh path',async()=>{
  const {c,source}=fixture();source.trackedOrders[0].syncStatus='error';const r=c.renderVals().rows.find(r=>r.id===source.trackedOrders[0].orderId);await r.changeProvider({target:{value:'新服务商'}});
  const v=c.renderVals();assert.equal(v.monitorRows.find(m=>m.id===r.id).provider,'新服务商');assert(v.providerOptions.includes('新服务商'));assert.equal(source.trackedOrders[0].provider,'新服务商');
});


test('background refresh publishes one shared snapshot and repeated menu shortcuts keep routing',async()=>{
  const f=fixture();f.c.componentDidMount();f.c.setState({page:'summary'});const event={target:{closest:()=>({hash:'#order-workspace'})},preventDefault(){}};
  f.listeners.click(event);assert.equal(f.c.renderVals().showDashboard,true);f.c.setState({page:'providers'});f.listeners.click(event);assert.equal(f.c.renderVals().showDashboard,true);
  const remote=structuredClone(f.source);remote.serviceOrderRows[0].profit=10;f.setRemote(remote);assert.equal(f.c.renderVals().netValue,'USD 120.00');
  await f.timers.shift()();assert.equal(f.c.renderVals().netValue,'USD 70.00');assert.equal(f.c.renderVals().summaryRows.reduce((n,g)=>n+Number(g.net.split(' ')[1]),0),70);assert.equal(f.timers.length,1);
  f.c.componentWillUnmount();await f.timers.shift()();assert.equal(f.timers.length,0);
});


test('a refresh requested before fee save cannot overwrite the newer saved fee',async()=>{
  const f=fixture(),key='1:'+f.source.serviceOrderRows[0].orderId,old=structuredClone(f.source);let finishRefresh;
  f.setFetch(async(url,options)=>url==='/api/service-orders/workspace'?new Promise(resolve=>{finishRefresh=()=>resolve({ok:true,json:async()=>old});}):{ok:true,json:async()=>({amount:'15.00',currency:'USD',version:2})});
  const refresh=f.c.refreshRegisteredOrders();const releaseOld=finishRefresh;f.setFetch(async(url)=>url==='/api/service-orders/workspace'?{ok:true,json:async()=>structuredClone(f.source)}:{ok:true,json:async()=>({amount:'15.00',currency:'USD',version:2})});f.c.updateExtra(key,'extraFee','15.00');await f.c.saveFee({key,id:f.source.serviceOrderRows[0].orderId,sid:'1',first:true,serviceCurrency:'USD'});assert.equal(f.c.renderVals().netValue,'USD 105.00');releaseOld();await refresh;assert.equal(f.c.renderVals().netValue,'USD 105.00');assert.equal(f.source.fees[key].version,2);
});

test('fee save completion preserves a newer user draft until it is explicitly saved',async()=>{
  const f=fixture(),id=f.source.serviceOrderRows[0].orderId,key='1:'+id;let finishSave;
  f.setFetch(async url=>url==='/api/service-orders/workspace'?{ok:true,json:async()=>structuredClone(f.source)}:new Promise(resolve=>{finishSave=()=>resolve({ok:true,json:async()=>({amount:'15.00',currency:'USD',version:2})});}));
  f.c.updateExtra(key,'extraFee','15.00');const pending=f.c.saveFee({key,id,sid:'1',first:true,serviceCurrency:'USD'});f.c.updateExtra(key,'extraFee','25.00');finishSave();await pending;
  assert.equal(f.c.state.orderExtras[key].extraFee,'25.00');assert.equal(f.c.renderVals().netValue,'USD 105.00');
});

test('successful enrollment clears incompatible date/currency filters and locates the enrolled order',async()=>{
  const f=fixture(),row=f.source.rows[2];f.c.setState({dateFrom:'2026-12-01',dateTo:'2026-12-31',currencyFilter:'EUR',draft:{id:row.orderId,sid:'1',shop:'店铺A',provider:'服务商A',fee:'5.00',currency:'USD'}});
  await f.c.saveNewOrder({preventDefault(){}});const v=f.c.renderVals();assert.equal(v.dateFrom,'');assert.equal(v.dateTo,'');assert.equal(v.currencyFilter,'all');assert.equal(v.rows.length,1);assert.equal(v.rows[0].id,row.orderId);
});


test('refund detail and summaries use successful snapshot timestamps and actual aftersale costs',()=>{
  const f=fixture();f.source.trackedOrders[0].lastSuccessAt='2026-12-04T00:01:00Z';f.source.trackedOrders[0].afterSaleCost=0;f.source.trackedOrders[0].settlementStatus='closed';f.c.setState({providerFilter:'服务商A'});
  const v=f.c.renderVals();assert.equal(v.refundRows[0].lastSuccessLabel,'2026-12-04T00:01:00Z');assert.equal(v.summaryRows[0].afterCost,'USD 0.00');assert.equal(v.summaryRows[0].pending,0);
});

for(const syncStatus of ['incomplete','error'])test('a later '+syncStatus+' scan keeps Jingjing historical calculation in every view without duplicating the fee',()=>{
  const f=fixture(),line=f.source.serviceOrderRows[0],record=f.source.trackedOrders[0];
  Object.assign(line,{sales:15.99,purchase:-1.61,firstLeg:-.94,commission:0,fba:-4.36,profit:9.08,sourceCustomFee:0});
  Object.assign(record,{syncStatus,lastSuccessAt:'2026-12-01T15:11:12.538Z',lastCompletedAt:'2026-12-08T15:11:29.594Z',error:'领星订单维度利润交易明细返回 0 条',afterSaleCost:0,settlementStatus:'closed'});
  f.source.fees['1:'+line.orderId]={amount:'25.30',currency:'USD',originalAmount:'181.00',originalCurrency:'CNY',fx:{originalAmount:'181.00',originalCurrency:'CNY',period:'2026-12',rate:.13979366455}};
  f.c.setState({providerFilter:'服务商A'});const before=JSON.stringify(f.source);let v=f.c.renderVals();
  assert.equal(v.orderValue,1);assert.equal(v.rows.length,1);assert.equal(v.netValue,'USD -16.22');assert.equal(v.rows[0].extraFeeInput,'25.30');assert.equal(v.rows[0].feeReadOnly,true);
  assert.equal(v.staleCount,1);assert.equal(v.unavailableCount,0);assert.match(v.snapshotNotice,/上次成功快照/);assert.match(v.netHeading,/历史快照/);assert.match(v.rows[0].snapshotStatus,/沿用上次/);
  assert.equal(v.summaryRows[0].net,v.netValue);assert.equal(v.summaryRows[0].service,'USD 25.30');assert.equal(v.summaryRows[0].pending,1);
  assert.equal(v.trendCharts[0].bars[0].value,v.netValue);assert.equal(v.providerCharts[0].value,v.netValue);
  f.c.setState({summaryPeriod:'month'});v=f.c.renderVals();assert.equal(v.summaryRows[0].net,'USD -16.22');
  f.c.setState({dateFrom:'2026-12-01'});assert.equal(f.c.renderVals().orderValue,0);f.c.setState({dateFrom:'',filter:'loss'});assert.equal(f.c.renderVals().rows.length,1);
  assert.equal(JSON.stringify(f.source),before);
});

test('failed first sync and corrupt retained values remain excluded from financial totals',()=>{
  const f=fixture(),r=f.source.trackedOrders[0];r.syncStatus='incomplete';r.lastSuccessAt='2026-12-01T00:00:00Z';r.lines[0].sourceCustomFee=0;r.lines[0].profit=null;
  f.c.setState({providerFilter:'服务商A'});const v=f.c.renderVals();assert.equal(v.orderValue,0);assert.equal(v.staleCount,0);assert.equal(v.unavailableCount,1);assert.equal(v.rows[0].finalF,'待同步');
});

test('a stale multi-SKU order deducts the locked order fee once in dashboard and summaries',()=>{
  const f=fixture(),line=f.source.serviceOrderRows[0],record=f.source.trackedOrders[0];
  Object.assign(line,{sales:8,purchase:-1.61,firstLeg:-.94,commission:0,fba:-4.36,profit:1.09,sourceCustomFee:0});
  const second={...line,sku:'SECOND',asin:'B000000009',sales:7.99,purchase:0,firstLeg:0,commission:0,fba:0,profit:7.99};f.source.serviceOrderRows.push(second);record.lines.push(second);
  Object.assign(record,{syncStatus:'incomplete',lastSuccessAt:'2026-12-01T00:00:00Z'});f.source.fees['1:'+line.orderId]={amount:'25.30',currency:'USD'};
  f.c.setState({providerFilter:'服务商A'});const v=f.c.renderVals();assert.equal(v.rows.length,2);assert.equal(v.orderValue,1);assert.equal(v.netValue,'USD -16.22');assert.equal(v.summaryRows[0].count,1);assert.equal(v.summaryRows[0].service,'USD 25.30');assert.equal(v.summaryRows[0].loss,'USD -16.22');
});


test('refund tab defaults to refunded orders and lookup navigation keeps active tab aligned',()=>{
  const f=fixture();f.source.serviceOrderRows[0].refundTotal=20;let v=f.c.renderVals();v.workspaceTabs.find(t=>t.label==='退款追踪').pick();v=f.c.renderVals();assert.equal(v.showLedger,true);assert.equal(v.isRefunds,true);assert.equal(v.refundRowCount,1);assert.equal(v.refundRows[0].id,f.source.serviceOrderRows[0].orderId);
  v.clearOrderQuery();v=f.c.renderVals();assert.equal(v.workspaceTabs.find(t=>t.selected).label,'订单核对');assert.equal(v.isOrders,true);
});


test('legacy successful snapshots distinguish missing provenance from an unfinished sync',()=>{
  const {c,source}=fixture(),r=source.trackedOrders[0];r.lastSuccessAt='2026-12-01T15:11:12.538Z';const saved=JSON.stringify(source),amount=c.renderVals().netValue;
  let row=c.renderVals().monitorRows[0];assert.equal(row.last,r.lastSuccessAt);assert.equal(row.completed,'旧记录未提供完成时间');assert.equal(row.financial,'旧记录未提供财务读取时间');assert.equal(row.afterSales,'旧记录未提供售后读取时间');assert.equal(row.version,'旧记录未提供版本号');assert.equal(JSON.stringify(source),saved);assert.equal(c.renderVals().netValue,amount);
  Object.assign(r,{lastCompletedAt:'2026-12-07T12:00:01Z',financialFetchedAt:'2026-12-07T12:00:00Z',afterSalesFetchedAt:'2026-12-07T12:00:01Z',dataVersion:'verified-v2'});row=c.renderVals().monitorRows[0];assert.equal(row.completed,r.lastCompletedAt);assert.equal(row.financial,r.financialFetchedAt);assert.equal(row.version,'verified-v2');
});
