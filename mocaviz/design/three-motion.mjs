import {orbit} from './orbit.mjs';
import {orbitControls,labelRotation} from './rotation-controls.mjs';

// Both panels share orientation but keep their own target, distance and units.
// OrbitControls still owns zoom and pan. Never leave native damping or a second
// auto-rotation clock running behind our own release handling.
export function threeMotion(saved={}) {
  const flags=[];
  const panels=[];
  const direction={yaw:Math.atan2(-1.55,1.25),tilt:Math.atan2(.9,Math.hypot(1.25,1.55)),...saved};
  const motion=orbit(direction,{
    speed:-.065,
    active:()=>panels.some(panel=>panel.isVisible),
    onRotationChange:()=>flags.forEach(input=>labelRotation(input,motion.automatic))
  });

  function bind(panel,pick) {
    const {renderer,camera,controls}=panel;
    const canvas=renderer.domElement;
    controls.enableDamping=controls.autoRotate=controls.enableRotate=false;
    const {auto}=orbitControls(canvas.parentElement,motion,on=>controls.enableZoom=on);
    flags.push(auto);
    panels.push(panel);
    function orient() {
      const {yaw,tilt}=direction;
      const r=camera.position.distanceTo(controls.target);
      const ring=r*Math.cos(tilt);
      camera.position.set(ring*Math.cos(yaw),ring*Math.sin(yaw),r*Math.sin(tilt)).add(controls.target);
      controls.update();
    }
    panel.orient=orient;
    motion.attach(orient);

    let held;
    canvas.addEventListener('pointerdown',e=>{
      if(!e.isPrimary){
        if(held)held.multi=true;
        return;
      }
      if(!motion.grab(e))return;
      held={id:e.pointerId,x:e.clientX,y:e.clientY,button:e.button,
        rotate:e.button===0&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey};
    });
    canvas.addEventListener('pointermove',e=>{
      if(!held||held.id!==e.pointerId||!held.rotate||held.multi)return;
      const scale=2*Math.PI*controls.rotateSpeed/Math.max(1,canvas.clientHeight);
      motion.drag(e,-scale,scale);
    });
    canvas.addEventListener('pointerup',e=>{
      if(!held||held.id!==e.pointerId)return;
      const down=held;
      held=null;
      const click=motion.release(e);
      if(down.multi){motion.rest();return;}
      if(click&&down.button===e.button&&Math.hypot(e.clientX-down.x,e.clientY-down.y)<4)pick(e);
    });
    function cancel(e) {
      if(held?.id!==e.pointerId)return;
      held=null;motion.release();
    }
    canvas.addEventListener('pointercancel',cancel);
    canvas.addEventListener('lostpointercapture',cancel);
  }
  return {bind,snapshot:()=>({...direction})};
}
