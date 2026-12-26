import {test} from 'node:test';
import assert from 'node:assert/strict';
import {orbit} from '../mocaviz/design/orbit.mjs';

function setup(t,initial={}){
  const queue=new Map();
  let clock=0,serial=0;
  globalThis.document={hidden:false,addEventListener(){},removeEventListener(){}};
  globalThis.requestAnimationFrame=fn=>{queue.set(++serial,fn);return serial;};
  globalThis.cancelAnimationFrame=id=>queue.delete(id);
  t.after(()=>{
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const frame=(n=1)=>{
    for(let i=0;i<n;i++){
      clock+=20;
      const callbacks=[...queue.values()];
      queue.clear();
      callbacks.forEach(cb=>cb(clock));
    }
  };
  const pose={yaw:1,tilt:.23,...initial},changes=[];
  const motion=orbit(pose,{onRotationChange:state=>changes.push(state)});
  const event=(x=0,y=0,timeStamp=clock)=>({clientX:x,clientY:y,timeStamp,pointerId:1});
  const stationary=()=>{
    const before={...pose};
    frame(90);
    assert.deepEqual(pose,before);
    assert.equal(motion.rotating,false);
    assert.equal(queue.size,0);
  };
  return {motion,pose,changes,event,frame,stationary};
}
test('press stops immediately and a click clears a previous two-axis flick',t=>{
  const {motion,pose,changes,event,frame,stationary}=setup(t);
  motion.attach(()=>{});
  frame(5);
  assert.ok(pose.yaw>1);
  motion.grab(event());
  motion.drag(event(-30,22));
  motion.release(event(-30,22));
  frame(5);
  assert.ok(pose.spinRate<0);
  motion.grab(event());
  const held={...pose};
  frame(12);
  assert.deepEqual(pose,held);
  assert.equal(motion.drag(event(2,-3)),false);
  assert.equal(motion.release(event(2,-3)),true);
  assert.deepEqual(changes,[false]);
  assert.equal(pose.spinRate,0);
  stationary();
  motion.setAuto(true);frame(5);
  assert.ok(pose.yaw>held.yaw);
  motion.grab(event());
  assert.equal(motion.release(event()),true);
  stationary();
});
test('a held drag with a repeated identical move at pointerup has zero speed',t=>{
  const {motion,pose,event,frame,stationary}=setup(t);
  const views=[[],[]];
  const close=views.map(out=>motion.attach(p=>out.push([p.yaw,p.tilt])));
  motion.grab(event());
  motion.drag(event(45,-30));
  frame(6);
  motion.drag(event(45,-30));
  assert.equal(motion.release(event(45,-30)),false);
  assert.deepEqual(views[0],views[1]);
  assert.equal(pose.spinRate,0);
  stationary();
  close[0]();motion.draw();stationary();
  close[1]();motion.attach(()=>{});motion.enable(false);motion.enable(true);
  stationary();
  motion.reset();frame(5);
  assert.ok(pose.yaw>1);
});
test('Pause stops the camera without disabling a new signed flick',t=>{
  const {motion,pose,event,frame,stationary}=setup(t,{spinRate:0});
  motion.attach(()=>{});
  stationary();
  for(const sign of [-1,1]){
    motion.grab(event());motion.drag(event(35*sign));motion.release(event(35*sign));
    assert.equal(pose.spinRate,.32*sign);
    const yaw=pose.yaw;frame(40);assert.ok((pose.yaw-yaw)*sign>0);
  }
  motion.setAuto(false);stationary();
  motion.grab(event());motion.drag(event(-27,-25));motion.release(event(-27,-25));
  const old={...pose};
  frame(300);
  assert.ok(pose.yaw<old.yaw-1.5&&pose.tilt<old.tilt);
  assert.equal(pose.autoRotate,false);
  assert.equal(motion.automatic,false);
  motion.grab(event());motion.release(event());stationary();
  motion.setAuto(true);
  assert.equal(pose.spinRate,.065);
  assert.equal(motion.rotating,true);
});

test('initially off linked plots share both flick directions and stop on a stationary release',t=>{
  const {motion,pose,event,frame,stationary}=setup(t,{autoRotate:false});
  const a=[],b=[];
  motion.attach(p=>a.push(p.yaw));motion.attach(p=>b.push(p.yaw));
  stationary();
  for(const sign of [-1,1]){
    motion.grab(event());motion.drag(event(26*sign));motion.release(event(26*sign));
    frame(400);const yaw=pose.yaw;frame(10);
    assert.ok(Math.abs((pose.yaw-yaw)-sign*.064)<1e-5);
    assert.deepEqual(a,b);
    assert.equal(pose.autoRotate,false);
    assert.equal(motion.automatic,false);
    motion.grab(event());motion.drag(event(7));frame(10);motion.release(event(7));
    stationary();
  }
});

test('late reversal wins, lift jitter and stale horizontal motion do not',t=>{
  const {motion,pose,event,stationary}=setup(t);
  motion.attach(()=>{});
  for(const sign of [-1,1]){
    motion.grab(event(0,0,0));motion.drag(event(40*sign,0,30));
    motion.drag(event(32*sign,0,45));motion.release(event(32*sign,0,48));
    assert.equal(Math.sign(pose.spinRate),-sign);
    motion.grab(event(0,0,100));motion.drag(event(40*sign,0,130));
    motion.drag(event(39*sign,1,290));motion.release(event(39*sign,1,295));
    stationary();
    motion.grab(event(0,0,300));motion.drag(event(40*sign,0,330));
    motion.drag(event(40*sign,8,480));motion.release(event(40*sign,8,485));
    assert.equal(pose.spinRate,0);assert.equal(motion.rotating,true);
  }
});
