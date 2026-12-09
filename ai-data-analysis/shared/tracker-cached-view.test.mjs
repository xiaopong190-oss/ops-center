import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('new ASIN shows only its saved shop data, leaves missing costs unknown, and keeps source timestamps',()=>{
  const html=readFileSync(new URL('../../modules/new-product-tracker/index.html',import.meta.url),'utf8');
  const code=html.slice(html.indexOf('function cachedProductPanel('),html.indexOf('function sourcePanel('));
  const link={sid:'1',asin:'B000000001',sku:'local',name:'manual'};
  const rows=[{...link,sku:'actual',orderId:'saved',sales:12,profit:null,date:'2026-12-01'},{...link,sid:'2',sales:999}];
  const before=JSON.stringify(rows);
  const scope={window:{trackerProductRows:()=>rows,systemData:{orderSyncedAt:'2026-12-01T00:00:00Z',products:[]}},reportTime:stamp=>stamp,esc:value=>String(value).replaceAll('<','&lt;')};
  vm.createContext(scope);vm.runInContext(code,scope);
  const output=scope.cachedProductPanel(link);
  assert.match(output,/12\.00/);assert.match(output,/待核/);assert.doesNotMatch(output,/999/);assert.match(output,/2026-12-01T00:00:00Z/);assert.equal(JSON.stringify(rows),before);
});
