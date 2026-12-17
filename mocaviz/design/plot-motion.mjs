import {orbit} from './orbit.mjs';
import {orbitControls,labelRotation} from './rotation-controls.mjs';

const length=p=>Math.hypot(p.x,p.y,p.z);
const linked=document.documentElement.dataset.tool==='xyz-dual-plotly';
let pair;
function group(eye){
  const controls=[];
  const pose={yaw:Math.atan2(eye.y,eye.x),tilt:Math.atan2(eye.z,Math.hypot(eye.x,eye.y))};
  const motion=orbit(pose,{onRotationChange:()=>controls.forEach(input=>labelRotation(input,motion.automatic))});
  return {motion,controls};
}

// A fast tap can begin and end between Plotly picking frames. Use the same
// scaled positions and projection as the rendered markers in that case only.
function nearestMarker(scene,event){
  const native=scene?._scene,matrices=native?.glplot?.cameraParams;
  if(!matrices?.projection||!matrices.view||!matrices.model)return [];
  const box=native.glplot.canvas.getBoundingClientRect();
  const px=event.clientX-box.left,py=event.clientY-box.top;
  function product(a,b){
    const c=new Float64Array(16);
    for(let j=0;j<16;j+=4)for(let i=0;i<4;i++)
      for(let k=0;k<4;k++)c[j+i]+=a[4*k+i]*b[j+k];
    return c;
  }
  const m=product(matrices.projection,product(matrices.view,matrices.model));
  let nearest=null,best=9*9;
  for(const trace of Object.values(native.traces||{})){
    const data=trace.data;
    if(!data?.customdata?.length||!data.mode?.includes('markers')||
        data.visible===false||data.visible==='legendonly'||!trace.dataPoints)continue;
    for(const [i,point] of trace.dataPoints.entries()){
      if(!point||data.customdata[i]==null)continue;
      const [x,y,z]=point,w=m[3]*x+m[7]*y+m[11]*z+m[15];
      if(!(w>0))continue;
      const dx=(1+(m[0]*x+m[4]*y+m[8]*z+m[12])/w)*box.width/2-px;
      const dy=(1-(m[1]*x+m[5]*y+m[9]*z+m[13])/w)*box.height/2-py;
      const d=dx*dx+dy*dy;
      if(d<best){nearest={customdata:data.customdata[i]};best=d;}
    }
  }
  return nearest?[nearest]:[];
}

export function plotMotion(g) {
  const current=()=>g._fullLayout?.scene;
  const names=()=>Object.keys(g._fullLayout??{}).filter(k=>/^scene\d*$/.test(k)&&g._fullLayout[k]?.camera);
  function sceneAt(e){
    for(const name of names()){
      const scene=g._fullLayout[name];
      const rect=scene._scene?.glplot?.canvas.getBoundingClientRect();
      if(rect&&e.clientX>=rect.left&&e.clientX<=rect.right&&e.clientY>=rect.top&&e.clientY<=rect.bottom)return scene;
    }
  }
  const initial=current().camera.eye;
  const {motion,controls}=linked?(pair??=group(initial)):group(initial);
  const {box,auto,wheel}=orbitControls(g.parentElement,motion,()=>{});
  g.before(box);
  controls.push(auto);
  const max=Math.max(1.8,length(initial));
  let busy=false,visible=true,stamp=0,holdUntil=0,detach,gesture,lastCamera;
  const paint=({yaw,tilt})=>{
    if(!g.isConnected||!box.isConnected)return destroy();
    const c=current()?.camera;
    const time=performance.now();
    if(!c||busy||(!motion.held&&(time<holdUntil||time-stamp<45)))return;
    stamp=time;
    const patch={};
    for(const name of names()){
      const source=g._fullLayout[name].camera;
      const r=Math.min(max,length(source.eye)),ring=r*Math.cos(tilt);
      patch[name+'.camera']={...source,eye:{x:ring*Math.cos(yaw),y:ring*Math.sin(yaw),z:r*Math.sin(tilt)}};
    }
    lastCamera=patch['scene.camera'];
    busy=true;
    Promise.resolve(Plotly.relayout(g,patch)).finally(()=>busy=false);
  };
  function refresh(){
    const shown=!!current()?.camera;
    box.hidden=!shown;
    if(shown&&visible){
      detach??=motion.attach(paint);
      labelRotation(auto,motion.automatic);
    }else{
      detach?.();detach=null;
    }
  }
  const vis=new IntersectionObserver(([e])=>{visible=e.isIntersecting;refresh();});
  vis.observe(g);
  const abort=new AbortController(),capture={signal:abort.signal,capture:true};
  function destroy(){
    delete g.mocaOrbitPick;
    vis.disconnect();abort.abort();detach?.();
    const i=controls.indexOf(auto);
    if(i>=0)controls.splice(i,1);
    box.remove();
  }
  g.addEventListener('wheel',e=>{
    const c=sceneAt(e)?.camera;
    if(!c)return;
    holdUntil=performance.now()+300;
    if(!wheel.checked||e.deltaY>0&&length(c.eye)>=max-.001){
      e.stopImmediatePropagation();
      if(wheel.checked)e.preventDefault();
    }
  },{...capture,passive:false});

  // Keep native hover, click-to-pick, pan and zoom. Feed rotation to a single
  // controller so Plotly cannot add its own glide or move on tiny mouse jitter.
  g.addEventListener('pointerdown',e=>{
    const scene=sceneAt(e);
    if(!scene||!e.isPrimary||e.target.closest('.modebar,.legend,button,a'))return;
    if(!motion.grab(e))return;
    const rotate=e.button===0&&!['pan','zoom'].includes(scene.dragmode);
    gesture={id:e.pointerId,rotate,scene};
    holdUntil=0;
  },capture);
  window.addEventListener('pointermove',e=>{
    if(gesture?.id!==e.pointerId||!gesture.rotate)return;
    motion.drag(e,-.009,.009);
  },capture);
  const blockNativeDrag=e=>{
    if(gesture?.rotate)e.stopImmediatePropagation();
  };
  window.addEventListener('mousemove',blockNativeDrag,capture);
  window.addEventListener('touchmove',blockNativeDrag,capture);
  // Plotly can send multiple clicks while held. Apply one pick on release
  // only, preserving the modifier keys and ignoring drags and cancellations.
  g.mocaOrbitPick=event=>{
    if(!current()?.camera)return false;
    if(gesture&&event.points?.some(p=>p.customdata!=null))gesture.points=event.points;
    return true;
  };
  window.addEventListener('pointerup',e=>{
    if(gesture?.id!==e.pointerId)return;
    const down=gesture;
    gesture=null;
    if(motion.release(e)&&e.button===0&&down.rotate&&g.onMocaPick){
      const points=down.points??nearestMarker(down.scene,e);
      if(points.length)g.onMocaPick({event:e,points});
    }
  },capture);
  window.addEventListener('pointercancel',e=>{
    if(gesture?.id!==e.pointerId)return;
    gesture=null;motion.release();
  },capture);
  g.addEventListener('click',e=>{
    if(['resetDefault','resetLastSave'].includes(e.target.closest('.modebar-btn')?.dataset.attr)){
      motion.reset();
    }
  },capture);
  refresh();
  return {box,refresh,destroy,get camera(){return current()?.camera??lastCamera;}};
}
