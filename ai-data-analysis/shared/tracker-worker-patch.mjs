import {gzipSync} from 'node:zlib';
// Patch the existing private publication without replacing login, other assets or data bindings.
export function patchTrackerWorker(source,{boardHtml,cloudSource}){
  const replace=(before,after)=>{if(source.split(before).length!==2)throw Error('线上运行代码已变化，请重新核对后发布');source=source.replace(before,after);};
  const board=source.match(/"board":((?:"[A-Za-z0-9+/=]+"\s*\+\s*)*"[A-Za-z0-9+/=]+")/);
  if(!board)throw Error('缺少新品跟踪页面资源');
  replace(board[0],'"board":"'+gzipSync(Buffer.from(boardHtml)).toString('base64')+'"');
  replace("  const nonce=crypto.randomUUID();\n  const boot=","  if(file==='board')data={...data,trackerImports:[],trackerScoped:true,trackerShared:true};\n  const nonce=crypto.randomUUID();\n  const boot=");
  replace("'<script nonce=\"'+nonce+'\">window.publishedSnapshotReadonly=true;window.systemActor={role:\"admin\",restricted:true};'+","'<script nonce=\"'+nonce+'\">'+(file==='board'?'window.publishedSnapshotReadonly=false;window.trackerCloudOperations=true;window.systemActor={role:\"admin\",restricted:false};':'window.publishedSnapshotReadonly=true;window.systemActor={role:\"admin\",restricted:true};')+");
  replace('    const allowed=await authorized(request,env,ctx);',`    const allowed=await authorized(request,env,ctx);
    if(['/api/tracker/documents','/api/tracker/product'].includes(url.pathname)){
      if(!allowed)return message(403,'请使用获准的管理员账号登录');
      try{
        const current=await env.SNAPSHOT_DB.prepare('SELECT id FROM ai_view_current WHERE slot=1').first();
        const [base,tracker]=await Promise.all(['base','tracker'].map(name=>getPublishedDetail(env.SNAPSHOT_DB,current.id,name)));
        return await cloudTrackerRoute(request,env.SNAPSHOT_DB,{base,tracker});
      }catch{return message(503,'运营记录暂时无法读取或保存，请保留填写内容后重试');}
    }`);
  return cloudSource.replaceAll('export ','')+'\n'+source;
}
