import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {service} from '../shared/server.mjs';
import {openLogisticsStore} from './store.mjs';
import {mapLingxingShipment} from './domain.mjs';

test('Tab 同步后，反复打开大屏、读取概览和刷新工作区均复用同一版物流数据',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'logistics-display-'));
  let configured=false, reads=0;
  const client={async read(){reads++;return {code:0,data:[]};}};
  const providers={source:client,describe:()=>({selected:'api',providers:[{id:'api',configured}]})};
  const day=new Date().toISOString().slice(0,10);
  const seed=openLogisticsStore(directory,'logistics-live.db');
  try {
    seed.upsertShipmentsPage([mapLingxingShipment({sid:1,shipment_id:'FBA1',create_date:day},null,{sid:'1'})]);
    seed.db.prepare('INSERT INTO inbound_defect_transactions VALUES (?,?,?,?,?,?,?,?)')
      .run('1','row1','bill1','FBA1','shop',day,'USD','-1.00');
  } finally {seed.close();}
  const server=service({directory,providers,loadModel:async()=>({shops:[],rows:[],products:[],from:day,to:day,reportCoverage:{issues:{}}})});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const base='http://127.0.0.1:'+server.address().port;
    const request=async(path,post=false)=>{
      const response=await fetch(base+path,post?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{});
      assert.equal(response.status,200,path);
      return response;
    };
    configured=true;
    await request('/api/logistics/sync',true);
    assert.equal(reads,1);
    const tab=await (await request('/api/logistics/overview')).json();
    assert.ok(tab.lastSuccessfulSyncAt);
    assert.equal(tab.shipmentCount,1);
    assert.equal(tab.defectRecordCount,1);
    for(let i=0;i<2;i++){
      await request('/api/workspace/sync',true);
      await request('/system/board');
      const {logistics}=await (await request('/api/workspace')).json();
      for(const field of Object.keys(logistics))assert.equal(logistics[field],tab[field],field);
      assert.equal(reads,1);
    }
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});
