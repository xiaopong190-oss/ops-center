const scopeFields=['sid','start','end','basis'];
const sameScope=(report,scope)=>report!=null&&scopeFields.every(field=>report[field]===scope[field]);

export function createAdvertisingRefresh(read,publish){
  let revision=0,displayed=null;
  return async function refresh(scope,options){
    const requested=++revision;
    // Leave the last complete report visible only when refreshing its exact scope.
    const previous=sameScope(displayed,scope)&&displayed.retrievedAt?displayed:null;
    displayed=previous;
    publish({data:previous,loading:true,error:''});
    try{
      const report=await read(scope,options);
      if(requested!==revision)return;
      if(!sameScope(report,scope)||!Array.isArray(report.rows)||
        (!report.notice&&!(typeof report.retrievedAt==='string'&&Number.isFinite(Date.parse(report.retrievedAt)))))
        throw Error('广告报表返回的范围或读取时间不一致');
      displayed=report;
      publish({data:report,loading:false,error:''});
    }catch(error){
      if(requested!==revision)return;
      const retryable=error.status==null||error.status===429||error.status>=500;
      displayed=retryable?previous:null;
      publish({data:displayed,loading:false,error:error.message||'广告报表读取失败'});
    }
  };
}
