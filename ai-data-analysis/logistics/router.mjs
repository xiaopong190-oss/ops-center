import {shipmentTransportReader} from './transport-events.mjs';
// HTTP API router for /api/logistics/* mounted on the shared gateway (shared/server.mjs).

import { openLogisticsStore } from './store.mjs';
import {freightWriter} from './write-freight.mjs';
import {fulfillmentBoard,saveFollowup} from './board.mjs';
import { listInboundFees } from './inbound-fees.mjs';
import { retentionWindow } from './retention.mjs';
import {claimDailyRead} from './cadence.mjs';
import { startShipmentUpdates } from './updates.mjs';
import { syncAllShops } from './sync.mjs';
import { createDemoLogisticsClient, seedDemoPricingAndFees } from './demo-data.mjs';
import {
  runMonthlySettlement,
  confirmStatement,
  listStatements,
  getStatementById,
  exportStatementCsv,
  startMonthlyScheduler,
  previousMonthInTimezone
} from './settlement.mjs';
import { queryCarrierRatings } from './rating.mjs';

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const err = new Error('请求体过大');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const err = new Error('JSON 格式无效');
    err.statusCode = 400;
    throw err;
  }
}

export function createLogisticsRouter({ directory, client = null, providers = null, demo = false, enableScheduler = true }) {
  // Physically isolate demo ledger from live ledger
  const store = openLogisticsStore(directory, demo ? 'logistics-demo.db' : 'logistics-live.db');
  const readTransport = shipmentTransportReader(store,client);
  const writeFreight=freightWriter(store,providers);
  const scheduler = demo && enableScheduler ? startMonthlyScheduler(store) : null;
  let activeSync = null;
  let prunedDay;
  function enforceRetention() {
    const window = retentionWindow();
    if (!demo && prunedDay !== window.start) {
      store.pruneBefore(window.start);
      prunedDay = window.start;
    }
    return window;
  }
  enforceRetention();

  const updates = !demo && enableScheduler && client?.read
    ? startShipmentUpdates({client, store, busy: () => Boolean(activeSync), configured:isLiveConfigured,
      async syncApi() {
        const {start,end} = enforceRetention();
        const result = await synchronize(client,'live',start,end);
        store.saveCursor('all','gateway-success',{lastOffset:result.shopCount,completed:true});
      }}) : null;

  function isLiveConfigured() {
    const desc = providers?.describe?.();
    const selectedProvider = desc?.providers?.find(p => p.id === desc.selected);
    if (selectedProvider?.configured && providers?.source) return true;
    // Allow explicitly injected non-default test client only when !demo and it is distinct from providers.source
    if (!demo && client && client !== providers?.source) return true;
    return false;
  }

  function resolveClient(requestedMode) {
    if (!demo && requestedMode === 'demo') {
      const err = new Error('真实服务模式禁止写入演示数据，请切换到演示实例或配置真实领星凭据');
      err.statusCode = 403;
      throw err;
    }
    const useDemo = demo && requestedMode !== 'live';
    if (useDemo) {
      return { effectiveClient: createDemoLogisticsClient(), dataMode: 'demo' };
    }
    // Fallback for unit/integration tests that inject a mock client directly (not providers.source)
    if (!demo && client && client !== providers?.source) {
      return { effectiveClient: client, dataMode: 'live' };
    }
    // Strictly call Lingxing via shared providers.source when configured
    const desc = providers?.describe?.();
    const selectedProvider = desc?.providers?.find(p => p.id === desc.selected);
    if (selectedProvider?.configured && providers?.source) {
      return { effectiveClient: providers.source, dataMode: 'live' };
    }
    return { effectiveClient: null, dataMode: 'unconfigured' };
  }

  function synchronize(effectiveClient,dataMode,startDate,endDate,pageSize=200,seedDemoPricing=false){
        if (dataMode === 'live') {
          const window = enforceRetention();
          startDate = startDate < window.start ? window.start : startDate;
          endDate = endDate > window.end ? window.end : endDate;
          if (endDate < startDate) throw Error('仅支持同步按领星创建日期计算的最近半年货件');
        }
        activeSync ??= syncAllShops({
          client: effectiveClient,
          store,
          startDate,
          endDate,
          pageSize: pageSize,
          dataMode
        }).then(result => {
          store.saveCursor('all','full-sync-success',{lastOffset:result.shopCount,completed:true});
          if (dataMode === 'demo' && seedDemoPricing) {
            seedDemoPricingAndFees(store);
          }
          return result;
        }).finally(() => { activeSync = null; });

    return activeSync;
  }

  async function handle(req, res, url, send) {
    const path = url.pathname;
    if (!path.startsWith('/api/logistics')) return false;

    if (req.headers['sec-fetch-site'] === 'cross-site') {
      send(403, { error: '仅支持系统内同源访问' });
      return true;
    }

    if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) {
      send(415, { error: '需要 application/json 请求' });
      return true;
    }

    try {
      const retention = enforceRetention();
      if(path==='/api/logistics/transport-events' && req.method==='GET') {
        const events = await readTransport(url.searchParams.get('sid'),url.searchParams.get('id'));
        send(200,{events});
        return true;
      }
      if(path==='/api/logistics/board' && req.method==='GET') {
        send(200,fulfillmentBoard(store,url.searchParams.get('account'))); return true;
      }
      if(path==='/api/logistics/followup' && req.method==='POST') {
        send(200,saveFollowup(store,await readJsonBody(req))); return true;
      }
      // GET /api/logistics/overview
      if (path === '/api/logistics/overview' && req.method === 'GET') {
        const stats = store.getStats();
        const cfg = store.getConfig();
        const liveConfigured = isLiveConfigured();
        send(200, {
          ...stats,
          lastSuccessfulSyncAt:['full-sync-success','gateway-success','shipment-modified-v4']
            .map(key=>store.getCursor('all',key)).filter(cursor=>cursor?.completed)
            .map(cursor=>cursor.updated_at).sort().at(-1) || null,
          retention: demo ? null : retention,
          accounts: store.listAccounts(),
          inboundFeesSyncedAt:store.getCursor('all','inbound-defect-transactions')?.updated_at || null,
          automaticUpdates: updates?.status || null,
          monthlyCloseSource: demo ? null : '领星头程接口未提供关账状态，可手动生成对账草稿',
          demo,
          liveConfigured,
          config: cfg,
          suggestedSettlementMonth: previousMonthInTimezone(new Date().toISOString(), cfg.settlementTimezone)
        });
        return true;
      }

      // POST /api/logistics/sync
      if (path === '/api/logistics/sync' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const mode = body.mode || (demo ? 'demo' : 'live');
        const { effectiveClient, dataMode } = resolveClient(mode);
        if (!effectiveClient) {
          send(503, {
            error: '领星真实凭据尚未配置，请在「API 与模型接入」配置后重试，或使用演示模式同步',
            liveConfigured: false
          });
          return true;
        }
        const endDate = body.endDate || retention.end;
        const startDate = body.startDate || retention.start;

        const result = await synchronize(effectiveClient,dataMode,startDate,endDate,Number(body.pageSize)||200,body.seedDemoPricing!==false);
        send(200, result);
        return true;
      }

      // GET /api/logistics/shipments
      if (path === '/api/logistics/shipments' && req.method === 'GET') {
        const result = store.listShipments({
          sid: url.searchParams.get('sid') || 'all',
          account: url.searchParams.get('account'),
          planId: url.searchParams.get('planId') || undefined,
          batchGroupId: url.searchParams.get('batchGroupId') || undefined,
          carrierId: url.searchParams.get('carrierId') || undefined,
          pendingExpense: url.searchParams.get('pendingExpense') === '1',
          sourceStatus: url.searchParams.get('sourceStatus'),
          search: url.searchParams.get('search')?.trim(),
          status: url.searchParams.get('status') || 'all',
          limit: Number(url.searchParams.get('limit') || 500),
          offset: Number(url.searchParams.get('offset') || 0),
          now: url.searchParams.get('now') || undefined
        });
        send(200, result);
        return true;
      }

      // POST /api/logistics/shipments/evidence (record traceable POD & destination timezone)
      if (path === '/api/logistics/shipments/evidence' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.recordShipmentFulfillmentEvidence({
          sid: body.sid,
          fbaShipmentId: body.fbaShipmentId,
          destTimezone: body.destTimezone || null,
          destCountry: body.destCountry || null,
          actualDeliveredAt: body.actualDeliveredAt || null,
          actualEventSource: body.actualEventSource || 'carrier_pod',
          evidenceRef: body.evidenceRef,
          operator: body.operator || 'operator'
        });
        send(200, result);
        return true;
      }

      // GET /api/logistics/shipments/evidence?sid=...&fbaShipmentId=...
      if (path === '/api/logistics/shipments/evidence' && req.method === 'GET') {
        const sid = url.searchParams.get('sid');
        const fbaShipmentId = url.searchParams.get('fbaShipmentId');
        if (!sid || !fbaShipmentId) {
          send(400, { error: '缺少 sid 或 fbaShipmentId 参数' });
          return true;
        }
        send(200, { history: store.getShipmentEvidenceHistory(sid, fbaShipmentId) });
        return true;
      }

      // GET /api/logistics/carriers
      if (path === '/api/logistics/carriers' && req.method === 'GET') {
        send(200, { carriers: store.listCarriers() });
        return true;
      }

      if (path === '/api/logistics/carriers' && req.method === 'DELETE') {
        send(200,store.removeCarrier(url.searchParams.get('id')));
        return true;
      }

      // POST /api/logistics/carriers (manual add to persistent carrier directory)
      if (path === '/api/logistics/carriers' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.createCarrier({
          name: body.name,
          carrierId: body.carrierId || null,
          note: body.note || null,
          operator: body.operator || 'operator'
        });
        send(200, result);
        return true;
      }

      // POST /api/logistics/carriers/bind (bind or clear manual carrier + optional trackingNo on a leg)
      if (path === '/api/logistics/carriers/bind' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.bindLegCarrier({
          legId: body.legId,
          carrierId: body.carrierId ?? null,
          manualTrackingNo: body.manualTrackingNo ?? null,
          bindingSource: body.bindingSource || 'manual',
          note: body.note || null,
          operator: body.operator || 'operator'
        });
        send(200, result);
        return true;
      }

      // GET /api/logistics/carriers/audit?legId=...
      if (path === '/api/logistics/carriers/audit' && req.method === 'GET') {
        const legId = url.searchParams.get('legId');
        if (!legId) {
          send(400, { error: '缺少 legId 参数' });
          return true;
        }
        send(200, { audit: store.getCarrierBindingAudit(legId) });
        return true;
      }

      // POST /api/logistics/carriers/lookup (exact tracking-number carrier lookup; never guesses by prefix)
      if (path === '/api/logistics/carriers/lookup' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.lookupCarrierByTrackingNo({
          trackingNo: body.trackingNo,
          sid: body.sid ?? null
        });
        send(200, result);
        return true;
      }

      // GET /api/logistics/batches
      if (path === '/api/logistics/batches' && req.method === 'GET') {
        const batches = store.listBatches({
          account: url.searchParams.get('account'),
          sid: url.searchParams.get('sid') || 'all',
          now: url.searchParams.get('now') || undefined
        });
        send(200, { batches });
        return true;
      }

      if(path==='/api/logistics/write-freight' && req.method==='POST'){
        if(demo||!providers?.freightApi)throw Error('此实例未接入领星运费写回');
        if(!req.headers['content-type']?.startsWith('application/json'))throw Error('写回需要 JSON 请求');
        send(200,await writeFreight(await readJsonBody(req)));
        return true;
      }
      if (path === '/api/logistics/shipment-expense' && req.method === 'POST') {
        send(200, store.saveShipmentExpense(await readJsonBody(req)));
        return true;
      }

      // POST /api/logistics/pricing
      if (path === '/api/logistics/pricing' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const saved = store.saveLegPricing({
          legId: body.legId,
          unitPrice: body.unitPrice,
          priceUnit: body.priceUnit,
          currency: body.currency,
          manualOverrideAmount: body.manualOverrideAmount ?? null,
          overrideReason: body.overrideReason ?? null,
          operator: body.operator || 'operator',
          expectedVersion: body.expectedVersion
        });
        send(200, { pricing: saved });
        return true;
      }

      // GET /api/logistics/pricing/audit?legId=...
      if (path === '/api/logistics/pricing/audit' && req.method === 'GET') {
        const legId = url.searchParams.get('legId');
        if (!legId) {
          send(400, { error: '缺少 legId 参数' });
          return true;
        }
        send(200, { audit: store.getPricingAudit(legId) });
        return true;
      }

      if (path === '/api/logistics/inbound-defect-fees' && req.method === 'GET') {
        send(200,{lines:listInboundFees(store)});
        return true;
      }
      // GET /api/logistics/defect-fees
      if (path === '/api/logistics/defect-fees' && req.method === 'GET') {
        const fees = store.listDefectFees({
          bookingMonth: url.searchParams.get('bookingMonth') || undefined,
          carrierId: url.searchParams.get('carrierId') || undefined,
          sid: url.searchParams.get('sid') || undefined,
          fbaShipmentId: url.searchParams.get('fbaShipmentId') || undefined
        });
        send(200, { fees });
        return true;
      }

      // POST /api/logistics/defect-fees
      if (path === '/api/logistics/defect-fees' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.recordDefectFee({
          sourceBillNo: body.sourceBillNo,
          sourceLineNo: body.sourceLineNo,
          currency: body.currency,
          occurredDate: body.occurredDate,
          bookingMonth: body.bookingMonth,
          totalAmount: body.totalAmount,
          carrierId: body.carrierId,
          carrierName: body.carrierName,
          responsibilityBasis: body.responsibilityBasis,
          status: body.status,
          targets: body.targets || [],
          operator: body.operator || 'operator'
        });
        send(200, result);
        return true;
      }

      // POST /api/logistics/defect-fees/reverse
      if (path === '/api/logistics/defect-fees/reverse' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = store.reverseDefectFee({
          feeId: body.feeId,
          reversalDate: body.reversalDate,
          reversalMonth: body.reversalMonth,
          reason: body.reason,
          operator: body.operator || 'operator'
        });
        send(200, result);
        return true;
      }

      // GET /api/logistics/settlements
      if (path === '/api/logistics/settlements' && req.method === 'GET') {
        const statements = listStatements(store, {
          periodMonth: url.searchParams.get('periodMonth') || undefined,
          carrierId: url.searchParams.get('carrierId') || undefined,
          status: url.searchParams.get('status') || undefined
        });
        send(200, { statements });
        return true;
      }

      // POST /api/logistics/settlements/run
      if (path === '/api/logistics/settlements/run' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const cfg = store.getConfig();
        const periodMonth = body.periodMonth || previousMonthInTimezone(new Date().toISOString(), cfg.settlementTimezone);
        const result = runMonthlySettlement(store, periodMonth, {
          triggerType: body.triggerType || 'manual',
          settlementTimezone: body.settlementTimezone
        });
        send(200, result);
        return true;
      }

      // POST /api/logistics/settlements/confirm
      if (path === '/api/logistics/settlements/confirm' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const statement = confirmStatement(store, body.statementId, body.operator || 'finance');
        send(200, { statement });
        return true;
      }

      // GET /api/logistics/settlements/:id/export?format=csv|json
      const exportMatch = /^\/api\/logistics\/settlements\/([^/]+)\/export$/.exec(path);
      if (exportMatch && req.method === 'GET') {
        const id = decodeURIComponent(exportMatch[1]);
        const stmt = getStatementById(store, id);
        if (!stmt) {
          send(404, { error: '对账单不存在' });
          return true;
        }
        const format = (url.searchParams.get('format') || 'csv').toLowerCase();
        if (format === 'json') {
          send(200, stmt);
          return true;
        }
        const csv = exportStatementCsv(stmt);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${id.replace(/[^\w.-]/g, '_')}.csv"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer'
        });
        res.end('\uFEFF' + csv);
        return true;
      }

      // GET /api/logistics/ratings
      if (path === '/api/logistics/ratings' && req.method === 'GET') {
        const result = queryCarrierRatings(store, {
          periodFrom: url.searchParams.get('periodFrom') || null,
          periodTo: url.searchParams.get('periodTo') || null,
          now: url.searchParams.get('now') || undefined
        });
        send(200, result);
        return true;
      }

      // POST /api/logistics/config
      if (path === '/api/logistics/config' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const updated = store.updateConfig(body);
        send(200, { config: updated });
        return true;
      }

      send(404, { error: '未找到物流接口' });
      return true;
    } catch (err) {
      const status = err.statusCode || 400;
      send(status, { error: err.message || '物流服务处理失败' });
      return true;
    }
  }

  function close() {
    scheduler?.stop?.();
    if (updates) updates.stop().finally(() => store.close());
    else store.close();
  }

  return { handle, store, scheduler, close, async syncLive(start,end){
    if (activeSync) return activeSync;
    if (updates) {
      await updates.tick();
      const apiResult = !client.report && store.getCursor('all','gateway-success');
      const syncedAt = apiResult?.updated_at || store.getCursor('all','shipment-modified-v4')?.updated_at;
      if (updates.status.error || !syncedAt) throw Error(updates.status.error || '物流货件尚未完成同步');
      const {shopCount} = store.db.prepare('SELECT COUNT(*) AS shopCount FROM logistics_accounts').get();
      return {shopCount:apiResult ? apiResult.last_offset : shopCount, syncedAt};
    }
    const {effectiveClient}=resolveClient('live');
    if(!effectiveClient)throw Error('领星物流连接未配置');
    if (!claimDailyRead(store,'gateway-sync')) {
      const last = store.getCursor('all','gateway-success');
      if (!last) throw Error('物流同步尚未成功，等待下次更新');
      return {shopCount:last.last_offset,syncedAt:last.updated_at};
    }
    const result = await synchronize(effectiveClient,'live',start,end);
    store.saveCursor('all','gateway-success',{lastOffset:result.shopCount,completed:true});
    return result;
  } };
}

