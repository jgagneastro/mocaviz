// A linked set of plots shares a single orientation, clock and release velocity.
// Auto-rotation chooses the idle motion. A new flick can coast with it off.
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

export function orbit(camera={yaw:1.11,tilt:.34},{
  speed=.065,autoRotate=true,render,active=()=>true,onRotationChange=()=>{}
}={}){
  camera.autoRotate??=autoRotate;
  camera.spinRate??=speed;
  const home={yaw:camera.yaw,tilt:camera.tilt};
  const views=new Set();
  let enabled=true,id=0,prev=null,held=null,vy=0,vp=0;
  const tilt=v=>clamp(v,-Math.PI/2,Math.PI/2);
  const rotating=()=>((camera.autoRotate||camera.coasting===true)&&camera.spinRate!==0)||vy!==0||vp!==0;
  // The checkbox follows the automatic drive, not a hand-driven coast.
  const automatic=()=>camera.autoRotate&&rotating();
  let reported=rotating(),reportedAuto=automatic();
  function notify(){
    const running=rotating();
    if(running!==reported||automatic()!==reportedAuto){
      reported=running;reportedAuto=automatic();
      onRotationChange(running);
    }
  }
  function stop(){
    if(id)cancelAnimationFrame(id);
    id=0;prev=null;
  }
  function kick(){
    if(enabled&&!held&&!id&&views.size&&rotating()&&!document.hidden)id=requestAnimationFrame(tick);
  }
  function draw(){
    for(const view of views)view(camera);
  }
  function tick(t){
    id=0;
    if(!enabled||held||document.hidden||!views.size||!rotating())return;
    if(!active()){prev=null;kick();return;}
    const dt=prev===null?0:Math.min(.08,(t-prev)/1000);
    if(prev!==null&&dt<.016){kick();return;}
    prev=t;
    if(dt>0){
      // Decay only the excess flick speed and vertical motion. Integrate
      // analytically so the camera behaves the same at different frame rates.
      const tau=.54,decay=Math.exp(-dt/tau),delta=tau*(1-decay);
      camera.yaw+=camera.spinRate*dt+vy*delta;
      const next=camera.tilt+vp*delta;
      camera.tilt=tilt(next);
      vy*=decay;vp=next===camera.tilt?vp*decay:0;
      if(Math.abs(vy)<.001)vy=0;
      if(Math.abs(vp)<.001)vp=0;
      draw();notify();
    }
    kick();
  }
  function grab(e){
    if(held)return false;
    stop();vy=vp=0;
    held={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,first:true};
    return true;
  }
  function drag(e,sx=.009,sy=sx){
    if(!held||held.id!==e.pointerId)return false;
    const mx=e.clientX-held.x,my=e.clientY-held.y;
    if((held.first&&Math.hypot(mx,my)<4)||(!mx&&!my))return false;
    // Time from the last actual movement, including when the OS repeats a
    // stationary pointermove immediately before release.
    const dt=Math.max(.008,(e.timeStamp-held.time)/1000);
    const dx=mx*sx,dy=my*sy;
    const w=held.first?1:1-Math.exp(-dt/.04);
    camera.yaw+=dx;
    const old=camera.tilt;
    camera.tilt=tilt(old+dy);
    vy+=(clamp(dx/dt,-3.7,3.7)-vy)*w;
    vp+=(clamp((camera.tilt-old)/dt,-2.5,2.5)-vp)*w;
    held={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,first:false};
    draw();
    return true;
  }
  function release(e){
    if(!held||(e&&held.id!==e.pointerId))return false;
    const click=held.first;
    if(e){
      // A completed click has zero velocity. Keep it distinct from a cancelled
      // gesture, which has no release and keeps the prior sustained rate.
      const tail=click?0:clamp((110-(e.timeStamp-held.time))/55,0,1);
      vy*=tail;vp*=tail;
      if(Math.abs(vy)<=.015)vy=0;
      if(Math.abs(vp)<=.015)vp=0;
      camera.spinRate=clamp(vy,-.32,.32);
      camera.coasting=!camera.autoRotate&&camera.spinRate!==0;
      vy-=camera.spinRate;
    }else vy=vp=0;
    held=null;prev=null;notify();kick();
    return !!e&&click;
  }
  function clear(){
    held=null;vy=vp=0;stop();notify();kick();
  }
  function reset(){
    Object.assign(camera,home,{spinRate:speed,autoRotate:true,coasting:false});clear();draw();
  }
  function setAuto(value){
    camera.coasting=false;
    camera.autoRotate=!!value;
    if(value&&camera.spinRate===0)camera.spinRate=speed;
    clear();
  }
  function rest(){
    camera.coasting=false;camera.spinRate=0;clear();
  }
  function enable(value){
    enabled=!!value;
    if(enabled)kick();else stop();
  }
  function wake(){stop();kick();}
  function attach(fn){
    if(!views.size)document.addEventListener('visibilitychange',wake);
    views.add(fn);kick();
    return ()=>{
      views.delete(fn);
      if(!views.size)destroy();
    };
  }
  function destroy(){
    stop();held=null;vy=vp=0;views.clear();
    document.removeEventListener('visibilitychange',wake);
  }
  if(render)attach(render);
  return {camera,attach,draw,grab,drag,release,reset,enable,destroy,setAuto,rest,
    get automatic(){return automatic();},get rotating(){return rotating();},get held(){return !!held;}};
}
