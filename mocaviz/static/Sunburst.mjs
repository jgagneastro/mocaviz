// Shared with the standalone MOCAviz hierarchy. No framework or plotting library.
import {sectors, zoomTargets} from "./Branches.mjs";

const palette = ["#087678","#3465a5","#a24f69","#725ba1","#a35329","#27728d","#327254","#86601f"];
const quiet = ["#486d8b","#527693","#406482","#4d7391"];
export const colour = i => palette[i] || quiet[i % quiet.length];
const mix = (a,b,t) => a + (b-a)*t;
const samePath = (a,b) => a.length === b.length && a.every((node,i) => node === b[i]);
const key = s => s.path.map(n=>n.id).join("\0");

// Composite each ring against white once. A shared arc keeps its opacity while
// it moves between rings, instead of disappearing between two translucent views.
function tint(hex, strength) {
  return [1,3,5].map(i=>mix(255,parseInt(hex.slice(i,i+2),16),strength));
}
function layout(items, path, leaf) {
  const slices = sectors(items,path);
  for (const s of slices) {
    s.key = key(s);
    s.selected = !s.depth && s.node === leaf;
    s.rgb = s.selected ? [17,58,84] : tint(colour(s.colour),[1,.51,.29][s.depth] * (leaf ? .66 : 1));
    s.lift = s.selected ? 1 : 0;
    s.alpha = 1;
  }
  return {path, leaf, slices};
}

// A transition has just one moving shape per path, even if a group has more
// than one parent. Start interrupted transitions at the last frame on screen.
function transition(from, to, screen) {
  const zoom = zoomTargets(from,to);
  const old = new Map(screen.map(s=>[s.key,s]));
  const exit = new Map(from.slices.map((s,i)=>[s.key,zoom?.exit[i]]));
  const moving = [];
  for (const [i,s] of to.slices.entries()) {
    const previous = old.get(s.key);
    old.delete(s.key);
    const enter = zoom?.enter[i] || {inner:s.inner*.72,outer:s.outer*.72};
    moving.push([previous || {...s,...enter,alpha:0},s]);
  }
  for (const s of old.values()) {
    const leave = exit.get(s.key) || {inner:s.inner*.72,outer:s.outer*.72};
    moving.push([s,{...s,...leave,alpha:0}]);
  }
  return moving;
}

function frame(moving, t) {
  return moving.map(([a,b])=>({
    ...b, start:mix(a.start,b.start,t), end:mix(a.end,b.end,t),
    inner:mix(a.inner,b.inner,t), outer:mix(a.outer,b.outer,t),
    lift:mix(a.lift,b.lift,t), alpha:mix(a.alpha,b.alpha,t),
    rgb:a.rgb.map((v,i)=>mix(v,b.rgb[i],t))
  }));
}

