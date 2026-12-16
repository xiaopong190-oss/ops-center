import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
import {service} from './shared/server.mjs';
import {entityKey,totals} from './advertising-metrics.mjs';
import {bidPrompt,campaignProducts,decisionPlan,readBidDecision} from './advertising-bid-decision.mjs';
import {generateModelReview} from './advertising-review-model.mjs';

test('通用服务保留店铺币种，从同源商品报表到模型流式判断只使用脱敏摘要',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'bid-review-'));
  const client={
    read:async path=>path.endsWith('/seller/lists')?{data:[{sid:11,name:'private shop',currency_code:'gbp'}]}:{data:[],total:0},
    business:async tool=>{
      if(tool==='ad_auth_shops')return [{sid:11,profile_id:55}];
      assert.equal(tool,'ad_campaign_product_report');
      return {recordsFiltered:1,data:[{profile_id:55,campaign_id:66,ad_group_id:77,ad_id:88,
        asin:'B0EXAMPLE1',sku:'private SKU',spends:100,sales:600,orders:10,clicks:100}]};
    }
  };
  let prompt;
  const providers={source:client,describe:()=>({providers:[{id:'llm',configured:true}]}),
    generate:async(input,research,format,{onProgress})=>{
      prompt=input;
      onProgress({type:'attempt',attempt:1,maxAttempts:1});
      return {model:'fixture',text:JSON.stringify({step:'cost',reasons:['product','margin']})};
    }};
  const server=service({client,providers,directory,enableAdvertisingOutbox:false});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{force:true,recursive:true});
  });
  const origin='http://127.0.0.1:'+server.address().port;
  const scope={sid:'11',basis:'product',start:'2026-10-01',end:'2026-10-30'};
  for(const file of ['advertising-bid-ui.mjs','advertising-bid-plan.mjs','advertising-bid-decision.mjs'])
    assert.equal((await fetch(origin+'/system/'+file)).status,200);
  const report=await (await fetch(origin+'/api/advertising/report?'+new URLSearchParams(scope))).json();
  assert.equal(report.currency,'GBP');
  const context={scope,filters:{campaign:entityKey(report.rows[0],'campaign')},metrics:totals(report.rows),
    retrievedAt:report.retrievedAt,currency:report.currency};
  const products=campaignProducts(context,report);
  const decision=decisionPlan(context,products,products.items[0],{},2);
  const response=await generateModelReview(bidPrompt(decision),{fetchImpl:(path,opts)=>fetch(origin+path,opts)});
  assert.equal(response.model,'fixture');
  assert.equal(readBidDecision(response.text,decision).title,'先核对商品利润空间');
  assert.doesNotMatch(prompt,/private|B0EXAMPLE1|spends|profile_id|campaign_id/);
});
