import {bayScale,bayWarp,joinPc,extended} from './extent.js?v=9';
// Cartesian Galactic frame in pc, origin at the Sun. Orthographic axis views
// use the same viewing directions as the Galactic explorer.
export const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
export const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const add=(a,b,s=1)=>[a[0]+s*b[0],a[1]+s*b[1],a[2]+s*b[2]];
export const unit=a=>a.map(v=>v/Math.hypot(...a));
export const rad=Math.PI/180;
// Optional, invertible solar-centric display transform. The radius of the
// enclosing sphere is unchanged. Positions and probes are always physical pc.
export const warpFor=s=>extended(s.map)&&s.compress&&s.radius>3000?Math.asinh(s.radius/300)/s.radius:0;
export function transform(p,w,inverse=false){
  if(!w)return p;
  const r=Math.hypot(...p);
  if(!r)return p;
  const f=(inverse?300*Math.sinh(w*r):Math.asinh(r/300)/w)/r;
  return p.map(x=>x*f);
}
export function frame(state,w,h,gutter=0,top=0,bottom=0) {
  const {yaw,tilt,zoom,target,view}=state;
  const c=Math.cos(yaw),s=Math.sin(yaw),t=Math.sin(tilt),l=Math.cos(tilt);
  const dir=[-c*l,-s*l,-t],right=[-s,c,0],up=[-c*t,-s*t,l];
  const cx=(w-gutter)/2, cy=(top+h-bottom)/2, f=h/(2*Math.tan(21*rad));
  const ortho=view!=='3D';
  const size=Math.max(120,Math.min((w-gutter)*(ortho?.87:.92),(h-bottom-top)*(ortho?.90:1.36)));
  const span=Math.max(1000,state.radius||1000)/1000;
  const dist=(ortho?f*2000/size:Math.hypot(f*2000/size,1020))*span/zoom;
  const scale=f/dist;
  const warp=warpFor(state);
  const eye=add(transform(target,warp),dir,ortho?-Math.max(45000,4500*span):-dist);
  return {cx,cy,w,h,dir,right,up,f,scale,ortho,eye,warp,
    project(p) {
      const d=add(transform(p,warp),eye,-1),z=dot(d,dir);
      if(z<1)return [1e5,1e5,z];
      const factor=ortho?scale:f/z;
      return [cx+dot(d,right)*factor,cy-dot(d,up)*factor,z];
    },
    ray(x,y) {
      const k=ortho?scale:f;
      const shift=add(add([0,0,0],right,(x-cx)/k),up,(cy-y)/k);
      return ortho?[add(eye,shift),dir]:[eye,unit(add(dir,shift))];
    }
  };
}
// HEALPix NESTED vec2pix. Each face uses interleaved x and y bits.
export function pixel([x,y,z],n=256) {
  const r=Math.hypot(x,y,z);
  if(!r)return -1;
  const nz=z/r,az=Math.abs(nz),quadrant=(Math.atan2(y,x)*2/Math.PI+4)%4;
  let face,i,j;
  if(az<=2/3) {
    const u=n*(.5+quadrant),v=.75*n*nz;
    const left=Math.floor(u-v),right=Math.floor(u+v);
    const l=Math.floor(left/n),h=Math.floor(right/n);
    face=l===h ? (l|4) : l<h ? l : h+8;
    i=right%n;j=n-1-left%n;
  }else{
    const g=Math.floor(quadrant),f=quadrant-g,v=n*Math.sqrt(3*(1-az));
    const a=Math.min(n-1,Math.floor(f*v)),b=Math.min(n-1,Math.floor((1-f)*v));
    face=nz>0?g:g+8;i=nz>0?n-1-b:a;j=nz>0?n-1-a:b;
  }
  let code=0;
  for(let bit=1;bit<n;bit*=2) code+=(i&bit)*bit+2*(j&bit)*bit;
  return n*n*face+code;
}
export function bounds(eye,dir,radius) {
  const b=dot(eye,dir),disc=b*b-dot(eye,eye)+radius*radius;
  if(disc<=0)return null;
  const h=Math.sqrt(disc);
  return h>b?[Math.max(0,-b-h),h-b]:null;
}
export function pointInfo(p,limit=1000){
  const r=Math.hypot(...p), cell=pixel(p,256);
  if(cell<0||r>limit+.0001)return null;
  return {p,r,cell,bin:clamp(Math.ceil(r/25-1e-8)-1,0,39)};
}
const decoded=new WeakMap();
export const pitchPc=(_key,n)=>2000/n;
export function pick(frame,x,y,state,field){
  const [start,dir]=frame.ray(x,y),segment=bounds(start,dir,state.radius);
  if(!segment)return null;
  const {n}=field,depth=field.vox.length/(n*n),pitch=pitchPc(field.key,n);
  let best=null,peak=255*Math.log1p(state.cut)/Math.log(65);
  for(let t=segment[0]+.5;t<segment[1];t+=2){
    const p=transform(add(start,dir,t),frame.warp,true);
    const r=Math.hypot(...p);
    if(Math.abs(p[2])>(field.height??1000)||r<(field.start??0))continue;
    const local=field.key==='combined'&&r<=joinPc;
    const vox=local?field.inner:field.vox;
    const [a,b,c]=p.map((pc,axis)=>{
      const count=axis===2?depth:n;
      const offset=local?pc*n/(2*joinPc):extended(field.key)?Math.asinh(pc/bayScale)*n/(2*bayWarp):pc/pitch;
      return clamp((count-1)/2+offset,0,count-1.0001);
    });
    const i=Math.floor(a),j=Math.floor(b),k=Math.floor(c);
    const input=k*n*n+j*n+i;
    const mix=(x,y,w)=>x+(y-x)*w;
    const row=off=>mix(vox[off],vox[off+1],a-i);
    const plane=off=>mix(row(off),row(off+n),b-j);
    const sample=mix(plane(input),plane(input+n*n),c-k);
    if(sample>peak){peak=sample;best=pointInfo(p,state.radius);}
  }
  return best;
}
