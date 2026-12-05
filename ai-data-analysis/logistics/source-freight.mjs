import {retentionWindow} from './retention.mjs';
import {parseCurrencyToMinor} from './decimal.mjs';

export async function collectSourceFreight(client,store,now=Date.now()){
  const window=retentionWindow(now),lines=new Map();
  let offset=0,expected;
  do{
    const page=await client.report('fba_head_freight_allocation_list',{
      cost_source:'actual',code:'CNY',search_date_type:'shipment_time',
      start_date:window.start,end_date:window.end,offset,length:100
    });
    const total=Number(page.total);
    if(page.total==null||!Number.isSafeInteger(total)||total<0||!Array.isArray(page.list)||
       (expected!=null&&total!==expected)||(!page.list.length&&offset<total))throw Error('领星实际头程分页不完整');
    expected=total;
    for(const r of page.list){
      if(!r.id||lines.has(String(r.id)))throw Error('头程分摊行标识缺失或重复');
      lines.set(String(r.id),r);
    }
    offset+=page.list.length;
  }while(offset<expected);
  if(lines.size!==expected)throw Error('头程分摊数量不一致');
  store.transaction(()=>{
    store.db.exec('DELETE FROM source_freight_lines');
    const insert=store.db.prepare('INSERT INTO source_freight_lines SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shipments WHERE sid=? AND fba_shipment_id=? AND created_day BETWEEN ? AND ?)');
    for(const [id,r] of lines){
      if(!r.sid||!r.shipment_id||r.cost_source!=='实际费用'||r.logistics_cost_source!=='实际费用')continue;
      const minor=parseCurrencyToMinor(r.calculate_transportation_cost,'CNY',{allowNegative:true});
      insert.run(id,String(r.sid),r.shipment_id,r.shipment_sn||'',minor.toString(),r.shipment_time,String(r.sid),r.shipment_id,window.start,window.end);
    }
    store.saveCursor('all','source-freight',{lastOffset:offset,completed:true});
  });
}
