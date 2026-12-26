// BEGIN Galactic XYZ volumetric sky
globalThis.XYZMilkyWay ??= (()=>{
// Build the dust atlas' synthetic populations locally. No requests for the
// map, catalogue, coordinates or credentials. Positions are in Galactic pc.
function buildField(size=896){
  let seed=681921;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)+.5)/4294967296;
  const gaussian=()=>Math.sqrt(-2*Math.log(rand()))*Math.cos(6.28318530718*rand());
  const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
  const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
  const bell=x=>Math.exp(-.5*x*x);
  // Kink radius, azimuth and pitches from Reid et al. 2019 Table 2.
  // Endpoints outside the measured range only guide the illustration.
  const fits=[
    [-8,34,9,8.26,11.4,11.4],[2,97,24,6.04,17.1,1],[-23,115,40,8.87,10.3,8.7],
    [0,104,23,4.91,14.1,12.1],[5,54,18,4.46,-1,19.5],[-16,71,18,12.24,3,9.4],[15,18,15,3.52,-4.2,-4.2]
  ];
  const guides=[[[[-39,10.85],[-25,9.48]],[[46,7.42],[65,6.86]],0.25,0.57],[[[-169,17.8],[-124,14.65],[-82,11.4],[-40,8.72]],[[135,5.35],[173,4.27],[211,3.95]],0.34,0.92],[[[-174,18.6],[-105,14.4],[-57,11.65]],[[152,6.32],[190,5.35],[226,4.47],[254,3.86]],0.39,1.2],[[[-276,16.6],[-216,12.3],[-155,9.8],[-104,8.3],[-56,6.88]],[[128,3.38],[154,3.31]],0.33,1.15],[[[-306,15.4],[-263,12.8],[-206,10.1],[-154,8.12],[-101,6.38],[-45,4.75]],[[79,2.92]],0.27,0.77],[[[-90,17.85],[-57,15.4],[-36,13.46]],[[123,9.05],[181,7.7],[232,6.65],[265,5.48]],0.51,0.52],[[[-51,3.82],[-18,3.5]],[[62,3.7],[110,3.65]],0.22,0.3]];
  const rad=Math.PI/180,n=size*size,pitch=36/size;
  const arms=Array.from({length:2048},()=>[]);
  for(let j=0;j<fits.length;j++){
    const [lo,hi,kink,r,a,b]=fits[j],[pre,post,width,power]=guides[j];
    const radii=[...pre,...[lo,kink,hi].map(t=>[t,r*Math.exp(-(t-kink)*rad*Math.tan((t<=kink?a:b)*rad))]),...post];
    const start=pre[0][0],end=post.at(-1)[0];
    for(let k=0;k<arms.length;k++)for(let turn=-1;turn<=1;turn++){
      const beta=(k+.5)*360/arms.length-180+360*turn;
      if(beta<start||beta>end)continue;
      const index=radii.findIndex(q=>q[0]>=beta);
      if(index<=0)continue;
      const [t,x]=radii[index-1],[u,y]=radii[index];
      const R=beta>=lo&&beta<=hi?r*Math.exp(-(beta-kink)*rad*Math.tan((beta<=kink?a:b)*rad)):x+(y-x)*(beta-t)/(u-t);
      arms[k].push([R,width,power*smooth(start,start+33,beta)*smooth(end,end-43,beta)]);
    }
  }
  // Smooth multiscale density, equivalent to the atlas' four display fields.
  function noise(base,decay){
    const out=new Float32Array(n);
    let sum=0,amp=1;
    for(let k=base;k<size*1.4;k*=2){
      const edge=k+1,grid=Float32Array.from({length:edge*edge},gaussian);
      for(let y=0;y<size;y++){
        let v=y*k/size,i=v|0;v-=i;v*=v*(3-2*v);
        for(let x=0;x<size;x++){
          let u=x*k/size,j=u|0;u-=j;u*=u*(3-2*u);
          const p=i*edge+j;
          out[y*size+x]+=amp*((1-v)*(grid[p]*(1-u)+grid[p+1]*u)+v*(grid[p+edge]*(1-u)+grid[p+edge+1]*u));
        }
      }
      sum+=amp*amp;amp*=decay;
    }
    const factor=1.36/Math.sqrt(sum);
    for(let i=0;i<n;i++)out[i]*=factor;
    return out;
  }
  const nx=noise(19,.63),ny=noise(24,.61),clump=noise(30,.85),fine=noise(96,.89),opacity=noise(26,.82);
  const gas=new Float32Array(n),young=new Float32Array(n),old=new Float32Array(n);
  const field=new Uint8Array(n*4);
  const encode=x=>Math.round(255*Math.sqrt(clamp(x,0,1)));
  for(let i=0;i<n;i++){
    const x=(i%size+.5)*pitch-18,y=((i/size|0)+.5)*pitch-18,R=Math.sqrt(x*x+y*y);
    if(R>=17.5)continue;
    const a=nx[i],b=ny[i],X=x+.16*a,Y=y+.16*b;
    const r=Math.sqrt(X*X+Y*Y),angle=Math.atan2(Y,-X);
    let light=0,dust=0,trace=0;
    for(const arm of arms[(Math.floor((.5+angle/(2*Math.PI))*2048))&2047]){
      const d=r-arm[0],w=arm[1]*(.87+.022*R)*Math.max(.62,1+.16*b),p=arm[2];
      if(Math.abs(d)>7*w+.5)continue;
      light+=p*(.86*bell(d/w)+.26*bell(d/(2.1*w))+.28*bell((d-.13*a)/.095));
      dust+=p*(1.31*bell((d+.26+.065*b)/(.39*w))+.44*bell((d+.35)/w)+.48*bell((d+.066+.05*a)/(.19*w)));
      trace+=p*bell(d/(2.6*w));
    }
    const u=.891*x-.454*y,v=.454*x+.891*y,taper=smooth(17.5,11,R);
    const oval=bell((Math.sqrt(u*u+v*v*1.72)-4.38-.11*a)/.30);
    const lane=bell((Math.abs(v+.16*Math.tanh(u*1.35)+.08*b)-.56+.17*Math.cos(u*1.1))/.113)*smooth(4.6,2.66,Math.abs(u));
    const bar=Math.exp(-Math.pow(Math.pow(Math.abs(u)/3.43,2.6)+Math.pow(Math.abs(v)/.79,2.1),.72));
    old[i]=taper*(.57*Math.exp(-R/4.85)*(1+.37*trace)+1.10*bar+.027*oval)*Math.exp(.1*clump[i]+.11*fine[i]);
    young[i]=(light+.24*oval)*taper*Math.exp(-.06*(R-6)+clamp(.65*clump[i]+.5*fine[i]-.28,-2.1,2.3))*smooth(2.45,4.15,R);
    dust=(dust+.6*oval+1.1*lane+.075*smooth(.75,4,R))*taper*Math.exp(clamp(.73*opacity[i]+.32*fine[i]-.25,-2.4,1.95));
    field[4*i]=encode(old[i]/2.1);field[4*i+2]=encode(dust/6);
  }
  function sampler(weights,exponent){
    const cdf=new Float64Array(n);let total=0;
    for(let i=0;i<n;i++)cdf[i]=total+=Math.pow(weights[i],exponent);
    return ()=>{
      let low=0,high=n-1;const p=rand()*total;
      while(low<high){const m=(low+high)>>>1;if(cdf[m]<p)low=m+1;else high=m;}
      return low;
    };
  }
  const births=sampler(young,1.47),sites=[];
  const reach=Math.ceil(.22/pitch);
  for(let j=0;j<4300;j++){
    const i=births(),strength=clamp(Math.exp(-.45+.83*gaussian()),.14,6);
    sites.push(i);
    for(let dy=-reach;dy<=reach;dy++)for(let dx=-reach;dx<=reach;dx++){
      const k=i+dy*size+dx,d=pitch*Math.sqrt(dx*dx+dy*dy);
      young[k]+=strength*(.63*bell(d/.041)+.31*bell(d/.096));
      if(j<1280)gas[k]+=strength*(.98*bell(d/.030)+.32*bell(d/.083))*Math.exp(.38*fine[k]);
    }
  }
  for(let i=0;i<n;i++){field[4*i+1]=encode(young[i]/9);field[4*i+3]=encode(gas[i]/3.6);}
  const large=sampler(old,1),blue=sampler(young,1);
  const main=280000,near=42000,points=new ArrayBuffer((main+near)*8),xyz=new Int16Array(points),color=new Uint8Array(points);
  for(let i=0;i<main+near;i++){
    const p=rand(),hot=p<.57,cluster=p<.17;
    const k=cluster?sites[sites.length*rand()|0]:hot?blue():large();
    const w=cluster?.02+.107*rand():pitch*.34;
    let x=(k%size+.5)*pitch-18+w*gaussian(),y=((k/size|0)+.5)*pitch-18+w*gaussian(),r=Math.sqrt(x*x+y*y);
    let z=gaussian()*(cluster?.63*w:(hot?.076:p>.91?.85:.31)+.0038*Math.max(0,r-5)**2);
    if(i>=main){
      const a=rand()*Math.PI*2,d=.20+3.8*rand()**.68;
      x=d*Math.cos(a)-8.15;y=d*Math.sin(a);z=gaussian()*(p>.86?.83:.265);
    }else if((x+8.15)**2+y*y+z*z<.04){i--;continue;}
    z+=Math.max(0,r-9.2)**2*.009*(.72*y-.69*x)/Math.max(1,r);
    xyz[4*i]=Math.round(x*1000);xyz[4*i+1]=Math.round(y*1000);xyz[4*i+2]=Math.round(z*1000);
    color[8*i+6]=clamp(hot?43+32*gaussian():152+55*gaussian(),0,255);
    color[8*i+7]=clamp(255*((hot?.94:.68)*(.046+.5*rand()**5)+(rand()<.013?.38+.58*rand():0)),1,255);
  }
  // Periodic, trilinearly sampled structure breaks up the thin gas layer.
  const clouds=new Uint8Array(128**3),cloud=new Float32Array(clouds.length);
  for(let m=8;m<=128;m*=2){
    const g=Float32Array.from({length:m**3},gaussian);
    for(let i=0;i<cloud.length;i++){
      const x=(i&127)*m/128,y=((i>>7)&127)*m/128,z=(i>>14)*m/128;
      const X=x|0,Y=y|0,Z=z|0,u=x-X,v=y-Y,w=z-Z;
      let a=0;
      for(let k=0;k<2;k++)for(let j=0;j<2;j++){
        const q=((Z+k)%m*m+(Y+j)%m)*m;
        a+=(k?w:1-w)*(j?v:1-v)*(g[q+X]*(1-u)+g[q+(X+1)%m]*u);
      }
      cloud[i]+=a*(m===128?.30:m===64?.72:1);
    }
  }
  for(let i=0;i<cloud.length;i++)clouds[i]=clamp(127.5+cloud[i]*41,0,255);
  return {field,points,clouds,gaia:new ArrayBuffer(0),info:{size,main,near,gaia:0}};
}

