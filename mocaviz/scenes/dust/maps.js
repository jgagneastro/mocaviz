// Density units are magnitudes per kiloparsec. Each field keeps its own footprint
// and physical profile so changing the view never reuses a different map's values.
import {clamp} from './geo.js?v=11';
import {modelMax,measuredMax,bayScale,joinPc} from './extent.js?v=9';
import {deepProfile} from './bayestar.js?v=9';
export const sources={
  stilism:{label:'STILISM',credit:'STILISM · Legacy cube',grid:'5 pc Cartesian grid',unit:'Aᵥ',
    extent:'1 kpc · |Z| ≤ 297.5 pc',start:0,height:297.5},
  edenhofer:{label:'Edenhofer',credit:'Edenhofer et al. · 2024',grid:'13.7′ · log distance',unit:'A₅₄₀',
    extent:'Resolved dust · 68.6 pc to 1 kpc',start:68.61872863769531,height:1000},
  combined:{label:'Edenhofer + Bayestar19',credit:'Edenhofer + Green',grid:'Join at 1,248.1 pc',unit:'≈ Aᵥ',
    extent:'Edenhofer inside · Reliable Bayestar19 outside',start:68.61872863769531,height:measuredMax,limit:measuredMax},
  bayestar:{label:'Bayestar19',credit:'Green et al. · 2019',grid:'Native rays · 0.125 mag in μ',unit:'Aᵥ',
    extent:'Partial sky · per-sightline reliability limits',start:10**1.8,height:modelMax,limit:modelMax}
};
export function covered(v,src){
  return !!v&&v.r>=src.start&&Math.abs(v.p[2])<=src.height+1e-8;
}
export async function readJSON(path,signal){
  const r=await fetch("/published-dust/"+path,{signal});
  if(!r.ok)throw Error(path);
  return r.json();
}
async function binary(path,signal){
  const r=await fetch("/published-dust/"+path,{signal});
  if(!r.ok)throw Error(path);
  const data=await r.arrayBuffer(),u=new Uint8Array(data);
  if(u[0]!==31||u[1]!==139)return data;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
const prefix=key=>key+'/';
const previews=new Map(),full=new Map(),tiles=new Map();
let stGrid,stFine;
export async function initialField(key,common,signal,unfiltered=false,previewOnly=false){
  if(key==='combined'){
    const preview=!(full.has('combinedCore')&&full.has('bayestar/deep'));
    const [inner,far,near]=await Promise.all([
      initialField('combinedCore',common,signal,false,preview),initialField('bayestar',common,signal,false,preview),
      readJSON('edenhofer/info.json',signal)]);
    if(inner.n!==far.n||!far.meta.filtered||inner.meta.joinPc!==joinPc||inner.meta.edges[0]!==1000||
       inner.meta.edges.at(-1)!==joinPc||near.md5!==inner.meta.md5||near.edges.at(-1)!==1000)throw Error('Inconsistent map pair');
    return {key,n:inner.n,vox:far.vox,inner:inner.vox,core:inner,far,near,ready:inner.ready&&far.ready};
  }
  const slot=key==='bayestar'?key+'/'+(unfiltered?'model':'deep'):key;
  if(!previewOnly&&full.has(slot)){
    const x=full.get(slot);
    full.delete(slot);full.set(slot,x);
    return x;
  }
  if(previews.has(slot))return previews.get(slot);
  const dir=key==='combinedCore'?'combined/':prefix(slot);
  const [meta,buf]=await Promise.all([readJSON(dir+'info.json',signal),binary(dir+'cells.bin',signal)]);
  if(meta.small!==192||buf.byteLength!==meta.small**3)throw Error('Incomplete preview');
  if(key==='edenhofer'&&(meta.edges[0]!==sources[key].start||meta.edges.at(-1)!==1000))throw Error('Radial limits');
  if(key==='bayestar'&&(Math.abs(meta.radius-modelMax)>1e-6||meta.scale!==bayScale||Math.abs(meta.reliableMax-measuredMax)>1e-6||meta.filtered===unfiltered))throw Error('Unexpected Bayestar extent');
  const layer={key,slot,meta,n:meta.small,vox:new Uint8Array(buf),ready:false};
  previews.set(slot,layer);
  return layer;
}
export function stilismTexture(high){
  // The reference file has one extra native sample at each X and Y boundary.
  if(high.length!==402*402*120)throw Error('Incomplete STILISM field');
  const data=new Uint8Array(400**3);
  for(let z=0;z<120;z++)for(let y=0;y<400;y++){
    const off=(z*402+y+1)*402+1;
    data.set(high.subarray(off,off+400),((z+140)*400+y)*400);
  }
  return data;
}
function stData(signal){
  if(stGrid)return Promise.resolve(stGrid);
  return binary('stilism/cube.bin',signal).then(buf=>{
    if(buf.byteLength!==402*402*120)throw Error('Incomplete cube');
    stGrid=new Uint8Array(buf);
    return stGrid;
  });
}
export async function refineField(layer,signal,smallDevice){
  const {key,slot,meta}=layer;
  if(layer.ready)return layer;
  if(full.has(slot))return full.get(slot);
  if(key==='combined'){
    const core=await refineField(layer.core,signal,smallDevice);
    const far=await refineField(layer.far,signal,smallDevice);
    if(core.n!==far.n||!far.meta.filtered)throw Error('Inconsistent refinement');
    return {...layer,core,far,n:core.n,vox:far.vox,inner:core.vox,ready:true};
  }
  let vox,precision;
  if(key==='stilism')vox=stilismTexture(await stData(signal));
  else{
    if(meta.size!==416||meta.blocks!==4)throw Error('Unexpected volume grid');
    vox=new Uint8Array(meta.size**3);
    for(let j=0;j<meta.blocks;j++){
      const block=new Uint8Array(await binary((key==='combinedCore'?'combined/':prefix(slot))+'volume'+(j||'')+'.bin',signal));
      if(block.length*meta.blocks!==vox.length)throw Error('Incomplete volume');
      vox.set(block,j*block.length);
    }
  }
  if(signal.aborted)throw new DOMException('Superseded','AbortError');
  const x={key,slot,n:meta.size,meta,vox,precision,ready:true};
  full.set(slot,x);
  while(full.size>(smallDevice?1:3))full.delete(full.keys().next().value);
  return x;
}
function summarize(v,curve){
  const at=r=>{
    let j=1;
    while(j<curve.length-1&&curve[j][0]<r)j++;
    const [a,x]=curve[j-1],[b,y]=curve[j];
    return x+(y-x)*clamp((r-a)/(b-a),0,1);
  };
  const lo=Math.max(curve[0][0],v.r-10),hi=Math.min(curve.at(-1)[0],v.r+10);
  return {...v,curve,cumulative:at(v.r),density:1000*(at(hi)-at(lo))/(hi-lo),width:hi-lo};
}
// Two streams of byte deltas, each followed by little-endian overflow words.
const decoded=new WeakMap();
function edenBlock(buffer){
  if(decoded.has(buffer))return decoded.get(buffer);
  const spans=new Uint32Array(4097),counts=new Uint16Array(buffer,0,4096);
  for(let i=0;i<4096;i++)spans[i+1]=spans[i]+counts[i];
  const n=spans[4096],view=new DataView(buffer);
  let start=8192;
  function unpackStream(){
    const bytes=new Uint8Array(buffer,start,n),out=new Uint32Array(n);
    start+=n;
    for(let i=0;i<4096;i++){
      let value=0;
      for(let k=spans[i];k<spans[i+1];k++){
        let d=bytes[k];
        if(d===255){d=view.getUint32(start,true);start+=4;}
        out[k]=value+=d;
      }
    }
    return out;
  }
  const result={spans,idx:unpackStream(),a:unpackStream()};
  if(start!==buffer.byteLength)throw Error('Incomplete column');
  decoded.set(buffer,result);
  return result;
}
function edenCurve(v,buffer,meta){
  const {spans,idx,a}=edenBlock(buffer),i=v.cell%4096,curve=[];
  for(let k=spans[i];k<spans[i+1];k++)curve.push([meta.edges[idx[k]],a[k]/2000]);
  if(curve[0][0]!==meta.edges[0]||curve.at(-1)[0]!==meta.edges.at(-1))throw Error('Incomplete column');
  return curve;
}
export function edenProfile(v,buffer,meta){
  if(!covered(v,sources.edenhofer))return null;
  return summarize(v,edenCurve(v,buffer,meta));
}
async function combinedProfile(v,field,id){
  const [local,ext,near,outer]=await Promise.all(['edenhofer','combined','bayestar','bayestar/deep'].map(
    dir=>tile(dir+'/profiles/'+id+'.bin')));
  const curve=edenCurve(v,local,field.near),extra=edenCurve(v,ext,field.core.meta);
  if(curve.at(-1)[1]!==extra[0][1])throw Error('Inconsistent 1 kpc foreground');
  curve.push(...extra.slice(1));
  const inside=v.r<=joinPc;
  const remote=deepProfile({...v,r:Math.max(v.r,joinPc)},bayTile(near),outer,null,joinPc);
  const localOnly=inside?summarize(v,curve):null;
  if(!remote||remote.outside)return inside?{...localOnly,innerOnly:true}:remote;
  // Only shift a column when its reliable interval contains the join.
  // Otherwise keep the native outer quantity and show no connecting line.
  if(remote.range[0]>joinPc)return inside?{...localOnly,innerOnly:true}:{...remote,detached:true};
  const shift=curve.at(-1)[1]-remote.curve[0][1];
  const fullCurve=curve.concat(remote.curve.slice(1).map(([r,a])=>[r,a+shift]));
  const a=inside?localOnly:remote;
  return {...a,curve:fullCurve,cumulative:a.cumulative+(inside?0:shift),joined:true,range:remote.range};
}
export function stSampler(high,buffer,meta){
  const n=402*402*120,h=n/2;
  if(buffer.byteLength!==h+meta.overflow*6||high.length!==n)throw Error('Incomplete precision grid');
  const low=new Uint8Array(buffer,0,h),ix=new Uint32Array(buffer,h,meta.overflow);
  const vals=new Uint16Array(buffer,h+4*ix.length);
  const extra=new Map();
  for(let k=0;k<ix.length;k++)extra.set(ix[k],vals[k]);
  const lut=Float64Array.from({length:65536},(_,v)=>Math.expm1((v-7.5)*Math.log(65)/4080));
  function at(i){
    const d=high[i];
    return lut[(d===255&&extra.has(i))?extra.get(i):16*d+((low[i>>1]>>((i&1)*4))&15)];
  }
  return (x,y,z)=>{
    const a=x/5+200.5,b=y/5+200.5,c=clamp(z/5+59.5,0,119);
    const i=Math.floor(a),j=Math.floor(b),k=Math.min(118,Math.floor(c));
    const p=(k*402+j)*402+i;
    const row=o=>at(o)*(1-(a-i))+at(o+1)*(a-i);
    const plane=o=>row(o)*(1-(b-j))+row(o+402)*(b-j);
    return plane(p)*(1-(c-k))+plane(p+402*402)*(c-k);
  };
}
export function stilismProfile(v,sample){
  return cartesianProfile(v,sample,sources.stilism);
}
function cartesianProfile(v,sample,src){
  if(!covered(v,src)||v.r<=0)return null;
  const [x,y,z]=v.p.map(q=>q/v.r),end=Math.min(src.limit||1000,src.height/Math.abs(z));
  const curve=[[0,0]];
  let sum=0;
  for(let i=0;i<end;i++){
    const next=Math.min(i+1,end),d=(i+next)*.5;
    sum+=sample(x*d,y*d,z*d)*(next-i)/1000;
    curve.push([next,sum]);
  }
  return summarize(v,curve);
}
function bayTile(buffer){
  if(decoded.has(buffer))return decoded.get(buffer);
  const [n,m,count]=new Uint32Array(buffer,0,3),start=12+4*count;
  const rows=new Uint32Array(65536);
  let row=0,index=0;
  for(const len of new Int32Array(buffer,12,count)){
    if(len>0)rows.fill(++row,index,index+len);
    index+=Math.abs(len);
  }
  if(index!==65536||row!==n)throw Error('Invalid Bayestar coverage');
  const lo=new Uint16Array(buffer,start,n),hi=new Uint16Array(buffer,start+2*n,n);
  const offsets=new Uint32Array(n+1);
  const bytes=new Uint8Array(buffer,start+4*n,m);
  const view=new DataView(buffer),column=new Uint32Array(m);
  let extra=bytes.byteOffset+m;
  for(let j=0;j<n;j++){
    offsets[j+1]=offsets[j]+Math.ceil(hi[j]/625)-Math.floor(lo[j]/625)+1;
    let a=0;
    for(let k=offsets[j];k<offsets[j+1];k++){
      let d=bytes[k];
      if(d===255){d=view.getUint16(extra,true);extra+=2;}
      column[k]=a+=d;
    }
  }
  if(offsets[n]!==m||extra!==buffer.byteLength)throw Error('Incomplete Bayestar tile');
  const result={rows,lo,hi,offsets,column};
  decoded.set(buffer,result);
  return result;
}
function tile(path){
  if(!tiles.has(path)){
    if(tiles.size>=9)tiles.delete(tiles.keys().next().value);
    tiles.set(path,binary(path).catch(e=>{tiles.delete(path);throw e;}));
  }
  return tiles.get(path);
}
export async function profile(v,field){
  const {key,meta}=field;
  if(!v||v.r>(sources[key].limit||1000)+1e-7)return null;
  if(key!=='bayestar'&&!covered(v,sources[key]))return null;
  if(key==='stilism'){
    if(!stFine)stFine=Promise.all([stData(),binary('stilism/precision.bin')])
      .then(([high,data])=>stSampler(high,data,meta)).catch(e=>{stFine=undefined;throw e;});
    return stilismProfile(v,await stFine);
  }

  const id=Math.floor(v.cell/4096);
  if(key==='combined')return combinedProfile(v,field,id);
  const path=(key+'/profiles/')+id+'.bin';
  if(key==='bayestar'){
    const [near,deep,all]=await Promise.all([tile(path),tile('bayestar/deep/profiles/'+id+'.bin'),
      meta.filtered?null:tile('bayestar/model/profiles/'+id+'.bin')]);
    return deepProfile(v,bayTile(near),deep,all);
  }
  const data=await tile(path);
  return edenProfile(v,data,meta);
}
