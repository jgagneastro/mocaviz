// Survey radius and camera framing are independent, in physical pc.
import {rad,clamp,warpFor,transform} from './geo.js?v=mw261226a';
export const span=s=>Math.max(1000,s.radius)/s.zoom;
export const scaleFor=(s,width)=>Math.max(1000,s.radius)/clamp(width,9,115000);
export const physicalSpan=s=>transform([span(s),0,0],warpFor(s),true)[0];
export const zoomForPc=(s,width)=>scaleFor(s,transform([width,0,0],warpFor(s))[0]);
export const panorama=s=>s.sky==='model'&&(physicalSpan(s)>7000||Math.hypot(...s.target)>Math.max(s.radius,2*physicalSpan(s)));
export function preset(key,s){
  const positions={
    galaxy:[-154,28,13850,8150],
    edge:[-122,3.4,13300,8150],
    local:[-151,13,Math.min(Math.max(s.radius,1000),1350),0],
    inside:[-169,3,61,0]
  };
  const [yaw,tilt,width,x]=positions[key]||positions.local;
  return {view:'3D',target:[x,0,0],zoom:zoomForPc(s,width),yaw:yaw*rad,tilt:tilt*rad};
}
export function interpolate(s,a,b,t){
  const u=t*t*t*(10+t*(-15+6*t));
  const from=span(a),to=span(b);
  const w=Math.exp(Math.log(from)*(1-u)+Math.log(to)*u);
  // Track the Sun through the flight, including over large changes of scale.
  const v=Math.abs(to-from)>1?(w-from)/(to-from):u;
  const dyaw=Math.atan2(Math.sin(b.yaw-a.yaw),Math.cos(b.yaw-a.yaw));
  s.zoom=scaleFor(s,w);
  s.yaw=a.yaw+u*dyaw;
  s.tilt=a.tilt+u*(b.tilt-a.tilt);
  s.target=a.target.map((p,i)=>p+(b.target[i]-p)*v);
}