// Both local previews demonstrate the click animation in a fresh browser.
// Public visitors inherit their system preference until they make a choice.
export function animateZoom(preference, reduced, hostname) {
  if (preference === "off" || preference === "on") return preference === "on";
  return !reduced || hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export function chart(canvas, tip, centre, toggle, select, describe) {
  const ctx = canvas.getContext("2d");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const motionKey = "moca.hierarchy.motion";
  let preference;
  try { preference = localStorage.getItem(motionKey); } catch {}
  const enabled = () => animateZoom(preference, reduced.matches, location.hostname);
  const duration = 620;
  let view, motion, hover, hole, span, raf, bounce;
  let screen = [];
  function schedule() {
    if (!raf) raf = requestAnimationFrame(draw);
  }
  function sync() {
    toggle.checked = enabled();
    if (!enabled()) {
      motion = null;
      bounce?.cancel();
      schedule();
    }
  }
  sync();
  reduced.addEventListener("change",sync);
  window.addEventListener("storage", event => {
    if (event.key !== motionKey && event.key !== null) return;
    preference = event.newValue;
    sync();
  });
  toggle.onchange = () => {
    preference = toggle.checked ? "on" : "off";
    try { localStorage.setItem(motionKey,preference); } catch {}
    sync();
  };

  function draw(now) {
    raf = 0;
    const width = canvas.clientWidth;
    if (!width || !view) return;
    const pixels = Math.round(width*Math.min(2,devicePixelRatio || 1));
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
    const dpr = pixels/width;
    const radius = width/2-3;
    hole = width*.14;
    span = radius-hole;
    ctx.setTransform(dpr,0,0,dpr,pixels/2,pixels/2);
    ctx.clearRect(-width/2,-width/2,width,width);
    ctx.font = "600 " + (width<410?10:width>600?13:12) + "px Inter,system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let labels = 1, pulse = 0;
    if (motion) {
      // Count only displayed frames. Layout, data processing, or a long main
      // thread pause must not consume the entire zoom before it is visible.
      motion.elapsed += Math.max(0,Math.min(52,now-(motion.last ?? now)));
      motion.last = now;
      const t = Math.min(1,motion.elapsed/duration);
      if (t === 1) motion = null;
      else {
        const p = t*t*(3-2*t);
        screen = frame(motion.moving,p);
        pulse = Math.sin(Math.PI*p);
        if (!motion.same) labels = Math.max(0,1-2*pulse);
        schedule();
      }
    }
    if (!motion) screen = view.slices;
    for (const s of screen) {
      const r0 = hole + Math.max(0,s.inner)*span+1;
      const r1 = hole + Math.min(1,s.outer)*span-1;
      const mid = (r0+r1)/2, arc = s.end-s.start, band = r1-r0+2;
      if (s.alpha<.004 || r1<=r0 || arc*mid<.2) continue;
      const gap = Math.min(.8/mid,arc*.055);
      const a = s.start-Math.PI/2+gap, b = s.end-Math.PI/2-gap;
      const over = hover === s.node && !motion && (hoverPath == null || hoverPath === s.key);
      const rgb = over ? [17,58,84] : s.rgb;
      ctx.beginPath();
      ctx.arc(0,0,r1,a,b);
      ctx.arc(0,0,r0,b,a,true);
      ctx.closePath();
      ctx.fillStyle = "rgb("+rgb.map(Math.round).join(",")+")";
      ctx.globalAlpha = s.alpha;
      ctx.fill();
      if (s.lift || over) {
        ctx.lineWidth = over ? 2 : 2 + 6*pulse;
        ctx.globalAlpha = s.alpha * (over ? 1 : s.lift);
        ctx.strokeStyle = "#132841";
        ctx.stroke();
      }
      if (!labels || arc*mid < 15) continue;
      const w = ctx.measureText(s.node.id).width+7;
      const sideways = w > band-4 || arc*mid > band*1.3;
      if (sideways ? arc*mid < w+6 : arc*r0 < 14) continue;
      const theta = (a+b)/2;
      ctx.save();
      ctx.rotate(theta);
      ctx.translate(mid,0);
      const room = Math.min(band-6, 2*mid*Math.sin(Math.min(arc/2,Math.PI/2)));
      const axis = room > w+8 ? 0 : theta + (sideways ? Math.PI/2 : 0);
      ctx.rotate(axis-theta + (Math.cos(axis)<0 ? Math.PI : 0));
      ctx.fillStyle = rgb[0]*.21+rgb[1]*.72+rgb[2]*.07 < 127 ? "#fff" : "#0c2038";
      ctx.globalAlpha = labels*s.alpha;
      ctx.fillText(s.node.id,0,0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }
  let hoverPath = null;
  // Keep the pointer and canvas in the same viewport coordinates after scrolling.
  function pointer(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x:(e.clientX-rect.left)*canvas.clientWidth/rect.width,
      y:(e.clientY-rect.top)*canvas.clientHeight/rect.height
    };
  }
  function hit(point) {
    if (!span) return;
    const x = point.x-canvas.clientWidth/2, y = point.y-canvas.clientHeight/2;
    const radius = (Math.hypot(x,y)-hole)/span;
    const a = (Math.atan2(x,-y)+Math.PI*2)%(Math.PI*2);
    return screen.find(s => s.alpha>=.5 && radius>=s.inner && radius<s.outer && a>=s.start && a<s.end);
  }
  function clear() {
    hover = null;
    hoverPath = null;
    tip.hidden = true;
    canvas.style.cursor = "default";
    schedule();
  }
  canvas.onpointermove = e => {
    if (motion || e.pointerType==="touch") return;
    const point = pointer(e), found = hit(point);
    if (found?.key===hoverPath || (!found && !hover)) return;
    if (!found) return clear();
    hover = found.node;
    hoverPath = found.key;
    canvas.style.cursor="pointer";
    tip.textContent = describe ? describe(found) : [found.node.id,found.node.name].filter(Boolean).join(" · ");
    tip.hidden = false;
    tip.style.left = Math.max(0, Math.min(canvas.clientWidth-tip.offsetWidth,point.x-tip.offsetWidth/2))+"px";
    tip.style.top = (point.y>tip.offsetHeight+16 ? point.y-tip.offsetHeight-12 : point.y+16)+"px";
    schedule();
  };
  canvas.onpointerleave = clear;
  canvas.onclick = e => {
    const found = hit(pointer(e));
    if (found) select(found.path);
  };
  new ResizeObserver(schedule).observe(canvas);
  return {
    render(items, path, leaf=null, animate=true) {
      const next = layout(items,path,leaf);
      motion = null;
      if (view && screen.length && animate && enabled()) {
        const same = samePath(view.path,path);
        if (!same || view.leaf!==leaf) {
          motion = {moving:transition(view,next,screen), elapsed:0, same};
          bounce?.cancel();
          bounce = centre.animate?.([{transform:"scale(1)"},{transform:"scale(.88)"},{transform:"scale(1)"}],
            {duration,easing:"ease-in-out"});
        }
      }
      view = next;
      clear();
    },
    highlight(node) {
      hover = node;
      hoverPath = null;
      schedule();
    }
  };
}
