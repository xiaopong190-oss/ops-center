import {scoped,totals,ratio} from './advertising-metrics.mjs';
import {matureThrough} from './advertising-alert-rules.mjs';
import {value,bidPlan,economics,firstExperiment} from './advertising-bid-plan.mjs';

export const stages={unknown:'待判断',launch:'新品验证',growth:'增长期',stable:'成熟期',clearance:'清库存'};
export const stocks={unknown:'未核实',low:'库存紧张',normal:'库存充足',high:'库存积压'};

// Product reports have no keyword dimension. Never join their rows to a keyword.
export function campaignProducts({scope,filters,currency},report){
  if(!filters.campaign||report?.basis!=='product'||!['sid','start','end'].every(k=>scope[k]===report[k])
    ||!currency||report.currency!==currency||!Array.isArray(report.rows)||!Number.isFinite(Date.parse(report.retrievedAt))
    ||report.sync?.stale||report.sync?.pending||report.sync?.error)
    throw Error('商品报表未同步或范围不匹配，请重新读取。');
  const campaign=scoped(report.rows,{campaign:filters.campaign});
  const rows=scoped(campaign,{group:filters.group});
  const products=new Map();
  let incomplete=false;
  for(const row of rows){
    if(!/^[A-Z0-9]{10}$/.test(row.asin||'')){incomplete=true;continue;}
    const sku=row.sku||'',key=JSON.stringify([row.asin,sku]);
    if(!products.has(key))products.set(key,{key,asin:row.asin,sku,rows:[]});
    products.get(key).rows.push(row);
  }
  const items=[...products.values()].map(p=>({...p,metrics:totals(p.rows)}))
    .sort((a,b)=>(b.metrics.spend??-1)-(a.metrics.spend??-1));
  return {items,mixed:incomplete||items.length>1,partial:campaign.length!==rows.length||Boolean(filters.keyword),
    retrievedAt:report.retrievedAt};
}

// Signed amounts follow the local order ledger. Offer a reference only for complete lines.
export function orderEstimate({source,scope,currency},product){
  if(!product?.sku||!source?.syncedAt||source.syncError||source.error||!source.from||!source.to||
    source.from>scope.start||source.to<scope.end||!Array.isArray(source.rows))return null;
  const rows=source.rows.filter(r=>String(r.sid)===scope.sid&&r.asin===product.asin&&r.sku===product.sku&&
    String(r.date).slice(0,10)>=scope.start&&String(r.date).slice(0,10)<=scope.end&&
    !['cancelled','canceled','void','invalid','pending_payment','failed'].includes(String(r.status).toLowerCase()));
  let sales=0,cost=0;
  for(const r of rows){
    const expenses=[r.purchase,r.firstLeg,r.commission,r.fba];
    if(r.orderCurrency!==currency||!(value(r.sales)>0)||value(r.refundTotal)!==0||
      expenses.some(n=>n==null||String(n).trim()===''||!Number.isFinite(Number(n))||Number(n)>0))return null;
    sales+=Number(r.sales);
    for(const n of expenses)cost-=Number(n);
  }
  return sales>cost&&cost>0?{margin:Math.floor((sales-cost)*10000/sales)/100,count:rows.length}:null;
}

export function costLine(draft){
  const present=k=>draft[k]!=null&&String(draft[k]).trim()!=='';
  const margin=value(draft.margin),keep=value(draft.keep),manual=value(draft.target);
  const breakeven=margin>0&&margin<=100&&Number.isFinite(100/margin)?100/margin:null;
  let error='';
  if(present('margin')&&!breakeven)error='广告前贡献率需大于 0 且不超过 100%。';
  else if(present('keep')&&(!breakeven||keep===null||keep>=margin||!Number.isFinite(100/(margin-keep))))error='保留利润率需非负且低于广告前贡献率。';
  else if(present('target')&&!(manual>0))error='自定 ROAS 需大于 0。';
  const reference=breakeven&&!error?100/(margin-(keep??0)):null;
  const target=error?null:manual??reference;
  const label=error?'输入待核对':manual?'自定 ROAS':!reference?'未设目标':keep?'按保留利润推算':'保本试算';
  return {breakeven,reference,target,label,error};
}

