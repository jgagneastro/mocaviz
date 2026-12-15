(()=>{
'use strict'
const root=document.documentElement,fr=root.lang==='fr',t=(a,b)=>fr?b:a
if(document.body?.hasAttribute('data-classic'))return
const sites=[
 [t('Observatory','Observatoire'),'Inter','#09172d','#006f70','#55e3cf','#f3f6fa','Inter,system-ui',15],
 [t('Field notes','Carnet de terrain'),'Georgia','#303b30','#476335','#d2e99c','#f7f5ec','Georgia,serif',6],
 [t('Orbit','Orbite'),'Avenir Next','#192352','#414eb5','#9edfff','#f2f4ff','"Avenir Next",Verdana,sans-serif',23],
 [t('Solar','Solaire'),'Trebuchet MS','#45252c','#a33923','#ffc990','#fff5ec','"Trebuchet MS",Arial,sans-serif',10],
 [t('Meridian','Méridien'),'Helvetica Neue','#132c3c','#145997','#85d8fc','#edf3f5','"Helvetica Neue",Arial,sans-serif',2],
 [t('Twilight','Crépuscule'),'Palatino','#302243','#784185','#f8c2e5','#f9f3fa','Palatino,"Book Antiqua",serif',17]
]
const plots=[
 [t('Classic','Classique'),'circle','#ffffff','#dce6f0','#8193ac',1,.8,'Inter,Arial'],
 [t('Journal','Revue'),'circle-open','#fffdf8','#ece7dc','#343a41',1.12,1.5,'Georgia'],
 [t('Blueprint','Plan bleu'),'square','#edf7ff','#c9dfee','#245881',.96,.85,'Menlo,monospace'],
 [t('Fine grain','Grain fin'),'circle','#f6faf9','transparent','#3b675d',.72,0,'Helvetica,Arial'],
 [t('Prism','Prisme'),'diamond','#faf6ff','#e1d9ee','#624284',1.25,.9,'Avenir Next,Arial'],
 [t('Precision','Précision'),'cross','#fff','#e3e6eb','#1c3148',1.07,1,'Verdana']
]
const website='mocaTheme',scatter='mocaScatter',solar=3
const isViz=root.hasAttribute('data-view')||root.hasAttribute('data-workspace')
const sharedDomain=['mocadb.ca','www.mocadb.ca','dataviz.mocadb.ca'].includes(location.hostname)?'; Domain=mocadb.ca':''
function cookie(key){
 try{return document.cookie.split(/;\s*/).find(p=>p.startsWith(key+'='))?.split('=')[1]}catch{return undefined}
}
function setCookie(key,value,seconds){
 try{
  document.cookie=key+'='+value+'; Path=/; SameSite=Lax; Max-Age='+seconds+sharedDomain+(location.protocol==='https:'?'; Secure':'')
  return cookie(key)===String(value)
 }catch{return false}
}
// Only MOCAdb renders the signed-in page class. Share a temporary palette
// number with MOCAviz, kept separate from both explicit preferences.
const signedIn=root.classList.contains('is-logged-in')
if(!isViz){
 const previous=cookie('mocaBaseTheme')
 if(signedIn&&previous!==String(solar))setCookie('mocaBaseTheme',solar,6*3600)
 if(!signedIn&&previous!=null)setCookie('mocaBaseTheme','',0)
}
const defaultSite=()=> (isViz?(root.hasAttribute('data-moca-session')||cookie('mocaBaseTheme')===String(solar)):signedIn)?solar:0
function read(key,fallback){
 const linked=new URLSearchParams(location.search).get(key)
 if(/^[0-5]$/.test(linked))return Number(linked)
 const shared=cookie(key)
 // A reset on one origin must override an old local copy on the other.
 try{
  if(shared==='auto')localStorage.removeItem(key)
  else if(/^[0-5]$/.test(shared)&&localStorage.getItem(key)!==shared)localStorage.setItem(key,shared)
 }catch{}
 if(shared==='auto')return fallback
 if(/^[0-5]$/.test(shared))return Number(shared)
 try{
  const stored=localStorage.getItem(key)
  if(/^[0-5]$/.test(stored))return Number(stored)
 }catch{}
 return fallback
}
function remember(key,value){
 const url=new URL(location.href)
 if(url.searchParams.has(key)){
  url.searchParams.delete(key)
  history.replaceState(history.state,'',url)
 }
 const shared=setCookie(key,value??'auto',31536000)
 try{
  if(value==null)localStorage.removeItem(key)
  else localStorage.setItem(key,String(value))
  return true
 }catch{return shared}
}
let site=read(website,defaultSite()),plot=read(scatter,0)
const style=()=>{
 const [label,symbol,bg,grid,line,size,width,font]=plots[plot]
 return {label,symbol,bg,grid,line,size,width,font}
}
function apply(){
 const [,,nav,accent,mint,paper,font,radius]=sites[site]
 root.dataset.mocaTheme=site;root.dataset.mocaScatter=plot
 const vars={'--sky':nav,'--night':nav,'--navy':nav,'--sea':root.dataset.view||root.hasAttribute('data-workspace')?mint:accent,'--mint':mint,'--teal':accent,'--wash':paper,'--mv-bg':paper,'--ink':nav,'--radius':radius+'px','--font':font,'--moca-heading':font,'--moca-accent':accent,'--moca-paper':paper,'--moca-nav':nav}
 for(const [k,v] of Object.entries(vars))site?root.style.setProperty(k,v):root.style.removeProperty(k)
 const point=style()
 for(const k of ['bg','grid','line','size','width','font'])root.style.setProperty('--scatter-'+k,point[k])
 window.mocaAppearance={site,plot:plot?point:null}
 window.dispatchEvent(new Event('moca-appearance'))
}
apply()
window.refreshMocaTheme=(nextSite,nextPlot)=>{
 if(!sites[nextSite]||!plots[nextPlot]||(site===nextSite&&plot===nextPlot))return
 site=nextSite;plot=nextPlot;apply()
}
function preview(p,i){
 const [label,symbol,bg,grid,line,size,width]=p
 const pts=[[14,31],[24,18],[28,26],[37,27],[50,12],[57,22],[61,14],[69,21],[78,9],[85,16]]
 const markers=pts.map(([x,y],j)=>{
  const c=j%3?'#087977':'#cd632f',r=3*size
  const d=symbol==='cross'?'M-3 -1H-1V-3H1V-1H3V1H1V3H-1V1H-3Z':symbol==='diamond'?'M0 -4L4 0 0 4 -4 0Z':symbol==='square'?'M-3 -3H3V3H-3Z':''
  return d?`<path transform="translate(${x} ${y})" d="${d}" fill="${c}" stroke="${line}" stroke-width=".5"/>`:`<circle cx="${x}" cy="${y}" r="${r}" fill="${i===1?'none':c}" stroke="${i===1?c:bg}" stroke-width="${width}"/>`
 }).join('')
 return `<svg viewBox="0 0 96 42" aria-hidden="true" style="background:${bg}"><path d="M6 8H94M6 18H94M6 28H94M25 2V37M48 2V37M71 2V37" stroke="${grid}" stroke-width=".6"/><path d="M6 2V37H94" fill="none" stroke="${line}"/>${markers}</svg>${label}`
}
function mount(){
 if(document.body.hasAttribute('data-classic')||root.hasAttribute('data-workspace'))return
 const container=document.querySelector('.mv-nav .mv-width,#header .account')
 if(!container)return
 const trigger=document.createElement('button'),dialog=document.createElement('dialog')
 trigger.id='moca-look';trigger.type='button';trigger.setAttribute('aria-label',t('Appearance','Apparence'));trigger.title=t('Appearance','Apparence')
 trigger.innerHTML=`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="8" cy="9" r="5"/><circle cx="16" cy="9" r="5"/><circle cx="12" cy="16" r="5"/></svg><span>${t('Style','Style')}</span>`
 container.insertBefore(trigger,container.querySelector('.mv-lang,.language'))
 dialog.id='moca-styles';dialog.setAttribute('aria-label',trigger.title)
 dialog.innerHTML=`<form method="dialog"><header><h2>${t('Appearance','Apparence')}</h2><button id="looks-close" aria-label="${t('Close','Fermer')}">×</button></header>
 <p id="looks-status" role="status">${t('Changes save automatically in this browser.','Vos choix sont enregistrés automatiquement dans ce navigateur.')}</p>
 <h3>${t('Website','Site Web')}</h3><div>${sites.map(([name,font,nav,accent,mint,paper],i)=>`<button type="button" data-site="${i}" style="background:${paper};color:${nav}"><i style="background:linear-gradient(90deg,${nav} 42%,${accent} 42% 76%,${mint} 76%)"></i><strong style='font-family:${sites[i][6]}'>${name}</strong><small>${font}</small></button>`).join('')}</div>
 <h3>${t('Scatterplots','Nuages de points')}</h3><div>${plots.map((p,i)=>`<button type="button" data-plot-style="${i}">${preview(p,i)}</button>`).join('')}</div>
 <footer><button type="button" id="looks-reset">${t('Use defaults','Par défaut')}</button><button id="looks-apply">${t('Done','Terminé')}</button></footer></form>`
 document.body.append(dialog)
 const status=dialog.querySelector('#looks-status')
 const mark=()=>{for(const b of dialog.querySelectorAll('[data-site],[data-plot-style]'))b.setAttribute('aria-pressed',b.hasAttribute('data-site')?site===+b.dataset.site:plot===+b.dataset.plotStyle)}
 function update(nextSite,nextPlot){
  window.refreshMocaTheme(nextSite,nextPlot)
  document.querySelector('.studio-workspace')?.contentWindow?.refreshMocaTheme?.(site,plot)
  mark()
 }
 trigger.onclick=()=>{mark();dialog.showModal()}
 const unsaved=new Set()
 function save(key,value){
  if(remember(key,value))unsaved.delete(key)
  else unsaved.add(key)
 }
 dialog.onclick=e=>{
  const b=e.target.closest('button');if(!b)return
  if(b.hasAttribute('data-site')){
   save(website,+b.dataset.site)
   update(+b.dataset.site,plot)
  }else if(b.hasAttribute('data-plot-style')){
   save(scatter,+b.dataset.plotStyle)
   update(site,+b.dataset.plotStyle)
  }else if(b.id==='looks-reset'){
   save(website,null);save(scatter,null)
   update(defaultSite(),0)
  }else return
  status.textContent=unsaved.size?t('This browser could not save your changes.','Ce navigateur n’a pas pu enregistrer vos choix.'):t('Saved in this browser.','Choix enregistrés dans ce navigateur.')
 }
 function restore(){
  update(unsaved.has(website)?site:read(website,defaultSite()),unsaved.has(scatter)?plot:read(scatter,0))
 }
 window.addEventListener('storage',e=>{if(e.key===website||e.key===scatter)restore()})
 window.addEventListener('pageshow',e=>{if(e.persisted)restore()})
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)restore()})
 if(location.hash==='#styles'||new URLSearchParams(location.search).has('styles')){
   const url=new URL(location.href)
   if(url.hash==='#styles')url.hash=''
   url.searchParams.delete('styles')
   history.replaceState(history.state,'',url)
   trigger.click()
 }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount()
})()
