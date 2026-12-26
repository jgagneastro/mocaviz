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

import {threeMotion} from "moca-motion";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const sceneData = window.MOCAVIZ_FROZEN_XYZ_SCENE || {};
const motion = threeMotion(sceneData.motion);
const frozenState = {
  panels: [],
  hiddenAids: new Set(sceneData.hiddenAids || []),
  selectedOid: sceneData.selectedOid || "",
};
let frozenAnimationFrame = null;

const cleanSceneBackground = "#08090c";
const cleanCircleColor = "#00a8ff";
const cleanReferenceColor = "#00a8ff";
const cleanPlaneColor = "#73c9ff";
const dataPointOpacity = 0.7;
const memberPointSize = 4.4;
const overlayPointRadius = 4.8;
const highlightSizeScale = 0.4;
const highlightLineRadius = 3.2;
const selectionColor = "#ffd21a";
const highlightMarkerColor = "#ffea00";
const verticalReferenceAxisScale = 0.25;

document.addEventListener("DOMContentLoaded", initFrozenScene);

function initFrozenScene() {
  frozenState.panels = (sceneData.panels || []).map(setupFrozenPanel).filter(Boolean);
  renderSummary();
  renderFrozenTable();
  document.getElementById("xuv-recenter-sun")?.addEventListener("click", recenterAllPanelsOnSun);
  document.addEventListener("visibilitychange", refreshFrozenAnimation);
  refreshFrozenAnimation();
}

function setupFrozenPanel(panelData) {
  const container = document.querySelector(`[data-frozen-canvas="${cssEscape(panelData.key)}"]`);
  const legendEl = document.querySelector(`[data-frozen-legend="${cssEscape(panelData.key)}"]`);
  const tooltipEl = document.querySelector(`[data-frozen-tooltip="${cssEscape(panelData.key)}"]`);
  const plotEl = document.querySelector(`[data-frozen-panel="${cssEscape(panelData.key)}"]`);
  if (!container) return null;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(panelData.showAxes ? "#eeeeef" : cleanSceneBackground);
  const camera = new THREE.PerspectiveCamera(Number(panelData.camera?.fov || 42), 1, 0.1, 20000);
  camera.up.fromArray(panelData.camera?.up || [0, 0, 1]);
  camera.position.fromArray(panelData.camera?.position || [265, -340, 250]);
  camera.near = Number(panelData.camera?.near || 0.1);
  camera.far = Number(panelData.camera?.far || 20000);
  camera.updateProjectionMatrix();

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = "xuv-three-renderer";
  container.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = "xuv-three-label-layer";
  container.appendChild(labelRenderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.rotateSpeed = 0.48;
  controls.zoomSpeed = 1.08;
  controls.panSpeed = 0.62;
  controls.screenSpacePanning = true;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.PAN,
  };
  if ("zoomToCursor" in controls) controls.zoomToCursor = false;
  controls.target.fromArray(panelData.camera?.target || panelData.bounds?.center || [0, 0, 0]);
  controls.maxDistance=Math.max(camera.position.distanceTo(controls.target),(panelData.bounds?.radius||0)*3);

  const ambient = new THREE.AmbientLight(0xffffff, 0.62);
  const key = new THREE.DirectionalLight(0xffffff, 1.25);
  key.position.set(0.7, -1.2, 1.4);
  scene.add(ambient, key);

  const dataGroup = new THREE.Group();
  const selectedGroup = new THREE.Group();
  scene.add(dataGroup, selectedGroup);

  const panel = {
    data: panelData,
    scene,
    camera,
    renderer,
    labelRenderer,
    controls,
    container,
    plotEl,
    legendEl,
    tooltipEl,
    dataGroup,
    selectedGroup,
    pickObjects: [],
    raycaster: new THREE.Raycaster(),
    pointer: new THREE.Vector2(),
    pointTexture: createPointTexture(),
    galaxyMesh: null,
    isVisible: true,
  };
  panel.raycaster.params.Points.threshold = 5;

  addReferenceObjects(panel);
  if (panelData.galaxyActive) addGalaxyBackground(panel);
  addModelObjects(panel);
  addErrorObjects(panel);
  addMemberObjects(panel);
  addOverlayObjects(panel);
  if (panelData.showAssociationLabels !== false) addAssociationCenterLabels(panel);
  renderSelectedMarker(panel);
  if (panelData.showLegend === false) {
    if (legendEl) legendEl.hidden = true;
  } else {
    renderLegend(panel);
  }
  applyLegendVisibility();

  controls.update();
  motion.bind(panel, event => onPointerUp(panel, event));
  renderer.domElement.addEventListener("pointermove", (event) => onPointerMove(panel, event));
  renderer.domElement.addEventListener("pointerleave", () => hideTooltip(panel));
  renderer.domElement.addEventListener("contextmenu", (event) => event.preventDefault());
  renderer.domElement.addEventListener("dblclick", () => {
    frozenState.selectedOid = "";
    renderSelectedMarkers();
    renderFrozenTable();
  });

  const resize = () => resizePanel(panel);
  new ResizeObserver(resize).observe(container);
  if ("IntersectionObserver" in window) {
    panel.intersectionObserver = new IntersectionObserver((entries) => {
      panel.isVisible = entries.some((entry) => entry.isIntersecting && entry.intersectionRatio > 0);
      refreshFrozenAnimation();
    }, { rootMargin: "120px 0px", threshold: 0.01 });
    panel.intersectionObserver.observe(container);
  }
  window.addEventListener("resize", debounce(resize, 100));
  resize();
  return panel;
}

