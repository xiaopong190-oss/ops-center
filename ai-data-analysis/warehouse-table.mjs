import { sortInventoryRows } from './warehouse-model.mjs';

export function drawSortHeaders(head,columns,levels,render){
  head.replaceChildren();
  for(const [key,label] of columns){
    const th=document.createElement('th'), button=document.createElement('button');
    const i=levels.findIndex(l=>l.key===key);
    th.scope='col';
    if(i===0) th.setAttribute('aria-sort',levels[i].descending?'descending':'ascending');
    button.type='button';button.dataset.key=key;
    button.textContent=label+(i<0?'':(levels[i].descending?' ↓':' ↑')+(levels.length>1?' '+(i+1):''));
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
