import {clamp} from './geo.js';
// The high-latitude panorama has a median of 7/255 in each channel.
const fadeStart=Math.sin(68*Math.PI/180),capStart=Math.sin(82*Math.PI/180);
const polarSky=7/255;
export function skyWeight(z){
  const t=clamp((Math.abs(z)-fadeStart)/(capStart-fadeStart),0,1);
  return 1-t*t*(3-2*t);
}
// Repeat longitude across the last and first texel centres, clamp latitude.
// Reuse the result buffer in the inner loop of the software renderer.
export function skySample(pixels,sw,sh,dx,dy,dz,out){
  const weight=skyWeight(dz);
  if(!weight){out.fill(polarSky*255);return;}
  const u=(.5-Math.atan2(dy,dx)/(2*Math.PI))*sw-.5;
  const v=clamp((.5-Math.asin(dz)/Math.PI)*sh-.5,0,sh-1);
  const x=Math.floor(u),y=Math.floor(v),fx=u-x,fy=v-y;
  const a=4*(y*sw+(x+sw)%sw),b=4*(y*sw+(x+1)%sw);
  const row=y+1<sh?4*sw:0;
  for(let k=0;k<3;k++){
    const top=pixels[a+k]*(1-fx)+pixels[b+k]*fx;
    const bottom=pixels[a+row+k]*(1-fx)+pixels[b+row+k]*fx;
    const value=(top*(1-fy)+bottom*fy)/255;
    out[k]=255*(polarSky+weight*(value-polarSky));
  }
}

// Top-left origin. Texture RGB is already in display sRGB.
export const skyShader=` vec3 base=vec3(.011,.022,.052);
 if(showSky>0.){
   // Differentiate the continuous direction, not the wrapped longitude.
   // Otherwise adjacent rays across -X select the coarsest mip level.
   vec3 dx=dFdx(skyDir),dy=dFdy(skyDir);
   float z=abs(skyDir.z);
   vec3 sky=vec3(${polarSky.toFixed(10)});
   if(z<${capStart.toFixed(10)}){
     vec2 st=vec2(.5-atan(skyDir.y,skyDir.x)/(2.*pi),.5-asin(skyDir.z)/pi);
     float rho2=dot(skyDir.xy,skyDir.xy);
     vec2 du=vec2(skyDir.y,-skyDir.x)/(2.*pi*rho2);
     float dv=-1./(pi*sqrt(rho2));
     vec2 gx=vec2(dot(du,dx.xy),dv*dx.z),gy=vec2(dot(du,dy.xy),dv*dy.z);
     vec3 stars=textureGrad(panorama,st,gx,gy).rgb;
     float fade=smoothstep(${fadeStart.toFixed(10)},${capStart.toFixed(10)},z);
     sky=mix(stars,sky,fade);
   }
   base=sky;
 }
`;