const enough=m=>economics(m,1).ready;
const zero=m=>m.orders===0&&m.sales===0&&m.spend>0&&m.clicks>=20;
const sample=m=>zero(m)?'有点击但零单':enough(m)?'达到试算门槛':'样本不足或指标缺失';
const rounded=n=>Number.isFinite(n)?Number(n.toFixed(2)):null;
const rates=m=>({样本:sample(m),ROAS:rounded(ratio(m.sales,m.spend)),转化率百分比:rounded(ratio(m.orders,m.clicks,100))});

export function matureRange(scope,cutoff){
  if(scope.end<=cutoff)return null;
  const duration=Date.parse(scope.end)-Date.parse(scope.start);
  return {start:new Date(Date.parse(cutoff)-duration).toISOString().slice(0,10),end:cutoff};
}

export function decisionPlan(context,products,product,draft,digits){
  const {scope,filters,metrics,blocked,retrievedAt}=context;
  const cost=costLine(draft);
  const cutoff=matureThrough(Math.min(Date.parse(retrievedAt),Date.parse(products.retrievedAt)));
  const recent=scope.end>cutoff;
  const mixed=products.mixed;
  const facts=product.metrics;
  const baseline=scope.basis==='product'?facts:metrics;
  const plan=bidPlan(baseline,{...draft,target:cost.target},blocked,digits);
  const {base,baseNext,target,summary,rows}=plan;
  const stock=Object.hasOwn(stocks,draft.stock)?draft.stock:'unknown';
  const stage=Object.hasOwn(stages,draft.stage)?draft.stage:'unknown';
  const productRoas=ratio(facts.sales,facts.spend);
  const floor=Math.max(cost.breakeven||0,target||0);
  const singleBid=Boolean(filters.keyword||filters.group&&scope.basis==='product');
  const reasons={},steps={};
  const reason=(key,detail)=>{reasons[key]=detail;};
  const step=(key,title,verify)=>{steps[key]={title,verify};};
  reason('product','商品报表'+sample(facts)+(productRoas==null?'':'，ROAS '+rounded(productRoas))+'。');
  if(scope.basis==='keyword')reason('scope','关键词报表'+sample(metrics)+'，独立于商品归因。');
  if(stage!=='unknown')reason('stage','经营阶段为'+stages[stage]+'。');
  if(stock!=='unknown')reason('stock',stocks[stock]+'。');
  if(mixed)reason('mixed','范围含多款商品或未识别行，无法将共同出价归给单款商品。');
  if(products.partial)reason('partial','当前仅选中部分投放对象，活动级加价需在完整活动范围验证。');
  if(recent)reason('recent','期间含归因观察日，建议先复核截至 '+cutoff+' 的数据。');
  if(!cost.breakeven)reason('margin','缺少商品成本依据，无法判断广告是否保本。');
  else if(productRoas!=null)reason('margin','商品 ROAS '+(productRoas<cost.breakeven?'低于':'达到')+'保本参考线。');
  if(target&&summary.roas!=null&&!mixed)reason('target','当前口径 ROAS '+(summary.roas<target?'低于':'达到')+'试算线。');
  if(target&&target<cost.breakeven)reason('loss','自定目标低于商品保本线，暂停上调。');
  if(cost.error)reason('invalid',cost.error);
  const canTest=!blocked&&!mixed&&!recent&&enough(facts)&&summary.ready;
  const canRaise=canTest&&stock!=='low'&&productRoas>=floor&&summary.roas>=floor&&!reasons.loss;
  const tests=[];
  const consider=(id,label,before,after,roas)=>{
    if(!canTest||after===null||after>before&&(!canRaise||roas<floor))return;
    const up=after>before;
    tests.push({id,label,before,after,roas,up});
    step(id,(up?'小幅提高':'小幅下调')+label,'只改这一项，其他设置不变。对比等长成熟周期的订单、ROAS 和每单成本。回报下降且订单未增加时撤回。');
    reason(id,label+(id==='base'?'报表':'手填分项')+' ROAS '+rounded(roas)+'，静态出价'+(up?'低于':'高于')+'试算 CPC。');
  };
  if(singleBid)consider('base',filters.keyword?'关键词基础出价':'广告组默认出价',base,baseNext,summary.roas);
  for(const r of rows){
    if(!products.partial)consider(r.id,r.label,r.id==='video'?r.current:r.uplift,r.next,r.roas);
    if((r.next!==null&&!tests.some(t=>t.id===r.id))||r.action==='先降基础价'){
      r.action=r.action==='先降基础价'?'核对基础价':'暂缓调整';
      r.next=null;
    }
  }
  plan.first=firstExperiment(rows);
  if(!tests.some(t=>t.id==='base'))plan.baseNext=null;

  if(mixed)step('split','先拆分商品','在同一广告组核实商品对应关系，单独投放后再评估竞价。');
  if(recent)step('wait','先核对成熟期','将结束日期调到归因观察日之前，按相同天数复查。');
  if(stock==='low')step('stock','先保库存','先核对可售天数与补货到仓日，库存恢复前暂缓扩量。');
  if(!cost.breakeven||!target||cost.error||reasons.loss)
    step('cost','先核对商品利润空间','补齐采购、履约、平台费和退款等成本，核对可用于广告的贡献率与保留利润。');
  if(zero(facts)||zero(baseline)||productRoas!=null&&productRoas<floor||!mixed&&summary.roas!=null&&summary.roas<floor)
    step('traffic','先排查低效流量','在成熟周期核对搜索词相关性、点击成本和商品页转化，再决定是否控价。');
  if(!mixed&&enough(facts)&&enough(baseline)&&!recent&&stock!=='low'&&(!floor||productRoas>=floor&&summary.roas>=floor))
    step('compare',stage==='launch'?'先验证新品转化':stage==='clearance'?'先验证去库存效率':'先比较分项回报',
      '补齐同一商品、同一周期的分项报表，找出能带来更多订单且成本可控的一项，再做单变量试验。');
  step('observe','维持出价，继续观察','按同店、同商品和相同天数复查点击、订单与 ROAS，样本不足时延长观察。');
  return {plan,cost,steps,reasons,tests,recent,cutoff,singleBid,mixed,
    signals:{经营阶段:stages[stage],库存:stocks[stock],商品报表:rates(facts),
      ...(scope.basis==='keyword'?{关键词报表:rates(metrics)}:{}),
      保本ROAS:rounded(cost.breakeven),试算ROAS:rounded(target),试算依据:cost.label,
      分项试算:rows.filter(r=>enough(r.sample)||zero(r.sample)).map(r=>({项目:r.label,...rates(r.sample)}))}};
}

