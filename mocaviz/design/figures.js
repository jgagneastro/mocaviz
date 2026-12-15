(()=>{
'use strict'
const root=document.documentElement,tool=root.dataset.tool,fr=root.lang==='fr'
const states=new WeakMap(), cameras=new WeakMap()
const span=a=>Math.abs(a[1]-a[0])
const copyRanges=el=>Object.fromEntries(Object.keys(el._fullLayout||{}).filter(k=>/^[xy]axis\d*$/.test(k)&&el._fullLayout[k].range?.every(Number.isFinite)).map(k=>[k,el._fullLayout[k].range.slice()]))
function extent(g){
 const layout=g._fullLayout,raw=copyRanges(g),data={},points=[]
 const spectral=tool==='spectra'&&g.id==='spe-plot'
 for(const t of g._fullData||[]){
  // Spectra have a transparent second trace for box selection. It
  // represents the same measurements and must not count toward the floor.
  if(t.visible!==true||!/^scatter(gl)?$/.test(t.type)||t.mode==='markers'&&t.marker?.opacity===0)continue
  const axes=['x','y'].map(k=>k+'axis'+(t[k+'axis']||k).slice(1))
  if(axes.some(k=>!raw[k]))continue
  for(let j=0;j<Math.min(t.x?.length||0,t.y?.length||0);j++){
   if(t.x[j]==null||t.y[j]==null)continue
   const x=layout[axes[0]].d2l(t.x[j]),y=layout[axes[1]].d2l(t.y[j])
   if(!Number.isFinite(x)||!Number.isFinite(y))continue
   if(spectral&&t.customdata?.[j]?.specid)points.push([x,y])
   for(let i=0;i<2;i++){
    const value=i?y:x
    const pair=data[axes[i]]??=[value,value]
    if(value<pair[0])pair[0]=value
    if(value>pair[1])pair[1]=value
   }
  }
 }
 for(const [axis,pair] of Object.entries(raw)){
  const bounds=data[axis]
  if(!bounds||!span(bounds))continue
  // The spectral domain runs from the first to the last wavelength, even
  // when the plot was re-rendered while zoomed in.
  if(spectral&&axis==='xaxis'){raw[axis]=bounds.slice();continue}
  const pad=span(bounds)*.055
  let full=[bounds[0]-pad,bounds[1]+pad]
  if(pair[0]>pair[1])full.reverse()
  if(tool==='spectral-index-explorer'||span(bounds)>span(pair)||span(pair)>span(bounds)*1.45)raw[axis]=full
 }
 return {raw,points,data}
}
function count(points,r){
 if(!r.xaxis||!r.yaxis)return Infinity
 const [a,b]=r.xaxis,[c,d]=r.yaxis
 let n=0
 for(const [x,y] of points)if((x-a)*(x-b)<=0&&(y-c)*(y-d)<=0&&++n>5)break
 return n
}
// A symmetric zoom can cross two samples at once. Keep the five
// closest to the requested window, moving one edge between adjacent
// samples only if they are actually separable along the zoomed axis.
function finishZoom(points,range,requested,previous){
 if(count(points,range)<=5)return range
 const inside=points.filter(p=>['xaxis','yaxis'].every((k,i)=>{
    const [a,b]=range[k]
    return (p[i]-a)*(p[i]-b)<=0
 }))
 for(const [i,k] of ['xaxis','yaxis'].entries()){
   if(span(requested[k])>=span(previous[k]))continue
   const vals=inside.map(row=>row[i]).sort((a,b)=>a-b)
   const reversed=range[k][0]>range[k][1]
   const [a,b]=reversed?[...range[k]].reverse():range[k]
   const center=(requested[k][0]+requested[k][1])/2
   const choices=[]
   for(let j=0;j+5<=vals.length;j++){
     if(vals[j-1]===vals[j]||vals[j+4]===vals[j+5])continue
     const left=j?(vals[j-1]+vals[j])/2:a
     const right=j+5===vals.length?b:(vals[j+4]+vals[j+5])/2
     choices.push({left,right,dist:Math.abs((left+right)/2-center)})
   }
   if(choices.length){
     const {left,right}=choices.reduce((a,b)=>a.dist<b.dist?a:b)
     const next={...range,[k]:reversed?[right,left]:[left,right]}
     if(count(points,next)===5)return next
   }
 }
 return range
}
function clampZoom(g,s){
 if(s.busy||!g._fullLayout)return
 const r=copyRanges(g),last=s.previous,current={...r},patch={}
 let growing=false,shrinking=false
 for(const [k,a] of Object.entries(r)){
   const full=s.raw[k]
   if(!full||!last[k]||g._fullLayout[k].fixedrange)continue
   if(span(a)>span(last[k])*1.000001)growing=true
   if(span(a)<span(last[k])*.999999)shrinking=true
   if(span(a)>span(full)*.999999&&span(a)>span(last[k]))current[k]=full
 }
 // The spectral viewer fits the flux axis to the visible wavelengths.
 // Its independent y relayout must never alter the wavelength zoom floor.
 const autoY=s.points.length&&g._fullLayout.yaxis.fixedrange
 if(autoY&&shrinking){
   const allY=[-Infinity,Infinity]
   const proposed={...current,yaxis:allY},old={...last,yaxis:allY}
   if(count(s.points,old)<=5)current.xaxis=old.xaxis
   else if(count(s.points,proposed)<5){
     let left=0,right=1,ok=old
     for(let i=0;i<42;i++){
       const f=(left+right)/2
       const mid={xaxis:proposed.xaxis.map((x,j)=>old.xaxis[j]*(1-f)+x*f),yaxis:allY}
       if(count(s.points,mid)>=5){left=f;ok=mid}else right=f
     }
     current.xaxis=finishZoom(s.points,ok,proposed,old).xaxis
   }
 }else if(shrinking&&!growing&&s.points.length&&(count(s.points,last)<=5||count(s.points,current)<5)){
   let lo=0,hi=1,ok={...last}
   if(count(s.points,last)>5)for(let i=0;i<44;i++){
     const f=(lo+hi)/2
     const mid=Object.fromEntries(Object.entries(current).map(([k,v])=>[k,v.map((a,j)=>last[k][j]*(1-f)+a*f)]))
     if(count(s.points,mid)>=5){lo=f;ok=mid}else hi=f
   }
   Object.assign(current,finishZoom(s.points,ok,r,last))
 }
 for(const [k,a] of Object.entries(current))if(a.some((x,i)=>Math.abs(x-r[k][i])>1e-10))patch[k+'.range']=a
 s.previous=current
 if(!Object.keys(patch).length)return
 s.busy=true
 Promise.resolve(Plotly.relayout(g,patch)).finally(()=>s.busy=false)
}
async function cameraControls(g){
 const old=cameras.get(g)
 if(old?.box.isConnected){old.refresh();return}
 if(!g._fullLayout?.scene?.camera)return
 old?.destroy()
 const {plotMotion}=await import('./plot-motion.mjs')
 if(g.isConnected&&g._fullLayout?.scene?.camera&&!cameras.get(g)?.box.isConnected)cameras.set(g,plotMotion(g))
}
function attach(g){
 if(!g?.on)return
 cameraControls(g)
 const prev=states.get(g)
 if(prev)g.removeListener?.('plotly_relayout',prev.fn)
 const state={...extent(g),previous:copyRanges(g)}
 if(!prev&&tool==='spectra'&&g.id==='spe-plot')g.on('plotly_restyle',([change])=>{
   if(change?.visible!==undefined)attach(g)
 })
 if(!prev)g.addEventListener('wheel',e=>{
   const s=states.get(g)
   if(!s||!g._fullLayout||g._fullLayout.scene?.camera||!e.deltaY)return
   const r=copyRanges(g)
   const axes=Object.keys(s.data).filter(k=>r[k]&&!g._fullLayout[k].fixedrange)
   if(!axes.length)return
   const full=axes.every(k=>Math.min(...r[k])<=s.data[k][0]&&Math.max(...r[k])>=s.data[k][1])
   const windowRange=g._fullLayout.yaxis?.fixedrange?{...r,yaxis:[-Infinity,Infinity]}:r
   const floor=s.points.length&&count(s.points,windowRange)<=5
   if(e.deltaY>0&&full||e.deltaY<0&&floor){e.stopImmediatePropagation();e.preventDefault()}
 },{capture:true,passive:false})
 state.fn=e=>{if(e&&Object.keys(e).some(k=>/^[xy]axis\d*\.(range|autorange)/.test(k)))clampZoom(g,state)}
 g.on('plotly_relayout',state.fn);states.set(g,state)
}
// Retain the scientific encodings and original marker dimensions when
// changing the style in place. Never rebuild a user's analysis or selection.
const originals=new WeakMap()
const supportsMarkers=t=>/^scatter/.test(t.type||'scatter')&&t.mode?.includes('markers')
function remember(g,traces,layout,three){
 if(!g)return
 const axes={}
 for(const k of Object.keys(layout).filter(k=>/^[xy]axis\d*$/.test(k))){
  const a=layout[k]||{}
  axes[k]={gridcolor:a.gridcolor,zerolinecolor:a.zerolinecolor,showgrid:a.showgrid}
 }
 const markers=[]
 traces.forEach((t,i)=>{
  if(!supportsMarkers(t))return
  const m=t.marker||{}
  if(m.symbol&&m.symbol!=='circle')return
  markers.push({i,size:Number.isFinite(m.size)?m.size:null,symbol:m.symbol||'circle',type:t.type})
 })
 originals.set(g,{markers,axes,three,bg:layout.plot_bgcolor,font:layout.font?.family})
}
let lastPlot=document.documentElement.dataset.mocaScatter
window.addEventListener('moca-appearance',()=>{
 const id=document.documentElement.dataset.mocaScatter
 if(id===lastPlot||!window.Plotly)return
 lastPlot=id
 const p=window.mocaAppearance?.plot
 for(const g of document.querySelectorAll('.js-plotly-plot')){
  const prev=originals.get(g)
  if(!prev||!g.data?.length||!g._fullLayout)continue
  const layout={'font.family':p?.font??prev.font??null}
  if(!prev.three)layout.plot_bgcolor=p?.bg??prev.bg??null
  for(const [k,a] of Object.entries(prev.axes)){
   layout[k+'.gridcolor']=p?.grid??a.gridcolor??null
   layout[k+'.zerolinecolor']=p?.line??a.zerolinecolor??null
   layout[k+'.showgrid']=p?p.grid!=='transparent':a.showgrid??null
  }
  const m=prev.markers.filter(t=>g.data[t.i]?.type===t.type||(!t.type&&g.data[t.i]))
  if(!m.length){Plotly.relayout(g,layout);continue}
  const update={'marker.symbol':m.map(t=>p?.symbol||t.symbol)}
  if(m.every(t=>t.size!=null))update['marker.size']=m.map(t=>t.size*(p?.size||1))
  Plotly.update(g,update,layout,m.map(t=>t.i))
 }
})
function install(){
 if(!window.Plotly||Plotly.studioLimits)return
 Plotly.studioLimits=true
 for(const name of ['newPlot','react']){
  const native=Plotly[name]
  Plotly[name]=function(node,data,layout={},config={},...other){
   if(!Array.isArray(data))return native.apply(this,arguments)
   const three=data.some(t=>['scatter3d','mesh3d','surface'].includes(t.type))
   const scrollZoom=three||['astrometry','spectral-index-explorer','spectra'].includes(tool)||config?.scrollZoom
   const g=typeof node==='string'?document.getElementById(node):node
   const camera=three&&cameras.get(g)?.camera
   if(camera)layout={...layout,scene:{...layout.scene,camera}}
   remember(g,data,layout,three)
   const style=window.mocaAppearance?.plot
   if(style){
    layout={...layout}
    for(const k of Object.keys(layout).filter(k=>/^[xy]axis\d*$/.test(k))){
      layout[k]={...layout[k],gridcolor:style.grid,zerolinecolor:style.line,showgrid:style.grid!=='transparent'}
    }
    if(!three)layout.plot_bgcolor=style.bg
    layout.font={...layout.font,family:style.font}
    data=data.map(t=>{
     if(!supportsMarkers(t))return t
     const marker={...t.marker}
     if(!marker.symbol||marker.symbol==='circle')marker.symbol=style.symbol
     if(!Array.isArray(marker.size)&&Number.isFinite(marker.size))marker.size*=style.size
     if(!marker.line?.width)marker.line={width:style.width,color:style.line}
     return {...t,marker}
    })
   }
   const res=native.call(this,node,data,layout,{...config,scrollZoom,displaylogo:false},...other)
   if(scrollZoom||cameras.has(g))Promise.resolve(res).then(()=>attach(g))
   return res
  }
 }
}
install()
document.addEventListener('DOMContentLoaded',install)
})()
