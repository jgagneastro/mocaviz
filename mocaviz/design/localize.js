(()=>{
const fr=document.documentElement.lang==='fr'
const saved=new WeakMap()
const trans=text=>{
 if(!text||typeof text!=='string')return text
 if(/^\s*[\d .,%+\-–():±]+\s*$/.test(text))return text
 const s=text.replaceAll('+/-','±').replaceAll('↳','').trim()
 const r=fr?(window.MocaTranslate?.(s)??s):s
 return text.replace(text.trim(),()=>r)
}
window.mocaText=trans
function attrs(el){
 for(const k of ['title','placeholder','aria-label','alt']){
  const v=el.getAttribute(k)
  if(v){const t=trans(v);if(v!==t)el.setAttribute(k,t)}
 }
}
const ignore='code,script,style,textarea,pre,svg,.js-plotly-plot,[data-raw],.designation-result,td[data-id]'
function localize(node){
 if(node.nodeType===3){
   const p=node.parentElement
   if(!p||p.closest(ignore)||!node.data.trim()||saved.get(node)===node.data)return
   const v=trans(node.data)
   if(v!==node.data){
     if(p.matches('option:not([value])'))p.value=p.textContent
     saved.set(node,v);node.data=v
   }
 }else if(node.nodeType===1&&!node.closest(ignore)){
    attrs(node)
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    while(walker.nextNode())localize(walker.currentNode)
    for(const el of node.querySelectorAll('[placeholder],[title],[aria-label]'))attrs(el)
 }
}
document.addEventListener('DOMContentLoaded',()=>{
 const main=document.querySelector('.app-shell')||document.body
 for(const tr of main.querySelectorAll('footer.url-help tr')){
  if(/^(?:mock|user|pwd|dbase|host|port|password|username)$/i.test(tr.cells[0]?.textContent.trim()||''))tr.remove()
 }
 const translateButtons=node=>{
    if(!fr||node.nodeType!==1)return
    for(const el of node.querySelectorAll('.modebar-btn[data-title]')){
       const label=trans(el.getAttribute('data-title'))
       el.setAttribute('data-title',label);el.setAttribute('aria-label',label)
    }
 }
 localize(main);translateButtons(main)
 new MutationObserver(records=>{
   for(const rec of records){
    if(rec.target.nodeType===1&&rec.target.closest(ignore)){
      if(fr&&rec.type==='childList'&&rec.target.closest('.modebar-container'))translateButtons(rec.target)
      continue
    }
    if(rec.type==='characterData')localize(rec.target)
    else if(rec.type==='attributes')attrs(rec.target)
    else rec.addedNodes.forEach(localize)
   }
 }).observe(main,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['title','placeholder','aria-label']})
})
})()
