// Profiles are stored in three complementary parts. The near data and extension
// cover reliable knots. The optional third stream supplies the remaining model.
import {clamp,pixel} from './geo.js?v=9';
import {modelMax} from './extent.js?v=9';
const memo=new WeakMap();
function deltas(data,start){
  const view=new DataView(data),n=view.getUint32(start,true);
  const bytes=new Uint8Array(data,start+4,n),arr=new Uint16Array(n);
  let k=start+n+4;
  for(let i=0;i<n;i++){
    if(bytes[i]===255){arr[i]=view.getUint16(k,true);k+=2;}
    else arr[i]=bytes[i];
  }
  if(k!==data.byteLength)throw Error('Incomplete profile stream');
  return arr;
}
function extend(data,near){
  if(memo.has(data))return memo.get(data);
  const [n,runs]=new Uint32Array(data,0,2),base=8+runs*4;
  const lower=new Uint16Array(data,base,n),upper=new Uint16Array(data,base+2*n,n);
  const rows=new Uint32Array(65536),positions=new Uint32Array(n);
  const add=new Uint32Array(n+1),tails=new Uint32Array(n+1);
  const lo=new Uint16Array(n),hi=new Uint16Array(n);
  let pos=0,j=0;
  for(const len of new Int32Array(data,8,runs)){
    if(len>0){
      const old=near.rows[pos];
      if(Boolean(old)!==(lower[j]===65535))throw Error('Misaligned distance tiles');
      positions[j]=old;
      rows.fill(j+1,pos,pos+len);
      lo[j]=old?near.lo[old-1]:lower[j];
      hi[j]=upper[j]===65535?near.hi[old-1]:upper[j];
      const knots=hi[j]?Math.ceil(hi[j]/625)-Math.floor(lo[j]/625)+1:0;
      add[j+1]=add[j]+knots-(old?near.offsets[old]-near.offsets[old-1]:0);
      tails[j+1]=tails[j]+120-knots;
      j++;
    }
    pos+=Math.abs(len);
  }
  const extra=deltas(data,base+4*n);
  if(j!==n||pos!==65536||extra.length!==add[n])throw Error('Invalid outer grid');
  const info={lo,hi,rows,positions,extra,add,tails};
  memo.set(data,info);
  return info;
}
export function deepProfile(v,near,outer,all,clipFrom=0){
  const {lo,hi,rows,positions,extra,add,tails}=extend(outer,near);
  const j=rows[pixel(v.p,1024)%65536]-1;
  if(j<0||(!hi[j]&&!all))return null;
  const pc=q=>10**(1.8+q/25000),unit=2.728/500;
  const range=hi[j]?[pc(lo[j]),pc(hi[j])]:null;
  const trusted=!!range&&v.r>=range[0]-1e-7&&v.r<=range[1]+1e-7;
  if(!all&&!trusted)return {outside:true,range};
  if(v.r<pc(0)-1e-7||v.r>modelMax+1e-7)return null;
  const first=hi[j]?Math.floor(lo[j]/625):0;
  const column=new Uint32Array(120),old=positions[j];
  let k=first,value=0;
  if(old)for(let i=near.offsets[old-1];i<near.offsets[old];i++)column[k++]=value=near.column[i];
  for(let i=add[j];i<add[j+1];i++)column[k++]=value+=extra[i];
  if(all){
    if(!memo.has(all))memo.set(all,deltas(all,0));
    const rest=memo.get(all);
    if(rest.length!==tails.at(-1))throw Error('Invalid model profile');
    let ptr=tails[j],sum=0;
    for(let i=0;i<first;i++)column[i]=sum+=rest[ptr++];
    for(;k<120;k++)column[k]=value+=rest[ptr++];
    if(ptr!==tails[j+1])throw Error('Incomplete model');
  }
  const [start,b]=all?[pc(0),modelMax]:range;
  const a=Math.max(clipFrom,start);
  if(a>=b)return null;
  const at=r=>{
    const u=clamp((5*Math.log10(r/10)-4)*8,0,119),i=Math.min(118,Math.floor(u));
    return (column[i]+(u-i)*(column[i+1]-column[i]))*unit;
  };
  const curve=[[a,at(a)]];
  for(let i=all?1:first+1;i<(all?119:Math.ceil(hi[j]/625));i++)if(pc(i*625)>a)curve.push([pc(i*625),column[i]*unit]);
  curve.push([b,at(b)]);
  const left=Math.max(a,v.r-10),right=Math.min(b,v.r+10);
  return {...v,curve,cumulative:at(v.r),density:1000*(at(right)-at(left))/(right-left),width:right-left,range,trusted};
}
