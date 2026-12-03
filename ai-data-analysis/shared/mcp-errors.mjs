export function missingCapability(){
  return Object.assign(new Error('领星 MCP 未提供此只读能力'),{code:'MCP_UNSUPPORTED'});
}

export function quotaExceeded(value){
  const code=value?.status ?? value?.statusCode ?? value?.code;
  const message=[code,value?.message,value?.msg,value?.error?.message].join(' ');
  return Number(code)===429 || /\b429\b|quota[_ ](?:exceeded|exhausted)|insufficient[_ ]quota|rate[_ ]limit|too many requests|额度.{0,5}(?:用尽|耗尽|不足|已用完)|配额.{0,5}(?:耗尽|不足|超限)|限流|调用次数.{0,5}(?:上限|用尽|超限)/i.test(message);
}

export function mcpFailure(value,message){
  return quotaExceeded(value)?Object.assign(new Error('领星 MCP 额度或频率受限'),{code:'MCP_QUOTA'}):new Error(message);
}
