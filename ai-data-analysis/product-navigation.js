import {productDrillUrl,productKeys,productRoutes,productUrl} from './product-scope.mjs';

const page = location.pathname.split('/').at(-1) || 'home.html';
const focus = window.productFocus;
const menu = document.querySelector('#global-panel');
const mount = document.querySelector('[data-product-navigation]');
const notes = {
  'home.html':'下方经营概览仍按首页店铺筛选。使用商品联查入口查看单品明细。',
  'advertising.html':'按商品广告报表统计当前商品。',
  'Main.dc.html':'匹配包含该商品的已登记订单，费用按整单复核。',
  'warehouse.html':'库存、销量与仓储费用仅统计可归属到当前商品的记录。',
  'finance.html':focus?.skuUnique===false
    ? '同店 SKU 对应多个 ASIN，现有 SKU 台账待拆分。'
    : '按当前商品台账和各自币种汇总。',
};

function element(tag,text,className) {
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(className)node.className=className;
  return node;
}
function link(page,product,label=productRoutes[page]) {
  const node=element('a',label);
  node.href=productUrl(page,product);
  return node;
}
function productButtons(product) {
  const links=element('nav',null,'pn-links');
  links.setAttribute('aria-label','商品关联模块');
  for(const destination of Object.keys(productRoutes)) {
    const anchor=link(destination,product);
    if(destination===page)anchor.setAttribute('aria-current','page');
    links.append(anchor);
  }
  return links;
}
function description(product) {
  return [product.name,product.shop,product.site,product.asin,product.sku].filter(Boolean).join(' · ');
}

function searchPanel(open) {
  const details=element('details',null,'pn-search');
  details.id='product-lookup';
  details.open=open;
  details.append(element('summary','按 ASIN 或 SKU 联查'));
  const form=element('form');
  form.setAttribute('data-ui-fields','');
  const input=element('input');
  input.name='q';input.required=true;input.maxLength=200;
  input.placeholder='输入完整 ASIN 或 SKU';
  input.setAttribute('aria-label','完整 ASIN 或 SKU');
  const shop=element('select');
  shop.setAttribute('aria-label','商品所属店铺');
  shop.add(new Option('全部店铺',''));
  for(const item of window.systemData?.shops||[]) {
    shop.add(new Option([item.name,item.site].filter(Boolean).join(' · '),item.sid));
  }
  shop.hidden=shop.options.length<2;
  const submit=element('button','查找商品','ui-primary');
  form.append(input,shop,submit);
  const status=element('div',null,'pn-status');
  status.setAttribute('role','status');
  const candidates=element('div',null,'pn-matches');
  details.append(form,status,candidates);
  let sequence=0;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const current=++sequence;
    candidates.replaceChildren();
    status.textContent='正在查找共享商品目录…';
    const query=new URLSearchParams({q:input.value});
    if(shop.value)query.set('sid',shop.value);
    try{
      const response=await fetch('/api/workspace/products?'+query);
      const result=await response.json();
      if(current!==sequence)return;
      if(!response.ok)throw new Error(result.error||'商品查询失败');
      status.textContent=result.items.length
        ? '找到 '+result.items.length+' 个商品'+(result.more?'（还有匹配项，请缩小店铺范围）':'')+'，请选择店铺与 SKU。'
        : '共享目录中没有匹配商品。';
      for(const product of result.items) {
        const item=link(page,product,description(product));
        item.dataset.productCandidate='';
        candidates.append(item);
      }
    }catch(error){
      if(current===sequence)status.textContent=error.message;
    }
  });
  return details;
}
function keepMenuScope() {
  for(const anchor of menu?.querySelectorAll('a[href]')||[]) {
    const url=new URL(anchor.href);
    const dest=url.pathname.split('/').at(-1)||'home.html';
    if(url.origin!==location.origin||!anchor.getAttribute('href').startsWith('./')||
       !Object.hasOwn(productRoutes,dest))continue;
    anchor.href=productUrl(dest,focus);
  }
}

