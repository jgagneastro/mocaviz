// The same initial conditions, draw seeds, propagator and Hermite interpolation
// as the scene. The group trajectory is the mean of orbits, not the orbit
// of the mean. Galactocentric Cartesian axes point along present-day XYZ.
import { modelInitial, starInitial } from './paths.js';
import { SUN, KMS, advanceMyr } from './orbits.js';
import { epoch } from './evolve.js';

function sample(parts, weights) {
  const mean = new Float64Array(6);
  for (let j=0;j<parts.length;j++) for(let i=0;i<6;i++) mean[i]+=parts[j][i]*weights[j];
  return mean;
}

export function series(parts, weights, from, to) {
  const result = new Map([[0, sample(parts,weights)]]);
  const a = new Float64Array(9);
  for(const dir of [-1,1]) {
    const copies = parts.map(p=>Float64Array.from(p.slice(0,6)));
    const n = dir<0 ? Math.max(0,-Math.floor(from)) : Math.max(0,Math.ceil(to));
    for(let j=1;j<=n;j++) {
      for(const p of copies) advanceMyr(p,dir,a);
      result.set(j*dir, sample(copies,weights));
    }
  }
  return result;
}

export function at(s,t) {
  const i=Math.floor(t), a=s.get(i);
  if(i===t) return Array.from(a,(v,k)=>k<3?v:v/KMS);
  const b=s.get(i+1), basis=epoch(t-i);
  return Array.from({length:6}, (_,k)=>{
    const c=k<3?basis.xyz:basis.uvw, j=k%3;
    return c[0]*a[j]+c[1]*a[j+3]+c[2]*b[j]+c[3]*b[j+3];
  });
}
const field = x => {
  if(typeof x==='number') {
    if(!Number.isFinite(x)) throw Error('Invalid trajectory');
    return String(+x.toPrecision(12));
  }
  const v = String(x??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""');
  return '"'+v+'"';
};

export function createTable({records, kind, from, to, dt, selected, release}, send) {
  const tracks=kind==='tracks';
  const sun=series([SUN],[1],Math.min(selected,from),Math.max(selected,to));
  const axis=['X_pc','Y_pc','Z_pc','U_kms','V_kms','W_kms'];
  const columns=['bsmdid','association','target','moca_oid','age_Myr','potential','t_Myr','phase',
    ...axis.map(x=>'gc_'+x),...axis.map(x=>'helio_'+x),
    'R_pc','vR_kms','vphi_prograde_kms','Lz_kpc_kms'];
  if(!tracks) columns.push('window_start_Myr','window_end_Myr','step_Myr','Rmin_pc','Rmax_pc','absZmax_pc','e_window','radial_turns','both_extrema_bracketed');
  let buffer=columns.join(',')+'\r\n';
  const flush=()=>{send(buffer);buffer=''};
  function one(row,id,parts,weights) {
    const s=series(parts,weights,Math.min(selected,from),Math.max(selected,to));
    function values(t) {
      const p=at(s,t), sol=at(sun,t), [x,y,,u,v]=p, R=Math.hypot(x,y);
      const lz=x*v-y*u;
      return [release,row.id,id?'model_conditioned_star':'weighted_group',id,
        row.age,'MWPotential2014',t,row.age&&t< -row.age?'preformation_extrapolation':'orbit',
        ...p,...p.map((v,i)=>v-sol[i]),R,R?(x*u+y*v)/R:null,R?-lz/R:null,lz/1000];
    }
    let lo=Infinity,hi=-Infinity,z=0,down=0,up=0,last,sign=0;
    const times=new Set([from,to]);
    for(let j=1;from+j*dt<to-1e-9;j++) times.add(from+j*dt);
    for(const t of [...times].sort((a,b)=>a-b)) {
      const [x,y,h]=at(s,t), R=Math.hypot(x,y);
      lo=Math.min(lo,R);hi=Math.max(hi,R);z=Math.max(z,Math.abs(h));
      if(last!=null && R!==last) {
        const next=Math.sign(R-last);
        if(sign===1&&next<0) down++;
        if(sign===-1&&next>0) up++;
        sign=next;
      }
      last=R;
      if(tracks) buffer+=values(t).map(field).join(',')+'\r\n';
      if(buffer.length>524288) flush();
    }
    if(!tracks) buffer+=[...values(selected),from,to,dt,lo,hi,z,hi+lo?(hi-lo)/(hi+lo):null,
      down+up,Number(up>0&&down>0)].map(field).join(',')+'\r\n';
  }
  for (const {row,stars,group} of records) {
    if(group) one(row,'',modelInitial(row),row.kernels.map(k=>k[0]));
    if(stars.length) {
      const seeds=starInitial(row,stars,release+'/'+row.id);
      for(let i=0;i<stars.length;i++) one(row,stars[i][0],[seeds[i]],[1]);
    }
  }
  flush();
}
if(typeof self!=='undefined' && typeof document==='undefined') self.onmessage=({data})=>{
  try {
    createTable(data,chunk=>self.postMessage({chunk}));
    self.postMessage({done:true});
  } catch(e) {self.postMessage({error:e.message});}
};