function resizePanel(panel) {
  const rect = panel.container.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  panel.camera.aspect = width / height;
  panel.camera.updateProjectionMatrix();
  panel.renderer.setSize(width, height, false);
  panel.labelRenderer.setSize(width, height);
}

function animateFrozenScene() {
  frozenAnimationFrame = null;
  if (document.hidden) return;
  frozenState.panels.forEach((panel) => {
    if (!panel.isVisible) return;
    updateGalaxyBackground(panel);
    panel.renderer.render(panel.scene, panel.camera);
    panel.labelRenderer.render(panel.scene, panel.camera);
  });
  if (shouldAnimateFrozenScene()) frozenAnimationFrame = requestAnimationFrame(animateFrozenScene);
}

function shouldAnimateFrozenScene() {
  return !document.hidden && frozenState.panels.some((panel) => panel.isVisible !== false);
}

function refreshFrozenAnimation() {
  if (!shouldAnimateFrozenScene()) {
    if (frozenAnimationFrame !== null) cancelAnimationFrame(frozenAnimationFrame);
    frozenAnimationFrame = null;
    return;
  }
  if (frozenAnimationFrame === null) frozenAnimationFrame = requestAnimationFrame(animateFrozenScene);
}

function addGalaxyBackground(panel) {
  const texture = new THREE.TextureLoader().load(sceneData.galaxyAsset || "static/images/eso0932a.jpg");
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  const geometry = new THREE.SphereGeometry(1, 96, 48);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    color: 0xaeb4c0,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10000;
  mesh.raycast = () => {};
  panel.scene.add(mesh);
  panel.galaxyMesh = mesh;
}

function updateGalaxyBackground(panel) {
  if (!panel.galaxyMesh) return;
  panel.galaxyMesh.visible = !globalThis.XYZMilkyWay.three(THREE, panel.scene, panel.camera,
    panel.renderer.domElement, true, {target:panel.controls.target});
  if (!panel.galaxyMesh.visible) return;
  const viewDistance = panel.camera.position.distanceTo(panel.controls.target);
  const radius = Math.min(panel.camera.far * 0.42, Math.max(4500, viewDistance * 6));
  panel.galaxyMesh.position.copy(panel.camera.position);
  panel.galaxyMesh.rotation.set(Math.PI / 2, 0, 0);
  panel.galaxyMesh.scale.setScalar(radius);
}

function addReferenceObjects(panel) {
  addSunObject(panel);
  if (panel.data.showAxes) {
    addAxisFrame(panel);
    return;
  }
  const context = panel.data.referenceContext;
  if (!context?.plane) return;
  addReferencePlane(panel);
  addReferenceAxisGuides(panel);
  (context.minorRadii || []).forEach((radius) => addReferenceCircle(panel, radius, false));
  (context.majorRadii || []).forEach((radius) => addReferenceCircle(panel, radius, true));
}

function addSunObject(panel) {
  const context = panel.data.referenceContext;
  const bounds = panel.data.bounds;
  const color = panel.data.showAxes ? "#111111" : cleanCircleColor;
  const extent = Math.max(6, Math.min(18, (context?.radius || bounds?.radius || 500) * 0.018));
  const tubeRadius = Math.max(0.35, Math.min(1.5, extent * 0.9 * 0.12));
  (panel.data.axes || []).forEach((_axis, axisIndex) => {
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(0, 0, 0);
    start.setComponent(axisIndex, -extent);
    end.setComponent(axisIndex, extent);
    const arm = tubeFromPoints([start, end], color, tubeRadius, 1, false, 8);
    arm.userData = { kind: "reference" };
    panel.dataGroup.add(arm);
  });
  addTextLabel(panel, "Sun", new THREE.Vector3(0, 0, 0), {
    color,
    className: panel.data.showAxes ? "xuv-three-label is-axis" : "xuv-three-label is-reference",
    yOffset: -12,
  });
}

function addAxisFrame(panel) {
  const axes = panel.data.axes || [];
  const bounds = panel.data.bounds || {};
  const tubeRadius = Math.max(0.7, Math.min(4.2, (bounds.radius || 500) * 0.004));
  axes.forEach((axis, axisIndex) => {
    const range = normalizedAxisRange(bounds.ranges?.[axisIndex], bounds.radius || 500);
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(0, 0, 0);
    start.setComponent(axisIndex, range[0]);
    end.setComponent(axisIndex, range[1]);
    const line = tubeFromPoints([start, end], "#111111", tubeRadius, 0.95, false, 8);
    line.userData = { kind: "axis" };
    panel.dataGroup.add(line);
    addAxisTicks(panel, axisIndex, tubeRadius);
    const labelPosition = end.clone();
    labelPosition.setComponent(axisIndex, range[1] + (range[1] - range[0]) * 0.04);
    addTextLabel(panel, `${axis.toUpperCase()} (${axisUnit(axis)})`, labelPosition, {
      color: "#111111",
      className: "xuv-three-label is-axis",
    });
  });
}

