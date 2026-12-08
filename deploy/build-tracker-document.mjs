import fs from 'node:fs';
export function buildTrackerDocument(root) {
  let html = fs.readFileSync(new URL('modules/new-product-tracker/index.html',root),'utf8');
  // Imported document IDs are data too; escape them inside HTML attributes.
  html = html.replace(/\$\{(s?fid\([^}]*\))\}/g,'${esc($1)}');
  const inline=path=>fs.readFileSync(new URL(path,root),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export function','function');
  const adapter=inline('src/tracker-input-validation.js')+'\n'+inline('src/tracker-cloud-adapter.js')+'\n'+inline('src/tracker-drafts.js');
  const runtime = fs.readFileSync(new URL('src/tracker-runtime.js',root),'utf8');
  const begin = html.indexOf('function localDb(){');
  // Replace only the local storage adapter. Bootstrap still calls the helpers that follow it.
  const end = html.indexOf('\nasync function sharedTrackerDb(){',begin);
  if (begin < 0 || end < 0) throw Error('Tracker storage hooks changed');
  html = html.slice(0,begin) + adapter + '\n' + runtime + '\n' + html.slice(end);
  html = html.replace("db=localDb();state.me={id:'local',isOwner:true};state.names.local='本机';",'db=localDb();state.me=null;');
  html = html.replace("db._load(o);toast('已导入 '+Object.keys(o).length+' 条记录');",'db._load(o).catch(e=>toast(e.message));');
  html = html.replace("function writeErr(e){const c=e&&e.code;", "function writeErr(e){if(e?.message){toast(e.message);return;}const c=e&&e.code;");
  html = html.replaceAll('本地模式','共享模式').replaceAll('导入数据','合并导入数据');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>'+html+'</body></html>';
}