const common=`
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec3 eye,forward,side,up;
uniform vec2 viewport,center,resolution;
uniform float focal,scale,warp,ortho,radius,exposure;
uniform sampler2D disc,early,late;
uniform bool absorb,drawGaia;
const vec3 gc=vec3(8150.,0.,0.);
vec3 compressPc(vec3 p){
  if(warp==0.)return p;
  float r=max(.01,length(p));
  return p*(asinh(r/300.)/(warp*r));
}
// Optical transmission accumulated in eight bins along the *display* chord.
// The volume pass integrates physical path lengths even in compressed views.
vec2 crossing(vec3 p,vec3 d){
  float b=dot(p,d);
  float h=sqrt(max(0.,radius*radius-dot(p-b*d,p-b*d)));
  float begin=max(0.,-b-h);
  return vec2(begin,1./max(.001,h-b-begin));
}
float through(float fraction,vec4 lo,vec4 hi){
  if(fraction<=0.)return 1.;
  if(fraction>=1.)return hi.w;
  float s=fraction*8.;
  int i=int(s);
  vec4 a=i<4?vec4(1.,lo.xyz):vec4(lo.w,hi.xyz);
  vec4 b=i<4?lo:hi;
  return mix(a[i%4],b[i%4],fract(s));
}
float plane(vec2 g,float r){
  float x=max(0.,r-9.2);
  return x*x*.009*dot(vec2(-.69,.72),g)/max(1.,r);
}
float bell(float t){return exp(-.5*t*t);}
`;
const milky=`#version 300 es
`+common+`
uniform int samples;
uniform highp sampler3D turbulence;
uniform sampler2D volume;
uniform bool galaxy;
uniform float showSky;
uniform sampler2D panorama;
const float pi=3.14159265;
out vec4 outColor;
float jitter(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}
vec3 integrate(vec3 start,vec3 ray,vec4 lo,vec4 hi){
  // Intersect the galactocentric disc in linear mode. In asinh mode
  // intersect its enclosing solar sphere, mapping individual steps back to pc.
  vec3 o=start-gc;
  float extent=18400.;
  if(warp>0.){o=start;extent=asinh(27000./300.)/warp;}
  float b=dot(o,ray);
  vec3 q=o-b*ray;
  float det=extent*extent-dot(q,q);
  if(det<=0.)return vec3(0.);
  float s=sqrt(det);
  float t0=max(0.,-b-s),t1=-b+s;
  if(warp==0.&&abs(ray.z)>.00001){
    float mid=-o.z/ray.z,halfRange=2330./abs(ray.z);
    t0=max(t0,mid-halfRange);t1=min(t1,mid+halfRange);
  }
  if(t1<=t0)return vec3(0.);
  vec2 entry=crossing(start,ray);
  vec3 light=vec3(0.);
  vec3 T=vec3(1.);
  float len=t1-t0;
  int n=int(clamp(float(samples)*((warp>0.)?3.0:(.79+len*.000086)),18.,175.));
  float dt=len/float(n);
  float j=jitter(gl_FragCoord.xy);
  float meanScale=ortho>0.?1./scale:(t0+t1)*.5/focal;
  float mip=clamp(log2(max(.5,meanScale*viewport.x/resolution.x/40.18))-.65,0.,4.);
  float closeEye=1.-smoothstep(4200.,15500.,length(eye));
  float lowAngle=1.-smoothstep(.06,.45,abs(ray.z));
  for(int i=0;i<176;i++){
    if(i>=n||T.g<.004)break;
    float t=t0+(float(i)+.5+(j-.5)*.83)*dt;
    vec3 at=start+ray*t;
    float ds=.001*dt;
    if(warp>0.){
      float r=max(.01,length(at)),w=warp*r,c=dot(at,ray)/r;
      float k=300.*sinh(w)/r;
      ds*=length(vec2(sqrt(max(0.,1.-c*c))*k,c*300.*warp*cosh(w)));
      at*=k;
    }
    vec3 p=.001*(at-gc);
    float r=length(p.xy);
    if(r>=17.9)continue;
    float z=p.z-plane(p.xy,r);
    if(abs(z)>2.64||abs(p.z)>2.33)continue;
    vec4 a=textureLod(disc,p.xy/36.+.5,mip);
    a=a*a*vec4(2.1,9.,6.,3.6);
    float flare=max(r-9.,0.);
    float f=1.+flare*flare*.009;
    // The decorrelated 3D clouds break up dense birth sites into filaments
    // and let dark gas cross in front of diffuse, vertically thicker stars.
    float x=0.,y=0.;
    if(abs(z)<.52){
      vec3 wind=vec3(.3*p.x-.92*p.y,.92*p.x+.3*p.y,z);
      x=textureLod(turbulence,vec3(p.xy,1.73*z)*.54,mip*.65).r-.5;
      y=textureLod(turbulence,wind*vec3(1.41,2.53,2.8)+.8,mip).r-.5;
    }
    float bubbles=clamp(1.+1.6*x+1.22*y,.08,2.2);
    float mid=bell((z-.079*x-.038*y)/(.081*f));
    float young=bell((z+.071*y-.043*x)/(.057*f));
    float thin=bell(z/(.235*f)),thick=bell(z/(.773*f));
    float coreDist=length(vec3(p.xy,p.z*1.48));
    float bulge=exp(-coreDist*1.24)*.78+2.34*exp(-coreDist*4.4);
    float bar=bell(dot(p.xy,vec2(.891,-.454))/2.07)*bell(dot(p.xy,vec2(.454,.891))/.51)*bell(p.z/.33);
    bulge+=bar*.84;
    float red=a.r*(.83*thin+.127*thick)/f;
    float blue=(a.g/(1.+.16*a.g))*(1.47*young*bubbles+.097*thin)/f;
    float gas=a.a*young*max(.15,1.+1.9*y+.6*x)/f;
    vec3 old=mix(vec3(1.,.69,.43),vec3(.85,.87,1.),smoothstep(1.,7.,r));
    vec3 source=red*old+blue*vec3(.428,.63,1.)+gas*vec3(3.00,.14,.61)
               +bulge*vec3(1.,.72,.48);
    source*=(1.-smoothstep(1.23,2.31,abs(p.z)));
    // Illustrative narrow extinction lanes are suppressed inside the selected
    // map. Their separate field never acts as an extension of a measured ray.
    float outMap=smoothstep(radius,radius+230.,length(at));
    float turbulenceFactor=exp(2.65*x-1.53*y-.26);
    float tau=(a.b*(8.75*mid+.83*young)*turbulenceFactor+.08*thin)*outMap*ds/f;
    vec3 tr=exp(-vec3(.73,1.,1.27)*tau);
    float screen=through((t-entry.x)*entry.y,lo,hi);
    vec3 filterColor=absorb?vec3(pow(screen,.83),screen,pow(screen,1.22)):vec3(screen);
    light+=T*filterColor*sqrt(tr)*source*ds;
    T*=tr;
  }
  // Integrate the compact nuclear component analytically to prevent flicker
  // when a ray is coarser than the nucleus.
  vec3 nc=compressPc(gc)-start;
  float u=dot(nc,ray);
  if(u>0.){
    float re=length(nc-u*ray)*.001;
    if(warp>0.)re*=8150./max(.001,length(compressPc(gc)));
    float nuc=2.05*exp(-re*5.7)+3.25*exp(-re*23.);
    light+=nuc*vec3(1.,.81,.60)*sqrt(T)*through((u-entry.x)*entry.y,lo,hi);
  }
  // Exposure varies slowly from a sightline inside the disk to an outer view.
  light*=exposure*mix(1.135,absorb?.83:.307,closeEye)*(1.-.11*lowAngle);
  // Diffuse old stellar halo, projected analytically outside the thin-disk slab.
  if(warp==0.){
    vec3 halo=vec3(o.xy,1.64*o.z),axis=normalize(vec3(ray.xy,1.64*ray.z));
    float t=dot(-halo,axis);
    float r=length(halo+max(t,0.)*axis)*.001;
    light+=vec3(.056,.045,.043)*exp(-r*.177)*smoothstep(-3000.,2500.,t)*exposure*sqrt(T)*hi.w;
  }
  light*=vec3(.95,.95,1.);
  vec3 mapped=light/(1.+light*.98);
  return pow(max(vec3(0.),mapped),vec3(.995));
}
void main(){
  vec2 uv=gl_FragCoord.xy/resolution;
  vec2 planeCoord=vec2(uv.x,1.-uv.y)*viewport-center;
  vec3 offset=side*planeCoord.x-up*planeCoord.y;
  vec3 skyDir=normalize(forward+offset/focal);
  vec3 ray=mix(skyDir,forward,ortho);
  vec3 pos=eye+ortho*offset/scale;
  vec4 dust=texture(volume,uv);
  vec4 lo=texture(early,uv),hi=texture(late,uv);
  // SKY
  if(galaxy){
    base=vec3(.009,.012,.022)+integrate(pos,ray,lo,hi);
  }else if(absorb){
    base*=vec3(pow(hi.w,.83),hi.w,pow(hi.w,1.22));
  }else base*=.13+.87*hi.w;
  if(!absorb)base+=dust.rgb;
  outColor=vec4(base,1.);
}`;