function addAxisTicks(panel, axisIndex, axisTubeRadius) {
  const bounds = panel.data.bounds || {};
  const ranges = bounds.ranges || [];
  const range = normalizedAxisRange(ranges[axisIndex], bounds.radius || 500);
  const span = range[1] - range[0];
  if (!finite(span) || span <= 0) return;
  const step = niceAxisTickStep(span / 5);
  const ticks = axisTickValues(range, step);
  const tickLength = Math.max(2, Math.min(36, span * 0.026));
  const perpendicularIndex = axisIndex === 0 ? 1 : 0;
  ticks.forEach((tick) => {
    const center = new THREE.Vector3(0, 0, 0);
    center.setComponent(axisIndex, tick);
    const start = center.clone();
    const end = center.clone();
    start.setComponent(perpendicularIndex, -tickLength * 0.5);
    end.setComponent(perpendicularIndex, tickLength * 0.5);
    panel.dataGroup.add(tubeFromPoints([start, end], "#111111", Math.max(0.28, axisTubeRadius * 0.55), 0.95, false, 6));
    const labelPosition = center.clone();
    labelPosition.setComponent(perpendicularIndex, tickLength * 1.45);
    addTextLabel(panel, formatAxisTickLabel(tick, step), labelPosition, {
      color: "#111111",
      className: "xuv-three-label is-axis is-axis-tick",
    });
  });
}

