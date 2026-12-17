import {$,all,fr,t,slug,work,esc,icon,n,get,link,update,csv,save,tabs,button,check,stat,dot,graph} from './common.js'
import {modelFor,frame} from './model.mjs'
import {insidePolygon,bands} from './Projection.mjs'
import {orbit} from './orbit.mjs'
import {labelRotation} from './rotation-controls.mjs'
import {mountGalacticStars} from './star-viewer.js'

const query=new URL(location.href).searchParams
const brown=slug==='bd-colors',gaia=slug==='gaia-cmd',dual=slug==='xyz-dual',solo=slug==='xyz',explorer=slug==='moca-explorer'
const aid=query.get('asso')||query.get('aid')||'BPMG', oid=query.get('oid')||query.get('moca_oid')
const options=new URLSearchParams({asso:aid,catalog:brown?'dwarfs':'association'})
if(oid)options.set('oid',oid)
work.innerHTML=`<div class="mv-card mv-detail" role="status">${t('Loading MOCAdb measurements…','Chargement des mesures de MOCAdb…')}</div>`
const data=await fetch('/api/studio/data?'+options).then(r=>r.ok?r.json():null).catch(()=>null)
if(!data?.ok){
 work.innerHTML=`<section class="mv-card mv-detail" role="alert">${t('The catalogue could not be loaded.','Le catalogue n’a pas pu être chargé.')} ${button('retry',t('Retry','Réessayer'))}</section>`
 $('#retry').onclick=()=>location.reload()
}else await init()
async function init(){
const rows=brown?data.d:data.a, letters='uvwxyz',planes=['uv','uw','vw','xy','xz','yz']
const diagnostics={prot:t('Rotation period (d)','Période de rotation (j)'),activity:t('Gaia activity','Activité Gaia'),li:'EW Li (mÅ)',ha:t('Hα emission (Å)','Émission Hα (Å)')}
const choices=brown?{color:t('Colour','Couleur'),j:'J',ks:'Kₛ'}:gaia?{cmd:'Gaia DR3',main:t('Field comparison','Comparaison au champ')}:dual?{pair:t('Linked 3D views','Vues 3D liées'),uv:'UV',xy:'XY'}:solo?{xyz:'XYZ · 3D',uvw:'UVW · 3D',xy:'XY',xz:'XZ',yz:'YZ',uv:'UV',uw:'UW',vw:'VW'}:{uv:'UV',uw:'UW',vw:'VW',xy:'XY',xz:'XZ',yz:'YZ',cmd:'Gaia DR3',prot:'Pᵣₒₜ',activity:t('Activity','Activité'),ha:'Hα',li:'Li',xyz:'XYZ · 3D',uvw:'UVW · 3D'}
const initial=query.get('view')||query.get('axes')?.toLowerCase()
let view=initial in choices||explorer&&initial==='all'?initial:Object.keys(choices)[0]
const classes=brown?{M:'#2469ad',L:'#b84c1b',T:'#8058ba',Y:'#286350'}:{BF:'#007c74',HM:'#3671c0',CM:'#ce672d',LM:'#9260b4',Target:'#bf305e'}
const type=r=>brown?(r.z[0]<10?'M':r.z[0]<20?'L':r.z[0]<30?'T':'Y'):r.k
const title=brown?t('Ultracool dwarfs','Naines ultrafroides'):aid==='BPMG'?t('β Pictoris moving group','Groupe en mouvement de β Pictoris'):aid
const byId=new Map(rows.map(r=>[r.id,r]))
let selected=new Set(),lasso=false,only=false,wheel=true,wide=false,models=true,field=!gaia,graphs=[],sample=rows,shown=rows
let pick=byId.get(+oid)||byId.get(brown?602:3674)||rows[0],page=0
const motion=orbit(undefined,{onRotationChange:()=>labelRotation($('#rotate'),motion.automatic)})
const ranges=new Map(),parts={},cameras={},contours={}
if(!brown)for(const kind of ['xyz','uvw']){
 parts[kind]=modelFor(kind,data).parts
 cameras[kind]=frame(rows.map(r=>({pos:position(r,kind)})).filter(r=>r.pos.every(Number.isFinite)),parts[kind])
}
const gaiaData=(gaia||explorer)?await get('gaia'):null
const activeClasses=Object.keys(classes).filter(k=>rows.some(r=>type(r)===k))
work.innerHTML=`<div class="mv-layout">
 <section class="mv-card mv-main">
 <div class="mv-bar"><div><h2 id="group-title">${esc(title)}</h2><p id="lab-caption"></p></div>
 <div class="mv-row">${button('export-csv','CSV','download')}${button('export-chart','SVG','download')}</div></div>
 <div class="mv-line lab-actions">${brown?'':`<form id="association-form"><input class="mv-input" id="association" list="associations" aria-label="Association" value="${esc(aid)}" required><datalist id="associations"></datalist><button class="mv-action" type="submit">${t('Load','Charger')}</button></form>`}
 ${explorer?button('panels',t('All panels','Tous les panneaux'),'grid'):''}
 ${button('lasso','Lasso')}${button('only',t('Isolate','Isoler'))}${button('clear',t('Clear','Effacer'))}<small role="status" id="marked"></small></div>
 <div class="mv-line" id="lab-tabs">${tabs(choices,view)}</div>
 <div id="plot-zone"></div><div class="mv-line mv-legend" id="legend"></div><div class="mv-footnote" id="note"></div></section>
 <aside class="mv-stack"><section class="mv-card mv-detail" id="object-info"></section>
 <section class="mv-card mv-detail"><div class="mv-row between"><h3>${t('Objects','Objets')}</h3><span class="mv-muted" id="number"></span></div>
 <input id="search-object" type="search" class="mv-input" placeholder="${t('Find by name, type or OID','Nom, type ou OID')}" aria-label="${t('Find an object','Trouver un objet')}">
 <div id="population" class="mv-row">${activeClasses.map(k=>`<button data-group="${k}" aria-pressed="true">${dot(classes[k])}${k==='Target'?t('Target','Cible'):k}</button>`).join('')}</div>
 <div id="catalog" class="mv-catalog"></div><div class="mv-row between" id="pager">${button('prev','←')}<small id="page"></small>${button('next','→')}</div></section></aside></div>`
if(!brown){
 const input=$('#association'),list=$('#associations')
 let timer,search
 async function suggestions(q){
  search?.abort()
  const req=search=new AbortController()
  try{
   const res=await fetch('/api/moca-explorer/associations/search?q='+encodeURIComponent(q),{signal:req.signal})
   if(!res.ok||req.signal.aborted)return
   const {options=[]}=await res.json()
   const current=options.find(x=>x.value===aid)
   if(current&&aid!=='BPMG')$('#group-title').textContent=current.label
   if(!req.signal.aborted)list.replaceChildren(...options.map(a=>new Option(a.label,a.value)))
  }catch{/* Manual AID entry remains available without suggestions. */}
 }
 input.oninput=()=>{clearTimeout(timer);search?.abort();timer=setTimeout(()=>suggestions(input.value.trim()),230)}
 input.onfocus=()=>{if(!list.children.length)suggestions(input.value.trim())}
 if(aid!=='BPMG')suggestions(aid)
 $('#association-form').onsubmit=e=>{e.preventDefault();const u=new URL(location.href);u.searchParams.set('asso',$('#association').value.trim());u.searchParams.delete('oid');u.searchParams.delete('moca_oid');location.assign(u)}
}
const zone=$('#plot-zone'),list=$('#catalog'),finite=Number.isFinite
function position(r,key){return key==='xyz'?r.v.slice(3):r.v.slice(0,3)}
function point(r,k){
 if(brown)return [r.z[0],k==='color'?r.z[1]:r[k]]
 if(k in diagnostics)return [r.z[0],k==='ha'&&finite(r.ha)?-r.ha:r[k]]
 if(planes.includes(k))return [...k].map(a=>r.v[letters.indexOf(a)])
 if(['xyz','uvw'].includes(k))return position(r,k)
 return r.z
}
function visibleOn(r,k){return k==='all'||k==='pair'&&['xyz','uvw'].some(a=>point(r,a).every(finite))||point(r,k).every(finite)}
function choose(r,scroll=true){
 if(!r)return
 pick=r;update({oid:r.id,view});if(scroll)page=Math.max(0,Math.floor(shown.indexOf(pick)/100))
 for(const g of graphs)g.select(r.id)
 details();catalog();draw()
}
function details(){
 const r=pick,info=$('#object-info')
 if(!r){info.innerHTML=`<h3>${t('No measurements match','Aucune mesure correspondante')}</h3>${button('restore',t('Reset filters','Réinitialiser les filtres'))}`;$('#restore').onclick=reset;return}
 const stats=brown?[['2MASS J',n(r.j,3)+' ± '+n(r.ej,3)],['2MASS Kₛ',n(r.ks,3)+' ± '+n(r.ek,3)],['J − Kₛ',n(r.z[1],3)+' ± '+n(Math.hypot(r.ej,r.ek),3)]]:[['BANYAN Σ',r.b==null?'—':n(r.b,1)+'%'],['BP − RP',n(r.z[0],3)],['Mɢ',n(r.z[1],3)],[t('Membership','Appartenance'),r.k==='Target'?'—':esc(r.k)]]
 info.innerHTML=`<div class="mv-eyebrow">${t('Selected object','Objet sélectionné')}</div><h2>${esc(r.n)}</h2>
 <p>OID ${r.id} · ${esc(r.sp||'—')}</p><div class="mv-stats ${brown?'single':''}">${stats.map(pair=>stat(...pair)).join('')}</div>
 ${brown?'':`<div class="mv-vectors">${['UVW','XYZ'].map((l,i)=>`<div><span>${l} <small>${i?'pc':'km/s'}</small></span><b>${r.v.slice(i*3,i*3+3).map(v=>n(v,2)).join(' · ')}</b></div>`).join('')}</div>`}
 <a class="mv-report" href="https://mocadb.ca/${fr?'fr':'en'}/search/results?search-query=oid(${r.id})&amp;search-type=star">${t('Open object report','Ouvrir la fiche')} ${icon('arrow')}</a>
 <a class="mv-report" href="${link('banyan-sigma','&oid='+r.id)}">BANYAN Σ ${icon('arrow')}</a>`
}
function catalog(){
 $('#number').textContent=shown.length+' / '+rows.length
 list.innerHTML=shown.slice(page*100,page*100+100).map(r=>`<button data-id="${r.id}" class="${selected.has(r.id)?'marked':''}" aria-pressed="${pick===r}">${dot(classes[type(r)])}<span>${esc(r.n)}</span><small>${esc(r.sp||'—')}</small></button>`).join('')
 $('#pager').hidden=shown.length<=100;$('#page').textContent=(page+1)+' / '+Math.ceil(shown.length/100)
 $('#prev').disabled=page===0;$('#next').disabled=(page+1)*100>=shown.length
}
$('#prev').onclick=()=>{page--;catalog();list.scrollTop=0}
$('#next').onclick=()=>{page++;catalog();list.scrollTop=0}
list.onclick=e=>{const b=e.target.closest('[data-id]');if(b)choose(byId.get(+b.dataset.id),false)}
function refresh(){
 const q=$('#search-object').value.toLowerCase().trim(),active=all('#population [aria-pressed=true]').map(b=>b.dataset.group)
 sample=rows.filter(r=>active.includes(type(r))&&[r.n,r.id,r.sp].join(' ').toLowerCase().includes(q))
 selected=new Set(sample.filter(r=>selected.has(r.id)).map(r=>r.id))
 if(!selected.size)only=false
 if(only)sample=sample.filter(r=>selected.has(r.id))
 shown=sample.filter(r=>visibleOn(r,view))
 if(!shown.includes(pick)&&!(oid&&pick?.id==oid&&sample.includes(pick)))pick=shown[0]
 page=Math.max(0,Math.floor(shown.indexOf(pick)/100))
 $('#marked').textContent=selected.size+' '+t('selected','sélectionnés')
 $('#only').disabled=$('#clear').disabled=!selected.size
 $('#only').setAttribute('aria-pressed',only)
 $('#export-csv').disabled=!sample.length
 for(const g of graphs){g.setRows(convert(g.kind));g.highlight(selected);g.select(pick?.id)}
 details();catalog();draw()
}
function reset(){
 $('#search-object').value='';selected.clear();only=false
 all('#population button').forEach(b=>b.setAttribute('aria-pressed','true'));refresh()
}
$('#search-object').oninput=refresh
all('#population button').forEach(b=>b.onclick=()=>{b.setAttribute('aria-pressed',b.getAttribute('aria-pressed')!=='true');refresh()})
$('#clear').onclick=()=>{selected.clear();refresh()}
$('#only').onclick=()=>{only=!only;refresh()}
function convert(kind){
 return sample.map(r=>({...r,pos:position(r,kind),color:selected.has(r.id)?'#ffdb7d':classes[type(r)]}))
}
function setLasso(on){
 lasso=on
 $('#lasso').setAttribute('aria-pressed',on)
 zone.classList.toggle('lasso',on)
 motion.enable(!lasso)
 if($('#rotate'))$('#rotate').disabled=lasso
 $('#lab-caption').textContent=on?t('Draw around stars. Shift adds, Alt removes. Escape exits the lasso.','Entourez des étoiles. Maj ajoute, Alt retire. Échap quitte le lasso.'):t('Select a point to inspect it.','Sélectionnez un point pour l’examiner.')
}
$('#lasso').onclick=()=>setLasso(!lasso)
let drag=null
function cancel(){drag?.shape.remove();drag=null}
document.addEventListener('keydown',e=>{if(e.key==='Escape'){cancel();setLasso(false)}})
zone.addEventListener('pointerdown',e=>{
 const panel=e.target.closest('.lab-panel')
 if(!lasso||!panel||e.button!==0||e.target.closest('button'))return
 e.preventDefault();e.stopPropagation()
 if(panel.querySelector('canvas'))motion.rest()
 panel.setPointerCapture(e.pointerId)
 const shape=document.createElementNS('http://www.w3.org/2000/svg','svg')
 shape.innerHTML='<polygon fill="#18af9c33" stroke="#008778" stroke-width="2" stroke-dasharray="5 2"/>'
 shape.classList.add('lasso-shape');panel.append(shape)
 const b=panel.getBoundingClientRect()
 drag={panel,shape,b,path:[[e.clientX-b.left,e.clientY-b.top]]}
},true)
zone.addEventListener('pointermove',e=>{
 if(!drag)return
 const {b,path,shape}=drag
 path.push([e.clientX-b.left,e.clientY-b.top])
 shape.firstChild.setAttribute('points',path.join(' '))
})
zone.addEventListener('pointercancel',cancel)
zone.addEventListener('pointerup',e=>{
 if(!drag)return
 const {panel,path}=drag
 cancel()
 if(path.length<3)return
 const hits=(panel.points?.()||[]).filter(([x,y])=>insidePolygon(x,y,path))
 if(!e.shiftKey&&!e.altKey)selected.clear()
 for(const [,,id] of hits)e.altKey?selected.delete(id):selected.add(id)
 if(hits.length&&!e.altKey)pick=byId.get(hits[0][2])
 refresh()
})
zone.onclick=e=>{
 const single=e.target.closest('[data-expand]')?.dataset.expand
 if(single){change(single);return}
 const id=e.target.closest('[data-id]')?.dataset.id
 if(id&&!lasso)choose(byId.get(+id))
}
function change(k){
 view=k;update({view});render()
}
all('[data-tab]').forEach(b=>b.onclick=()=>change(b.dataset.tab))
if(explorer)$('#panels').onclick=()=>change(view==='all'?'uv':'all')
function render(){
 cancel();graphs.forEach(g=>g.destroy());graphs=[]
 const multi=view==='all', keys=multi?Object.keys(choices):view==='pair'?['xyz','uvw']:[view]
 const sky=keys.filter(k=>k==='xyz'||k==='uvw')
 if(explorer)$('#panels').setAttribute('aria-pressed',multi)
 $('.mv-layout').classList.toggle('overview',multi)
 $('#lab-tabs').hidden=multi
 all('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===view))
 zone.className=multi?'lab-grid':view==='pair'?'lab-pair':''
 zone.innerHTML=keys.map(k=>`<div>${multi?`<button data-expand="${k}">${choices[k]} ↗</button>`:''}<div class="lab-panel" id="chart-${k}" data-panel="${k}">${sky.includes(k)?`<canvas aria-label="${k.toUpperCase()}" id="sky-${k}"></canvas><strong>${k.toUpperCase()} · ${k==='xyz'?'pc':'km/s'}</strong>`:''}</div></div>`).join('')
 $('#export-chart').hidden=!!sky.length
 $('#legend').innerHTML=(sky.length?button('minus','−')+button('plus','+')+check('rotate',t('Auto rotate','Rotation automatique'),motion.automatic)+check('wheel',t('Wheel zoom','Zoom à la molette'),wheel):'')+
 (keys.length>sky.length?check('overlay',brown?t('Uncertainties','Incertitudes'):gaia?t('Sequences','Séquences'):t('Models','Modèles'),models)+
 (gaia||keys.includes('cmd')?check('field',t('Field stars','Étoiles du champ'),field):'')+button('extent',t('Fit all points','Tout afficher')):'')+button('reset',t('Reset view','Réinitialiser la vue'))
 $('#note').textContent=(data.missing_target?t('No matching measurements for the requested star. ','Aucune mesure correspondante pour l’étoile demandée. '):'')+(data.truncated?t('Row limit reached. ','Limite de lignes atteinte. '):'')+(brown?t('2MASS J and Kₛ with adopted spectral types from M7 onward.','Mesures 2MASS J et Kₛ avec types spectraux adoptés à partir de M7.'):t('Each panel shows only objects with the required measurements. The lasso links them by OID.','Chaque panneau affiche les objets ayant les mesures requises. Le lasso les relie par leur OID.'))
 if(!brown&&parts.xyz.length)$('#note').textContent+=t(' BANYAN Σ contours enclose 68%, 95% and 99% of projected probability.',' Les contours de BANYAN Σ délimitent 68 %, 95 % et 99 % de la probabilité projetée.')
 for(const k of sky){
   const cam=cameras[k]
   const g=mountGalacticStars($('#sky-'+k),convert(k),{panorama:k==='xyz'?'/static/images/eso0932a.jpg':null,locale:fr?'fr':'en',axisNames:k.toUpperCase(),unit:k==='xyz'?'pc':'km/s',originLabel:k==='xyz'?t('Sun','Soleil'):'0',center:cam.center,scale:cam.close,
     orbit:motion,canZoom:()=>wheel,onSelect:s=>s&&choose(byId.get(s.id))})
   g.kind=k;graphs.push(g);$('#chart-'+k).points=g.points
 }
 if(sky.length){
  labelRotation($('#rotate'),motion.automatic)
  $('#rotate').onchange=e=>motion.setAuto(e.target.checked)
  $('#wheel').onchange=e=>wheel=e.target.checked
  $('#plus').onclick=()=>graphs.forEach(g=>g.zoom(1.35))
  $('#minus').onclick=()=>graphs.forEach(g=>g.zoom(1/1.35))
 }
 $('#reset').onclick=()=>{wide=false;ranges.clear();graphs.forEach(g=>{g.reset();g.select(pick?.id)});draw()}
 if($('#extent'))$('#extent').onclick=()=>{wide=true;ranges.clear();graphs.forEach(g=>g.fitAll());draw()}
 if($('#overlay'))$('#overlay').onchange=e=>{models=e.target.checked;draw()}
 if($('#field'))$('#field').onchange=e=>{field=e.target.checked;draw()}
 setLasso(lasso);refresh()
}
function extent(values,defaults){
 if(!values.length)return defaults
 const a=Math.min(...values),b=Math.max(...values),pad=(b-a)*.085||1
 return [a-pad,b+pad]
}
function draw(){
 for(const el of all('.lab-panel'))if(!el.querySelector('canvas'))paint(el,el.dataset.panel)
}
function paint(el,k){
 const cmd=['cmd','main'].includes(k),diag=k in diagnostics,plane=planes.includes(k),kind=letters.indexOf(k[0])<3?'uvw':'xyz'
 const points=sample.map(r=>[...point(r,k),r]).filter(([x,y])=>finite(x)&&finite(y))
 if(!points.length){el.innerHTML=`<div class="no-measurements">${t('No paired measurements','Aucune paire de mesures')}</div>`;el.points=()=>[];return}
 const xx=points.map(p=>p[0]),yy=points.map(p=>p[1])
 let x=extent(xx,[0,1]),y=extent(yy,[0,1]),xlabel='Gʙᴘ − Gʀᴘ (mag)',ylabel=diagnostics[k]||t('Absolute G (mag)','G absolu (mag)'),xtick
 if(brown){
  xlabel=t('Spectral type','Type spectral');ylabel=({color:'J − Kₛ',j:'J',ks:'Kₛ'})[k]+' (mag)'
  xtick=v=>v<10?'M'+n(v,1):v<20?'L'+n(v-10,1):v<30?'T'+n(v-20,1):'Y'+n(v-30,1)
  if(k!=='color')y.reverse()
 }else if(cmd){y.reverse()}
 else if(plane){
  const unit=kind==='uvw'?' (km/s)':' (pc)',[i,j]=[...k].map(a=>kind.indexOf(a)),cam=cameras[kind]
  xlabel=k[0].toUpperCase()+unit;ylabel=k[1].toUpperCase()+unit
  if(!wide&&parts[kind].length){
    const near=a=>[cam.center[a]-cam.close*1.18,cam.center[a]+cam.close*1.18]
    x=near(i);y=near(j)
  }
  if(models&&!contours[k])contours[k]=bands(parts[kind],i,j)
 }
 const bounds=[extent(xx,x),extent(yy,y)]
 if(ranges.has(k))[x,y]=ranges.get(k)
 const pinned=[]
 const project=graph(el,{x,y,xlabel,ylabel,xtick,isometric:plane,paint:({X,Y,path,xmin,xmax,ymin,ymax})=>{
  let lines=''
  if(cmd){
   if(field)lines+=`<path d="${gaiaData.dots.map(([a,b])=>'M'+X(a).toFixed(1)+' '+Y(b).toFixed(1)+'h.2').join('')}" stroke="#9aabbc" stroke-opacity=".5" stroke-width="2.6" stroke-linecap="round"/>`
   if(models)lines+=(aid==='BPMG'?`<path d="${path(gaiaData.bpmg)}" fill="none" stroke="#168a84" stroke-width="2.1"/>`:'')+`<path d="${path(gaiaData.field)}" fill="none" stroke="#607997" stroke-width="1.7" stroke-dasharray="6 4"/>`
  }else if(plane&&models){
   lines+=contours[k].map((ring,i)=>ring.map(points=>`<path d="${path(points)}Z" fill="#35b4ac" fill-opacity="${[.11,.075,.045][i]}" stroke="#09867e" stroke-opacity=".75" stroke-width="1.2" stroke-dasharray="${['none','6 3','2 3'][i]}"/>`).join('')).reverse().join('')
  }
  for(const [a,b,r] of points){
   if(a<xmin||a>xmax||b<Math.min(ymin,ymax)||b>Math.max(ymin,ymax))continue
   const px=X(a),py=Y(b),color=classes[type(r)],mark=selected.has(r.id)
   pinned.push([px,py,r.id])
   if(brown&&models){
    const e=k==='color'?Math.hypot(r.ej,r.ek):k==='j'?r.ej:r.ek
    lines+=`<path d="M${px} ${Y(b-e)}V${Y(b+e)}" stroke="${color}" stroke-opacity=".6"/>`
   }
   lines+=`<circle data-id="${r.id}" cx="${px}" cy="${py}" r="${mark?5:points.length>400?3.2:4.3}" fill="${color}" stroke="${mark?'#062644':'white'}" stroke-width="${mark?2:.8}" opacity="${selected.size&&!mark?.23:.93}"><title>${esc(r.n)} · ${n(a)} / ${n(b)}</title></circle>`
  }
  if(pick&&point(pick,k).every(finite)){const [a,b]=point(pick,k);lines+=`<circle cx="${X(a)}" cy="${Y(b)}" r="9" stroke="#071b39" stroke-width="2.2" fill="none" pointer-events="none"/>`}
  return lines
 }})
 el.points=()=>pinned
 el.onwheel=e=>{
  if(lasso)return
  e.preventDefault()
  const mag=Math.exp(Math.max(-.45,Math.min(.45,e.deltaY*.002)))
  const range=[x,y].map(([a,b],i)=>{
    const [lo,hi]=bounds[i],span=Math.min(hi-lo,Math.max((hi-lo)*1e-5,Math.abs(a-b)*mag))
    const start=Math.min(hi-span,Math.max(lo,(a+b-span)/2))
    return a<b?[start,start+span]:[start+span,start]
  })
  ranges.set(k,range);paint(el,k)
 }
}
$('#export-chart').onclick=()=>save($('.mv-chart').outerHTML,slug+'-'+view+'.svg','image/svg+xml')
$('#export-csv').onclick=()=>csv([['moca_oid','designation','spectral_type',...(brown?['J_mag','e_J','Ks_mag','e_Ks','J-Ks','e_J-Ks']:['mtid','BANYAN_percent','U_kms','V_kms','W_kms','X_pc','Y_pc','Z_pc','BP-RP','M_G','rotation_days','gaia_activity','EW_Li_mA','EW_Halpha_A'])],...sample.filter(r=>!selected.size||selected.has(r.id)).map(r=>[r.id,r.n,r.sp,...(brown?[r.j,r.ej,r.ks,r.ek,r.z[1],Math.hypot(r.ej,r.ek)]:[r.k,r.b,...r.v,...r.z,r.prot,r.activity,r.li,r.ha])])],slug+'-'+(brown?'2mass':aid))
window.addEventListener('moca-appearance',draw)
new ResizeObserver(draw).observe(zone)
render()
}
