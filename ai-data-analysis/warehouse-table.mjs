import { sortInventoryRows } from './warehouse-model.mjs';

export function drawSortHeaders(head,columns,levels,render){
  head.replaceChildren();
  for(const [key,label] of columns){
    const th=document.createElement('th'), button=document.createElement('button');
    const i=levels.findIndex(l=>l.key===key);
    const direction=i<0?'':levels[i].descending?'descending':'ascending';
    th.scope='col';
    if(i===0)th.setAttribute('aria-sort',direction);
    button.type='button';button.dataset.key=key;
    button.className='ui-sort-button';
    button.setAttribute('aria-label','排序'+label);
    if(direction)button.dataset.sortDirection=direction;
    const indicator=document.createElement('span');
    indicator.className='ui-sort-indicator';
    indicator.setAttribute('aria-hidden','true');
    indicator.textContent=i>=0&&levels.length>1?String(i+1):'';
    button.append(label,indicator);
    button.onclick=e=>{
      const rule={key,descending:i>=0?!levels[i].descending:false};
      if(!e.shiftKey) levels.splice(0,levels.length,rule); else if(i<0) levels.push(rule); else levels[i]=rule;
      render();
      head.querySelector('[data-key="'+key+'"]')?.focus();
    };
    th.append(button);head.append(th);
  }
}

export function sortWarehouseTableRows(rows, levels, moneyColumns = []) {
  const rules = levels.flatMap(rule => moneyColumns.includes(rule.key)
    ? [{key:'currency', descending:false}, rule] : [rule]);
  return sortInventoryRows(rows, rules);
}
