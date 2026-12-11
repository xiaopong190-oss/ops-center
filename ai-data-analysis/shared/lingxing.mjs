import {hourlyPath,performancePath} from './tracker-reports.mjs';
import { createHash, createCipheriv } from 'node:crypto';

const ORIGIN = 'https://openapi.lingxing.com';

const shopsPath='/erp/sc/data/seller/lists';
const listingPath='/erp/sc/data/mws/listing';
export const abaTermsPath='/pb/openapi/newad/asinRankReportData';
export const keywordRankPath='/erp/sc/routing/tool/toolKeywordRank/getKeywordList';
const FBA_LIST_PATH='/erp/sc/data/fba_report/shipmentList';
const FBA_DISPATCH_LIST_PATH='/erp/sc/routing/storage/shipment/getInboundShipmentList';
const FBA_DETAIL_PATH='/erp/sc/routing/storage/shipment/getInboundShipmentListMwsDetail';
const LOGISTICS_PATHS = new Set([FBA_LIST_PATH, FBA_DISPATCH_LIST_PATH, FBA_DETAIL_PATH]);
const READ_PATHS = new Set([hourlyPath, performancePath, abaTermsPath, keywordRankPath, listingPath,
  '/erp/sc/data/mws/orderDetail',
  '/erp/sc/data/mws/orders',
  shopsPath,
  ...LOGISTICS_PATHS
]);
export function sign(params, appId) {
  const key = Buffer.from(appId, 'utf8');
  if (![16, 24, 32].includes(key.length)) throw new Error('App ID 长度不符合领星 AES 签名要求');
  const text = Object.keys(params).filter(k => k !== 'sign' && params[k] !== '' && params[k] !== undefined).sort().map(k => {
    const value = typeof params[k] === 'object' && params[k] !== null ? JSON.stringify(params[k]) : String(params[k]);
    return `${k}=${value}`;
  }).join('&');
  const md5 = createHash('md5').update(text).digest('hex').toUpperCase();
  const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  return Buffer.concat([cipher.update(md5, 'utf8'), cipher.final()]).toString('base64');
}

