import {t,n,esc,graph,check,tabs} from './common.js'
import {orbit} from './orbit.mjs'
import {labelRotation} from './rotation-controls.mjs'
import {mountGalacticStars} from './star-viewer.js'
import {modelFor,frame} from './model.mjs'
import {bands} from './Projection.mjs'
import {contours} from './Contours.mjs'

const scale=(a,s)=>a.map(v=>v*s),add=(...vs)=>vs.reduce((a,b)=>a.map((v,i)=>v+b[i])),norm=p=>Math.hypot(...p)
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const coords=(v,c)=>dot(c,v)/(dot(v,v)||1)
function target(g,space,cam){
 const {position,tangent,radial,rv,distance:d}=g
 const xyz=space==='xyz'
 const fixed=xyz?scale(position,d??0):add(scale(tangent,d??0),scale(radial,rv??0))
 const dir=xyz?position:tangent
 const depth=d===null&&norm(dir)>1e-12, speed=!xyz&&rv===null
 const p=add(cam.center,scale(fixed,-1))
 const base=add(fixed,scale(dir,depth?Math.max(0,coords(dir,p)):0),scale(radial,speed?coords(radial,p):0))
 const span=Math.max(cam.close,norm(add(base,scale(cam.center,-1)))*1.1,.5)
 const maxD=depth?Math.max(0,coords(dir,p))+3*span/norm(dir):0
 const maxR=speed?Math.abs(coords(radial,p))+3*span:0
 const at=(s,v)=>add(fixed,scale(dir,s),scale(radial,v))
 const shape=depth&&speed?[at(0,-maxR),at(maxD,-maxR),at(maxD,maxR),at(0,maxR)]:
 depth?[fixed,at(maxD,0)]:speed?[at(0,-maxR),at(0,maxR)]:[fixed]
 const text=depth&&speed?t('Possible velocities · unknown distance and RV (half-plane, d > 0)','Vitesses possibles · distance et VR inconnues (demi-plan, d > 0)'):
 depth?t('Unknown distance · ray, d > 0','Distance inconnue · demi-droite, d > 0'):
 speed?t('Unknown radial velocity · line','Vitesse radiale inconnue · droite'):
 xyz?t('Position from the input distance','Position selon la distance fournie'):t('Velocity from measured inputs','Vitesse déduite des mesures')
 return {shape,span,text}
}
const model=(row,space)=>{
 const labels=[...space],offset=space==='xyz'?0:3
 return modelFor(space,{components:row.components.map(c=>{
  const data={coeff_amplitude:c.weight||1}
  labels.forEach((l,i)=>{data[l+'_cen']=c.mean[i+offset];labels.forEach((m,j)=>data[l+m+'_covar']=c.covariance[i+offset][j+offset])})
  return data
 })}).parts
}
function paintTarget(ctx,project,shape){
 const pts=shape.map(p=>project(...p))
 ctx.save();ctx.strokeStyle='#ffbd60';ctx.lineWidth=2.5;ctx.fillStyle='#ffbc5940'
 ctx.beginPath()
 for(const [x,y] of pts)ctx.lineTo(x,y)
 if(pts.length===4){ctx.closePath();ctx.fill()}
 if(pts.length===1){
  ctx.arc(pts[0][0],pts[0][1],6,0,2*Math.PI);ctx.fillStyle='#ffbe60';ctx.fill()
  ctx.strokeStyle='#fff';ctx.lineWidth=2
 }
 ctx.stroke();ctx.restore()
}
let last,kind='uvw',zoom=true
const motion=orbit(undefined,{onRotationChange:()=>labelRotation(document.getElementById('b-rotate'),motion.automatic)})
export function compare(host,result){
 last?.()
 const matches=result.matches
 if(!matches?.length){host.textContent=t('No association passed the distance filter.','Aucune association ne satisfait au filtre de distance.');return}
 const views={uvw:'UVW · 3D',xyz:'XYZ · 3D',uv:'UV',uw:'UW',vw:'VW',xy:'XY',xz:'XZ',yz:'YZ'}
 const pct=x=>x===0?'0%':x<.01?x.toExponential(1)+'%':n(x,2)+'%'
 host.innerHTML=`<div class="b-models" role="group" aria-label="Associations">${matches.map((r,i)=>`<button data-model="${i}">${esc(r.hypothesis)} <b>${pct(r.probability_pct)}</b></button>`).join('')}</div>
 ${tabs(views,kind)}<div id="model-space"></div><div class="match-note"></div>
 <div class="b-camera">${check('b-rotate',t('Auto rotate','Rotation automatique'),motion.automatic)}${check('b-wheel',t('Wheel zoom','Zoom à la molette'),zoom)}
 <button id="b-reset">${t('Reset','Réinitialiser')}</button></div>`
 const $=s=>host.querySelector(s),box=$('#model-space')
 let selected=0,panel,draw,outline,amount=1
 const ro=new ResizeObserver(()=>draw?.());ro.observe(box)
 last=()=>{ro.disconnect();panel?.destroy()}
 function show(){
  panel?.destroy();panel=draw=undefined;amount=1;box.onwheel=null
  for(const b of host.querySelectorAll('[data-model]'))b.setAttribute('aria-pressed',Number(b.dataset.model)===selected)
  for(const b of host.querySelectorAll('[data-tab]'))b.setAttribute('aria-pressed',b.dataset.tab===kind)
  const row=matches[selected],space='xyz'.includes(kind[0])?'xyz':'uvw',unit=space==='xyz'?'pc':'km/s'
  const parts=model(row,space),cam=frame([],parts),{shape,text,span}=target(result.geometry,space,cam)
  $('.match-note').textContent=`${row.hypothesis} · ${unit}   /   ${text}   ·   ${t('Model','Modèle')} 68 / 95 / 99 %`
  $('#b-rotate').parentElement.hidden=kind.length!==3
  if(kind.length===3){
   box.innerHTML='<canvas></canvas>'
   const layers=contours(parts)
   panel=mountGalacticStars($('canvas'),[],{panorama:space==='xyz'?'/static/images/eso0932a.jpg':null,originLabel:space==='xyz'?t('Sun','Soleil'):'0',
    center:cam.center,scale:span*1.17,fitExtent:span*1.17,orbit:motion,canZoom:()=>zoom,
    axisNames:space.toUpperCase(),unit,paintModel(ctx,project){
      ctx.save();ctx.strokeStyle='#74e8d3'
      layers.forEach((layer,i)=>{
        ctx.beginPath();ctx.globalAlpha=[.46,.26,.14][i]
        for(let k=0;k<layer.length;k+=6){
         const [x,y]=project(layer[k],layer[k+1],layer[k+2]),[a,b]=project(layer[k+3],layer[k+4],layer[k+5])
         ctx.moveTo(x,y);ctx.lineTo(a,b)
        }
        ctx.stroke()
      })
      ctx.restore();paintTarget(ctx,project,shape)
    }})
  }else{
   const [i,j]=[...kind].map(c=>space.indexOf(c)),loops=bands(parts,i,j),pairs=shape.map(p=>[p[i],p[j]])
   draw=()=>{
    const r=span*1.17*amount,range=a=>[cam.center[a]-r,cam.center[a]+r]
    graph(box,{x:range(i),y:range(j),isometric:true,xlabel:kind[0].toUpperCase()+' ('+unit+')',ylabel:kind[1].toUpperCase()+' ('+unit+')',
     paint:({X,Y,path})=>loops.map(layer=>layer.map(ring=>`<path d="${path(ring)}Z" stroke="#00877b" fill="#0b958c1c"/>`).join('')).join('')+(pairs.length===1?`<circle cx="${X(pairs[0][0])}" cy="${Y(pairs[0][1])}" r="6" stroke="#82350c" fill="#ffad43"/>`:`<path d="${path(pairs)}${pairs.length===4?'Z':''}" stroke="#c76218" stroke-width="2.5" fill="#ee932440"/>`)})
   }
   box.onwheel=e=>{if(zoom){e.preventDefault();amount=Math.min(1,Math.max(.015,amount*Math.exp(e.deltaY*.002)));draw()}}
   draw()
  }
 }
 host.querySelectorAll('[data-model]').forEach(b=>b.onclick=()=>{selected=Number(b.dataset.model);show()})
 host.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{kind=b.dataset.tab;show()})
 $('#b-reset').onclick=()=>{if(panel)motion.reset();show()}
 labelRotation($('#b-rotate'),motion.automatic)
 $('#b-rotate').onchange=e=>motion.setAuto(e.target.checked)
 $('#b-wheel').onchange=e=>zoom=e.target.checked
 show()
}
