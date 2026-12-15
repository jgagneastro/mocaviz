export const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)], fr=document.documentElement.lang==='fr'
export const t=(en,frText)=>fr?frText:en
export const slug=document.documentElement.dataset.tool, work=$('#mv-work')
export const esc=s=>String(s??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]))
export const icon=name=>`<svg class="mv-icon" aria-hidden="true"><use href="/design/icons.svg#${name}"/></svg>`
export const n=(x,f=2)=>Number.isFinite(x)?x.toLocaleString(fr?'fr-CA':'en-CA',{minimumFractionDigits:f,maximumFractionDigits:f,useGrouping:false}):'—'
export const get=async name=>{const r=await fetch('/design/'+name+'.json');if(!r.ok)throw Error(name);return r.json()}
export const link=(key,query='')=>'/'+key+'?lang='+(fr?'fr':'en')+query
export const update=fields=>{const url=new URL(location.href);for(const [k,v] of Object.entries(fields)){if(v!==null)url.searchParams.set(k,v);else url.searchParams.delete(k)}history.replaceState(null,'',url)}
export function save(data,name,type){
 const href=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a')
 a.href=href;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(href),5000)
}
export const csv=(rows,name)=>save(rows.map(row=>row.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')).join('\r\n'),name+'.csv','text/csv;charset=utf-8')
export const tabs=(items,active)=>`<div class="mv-tabs">${Object.entries(items).map(([key,label])=>`<button data-tab="${key}" aria-pressed="${key===active}">${esc(label)}</button>`).join('')}</div>`
export const button=(id,label,sym='')=>`<button class="mv-action" id="${id}">${sym?icon(sym):''}${label}</button>`
export const check=(id,label,on)=>`<label class="mv-check"><input id="${id}" type="checkbox" ${on?'checked':''}>${label}</label>`
export const stat=(label,value)=>`<div class="mv-stat"><span>${label}</span><strong>${value}</strong></div>`
export const dot=color=>`<i class="mv-dot" style="background:${color}"></i>`
export function graph(el,c){
 const w=Math.max(280,Math.floor(el.clientWidth||640)),h=c.h||Math.max(300,Math.floor(el.clientHeight||390))
 const pad=[22,20,51,w<420?49:64],dx=w-pad[3]-pad[1],dy=h-pad[2]-pad[0]
 let [xmin,xmax]=c.x,[ymin,ymax]=c.y
 if(c.isometric){
  const ratio=Math.max((xmax-xmin)/dx,(ymax-ymin)/dy)
  const a=(xmax+xmin)/2,b=(ymax+ymin)/2
  xmin=a-dx*ratio/2;xmax=a+dx*ratio/2;ymin=b-dy*ratio/2;ymax=b+dy*ratio/2
 }
 const X=a=>pad[3]+(a-xmin)*dx/(xmax-xmin), Y=b=>h-pad[2]-(b-ymin)*dy/(ymax-ymin)
 const coord=p=>X(p[0]).toFixed(2)+','+Y(p[1]).toFixed(2)
 const path=pts=>pts.length?'M'+pts.map(coord).join('L'):''
 const ticks=(a,b,count)=>{
   const raw=Math.abs(a-b)/count,dec=10**Math.floor(Math.log10(raw))
   const inc=[1,2,2.5,5,10].find(s=>s>=raw/dec)*dec
   return Array.from({length:Math.ceil(Math.abs(a-b)/inc)+1},(_,i)=>+(inc*(Math.ceil(Math.min(a,b)/inc)+i)).toFixed(6)).filter(v=>v<=Math.max(a,b))
 }
 const axis=(val,vertical)=>{
  const x=vertical?pad[3]:X(val),y=vertical?Y(val):h-pad[2]
  const label=vertical?null:c.xtick
  return `<path d="M${x} ${y}${vertical?'h'+dx:'v'+(-dy)}" stroke="#e1e9f0"/><text x="${vertical?x-9:x}" y="${vertical?y+4:y+19}" text-anchor="${vertical?'end':'middle'}">${label?label(val):val.toLocaleString(fr?'fr-CA':'en-CA',{maximumFractionDigits:5})}</text>`
 }
 const clip='clip-'+(el.id||'plot')
 const body=c.paint({X,Y,path,xmin,xmax,ymin,ymax})
 el.innerHTML=`<svg class="mv-chart" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="group" aria-label="${esc(c.ylabel+' / '+c.xlabel)}" xmlns="http://www.w3.org/2000/svg" font-family="Inter,Arial,sans-serif" font-size="11.5" fill="#4e657b"><defs><clipPath id="${clip}"><rect x="${pad[3]}" y="${pad[0]}" width="${dx}" height="${dy}"/></clipPath></defs><rect width="100%" height="100%" fill="#fff"/>${(c.ticks||ticks(xmin,xmax,Math.max(4,dx/78))).map(v=>axis(v,false)).join('')}${ticks(ymin,ymax,Math.max(4,dy/43)).map(v=>axis(v,true)).join('')}<path stroke="#8da4b9" fill="none" d="M${pad[3]} ${pad[0]}v${dy}h${dx}"/><g font-weight="550" fill="#263d58" font-size="12.5" text-anchor="middle"><text x="${pad[3]+dx/2}" y="${h-6}">${esc(c.xlabel)}</text><text transform="translate(14,${pad[0]+dy/2})rotate(-90)">${esc(c.ylabel)}</text></g><g clip-path="url(#${clip})">${body}</g></svg>`
 const style=window.mocaAppearance?.plot
 if(style)for(const marker of el.querySelectorAll('circle[data-id]')){
  const x=+marker.getAttribute('cx'),y=+marker.getAttribute('cy'),r=+marker.getAttribute('r')*style.size
  marker.setAttribute('r',r)
  if(style.symbol==='circle-open'){
    marker.setAttribute('stroke',marker.getAttribute('fill'));marker.setAttribute('fill','none')
  }else if(['diamond','square','cross'].includes(style.symbol)){
    const path=document.createElementNS('http://www.w3.org/2000/svg','path')
    for(const att of marker.attributes)path.setAttribute(att.name,att.value)
    path.setAttribute('d',style.symbol==='square'?'M-1 -1H1V1H-1Z':style.symbol==='diamond'?'M0 -1.2L1.2 0 0 1.2 -1.2 0Z':'M-1 -.34H-.34V-1H.34V-.34H1V.34H.34V1H-.34V.34H-1Z')
    path.setAttribute('transform','translate('+x+' '+y+') scale('+r+')')
    path.setAttribute('vector-effect','non-scaling-stroke')
    path.append(...marker.childNodes);marker.replaceWith(path)
  }
 }
 return {X,Y,xmin,xmax,ymin,ymax}
}