function addReferencePlane(panel) {
  const context = panel.data.referenceContext;
  const axes = panel.data.axes || [];
  const { plane, radius } = context;
  const segments = 144;
  const positions = [0, 0, 0];
  for (let index = 0; index < segments; index += 1) {
    const point = referenceVector(axes, plane, radius, 2 * Math.PI * index / segments);
    positions.push(point.x, point.y, point.z);
  }
  const indices = [];
  for (let index = 0; index < segments; index += 1) {
    indices.push(0, index + 1, index === segments - 1 ? 1 : index + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new THREE.MeshBasicMaterial({
    color: cleanPlaneColor,
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData = { kind: "reference-plane" };
  panel.dataGroup.add(mesh);
}

function addReferenceAxisGuides(panel) {
  const axes = panel.data.axes || [];
  const { plane, radius } = panel.data.referenceContext;
  const tubeRadius = Math.max(0.75, Math.min(4.2, radius * 0.004));
  const guides = plane.axes.map((axis, index) => ({ axis, label: plane.labels[index] }));
  const verticalAxis = axes.find((axis) => !plane.axes.includes(axis));
  if (verticalAxis) guides.push({ axis: verticalAxis, label: verticalAxis.toUpperCase(), isVertical: true });
  guides.forEach((guide) => {
    const plotIndex = axes.indexOf(guide.axis);
    if (plotIndex < 0) return;
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(0, 0, 0);
    end.setComponent(plotIndex, radius * (guide.isVertical ? verticalReferenceAxisScale : 1));
    const line = tubeFromPoints([start, end], cleanReferenceColor, tubeRadius, 0.22, false, 10);
    line.userData = { kind: "reference-axis" };
    panel.dataGroup.add(line);
    addTextLabel(panel, guide.label, end, {
      color: "rgba(0, 168, 255, .72)",
      className: "xuv-three-label is-reference",
    });
  });
}

function addReferenceCircle(panel, radius, major) {
  const axes = panel.data.axes || [];
  const plane = panel.data.referenceContext.plane;
  const plotRadius = referencePlanePlotRadius(plane, radius);
  const tubeRadius = Math.max(0.45, Math.min(3.4, plotRadius * (major ? 0.0042 : 0.0024)));
  const points = [];
  for (let index = 0; index < 192; index += 1) {
    points.push(referenceVector(axes, plane, plotRadius, 2 * Math.PI * index / 192));
  }
  const line = tubeFromPoints(points, cleanReferenceColor, tubeRadius, major ? 0.24 : 0.08, true, 8);
  line.userData = { kind: "reference-circle" };
  panel.dataGroup.add(line);
  if (major) {
    addTextLabel(panel, `${radius} ${plane.unit}`, referenceVector(axes, plane, plotRadius, -Math.PI / 2), {
      color: "rgba(0, 168, 255, .72)",
      className: "xuv-three-label is-radius",
      yOffset: 12,
    });
  }
}

function addMemberObjects(panel) {
  const rowsByAid = new Map();
  (panel.data.rows || []).forEach((row) => {
    const aid = String(row.moca_aid || "Unassigned");
    if (!rowsByAid.has(aid)) rowsByAid.set(aid, []);
    rowsByAid.get(aid).push(row);
  });
  rowsByAid.forEach((rows, aid) => {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(rows.length * 3);
    rows.forEach((row, index) => {
      positions[index * 3] = Number(row.plot0);
      positions[index * 3 + 1] = Number(row.plot1);
      positions[index * 3 + 2] = Number(row.plot2);
    });
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: panel.data.colormap?.[aid] || "#777777",
      size: memberPointSize,
      sizeAttenuation: false,
      map: panel.pointTexture,
      alphaTest: 0.28,
      transparent: true,
      opacity: dataPointOpacity,
      depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    points.userData = { aid, kind: "members", rows };
    panel.dataGroup.add(points);
    panel.pickObjects.push(points);
  });
}

function addOverlayObjects(panel) {
  (panel.data.overlayRows || []).forEach((row) => {
    if (row.rvLine) {
      const points = row.rvLine.x.map((value, index) => new THREE.Vector3(value, row.rvLine.y[index], row.rvLine.z[index]));
      const line = tubeFromPoints(points, highlightMarkerColor, highlightLineRadius, 0.98);
      line.userData = { aid: row.moca_aid || "Highlighted", kind: "highlight-line", row };
      line.material.depthTest = false;
      line.renderOrder = 900;
      const designation = row.designation || row.label || `oid${row.moca_oid}`;
      const text = row.rvLine.rangeLabel ? `${designation} (${row.rvLine.rangeLabel})` : designation;
      const label = highlightObjectLabel(text, line.userData.aid, highlightMarkerColor);
      label.position.copy(points[0]).lerp(points[points.length - 1], 0.5);
      label.center.set(0.5, 1.6);
      line.add(label);
      panel.dataGroup.add(line);
      return;
    }
    const marker = highlightObjectMarker(row, Boolean(panel.data.showAxes));
    panel.dataGroup.add(marker);
    panel.pickObjects.push(marker);
  });
}

function highlightObjectMarker(row, showAxes = false) {
  const marker = new THREE.Group();
  marker.position.set(row.plot0, row.plot1, row.plot2);
  marker.userData = { aid: row.moca_aid || "Highlighted", kind: "highlight", row };
  marker.renderOrder = 900;

  const color = showAxes ? "#000000" : highlightMarkerColor;
  const baseRadius = overlayPointRadius * 1.35;
  const radius = baseRadius * highlightSizeScale;
  const axisLength = baseRadius * 5.2 * highlightSizeScale;
  const axisRadius = Math.max(0.22, baseRadius * 0.12 * highlightSizeScale);
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 24, 16),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
    }),
  );
  sphere.renderOrder = 900;
  marker.add(sphere);

  const rotations = [
    [0, 0, Math.PI / 2],
    [0, 0, 0],
    [Math.PI / 2, 0, 0],
  ];
  rotations.forEach((rotation) => {
    const axis = new THREE.Mesh(
      new THREE.CylinderGeometry(axisRadius, axisRadius, axisLength, 16),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      }),
    );
    axis.rotation.set(rotation[0], rotation[1], rotation[2]);
    axis.renderOrder = 901;
    marker.add(axis);
  });

  const designation = row.designation || row.label || (row.moca_oid ? `oid${row.moca_oid}` : "");
  if (designation) marker.add(highlightObjectLabel(designation, marker.userData.aid, color, showAxes));
  return marker;
}

function highlightObjectLabel(text, aid, color, showAxes = false) {
  const div = document.createElement("div");
  div.className = "xuv-three-label is-highlight";
  div.textContent = text;
  div.style.color = color;
  div.style.fontSize = "11px";
  div.style.fontWeight = "800";
  div.style.transform = "translate(14px, -50%)";
  div.style.textShadow = showAxes
    ? "0 1px 2px rgba(255, 255, 255, .95), 0 0 6px rgba(255, 255, 255, .85)"
    : "0 1px 3px rgba(0, 0, 0, .95), 0 0 8px rgba(0, 0, 0, .85)";
  const label = new CSS2DObject(div);
  label.userData = { aid, kind: "highlight-label" };
  label.renderOrder = 902;
  return label;
}