export function bidPrompt({signals,reasons,steps}){
  // Explicit allowlist. No names, IDs, raw orders, counts, bids or money.
  const evidence={...reasons};
  if(evidence.recent)evidence.recent='期间含归因观察日。';
  const choices=Object.fromEntries(Object.entries(steps).map(([k,v])=>[k,v.title]));
  return [
    '你是广告竞价分析师。结合这款商品的转化、回报、库存和经营阶段，选当前最值得先做的一步。库存紧张、混投、归因未成熟和零单风险优先。目标可为空，保本线只是成本参照。缺成本不能断言盈利。',
    '商品和关键词报表独立，不相加。分项是手填试算，可能重叠。只在证据充分时选择单项试验。不要推断最优解。',
    '只输出 JSON {"step":"候选步骤的键","reasons":["依据的键"]}。选一至三条最相关的不同依据。若选择试验，依据必须包含与该步骤同名的键。禁止新增键、数字或自由文本。',
    JSON.stringify({指标:signals,依据:evidence,候选步骤:choices})
  ].join('\n');
}

export function readBidDecision(text,{steps,reasons,tests}){
  let data;
  try{data=JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''));}catch{}
  const ids=data?.reasons,test=tests.find(t=>t.id===data?.step);
  if(typeof data?.step!=='string'||!Object.hasOwn(steps,data.step)||Object.keys(data).length!==2||
    !Array.isArray(ids)||ids.length<1||ids.length>3||new Set(ids).size!==ids.length||
    !ids.every(id=>typeof id==='string'&&Object.hasOwn(reasons,id))||test&&!ids.includes(test.id))
    throw Error('AI 返回的步骤或依据不在当前范围，请重新判断。');
  return {...steps[data.step],test,evidence:ids.map(key=>reasons[key])};
}
