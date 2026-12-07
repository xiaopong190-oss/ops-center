import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';

const timeoutMs=60_000;
const maxRetryWaitMs=30_000;
const retryableHttp=new Set([408,429,500,502,503,504,529]);
const quotaCodes=new Set(['insufficient_quota','billing_hard_limit_reached']);
const timeoutCodes=new Set(['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT']);
const networkCodes=new Set(['ECONNRESET','ECONNREFUSED','ENETDOWN','ENETUNREACH','EHOSTUNREACH','EPIPE','EAI_AGAIN','UND_ERR_SOCKET']);
const certificateCodes=new Set(['ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED','SELF_SIGNED_CERT_IN_CHAIN']);
const descriptions={
  timeout:'模型请求超时',network:'到 OpenAI 的网络连接暂时中断',rate_limit:'OpenAI 暂时限流',
  unavailable:'OpenAI 服务暂时不可用',quota:'OpenAI API 额度不足，请检查账单或额度',
  credentials:'OpenAI 模型认证失败，请检查密钥配置',permission:'OpenAI 模型访问被拒绝，请检查权限',
  model_missing:'OpenAI 模型不可用，请检查模型 ID 和访问权限',bad_request:'OpenAI 拒绝了请求参数',
  dns:'无法解析 OpenAI 服务地址',tls:'OpenAI TLS 证书校验失败',
  invalid_response:'OpenAI 返回了无法读取的响应',incomplete:'模型未返回完整文本',
  request_failed:'OpenAI 模型请求失败，请检查连接和服务配置'
};

export class ModelRequestError extends Error{
  constructor(code,{httpStatus,networkCode,upstreamRequestId,retryAfterMs}={}){
    const http=httpStatus?'（HTTP '+httpStatus+'）':'';
    const wait=retryAfterMs>maxRetryWaitMs?'，请至少等待 '+Math.ceil(retryAfterMs/1000)+' 秒后再试':'';
    super(descriptions[code]+http+wait);
    Object.assign(this,{code,httpStatus,networkCode,upstreamRequestId,retryAfterMs});
  }
}

function retryAfter(headers){
  const seconds=headers.get('retry-after');
  const milliseconds=headers.get('retry-after-ms');
  const fromSeconds=seconds&&/^\d+(?:\.\d+)?$/.test(seconds)?Number(seconds)*1000:Date.parse(seconds)-Date.now();
  const fromMilliseconds=milliseconds&&/^\d+(?:\.\d+)?$/.test(milliseconds)?Number(milliseconds):NaN;
  return Math.max(0,...[fromSeconds,fromMilliseconds].filter(Number.isFinite));
}

async function httpFailure(response){
  const httpStatus=response.status;
  const ref=response.headers.get('x-request-id');
  const details={httpStatus,retryAfterMs:retryAfter(response.headers),
    upstreamRequestId:/^req_[A-Za-z0-9_-]{1,96}$/.test(ref??'')?ref:undefined};
  if(httpStatus===429){
    const payload=await response.json().catch(()=>null);
    const quota=[payload?.error?.code,payload?.error?.type].some(code=>quotaCodes.has(code));
    return new ModelRequestError(quota?'quota':'rate_limit',details);
  }
  await response.body?.cancel().catch(()=>{});
  const known={400:'bad_request',401:'credentials',403:'permission',404:'model_missing',408:'timeout',504:'timeout'};
  return new ModelRequestError(known[httpStatus]||(retryableHttp.has(httpStatus)?'unavailable':'request_failed'),details);
}

function transportFailure(error,deadline){
  const code=error?.cause?.code??error?.code;
  if(deadline.aborted||error?.name==='TimeoutError'||timeoutCodes.has(code))
    return new ModelRequestError('timeout',{networkCode:timeoutCodes.has(code)?code:undefined});
  if(networkCodes.has(code)||(!code&&error instanceof TypeError&&error.message==='fetch failed'))
    return new ModelRequestError('network',{networkCode:networkCodes.has(code)?code:undefined});
  if(code==='ENOTFOUND')return new ModelRequestError('dns',{networkCode:code});
  if(certificateCodes.has(code))return new ModelRequestError('tls',{networkCode:code});
  return new ModelRequestError(error instanceof SyntaxError?'invalid_response':'request_failed');
}

export async function openaiRequest(fetchImpl,key,path,options,{signal,onProgress,maxAttempts=1}={}){
  for(let attempt=1;attempt<=maxAttempts;attempt++){
    signal?.throwIfAborted();
    onProgress?.({type:'attempt',attempt,maxAttempts});
    const deadline=AbortSignal.timeout(timeoutMs);
    const combinedSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    let failure;
    try{
      const response=await fetchImpl('https://api.openai.com/v1/'+path,{...options,redirect:'error',signal:combinedSignal,
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'}});
      if(!response.ok)throw await httpFailure(response);
      return await response.json();
    }catch(error){
      signal?.throwIfAborted();
      failure=error instanceof ModelRequestError?error:transportFailure(error,deadline);
    }
    const temporary=['timeout','network','rate_limit','unavailable'].includes(failure.code);
    if(!temporary||attempt===maxAttempts||failure.retryAfterMs>maxRetryWaitMs)throw failure;
    const delayMs=Math.max(failure.retryAfterMs||0,1000*2**(attempt-1)+Math.round(Math.random()*250));
    onProgress?.({type:'retry',attempt,maxAttempts,delayMs,failure});
    await pause(delayMs,undefined,{signal});
  }
}

export async function sendModelResponse(res,send,generate,stream){
  const requestId=randomUUID(),controller=new AbortController();
  let attempts=1;
  res.once('close',()=>controller.abort());
  const write=event=>res.write(JSON.stringify({...event,requestId})+'\n');
  const log=(event,failure,attempt,delayMs)=>console.warn(JSON.stringify({event,time:new Date().toISOString(),requestId,attempt,delayMs,
    code:failure.code,httpStatus:failure.httpStatus,networkCode:failure.networkCode,upstreamRequestId:failure.upstreamRequestId}));
  if(stream)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
  try{
    const result=await generate({signal:controller.signal,onProgress({type,attempt,maxAttempts,delayMs,failure}){
      if(controller.signal.aborted)return;
      attempts=attempt;
      if(failure)log('model_retry',failure,attempt,delayMs);
      if(stream)write({type,attempt,maxAttempts,delayMs,error:failure?.message,code:failure?.code});
    }});
    if(controller.signal.aborted)return;
    if(stream){write({type:'complete',attempts,...result});res.end();}
    else send(200,result);
  }catch(error){
    if(controller.signal.aborted)return;
    const failure=error instanceof ModelRequestError?error:new ModelRequestError('request_failed');
    log('model_failed',failure,attempts);
    const details={error:failure.message,code:failure.code,attempts,requestId};
    if(stream){write({type:'error',...details});res.end();}
    else send(502,details);
  }
}
