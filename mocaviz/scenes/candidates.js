// Same projection, palette and filters as the model canvas. Draw all visible
// hosts in one pass, using separate passes for the two samples.
const $ = (id) => document.getElementById(id);
const count = (n) => n.toLocaleString('en-US');
const base = '/api/banyan-candidates/';
export const guide = 'Both layers use the public set 32 maximum-observables classification with joint association probability ≥90%. The leading association sets each color. Previous means already in MOCAdb. New means added by the Gaia DR4 search, including its pilot. The snapshot date appears under the layer controls. This threshold does not guarantee 90% purity.';
export async function loadPublicModels(meta) {
  const res = await fetch(base+'models', { cache:'no-store' });
  if (!res.ok) throw Error('Public model catalogue unavailable. Please reload.');
  const {groups, invalid} = await res.json();
  if (invalid.length) throw Error('Some public models are missing.');
  meta.count = groups.length;
  meta.aged = groups.filter(g => g.age).length;
  meta.invalid = [];
  meta.rosters = 0;
  for (const g of groups) g.release = '32';
  return groups;
}

// An older worker can still serve a pre-hold public snapshot. Mirror
// candidate_catalogue.PILOT_HOLD before computing counts, indices or GPU data.
const pilotHold = new Set([6388426, 6388432]);
function eligibleRecords(words) {
  const skip = [];
  for (let i=0; i<words.length; i+=8) {
    if (pilotHold.has(words[i])) skip.push(i);
  }
  if (!skip.length) return words;
  const kept = new Uint32Array(words.length - 8*skip.length);
  let start=0, dest=0;
  for (const i of skip) {
    kept.set(words.subarray(start,i),dest);
    dest+=i-start;
    start=i+8;
  }
  kept.set(words.subarray(start),dest);
  return kept;
}

export function decode(data) {
  const size = new DataView(data).getUint32(0,true);
  const offset = 4+size;
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(data,4,size)));
  if (meta.model!==32 || meta.version!==1 || offset%4 || (data.byteLength-offset)%32 || !meta.hosts.length)
    throw Error('Invalid set 32 packet');
  const u = eligibleRecords(new Uint32Array(data,offset));
  const f = new Float32Array(u.buffer,u.byteOffset,u.length);
  const indices = meta.hosts.map(()=>[]);
  const hosts = new Map(meta.hosts.map((id,i)=>[id,i]));
  const stats = meta.hosts.map(()=>[0,0,0,0,0]);
  for (let i=0;i<u.length;i+=8) {
    const h=u[i+1]&65535, bits=u[i+1]>>>16;
    if (bits>7 || h>=indices.length) throw Error('Invalid candidate record');
    indices[h].push(i);
    stats[h][bits&1]++;
    if (bits&2) stats[h][2+(bits&1)]++;
    if (!(bits&4)) stats[h][4]++;
  }
  return {meta,hosts,indices,stats,u,f};
}

