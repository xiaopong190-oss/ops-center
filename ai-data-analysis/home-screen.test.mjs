import test from 'node:test';
import assert from 'node:assert/strict';
import {siteOrders} from './home-screen.js';

test('大屏按站点汇总，按店铺和订单号去重，筛选保留零订单站点',()=>{
  const data={shops:[{sid:1,site:'US'},{sid:2,site:'US'},{sid:3,site:'JP'}],
    rows:[{sid:1,orderId:'A'},{sid:1,orderId:'A'},{sid:2,orderId:'A'},{sid:1,orderId:null}]};
  assert.deepEqual(siteOrders(data,'all'),[{site:'US',count:2},{site:'JP',count:0}]);
  assert.deepEqual(siteOrders(data,'3'),[{site:'JP',count:0}]);
});
