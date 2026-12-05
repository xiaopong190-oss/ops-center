const detailPath='/erp/sc/routing/storage/shipment/getInboundShipmentListMwsDetail';

function single(value){
  if(Array.isArray(value))return value.length===1?value[0]:null;
  return value && typeof value==='object'?value:null;
}

export function freightUpdate(detail,{sn,sid,id,amount,currency}){
  if(detail?.shipment_sn!==sn || !Array.isArray(detail.items) || !detail.items.length ||
    detail.items.some(item=>String(item.sid)!==sid || item.shipment_id!==id))
    throw Error('发货单含多个货件或关联信息不完整，无法按单票写回');
  if(![-1,0,1,2].includes(Number(detail.status)))throw Error('领星发货单状态不支持写回');
  const order={order_sn:sn};
  for(const field of ['tax_fee_type','logistics_channel_id','expected_arrival_date','etd_date','eta_date','delivery_date','actual_shipment_time']){
    if(detail[field]!=null && detail[field]!=='')order[field]=detail[field];
  }
  const version=String(detail.logistics_list_type);
  if(version==='1'){
    const head=single(detail.head_logistics_list);
    const actual=head?.actual_expenses_list,estimate=head?.estimate_expenses_list;
    const tracks=head?.tracking_list??head?.track_list;
    if(!actual||!estimate||!Array.isArray(tracks)||!Array.isArray(actual.other_fee_arr)||!Array.isArray(estimate.other_fee_arr))
      throw Error('领星未返回完整的轨迹、预估和实际费用，无法完整保留原单');
    if([...actual.other_fee_arr,...estimate.other_fee_arr].some(f=>f.logistics_provider_id && String(f.logistics_provider_id)!=='0'))
      throw Error('发货单含多服务商费用，请在领星按服务商核对');
    if(actual.logistics_fee_currency && actual.logistics_fee_currency!==currency)throw Error('本机和领星实际运费币种不同');
    const {track_list,tracking_list,...rest}=head;
    order.logistics_list_type=1;
    order.head_logistics_list={...rest,tracking_list:tracks,actual_expenses_list:{...actual,logistics_fee:amount,logistics_fee_currency:currency}};
    return {order,remoteAmount:actual.logistics_fee,remoteCurrency:actual.logistics_fee_currency};
  }
  const lines=detail.logistics??detail.logistics_list;
  if(version!=='0'||!Array.isArray(lines)||lines.length!==1)throw Error('领星物流版本或费用行不唯一，无法确定写回目标');
  const row=lines[0];
  if(!Object.hasOwn(row,'transportation_cost'))throw Error('领星未返回原实际物流费');
  if(row.transportation_currency && row.transportation_currency!==currency)throw Error('本机和领星实际运费币种不同');
  order.logistics_list_type=0;
  order.logistics_list=[{...row,transportation_cost:amount,transportation_currency:currency}];
  return {order,remoteAmount:row.transportation_cost,remoteCurrency:row.transportation_currency};
}

export function freightWriter(store,providers){
  const busy=new Set();
  return async ({sid,id,version,amount,currency,sn})=>{
    const current=()=>{
      const {items}=store.listShipments({sid,search:id,limit:-1});
      const row=items.find(r=>r.fbaShipmentId===id && r.sid===sid);
      const orders=new Set(row?.legs.map(l=>l.shipmentSn).filter(x=>x && x!==id));
      const exp=row?.expense;
      if(!exp||orders.size!==1||!orders.has(sn)||!/^SP/i.test(sn)||exp.version!==version||exp.freight!==amount||
         exp.currency!==currency||!(exp.directFreight!=null || (exp.unitPrice!=null && exp.weight!=null)))
        throw Error('货件或费用已变化，请刷新并先保存单票实际运费');
    };
    current();
    if(busy.has(sn))throw Error('本发货单正在写回');
    busy.add(sn);
    try{
      const client=providers.freightApi();
      const read=async()=>freightUpdate((await client.read(detailPath,{shipment_sn:sn})).data,{sn,sid,id,amount,currency});
      const matches=r=>r.remoteAmount!=null && r.remoteAmount!=='' && Number(r.remoteAmount)===Number(amount) && r.remoteCurrency===currency;
      const before=await read();
      current();
      if(!matches(before)){
        await client.writeFreight(before.order);
        if(!matches(await read()))throw Error('已提交，领星回读金额未确认，请核对原单');
      }
      return {sn,amount,currency,verified:true};
    }finally{busy.delete(sn);}
  };
}
