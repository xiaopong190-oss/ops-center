const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string = {type:'string'};
const number = {type:'number'};
const nil = {type:'null'};
const array = (items,maxItems) => ({type:'array',items,maxItems});
const evidence = object({id:string,fee:{type:'string',enum:['purchase','head','fulfillment','platform','storage','agedStorage','ads','returns','other','refund']},amount:number});

function exactSchema(value,depth=0) {
  if (depth>5) throw Error('Finance attribution shape is too deep');
  if (typeof value==='number' && Number.isFinite(value)) return {type:'number',minimum:value,maximum:value};
  if (typeof value==='string' && value.length<700) return {type:'string',enum:[value]};
  if (Array.isArray(value) && value.length<=3) {
    const alternatives=value.map(entry=>exactSchema(entry,depth+1));
    const items=alternatives.length>1 ? {anyOf:alternatives} : alternatives[0] || string;
    return {...array(items,value.length),minItems:value.length};
  }
  if (value && typeof value==='object' && !Array.isArray(value)) {
    const entries=Object.entries(value);
    if (entries.length<=16 && entries.every(([field])=>/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(field))) {
      return object(Object.fromEntries(entries.map(([field,item])=>[field,exactSchema(item,depth+1)])));
    }
  }
  throw Error('Invalid finance attribution shape');
}

export function financeResponseFormat(input) {
  const required=JSON.parse(input).requiredAttribution;
  if (typeof required?.summary!=='string' || !['source_vouchers','no_baseline'].includes(required.attribution?.basis)) {
    throw Error('Finance attribution facts are required');
  }
  const recommendation=object({
    judgment:string,scope:string,action:string,uncertainty:string,reviewDate:string,
    repairSlot:{type:['integer','null']},requiredUnits:{type:['number','null']},
    metricRefs:array(string,10),
    citedValues:array(object({id:string,value:{anyOf:[number,{type:'string',enum:['待补']},nil]}}),10),
    evidence:{anyOf:[evidence,nil]},additionalEvidence:array(evidence,4),
    expectedEffect:object({metricId:string,baseline:number,predictedMin:number,predictedMax:number,
      assumptions:array(string,4),risks:array(string,4)}),
  });
  return {type:'json_schema',name:'finance_attribution',strict:true,schema:object({
    summary:exactSchema(required.summary),attribution:exactSchema(required.attribution),
    recommendations:array(recommendation,2),
  })};
}
