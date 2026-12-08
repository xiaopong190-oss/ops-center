const streamType='application/x-ndjson';

function reviewError(details){
  return Object.assign(Error(details?.error||'模型未返回复盘文本'),{
    attempts:details?.attempts,requestId:details?.requestId
  });
}

export async function generateModelReview(input,{signal,onProgress,fetchImpl=fetch}={}){
  const response=await fetchImpl('/api/llm/responses',{method:'POST',signal,
    headers:{'Content-Type':'application/json',Accept:streamType},body:JSON.stringify({input})});
  if(!response.ok||!response.headers.get('content-type')?.startsWith(streamType)){
    const body=await response.json().catch(()=>null);
    if(!response.ok||!body?.text)throw reviewError(body);
    return body;
  }
  let pending='';
  for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
    const lines=(pending+chunk).split('\n');
    pending=lines.pop();
    for(const line of lines){
      if(!line)continue;
      const message=JSON.parse(line);
      if(message.type==='complete'&&message.text)return message;
      if(message.type==='error')throw reviewError(message);
      if(message.type==='attempt'||message.type==='retry')onProgress?.(message);
    }
  }
  throw Error('模型连接在收到完整复盘前中断');
}

export function modelReviewProgress(event,lastFailure){
  if(event.type==='retry')return event.error+' · '+Math.ceil(event.delayMs/1000)+' 秒后自动重试（第 '+(event.attempt+1)+' / '+event.maxAttempts+' 次）';
  return '正在请求全局模型（第 '+event.attempt+' / '+event.maxAttempts+' 次）'+(lastFailure?' · 上次失败：'+lastFailure:'');
}

const steps={
  terms:{title:'核查客户搜索词',action:'查看有花费的实际搜索词，核对商品相关性。符合成熟零单条件且不相关时，可预览精准否定。',
    verification:'核对归因成熟日的搜索词点击、花费和订单。任何否定先核对词条、匹配方式和广告组。'},
  hours:{title:'核查投放时段',action:'对照站点时区的花费和归因订单，找出连续多个成熟日高花费、低订单的时段。',
    verification:'比较相同星期、相同时段的归因订单和每单花费，并核对该时段的预算是否提前耗尽。'},
  history:{title:'核对当前设置与变更历史',action:'回读当前值和近两周的操作记录，核对异常是否在一次设置变更后出现。需要调整时，先预览一个字段。',
    verification:'按同一对象、币种和归因口径比较变更前后成熟周期的花费、订单、ACOS 和 ROAS。'},
  alerts:{title:'查看预警中心',action:'先处理当前报表范围最优先、花费影响最大的对象，进入其活动、广告组或搜索词证据。',
    verification:'在同一报表范围复核触发阈值，并定位到具体活动和广告组。'},
  observe:{title:'继续观察',action:'保留当前设置，记录当前周期指标，等待更多归因成熟的数据。',
    verification:'使用相同范围核对归因订单、ACOS 与 ROAS。配置经营目标后再判断是否达标。'}
};

export function reviewSteps(level,canInspect,limited=false){
  const keys=limited?['observe']:level==='keyword'&&canInspect?['terms','hours','observe']:
    ['campaign','group'].includes(level)&&canInspect?['history','alerts','observe']:['alerts','observe'];
  return Object.fromEntries(keys.map(key=>[key,steps[key]]));
}

export function readModelDiagnosis(body,options){
  let result;
  try{result=JSON.parse(body.text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));}catch{}
  if(!Object.hasOwn(options,result?.step)||typeof result.reason!=='string'||!result.reason.trim()||result.reason.length>280)
    throw reviewError({...body,error:'模型没有返回可核对的处置步骤和依据，请重新生成'});
  const reason=result.reason.trim();
  return {step:result.step,reason:/[0-9０-９%％$]|百分之/.test(reason)?'':reason,...options[result.step]};
}
