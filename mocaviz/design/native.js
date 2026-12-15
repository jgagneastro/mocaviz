(()=> {
'use strict'
const root=document.documentElement, fr=root.lang==='fr', small=matchMedia('(max-width:900px)')
const tr=(a,b)=>fr?b:a
const translate=s=>typeof s==='string'?(window.MocaTranslate?.(s)??s).replaceAll('+/-','±').replaceAll('↳',''):s
// Preserve named colours and quantity encodings chosen by each scientific tool.
if(window.Plotly){
  for(const method of ['newPlot','react']){
    const draw=Plotly[method]
    Plotly[method]=function(node,traces,layout={},config={},...rest){
      if(!Array.isArray(traces))return draw.apply(this,arguments)
      const narrow=small.matches
      const style={...layout,font:{...layout.font,family:'Inter, Arial, sans-serif',size:narrow?11:12,color:'#324963'},
        hoverlabel:{...layout.hoverlabel,bgcolor:'#102744',bordercolor:'#102744',font:{family:'Inter, sans-serif',size:12,color:'#fff'}},
        colorway:layout.colorway||['#007c7a','#376cbd','#d47132','#8e5fb5','#be456c','#427d5d']}
      if(!layout.scene){
        if(!style.paper_bgcolor||/^#(dedde1|d5d4d7|e8e7ea|eeeeef|eeeeee|eee|f2f2f2)$/i.test(style.paper_bgcolor))style.paper_bgcolor='#fff'
        if(narrow&&style.legend?.orientation==='v'){
          style.legend={...style.legend,orientation:'h',x:0,y:-.23,xanchor:'left',yanchor:'top',font:{size:10}}
        }
        if(narrow&&style.legend&&!style.legend.orientation&&style.legend.x>=1){
          style.legend={...style.legend,orientation:'h',x:0,y:-.23,xanchor:'left',yanchor:'top',font:{size:10}}
        }
        if(narrow&&style.xaxis2?.tickvals?.length>7){
          const step=Math.ceil(style.xaxis2.tickvals.length/6)
          const thin=a=>a?.filter((_,i)=>i%step===0)
          style.xaxis2={...style.xaxis2,tickvals:thin(style.xaxis2.tickvals),ticktext:thin(style.xaxis2.ticktext)}
        }
        for(const key of Object.keys(style).filter(k=>/^[xy]axis\d*$/.test(k))){
          const axis=style[key]||{}
          style[key]={...axis,gridcolor:'#e3eaf1',zerolinecolor:'#c9d7e5',linecolor:'#a7baca',
            linewidth:1,tickwidth:1,tickcolor:'#8296ad',tickfont:{...axis.tickfont,color:'#4b637d',size:narrow?10:12},automargin:true}
          if(typeof axis.title==='string')style[key].title={text:translate(axis.title),font:{size:narrow?11:13,color:'#233b56'}}
          if(axis.title?.text)style[key].title={...axis.title,text:translate(axis.title.text),font:{...axis.title.font,color:'#233b56',size:narrow?11:13}}
        }
        if(typeof style.title==='string')style.title={text:translate(style.title),font:{size:narrow?12:16}}
        else if(style.title?.text)style.title={...style.title,text:translate(style.title.text),font:{...style.title.font,size:narrow?12:16}}
        if(narrow&&layout.margin)style.margin={...layout.margin,l:Math.min(48,layout.margin.l||48),r:Math.min(18,layout.margin.r||18)}
      }
      if(fr){
        traces=traces.map(tr=>typeof tr.name==='string'?{...tr,name:translate(tr.name)}:tr)
        if(style.annotations)style.annotations=style.annotations.map(a=>a.text?{...a,text:translate(a.text)}:a)
        if(style.legend?.title?.text)style.legend={...style.legend,title:{...style.legend.title,text:translate(style.legend.title.text)}}
      }
      return draw.call(this,node,traces,style,{...config,responsive:true,displaylogo:false},...rest)
    }
  }
}
function collapse(button,closed){
  button.setAttribute('aria-expanded',String(!closed))
  button.closest('section').classList.toggle('mv-folded',closed)
}
const toggle=()=>{
  const hidden=document.body.classList.toggle('mv-hide-controls')
  document.querySelector('#toggle-controls').setAttribute('aria-expanded',String(!hidden))
  requestAnimationFrame(()=>window.dispatchEvent(new Event('resize')))
}
if(small.matches)root.classList.add('mv-compact')
document.addEventListener('DOMContentLoaded',()=>{
  const main=document.querySelector('.app-shell')
  if(!main)return
  const button=document.querySelector('#toggle-controls')
  if(!main.querySelector('.controls'))button.hidden=true
  else{
    button.onclick=toggle
    if(small.matches)toggle()
  }
  const optional=/URL Parameters|Management|Direct .*entry|Performance|Advanced|Options|Quality Cuts|Highlight OID|Missions|Calibration|Data Products|Composite stitching|Stacking|PSI motion/
  for(const title of main.querySelectorAll('aside.controls section.control-section > h2')){
    if(title.children.length>0)continue
    const fold=document.createElement('button')
    fold.type='button';fold.className='mv-fold';fold.textContent=title.textContent
    title.replaceChildren(fold)
    collapse(fold,optional.test(title.textContent))
    fold.onclick=()=>collapse(fold,fold.getAttribute('aria-expanded')==='true')
  }
  for(const doc of main.querySelectorAll('footer.url-help')){
    const wrap=document.createElement('details')
    wrap.className='mv-doc'
    const title=document.createElement('summary')
    title.textContent=tr('URL parameters and examples','Paramètres d’URL et exemples')
    doc.before(wrap);wrap.append(title,doc)
  }

})
})()
