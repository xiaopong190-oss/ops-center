const fields = ['shop','asin','sku','orders','sales','ads','purchase','freight','stock','refund'];
const currency = new Intl.NumberFormat('zh-CN', {style:'currency',currency:'USD'});
const integer = new Intl.NumberFormat('zh-CN');
const modules = [
  ['经营首页','orders','sales','stock'], ['广告投放','ads','sales'], ['新品跟踪','orders','ads','stock'],
  ['运营成本复核','purchase','freight','refund'], ['仓库经营分析','stock','orders'],
  ['财务经营分析','sales','purchase','ads','freight','refund','profit'], ['物流履约与对账','freight','orders']
];
const metricLabels = {orders:'订单',sales:'销售额',ads:'广告支出',purchase:'采购支出',freight:'物流支出',stock:'在库件数',refund:'退款金额',profit:'模拟利润'};
const sample = [
  ['DEMO-US','B0DEMO0001','DEMO-A',58,1740,170,734,153,229,45],
  ['DEMO-US','B0DEMO0002','DEMO-B',34,1360,188,546,136,143,34],
  ['DEMO-UK','B0DEMO0001','DEMO-A',21,630,62,265,55,107,30],
  ['DEMO-UK','B0DEMO0003','DEMO-C',24,792,87,297,78,139,24],
  ['DEMO-DE','B0DEMO0002','DEMO-B',17,680,90,273,68,94,40],
  ['DEMO-DE','B0DEMO0003','DEMO-C',29,957,110,369,96,125,32]
];
const byId = id => document.getElementById(id);
let records = sample;
let active = 0;

function value(row,key) {
  if (key === 'profit') return row[4] - row[5] - row[6] - row[7] - row[9];
  return row[fields.indexOf(key)];
}

function format(key, number) {
  return ['orders','stock'].includes(key) ? integer.format(number) : currency.format(number);
}

function selectedRows() {
  const shop = byId('shop').value;
  const product = byId('product').value;
  return records.filter(row => (!shop || shop === row[0]) && (!product || product === row[1]));
}

function render() {
  const [name, ...keys] = modules[active];
  const rows = selectedRows();
  byId('title').textContent = name;
  for (const [index, button] of [...byId('modules').children].entries()) {
    button.setAttribute('aria-pressed', String(active === index));
  }
  byId('metrics').replaceChildren(...keys.map(key => {
    const card = document.createElement('div');
    card.className = 'metric';
    const label = document.createElement('span');
    label.textContent = metricLabels[key];
    const total = document.createElement('strong');
    total.textContent = format(key,rows.reduce((sum,row)=>sum+value(row,key),0));
    card.append(label,total);
    return card;
  }));
  const header = document.createElement('tr');
  for (const label of ['模拟店铺','ASIN','SKU',...keys.map(key=>metricLabels[key])]) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    header.append(cell);
  }
  byId('columns').replaceChildren(header);
  byId('rows').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    for (const text of [...row.slice(0,3),...keys.map(key=>format(key,value(row,key)))]) tr.insertCell().textContent = text;
    return tr;
  }));
  byId('download').disabled = rows.length === 0;
  if (!rows.length) {
    const tr = byId('rows').insertRow();
    const cell = tr.insertCell();
    cell.colSpan = header.children.length;
    cell.textContent = '当前店铺与商品组合没有模拟记录';
  }
}

function updateFilters() {
  for (const [select,index,label] of [[byId('shop'),0,'全部店铺'],[byId('product'),1,'全部商品']]) {
    const previous = select.value;
    const options = [...new Set(records.map(row=>row[index]))].sort();
    select.replaceChildren(new Option(label,''), ...options.map(option=>new Option(option,option)));
    if (options.includes(previous)) select.value = previous;
  }
}

function exportCsv(rows, filename) {
  const csv = [fields.join(','),...rows.map(row=>row.join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

for (const [index,[name]] of modules.entries()) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = name;
  button.addEventListener('click',()=>{active=index;render();});
  byId('modules').append(button);
}
byId('shop').addEventListener('change',render);
byId('product').addEventListener('change',render);
byId('sample').addEventListener('click',()=>exportCsv(sample,'demo-sample.csv'));
byId('download').addEventListener('click',()=>exportCsv(selectedRows(),'demo-filtered.csv'));
byId('choose').addEventListener('click',()=>byId('upload').click());
byId('upload').addEventListener('change',async event=>{
  const input = event.currentTarget;
  const [file] = input.files;
  if (!file) return;
  try {
    if (file.size > 256_000) throw Error('请预览 256 KB 以内的样例 CSV。');
    const [header,...lines] = (await file.text()).trim().split(/\r?\n/);
    if (header !== fields.join(',') || !lines.length || lines.length > 1_000) throw Error('请使用样例 CSV 的表头和格式，最多 1000 行。');
    const parsed = lines.map((line,index) => {
      const [shop,asin,sku,...numbers] = line.split(',');
      if (!/^DEMO-[A-Z0-9-]{1,24}$/.test(shop) || !/^B0DEMO[0-9]{4}$/.test(asin) || !/^DEMO-[A-Z0-9-]{1,24}$/.test(sku) ||
          numbers.length !== fields.length - 3 || numbers.some(number=>!/^\d{1,8}(\.\d{1,2})?$/.test(number)) ||
          !/^\d+$/.test(numbers[0]) || !/^\d+$/.test(numbers[5])) throw Error(`第 ${index+2} 行与模拟样例的字段格式不一致。`);
      return [shop,asin,sku,...numbers.map(Number)];
    });
    records = parsed;
    updateFilters();
    render();
    byId('status').textContent = `已在浏览器预览 ${records.length} 条模拟记录`;
  } catch (error) {
    byId('status').textContent = error.message;
  } finally {
    input.value = '';
  }
});
updateFilters();
render();