const stars=`#version 300 es
`+common+`
layout(location=0) in vec3 xyz;
layout(location=1) in vec2 values;
uniform int population;
uniform float fidelity;
out vec3 tint;
out float sparkle;
void main(){
  gl_Position=vec4(3.,3.,1.,1.);
  gl_PointSize=1.;
  tint=vec3(0.);sparkle=0.;
  bool distant=population==3;
  vec3 p=population==2?xyz:xyz+gc;
  vec3 at=distant?xyz:compressPc(p)-eye;
  float z=dot(at,forward);
  if(z<=.5)return;
  vec2 shift=vec2(dot(at,side),dot(at,up));
  float k=(ortho>0.&&!distant)?scale:focal/z;
  vec2 uv=(vec2(center.x,viewport.y-center.y)+shift*k)/viewport;
  if(any(lessThan(uv,vec2(-.015)))||any(greaterThan(uv,vec2(1.015))))return;
  float d=ortho>0.&&!distant?focal/scale:length(at);
  float temp=values.x,lum=values.y;
  float peak=0.,dia=1.,shine=0.;
  if(distant){
    peak=.05+.54*pow(lum,7.);
    dia=2.95+7.1*pow(lum,8.);shine=lum*.53;
    peak*=.58+.42*smoothstep(2000.,12000.,length(eye));
  }else if(population==2){
    if(!drawGaia||d>1800.)return;
    // Observed G shifted to camera distance. BP-RP only tints the sprite.
    float g=values.y+5.*log(max(.01,d)/10.)/log(10.);
    temp=clamp((values.x+.28)*.45,0.,1.);
    lum=clamp((12.8-g)/8.9,0.,1.);
    peak=(.049+lum*lum*1.17)*(1.-smoothstep(9.,13.5,g))*(1.-smoothstep(480.,1800.,d));
    dia=3.35+13.3*lum*lum;
    shine=1.12*lum;
  }else{
    float near=1.-smoothstep(900.,14200.,d);
    float local=1.-smoothstep(90.,1750.,d);
    float weight=population==1?(1.-smoothstep(1400.,5600.,d))*.80:1.;
    if(weight<.002)return;
    peak=(.046+.72*lum*lum)*(.54+near*.72+local*1.33)*weight;
    dia=(2.43+5.3*lum*lum)*(1.+near*.61+local*1.55);
    shine=lum*(.68+near*.28+local*.35);
    peak*=min(1.12,46000./max(d,1.));
    peak*=.92+.08*fidelity;
  }
  if(peak<.004)return;
  vec3 ray=(ortho>0.&&!distant)?forward:normalize(at);
  vec3 start=(ortho>0.&&!distant)?eye+side*shift.x+up*shift.y:eye;
  vec2 entry=crossing(start,ray);
  float fraction=distant?1.:(length(compressPc(p)-start)-entry.x)*entry.y;
  float screen=through(fraction,textureLod(early,uv,0.),textureLod(late,uv,0.));
  if(!absorb)screen=.1+.9*screen;
  if(screen<.003)return;
  if(!distant&&population!=2){
    // Attenuation through nearby model dust, plus a grazing-angle path term.
    vec2 xy=xyz.xy*.001;
    float r=length(xy),h=xyz.z*.001-plane(xy,r);
    float a=textureLod(disc,xy/36.+.5,1.).b;
    float height=clamp(.5+.50*sign(ray.z)*h/.145,0.,1.);
    float lane=smoothstep(radius,radius+230.,length(p))*a*a*6.;
    screen*=exp(-min(4.7,(lane*1.8*height+.13*smoothstep(1200.,9400.,d))/(.064+abs(ray.z))));
  }
  vec3 hue=mix(vec3(.40,.60,1.),vec3(1.,.96,.94),smoothstep(.08,.55,temp));
  hue=mix(hue,vec3(1.,.58,.29),smoothstep(.56,1.,temp));
  if(!absorb)peak*=.80+.20*smoothstep(4000.,12000.,length(eye));
  tint=peak*screen*mix(hue,vec3(1.),lum*.18)*sqrt(exposure);
  sparkle=shine;
  gl_PointSize=max(2.,dia*resolution.x/viewport.x);
  gl_Position=vec4(uv*2.-1.,0.,1.);
}`;
const sparkle=`#version 300 es
precision highp float;
in vec3 tint;
in float sparkle;
out vec4 outColor;
void main(){
  vec2 p=abs(gl_PointCoord*2.-1.);
  float r=dot(p,p);
  if(r>1.)discard;
  float core=1.14*exp(-r*37.);
  float glow=.22*exp(-r*5.4)+.072*exp(-r*2.6);
  float spike=smoothstep(.64,1.,sparkle)*.25*exp(-min(p.x,p.y)*65.-2.7*sqrt(r));
  outColor=vec4(tint*(core+glow+spike)*(1.-r),1.);
}`;


