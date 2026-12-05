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
    match:row.match_type};
}
async function report(call, profile, start, end, keyword) {
  const rows = [], seen = new Set();
  for (let page=1; page<=200; page++) {
    const response = await call(keyword ? 'ad_campaign_keyword_report' : 'ad_campaign_product_report', {
      ...(keyword ? {profile_ids:[Number(profile)],group_type:'keyword_id'} : {profile_id:Number(profile)}),
      report_date:start+' - '+end,page,length:100,sort_field:'spends',sort_type:'desc'
    });
    if (!Array.isArray(response?.data)) throw Error('广告报表未返回明细');
    const detail = response.data.filter(r => r.profile_id != null);
    for (const row of detail) {
      if (String(row.profile_id)!==profile) throw Error('报表与所选账户不一致');
      const key=JSON.stringify([row.campaign_id,row.ad_group_id,keyword?row.keyword_id:row.ad_id,keyword?'':row.sku,keyword?'':row.asin]);
      if (seen.has(key)) throw Error('广告分页出现重复行，请重试');
      seen.add(key);
      rows.push(project(row,profile,keyword));
    }
    if (response.recordsFiltered!=null ? rows.length>=Number(response.recordsFiltered) : detail.length<100) return rows;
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
      result.rows.push({profile:w.profile.id,campaign:c.id,campaignName:c.name,group:g.id,groupName:g.name,type:c.adProduct,keyword:'',
        spend:m.spendMinor/scale,sales:m.salesMinor/scale,orders:m.orders,clicks:m.clicks,impressions:m.impressions});
    }
    return {...result,retrievedAt:new Date(now()).toISOString()};
  }
  const call=client?.business?.bind(client) ?? client?.report?.bind(client);
  if (!call) throw Error('全局数据连接未提供广告报表');
  const auth=await call('ad_auth_shops',{});
  const accounts=Array.isArray(auth)?auth:auth.data;
  if (!Array.isArray(accounts)) throw Error('广告账户目录读取失败');
  const profiles=new Set(accounts.filter(a=>String(a.sid)===sid).map(a=>String(a.profile_id)));
  if (!profiles.size) return {...result,notice:'此店铺尚未关联领星广告账户'};
  for (const profile of profiles) {
    if (!/^\d+$/.test(profile)||!Number.isSafeInteger(Number(profile))) throw Error('广告账户标识无效');
    result.rows.push(...await report(call,profile,start,end,keyword));
  }
  return {...result,retrievedAt:new Date(now()).toISOString()};
}
