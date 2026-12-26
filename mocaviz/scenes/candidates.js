// Same projection, palette and filters as the model canvas. Draw all visible
// hosts in one pass, using separate passes for the two samples.
const $ = (id) => document.getElementById(id);
const count = (n) => n.toLocaleString('en-US');
const base = '/api/banyan-candidates/';
const census=typeof document!=='undefined' && document.documentElement.hasAttribute('data-census');
const live=census && document.documentElement.hasAttribute('data-live-members');
const names=['High-confidence candidates','Candidate members','Kinematic matches requiring additional evidence','Class pending'];
const choices={high:'High confidence only',candidate:'Candidate members',review:'Kinematic matches',strong:'High + candidate',all:'All three classes'};
if(live)Object.assign(choices,{all:'All new candidates',pending:'Class pending'});
const knownChoices=live?{all:'All · classes pending'}:choices;
const distances={draw:'Membership draw',best:'Best distance · d_opt',catalog:'Catalog distances'};
function controls(id,title,items) {
  return '<select id="'+id+'" aria-label="'+title+'">'+Object.entries(items).map(([v,label])=>'<option value="'+v+'">'+label+'</option>').join('')+'</select>';
}

// Snapshot v2 stores a unit ray, tangential velocity per pc, measured RV,
// catalog distance, BANYAN d_opt, and a fixed draw from p(d|host,observations).
// Filtering never changes the stored draw or any classification.
export function projectCensus(packet,choice,distance) {
  const {raw:u,meta}=packet;
  if (!u) return packet;
  const key=choice+'/'+distance;
  if(packet.view?.key===key)return packet.view.result;
  const f=new Float32Array(u.buffer,u.byteOffset,u.length);
  const mask={high:1,candidate:2,review:4,strong:3,all:15,pending:8}[choice];
  if (!mask || !Object.hasOwn(distances,distance)) throw Error('Unknown display selection');
  const out=new Uint32Array(u.length/12*8),v=new Float32Array(out.buffer);
  let j=0;
  for(let i=0;i<u.length;i+=12){
    const code=u[i+1],flags=(code>>>16)&255,category=code>>>24;
    if(!(mask&(1<<category)) || pilotHold.has(u[i]))continue;
    const d=distance==='draw'?f[i+11]:distance==='catalog'&&(flags&4)?f[i+9]:f[i+10];
    const rv=(flags&2)?f[i+8]:0;
    if(!(d>0 && Number.isFinite(d+rv))) throw Error('Invalid distance or velocity');
    out[j]=u[i];out[j+1]=code;
    for(let k=0;k<3;k++){
      const ray=f[i+2+k];
      if (!Number.isFinite(ray+f[i+5+k])) throw Error('Invalid star direction or proper motion');
      v[j+2+k]=ray*d;
      v[j+5+k]=f[i+5+k]*d+rv*ray;
    }
    j+=8;
  }
  const result=indexRecords(meta,out.subarray(0,j));
  packet.view={key,result};
  return result;
}