export class LingxingClient {
  constructor({appId, appSecret, fetchImpl = fetch, now = Date.now, pause = ms => new Promise(r => setTimeout(r,ms))}) {
    if (!appId || !appSecret) throw new Error('服务端尚未配置 LINGXING_APP_ID / LINGXING_APP_SECRET');
    Object.assign(this, {appId, appSecret, fetchImpl, now, pause, expires:0, token:null, tokenPending:null});
  }
  async tokenValue() {
    if (this.token && this.now() < this.expires) return this.token;
    if (this.tokenPending) return this.tokenPending;
    this.tokenPending = (async () => {
      const form = new FormData(); form.set('appId', this.appId); form.set('appSecret',this.appSecret);
      let response;
      try { response = await this.fetchImpl(`${ORIGIN}/api/auth-server/oauth/access-token`, {method:'POST',body:form,signal:AbortSignal.timeout(30000)}); }
      catch { throw new Error('领星授权网络请求失败'); }
      if (!response.ok) throw new Error(`领星授权 HTTP ${response.status}`);
      const result = await response.json();
      if (String(result.code) !== '200' || !result.data?.access_token) throw new Error('领星授权失败，请检查应用权限及 IP 白名单');
      const ttl = Number(result.data.expires_in);
      if (!Number.isFinite(ttl) || ttl <= 0) throw new Error('领星 Token 有效期异常');
      this.token = result.data.access_token;
      this.expires = this.now() + Math.max(0,ttl-120)*1000;
      return this.token;
    })();
    try { return await this.tokenPending; } finally { this.tokenPending = null; }
  }
  async read(path, body, attempt=0) {
    if (!READ_PATHS.has(path)) throw new Error('此连接器只开放订单列表及详情只读接口');
    const token = await this.tokenValue();
    const params = {...body,access_token:token,app_key:this.appId,timestamp:String(Math.floor(this.now()/1000))};
    const url = new URL(path,ORIGIN);
    const query = LOGISTICS_PATHS.has(path)
      ? {access_token:params.access_token,app_key:params.app_key,timestamp:params.timestamp,sign:sign(params,this.appId)}
      : {app_key:params.app_key,timestamp:params.timestamp,sign:sign(params,this.appId)};
    url.search = new URLSearchParams(query).toString();
    let response;
    try { response = await this.fetchImpl(url,{method:path===shopsPath?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:path===shopsPath?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)}); }
    catch { throw new Error('领星业务网络请求失败'); }
    if (response.status === 429 && attempt < 3) { await this.pause(1000 * 2 ** attempt); return this.read(path,body,attempt+1); }
    if (response.status === 401 && attempt === 0) { this.token=null; return this.read(path,body,1); }
    if (!response.ok) throw new Error(`领星业务 HTTP ${response.status}`);
    // Preserve long Lingxing identifiers when a detail snapshot is written back.
    const result=path===FBA_DETAIL_PATH && typeof response.text==='function'
      ? JSON.parse((await response.text()).replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
        token=>/^-?\d{16,}$/.test(token)?JSON.stringify(token):token))
      : await response.json();
    if (String(result.code) === '3001008' && attempt < 3) { await this.pause(1100 * 2 ** attempt); return this.read(path,body,attempt+1); }
    if (String(result.code) !== '0') throw new Error(`领星业务返回错误码 ${String(result.code).replace(/[^\w-]/g,'').slice(0,32)}`);
    if(path===hourlyPath || path===performancePath){
      if(!Array.isArray(result.data?.list))throw Error('领星产品报表返回格式无效');
      return result;
    }
    if (path === FBA_LIST_PATH) {
      if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data) || !Array.isArray(result.data.list)) {
        throw new Error('领星货件列表响应结构变化（缺少 data.list），已停止同步');
      }
    } else if (path === FBA_DISPATCH_LIST_PATH) {
      const ok = Array.isArray(result.data) || (result.data && typeof result.data === 'object' && Array.isArray(result.data.list));
      if (!ok) {
        throw new Error('领星发货单列表响应结构变化（缺少 data 或 data.list），已停止同步');
      }
    } else if (path === FBA_DETAIL_PATH) {
      if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
        throw new Error('领星发货单详情响应结构变化（data 应为对象），已停止同步');
      }
    } else if (!Array.isArray(result.data)) {
      throw new Error('领星响应结构变化，已停止同步');
    }
    return result;
  }
  async readListing({sids,search_field,search_value,exact_search,offset,length}) {
    if (!sids) {
      const shops=await this.read(shopsPath,{});
      sids=shops.data.map(shop=>String(shop.sid)).join(',');
    }
    if(!/^\d+(,\d+)*$/.test(sids))throw Error('领星 Listing 店铺范围无效');
    const fields={asin:'asin',msku:'seller_sku',seller_sku:'seller_sku',local_sku:'sku',sku:'sku'};
    if(search_field&&!Object.hasOwn(fields,search_field))throw Error('领星 Listing 缺少同口径查询字段');
    const body={sid:sids,is_delete:0,offset,length,...(search_field?{
      search_field:fields[search_field],search_value,exact_search:Number(exact_search??1)
    }:{})};
    const {data,total}=await this.read(listingPath,body);
    if(total==null||!Number.isSafeInteger(Number(total)))throw Error('领星 Listing 分页不完整');
    return {data:{total,list:data.map(row=>({...row,store_id:row.sid,msku:row.seller_sku,
      listing_price_currency_code:row.currency_code}))}};
  }
  async writeFreight(order){
    const token=await this.tokenValue();
    const body={data:[order]},timestamp=String(Math.floor(this.now()/1000));
    const url=new URL('/erp/sc/routing/storage/shipment/updateListLogistics',ORIGIN);
    const app_key=this.appId;
    url.search=new URLSearchParams({app_key,timestamp,sign:sign({...body,app_key,timestamp,access_token:token},app_key)});
    let response;
    try{
      response=await this.fetchImpl(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
    }catch{throw Error('领星写回网络异常，提交结果未知，请回查原单');}
    if(!response.ok)throw Error('领星写回 HTTP '+response.status+'，请回查原单');
    const result=await response.json();
    if(String(result.code)!=='0'||result.error_details?.length)throw Error('领星拒绝写回：'+(result.error_details?.join('；')||result.message||result.code));
  }
  orderDetails(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id=>!/^\d{3}-\d{7}-\d{7}$/.test(id))) throw new Error('亚马逊订单号格式错误或数量超过200');
    return this.read('/erp/sc/data/mws/orderDetail',{order_id:ids.join(',')});
  }
}
