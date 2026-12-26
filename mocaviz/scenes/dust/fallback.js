// Reduced-rate fallback for machines without WebGL2. All scientific readings
// use the same native map and pick() functions as the GPU path.
export function cpuGalaxy({info,field,points,gaia}){
  const packed=new Int16Array(points),bytes=new Uint8Array(points),local=new Float32Array(gaia);
  const size=info.size;
  function background(out,x,y,z,u,v,w,f,state,active){
    out[0]=2;out[1]=3;out[2]=6;
    const warp=f.warp;
    const ox=warp?x:x-8150;
    const b=ox*u+y*v+z*w;
    const d=(warp?Math.asinh(90)/warp:18400)**2-(ox**2+y*y+z*z)+b*b;
    if(d<=0)return;
    const h=Math.sqrt(d);
    let lo=Math.max(0,-b-h),hi=h-b;
    if(!warp&&Math.abs(w)>.00001){
      const mid=-z/w,r=1690/Math.abs(w);lo=Math.max(lo,mid-r);hi=Math.min(hi,mid+r);
    }
    if(lo>=hi)return;
    const n=(active?16:45)*(warp||hi-lo>8500?2:1);
    const step=(hi-lo)/n;
    let T=1,R=0,G=0,B=0;
    for(let i=0;i<n&&T>.005;i++){
      const t=lo+step*(i+.5);
      let px=x+u*t,py=y+v*t,pz=z+w*t,ds=.001*step;
      const r=Math.sqrt(px*px+py*py+pz*pz)+1e-8;
      if(warp){
        const k=300*Math.sinh(warp*r)/r,c=(u*px+v*py+w*pz)/r;
        ds*=Math.sqrt((1-c*c)*k*k+(c*300*warp*Math.cosh(warp*r))**2);
        px*=k;py*=k;pz*=k;
      }
      px=(px-8150)*.001;py*=.001;pz*=.001;
      if(Math.abs(px)>=18||Math.abs(py)>=18)continue;
      const rr=Math.sqrt(px*px+py*py);
      pz-=Math.max(0,rr-9.2)**2*.009*(.72*py-.69*px)/Math.max(1,rr);
      const k=4*(Math.floor(size*(.5+px/36))+size*Math.floor(size*(.5+py/36)));
      const zz=pz*pz;
      const warm=field[k]**2*2.1/65025*(Math.exp(-zz*6.7)+.12*Math.exp(-zz*.8));
      const arms=field[k+1]**2*9/65025*Math.exp(-zz*40);
      const gas=field[k+3]**2*3.6/65025*Math.exp(-zz*74);
      const bar=2.2*Math.exp(-1.55*Math.sqrt(rr*rr+2.6*zz));
      const attenuation=(warp?300*Math.sinh(warp*r):r)<state.radius?1:Math.exp(-(field[k+2]**2)*31/65025*Math.exp(-zz*74)*ds);
      const a=ds*T*Math.sqrt(attenuation);
      R+=a*(warm+.46*arms+gas*1.6+bar);
      G+=a*(warm*.86+.65*arms+.17*gas+.79*bar);
      B+=a*(warm*.85+arms+gas*.42+.58*bar);
      T*=attenuation;
    }
    const scale=state.exposure*(Math.abs(z)<2300?.66:1.17);
    out[0]+=255*R*scale/(.93+.87*R*scale);
    out[1]+=255*G*scale/(.93+.87*G*scale);
    out[2]+=255*B*scale/(.93+.87*B*scale);
  }
  background.points=(ctx,f,state,active,w,h)=>{
    if(!state.exposure)return;
    const intensity=Math.sqrt(state.exposure);
    ctx.save();ctx.globalCompositeOperation='screen';
    for(let i=0;i<info.main+info.near;i+=active?39:5){
      const j=4*i;
      const [x,y,z]=f.project([packed[j]+8150,packed[j+1],packed[j+2]]);
      if(z<1||x<0||y<0||x>=f.w||y>=f.h)continue;
      ctx.fillStyle=bytes[8*i+6]>142?'#ffdaac':'#b8daff';
      ctx.globalAlpha=intensity*(state.absorb?.24:.45)*bytes[8*i+7]/255;
      ctx.fillRect(x*w/f.w,y*h/f.h,1,1);
    }
    if(state.gaia&&f.scale>f.f/1800)for(let j=0;j<local.length;j+=active?65:10){
      const [x,y,z]=f.project(local.subarray(j,j+3));
      if(z<1||x<0||y<0||x>=f.w||y>=f.h)continue;
      ctx.fillStyle=local[j+3]<.65?'#c6ddff':'#ffddb6';
      ctx.globalAlpha=Math.min(.9,intensity*Math.max(.02,.8-local[j+4]*.11));
      ctx.fillRect(x*w/f.w,y*h/f.h,1,1);
    }
    ctx.restore();
  };
  return background;
}