// Original deterministic, sparse guide stars at infinity. Not catalogue rows.
function infinity(){
  const sky=new Float32Array(44000*5);
  let s=328;
  const random=()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)+.5)/4294967296;
  for(let i=0;i<sky.length;i+=5){
    const a=6.2831853*random(), z=2*random()-1, r=Math.sqrt(1-z*z);
    sky.set([r*Math.cos(a)*10000,r*Math.sin(a)*10000,z*10000,random(),random()],i);
  }
  return sky;
}
function setupGalaxy(gl,vertex,shader,skyShader,model){
  const program=(v,f)=>{
    const p=gl.createProgram();
    gl.attachShader(p,shader(gl,gl.VERTEX_SHADER,v));
    gl.attachShader(p,shader(gl,gl.FRAGMENT_SHADER,f));
    gl.linkProgram(p);
    if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
    const uniforms={};
    for(let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i++){
      const k=gl.getActiveUniform(p,i).name;uniforms[k]=gl.getUniformLocation(p,k);
    }
    return {p,u:uniforms};
  };
  const backdrop=program(vertex,milky.replace('// SKY',skyShader));
  const points=program(stars,sparkle);
  const flat=gl.TEXTURE_2D;
  function tex(i){
    gl.activeTexture(gl.TEXTURE0+i);
    const t=gl.createTexture();gl.bindTexture(flat,t);
    for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(flat,k,gl.CLAMP_TO_EDGE);
    gl.texParameteri(flat,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(flat,gl.TEXTURE_MAG_FILTER,gl.LINEAR);return t;
  }
  const frame=gl.createFramebuffer();
  const slots=[3,4,5].map(tex);
  const disc=tex(6);
  gl.texImage2D(flat,0,gl.RGBA,model.info.size,model.info.size,0,gl.RGBA,gl.UNSIGNED_BYTE,model.field);
  gl.generateMipmap(flat);
  gl.texParameteri(flat,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.activeTexture(gl.TEXTURE7);
  gl.bindTexture(gl.TEXTURE_3D,gl.createTexture());
  gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,128,128,128,0,gl.RED,gl.UNSIGNED_BYTE,model.clouds);
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_3D);
  function buffer(data,packed){
    const vao=gl.createVertexArray();gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0,3,packed?gl.SHORT:gl.FLOAT,false,packed?8:20,0);
    gl.vertexAttribPointer(1,2,packed?gl.UNSIGNED_BYTE:gl.FLOAT,packed,packed?8:20,packed?6:12);
    gl.bindVertexArray(null);
    return vao;
  }
  const global=buffer(model.points,true),catalogue=buffer(model.gaia,false),outer=buffer(infinity(),false);
  let width=0,height=0;
  function begin(w,h){
    gl.bindFramebuffer(gl.FRAMEBUFFER,frame);
    if(w!==width||h!==height){
      width=w;height=h;
      slots.forEach((t,i)=>{
        gl.activeTexture(gl.TEXTURE3+i);
        gl.bindTexture(flat,t);
        gl.texImage2D(flat,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,flat,t,0);
      });
      gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Incomplete extinction frame');
    }
  }
  function finish(f,state,active,rotating){
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    function use({p,u}){
      gl.useProgram(p);
      for(const [name,value] of Object.entries({panorama:1,volume:3,early:4,late:5,disc:6,turbulence:7,
        galaxy:+(state.sky==='model'),absorb:+state.absorb,drawGaia:+state.gaia})){
        if(u[name])gl.uniform1i(u[name],value);
      }
      gl.uniform2f(u.resolution,width,height);
      gl.uniform2f(u.viewport,f.w,f.h);
      gl.uniform2f(u.center,f.cx,f.cy);
      for(const [k,v] of Object.entries({eye:f.eye,side:f.right,up:f.up,forward:f.dir}))gl.uniform3fv(u[k],v);
      for(const [k,v] of Object.entries({warp:f.warp,focal:f.f,scale:f.scale,ortho:+f.ortho,
        radius:state.radius,exposure:state.exposure,showSky:+(state.sky==='photo')})){
        if(u[k])gl.uniform1f(u[k],v);
      }
      return u;
    }
    let u=use(backdrop);
    gl.uniform1i(u.samples,rotating?54:active?39:90);
    gl.drawArrays(gl.TRIANGLES,0,3);
    if(state.sky!=='model')return;
    u=use(points);
    const lod=active&&!rotating?.60:1;
    gl.uniform1f(u.fidelity,lod);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ZERO,gl.ONE);
    const layer=(vao,kind,first,n)=>{
      gl.bindVertexArray(vao);
      gl.uniform1i(u.population,kind);
      gl.drawArrays(gl.POINTS,first,n);
    };
    layer(outer,3,0,44000);
    layer(global,0,0,Math.ceil(model.info.main*lod));
    layer(global,1,model.info.main,model.info.near);
    const visibleGaia=f.ortho?f.f/f.scale<1800:(f.warp>0||Math.hypot(...f.eye)<2000);
    if(state.gaia&&visibleGaia)layer(catalogue,2,0,model.info.gaia);
    gl.disable(gl.BLEND);gl.bindVertexArray(null);
  }
  return {begin,finish};
}



