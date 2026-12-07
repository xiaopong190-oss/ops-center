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
