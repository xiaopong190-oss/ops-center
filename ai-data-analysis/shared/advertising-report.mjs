const metrics = {spend:'spends', sales:'sales', clicks:'clicks', impressions:'impressions', orders:'orders'};
function number(value) {
  return value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}
function date(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value+'T00:00:00Z').toJSON()?.slice(0,10) === value;
}
function project(row, profile, keyword) {
  if (!row.campaign_id || !row.ad_group_id || keyword && !row.keyword_id) throw Error('广告报表缺少层级标识');
  const amounts = Object.fromEntries(Object.entries(metrics).map(([key, field]) => [key, number(row[field])]));
  return {...amounts, profile, campaign:String(row.campaign_id), campaignName:row.campaign_name,
    group:String(row.ad_group_id), groupName:row.ad_group_name, type:row.sponsored_type,
    keyword:keyword ? String(row.keyword_id) : '', keywordName:row.keyword_text || row.targeting_text,
    match:row.match_type,...(!keyword?{sku:row.sku??row.msku,asin:row.asin}:{})};
}
function reportPage(call, profile, start, end, keyword, page) {
  return call(keyword ? 'ad_campaign_keyword_report' : 'ad_campaign_product_report', {
    ...(keyword ? {profile_ids:[Number(profile)],group_type:'keyword_id'} : {profile_id:Number(profile)}),
    report_date:start+' - '+end,page,length:100,sort_field:'spends',sort_type:'desc'
  });
}
async function report(call, profile, start, end, keyword, firstPage, publish) {
  const rows = [], seen = new Set(), raw = [];
  for (let page=1; page<=200; page++) {
    const response = page===1 && firstPage ? firstPage : await reportPage(call,profile,start,end,keyword,page);
    if (!Array.isArray(response?.data)) throw Error('广告报表未返回明细');
    const detail = response.data.filter(r => r.profile_id != null);
    for (const row of detail) {
      if (String(row.profile_id)!==profile) throw Error('报表与所选账户不一致');
      const key=JSON.stringify([row.campaign_id,row.ad_group_id,keyword?row.keyword_id:row.ad_id,keyword?'':row.sku,keyword?'':row.asin]);
      if (seen.has(key)) throw Error('广告分页出现重复行，请重试');
      seen.add(key);
      rows.push(project(row,profile,keyword));
      if(publish)raw.push(row);
    }
    if (response.recordsFiltered!=null ? rows.length>=Number(response.recordsFiltered) : detail.length<100) {
      if(publish && response.recordsFiltered!=null && rows.length===Number(response.recordsFiltered))
        publish(profile,start+' - '+end,raw);
      return rows;
    }
    if (!detail.length) break;
  }
  throw Error('广告报表分页不完整，请缩短日期范围');
}
export async function readAdvertising(master,client,{sid,start,end,basis},now=Date.now) {
  const shop=master.shops?.find(s=>String(s.sid)===sid);
  if (!shop || !date(start) || !date(end) || start>end || Date.parse(end)-Date.parse(start)>90*86400000 || !['product','keyword'].includes(basis))
    throw Object.assign(Error('请核对店铺、日期（最多 91 天）与报表口径'),{status:422});
  const keyword=basis==='keyword';
  const result={sid,start,end,basis,currency:shop.currency,rows:[]};
  if (master.mode==='demo') {
    const w=master.nativeAds?.workspaces?.[shop.profileId];
    if (!w || w.profile.currency!==shop.currency || w.period.start!==start || w.period.end!==end || keyword)
      return {...result,notice:'当前演示快照未提供此范围的明细'};
    for (const ad of Object.values(w.inventory.ads)) {
      const g=w.inventory.groups[ad.groupId], c=w.inventory.campaigns[g.campaignId], m=ad.metrics, scale=10**w.profile.minorUnits;
      const product=w.inventory.products[ad.productId];
      result.rows.push({sku:product?.sku,asin:product?.asin,profile:w.profile.id,campaign:c.id,campaignName:c.name,group:g.id,groupName:g.name,type:c.adProduct,keyword:'',
        spend:m.spendMinor/scale,sales:m.salesMinor/scale,orders:m.orders,clicks:m.clicks,impressions:m.impressions});
    }
    return {...result,retrievedAt:new Date(now()).toISOString()};
  }
  const {call, accounts}=await advertisingConnection(client);
  const profiles=profilesFor(accounts,sid);
  if (!profiles.size) return {...result,notice:'此店铺尚未关联领星广告账户'};
  for (const profile of profiles) {
    result.rows.push(...await report(call,profile,start,end,keyword,undefined,keyword?undefined:client.rememberProducts));
  }
  return {...result,retrievedAt:new Date(now()).toISOString()};
}


async function advertisingConnection(client) {
  const call=client?.business?.bind(client) ?? client?.report?.bind(client);
  if (!call) throw Error('全局数据连接未提供广告报表');
  const auth=await call('ad_auth_shops',{});
  const accounts=Array.isArray(auth)?auth:auth?.data;
  if (!Array.isArray(accounts)) throw Error('广告账户目录读取失败');
  return {call,accounts};
}
function profilesFor(accounts,sid) {
  const profiles=new Set(accounts.filter(a=>String(a.sid)===sid).map(a=>String(a.profile_id)));
  for(const profile of profiles){
    if (!/^\d+$/.test(profile)||!Number.isSafeInteger(Number(profile))) throw Error('广告账户标识无效');
  }
  return profiles;
}

export async function readAdvertisingSummary(client, shops, from, to) {
  const {call,accounts}=await advertisingConnection(client);
  const rows=[];
  for(const shop of shops){
    const sid=String(shop.sid),profiles=profilesFor(accounts,sid);
    if(!profiles.size)continue;
    const row={sid,currency:shop.currency,adSpend:0,adSales:0,records:0};
    for(const profile of profiles){
      const first=await reportPage(call,profile,from,to,false,1);
      if(!Array.isArray(first?.data))throw Error('广告总计未返回报表');
      if(first.data.some(r=>r.profile_id!=null && String(r.profile_id)!==profile))throw Error('报表与所选账户不一致');
      const summary=first.data.find(r=>r.profile_id==null);
      let spend=number(summary?.spends), sales=number(summary?.sales),count=number(first.recordsFiltered);
      if(spend===null || sales===null || !Number.isSafeInteger(count) || count<0){
        const details=await report(call,profile,from,to,false,first);
        const sum=key=>details.every(r=>r[key]!==null)?details.reduce((n,r)=>n+r[key],0):null;
        spend??=sum('spend');sales??=sum('sales');count=details.length;
      }
      row.adSpend=row.adSpend===null || spend===null?null:row.adSpend+spend;
      row.adSales=row.adSales===null || sales===null?null:row.adSales+sales;
      row.records+=count;
    }
    rows.push(row);
  }
  return rows;
}