async function showShipments() {
  document.body.classList.add('pn-logistics-focus');
  const top=document.querySelector('#logistics-top');
  for(const element of document.querySelectorAll('.page-shell > :not(#logistics-top):not([data-product-navigation])')) {
    element.hidden=true;
  }
  top.querySelectorAll('.top-metrics,.toolbar,#mode-badge').forEach(node=>node.hidden=true);
  top.querySelector('#logistics-meta').textContent='按来自领星的货件商品行关联';
  if(focus.error)return;
  const card=element('section',null,'pn-shipments');
  const status=element('p','正在读取货件明细…','pn-status');
  status.setAttribute('role','status');
  card.append(element('h2','关联 FBA 货件'),status);
  mount.after(card);
  const query=new URLSearchParams(location.search);
  for(const key of [...query.keys()])if(!productKeys.includes(key))query.delete(key);
  try{
    const response=await fetch('/api/workspace/product-shipments?'+query);
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'货件明细读取失败');
    status.textContent='截至 '+result.end+'，按近 90 天创建的货件查找。'+
      (result.rows.length?'找到 '+result.rows.length+' 条商品明细。费用按整票显示。':
        result.demo?'演示数据未提供货件商品明细。':'该期间没有匹配的货件商品明细。');
    if(!result.rows.length)return;
    const grid=element('div',null,'pn-table');
    const table=element('table');
    const head=table.createTHead().insertRow();
    for(const name of ['货件','状态','目的仓','SKU','发货件数','收货件数','创建时间','整票支出']) {
      const cell=element('th',name);cell.scope='col';head.append(cell);
    }
    const body=table.createTBody();
    const expenses=new Map(result.expenses.map(entry=>[entry.id,entry]));
    for(const row of result.rows) {
      const record=body.insertRow();
      for(const value of row.slice(0,7))record.insertCell().textContent=value??'—';
      const expense=expenses.get(row[0]);
      record.insertCell().textContent=expense?.total!=null?expense.currency+' '+expense.total:'待核算';
    }
    grid.append(table);card.append(grid);
  }catch(error){status.textContent=error.message;}
}

function init() {
  if(!mount)return;
  mount.hidden=true;
  document.addEventListener('click',event=>{
    const trigger=event.target.closest('button[data-product-drill]');
    if(!trigger)return;
    const destination=productDrillUrl(page,trigger.dataset);
    if(destination)location.assign(destination);
  });
  const search=searchPanel(!focus&&page==='home.html');
  const searchLink=element('a','按 ASIN 或 SKU 联查');
  searchLink.href='#product-lookup';
  searchLink.onclick=event=>{
    event.preventDefault();
    menu?.hidePopover();
    mount.hidden=false;
    search.open=true;
    search.scrollIntoView({block:'nearest'});
    search.querySelector('input').focus({preventScroll:true});
  };
  menu?.append(searchLink);
  mount.id='product-scope';
  const label=element('div',null,'pn-current');
  if(focus) {
    const clear=link(page,null,'退出商品联查');
    label.append(element('strong',focus.error||description(focus)),clear);
    mount.append(label);
    if(!focus.error) {
      if(notes[page])mount.append(element('p',notes[page],'pn-status'));
      mount.append(productButtons(focus));
      keepMenuScope();
    }
  }
  mount.append(search);
  mount.hidden=!focus&&page!=='home.html';
  if(location.hash==='#product-lookup'){
    searchLink.click();
    const query=new URLSearchParams(location.search);
    if(query.has('findSku')){
      const form=search.querySelector('form');
      form.elements.q.value=query.get('findSku');
      const shop=form.querySelector('select'), sid=query.get('findSid');
      if(sid&&!Array.from(shop.options).some(item=>item.value===sid))shop.add(new Option('所选店铺 · '+sid,sid));
      shop.value=sid||'';
      form.requestSubmit();
    }
  }
  if(focus&&page==='logistics.html')showShipments();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});
else init();
