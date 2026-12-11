import {designatedTrackerLinks, matchesProduct, parseProductScope, productKeys, projectProductFinance, projectProductOrders,
  projectProductWarehouse, refineProductScope, validSid, validSku} from '../product-scope.mjs';
import {openSharedData} from './shared-data.mjs';
import {sharedLingxingSource,sharedXiyouSource} from './shared-data-source.mjs';
import {readAdvertising,readAdvertisingSummary} from './advertising-report.mjs';
import {advertisingManagement} from './advertising-management.mjs';
import {keywordEvidence} from './advertising-keyword-evidence.mjs';
import {alertEvidence} from './advertising-alert-evidence.mjs';
import {productDiagnosisEvidence} from './advertising-diagnosis-evidence.mjs';
import {localXiyouMarket} from './xiyou-market-mcp.mjs';
import {advertisingAbaKeywords} from './advertising-aba-keywords.mjs';
import {createAbaSchedule} from './advertising-aba-schedule.mjs';
import {loadTrackerModules,loadTrackerShipments} from './tracker-modules.mjs';
import {createTrackerSchedule,scheduledTrackerLinks,trackerMarket} from './tracker-schedule.mjs';
import {callSellerSpriteRanks} from './sellersprite-keyword-rank.mjs';
import {readTrackerMutation,trackerSelection,trackerSnapshot} from './tracker-documents.mjs';
import {projectTrackerDashboard} from './tracker-dashboard-source.mjs';
import {addTrackerModelSummary,summarizeTrackerCycle} from '../tracker-intelligence.mjs';
import {hourlyPath,loadTrackerPerformance,loadTrackerDays,readTrackerReport,trackerReads,trackerWeeks} from './tracker-reports.mjs';
import {trackerKeywordWindowStart} from './tracker-keyword-tracking.mjs';
import {orderIntegration,orderFee} from './order-monitor-integration.mjs';
import http from 'node:http';
import {warehouseProjection} from './warehouse-projection.mjs';
import {financeHighlights,financeProjection} from './finance-projection.mjs';
import {financeOrigin} from './finance-origin.mjs';
import {recordFinanceRevisions} from '../finance-reconciliation.mjs';
import {readFile, writeFile, mkdir, rename, readdir} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {collectShop,scope} from './collect.mjs';
import {connections} from './connections.mjs';

import {demoPerformance} from '../demo-catalog.mjs';

import {nativeGateway} from './native-gateway.mjs';
import {createLogisticsRouter} from '../logistics/router.mjs';
import {createWarehouseRuntime} from '../warehouse-runtime/runtime.mjs';
import {openWarehouseBusiness} from '../warehouse-runtime/business-mcp.mjs';

const trackerModuleNames={daily:'日报',weekly:'周报',listingOwners:'负责人',campaignBudgets:'活动预算',campaigns:'广告活动',keywords:'搜索词',reviews:'评论',shipments:'货件',dispatch:'发货单',stockAge:'库龄',warehouses:'分仓库存',afterSales:'售后',fees:'费用',trialCosts:'试算成本',settlement:'结算',logs:'日志'};
const trackerPage = new URL('../../modules/new-product-tracker/index.html',import.meta.url);
const systemFiles = new Set(['home.html','home.css','home.js','home-screen.js','finance.html','finance.css','finance.js','finance-home.js','finance-ai.mjs','finance-scenario.mjs','Main.dc.html','advertising.html','tracker.html','logistics.html','logistics.css','logistics.js','logistics-home.js','connections.html','connections.js','global-navigation.css','global-navigation.js','support.js','vendor/react.js','vendor/react-dom.js','warehouse.html','warehouse-home.js','warehouse-metrics.js','warehouse-table.mjs','warehouse-shared-tabs.mjs','warehouse.css','warehouse.js','warehouse-model.mjs','warehouse-ai.mjs','warehouse-native-review.js','finance-ledger.mjs']);
for (const asset of ['advertising.css','advertising.js','advertising-metrics.mjs','advertising-write-paths.mjs',
  'advertising-management-ui.mjs','advertising-keyword-ui.mjs','advertising-keyword-analysis.mjs','advertising-negative-ui.mjs','advertising-refresh.mjs',
  'advertising-alert-rules.mjs','advertising-alert-ui.mjs','advertising-diagnosis.mjs','advertising-diagnosis-ui.mjs','advertising-aba-ui.mjs']) systemFiles.add(asset);