// One lazily initialized WebGL canvas per document. Model points are painted
// into this canvas only. Selection, counts and data projections belong to the host.
let model,loading,engine,failed=false;
const callbacks=new Set();
function ready(redraw){
  if(model||failed)return Promise.resolve(!!model);
  if(redraw)callbacks.add(redraw);
  if(loading)return loading;
  loading=new Promise(resolve=>{
    let worker,url,finished=false;
    function finish(data){
      if(finished)return;
      finished=true;worker?.terminate();
      if(url)URL.revokeObjectURL(url);
      if(data)model=data;else failed=true;
      resolve(!!model);
      for(const fn of callbacks)requestAnimationFrame(fn);
      callbacks.clear();
    }
    const fallback=()=>{try{finish(buildField(512));}catch{finish(null);}};
    try{
      const body='const build='+buildField.toString()+';const a=build();postMessage(a,[a.field.buffer,a.points,a.clouds.buffer]);';
      url=URL.createObjectURL(new Blob([body],{type:'text/javascript'}));
      worker=new Worker(url);
      worker.onmessage=e=>finish(e.data);
      worker.onerror=e=>{e.preventDefault();fallback();};
    }catch{setTimeout(fallback,0);}
  });
  return loading;
}
function start(){
  const surface=document.createElement('canvas');
  const gl=surface.getContext('webgl2',{alpha:false,depth:false,antialias:false,preserveDrawingBuffer:true});
  if(!gl)throw Error('WebGL2 unavailable');
  surface.addEventListener('webglcontextlost',e=>{e.preventDefault();engine=null;failed=true;});
  surface.addEventListener('webglcontextrestored',()=>{failed=false;});
  const vertex='#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}';
  function shader(g,k,s){
    const sh=g.createShader(k);g.shaderSource(sh,s);g.compileShader(sh);
    if(!g.getShaderParameter(sh,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(sh));
    return sh;
  }
  const galaxy=setupGalaxy(gl,vertex,shader,'vec3 base=vec3(.008);',model);
  const clear=new Float32Array([0,0,0,0]),full=new Float32Array([1,1,1,1]);
  let last='';
  return (f,exposure)=>{
    const k=[f.w,f.h,f.eye,f.dir,f.up,f.right,f.scale,f.ortho,f.f,exposure].join('/');
    if(last===k)return surface;
    const ratio=Math.min(1.25,devicePixelRatio||1,Math.sqrt(820000/(f.w*f.h)));
    const w=Math.max(1,Math.round(f.w*ratio)),h=Math.max(1,Math.round(f.h*ratio));
    if(surface.width!==w||surface.height!==h){surface.width=w;surface.height=h;}
    gl.viewport(0,0,w,h);galaxy.begin(w,h);
    gl.clearBufferfv(gl.COLOR,0,clear);
    gl.clearBufferfv(gl.COLOR,1,full);gl.clearBufferfv(gl.COLOR,2,full);
    galaxy.finish(f,{sky:'model',absorb:true,gaia:false,radius:0,exposure},true,true);
    last=k;return surface;
  };
}
function frame(w,h,yaw,tilt,camera={}){
  const c=Math.cos(yaw),s=Math.sin(yaw),t=Math.sin(tilt),q=Math.cos(tilt);
  const dir=[s*q,c*q,-t],right=[c,-s,0],up=[s*t,c*t,q];
  const scale=Math.min(.45*w,.46*h)/Math.max(.1,camera.scale||185);
  const focal=h/(2*Math.tan(21*Math.PI/180));
  const center=camera.center||camera.target||[0,0,0];
  const eye=dir.map((d,i)=>(Number(center[i])||0)-d*focal/scale);
  return {w,h,cx:w/2,cy:h/2,eye,dir,right,up,scale,f:focal,ortho:false,warp:0};
}
function image(f,exposure=.61,redraw){
  if(failed||f.w<2||f.h<2)return null;
  if(!model){ready(redraw);return null;}
  try{
    engine??=start();
    return engine(f,exposure);
  }catch(e){failed=true;console.warn('Using the original sky.',e);return null;}
}
function paint(ctx,w,h,yaw,tilt,camera={},redraw){
  const scene=image(frame(w,h,yaw,tilt,camera),camera.exposure??.61,redraw);
  if(!scene)return false;
  ctx.drawImage(scene,0,0,w,h);
  return true;
}
const threeViews=new WeakMap();
function three(THREE,scene,camera,canvas,enabled=true,options={}){
  let view=threeViews.get(scene);
  if(!enabled||failed){
    if(view&&scene.background===view.texture)scene.background=view.before;
    return false;
  }
  const w=canvas.clientWidth||canvas.width,h=canvas.clientHeight||canvas.height;
  if(!model){ready(options.redraw);return false;}
  if(!w||!h)return false;
  camera.updateMatrixWorld();
  const m=camera.matrixWorld.elements,pm=camera.projectionMatrix.elements;
  const pc=options.pcPerUnit||1,offset=options.offset||[0,0,0];
  const vector=(i,k=1)=>[m[i]*k,m[i+1]*k,m[i+2]*k];
  const ortho=!!camera.isOrthographicCamera;
  const dir=vector(8,-1),right=vector(0),up=vector(4),f=h*.5*(ortho?1/Math.tan(21*Math.PI/180):pm[5]);
  const scale=ortho?h*.5*pm[5]/pc:f/Math.max(1,pc*camera.position.length());
  // Local orthographic catalogues retain their own constant projection.
  // The context sky uses a matched perspective at the target plane.
  const target=options.target;
  const eye=vector(12,pc).map((x,i)=>offset[i]+(ortho?(target?.getComponent(i)||0)*pc-dir[i]*f/scale:x));
  const key=[w,h,eye,dir,up,scale,f,options.exposure].join('/');
  if(!view){
    const layer=document.createElement('canvas'),texture=new THREE.CanvasTexture(layer);
    if(THREE.SRGBColorSpace)texture.colorSpace=THREE.SRGBColorSpace;
    else if(THREE.sRGBEncoding)texture.encoding=THREE.sRGBEncoding;
    texture.generateMipmaps=false;texture.minFilter=THREE.LinearFilter;
    view={texture,layer,ctx:layer.getContext('2d'),before:scene.background};
    threeViews.set(scene,view);
  }
  if(view.key!==key){
    const sky=image({w,h,cx:w/2,cy:h/2,eye,dir,right,up,f,scale,warp:0,ortho:false},options.exposure??.64);
    if(!sky)return false;
    if(view.layer.width!==sky.width||view.layer.height!==sky.height){view.layer.width=sky.width;view.layer.height=sky.height;}
    view.ctx.drawImage(sky,0,0);view.texture.needsUpdate=true;view.key=key;
  }
  if(scene.background!==view.texture)view.before=scene.background;
  scene.background=view.texture;return true;
}
function dispose(scene){
  const view=threeViews.get(scene);if(!view)return;
  if(scene.background===view.texture)scene.background=view.before;
  view.texture.dispose();threeViews.delete(scene);
}
return Object.freeze({frame,paint,ready,three,dispose,image,buildField,setupGalaxy,get available(){return !!model&&!failed;}});
})();
// END Galactic XYZ volumetric sky

