(()=>{
const $=selector=>document.querySelector(selector),all=selector=>[...document.querySelectorAll(selector)]
const fr=document.documentElement.lang==='fr'
const norm=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[–-]/g,' ')
const matches=(el,q)=>norm(q).trim().split(/\s+/).every(word=>norm(el.dataset.find).includes(word))
const search=$('#find'),menu=$('#mv-menu'),find=$('#menu-find')
function open(){menu.showModal();find.value='';find.oninput();find.focus()}
$('#tool-switch').onclick=open
find.oninput=()=>{
  all('#mv-menu a').forEach(a=>a.hidden=!matches(a,find.value))
  $('#mv-menu p').hidden=!!$('#mv-menu a:not([hidden])')
}
find.onkeydown=e=>{if(e.key==='Enter')$('#mv-menu a:not([hidden])')?.click()}
all('dialog.mv-pop,#mv-menu').forEach(d=>{
  d.querySelector('[data-close]').onclick=()=>d.close()
  d.addEventListener('click',e=>{
    if(e.target===d){const b=d.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)d.close()}})
})
if($('#info-btn'))$('#info-btn').onclick=()=>$('#mv-info').showModal()
document.addEventListener('keydown',e=>{
  if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey||$('dialog[open]')||e.target.closest('input,textarea,select,[contenteditable]'))return
  e.preventDefault(); if(search)search.focus();else open()
})
const lang=$('.mv-lang')
if(lang)lang.addEventListener('click',()=>{
  const url=new URL(location.href);if(url.pathname==='/')url.pathname='/js/';url.searchParams.set('lang',fr?'en':'fr');lang.href=url.href
})
for(const anchor of all('[data-mode-link]')){
  const full=new URL(anchor.href).searchParams.get('mode')==='full'
  function sync(){
    const u=new URL(location.href)
    if(full)u.searchParams.set('mode','full')
    else u.searchParams.delete('mode')
    if(u.searchParams.has('oid')&&u.searchParams.has('moca_oid'))u.searchParams.set('moca_oid',u.searchParams.get('oid'))
    if(document.documentElement.dataset.tool==='moca-explorer'){
      const view=u.searchParams.get('view')
      const equivalent=full?{li:'ewli',ha:'ewha',activity:'gaiaAct',uv:'projections',uw:'projections',vw:'projections',xy:'projections',xz:'projections',yz:'projections',all:'projections'}:{ewli:'li',ewha:'ha',gaiaAct:'activity',projections:'all'}
      if(Object.hasOwn(equivalent,view)){
        if(full)u.searchParams.set('simpleView',view)
        const from=u.searchParams.get('simpleView')
        u.searchParams.set('view',!full&&view==='projections'&&['uv','uw','vw','xy','xz','yz','all'].includes(from)?from:equivalent[view])
      }
      if(!full)u.searchParams.delete('simpleView')
    }
    if(document.documentElement.dataset.tool==='xyz'){
      const v=u.searchParams.get('view')
      if(full&&v)u.searchParams.set('axes',v.match(/[uvw]/)?'uvw':'xyz')
      if(!full&&u.searchParams.has('axes')&&!v)u.searchParams.set('view',u.searchParams.get('axes'))
    }
    anchor.href=u.href
  }
  anchor.addEventListener('pointerdown',sync);anchor.addEventListener('click',sync)
}
if(!search)return
const cards=all('#tools article'),storageKey='mocaviz.favourites'
let saved=new Set(),mode='cards',group='*'
try{saved=new Set(JSON.parse(localStorage.getItem(storageKey)||'[]'));mode=localStorage.getItem('mocaviz.layout')||mode}catch{}
function apply(){
  let count=0
  for(const card of cards){
    const pinned=saved.has(card.dataset.id)
    card.querySelector('button').setAttribute('aria-pressed',pinned)
    card.hidden=!(group==='*'||group===card.dataset.group||(group==='pinned'&&pinned))||!matches(card,search.value)
    if(!card.hidden)count++
  }
  $('#tally').textContent=count
  $('.mv-features').hidden=!!search.value
  $('#mv-empty').hidden=count!==0
  $('#mv-empty p').textContent=group==='pinned'&&!saved.size?(fr?'Utilisez l’étoile pour ajouter un outil à vos favoris.':'Select a star to save a tool here.'):(fr?'Aucun outil trouvé.':'No tools match this search.')
  all('.mv-filter button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.group===group))
  $('#tools').dataset.mode=mode
  all('[data-grid]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.grid===mode))
}
for(const card of cards)card.querySelector('button').onclick=()=>{
  const id=card.dataset.id
  if(saved.has(id))saved.delete(id);else saved.add(id)
  try{localStorage.setItem(storageKey,JSON.stringify([...saved]))}catch{}
  apply()
}
all('.mv-filter button').forEach(b=>b.onclick=()=>{group=b.dataset.group;apply()})
all('[data-grid]').forEach(b=>b.onclick=()=>{mode=b.dataset.grid;try{localStorage.setItem('mocaviz.layout',mode)}catch{}apply()})
search.oninput=apply
search.onkeydown=e=>{if(e.key==='Enter')$('#tools article:not([hidden]) a')?.click()}
$('#mv-empty button').onclick=()=>{search.value='';group='*';apply()}
apply()
})()