systemFiles.add('order-safety.mjs');
systemFiles.add('tracker-trends.mjs');
systemFiles.add('tracker-intelligence.mjs');
systemFiles.add('finance-reconciliation.mjs');
for (const asset of ['product-scope.mjs','product-navigation.js','product-navigation.css']) systemFiles.add(asset);
export function service({directory,providers=connections(),client=providers.source,demo=false,loadModel,collectSharedModel,trackerClock,orderClock,orderPause,
  warehouseDirectory=process.env.WAREHOUSE_DATA_DIR,warehouseSource,warehouseOrders,financeSource,financeArchiveDirectory,warehouseNow,enableWarehouseScheduler=true,refreshIntervalMs=0,xiyouSource}) {
  const sharedData=openSharedData(directory,{demo});
  const logistics=createLogisticsRouter({directory,client:providers?.source?.report ? providers.source : client,providers,demo});
  if(!demo && client)client=sharedLingxingSource(client,sharedData);
  const advertising=advertisingManagement({directory,providers,client,demo});
  const keywords=keywordEvidence({client,demo});
  const alerts=alertEvidence({client,demo});
  const readTrackerOnce=trackerReads();

  let writingFees = false;
  const readJson=async file=>JSON.parse(await readFile(join(directory,file),'utf8'));
  async function fees(){
    try {return await readJson('order-fees.json');}
    catch(e){if(e.code==='ENOENT')return {};throw e;}
  }
  async function persist(file,value){
    await mkdir(directory,{recursive:true,mode:0o700});
    const tmp=join(directory,randomUUID()+'.tmp');
    await writeFile(tmp,JSON.stringify(value),{mode:0o600});
    for(let attempt=0;;attempt++){
      try{await rename(tmp,join(directory,file));return;}
      catch(error){
        if(file!=='tracker-schedule.json'||attempt===4||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;
        await wait(25*(attempt+1));
      }
    }
  }
  const xiyou=demo?null:sharedXiyouSource(xiyouSource??localXiyouMarket(directory),sharedData);
  const listSnapshots=()=>readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const abaKeywords=xiyou?advertisingAbaKeywords({read:readJson,write:persist,list:listSnapshots,xiyou}):null;
  const abaSchedule=abaKeywords?createAbaSchedule({store:abaKeywords,read:readJson,write:persist}):null;
  const productDiagnosis=productDiagnosisEvidence({client,providers,demo,xiyou,abaKeywords});
  let published,initializing,syncing,lastError;
  let adsRefresh,adsCache,adsAttempt=0,adsError=null;
  async function advertisingSummary(){
    await initialize();
    if(adsCache===undefined){
      adsCache=sharedData.get('advertising-summary')??await readJson('advertising-summary.json').catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
      if(adsCache)sharedData.save('advertising-summary',adsCache);
    }
    const now=Date.now(),day=t=>new Date(t).toISOString().slice(0,10);
    const from=day(now-6*86400000),to=day(now);
    if(!demo && !adsRefresh && (!adsCache || adsCache.to!==to || now-Date.parse(adsCache.retrievedAt)>30*60000) && now-adsAttempt>60000){
      adsAttempt=now;
      const shops=published.shops;
      adsRefresh=(async()=>{
        const rows=await readAdvertisingSummary(client,shops,from,to);
        const result={from,to,rows,retrievedAt:new Date().toISOString()};
        sharedData.save('advertising-summary',result);adsCache=result;adsError=null;
      })().catch(e=>{adsError=e.message;}).finally(()=>{adsRefresh=null;});
    }
    return {snapshot:adsCache,refreshing:Boolean(adsRefresh),error:adsError};
  }
  async function collectMaster(){
    const end=Date.now(), day=t=>new Date(t).toISOString().slice(0,10);
    const from=demo?'2026-10-01':day(end-29*86400000),to=demo?'2026-10-31':day(end);
    async function readOrders(){
      if(!client)throw Error('领星凭据待配置');
      const {data}=await client.read('/erp/sc/data/seller/lists',{});
      const shops=data.map(s=>({sid:String(s.sid),name:s.name||String(s.sid),site:s.country||s.region||''}));
      const rows=[];
      for(const shop of shops){
        if(!/^\d+$/.test(shop.sid))throw Error('领星店铺标识无效');
        const batch=await collectShop(client,{sid:shop.sid,from,to});
        rows.push(...batch.lines);
      }
      return {shops,rows,from,to,transport:client.transport||'API',...(demo?{demoCatalogVersion:3,products:client.products,performance:demoPerformance(client.products,rows)}:{})};
    }
    try{
      await captureFinanceBook(published);
      const model=collectSharedModel?await collectSharedModel(client):loadModel?await loadModel():await readOrders();
      const syncedAt=new Date().toISOString();
      const master={...model,syncedAt,orderSyncedAt:model.orderSyncedAt??syncedAt,mode:demo?'demo':'live'};
      sharedData.saveWorkspace(master);
      published=master;
      await captureFinanceBook(master);
      lastError=null;
    }catch(e){
      lastError=e.message;
      published??={shops:[],rows:[],products:[],performance:[],from,to,mode:demo?'demo':'live'};
    }
  }
  function synchronize(){
    syncing??=collectMaster().finally(()=>{syncing=null;});
    return syncing;
  }
  function initialize(){
    return initializing??=(async()=>{
      published=sharedData.workspace();
      if(!published){
        try {published=await readJson('workspace.json');}
        catch(e){if(e.code!=='ENOENT')throw e;}
        if(published)sharedData.saveWorkspace(published);
      }
      if(!published || (demo && published.demoCatalogVersion!==(loadModel?5:3)))await synchronize();
    })();
  }
  const orders=orderIntegration({directory,client,demo,getFees:fees,getMaster:async()=>{await initialize();return published;},now:orderClock,pause:orderPause});
  async function workspace(){
    await initialize();
    const {nativeAds,...publicData}=published;
    publicData.logistics=logistics.summary();
    return orders.project({...publicData,...(lastError?{syncError:lastError,...(!published.syncedAt?{error:lastError}:{})}:{})},await fees());
  }
  function persistFinanceRevision(finance,stored=sharedData.get('finance-review-revisions')) {
    if (stored?.id===finance.snapshotId) return stored.scopes;
    if (stored?.asOf>finance.asOf) return {};
    const scopes=recordFinanceRevisions(stored?.scopes,finance);
    sharedData.save('finance-review-revisions',{id:finance.snapshotId,asOf:finance.asOf,scopes});
    return scopes;
  }

  async function captureFinanceBook(base) {
    if (demo || !base?.syncedAt) return;
    try {
      const enriched=await orders.project(base,await fees());
      const ledger=financeSource ? await financeSource(enriched) : enriched;
      persistFinanceRevision(financeProjection(ledger,warehouseProjection(ledger,{includeHighlights:false}).facts));
    } catch (error) {
      console.warn('财务复盘快照留档失败',error.code || error.name);
    }
  }

  function withFinanceBaselines(finance,focus,syncedAt) {
    if (demo || !finance.asOf || focus?.error || syncedAt!==published?.syncedAt) return finance;
    try {
      const stored=sharedData.get('finance-review-revisions');
      // While source feeds are refreshing, only the publication path can record a ledger.
      const scopes=stored?.id===finance.snapshotId ? stored.scopes : syncing ? {} : persistFinanceRevision(finance,stored);
      const reviewBaselines=Object.fromEntries(Object.entries(scopes).flatMap(([id,entry])=>{
        if (!entry.previous) return [];
        if (!focus) return [[id,entry.previous]];
        if (!focus.skuUnique || JSON.parse(id)[1]!==focus.sid) return [];
        return [[id,{...entry.previous,lines:entry.previous.lines.filter(line=>
          line.sku===focus.sku && (line.asin===focus.asin || !line.asin && line.sources.every(row=>!row.asin || row.asin===focus.asin)))}]];
      }));
      return {...finance,reviewBaselines};
    } catch (error) {
      console.warn('财务复盘可比快照读取失败',error.code || error.name);
      return finance;
    }
  }

  function trackerMeta(master){
    const {shops,mode,dataset,transport,from,to,syncedAt,error,syncError}=master;
    const operatorNames=[...new Set([...(master.products||[]),...(master.rows||[])].map(row=>row.operatorName).filter(Boolean))];
    return {shops,mode,dataset,transport,from,to,syncedAt,error,syncError,operatorNames,trackerScoped:true,
      trackerShared:!demo,trackerReports:master.trackerReports,trackerImports:demo?master.trackerImports:undefined};
  }
  function productMetadata(row) {
    const shop=published.shops.find(shop=>String(shop.sid)===String(row.sid));
    return {sid:String(row.sid),sku:row.sku,asin:String(row.asin).toUpperCase(),
      shop:shop?.name||String(row.sid),site:shop?.site||row.site||'',name:row.name||row.productName||'',
      operator:row.operatorName||''};
  }
  function productFocus(params) {
    const scope=parseProductScope(params);
    if (!scope || scope.error) return scope;
    const product=sharedData.resolveProduct(scope);
    if (!product || !published.shops.some(shop=>String(shop.sid)===scope.sid))
      return {error:'共享数据中没有这个店铺、ASIN 和 SKU 组合，请重新选择。'};
    return {...productMetadata(product),skuUnique:product.skuUnique,asinUnique:product.asinUnique};
  }
  const json=payload=>JSON.stringify(payload).replaceAll('<','\\u003c');
  const focusScript=focus=>'<script>window.productFocus='+json(focus)+';</script>';
  const focusAssets='<link rel="stylesheet" href="/system/product-navigation.css">'+
    '<script type="module" src="/system/product-navigation.js"></script>';
  function scopeWarehouse(master, focus) {
    if (!focus) return master;
    const {warehouseTabs,warehouseVersion,warehouseDetailTabs,warehouseNativeReview,...rest}=master;
    focus=refineProductScope(focus,master.warehouse);
    return {...rest,shops:master.shops?.filter(row=>String(row.sid)===focus.sid),
      rows:master.rows?.filter(row=>matchesProduct(row,focus)),
      products:master.products?.filter(row=>matchesProduct(row,focus)),
      warehouse:projectProductWarehouse(master.warehouse,focus),
      finance:projectProductFinance(master.finance,focus)};
  }
  const warehouseRuntime=warehouseDirectory&&createWarehouseRuntime({directory:warehouseDirectory,getMaster:workspace,
    providers,loadOrders:warehouseOrders,now:warehouseNow,
    openBusiness:warehouseSource??(process.env.LINGXING_MCP_URL?openWarehouseBusiness:undefined),
    projectWorkspace:(master,url)=>scopeWarehouse(master,productFocus(url.searchParams)),
    productBootstrap:url=>focusScript(productFocus(url.searchParams))+focusAssets});
  async function bootstrap(page,params,{board=false}={}){
    let master=await workspace();
    let focus=productFocus(params);
    if(!demo && (page==='home.html'||board)){
      const {roster,trackerReports}=await trackerWorkspace(master);
      master={...master,trackerReports,...(page==='home.html'?{trackerImports:roster}:{})};
    }
    if (page === 'home.html' || page === 'finance.html') {
      if(financeSource) master=await financeSource(master);
      const warehouse = warehouseProjection(master);
      const finance = financeProjection(master,warehouse.facts);
      if (page === 'home.html') {
        master.warehouseHighlights = warehouse.highlights;
        master.financeHighlights = financeHighlights(finance);
      } else {
        focus=refineProductScope(focus,warehouse.facts);
        master.finance=projectProductFinance(withFinanceBaselines(finance,focus,master.syncedAt),focus);
      }
    }
    if (page==='Main.dc.html') master=projectProductOrders(master,focus);
    const navigation=focusScript(focus)+(board?'':focusAssets);
    if (page==='warehouse.html') {
      const {mode,dataset,transport,syncedAt,syncError}=master;
      return navigation+'<script>window.systemNavigationData='+json({mode,dataset,transport,syncedAt,syncError})+';</script>';
    }
    const data=json(page==='tracker.html'?trackerMeta(master):master);
    return navigation+'<script>window.systemData='+data+';window.trackerSourceMode=window.systemData.mode;</script>';
  }
  async function savedRanges(){
    let files=[];
    try {files=await readdir(directory);}catch(e){if(e.code!=='ENOENT')throw e;}
    const ranges=[];
    for(const file of files.filter(f=>/^[a-f0-9]{64}\.json$/.test(f))){
      ranges.push({id:file.slice(0,-5),snapshot:await readJson(file)});
    }
    return ranges.sort((a,b)=>String(a.snapshot.syncedAt).localeCompare(String(b.snapshot.syncedAt)));
  }
  async function enriched({scope}){
    const master=await workspace();
    if(!master.syncedAt)throw Error(master.error||'数据尚未同步');
    if(scope.from<master.from || scope.to>master.to)throw Error('查询超出当前订单覆盖范围');
    const lines=master.rows.filter(r=>r.sid===scope.sid && r.asin===scope.asin && String(r.date).slice(0,10)>=scope.from && String(r.date).slice(0,10)<=scope.to);
    const orderFees={};
    for(const row of lines){
      const fee=master.fees[row.sid+':'+row.orderId];if(fee)orderFees[row.orderId]=fee;
    }
    return {scope,lines,orderCount:new Set(lines.map(r=>r.orderId)).size,orderFees,mode:master.mode,syncedAt:master.syncedAt,error:master.error};
  }
  async function trackerReport({sid,sku,asin,range,fresh,from,end,cutoff,refresh,scheduled=false,prior}){
    const start=from||(fresh?(range==='all'?published.from:cutoff):range==='all'||cutoff<published.from?published.from:cutoff);
    const shop=published.shops.find(shop=>String(shop.sid)===sid);
    const currency=shop?.currency;
    const key=JSON.stringify([sid,sku,asin||'',start,end,currency,fresh]);
    return readTrackerOnce(key,refresh,async()=>{
      const args={sids:sid,date_start:start,date_end:end,summary_field:asin?'asin':'msku',summary_field_value:asin||sku};
      const reader=(client.trackerRead||client.read).bind(client);
      const read=scheduled?reader:(path,params)=>readTrackerReport(reader,path,params);
      let modules=null,metrics=null,trialMetrics=null,warning='';
      if(fresh){
        try{metrics=await loadTrackerPerformance(read,{sid,sku,asin,start,end,currency,includeReport:true});}
        catch(error){
          if(asin||!client.trackerTool||!/唯一匹配|多个 MSKU|候选不完整/.test(error.message))throw error;
          const reply=await client.trackerTool('erp_listing',{sids:sid,search_field:'local_sku',search_value:[sku],exact_search:'1',offset:0,length:200,pvi_ids:''});
          const data=reply.data?.list?reply.data:reply;
          if(!Array.isArray(data.list)||Number(data.total)>data.list.length||data.list.length===200&&data.total==null)throw error;
          const candidates=data.list.filter(r=>String(r.store_id)===sid&&r.local_sku===sku&&Number(r.is_delete)!==1&&/^[A-Z0-9]{10}$/.test(r.asin))
            .map(r=>({asin:r.asin,msku:r.msku,owner:typeof r.principal_realname==='string'?r.principal_realname.trim():''}));
          if(!candidates.length)throw error;
          return {status:409,body:{error:'请为本地 SKU 选择要跟踪的 ASIN',candidates}};
        }
        const stored=sharedData.tracker.snapshotFor(sid,metrics.asin,sku);
        const previous=prior?.metrics?.asin===metrics.asin&&Date.parse(prior.syncedAt)>(Date.parse(stored?.syncedAt)||0)?prior:stored;
        const keywordHistory=previous?.modules?.keywordTracking;
        const ranksEnabled=trackerMarket({sku,asin:metrics.asin},shop);
        const keywordStart=range==='4w'&&!from?trackerKeywordWindowStart(end):start;
        const scope={sid,asin:metrics.asin,msku:metrics.resolvedSku,byAsin:!!asin,start,end,keywordStart,currency,site:shop?.site,country:shop?.country,
          keywordHistory,keywordPacing:true,sellerRank:ranksEnabled?callSellerSpriteRanks:undefined,xiyou:ranksEnabled?xiyou:null};
        const dayScope={...scope,requireCny:currency==='CNY'};
        const days=loadTrackerDays(read,{...dayScope,start:keywordStart}).catch(error=>{
          if(keywordStart===start)throw error;
          return loadTrackerDays(read,dayScope);
        });
        // Both currency variants call the same Lingxing report tool, which limits concurrent requests.
        const cnyDays=currency==='CNY'?days:days.catch(()=>{}).then(()=>loadTrackerDays(read,{...scope,currency:'CNY',requireCny:true}));
        const [details,cny,listingDays]=await Promise.all([loadTrackerModules(client.trackerTool,scope,client.read?.bind(client)),
          cnyDays.then(rows=>({rows})).catch(e=>({error:e.message})),
          days.then(rows=>({rows})).catch(e=>({error:e.message}))]);
        const daily=listingDays.rows?{rows:listingDays.rows.filter(row=>row.date>=start)}:listingDays;
        const weekly=cny.rows?{rows:trackerWeeks(cny.rows,scope)}:cny;
        if(details.keywordTracking?.version===3&&keywordStart<start){
          details.keywordTracking.windowFrom=keywordStart;
          details.keywordTracking.listingDays=(listingDays.rows||[]).filter(row=>row.date<start)
            .map(({date,bsr,nature_order_items,sessions_total})=>({date,bsr,nature_order_items,sessions_total}));
        }
        modules={...details,daily,weekly};
        if(currency!=='CNY'&&cny.rows)modules.dailyCny={rows:cny.rows.map(({date,amount,spend,ad_sales_amount})=>({date,amount,spend,ad_sales_amount}))};
        if(!asin)args.summary_field_value=metrics.resolvedSku;
        if(currency==='CNY')trialMetrics=metrics;
        else try{
          const converted=await loadTrackerPerformance(read,{sid,sku:metrics.resolvedSku,asin,start,end,currency:'CNY'});
          if(!['CNY','RMB','¥','￥','CN¥'].includes(converted.currency))throw Error('未确认人民币币种');
          trialMetrics=converted;
        }catch{warning='人民币试算报表未更新';}
      }
      let detail;
      try{
        detail=(await read(hourlyPath,args))?.data;
        if(!Array.isArray(detail?.list))throw Error('领星未返回小时趋势');
      }catch(error){
        if(!metrics)throw error;
        warning=[warning,'小时趋势未更新：'+error.message].filter(Boolean).join(' · ');
      }
      return {status:200,body:{from:start,to:end,syncedAt:new Date().toISOString(),modules,metrics,trialMetrics,warning,currency:detail?.currency_icon||'',
        hours:(detail?.list||[]).map(({r_date,order_items,volume,amount})=>({hour:r_date,orders:order_items,units:volume,sales:amount}))}};
  });
  }
  const schedule=createTrackerSchedule({
    now:trackerClock,
    load:async()=>{try{return await readJson('tracker-schedule.json');}catch(e){if(e.code!=='ENOENT')throw e;}},
    save:data=>persist('tracker-schedule.json',data),
    summarize:summarizeTrackerCycle,
    enrich:report=>addTrackerModelSummary(report,input=>{
      const model=providers.describe?.()?.providers?.find(p=>p.id==='llm');
      return model?.configured?providers.generate(input):null;
    }),
    collect:async (query,prior)=>{
      await initialize();
      if(!published.syncedAt)throw Error('等待全局领星数据同步');
      if(!published.shops.some(shop=>String(shop.sid)===query.sid))throw Error('该店铺已不在领星连接中');
      const end=query.to||new Date(trackerClock?.()??Date.now()).toISOString().slice(0,10),range=query.range==='custom'?'4w':query.range;
      const days=range==='4w'?28:84,cutoff=new Date(Date.parse(end)-(days-1)*86400000).toISOString().slice(0,10);
      const from=query.from||(range==='all'?published.from:null);
      if(from&&(Date.parse(end)-Date.parse(from)>91*86400000||from>end))throw Error('领星查询范围超过 92 天，请改用近 4 周或近 12 周');
      const {status,body}=await sharedData.refresh(()=>trackerReport({...query,range,from,end,cutoff,fresh:true,refresh:true,scheduled:true,prior}));
      if(status!==200)throw Object.assign(Error(body.error),{candidates:body.candidates});
      const failures=Object.keys(body.modules||{}).filter(key=>body.modules[key]?.error);
      if(body.warning||failures.length)throw Error([body.warning,failures.length?'模块未更新：'+failures.map(key=>trackerModuleNames[key]||key).join('、'):''].filter(Boolean).join(' · '));
      if(query.marketDaily){
        const latest=body.modules?.keywordTracking?.daily?.find(row=>row.from===end&&row.to===end);
        const productDay=body.modules?.daily?.rows?.find(row=>row.date===end);
        if(!latest||latest.searchIncomplete||latest.exactIncomplete||!Number.isFinite(productDay?.nature_order_items))
          throw Error('站点 '+query.marketDaily+' '+end+' 领星日报待完整发布');
        body.closedThrough=end;
      }
      return body;
    }
  });
  const loadTrackerSchedule=()=>readJson('tracker-schedule.json').catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return null;
  });
  async function trackerWorkspace(master,mutation){
    const saved=await loadTrackerSchedule();
    const store=sharedData.tracker, shops=new Set(master.shops.map(shop=>String(shop.sid)));
    store.seed(saved);
    if(mutation)store.mutate(mutation,shops);
    const docs=store.list(shops);
    const previous=new Map(scheduledTrackerLinks(saved).map(link=>[link.id,link]));
    const links=Object.entries(docs).filter(([path])=>path.startsWith('links/')).map(([path,link])=>{
      const id=path.slice(6),{sid,sku,asin}=link;
      const marketDaily=trackerMarket(link,master.shops.find(shop=>String(shop.sid)===sid));
      if(marketDaily)return {id,sid,sku,asin,range:'4w',marketDaily};
      const old=previous.get(id);
      const selection=trackerSelection(trackerSnapshot(link))??
        (old?.sid===sid&&old.sku===sku&&old.asin===asin?trackerSelection(old):null)??{range:'4w'};
      return {id,sid,sku,asin,...selection};
    });
    const plans=new Map(links.map(link=>[link.id,link]));
    const results=await schedule.configure('shared',links,true);
    const status=results.map(({report,...entry})=>{
      const link=docs['links/'+entry.id];
      const stored=trackerSnapshot(link);
      if(report && (!stored||Date.parse(report.syncedAt)>Date.parse(stored.syncedAt))){
        const {range}=plans.get(entry.id);
        link.lingxingUpdate={...report,range,scope:JSON.stringify([link.sid,link.asin,link.sku])};
      }
      return entry;
    });
    const roster=designatedTrackerLinks(links,master.products,master.shops);
    return {docs,status,roster,trackerReports:projectTrackerDashboard(docs,master.shops)};
  }
  const server=http.createServer(async (req,res)=>{
    const origin = 'http://127.0.0.1:'+req.socket.localPort;
    function send(status,value,type='application/json; charset=utf-8') {
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
      res.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
    }
    try {
      if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)) return send(403,{error:'仅支持本机同源访问'});
      const url=new URL(req.url,origin),path=url.pathname;
      if(path==='/api/connections' && req.method==='GET')return send(200,{...providers.describe(),demo});
      if(['/api/connections/check','/api/llm/responses'].includes(path)){
        if(req.method!=='POST')return send(405,{error:'需要 POST'});
        if(req.headers['sec-fetch-site']==='cross-site'||!req.headers['content-type']?.startsWith('application/json'))return send(403,{error:'需要同源 JSON 请求'});
        let size=0;const chunks=[];
        for await(const chunk of req){size+=chunk.length;if(size>32768)return send(413,{error:'请求过长'});chunks.push(chunk);}
        let params;try{params=JSON.parse(Buffer.concat(chunks).toString());}catch{return send(400,{error:'JSON 无效'});}
        const check=path.endsWith('/check'),id=check?params?.id:'llm';
        const provider=providers.describe().providers.find(p=>p.id===id);
        if(!provider || (!check && (typeof params?.input!=='string'||!params.input.trim()||params.input.length>8000)))return send(400,{error:'请检查服务名或输入文本（最多 8000 字符）'});
        if(!provider.configured)return send(503,{error:provider.label+' 待配置',missing:provider.missing});
        try{return send(200,check?await providers.check(id):await providers.generate(params.input,params.research,params.format==='finance-attribution' ? params.format : undefined));}
        catch(e){return send(502,{error:provider.label+' 请求失败，请检查连接、权限和服务配置'+(/^OpenAI HTTP \d{3}$/.test(e.message)?' · '+e.message:'')});}
      }
      await initialize();
      if(await keywords.handle(req,url,send,published))return;
      if(await alerts.handle(req,url,send,published))return;
      if(abaSchedule&&await abaSchedule.handle(req,url,send,published))return;
      if(await productDiagnosis.handle(req,url,send,published))return;
      if(await advertising.handle(req,url,send,published,origin))return;
      if(path==='/api/advertising/summary' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'需要同源请求'});
        return send(200,await advertisingSummary());
      }
      if(path==='/api/advertising/report' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site') return send(403,{error:'需要同源请求'});
        const focus=productFocus(url.searchParams);
        if(focus?.error)return send(422,{error:focus.error});
        const query=Object.fromEntries(url.searchParams);
        if(focus && (query.sid!==focus.sid || query.basis!=='product'))
          return send(422,{error:'商品联查需要对应店铺的商品广告报表'});
        try {
          const report=await readAdvertising(published,client,query);
          if(focus){
            report.rows=report.rows.filter(row=>matchesProduct({...row,sid:query.sid},focus));
            if(!report.rows.length&&!report.notice)report.notice='所选报表中暂无可归属到该商品的广告记录';
          }
          return send(200,report);
        }
        catch(e){return send(e.status===422?422:502,{error:e.message});}
      }
      if(path==='/api/workspace/products' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        const query=url.searchParams.get('q'), sid=url.searchParams.get('sid')||'';
        if(!validSku(query) || (sid && !validSid(sid)))return send(400,{error:'请填写有效的 ASIN 或 SKU'});
        if(!published.syncedAt)return send(503,{error:'等待共享商品目录同步'});
        const {items,more}=sharedData.searchProducts(query,sid);
        return send(200,{items:items.map(productMetadata),more});
      }
      if(path==='/api/workspace/product-shipments' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        const focus=productFocus(url.searchParams);
        if(!focus || focus.error)return send(422,{error:focus?.error||'请选择商品'});
        const end=published.to;
        if(!end || (!demo && !client?.trackerTool))return send(503,{error:'商品货件明细暂不可用'});
        try{
          const detail=demo?[]:await loadTrackerShipments(client.trackerTool,{sid:focus.sid,field:'asin',value:focus.asin,end});
          const rows=detail.filter(row=>row[3]===focus.sku);
          const ids=[...new Set(rows.map(row=>row[0]).filter(id=>typeof id==='string'&&id))];
          const expenses=ids.length?logistics.store.listShipments({sid:focus.sid,fbaShipmentIds:ids,limit:ids.length}).items
            .map(row=>({id:row.fbaShipmentId,currency:row.expense.currency,total:row.expense.total})): [];
          return send(200,{end,rows,expenses,demo});
        }catch{return send(502,{error:'读取领星货件商品明细失败，请稍后重试'});}
      }
      if(path==='/api/service-orders/workspace' && req.method==='GET' && productKeys.some(key=>url.searchParams.has(key))){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        return send(200,projectProductOrders(await workspace(),productFocus(url.searchParams)));
      }
      if(await orders.handle(req,path,send))return;
      if(warehouseRuntime && await warehouseRuntime.handle(req,url,send))return;
      if(await logistics.handle(req,res,url,send))return;
      if(await nativeGateway(req,res,url,published,synchronize))return;
      if(path==='/api/workspace/sync' && req.method==='POST'){
        if(req.headers['sec-fetch-site']==='cross-site' || req.headers['content-type']!=='application/json')return send(403,{error:'请从全局菜单同步'});
        await initialize();
        await synchronize();
        return send(lastError?502:200,{syncedAt:published.syncedAt,error:lastError});
      }
      if(path.startsWith('/api/tracker/') && req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'请从新品跟踪页查询'});
      if(path==='/api/tracker/documents' && !demo){
        const master=await workspace();
        if(!master.syncedAt)return send(503,{error:lastError||'等待全局领星数据同步'});
        if(req.method==='GET')return send(200,await trackerWorkspace(master));
        if(req.method!=='POST')return send(405,{error:'请求方式无效'});
        let mutation;
        try{mutation=await readTrackerMutation(req);}catch{return send(400,{error:'登记请求无效'});}
        try{
          const result=await trackerWorkspace(master,mutation);
          tickTracker();
          return send(200,result);
        }
        catch(error){if(error.code)throw error;return send(400,{error:'登记失败，请核对店铺、ASIN 和记录归属'});}
      }
      if(path==='/api/tracker/schedule' && req.method==='POST'){
        if(demo||req.headers['content-type']!=='application/json')return send(400,{error:'定时同步需要真实数据源与 JSON 请求'});
        if(sharedData.tracker.initialized())return send(409,{error:'名单已迁移到共享登记，请刷新页面'});
        let size=0;
        const chunks=[];
        for await(const chunk of req){
          size+=chunk.length;
          if(size>1024*1024)return send(413,{error:'跟踪名单过长'});
          chunks.push(chunk);
        }
        let data;
        try{data=JSON.parse(Buffer.concat(chunks).toString());}catch{return send(400,{error:'跟踪名单格式错误'});}
        const {board,links}=data||{},today=new Date().toISOString().slice(0,10);
        const validDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
        if(!/^[a-f0-9-]{36}$/.test(board||'')||!Array.isArray(links)||links.some(l=>!l||
          !/^[a-z0-9_-]{1,128}$/i.test(l.id||'')||!/^\d+$/.test(l.sid||'')||
          typeof l.sku!=='string'||!l.sku.trim()||l.sku.length>200||(l.asin&&!/^[A-Z0-9]{10}$/.test(l.asin))||
          !['4w','12w','all','custom'].includes(l.range)||(l.range==='custom'&&(!validDay(l.from)||!validDay(l.to)||l.to>today||l.from>l.to||Date.parse(l.to)-Date.parse(l.from)>91*86400000))))
          return send(400,{error:'名单含无效店铺、商品或日期'});
        const scoped=links.map(({id,sid,sku,asin,range,from,to,since})=>({id,sid,sku,asin:asin||'',range,
          ...(range==='custom'?{from,to}:{}),since:typeof since==='string'&&since.length<40?since:''}));
        const result=await schedule.configure(board,scoped);
        tickTracker();
        return send(200,{links:result});
      }
      if(path==='/api/tracker/shipments' && req.method==='GET'){
        const {sid,sku,asin,msku}=Object.fromEntries(url.searchParams);
        if(!/^\d+$/.test(sid||'') || !published.shops.some(s=>String(s.sid)===sid) || !sku?.trim() || sku.length>200 || (asin&&!/^[A-Z0-9]{10}$/.test(asin)) || (msku&&msku.length>200))return send(400,{error:'请选择有效店铺和商品'});
        if(demo || !client.trackerTool)return send(503,{error:'需要已连接的领星货件接口'});
        const end=new Date().toISOString().slice(0,10),start=new Date(Date.parse(end)-27*86400000).toISOString().slice(0,10);
        const read=(path,args)=>client.trackerRead?client.trackerRead(path,args):client.read(path,args);
        const value=asin||msku||(await loadTrackerPerformance(read,{sid,sku,start,end})).resolvedSku;
        const rows=await loadTrackerShipments(client.trackerTool,{sid,field:asin?'asin':'msku',value,end});
        return send(200,{rows,syncedAt:new Date().toISOString()});
      }
      if(path==='/api/tracker/hourly' && req.method==='GET'){
        const {sid,sku,asin,range}=Object.fromEntries(url.searchParams);
        if(!/^\d+$/.test(sid||'') || !published.shops.some(s=>String(s.sid)===sid) ||
          !sku?.trim() || sku.length>200 || (asin && !/^[A-Z0-9]{10}$/.test(asin)) ||
          !['4w','12w','all'].includes(range))return send(400,{error:'请指定有效店铺、产品和日期范围'});
        if(demo || !published.syncedAt)return send(503,{error:'小时趋势需要已连接的真实领星数据源'});
        const fresh=url.searchParams.get('latest')==='1';
        const today=new Date().toISOString().slice(0,10);
        const from=url.searchParams.get('from'),to=url.searchParams.get('to');
        const validDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'') && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;
        if((from!==null||to!==null)&&(!fresh||!validDay(from)||!validDay(to)||to>today||from>to||Date.parse(to)-Date.parse(from)>91*86400000))return send(400,{error:'请选择截至今天、最多 92 天的有效日期范围'});
        const end=to||(fresh?today:published.to),days=range==='4w'?28:84;
        const cutoff=new Date(Date.parse(end)-(days-1)*86400000).toISOString().slice(0,10);
        if(fresh && !from && range==='all' && Date.parse(end)-Date.parse(published.from)>91*86400000)return send(400,{error:'领星产品表现单次最多查询 92 天，请选择近 4 周或近 12 周'});
        const refresh=url.searchParams.get('refresh')==='1';
        const collect=()=>trackerReport({sid,sku,asin,range,fresh,from,end,cutoff,refresh});
        const result=await (refresh?sharedData.refresh(collect):collect());
        return send(result.status,result.body);
      }
      if(path==='/api/tracker/product' && req.method==='GET'){
        const sid=url.searchParams.get('sid'),sku=url.searchParams.get('sku'),asin=url.searchParams.get('asin');
        if(!sid?.trim() || !sku?.trim())return send(400,{error:'请指定店铺和 SKU'});
        const master=published;
        if(!master.syncedAt)return send(503,{error:lastError||'等待全局领星数据同步'});
        const byAsin=url.searchParams.get('byAsin')==='1' && /^[A-Z0-9]{10}$/.test(asin||'');
        const {products,rows,performance}=sharedData.product({sid,sku,asin,byAsin});
        if(new Set([...products,...rows].map(item=>item.asin).filter(Boolean)).size>1)
          return send(409,{error:'同店铺 SKU 对应多个 ASIN，请在编辑信息中指定 ASIN'});
        return send(200,{products,rows,performance});
      }
      if(path==='/api/finance/source' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        const base=await workspace();
        const master=financeSource?await financeSource(base):base;
        const [kind,sid,id]=['kind','sid','id'].map(key=>url.searchParams.get(key) || '');
        const record=await financeOrigin(master,financeArchiveDirectory,{kind,sid,id});
        return record?send(200,record):send(404,{error:'当前来源快照中没有匹配的原始记录'});
      }
      if(path==='/api/workspace' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        const base=await workspace();
        const master=financeSource?await financeSource(base):base;
        const {facts:warehouse}=warehouseProjection(master);
        const financeModule=url.searchParams.get('module')==='finance';
        const focus=productFocus(url.searchParams);
        const finance=financeProjection(master,warehouse);
        return send(200,scopeWarehouse({...(financeModule?master:base),warehouse,
          finance:financeModule ? withFinanceBaselines(finance,focus,master.syncedAt) : finance},focus));
      }
      if (req.method==='GET' && (path==='/' || path==='/system')) {
        res.writeHead(302,{Location:'/system/'});return res.end();
      }
      if (req.method==='GET' && path==='/system/board') {
        const page=await readFile(trackerPage,'utf8');
        return send(200,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+await bootstrap('tracker.html',url.searchParams,{board:true})+page,'text/html; charset=utf-8');
      }
      if (req.method==='GET' && path==='/system/growth.html') {
        res.writeHead(302,{Location:'/system/tracker.html'});return res.end();
      }
      if (req.method==='GET' && path.startsWith('/system/')) {
        const file=path.slice(8)||'home.html';
        if (!systemFiles.has(file)) return send(404,{error:'页面不存在'});
        const type=file.endsWith('.css')?'text/css':/\.m?js$/.test(file)?'application/javascript':'text/html';
        let asset=await readFile(new URL('../'+file,import.meta.url));
        if(file==='home.html' || file==='warehouse.html' || file==='finance.html' || file==='Main.dc.html' || file==='advertising.html' || file==='tracker.html' || file==='logistics.html'){
          asset=asset.toString().replace('<head>','<head>'+await bootstrap(file,url.searchParams));
          if (file==='tracker.html') {
            const boardParams=new URLSearchParams();
            for(const key of productKeys)for(const value of url.searchParams.getAll(key))boardParams.append(key,value);
            if(boardParams.size)asset=asset.replace('src="./board"','src="./board?'+boardParams.toString().replaceAll('&','&amp;')+'"');
          }
        }
        return send(200,asset,type+'; charset=utf-8');
      }
      if(path==='/api/snapshots' && req.method==='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅支持系统内访问'});
        const snapshots=(await savedRanges()).reverse().map(({id,snapshot})=>({id,scope:snapshot.scope,syncedAt:snapshot.syncedAt}));
        return send(200,{snapshots});
      }
      if (req.method==='GET' && /^\/api\/snapshots\/[a-f0-9]{64}$/.test(path)) {
        if (req.headers['sec-fetch-site']==='cross-site') return send(403,{error:'请从系统页面读取共享数据'});
        try {return send(200,await enriched(await readJson(path.slice(-64)+'.json')));}
        catch (error) {if(error.code==='ENOENT') return send(404,{error:'共享快照不存在'});throw error;}
      }
      if (!['/api/sync','/api/order-fee'].includes(path) || req.method!=='POST') return send(404,{error:'未找到接口'});
      if (!req.headers['content-type']?.startsWith('application/json')) return send(415,{error:'需要 JSON'});
      let body=req.orderFeeBody||'';
      for await(const chunk of req){body+=chunk;if(body.length>2048)return send(413,{error:'请求过大'});}
      if(path==='/api/order-fee'){
        let p;try{p=JSON.parse(body);}catch{return send(400,{error:'请求格式错误'});}
        if(!p || !(p.id?/^[a-f0-9]{64}$/.test(p.id):/^[1-9]\d*$/.test(p.sid)) || !/^\d{3}-\d{7}-\d{7}$/.test(p.orderId) || !/^[A-Z]{3}$/.test(p.currency) || typeof p.amount!=='string' || !/^\d{1,6}(\.\d{1,2})?$/.test(p.amount))return send(400,{error:'请核对订单、金额和币种'});
        if(writingFees)return send(409,{error:'另一笔费用正在保存，请重试'});
        writingFees=true;
        try {
          let sid=p.sid;
          if(p.id){let snapshot;
          try {snapshot=await readJson(p.id+'.json');}catch(e){if(e.code==='ENOENT')return send(404,{error:'快照不存在'});throw e;}
          if(!(await enriched(snapshot)).lines.some(r=>r.orderId===p.orderId))return send(404,{error:'快照中无此订单'});
          sid=snapshot.scope.sid;
          }else if(!(await workspace()).rows.some(r=>r.sid===sid&&r.orderId===p.orderId))return send(404,{error:'订单不存在'});
          const registered=(await orders.monitor.list()).find(r=>r.sid===String(sid)&&r.orderId===p.orderId);
          if(registered){try{return send(200,orderFee(await orders.monitor.update({sid,orderId:p.orderId,amount:p.amount,currency:p.currency,version:p.version})));}catch(e){return send(e.status||400,{error:e.message});}}
          const key=sid+':'+p.orderId,book=await fees();
          if((book[key]?.version??0)!==p.version)return send(409,{error:'费用已更新，请重新读取后保存'});
          book[key]={amount:Number(p.amount).toFixed(2),currency:p.currency,version:p.version+1};
          await persist('order-fees.json',book);return send(200,book[key]);
        } finally {writingFees=false;}
      }
      let query;
      try {query=scope(JSON.parse(body));} catch(error){return send(400,{error:error instanceof SyntaxError?'请求格式错误':error.message});}
      const snapshot=await enriched({scope:query});
      const id=createHash('sha256').update(JSON.stringify(query)).digest('hex');
      await persist(id+'.json',{scope:query,syncedAt:snapshot.syncedAt});
      return send(200,{id,snapshot});
    } catch(error) {return send(502,{error:error.code?'共享快照读写失败':error.message});}
  });
  server.once('listening',()=>initialize().then(()=>orders.start()).catch(error=>console.error('共享数据初始化失败',error.message)));
  server.once('close',()=>{orders.close();logistics.close();sharedData.close();});
  if(!demo && refreshIntervalMs>0)server.once('listening',()=>{
    const tick=()=>initialize().then(async()=>{
      if(!published.syncedAt || Date.now()-Date.parse(published.syncedAt)>=refreshIntervalMs)await synchronize();
      await advertisingSummary();
    }).catch(error=>console.error('共享数据定时刷新失败',error.message));
    const timer=setInterval(tick,refreshIntervalMs);
    timer.unref();
    server.once('close',()=>clearInterval(timer));
  });
  if(abaSchedule)server.once('listening',()=>{
    const tick=()=>abaSchedule.tick().catch(()=>console.error('西柚 ABA 周报同步状态读取或保存失败'));
    const timer=setInterval(tick,15*60_000),startup=setTimeout(tick,2500);
    timer.unref();startup.unref();
    server.once('close',()=>{clearInterval(timer);clearTimeout(startup);});
  });
  function tickTracker(){
    if(!demo)schedule.tick().catch(error=>console.error('新品定时同步：'+error.message));
    if(!demo)schedule.analyze().catch(error=>console.error('新品周期分析：'+error.message));
  }
  if(!demo)server.once('listening',()=>{
    let timer;
    const start=()=>workspace().then(master=>master.syncedAt&&trackerWorkspace(master)).then(()=>{
      if(server.listening)tickTracker();
    }).catch(error=>console.error('新品共享名单初始化失败',error.message));
    start().finally(()=>{
      if(!server.listening)return;
      timer=setInterval(tickTracker,15_000);
      timer.unref();
    });
    server.once('close',()=>clearInterval(timer));
  });
  if(warehouseRuntime && enableWarehouseScheduler){
    server.once('listening',()=>warehouseRuntime.start().catch(()=>console.error('仓库运行目录初始化失败')));
    server.once('close',()=>warehouseRuntime.close());
  }
  server.warehouseRuntime=warehouseRuntime;
  return server;
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const businessMcp=process.env.LINGXING_TRANSPORT==='business-mcp'
    ? await (await import('./lingxing-business-mcp.mjs')).localBusinessMcp() : null;
  service({
    providers:connections(process.env,{businessMcp}),
    directory:process.env.LINGXING_DATA_DIR || join(homedir(),'.ai-data-analysis','live-snapshots')
  }).listen(4188,'127.0.0.1',()=>console.log('AI 数据分析系统 http://127.0.0.1:4188/system/'));
}