const vertex = `#version 300 es
precision highp float;
layout(location=0) in uint code;
layout(location=1) in vec3 xyz;
layout(location=2) in vec3 uvw;
uniform highp sampler2D palette;
uniform vec3 center, right, down, depth;
uniform float size;
uniform int layer;
uniform bool velocity;
out vec4 tint;
void main() {
  int h=int(code & 65535u);
  uint flags=code >> 16;
  tint=texelFetch(palette,ivec2(h%256,h/256),0);
  if (tint.a<0.01 || int(flags & 1u)!=layer || (velocity && (flags & 2u)==0u)) {
    gl_Position=vec4(2.,2.,2.,1.);
    gl_PointSize=1.;
    return;
  }
  vec3 d=(velocity ? uvw : xyz)-center;
  float z=dot(depth,d);
  tint.a *= (layer==0 ? .39 : 1.)/(1.+z*z*z*z);
  gl_Position=vec4(dot(right,d),dot(down,d),0.,1.);
  gl_PointSize=size;
}`;
const fragment = `#version 300 es
precision highp float;
in vec4 tint;
uniform int layer;
out vec4 color;
void main() {
  float d=length(gl_PointCoord-vec2(.5))*2.;
  if (d>1.) discard;
  float a = layer==0 ? .77*exp(-4.*d*d) :
    (.94*exp(-38.*(d-.62)*(d-.62))+.48*exp(-12.*d*d));
  color=vec4(tint.rgb,a*tint.a);
}`;
function gpu(gl, data) {
  const prog=gl.createProgram();
  for (const [kind,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const sh=gl.createShader(kind);
    gl.shaderSource(sh,src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh));
    gl.attachShader(prog,sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const loc=(name)=>gl.getUniformLocation(prog,name);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,data.u,gl.STATIC_DRAW);
  gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,32,4);
  gl.vertexAttribPointer(1,3,gl.FLOAT,false,32,8);
  gl.vertexAttribPointer(2,3,gl.FLOAT,false,32,20);
  for (let i=0;i<3;i++) gl.enableVertexAttribArray(i);
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  return (F,palette,layers,velocity,ratio,sizes)=>{
    gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,palette.length/1024,0,gl.RGBA,gl.UNSIGNED_BYTE,palette);
    gl.uniform3fv(loc('center'), F.center);
    gl.uniform3fv(loc('depth'), F.depth);
    gl.uniform3fv(loc('right'), F.right.map(x=>x*2*F.px/F.w));
    gl.uniform3fv(loc('down'), F.down.map(x=>-x*2*F.px/F.h));
    gl.uniform1i(loc('velocity'),velocity?1:0);
    for (let i=0;i<2;i++) if (layers[i]) {
      gl.uniform1i(loc('layer'),i);
      gl.uniform1f(loc('size'),sizes[i]*ratio);
      gl.drawArrays(gl.POINTS,0,data.u.length/8);
    }
  };
}
function software(ctx,{u,f,indices}) {
  // Splat each included star into the same projection on WebGL-free clients.
  return (F,palette,layers,velocity,ratio,sizes)=>{
    const w=ctx.canvas.width, h=ctx.canvas.height;
    const image=ctx.createImageData(w,h), rgba=image.data;
    const {center:c,right:r,down:d}=F;
    const k=F.px*ratio;
    for(let pass=0;pass<2;pass++) if(layers[pass]) {
      const rad=sizes[pass]*ratio/2;
      for (let a=0;a<indices.length;a++) {
        const p=a*4;
        if (!palette[p+3]) continue;
        for (const i of indices[a]) {
          const bits=u[i+1]>>>16;
          if ((bits&1)!==pass || (velocity && !(bits&2))) continue;
          const j=i+(velocity?5:2),x=f[j]-c[0],y=f[j+1]-c[1],z=f[j+2]-c[2];
          const depth=F.depth[0]*x+F.depth[1]*y+F.depth[2]*z;
          const fade=(pass ? 1 : .39)/(1+depth**4);
          if(fade<0.003)continue;
          const X=w/2+k*(r[0]*x+r[1]*y+r[2]*z),Y=h/2+k*(d[0]*x+d[1]*y+d[2]*z);
          if (X < -rad || Y < -rad || X>w+rad || Y>h+rad) continue;
          for(let yy=Math.max(0,Math.floor(Y-rad));yy<Math.min(Y+rad,h);yy++)
            for(let xx=Math.max(0,Math.floor(X-rad));xx<Math.min(X+rad,w);xx++){
              const q=((xx+.5-X)**2+(yy+.5-Y)**2)/(rad*rad);
              if(q>1) continue;
              const alpha=(pass ? (q>.19 && q<.72 ? .86 : .18) : .75*(1-q)**3)*palette[p+3]*fade/255;
              const b=4*(yy*w+xx);
              const sum=alpha+(1-alpha)*rgba[b+3]/255;
              if(sum<=0) continue;
              for(let t=0;t<3;t++)rgba[b+t]+=(palette[p+t]-rgba[b+t])*alpha/sum;
              rgba[b+3]=sum*255;
            }
        }
      }
    }
    ctx.putImageData(image,0,0);
  };
}
export function candidateLayer({schedule, changed, bookmark, params}) {
  let canvas=document.createElement('canvas'),data,paint,palette;
  canvas.id='candidatePoints';
  canvas.setAttribute('aria-hidden','true');
  $('view').before(canvas);
  $('sets').disabled=true;
  $('sets').closest('label').hidden=true;
  $('stars').closest('label').hidden=true;
  $('time').hidden=true;
  const box=document.createElement('section');
  box.className='glass'; box.id='candidateKey';
  box.setAttribute('aria-label','Candidate layers');
  box.innerHTML=`<div class="sampleTitle"><b>Gaia DR4</b><span>Set 32 · P ≥ 90%</span></div>
    <label><input id="previous" type="checkbox" checked><i></i>Previous <output id="nPrevious">…</output></label>
    <label><input id="new" type="checkbox" checked><i></i>New <output id="nNew">…</output></label>
    <label><input id="models" type="checkbox" checked><i></i>Models <output id="nModels">…</output></label>
    <small role="status" id="sampleNote">Loading public candidates…</small>`;
  document.querySelector('.northwest').append(box);
  $('edition').textContent=guide+' Use Display → Adaptive depth to fade distant stars along the viewing axis. The layer totals include all filtered groups, even outside the view.';
  $('timeHelp').hidden = true;
  $('timeHelp').previousElementSibling.textContent='XYZ and UVW use the optimal coordinates of the leading public BANYAN Σ hypothesis. For stars without a distance measurement, the position is model-dependent. UVW points require a measured radial velocity. Select a group to see the allowed velocity lines for those without one. Each line passes through the transverse velocity at the adopted optimal distance. Its default range is −50 to +50 km/s.';
  const keys=['previous','new','models'];
  const layers=keys.map(k=>params.get(k)!=='0');
  for (const [j,key] of keys.entries()) {
    const e=$(key); e.checked=layers[j];
    e.onchange=()=>{
      layers[j]=e.checked;
      bookmark(key,e.checked?null:'0');
      changed();schedule();
    };
  }
  function setCounts(g) {
    if(!data)return;
    const i=data.hosts.get(g.id);
    if(i===undefined)throw Error('The public group list changed. Please reload.');
    g.packet=i;
    const [a,b,c,d]=data.stats[i];
    g.total=g.nXYZ=a+b;g.nUVW=c+d;
    g.n=g.space==='uvw'?c+d:a+b;
  }
  const first = fetch(base+'points',{cache:'no-store'}).catch(()=>null);
  async function start(state) {
    try {
      let res = await first;
      do {
        if (!res || res.status===202) res=await fetch(base+'points',{cache:'no-store'});
        if (res.status===202) {
          $('sampleNote').textContent='Preparing public catalogue…';
          await new Promise(r=>setTimeout(r,6000));
        }
      } while(res.status===202);
      if(!res.ok) throw Error('Catalogue unavailable. Reload to retry.');
      const packet=decode(await res.arrayBuffer());
      if(packet.hosts.size!==state.all.length) throw Error('The public model list changed. Please reload.');
      data=packet;
      for(const g of state.all)setCounts(g);
      palette=new Uint8Array(Math.ceil(data.hosts.size/256)*1024);
      const gl=canvas.getContext('webgl2',{alpha:true,antialias:false});
      if (gl) {
        try {paint=gpu(gl,data);}
        catch {
          const old=canvas;
          canvas=old.cloneNode(false);old.replaceWith(canvas);
        }
      }
      if (!paint)paint=software(canvas.getContext('2d'),data);
      canvas.addEventListener('webglcontextrestored',()=>{paint=gpu(gl,data);schedule();});
      $('snapshot').textContent='Public MOCAdb snapshot · '+new Date(data.meta.date).toLocaleString();
      $('sampleNote').textContent='Public · '+new Date(data.meta.date).toLocaleDateString('en-CA');
      $('sampleNote').title=guide;
      changed();schedule();
    } catch(err) {
      data=null;
      $('sampleNote').textContent=err.message;
      $('sampleNote').classList.add('error');
    }
  }
  function rows(g) {
    const points=[],lines=[];
    if(!data) return {points,lines};
    const {u,f}=data;
    for(const j of data.indices[g.packet]) {
      const flags=u[j+1]>>>16, fresh=flags&1;
      if(!layers[fresh]) continue;
      const xyz=[f[j+2],f[j+3],f[j+4]],uvw=[f[j+5],f[j+6],f[j+7]];
      const name=(fresh?'New':'Previous')+' · MoCA '+u[j]+((flags&4)?'':' · inferred distance');
      if(g.space==='xyz' || flags&2) points.push({name,fresh,pos:g.space==='xyz'?xyz:uvw});
      else {
        const norm=Math.hypot(...xyz);
        if(!(norm>0))continue;
        const ray=xyz.map(x=>x/norm);
        const radial=ray.reduce((s,x,i)=>s+x*uvw[i],0);
        lines.push({name,ray,tangent:uvw.map((x,i)=>x-radial*ray[i])});
      }
    }
    return {points,lines};
  }
  function draw(F,center,groups,selected,velocity,dpr,adaptive) {
    const update=(name,value)=>{if ($(name).textContent!==value) $(name).textContent=value;};
    update('nModels',count(groups.length));
    if(!data||!paint)return;
    palette.fill(0);
    let prev=0,fresh=0;
    const j=velocity?2:0;
    for (const g of groups) {
      const h=g.packet;
      prev+=data.stats[h][j];fresh+=data.stats[h][j+1];
      if(g===selected) continue; // the front canvas draws the interactive selection
      const p=h*4;
      for(let k=0;k<3;k++)palette[p+k]=Math.round(g.rgb[k]*255);
      palette[p+3]=selected?68:212;
    }
    const ratio=Math.min(dpr,1.6), width=Math.round(F.w*ratio),height=Math.round(F.h*ratio);
    if(canvas.width!==width || canvas.height!==height){canvas.width=width;canvas.height=height;}
    const extra=Math.min(1, (velocity?18:135)/F.scale);
    const depth = F.near.map(x=>adaptive ? x/(F.scale*.83) : 0);
    paint({...F,center,depth},palette,layers,velocity,ratio,[1.75+extra*1.35,4.3+extra*3.2]);
    if(selected) {
      const [a,b,c,d]=data.stats[selected.packet];
      update('origin',count(a)+' previous · '+count(b)+' new');
    }
    update('nPrevious',count(prev));update('nNew',count(fresh));
    box.title=(velocity?'Stars with measured RVs':'All candidates')+' in the filtered groups, including those outside the camera.';
  }
  return {start,draw,rows,setCounts,models:()=>layers[2],stars:()=>layers[0]||layers[1]};
}
