const compactMap=document.documentElement.classList.contains("embedded");
import {drawArms} from './arms.js';
import {mountOrbit} from './momentum.js?v=13';
import {measuredMax,modelMax,joinPc,extended} from './extent.js?v=9';
import {transform,warpFor,frame,clamp,pointInfo,pick,add,rad} from './geo.js?v=11';
import {sources,readJSON,initialField,refineField,profile} from './maps.js?v=11b';
import {renderer,rose,amber} from './volume.js?v=12';
const $=id=>document.getElementById(id);
const scene=$('scene'),overlay=$('overlay'),ctx=overlay.getContext('2d');
const mobile=matchMedia('(max-width:790px),(max-height:570px)');
const home={yaw:-137*rad,tilt:14*rad,zoom:1,target:[0,0,0],view:'3D',
  radius:1000,cut:.45,palette:'rose',opacity:.68,grid:true,sky:true,names:true,arms:false};
const state={...home,map:'combined',unfiltered:false,compress:true,innerPc:0,maxZ:1000};
const presets={'3D':[home.yaw,home.tilt],XY:[-90*rad,90*rad],XZ:[-90*rad,0],YZ:[0,0]};
let render,f,meta,cells,selected,compact=mobile.matches,requested=false,settleTimer,noticeTimer;
const markers=[];
const familyClass=name=>name==='Radcliffe Wave'?'wave':name==='Split'?'split':'';
const tau=2*Math.PI;
const camera=mountOrbit(scene,state,{
  draw,schedule,viewButtons,pan,zoom,
  pick(e){if(f&&cells)inspect(pick(f,e.clientX,e.clientY,state,cells));}
});
const {motion}=camera;
const fmt=v=>Number(v).toFixed(2);
const limit=()=>extended(state.map)?(state.unfiltered?modelMax:measuredMax):(sources[state.map].limit||1000);
const openingRadius=()=>Math.min(30000,limit());
const pcText=r=>r<1000?Math.round(r)+' pc':Number((r/1000).toFixed(2))+' kpc';
const wide=()=>extended(state.map)&&state.radius/state.zoom>4000;
const clipxyz=p=>p.map(v=>clamp(v,-limit()-100,limit()+100));
function readLocation(){
  const q=new URLSearchParams(location.hash.slice(1));
  const num=(k,d,min,max)=>q.has(k)&&Number.isFinite(+q.get(k))?clamp(+q.get(k),min,max):d;
  const view=q.get('view');
  if(Object.hasOwn(sources,q.get('map')))state.map=q.get('map');
  state.unfiltered=state.map==='bayestar'&&(q.has('all')?q.get('all')==='1':!q.has('radius')||Number(q.get('radius'))>measuredMax);
  state.compress=q.get('stretch')!=='0';
  state.palette=q.get('palette')==='amber'||(!q.has('palette')&&q.get('v')==='2')?'amber':'rose';
  if(Object.hasOwn(presets,view))state.view=view;
  [state.yaw,state.tilt]=presets[state.view];
  if(state.view==='3D'){
    state.yaw=num('az',state.yaw/rad,-360,360)*rad;state.tilt=num('el',state.tilt/rad,-90,90)*rad;
  }
  state.arms=q.get('arms')==='1';
  state.zoom=num('zoom',1,.14,16);
  if(q.has('zoom')&&!q.has('v')&&q.has('radius'))state.zoom=clamp(2*state.zoom,.35,16);
  state.target=['x','y','z'].map(k=>num(k,0,-limit()-100,limit()+100));
  for(const [k,a,b] of [['radius',50,limit()],['opacity',0,1],['cut',0,12]])state[k]=num(k,k==='radius'?openingRadius():home[k],a,b);
  if(!q.has('cut'))state.cut=state.unfiltered?0:state.palette==='amber'?1.25:home.cut;
  for(const k of ['grid','sky','names'])state[k]=q.get(k)!=='0';
  // Legacy camera links and probes open at their saved orientation.
  const rotate=q.has('rotate')?q.get('rotate')==='1':!q.has('az');
  state.spinRate=num('rate',.065,-.32,.32);
  setRotation(rotate&&state.view==='3D'&&(q.has('rotate')||!q.has('probe')));
}
function link(){
  const s=state;
  const url=new URL(location.href),params=new URLSearchParams({v:4,map:s.map,palette:s.palette,view:s.view,az:fmt((s.yaw/rad)%360),
    el:fmt(s.tilt/rad),zoom:s.zoom.toFixed(4),x:fmt(s.target[0]),y:fmt(s.target[1]),z:fmt(s.target[2]),
    radius:s.radius,cut:s.cut,opacity:s.opacity,grid:+s.grid,sky:+s.sky,names:+s.names,arms:+s.arms,rotate:+motion.rotating,rate:s.spinRate.toFixed(5)});
  if(s.map==='bayestar')params.set('all',+s.unfiltered);
  if(extended(s.map))params.set('stretch',+s.compress);
  if(selected)params.set('probe',selected.p.map(v=>v.toFixed(5)).join(','));
  url.hash=params;
  return url.href;
}
function notify(text){
  clearTimeout(noticeTimer);$('notice').textContent=text;$('notice').hidden=false;
  noticeTimer=setTimeout(()=>$('notice').hidden=true,2400);
}
function project(){
  const w=innerWidth,h=innerHeight,small=mobile.matches;
  const side=small||compact?0:$('panel').offsetWidth+Math.min(w*.042,60);
  const top=small?(h>570?166:60):state.view==='3D'?20:75;
  const bottom=small?(h>570?170:68):state.view==='3D'?25:73;
  return frame(state,w,h,side,top,bottom);
}
function draw(){
  requested=false;
  if(!render)return;
  f=project();
  render(f,state,!!settleTimer||motion.rotating,motion.rotating&&!settleTimer);
  annotation();
}
function schedule(moving=false) {
  if(moving){
    clearTimeout(settleTimer);
    settleTimer=setTimeout(()=>{settleTimer=0;schedule();},160);
  }
  if(!requested){requested=true;requestAnimationFrame(draw);}
}
function line(a,b,col,width=1,dash=[]){
  ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);
  ctx.setLineDash(dash);ctx.lineWidth=width;ctx.strokeStyle=col;ctx.stroke();ctx.setLineDash([]);
}
function circle(x,y,r,style,fill=true){
  ctx.beginPath();ctx.arc(x,y,r,0,tau);
  if(fill){ctx.fillStyle=style;ctx.fill();}
  else{ctx.strokeStyle=style;ctx.lineWidth=1.4;ctx.stroke();}
}
function caption(text,x,y,color='#ebf4ff',font='500 13px system-ui'){
  ctx.save();ctx.font=font;ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.shadowColor='#040913';ctx.shadowBlur=5;ctx.lineJoin='round';ctx.lineWidth=2.8;
  ctx.strokeStyle='rgba(1,8,19,.54)';ctx.strokeText(text,x,y);ctx.fillText(text,x,y);ctx.restore();
}
function grid(occupied){
  const P=f.project,origin=P([0,0,0]),R=state.radius;
  const planes={YZ:[1,2],XZ:[0,2],XY:[0,1],'3D':[0,1]};
  const [u,v]=planes[state.view];
  const vec=(a,r)=>{const p=[0,0,0];p[u]=r*Math.cos(a);p[v]=r*Math.sin(a);return p;};
  const gap=R<=500?100:R<=1000?200:R<=3000?500:R<=6000?1000:R<=12000?2000:R<=30000?5000:10000;
  const rings=f.warp?[500,1000,2000,5000,10000,20000,40000].filter(x=>x<R*.75):[];
  if(!f.warp)for(let i=gap;i<R-gap*.15;i+=gap)rings.push(i);
  const showJoin=state.map==='combined'&&R>joinPc*1.035;
  if(showJoin){
    for(let i=rings.length-1;i>=0;i--)if(Math.abs(rings[i]-joinPc)<350)rings.splice(i,1);
    rings.push(joinPc);rings.sort((a,b)=>a-b);
  }
  for(const r of rings.concat(R)){
    const outer=r===R;
    ctx.beginPath();
    let running=false;
    for(let j=0;j<=200;j++){
      const [x,y,z]=P(vec(j/200*tau,r));
      if(z<5){running=false;continue;}
      if(!running){ctx.moveTo(x,y);running=true;}else ctx.lineTo(x,y);
    }
    ctx.setLineDash(outer?[]:[3,5]);ctx.lineWidth=outer?1:.7;
    ctx.strokeStyle=outer?'#bdd9ff66':r===joinPc?'#ffda91bd':'#bad7fa48';ctx.stroke();ctx.setLineDash([]);
    if(outer||r===joinPc||(!mobile.matches&&(f.warp?r>=1000:r%(gap*2)===0&&R-r>=gap*.5))){
      const [x,y,z]=P(vec(state.view==='3D'?state.yaw+.66:-.75,r));
      if(!outer&&state.names&&markers.some(m=>{
        const [u,v]=P(m.xyz);
        return Math.abs(u-x)<30&&Math.abs(v-y-9)<16;
      }))continue;
      if(z>0&&Math.hypot(origin[0]-x,origin[1]-y)>34){
        const labelX=clamp(x,40,f.w-40);
        caption(pcText(r),labelX,y+9,r===joinPc?'#ffda91':'#c2d2e6','500 12px system-ui');
        occupied.push([labelX-34,y,labelX+34,y+19]);
      }
    }
  }
  const colors=['#ff9d96','#82e4c9','#a4caff'];
  for(let i=0;i<3;i++){
    if(state.view!=='3D'&&i!==u&&i!==v)continue;
    const col=colors[i],p=[0,0,0];p[i]=R;
    const pp=P(p),pn=P(p.map(n=>-n));
    const unit=Math.hypot(pp[0]-origin[0],pp[1]-origin[1]);
    if(unit<36||origin[2]<1)continue;
    if(pn[2]>1)line(pn,origin,col+'70',.9,[4,5]);
    if(pp[2]<1)continue;
    line(origin,pp,col+'a0',1.1);
    for(const r of rings){
      const a=P(p.map(n=>n*(r/R)));
      if(a[2]>1)circle(a[0],a[1],1.5,col);
    }
    circle(pp[0],pp[1],2.2,col);
    const a=Math.atan2(pp[1]-origin[1],pp[0]-origin[0]);
    let x=pp[0]+Math.cos(a)*16,y=pp[1]+Math.sin(a)*15;
    if(i===2&&state.view==='3D'&&y<22&&origin[1]>55)y=34;
    if(x>10&&y>9&&x<f.w-10&&y<f.h-9){
      caption('+'+'XYZ'[i],x,y,col,'600 13px system-ui');
      occupied.push([x-13,y-11,x+13,y+11]);
    }
  }
}
function annotation(){
  const ratio=Math.min(devicePixelRatio||1,2);
  const w=Math.round(f.w*ratio),h=Math.round(f.h*ratio);
  if(overlay.width!==w||overlay.height!==h){overlay.width=w;overlay.height=h;}
  ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,f.w,f.h);
  const [x,y,z]=f.project([0,0,0]);
  const occupied=[[x-14,y-16,x+56,y+20]];
  $('families').hidden=!state.names||wide();
  if(state.grid)grid(occupied);
  for(const selector of ['#panel','#probe','.brand','#legend','#tools','nav','footer']){
    const r=document.querySelector(selector).getBoundingClientRect();
    if(r.width)occupied.push([r.left-5,r.top-6,r.right+4,r.bottom+4]);
  }
  if(state.arms)drawArms(ctx,f,occupied);
  if(z>1){
    const sun=ctx.createRadialGradient(x,y,0,x,y,22);
    sun.addColorStop(0,'#fff2d4');sun.addColorStop(.17,'#ffd584be');sun.addColorStop(.48,'#ffab473d');sun.addColorStop(1,'#ed831500');
    circle(x,y,22,sun);circle(x,y,4,'#fff5c9');circle(x,y,7,'#ffd387b0',false);
    caption('Sun',x+26,y-8,'#fff1c4','600 14px system-ui');
  }
  if(state.names&&!wide())for(const mark of markers){
    const [x,y,z]=f.project(mark.xyz);
    if(z>1&&Math.hypot(...mark.xyz)<=state.radius)occupied.push([x-7,y-7,x+7,y+7]);
  }
  for(const mark of markers){
    const {el,xyz,name}=mark;
    el.hidden=true;
    if(!state.names||wide()||Math.hypot(...xyz)>state.radius)continue;
    const [x,y,z]=f.project(xyz);
    if(z<5||x<6||y<6||x>f.w-6||y>f.h-12)continue;
    const width=mark.width,height=23,dx=x<f.cx?-1:1,dy=y<f.cy?-1:1;
    const small=mobile.matches;
    const offsets=[[dx,dy],[dx,-dy],[-dx,dy],[-dx,-dy],[dx,2*dy],[dx,-2*dy],[-dx,2*dy],[-dx,-2*dy],
                   [dx,0,32],[-dx,0,32],[dx,dy,42],[dx,-dy,42],[-dx,dy,42],[-dx,-dy,42],[dx,3*dy],[dx,-3*dy]];
    for(const [i,j,gap=15] of offsets){
      const left=x+(i>0?gap:-gap-width),top=y+j*(small?19:24)-height/2;
      if(left<3||left+width>f.w-3||top<7||top+height>f.h-6)continue;
      if(occupied.some(([a,b,c,d])=>left+width>a&&left<c&&top+height>b&&top<d))continue;
      el.hidden=false;el.style.transform='translate('+Math.round(left)+'px,'+Math.round(top)+'px)';
      el.classList.toggle('selected',selected?.name===name);
      line([x,y],[x+(gap+1)*i,top+height/2],mark.color+'c9',.95);
      circle(x,y,3.5,'#040918');circle(x,y,2.4,mark.color);circle(x,y,5,mark.color+'bd',false);
      occupied.push([left-5,top-6,left+width+5,top+height+6]);
      break;
    }
  }
  if(selected){
    const [x,y,z]=f.project(selected.p);
    if(z>1){circle(x,y,9,'#fff',false);circle(x,y,11,'#132340',false);}
  }
}
function curveHTML(v,unit){
  const [endPc,end]=v.curve.at(-1),first=v.curve[0][0],max=Math.max(.05,end)*1.12;
  const xy=(d,a)=>(3+194*d/endPc).toFixed(2)+','+(53-49*a/max).toFixed(2);
  const path=v.curve.map(p=>xy(...p)).join(' ');
  const [cx,cy]=xy(v.r,v.cumulative).split(','),start=xy(first,0).split(',')[0];
  const highlight=v.trusted!==undefined&&state.unfiltered;
  const left=highlight&&v.range?3+194*v.range[0]/endPc:0;
  const width=left?194*(v.range[1]-v.range[0])/endPc:0;
  const line=highlight?'<polyline points="'+path+'" stroke="#ffca87" stroke-width="1.6" fill="none"/>'+
    (width?'<clipPath id="trusted"><rect x="'+left+'" width="'+width+'" height="57"/></clipPath><polyline points="'+path+'" stroke="#90e5db" stroke-width="2" fill="none" clip-path="url(#trusted)"/>':''):
    '<polyline points="'+path+'" stroke="#90e5db" stroke-width="1.6" fill="none"/>';
  return '<div class="mini"><div>'+unit+' from the Sun<span>'+end.toFixed(2)+' mag</span></div>'+
    '<svg viewBox="0 0 200 57" role="img" aria-label="Cumulative extinction to '+Math.round(endPc)+' pc">'+
    '<path d="M3 53H197M100 3V53" stroke="#819ab74a" fill="none"/>'+
    (v.joined?'<line x1="'+(3+194*joinPc/endPc)+'" y1="2" x2="'+(3+194*joinPc/endPc)+'" y2="53" stroke="#ffda91" stroke-dasharray="3 2"/>':'')+
    '<polygon points="'+path+' 197,53 '+start+',53" fill="#86dace1c"/>'+line+
    '<line x1="'+cx+'" y1="3" x2="'+cx+'" y2="53" stroke="#ffd598" stroke-dasharray="2 2"/>'+
    '<circle cx="'+cx+'" cy="'+cy+'" r="3" fill="#ffda91"/></svg>'+
    '<div><span>0</span><span>'+Math.round(endPc/2)+'</span><span>'+Math.round(endPc).toLocaleString('en-US')+' pc</span></div></div>';
}
async function inspect(v,name='Dust sample'){
  if(!v){closeProbe();notify('No visible dust here within this map’s coverage');return;}
  const active=selected={...v,name};
  const layer=cells,src=sources[layer.key],unit=src.unit;
  const nameAtProbe=layer.key==='combined'?(v.r<=joinPc?'Edenhofer · inner':'Bayestar19 · reliable') :src.label;
  const heading='<div class="source-name">'+nameAtProbe+'</div>';
  $('probe-name').textContent=name;
  const family=markers.find(m=>m.name===name)?.family;
  $('probe-family').hidden=!family;
  $('probe-family').textContent=family||'';
  $('probe-family').className=familyClass(family);
  $('probe-pos').textContent='XYZ  ('+v.p.map(n=>Math.round(n)).join(', ')+') pc';
  $('probe-data').innerHTML=heading+'Loading this sightline…';
  $('probe').hidden=false;
  if(mobile.matches)setCompact(true);
  schedule();
  try{
    const a=await profile(v,layer);
    if(selected!==active)return;
    let text=heading+'Distance &nbsp;<b>'+v.r.toFixed(1)+' pc</b><br>';
    if(!a||a.outside){
      const message=layer.key==='bayestar'||(layer.key==='combined'&&v.r>joinPc)?(a?.range?'Reliable only from about '+Math.round(a.range[0])+' to '+Math.round(a.range[1])+' pc on this sightline.':'No Bayestar19 data here for this coverage setting.'):
        layer.key==='stilism'?'Outside '+src.label+'’s vertical coverage (|Z| ≤ '+src.height+' pc).':'Inside the unresolved foreground (r < 68.6 pc).';
      $('probe-data').innerHTML=text+'<div class="warn">'+message+'</div>';
      return;
    }
    text+=unit+' to here &nbsp;<b>'+a.cumulative.toFixed(3)+' mag</b><br>'+
      'Rate ('+a.width.toFixed(0)+' pc) &nbsp;<b style="white-space:nowrap">'+fmt(a.density)+' mag/kpc</b>'+curveHTML(a,unit);
    if(layer.key==='stilism'){
      text+='Aᵥ ≈ 3.1 E(B−V)'+
        (a.curve.at(-1)[0]<(src.limit||1000)-.001?'<div class="warn">Profile ends at the vertical limit of the cube.</div>':'');
    }else if(layer.key==='combined'){
      text+=a.detached?'<div class="warn">Gap after Edenhofer. The curve and total here are native Bayestar19 only.</div>':
        a.innerOnly?'Edenhofer foreground included. Reliable Bayestar19 does not span the join.':
        'Edenhofer to 1,248.1 pc, then only the increase in reliable Bayestar19 extinction.';
    }else if(layer.key==='bayestar'){
      if(!a.trusted)text+='<div class="warn">Outside reliable coverage. This is a model estimate.</div>';
      text+=a.range?'Reliable range · '+Math.round(a.range[0])+'–'+Math.round(a.range[1])+' pc':'No reliable interval on this sightline.';
    }else text+='Approx. extinction at 540 nm. The curve starts at 68.6 pc and includes the foreground.';
    $('probe-data').innerHTML=text;
  }catch(e){
    if(selected===active)$('probe-data').innerHTML=heading+'Profile unavailable. Select this point again to retry.';
  }finally{schedule();}
}
function closeProbe(){selected=null;$('probe').hidden=true;schedule();}
function setRotation(on){motion.setAuto(on);}
function stop(){motion.setAuto(false);}
function setCompact(b){
  compact=b;
  $('panel').classList.toggle('compact',b);$('toggle').setAttribute('aria-expanded',String(!b));
  $('toggle').querySelector('.collapse use').setAttribute('href',b?'#i-plus':'#i-minus');
  schedule();
}
function viewButtons(){document.querySelectorAll('[data-view]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.view===state.view)));}
function setView(name){
  stop();state.view=name;[state.yaw,state.tilt]=presets[name];
  state.target=[0,0,0];state.zoom=1;
  viewButtons();schedule();
}
function orbit(dx,dy){
  if(state.view!=='3D'){state.view='3D';viewButtons();}
  state.yaw=(state.yaw-dx*.006)%tau;
  state.tilt=clamp(state.tilt+dy*.006,-Math.PI/2,Math.PI/2);
  schedule(true);
}
function pan(x,y){
  if(!f)return;
  state.target=clipxyz(transform(add(add(transform(state.target,f.warp),f.right,-x/f.scale),f.up,y/f.scale),f.warp,true));
  schedule(true);
}
function zoom(amount){
  state.zoom=clamp(state.zoom*amount,.14,16);
  schedule(true);
}
function colours(){
  const ramps={rose,amber};
  for(const el of document.querySelectorAll('[data-palette]')){
    el.setAttribute('aria-pressed',String(state.palette===el.dataset.palette));
    const values=ramps[el.dataset.palette].slice(1);
    // Each tick is one doubling. Subdivide to keep the bar consistent with linear interpolation in density.
    const pos=(d,i)=>100*(i+(d-1))/(values.length-1);
    const gradient=values.flatMap(([a,x],i)=>{
      if(i===values.length-1)return ['rgb('+x.join(',')+') 100%'];
      const y=values[i+1][1];
      return [0,.25,.5,.75].map(t=>'rgb('+x.map((v,k)=>Math.round(v+(y[k]-v)*(2**t-1))).join(',')+') '+pos(1+t,i)+'%');
    });
    const css='linear-gradient(90deg,'+gradient.join(',')+')';
    el.style.setProperty('--ramp',css);
    if(state.palette!==el.dataset.palette)continue;
    $('scale').style.background=css;
    $('ticks').innerHTML=values.map(([d],j)=>'<span style="left:'+pos(1,j)+'%">'+d+(j===values.length-1?'+':'')+'</span>').join('');
  }
}
function settings(){
  $('radius').max=limit();
  $('stretch-row').hidden=state.radius<=3000;
  $('stretch').checked=state.compress;
  $('radius').step=extended(state.map)?'any':'10';
  for(const b of document.querySelectorAll('[data-all]'))b.setAttribute('aria-pressed',String(Boolean(+b.dataset.all)===state.unfiltered));
  $('bay-note').textContent=state.unfiltered?'Includes estimates beyond the reliable distance on each sightline.':'Reliable sky coverage falls to 7.2% at 8 kpc and 0.12% at 10 kpc.';
  $('bay-note').classList.toggle('uncertain',state.unfiltered);
  $('extent').classList.toggle('uncertain',state.unfiltered);
  $('extent').textContent=state.map==='bayestar'?pcText(state.radius)+(warpFor(state)?' · Asinh':' · Linear')+(state.unfiltered?' · Includes uncertain estimates':' · Reliable only'):sources[state.map].extent;

  $('bay-range').hidden=!extended(state.map);
  $('bay-mode').hidden=state.map==='combined';
  if(state.map==='combined'){
    $('extent').textContent=pcText(state.radius)+(warpFor(state)?' · Asinh':' · Linear')+' · Join at 1.25 kpc';
    $('bay-note').textContent='Edenhofer to 1.25 kpc, then reliable Bayestar19 only. Gold marks the boundary.';
  }
  for(const item of document.querySelectorAll('[data-pc]'))item.setAttribute('aria-pressed',String(Math.abs((item.dataset.pc==='max'?limit():+item.dataset.pc)-state.radius)<.01));
  for(const k of ['radius','cut','opacity']){
    const s=state[k];$(k).value=k==='opacity'?Math.round(s*100):s;
    $(k).style.setProperty('--fill',100*($(k).value-$(k).min)/($(k).max-$(k).min)+'%');
    $('out-'+k).textContent=k==='opacity'?Math.round(100*s)+'%':k==='cut'?fmt(s)+' mag/kpc':pcText(s);
  }
  for(const k of ['grid','sky','names','arms'])$(k).checked=state[k];
  $('armOptions').hidden=!state.arms;
  $('families').hidden=!state.names||wide();
  viewButtons();
}
function reset(){
  motion.reset();closeProbe();Object.assign(state,home,{compress:true,radius:openingRadius(),cut:state.unfiltered?0:home.cut});history.replaceState(null,'',location.pathname+location.search+('#map='+state.map+(state.map==='bayestar'?'&all='+(+state.unfiltered):'')));
  setRotation(true);colours();settings();schedule();
}
function events(){
  for(const el of sourceButtons)el.onclick=()=>changeMap(el.dataset.map);
  for(const el of document.querySelectorAll('[data-palette]'))el.onclick=()=>{
    if(state.palette===el.dataset.palette)return;
    const preset=state.cut===(state.palette==='rose'?.45:1.25);
    state.palette=el.dataset.palette;
    if(preset)state.cut=state.palette==='rose'?.45:1.25;
    colours();settings();schedule();
  };
  $('toggle').onclick=()=>setCompact(!compact);
  $('reset').onclick=reset;$('plus').onclick=()=>zoom(1.25);$('minus').onclick=()=>zoom(.8);
  $('rotate').onclick=()=>{
    if(motion.rotating){stop();schedule();return;}
    if(state.view!=='3D')setView('3D');
    setRotation(true);
  };
  $('full').hidden=!document.fullscreenEnabled;
  $('full').onclick=async()=>{
    try{
      if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();
    }catch{notify('Full screen unavailable in this browser');}
  };
  $('probe').querySelector('.close').onclick=closeProbe;
  $('center').onclick=()=>{if(selected){state.target=selected.p.slice();state.zoom=Math.max(state.zoom,1.65);schedule();}};
  $('about').onclick=()=>{stop();$('details').showModal();schedule();};
  for(const d of document.querySelectorAll('dialog')){
    d.querySelector('.close').onclick=()=>d.close();
    d.addEventListener('click',e=>{
      const r=d.getBoundingClientRect();
      if(e.target===d&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))d.close();
    });
  }
  $('copy').onclick=async()=>{
    const url=link();
    try{await navigator.clipboard.writeText(url);notify('View link copied');}
    catch{$('share-url').value=url;$('manual').showModal();$('share-url').select();}
  };
  $('stretch').onchange=()=>{state.compress=$('stretch').checked;settings();schedule();};
  $('armView').onclick=()=>{
    setView('XY');
    // Match the linear or radially compressed projection without changing the dust radius.
    const boundary=transform([5000,0,0],warpFor(state))[0];
    state.zoom=clamp(.96*Math.max(1000,state.radius)/boundary,.14,16);
    if(mobile.matches)setCompact(true);
    schedule();
  };
  for(const k of ['grid','sky','names','arms'])$(k).onchange=()=>{state[k]=$(k).checked;settings();schedule();};
  for(const item of document.querySelectorAll('[data-all]'))item.onclick=()=>changeMap('bayestar',false,!!+item.dataset.all);
  for(const item of document.querySelectorAll('[data-pc]'))item.onclick=()=>{
    $('radius').value=item.dataset.pc==='max'?limit():item.dataset.pc;state.zoom=1;state.target=[0,0,0];$('radius').oninput();
  };
  for(const k of ['radius','cut','opacity'])$(k).oninput=()=>{
    state[k]=Number($(k).value)/(k==='opacity'?100:1);
    if(k==='radius'&&Math.abs(state.radius-limit())<.01)state.radius=limit();
    settings();
    if(selected&&selected.r>state.radius)closeProbe();
    if(k==='radius'&&Math.hypot(...state.target)>Math.max(1000,state.radius))state.target=[0,0,0];
    schedule(true);
  };
  document.querySelectorAll('[data-view]').forEach(el=>el.onclick=()=>setView(el.dataset.view));
  scene.addEventListener('wheel',e=>{e.preventDefault();zoom(Math.exp(-clamp(e.deltaY*(e.deltaMode?16:1),-180,180)*.0017));},{passive:false});
  scene.addEventListener('keydown',e=>{
    const cmd={ArrowLeft:()=>orbit(-15,0),ArrowRight:()=>orbit(15,0),ArrowUp:()=>orbit(0,15),ArrowDown:()=>orbit(0,-15),'+':()=>zoom(1.2),'-':()=>zoom(1/1.2),Home:reset,Escape:closeProbe};
    if(Object.hasOwn(cmd,e.key)){e.preventDefault();cmd[e.key]();}
  });
  addEventListener('resize',()=>schedule(true));
  mobile.addEventListener('change',()=>setCompact(mobile.matches));
}
let controller,panorama;
const sourceButtons=[...document.querySelectorAll('[data-map]')];
function sourceStatus(pending=null){
  for(const el of sourceButtons){
    el.setAttribute('aria-pressed',String(el.dataset.map===state.map));
    el.setAttribute('aria-busy',String(el.dataset.map===pending));
  }
  const src=sources[state.map];
  $('credit').textContent=src.credit;
  if(!extended(state.map))$('extent').textContent=src.extent;
  $('legend-title').textContent='Extinction · '+src.unit;
  $('grid-label').textContent=src.grid;
  $('quality').classList.toggle('ready',!pending&&!!cells?.ready);
  $('quality').classList.toggle('waiting',!!pending);
  $('quality').textContent=pending?'Switching…':cells?.ready?'Full detail':'Refining…';
  $('copy').disabled=!!pending;
}
let localCut=home.cut;
async function changeMap(key,first=false,all=key==='bayestar'&&(first||state.map===key?state.unfiltered:true)){
  if(!Object.hasOwn(sources,key))return;
  clearTimeout(noticeTimer);$('notice').hidden=true;
  controller?.abort();
  controller=new AbortController();
  const {signal}=controller;
  const src=sources[key];
  sourceStatus(key);
  try{
    const layer=await initialField(key,meta,signal,all);
    if(signal.aborted)return;
    if(!render)render=renderer($('space'),layer.vox,layer.n,panorama,layer.inner);
    else if(cells?.vox!==layer.vox||cells?.inner!==layer.inner)render.refine(layer.vox,layer.n,layer.inner);
    cells={...layer,start:src.start,height:src.height};
    const entering=state.map!==key&&extended(key);
    const wasMax=state.radius>=limit()-.01;
    if(!first&&state.unfiltered!==all){
      if(all){localCut=state.cut;if(state.cut===home.cut)state.cut=0;}
      else if(state.cut===0)state.cut=localCut;
    }
    state.unfiltered=all;
    Object.assign(state,{map:key,innerPc:src.start,maxZ:src.height});
    if(!first&&extended(key)&&(entering||wasMax)){
      state.radius=entering?openingRadius():limit();
      state.zoom=1;state.target=[0,0,0];
    }
    if(selected?.r>state.radius)closeProbe();
    if(state.radius>limit()){
      state.radius=limit();
      if(Math.hypot(...state.target)>limit()){state.target=[0,0,0];state.zoom=1;}
      if(selected?.r>limit())closeProbe();
      notify(src.label+' · '+pcText(limit())+' radius');
    }
    settings();
    sourceStatus();
    if(first){
      const coords=new URLSearchParams(location.hash.slice(1)).get('probe')?.split(',').map(Number);
      if(coords?.length===3&&coords.every(Number.isFinite)&&Math.hypot(...coords)<=state.radius){
        const m=markers.find(v=>Math.hypot(...add(v.xyz,coords,-1))<.001);
        inspect(pointInfo(coords,limit()),m?.name);
      }
      camera.ready();
      $('loading').hidden=true;
    }else{
      if(selected)inspect(pointInfo(selected.p,limit()),selected.name);
      history.replaceState(null,'',link());
    }
    draw();
  }catch(e){
    if(signal.aborted)return;
    if(first)throw e;
    sourceStatus();
    notify(src.label+' could not load. Select it again to retry.');
    if(cells?.ready)return;
  }
  if(compactMap || cells.ready)return;
  try{
    const full=await refineField(cells,signal,mobile.matches);
    if(signal.aborted)return;
    render.refine(full.vox,full.n,full.inner);
    const cfg=sources[full.key];
    cells={...full,start:cfg.start,height:cfg.height};
    sourceStatus();draw();
  }catch(e){
    if(signal.aborted)return;
    $('quality').textContent='Preview only';
    notify('Select this map again to retry full detail.');
  }
}
async function start(){
  readLocation();colours();settings();events();setCompact(compact);
  panorama=new Image();
  if (compactMap) {
    state.sky=false;state.radius=3000;state.zoom=1.55;state.map='combined';state.names=false;
    const sky=document.createElement('canvas');sky.width=4;sky.height=2;
    panorama.src=sky.toDataURL();
  } else panorama.src='/published-dust/sky.jpg';
  const [map]=await Promise.all([readJSON('map.json'),panorama.decode()]);
  if(map.nside!==256||map.radius!==1000)throw Error('Incomplete map');
  meta=map;
  for(const m of map.markers.slice().sort((a,b)=>Number(!!b.family)-Number(!!a.family))){
    const el=document.createElement('button');el.className='anchor '+familyClass(m.family);el.textContent=m.name;
    if(m.family)el.title=m.family+' cloud family';
    el.onclick=()=>inspect(pointInfo(m.xyz,cells),m.name);
    $('labels').append(el);
    const color=m.family==='Radcliffe Wave'?'#8ff3df':m.family==='Split'?'#ffda91':'#f4f9ff';
    markers.push({...m,el,color,width:Math.ceil(el.getBoundingClientRect().width)+3});
  }
  await changeMap(state.map,true);
}
start().catch(e=>{
  console.error(e);$('loading').querySelector('span').textContent='The map could not load. Check your connection and try again.';
  const b=document.createElement('button');b.textContent='Retry';b.onclick=()=>location.reload();$('loading').append(b);
});