// A paint-only layer below Plotly's 3D canvas. Never create traces or alter
// data, picking, camera, ranges or the neighboring velocity scene.
globalThis.XYZPlotSky ??= (()=>{
  const plots=new WeakMap(),keys=['x','y','z'];
  const vec=v=>keys.map(k=>Number(v?.[k])||0);
  const unit=v=>{const n=Math.hypot(...v)||1;return v.map(x=>x/n);};
  const cross=(u,v)=>u.map((_,i)=>u[(i+1)%3]*v[(i+2)%3]-u[(i+2)%3]*v[(i+1)%3]);
  function spatial(s){
    return !!s&&keys.every(k=>{
      const title=s[k+'axis']?.title;
      const t=String(title?.text??title??'').replace(/<[^>]*>/g,'').trim();
      return new RegExp('^'+k+'\\b','i').test(t)&&!/(km|mag|mas)/i.test(t);
    });
  }
  function layout(input,enable=spatial(input.scene)){
    const s=input.scene;
    if(!s||!enable)return input;
    s.bgcolor='rgba(0,0,0,0)';
    for(const key of keys){
      const a=s[key+'axis'];
      if(!a)continue;
      a.showbackground=false;a.gridcolor='rgba(155,186,214,.26)';
      a.zerolinecolor='rgba(175,205,234,.47)';a.color='#d6e2ef';
      a.tickfont={...a.tickfont,color:'#d6e2ef'};
      if(typeof a.title==='string')a.title={text:a.title};
      if(a.title)a.title={...a.title,font:{...a.title.font,color:'#d6e2ef'}};
    }
    return input;
  }
  function draw(panel,state){
    state.frame=0;
    const s=panel._fullLayout?.scene,scene=s?._scene;
    const glCanvas=scene?.glplot?.canvas||panel.querySelector('[id="scene"] canvas:not(.xyz-model)');
    const parent=glCanvas?.parentElement;
    const remove=()=>{state.canvas?.remove();state.key=null;};
    if(!parent||!scene?.getCamera||!panel.isConnected||!(state.enabled??spatial(s)))return remove();
    const w=glCanvas.clientWidth,h=glCanvas.clientHeight;
    if(!w||!h)return;
    const camera=scene.getCamera(),eye=vec(camera.eye),center=vec(camera.center);
    const ranges=keys.map(k=>s[k+'axis'].range.map(Number));
    const pc=Math.max(...ranges.map(([a,b],i)=>Math.abs(b-a)/(s.aspectratio?.[keys[i]]||1)));
    if(!Number.isFinite(pc)||!pc)return remove();
    const origin=ranges.map(([a,b])=>(a+b)/2);
    const dir=unit(center.map((v,i)=>v-eye[i])),right=unit(cross(dir,vec(camera.up))),up=cross(right,dir);
    const pos=eye.map((v,i)=>origin[i]+v*pc),f=h*.5/Math.tan(Math.PI/8);
    const key=[pos,dir,up,w,h].join('/');
    if(state.key===key&&state.canvas?.parentNode===parent)return;
    const sky=globalThis.XYZMilkyWay.image({w,h,cx:w/2,cy:h/2,eye:pos,dir,right,up,f,scale:f/pc,warp:0,ortho:false},.48,state.request);
    if(!sky)return;
    const layer=state.canvas??=document.createElement('canvas');
    if(layer.parentNode!==parent){
      layer.className='xyz-model';
      layer.setAttribute('aria-hidden','true');
      layer.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
      parent.insertBefore(layer,glCanvas);
    }
    if(layer.width!==sky.width||layer.height!==sky.height){layer.width=sky.width;layer.height=sky.height;}
    layer.getContext('2d').drawImage(sky,0,0);state.key=key;
  }
  function attach(panel,enabled){
    if(!panel?.on)return;
    let state=plots.get(panel);
    if(!state){
      state={};
      state.request=()=>{if(!state.frame)state.frame=requestAnimationFrame(()=>draw(panel,state));};
      plots.set(panel,state);
      for(const e of ['plotly_afterplot','plotly_relayouting','plotly_relayout'])panel.on(e,state.request);
    }
    state.enabled=enabled;state.request();
  }
  return {attach,layout,refresh:p=>plots.get(p)?.request()};
})();