export const guide = live ?
  'Public set 32 objects with joint association probability ≥90%. Known stars were already in MOCAdb. New stars came from the Gaia DR4 search. New star classes use the published v1.0 selection and require the same leading association and available measurements. Known stars and unmatched additions await calibration. The public models and memberships are being updated. The map uses available public measurements and assumes membership for distance estimates.' :
  census ?
  'The public set 32 census includes stars with a joint association probability ≥90%. Known stars were already in MOCAdb. New stars came from the Gaia DR4 search. Both samples use the same leading association versus FIELD calibration. High-confidence candidates and Candidate members require validated selections below 20% and 50% contamination, respectively. Kinematic matches requiring additional evidence include cases with insufficient simulation support. Every star belongs to just one class.' :
  'Both layers use the public set 32 maximum-observables classification with joint association probability ≥90%. The leading association sets each color. Previous means already in MOCAdb. New means added by the Gaia DR4 search, including its pilot. High confidence selects new stars with the validated v1.0 label, estimated contamination below 20%, and the same host and set of observables in the current public sample. It excludes unclassified additions. Previous stars can be shown independently. This threshold does not guarantee 90% purity.';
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
  if (meta.model===32 && meta.version===2) {
    if (!meta.hosts.length || offset%4 || (data.byteLength-offset)%48 || !meta.census || !meta.record)
      throw Error('Invalid public census packet');
    const raw=new Uint32Array(data,offset);
    for(let i=0;i<raw.length;i+=12) {
      const code=raw[i+1];
      if((code>>>24)>(meta.pending?3:2) || ((code>>>16)&255)>7 || (code&65535)>=meta.hosts.length)
        throw Error('Invalid census class or host');
    }
    return {meta,raw,hosts:new Map(meta.hosts.map((id,i)=>[id,i]))};
  }
  if (meta.model!==32 || meta.version!==1 || offset%4 || (data.byteLength-offset)%32 || !meta.hosts.length)
    throw Error('Invalid set 32 packet');
  const u = eligibleRecords(new Uint32Array(data,offset));
  return indexRecords(meta,u);
}
function indexRecords(meta,u) {
  const f = new Float32Array(u.buffer,u.byteOffset,u.length);
  const indices = meta.hosts.map(()=>[]);
  const hosts = new Map(meta.hosts.map((id,i)=>[id,i]));
  const stats = meta.hosts.map(()=>[0,0,0,0,0]);
  for (let i=0;i<u.length;i+=8) {
    const h=u[i+1]&65535, bits=(u[i+1]>>>16)&(meta.version===2?255:65535);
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
function gpu(gl) {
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
  let uploaded;
  gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,32,4);
  gl.vertexAttribPointer(1,3,gl.FLOAT,false,32,8);
  gl.vertexAttribPointer(2,3,gl.FLOAT,false,32,20);
  for (let i=0;i<3;i++) gl.enableVertexAttribArray(i);
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  return (data,F,palette,layers,velocity,ratio,sizes)=>{
    if (uploaded!==data) {
      gl.bufferData(gl.ARRAY_BUFFER,data.u,gl.STATIC_DRAW);
      uploaded=data;
    }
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
function software(ctx) {
  // Splat each included star into the same projection on WebGL-free clients.
  return ({u,f,indices},F,palette,layers,velocity,ratio,sizes)=>{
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
const samples = {high:'high-confidence new stars',new:'new candidates',previous:'known stars',
  'previous-rv':'known stars with RVs','previous-high':'high-confidence known stars',
  'previous-high-rv':'high-confidence known stars with RVs'};

const frenchSamples = {high:'nouvelles candidates de grande confiance',new:'nouvelles candidates',
  previous:'étoiles déjà répertoriées','previous-rv':'étoiles déjà répertoriées avec VR',
  'previous-high':'étoiles de grande confiance déjà répertoriées',
  'previous-high-rv':'étoiles de grande confiance déjà répertoriées avec VR'};

async function download(sample, signal, french, report) {
  const path=base+'points?sample='+sample+(live?'&format=3':census?'&format=2':'');
  let res;
  for (;;) {
    res=await fetch(path,{cache:'no-store',signal});
    if (res.status!==202) break;
    report(french?'Préparation des '+frenchSamples[sample]+'…':'Preparing '+samples[sample]+'…');
    const delay=Math.min(6,Math.max(1,Number(res.headers.get('Retry-After'))||2));
    await new Promise(resolve=>setTimeout(resolve,1000*delay));
  }
  if (!res.ok) throw Error('Could not load '+samples[sample]+'.');
  const size=Number(res.headers.get('X-Catalogue-Bytes'));
  let bytes;
  if (res.body && size>0 && size<=128*1024*1024) {
    const reader=res.body.getReader();
    bytes=new Uint8Array(size);
    let done=0;
    for (;;) {
      const chunk=await reader.read();
      if (chunk.done) break;
      bytes.set(chunk.value,done);
      done+=chunk.value.length;
      report(french?'Chargement des '+frenchSamples[sample]:'Loading '+samples[sample],done/size);
    }
    if (done!==size) throw Error('Incomplete star download.');
  } else bytes=new Uint8Array(await res.arrayBuffer());
  report('Plotting '+samples[sample]+'…');
  const packet=decode(bytes.buffer);
  if (!!packet.meta.pending!==!!live || packet.meta.sample!==sample || packet.meta.version!==(census?2:1)) throw Error('Unexpected candidate sample.');
  return packet;
}

export function candidateLayer({schedule, changed, bookmark, params, french=false}) {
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
    <label><input id="new" type="checkbox"><i></i>New <output id="nNew">…</output></label>
    ${census?controls('newClass','Class of new candidates',choices):
      '<label class="quality"><input id="highConfidence" type="checkbox">High confidence only</label>'}
    <label><input id="previous" type="checkbox"><i></i>${census?'Known':'Previous'} <output id="nPrevious">—</output></label>
    ${census?controls('knownClass','Class of known candidates',knownChoices):''}
    <label><input id="models" type="checkbox"><i></i>Models <output id="nModels">…</output></label>
    ${census?'<div class="radial"><span>Distance</span>'+controls('distanceMode','Displayed distance',distances)+'</div><small id="distanceNote"></small>':''}
    <small id="sampleNote"></small>
    <details id="coverage"><summary>Coverage &amp; selection</summary>
      ${census?'Known stars were already in MOCAdb. New stars came from the Gaia DR4 search. The more distant searches targeted specific groups and have uneven sky coverage.':'Many distant matches at Galactic longitudes 300°–360° still await catalog processing. The map is incomplete there.'}
      UVW shows velocities. Select a group to see lines for stars missing an RV.
      ${live?'The published v1.0 classes apply to New stars with the same leading group and RV and distance flags. High confidence and Candidate members pass validated cuts below 20% and 50% contamination. Kinematic matches need additional evidence. Other stars await calibration. Memberships are being updated. The draw illustrates plausible depth assuming membership.':census?'The same three classes apply to both layers. High confidence and Candidate members pass validated cuts below 20% and 50% contamination. Kinematic matches require additional evidence, including when simulations lack support. The draw assumes membership and illustrates plausible depth. Best distance shows the BANYAN estimate, which can flatten distant clusters.':'High confidence uses the validated v1.0 class for new stars only.'}
      <a href="https://mocadb.ca/${document.documentElement.lang}/gaia-dr4-banyan-sigma-candidates#candidate-classes" target="_blank" rel="noopener">Selection criteria ↗</a>
    </details>`;
  document.querySelector('.northwest').append(box);
  const loader=document.createElement('div');
  loader.id='candidateLoad';loader.className='glass';loader.hidden=true;
  loader.innerHTML='<strong role="status" id="starMessage"></strong><span id="starPercent"></span><progress max="1" aria-label="Star download"></progress><button hidden type="button">Retry</button>';
  if (french) {
    loader.querySelector('progress').setAttribute('aria-label','Téléchargement des étoiles');
    loader.querySelector('button').textContent='Réessayer';
  }
  $('status').after(loader);
  const bar=loader.querySelector('progress'), retry=loader.querySelector('button');
  $('edition').textContent=guide+' Use Display → Adaptive depth to fade distant stars along the viewing axis. Totals include all filtered groups, even outside the view.';
  $('timeHelp').hidden = true;
  $('timeHelp').previousElementSibling.textContent='XYZ and UVW use the optimal coordinates of the leading public BANYAN Σ hypothesis. For stars without a distance measurement, the position is model-dependent. UVW points require a measured radial velocity. Select a group to see the allowed velocity lines for those without one. Each line passes through the transverse velocity at the adopted optimal distance. Its default range is −50 to +50 km/s.';
  const layers=[params.get('previous')==='1',params.get('new')!=='0',params.get('models')!=='0'];
  const high=$('highConfidence');
  const isHigh=()=>census?$('newClass').value==='high':high.checked;
  if (census) {
    $('timeHelp').previousElementSibling.textContent='The Membership draw is one reproducible sample per star from its leading group’s full mixture, conditional on the available measurements. Best distance uses the weighted component optima (d_opt). Catalog distances use the adopted distance where measured and d_opt otherwise. These display choices change XYZ and transverse velocity only. Measured RVs stay fixed. Missing RVs are lines on selection.';
    for (const [id,key,def] of [['newClass','confidence','high'],['knownClass','knownConfidence',live?'all':'high'],['distanceMode','starDistance','draw']]) {
      const el=$(id), values=id==='distanceMode'?distances:id==='knownClass'?knownChoices:choices;
      el.value=Object.hasOwn(values,params.get(key))?params.get(key):def;
      el.onchange=()=>{bookmark(key,el.value===def?null:el.value);sync();};
    }
  } else {
    high.checked=params.get('confidence')!=='all';
    high.onchange=()=>{bookmark('confidence',high.checked?null:'all');sync();};
  }
  for (const [j,key] of ['previous','new','models'].entries()) {
    const e=$(key); e.checked=layers[j];
    e.onchange=()=>{
      layers[j]=e.checked;
      bookmark(key,j===0?(e.checked?'1':null):(e.checked?null:'0'));
      sync();
    };
  }

  let state, active=[], desired=[], velocity=params.get('space')==='uvw', focus=params.has('group');
  const ready=new Map(), pending=new Map(), errors=new Map();
  // Only an unfiltered overview can be drawn before the group attributes
  // and host palette arrive. Never flash unfiltered points on a deep link.
  const overviewKeys=['lang','models','new','previous','space','confidence','knownConfidence','starDistance'];
  const preview=[...params.keys()].every(k=>overviewKeys.includes(k));
  let uncolored=[];
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false});
  if (gl) {
    try {
      paint=gpu(gl);
      canvas.addEventListener('webglcontextrestored',()=>{paint=gpu(gl);schedule();});
    } catch {
      const old=canvas;
      canvas=old.cloneNode(false);old.replaceWith(canvas);
    }
  }
  function setCounts(g) {
    if(!state || !data) { g.total=g.nXYZ=g.nUVW=g.n=0;return; }
    const i=data.hosts.get(g.id);
    g.packet=i;
    const [a,b,c,d]=data.stats[i];
    g.total=g.nXYZ=a+b;g.nUVW=c+d;
    g.n=g.space==='uvw'?c+d:a+b;
  }
  function progress() {
    const failed=desired.find(k=>errors.has(k));
    const job=pending.get(desired.find(k=>pending.has(k)));
    loader.hidden=!failed&&!job;
    $('map').setAttribute('aria-busy',String(!!job));
    if (loader.hidden) return;
    loader.classList.toggle('partial',!!data);
    const msg=failed?errors.get(failed):job.message;
    if ($('starMessage').textContent!==msg) $('starMessage').textContent=msg;
    retry.hidden=!failed;bar.hidden=!!failed;
    const value=failed?null:job.fraction;
    if (value==null) bar.removeAttribute('value'); else bar.value=value;
    $('starPercent').textContent=value==null?'':Math.floor(value*100)+'%';
  }
  retry.onclick=()=>{errors.clear();sync();};
  function request(k) {
    const job={controller:new AbortController(),message:french?'Chargement des '+frenchSamples[k]+'…':'Loading '+samples[k]+'…'};
    pending.set(k,job);
    download(k,job.controller.signal,french,(message,fraction)=>{
      if (pending.get(k)!==job) return;
      Object.assign(job,{message,fraction});progress();
    }).then(packet=>{
      if (pending.get(k)===job) ready.set(k,packet);
    }).catch(()=>{
      if (pending.get(k)===job) errors.set(k,french?'Échec du chargement des '+frenchSamples[k]+'.':'Could not load '+samples[k]+'.');
    }).finally(()=>{
      if (pending.get(k)!==job)return;
      pending.delete(k);sync();
    });
  }
  function sync() {
    if(census){
      $('knownClass').disabled=live||!layers[0];
      $('newClass').disabled=!layers[1];
      $('distanceNote').textContent={draw:'One fixed draw per star, assuming membership.',best:'BANYAN estimate, assuming membership.',catalog:'Uses d_opt where distance is missing.'}[$('distanceMode').value];
    }else high.disabled=!layers[1];
    desired=[];
    if (layers[1]) desired.push(isHigh()&&!(census&&ready.has('new'))?'high':'new');
    if (layers[0]) {
      const onlyRV=velocity&&!focus&&!ready.has('previous');
      const narrow=census && !live && $('knownClass').value==='high' && !ready.has('previous')
        && !(onlyRV&&ready.has('previous-rv'));
      const known=narrow?'previous-high':'previous';
      desired.push(onlyRV&&!ready.has(known)?known+'-rv':known);
    }
    for (const [k,job] of pending) if (!desired.includes(k)) {
      pending.delete(k);job.controller.abort();
    }
    const packets=[];
    for (const k of desired) {
      const packet=ready.get(k);
      if (packet && state && (packet.hosts.size!==state.all.length || state.all.some(g=>!packet.hosts.has(g.id)))) {
        errors.set(k,'Public models changed. Reload the page.');
        ready.delete(k);
      }
      if (!ready.has(k) && !pending.has(k) && !errors.has(k)) request(k);
      const current=ready.get(k) || (velocity && k.startsWith('previous') && ready.get(k+'-rv'));
      if (current) packets.push(census?
        projectCensus(current,$(k.startsWith('previous')?'knownClass':'newClass').value,$('distanceMode').value):current);
    }
    if ((state || preview) && (packets.length!==active.length || packets.some((p,i)=>p!==active[i]))) {
      active=packets;
      data=active[0];
      if (active.length===2) {
        const [a,b]=active;
        if (a.meta.record!==b.meta.record) throw Error('The public census changed. Reload the page.');
        if (a.meta.date!==b.meta.date || a.meta.hosts.some((name,i)=>name!==b.meta.hosts[i])) {
          // An hourly refresh landed between two requests. Fetch the older layer again.
          ready.delete((a.meta.date<b.meta.date?a:b).meta.sample);
          active=[];
          return sync();
        }
        const words=new Uint32Array(a.u.length+b.u.length);
        words.set(a.u);words.set(b.u,a.u.length);
        data=indexRecords(a.meta,words);
      }
      if (state) state.all.forEach(setCounts);
      if (data) {
        palette=new Uint8Array(Math.ceil(data.hosts.size/256)*1024);
        if (!paint) paint=software(canvas.getContext('2d'));
        $('snapshot').textContent='Public MOCAdb snapshot · '+new Date(data.meta.census||data.meta.date).toLocaleString();
      } else canvas.width=canvas.width;
    }
    if (state) changed();
    else if (preview) {
      uncolored=data?data.meta.hosts.map((_,packet)=>({packet,rgb:[.60,.89,.91]})):[];
      const status=$('status');
      if (status.textContent.startsWith(french?'Chargement des modèles':'Loading public models') || status.classList.contains('coloring')) {
        status.classList.toggle('coloring',!!data);
        status.textContent=french
          ? data?'Étoiles chargées · Attribution des couleurs…':'Chargement des modèles et des étoiles…'
          : data?'Stars loaded · Loading group colors…':'Loading public models and stars…';
      }
      schedule();
    }
    progress();
  }
  sync();
  function start(scene) {
    $('status').classList.remove('coloring');
    state=scene;uncolored=[];active=[];data=null;
    sync();
    if (!data) canvas.width=canvas.width;
  }
  function rows(g) {
    const points=[],lines=[];
    if(!data) return {points,lines};
    const {u,f}=data;
    for(const j of data.indices[g.packet]) {
      const flags=u[j+1]>>>16, fresh=flags&1;
      if(!layers[fresh]) continue;
      const xyz=[f[j+2],f[j+3],f[j+4]],uvw=[f[j+5],f[j+6],f[j+7]];
      const name=(fresh?'New':census?'Known':'Previous')+' · MoCA '+u[j]+((flags&4)?'':' · inferred distance')+
        (census?' · '+names[flags>>>8]:'');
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
  function draw(F,center,groups,selected,uvw,dpr,adaptive) {
    if (velocity!==uvw || focus!==!!selected) {
      velocity=uvw;focus=!!selected;sync();
    }
    const update=(name,value)=>{if ($(name).textContent!==value) $(name).textContent=value;};
    if (!state) groups=uncolored;
    update('nModels',state?count(groups.length):'…');
    const haveNew=layers[1]&&active.some(p=>['high','new'].includes(p.meta.sample));
    const havePrevious=layers[0]&&active.some(p=>p.meta.sample.startsWith('previous'));
    if (!haveNew) update('nNew',layers[1]?'…':'—');
    if (!havePrevious) update('nPrevious',layers[0]?'…':'—');
    if (!data||!paint) {
      update('sampleNote',layers[0]||layers[1]?(errors.size?'Star data unavailable':'Loading stars…'):'Star layers off');
      if (selected) update('origin',$('sampleNote').textContent);
      return;
    }
    palette.fill(0);
    let prev=0,fresh=0,total=0;
    const j=velocity?2:0;
    for (const g of groups) {
      const h=g.packet;
      prev+=data.stats[h][j];fresh+=data.stats[h][j+1];total+=data.stats[h][1];
      if(g===selected) continue; // the front canvas draws the interactive selection
      const p=h*4;
      for(let k=0;k<3;k++)palette[p+k]=Math.round(g.rgb[k]*255);
      palette[p+3]=selected?68:212;
    }
    const ratio=Math.min(dpr,1.6), width=Math.round(F.w*ratio),height=Math.round(F.h*ratio);
    if(canvas.width!==width || canvas.height!==height){canvas.width=width;canvas.height=height;}
    const extra=Math.min(1, (velocity?18:135)/F.scale);
    const depth = F.near.map(x=>adaptive ? x/(F.scale*.83) : 0);
    paint(data,{...F,center,depth},palette,layers,velocity,ratio,[1.75+extra*1.35,4.3+extra*3.2]);
    if(selected) {
      const [a,b,c,d]=data.stats[selected.packet];
      const parts=[];
      if (havePrevious) parts.push(count(velocity?c:a)+(census?' known':' previous'));
      if (haveNew) parts.push(count(velocity?d:b)+(isHigh()&&!census?' high confidence':' new'));
      if (census && velocity) parts.push('measured RVs');
      update('origin',parts.join(' · '));
    }
    if (havePrevious) update('nPrevious',count(prev));
    if (haveNew) update('nNew',count(fresh));
    update('sampleNote',velocity
      ? (haveNew?count(fresh)+' of '+count(total)+' new with RVs':'Measured RVs only')
      : live?(haveNew?'New classes · v1.0':'Public set 32')
      : census?'Public census · '+data.meta.census.slice(0,10)
      : (haveNew&&isHigh()?'New · public v1.0':'Public · '+data.meta.date.slice(0,10)));
    box.title=(velocity?'Stars with measured RVs':'All candidates')+' in the filtered groups, including those outside the camera.';
  }
  // Apply both filters together so a class change never projects the old
  // known sample against the new selection or starts a redundant download.
  function setConfidence(value) {
    if (!census || !Object.hasOwn(choices,value)) return;
    $('newClass').value=value;
    bookmark('confidence',value);
    if (!live) {
      $('knownClass').value=value;
      bookmark('knownConfidence',value);
    }
    sync();
  }
  return {start,draw,rows,setCounts,setConfidence,models:()=>layers[2],stars:()=>layers[0]||layers[1]};
}