function addModelObjects(panel) {
  (panel.data.modelSurfaces || []).forEach((surface) => {
    const x = surface.x || [];
    const y = surface.y || [];
    const z = surface.z || [];
    const count = Math.min(x.length, y.length, z.length);
    const triCount = Math.min((surface.i || []).length, (surface.j || []).length, (surface.k || []).length);
    if (!count || !triCount) return;
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = Number(x[index]);
      positions[index * 3 + 1] = Number(y[index]);
      positions[index * 3 + 2] = Number(z[index]);
    }
    const indices = [];
    for (let index = 0; index < triCount; index += 1) {
      indices.push(Number(surface.i[index]), Number(surface.j[index]), Number(surface.k[index]));
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const aid = String(surface.moca_aid || "model");
    const material = new THREE.MeshLambertMaterial({
      color: panel.data.colormap?.[aid] || "#888888",
      transparent: true,
      opacity: Math.max(0.04, Math.min(0.34, Number(surface.opacity || 0.16) * 1.1)),
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData = { aid, kind: "model" };
    panel.dataGroup.add(mesh);
  });
}

function addErrorObjects(panel) {
  (panel.data.errorSegments || []).forEach((group) => {
    const points = [];
    (group.segments || []).forEach((segment) => {
      points.push(new THREE.Vector3(...segment[0]), new THREE.Vector3(...segment[1]));
    });
    if (!points.length) return;
    const line = lineSegmentsFromPoints(points, group.color || "#777777", 0.32);
    line.userData = { aid: group.aid, kind: "errors" };
    panel.dataGroup.add(line);
  });
}

function addAssociationCenterLabels(panel) {
  const rowsByAid = new Map();
  (panel.data.rows || []).forEach((row) => {
    const aid = String(row.moca_aid || "Unassigned");
    if (!rowsByAid.has(aid)) rowsByAid.set(aid, []);
    rowsByAid.get(aid).push(row);
  });
  const range = panel.data.bounds?.ranges?.[2] || [-500, 500];
  const verticalOffset = Math.max(0, range[1] - range[0]) * 0.0175;
  rowsByAid.forEach((rows, aid) => {
    const center = [0, 1, 2].map((index) => robustMedian(rows.map((row) => row[`plot${index}`]).filter(finite).map(Number)));
    if (center.some((value) => !finite(value))) return;
    addTextLabel(panel, aid, new THREE.Vector3(center[0], center[1], center[2] + verticalOffset), {
      color: panel.data.colormap?.[aid] || "#ffffff",
      className: panel.data.showAxes ? "xuv-three-label is-association is-axis" : "xuv-three-label is-association",
      aid,
    });
  });
}

function renderLegend(panel) {
  if (!panel.legendEl) return;
  const counts = new Map();
  (panel.data.rows || []).forEach((row) => {
    const aid = String(row.moca_aid || "Unassigned");
    counts.set(aid, (counts.get(aid) || 0) + 1);
  });
  (panel.data.modelSurfaces || []).forEach((surface) => {
    const aid = String(surface.moca_aid || "model");
    if (!counts.has(aid)) counts.set(aid, 0);
  });
  panel.legendEl.innerHTML = [...counts.keys()].map((aid) => `
    <button type="button" class="${frozenState.hiddenAids.has(aid) ? "is-muted" : ""}" data-aid="${escapeHtml(aid)}" title="Toggle ${escapeHtml(aid)}">
      <span class="xuv-three-swatch" style="--swatch:${escapeHtml(panel.data.colormap?.[aid] || "#777777")}"></span>
      <span>${escapeHtml(aid)}</span>
      <span class="xuv-three-count">${(counts.get(aid) || 0).toLocaleString()}</span>
    </button>
  `).join("");
  panel.legendEl.querySelectorAll("button[data-aid]").forEach((button) => {
    button.addEventListener("click", () => {
      const aid = button.dataset.aid;
      if (frozenState.hiddenAids.has(aid)) frozenState.hiddenAids.delete(aid);
      else frozenState.hiddenAids.add(aid);
      applyLegendVisibility();
    });
  });
}

function applyLegendVisibility() {
  frozenState.panels.forEach((panel) => {
    panel.dataGroup.traverse((object) => {
      const aid = object.userData?.aid;
      if (!aid) return;
      object.visible = !frozenState.hiddenAids.has(String(aid));
    });
    panel.legendEl?.querySelectorAll("button[data-aid]").forEach((button) => {
      button.classList.toggle("is-muted", frozenState.hiddenAids.has(String(button.dataset.aid)));
    });
  });
}

function onPointerUp(panel, event) {
  if (event.button === 2) {
    centerCameraOnPickedPoint(panel, event);
    return;
  }
  if (event.button !== 0) return;
  const hit = pickPoint(panel, event);
  if (!hit) {
    frozenState.selectedOid = "";
  } else {
    const row = rowFromPickHit(hit);
    frozenState.selectedOid = normalizedMocaOid(row?.moca_oid);
  }
  renderSelectedMarkers();
  renderFrozenTable();
}

function centerCameraOnPickedPoint(panel, event) {
  const hit = pickPoint(panel, event);
  const row = rowFromPickHit(hit);
  const position = plotPositionForRow(row);
  if (!position) return false;
  centerPanelCameraOn(panel, position);
  return true;
}

function plotPositionForRow(row) {
  if (!row || ![row.plot0, row.plot1, row.plot2].every(finite)) return null;
  return new THREE.Vector3(Number(row.plot0), Number(row.plot1), Number(row.plot2));
}

function centerPanelCameraOn(panel, target) {
  if (!panel?.camera || !panel?.controls || !target) return;
  let offset = panel.camera.position.clone().sub(panel.controls.target);
  if (offset.lengthSq() <= 1e-8) {
    const radius = Math.max(20, Number(panel.data?.bounds?.radius || 500));
    offset = new THREE.Vector3(1.25, -1.55, 0.9).normalize().multiplyScalar(Math.max(500, radius * 1.65));
  }
  const dampingEnabled = panel.controls.enableDamping;
  panel.controls.enableDamping = false;
  panel.controls.target.copy(target);
  panel.camera.position.copy(target).add(offset);
  panel.controls.update();
  panel.controls.enableDamping = dampingEnabled;
  updateGalaxyBackground(panel);
}

function onPointerMove(panel, event) {
  const hit = pickPoint(panel, event);
  if (!hit) {
    hideTooltip(panel);
    return;
  }
  const row = rowFromPickHit(hit);
  if (!row || !panel.tooltipEl) return;
  panel.tooltipEl.innerHTML = hoverTextForRow(row);
  panel.tooltipEl.hidden = false;
  const rect = panel.plotEl.getBoundingClientRect();
  panel.tooltipEl.style.left = `${Math.min(rect.width - 280, Math.max(10, event.clientX - rect.left + 14))}px`;
  panel.tooltipEl.style.top = `${Math.min(rect.height - 150, Math.max(10, event.clientY - rect.top + 14))}px`;
}

function hideTooltip(panel) {
  if (panel.tooltipEl) panel.tooltipEl.hidden = true;
}

function pickPoint(panel, event) {
  const rect = panel.renderer.domElement.getBoundingClientRect();
  panel.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  panel.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  panel.raycaster.setFromCamera(panel.pointer, panel.camera);
  const intersections = panel.raycaster.intersectObjects(panel.pickObjects.filter((object) => object.visible), true);
  return intersections.length ? intersections[0] : null;
}

function rowFromPickHit(hit) {
  if (!hit?.object) return null;
  const rows = hit.object.userData?.rows;
  if (rows?.length && Number.isInteger(hit.index)) return rows[hit.index] || null;
  let object = hit.object;
  while (object) {
    if (object.userData?.row) return object.userData.row;
    object = object.parent;
  }
  return null;
}

function renderSelectedMarkers() {
  frozenState.panels.forEach(renderSelectedMarker);
}

function renderSelectedMarker(panel) {
  panel.selectedGroup.children.slice().forEach((child) => {
    panel.selectedGroup.remove(child);
    disposeObject(child);
  });
  if (!frozenState.selectedOid) return;
  const row = findRowByOid(panel, frozenState.selectedOid);
  if (!row || ![row.plot0, row.plot1, row.plot2].every(finite)) return;
  const radius = Math.max(4, Math.min(14, (panel.data.bounds?.radius || 500) * 0.012)) * 0.7;
  const geometry = new THREE.TorusGeometry(radius, Math.max(0.28, radius * 0.075), 8, 72);
  const material = new THREE.MeshBasicMaterial({
    color: selectionColor,
    transparent: true,
    opacity: 0.3,
    depthTest: false,
  });
  [[0, 0, 0], [Math.PI / 2, 0, 0], [0, Math.PI / 2, 0]].forEach((rotation) => {
    const ring = new THREE.Mesh(geometry.clone(), material.clone());
    ring.rotation.set(rotation[0], rotation[1], rotation[2]);
    ring.position.set(row.plot0, row.plot1, row.plot2);
    ring.renderOrder = 1000;
    panel.selectedGroup.add(ring);
  });
}

function renderFrozenTable() {
  const title = document.getElementById("xuv-table-title");
  const subtitle = document.getElementById("xuv-table-subtitle");
  const table = document.getElementById("xuv-table");
  if (!table) return;
  const tableData = sceneData.table || { columns: [], rows: [] };
  const selectedRow = frozenState.selectedOid ? firstRowByOid(frozenState.selectedOid) : null;
  const rows = selectedRow ? [tableRowForObject(selectedRow, tableData.axes || [])] : (tableData.rows || []);
  title.textContent = selectedRow ? "1 selected object" : (tableData.title || "Displayed objects");
  subtitle.textContent = selectedRow ? "Double-click an empty region of a panel to reset the selection." : (tableData.subtitle || "");
  table.innerHTML = rows.length
    ? tableHtml(tableData.columns || [], rows, new Set(["report"]))
    : `<div class="selection-table">No objects to display.</div>`;
}

function tableRowForObject(row, axes) {
  const reportUrl = mocaReportUrl(row.moca_oid);
  const out = {
    moca_oid: normalizedMocaOid(row.moca_oid),
    designation: row.designation || "",
    moca_aid: row.moca_aid || "",
    moca_mtid: row.moca_mtid || "",
    spt: row.spt || "",
    ya_prob: finite(row.ya_prob) ? Number(row.ya_prob).toFixed(1) : "",
    report: reportUrl,
  };
  axes.forEach((axis, index) => {
    out[axis] = formatNumber(tableAxisValue(row, axes, axis, index), 2);
  });
  return out;
}

function renderSummary() {
  const summary = document.getElementById("xuv-summary");
  const hint = document.getElementById("xuv-hint-text");
  const memberCount = (sceneData.panels || []).reduce((total, panel) => total + Number(panel.summary?.members || 0), 0);
  const highlighted = (sceneData.panels || []).reduce((total, panel) => Math.max(total, Number(panel.summary?.highlighted || 0)), 0);
  const models = (sceneData.panels || []).reduce((total, panel) => Math.max(total, Number(panel.summary?.models || 0)), 0);
  if (summary) summary.textContent = sceneData.dual
    ? `${memberCount.toLocaleString()} plotted panel rows, ${models.toLocaleString()} model components, ${highlighted.toLocaleString()} highlighted objects`
    : `${memberCount.toLocaleString()} members, ${models.toLocaleString()} model components, ${highlighted.toLocaleString()} highlighted objects`;
  if (hint) {
    const lines = [`Frozen export created ${sceneData.exportedAt || ""}.`];
    if ((sceneData.panels || []).some((panel) => panel.galaxyActive)) lines.push(`Galaxy background image: ${sceneData.galaxyCredit || "ESO/S. Brunier"}.`);
    lines.push("Right-click a plotted star to center the camera on it.");
    lines.push("Use a local web server if your browser blocks file:// module loading.");
    hint.innerHTML = lines.map(escapeHtml).join("<br>");
  }
}

function recenterAllPanelsOnSun() {
  frozenState.panels.forEach((panel) => {
    const offset = panel.camera.position.clone().sub(panel.controls.target);
    const direction = offset.lengthSq() > 1e-8
      ? offset.normalize()
      : new THREE.Vector3(1.25, -1.55, 0.9).normalize();
    const radius = Math.max(20, Number(panel.data?.bounds?.radius || 500));
    const distance = Math.max(500, radius * 1.65);
    const dampingEnabled = panel.controls.enableDamping;
    panel.controls.enableDamping = false;
    panel.camera.up.set(0, 0, 1);
    panel.controls.target.set(0, 0, 0);
    panel.camera.position.copy(direction.multiplyScalar(distance));
    panel.camera.near = Math.max(0.1, distance / 10000);
    panel.camera.far = Math.max(20000, distance * 12);
    panel.camera.updateProjectionMatrix();
    panel.controls.update();
    panel.controls.enableDamping = dampingEnabled;
  });
}

function firstRowByOid(oid) {
  for (const panel of frozenState.panels) {
    const row = findRowByOid(panel, oid);
    if (row) return row;
  }
  return null;
}

function findRowByOid(panel, oid) {
  const normalized = normalizedMocaOid(oid);
  return [...(panel.data.rows || []), ...(panel.data.overlayRows || [])].find((row) => normalizedMocaOid(row.moca_oid) === normalized);
}

function addTextLabel(panel, text, position, options = {}) {
  const div = document.createElement("div");
  div.className = options.className || "xuv-three-label";
  div.textContent = text;
  if (options.color) div.style.color = options.color;
  if (options.yOffset) div.style.transform = `translate(-50%, ${Number(options.yOffset)}px)`;
  const label = new CSS2DObject(div);
  label.position.copy(position);
  label.userData = { aid: options.aid, kind: "label" };
  panel.dataGroup.add(label);
}

function createPointTexture() {
  const size = 160;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const center = size / 2;
  const gradient = ctx.createRadialGradient(center, center, 1, center, center, center - 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.58, "rgba(255,255,255,1)");
  gradient.addColorStop(0.76, "rgba(255,255,255,.82)");
  gradient.addColorStop(0.9, "rgba(255,255,255,.24)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const style=window.mocaAppearance?.plot;
  if(style){
    const r=center*.81;
    ctx.clearRect(0,0,size,size);
    ctx.fillStyle=ctx.strokeStyle='#fff';
    ctx.lineWidth=18;
    ctx.beginPath();
    if(style.symbol==='square')ctx.rect(center-r,center-r,2*r,2*r);
    else if(style.symbol==='cross'){ctx.rect(0,center-14,size,28);ctx.rect(center-14,0,28,size);}
    else if(style.symbol==='diamond'){ctx.moveTo(center,0);ctx.lineTo(size,center);ctx.lineTo(center,size);ctx.lineTo(0,center);ctx.closePath();}
    else ctx.arc(center,center,r,0,Math.PI*2);
    if(style.symbol==='circle-open')ctx.stroke();else ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

function tubeFromPoints(points, color, radius, opacity = 1, closed = false, radialSegments = 8) {
  const cleanPoints = points.filter((point) => point && finite(point.x) && finite(point.y) && finite(point.z));
  if (cleanPoints.length < 2) return new THREE.Group();
  const curve = cleanPoints.length === 2
    ? new THREE.LineCurve3(cleanPoints[0], cleanPoints[1])
    : new THREE.CatmullRomCurve3(cleanPoints, closed, "catmullrom", 0.5);
  const geometry = new THREE.TubeGeometry(curve, Math.max(1, closed ? cleanPoints.length : cleanPoints.length - 1), radius, radialSegments, closed);
  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
  });
  return new THREE.Mesh(geometry, material);
}

function lineFromPoints(points, color, opacity = 1) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  return new THREE.Line(geometry, material);
}

function lineSegmentsFromPoints(points, color, opacity = 1) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  return new THREE.LineSegments(geometry, material);
}

function disposeObject(object) {
  object.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((material) => material.dispose());
    }
  });
}

