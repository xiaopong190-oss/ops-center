/* Order distribution is dimensionless across currencies. Each shop/order pair counts once. */
export function siteOrders(data, sid) {
  const sites = new Map(), byShop = new Map();
  for (const shop of data.shops || []) {
    if (sid !== 'all' && String(shop.sid) !== sid) continue;
    const site = shop.site || '未标站点';
    byShop.set(String(shop.sid), site);
    if (!sites.has(site)) sites.set(site, new Set());
  }
  for (const row of data.rows || []) {
    const site = byShop.get(String(row.sid));
    if (site && row.orderId) sites.get(site).add(JSON.stringify([row.sid, row.orderId]));
  }
  return [...sites].map(([site, orders]) => ({site, count:orders.size}))
    .sort((a,b) => b.count-a.count || a.site.localeCompare(b.site));
}

// Simplified continent outlines, sampled into an orthographically projected point cloud.
const land = [
  [[-168,69],[-145,71],[-104,73],[-83,82],[-60,75],[-59,57],[-79,48],[-53,48],[-78,32],[-81,25],[-98,26],[-86,16],[-78,8],[-95,16],[-116,28],[-125,49],[-137,59],[-166,57]],
  [[-81,12],[-62,12],[-50,2],[-35,-6],[-39,-20],[-54,-34],[-66,-55],[-75,-47],[-72,-20],[-81,-4]],
  [[-54,59],[-44,59],[-18,76],[-27,83],[-58,81]],
  [[-17,16],[-10,32],[9,37],[34,31],[43,12],[51,12],[44,-3],[39,-18],[29,-34],[18,-35],[10,-15],[8,1],[-9,5]],
  [[-10,36],[-9,44],[2,51],[10,55],[6,58],[19,72],[32,70],[40,62],[62,70],[100,77],[139,71],[179,68],[166,53],[143,48],[131,42],[122,31],[109,21],[106,10],[100,6],[92,21],[79,8],[69,23],[57,25],[48,14],[42,16],[35,32],[25,37],[23,41],[15,38],[7,44]],
  [[112,-22],[119,-18],[131,-12],[139,-17],[143,-11],[154,-27],[146,-39],[129,-32],[115,-35]],
  [[-11,50],[-4,59],[2,52]],[[129,31],[142,45],[145,43],[139,35]],
  [[45,-25],[50,-14],[49,-25]],[[167,-47],[177,-37],[174,-43]]
];
const places={US:[-98,39],UK:[-2,54],GB:[-2,54],JP:[138,37],DE:[10,51],FR:[2,46],CA:[-106,56],AU:[134,-25],IT:[12,42],ES:[-4,40],MX:[-102,23],BR:[-52,-12],IN:[79,22],NL:[5,52],SE:[15,62],AE:[54,24]};
const colors=['#54f1df','#64abff','#b1a0ff','#f5c378'];
const rad=Math.PI/180;
function inside(x,y,polygon){
  let hit=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const [ax,ay]=polygon[i],[bx,by]=polygon[j];
    if((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax)hit=!hit;
  }
  return hit;
}
function globe(canvas) {
  const ctx=canvas.getContext('2d');

  const dots=[];
  for(let lat=-57;lat<=82;lat+=2.8){
    for(let lon=-180;lon<180;lon+=2.8/Math.cos(lat*rad)){
      if(land.some(p=>inside(lon,lat,p)))dots.push([lon,lat]);
    }
  }
  let running=false, active=true, frame=0,last=0,angle=-24, markers=[], focusSite=null, target=null;
  function draw(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h||!ctx)return;
    const dpr=Math.min(devicePixelRatio||1,2);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const x=w*.5,y=h*.49,r=Math.min(h*.414,w*.34), tilt=.25;
    function project(lon,lat){
      const az=(lon-angle)*rad,el=lat*rad, horizontal=Math.cos(el)*Math.cos(az);
      return [x+r*Math.cos(el)*Math.sin(az),y-r*(Math.sin(el)*Math.cos(tilt)-horizontal*Math.sin(tilt)),horizontal*Math.cos(tilt)+Math.sin(el)*Math.sin(tilt)];
    }
    const halo=ctx.createRadialGradient(x,y,r*.85,x,y,r*1.29);
    halo.addColorStop(0,'#1592ab40');halo.addColorStop(.6,'#1489a622');halo.addColorStop(1,'#1489a600');
    ctx.fillStyle=halo;ctx.fillRect(x-1.3*r,y-1.3*r,2.6*r,2.6*r);
    const shade=ctx.createRadialGradient(x-r*.44,y-r*.5,1,x,y,r);
    shade.addColorStop(0,'#185264');shade.addColorStop(.72,'#0b2839');shade.addColorStop(1,'#082432');
    ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fillStyle=shade;ctx.fill();ctx.strokeStyle='#51d5e68a';ctx.stroke();
    function line(points){ctx.beginPath();let pen=false;for(const [lon,lat] of points){const [a,b,z]=project(lon,lat);if(z<0){pen=false;continue;}if(pen)ctx.lineTo(a,b);else ctx.moveTo(a,b);pen=true;}ctx.stroke();}
    ctx.strokeStyle='#51aabe35';ctx.lineWidth=.7;
    for(let lat=-60;lat<=60;lat+=30)line(Array.from({length:121},(_,i)=>[-180+i*3,lat]));
    for(let lon=-180;lon<180;lon+=30)line(Array.from({length:61},(_,i)=>[lon,-90+i*3]));
    ctx.fillStyle='#65d8d5';
    for(const [lon,lat] of dots){const [a,b,z]=project(lon,lat);if(z<0)continue;ctx.globalAlpha=.38+.62*z;ctx.beginPath();ctx.arc(a,b,Math.max(.65,r*.009),0,Math.PI*2);ctx.fill();}
    ctx.globalAlpha=1;
    ctx.strokeStyle='#55adc055';ctx.beginPath();ctx.ellipse(x,y,r*1.34,r*.32,-.23,0,Math.PI);ctx.stroke();
    for(const [i,m] of markers.entries()){if(!places[m.site]||!m.count)continue;const [a,b,z]=project(...places[m.site]);if(z<.03)continue;ctx.fillStyle=colors[i%colors.length];ctx.strokeStyle=ctx.fillStyle;ctx.beginPath();ctx.arc(a,b,m.site===focusSite && running?8+3*Math.sin(last/350):7,0,2*Math.PI);ctx.stroke();ctx.beginPath();ctx.arc(a,b,3,0,2*Math.PI);ctx.fill();ctx.font='bold 12px system-ui';ctx.fillText(m.site,a+10,b-6);}
  }
  function tick(t){frame=0;if(last){
    const dt=Math.min(t-last,90);
    if(target!==null){const delta=((target-angle+540)%360+360)%360-180;angle+=delta*(1-Math.exp(-dt/470));}
    else angle+=dt*.004;
  }last=t;draw();schedule();}
  function schedule(){if(running&&active&&!document.hidden&&!frame)frame=requestAnimationFrame(tick);}
  function refresh(){cancelAnimationFrame(frame);frame=0;last=0;draw();schedule();}
  document.addEventListener('visibilitychange',refresh);
  new ResizeObserver(draw).observe(canvas);
  new IntersectionObserver(([e])=>{active=e.isIntersecting;refresh();}).observe(canvas);
  refresh();
  return {setPlaying(playing,{freeSpin=false}={}){
    running=playing;
    if(playing&&freeSpin)target=null;
    refresh();
  },focus(site){focusSite=site;target=places[site]?places[site][0]+12:null;draw();},set(items){markers=items;const focus=items.find(m=>m.count && places[m.site]);if(focus)angle=places[focus.site][0]+18;refresh();}};
}
export function initScreen(data,select){
  const atlas=globe(document.getElementById('atlas-globe'));
  const spin=document.getElementById('atlas-spin');
  function setGlobePlaying(playing,options){
    spin.setAttribute('aria-pressed',String(playing));
    spin.title=playing?'暂停地球自转':'开启地球自转';
    atlas.setPlaying(playing,options);
  }
  spin.addEventListener('click',()=>setGlobePlaying(spin.getAttribute('aria-pressed')!=='true',{freeSpin:true}));
  let slides=[],index=0,displayed=null,frame=0;
  const number=document.getElementById('atlas-total'), title=document.getElementById('atlas-title');
  function show(animate){
    cancelAnimationFrame(frame);
    const slide=slides[index];
    title.textContent=slide.title;
    const caption=document.getElementById('atlas-focus');
    caption.textContent=slide.caption;
    atlas.focus(slide.site);
    for(const row of document.querySelectorAll('#atlas-sites li')){
      row.classList.toggle('atlas-current',row.dataset.site===slide.site);
    }
    const value=slide.count;
    if(value===null){number.textContent='—';displayed=null;return;}
    const start=displayed??value;
    function write(n){displayed=n;number.textContent=n.toLocaleString('zh-CN');}
    if(!animate||start===value){write(value);return;}
    const began=performance.now();
    function count(now){
      const t=Math.min(1,(now-began)/480);
      write(Math.round(start+(value-start)*(1-(1-t)**3)));
      if(t<1)frame=requestAnimationFrame(count);
    }
    frame=requestAnimationFrame(count);
  }
  function render(){
    const items=siteOrders(data,select.value||'all'),total=items.reduce((n,s)=>n+s.count,0);
    const known=!!data.syncedAt && Array.isArray(data.rows);
    const selected=select.value&&select.value!=='all';
    const scope=selected?select.selectedOptions[0].textContent:'全部店铺';
    slides=[{title:selected?'店铺订单总数':'全球订单分布',site:null,count:known?total:null,caption:scope+' · '+items.filter(x=>x.count>0).length+' 个有订单站点'}];
    if(known&&!selected)for(const item of items.filter(x=>x.count>0)){
      slides.push({title:item.site+' 站订单',site:item.site,count:item.count,caption:'占全部订单 '+(100*item.count/total).toFixed(1)+'% · 总计 '+total.toLocaleString('zh-CN')+' 单'});
    }
    document.getElementById('atlas-scope').textContent=known?data.from+' — '+data.to:'订单数据待同步';
    const list=document.getElementById('atlas-sites');list.replaceChildren();
    for(const [i,item] of items.entries()){
      const li=document.createElement('li'),label=document.createElement('b'),value=document.createElement('span'),track=document.createElement('div'),bar=document.createElement('i');
      const pct=total?100*item.count/total:0;label.textContent=item.site;value.textContent=known?item.count.toLocaleString('zh-CN')+' 单 · '+(total?pct.toFixed(1)+'%':'—'):'—';
      li.dataset.site=item.site;
      if(known&&item.count>0){
        bar.className='od-net-line metric-kpi-scan';
        bar.style.width=pct+'%';
        bar.style.setProperty('--site-fill',colors[i%colors.length]);
        track.append(bar);
      }
      li.append(label,value,track);list.append(li);
    }
    if(!items.length)list.textContent='暂无站点数据';
    atlas.set(items);index=0;show(false);
  }
  select.addEventListener('change',render);render();
  return {
    advance(){
      if(slides.length<2)return;
      index=(index+1)%slides.length;
      show(true);
    },
    setPlaying(playing){
      setGlobePlaying(playing);
      if(!playing)show(false);
    }
  };
}