function referenceVector(axes, plane, radius, angle) {
  const vector = new THREE.Vector3(0, 0, 0);
  const firstIndex = axes.indexOf(plane.axes[0]);
  const secondIndex = axes.indexOf(plane.axes[1]);
  if (firstIndex >= 0) vector.setComponent(firstIndex, radius * Math.cos(angle));
  if (secondIndex >= 0) vector.setComponent(secondIndex, radius * Math.sin(angle));
  return vector;
}

function referencePlanePlotRadius(plane, radius) {
  const scale = finite(plane?.radiusScale) ? Number(plane.radiusScale) : 1;
  return Number(radius) * scale;
}

function normalizedAxisRange(range, fallbackRadius) {
  const lower = finite(range?.[0]) ? Number(range[0]) : -fallbackRadius;
  const upper = finite(range?.[1]) ? Number(range[1]) : fallbackRadius;
  return upper >= lower ? [lower, upper] : [upper, lower];
}

function niceAxisTickStep(rawStep) {
  if (!finite(rawStep) || rawStep <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const scaled = rawStep / magnitude;
  if (scaled <= 1) return magnitude;
  if (scaled <= 2) return 2 * magnitude;
  if (scaled <= 5) return 5 * magnitude;
  return 10 * magnitude;
}

function axisTickValues(range, step) {
  const start = Math.ceil(range[0] / step) * step;
  const stop = Math.floor(range[1] / step) * step;
  const values = [];
  for (let value = start; value <= stop + step * 1e-6; value += step) {
    values.push(Math.abs(value) < step * 1e-8 ? 0 : value);
  }
  return values.slice(0, 9);
}

function formatAxisTickLabel(value, step) {
  const cleanValue = Math.abs(value) < step * 1e-8 ? 0 : value;
  if (cleanValue === 0) return "0";
  const decimals = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  const label = formatNumber(cleanValue, decimals);
  return label.includes(".") ? label.replace(/\.?0+$/, "") : label;
}

function tableHtml(columns, rows, htmlColumns = new Set()) {
  return `
    <div class="selection-table">
      <table>
        <thead><tr>${columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("")}</tr></thead>
        <tbody>
          ${rows.map((row) => `
            <tr>${columns.map((column) => `<td>${htmlColumns.has(column) ? reportCell(row[column]) : escapeHtml(row[column] ?? "")}</td>`).join("")}</tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function reportCell(url) {
  return url ? `<a class="report-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">Report</a>` : "";
}

function hoverTextForRow(row) {
  return [
    `<b>${escapeHtml(row.designation || `oid${row.moca_oid}`)}</b>`,
    `MOCA OID: ${escapeHtml(row.moca_oid)}`,
    `Association: ${escapeHtml(row.moca_aid || "")}`,
    `Membership: ${escapeHtml(row.moca_mtid || "")}`,
    `SPT: ${escapeHtml(row.spt || "")}`,
    `RUWE: ${finite(row.dr3_ruwe) ? formatNumber(row.dr3_ruwe, 2) : "N/A"}`,
    `YA prob: ${finite(row.ya_prob) ? `${formatNumber(row.ya_prob, 1)}%` : "N/A"}`,
  ].join("<br>");
}

function tableAxisValue(row, axes, axis, plotIndex) {
  if (row.plotAxesKey === axes.join("") && finite(row[`plot${plotIndex}`])) return Number(row[`plot${plotIndex}`]);
  const optKey = `${axis}_opt`;
  if (sceneData.assumeMembership && finite(row[optKey])) return Number(row[optKey]);
  return finite(row[axis]) ? Number(row[axis]) : null;
}

function axisUnit(axis) {
  return ["u", "v", "w"].includes(axis) ? "km/s" : "pc";
}

function mocaReportUrl(oid) {
  const normalized = normalizedMocaOid(oid);
  return normalized ? `https://mocadb.ca/search/results?search-query=oid%28${encodeURIComponent(normalized)}%29&search-type=star` : "";
}

function normalizedMocaOid(oid) {
  if (oid === null || oid === undefined) return "";
  const text = String(oid).trim();
  if (!text) return "";
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0) return "";
  return number.toFixed(0);
}

function robustMedian(values) {
  const clean = values.map(Number).filter(finite).sort((a, b) => a - b);
  if (!clean.length) return NaN;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : 0.5 * (clean[mid - 1] + clean[mid]);
}

function finite(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string" && value.trim() === "") return false;
  return Number.isFinite(Number(value));
}

function formatNumber(value, digits) {
  return finite(value) ? Number(value).toFixed(digits) : "";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[char]));
}

function cssEscape(value) {
  if (window.CSS?.escape) return CSS.escape(String(value));
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function debounce(fn, delay) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}
