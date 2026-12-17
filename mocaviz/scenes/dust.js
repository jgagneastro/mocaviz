// Adapted from dust_dr4/xyz/{volume,viewer}.js for the BANYAN orthographic
// frame. Both maps are sampled in heliocentric XYZ parsecs. Bayestar's
// asinh transform is only for indexing its grid. Never warp model positions.
const INNER_PC = 68.61872863769531;
const RADIUS = 1000;
const BAY_MIN = 10 ** 1.8,
  BAY_MAX = 10 ** (1 + 18.875 / 5),
  RELIABLE_MAX = 20385.832930873734;
const BAY_SCALE = 250,
  BAY_WARP = Math.asinh(BAY_MAX / BAY_SCALE);
const PREVIEW = 192,
  FULL = 416;
const presets = { rose: 0.45, amber: 1.25 };
const gain = (s) => (s.palette === 'rose' ? 0.00195 : 0.00165) * (s.opacity / 0.68) ** 1.85;
// Knots are differential A₅₄₀ in mag/kpc and display RGB. Colours encode
// extinction and are not the physical colours of the emitting material.
export const rose = [
  [0, [38, 49, 111]],
  [0.5, [73, 95, 182]],
  [1, [109, 125, 218]],
  [2, [162, 130, 236]],
  [4, [221, 126, 200]],
  [8, [250, 137, 122]],
  [16, [255, 184, 96]],
  [32, [255, 236, 181]],
];
export const amber = [
  [0, [38, 49, 111]],
  [0.5, [74, 102, 177]],
  [1, [131, 136, 221]],
  [2, [211, 139, 207]],
  [4, [251, 142, 124]],
  [8, [255, 191, 102]],
  [16, [255, 245, 201]],
];
const rgb = (a) => 'vec3(' + a.map((n) => (n / 255).toFixed(5)).join(',') + ')';
const palette = (stops) =>
  stops
    .slice(1)
    .map(
      ([d, col], i) =>
        'color=mix(color,' +
        rgb(col) +
        ',clamp((d-' +
        stops[i][0].toFixed(1) +
        ')/' +
        (d - stops[i][0]).toFixed(1) +
        ',0.,1.));',
    )
    .join('\n');
const vertex = `#version 300 es
void main() {
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 outColor;
uniform sampler3D field;
uniform vec3 side,down,nearAxis;
uniform vec2 resolution,viewport,sun;
uniform bool useRose,bayestar;
uniform float scale,cut,gain,stepSize;
uniform float radius,innerPc;
void main(){
 vec2 uv=gl_FragCoord.xy/resolution;
 vec2 plane=(vec2(uv.x,1.-uv.y)*viewport-sun)/scale;
 vec3 offset=side*plane.x+down*plane.y;
 float disc=radius*radius-dot(plane,plane);
 vec3 light=vec3(0.);
 float trans=1.;
 if(disc>0.){
   float h=sqrt(disc);
   float jitter=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
   float t=h-(bayestar?0.:stepSize*jitter);
   for(int i=0;i<1010;i++){
     if(t< -h||trans<.005)break;
     float ds=bayestar?min(h+t,stepSize*(1.+length(offset+t*nearAxis)/210.)):stepSize;
     if(ds<.001)break;
     vec3 p=offset+(bayestar?t-jitter*ds:t)*nearAxis;
     t-=ds;
     if(dot(p,p)<innerPc*innerPc)continue;
     vec3 coord=bayestar?asinh(p/${BAY_SCALE.toFixed(1)})*(.5/${BAY_WARP.toFixed(10)}):p/${(2 * RADIUS).toFixed(1)};
     float encoded=texture(field,.5+coord).r;
     float d=exp(encoded*4.17438727)-1.;
     if(d>cut) {
       vec3 color=${rgb(amber[0][1])};
       if(useRose){${palette(rose)}}else{${palette(amber)}}
       float v=d-cut;
       if(useRose)v/=1.+.055*v;
       float a=1.-exp(-gain*ds*v);
       light+=color*(trans*a);
       trans*=1.-a;
     }
   }
 }
 // Premultiplied over the existing sky: base*(.13+.87*trans)+light*1.18.
 outColor=vec4(light*1.18,.87*(1.-trans));
}`;

function hardware(canvas, gl) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    gl.attachShader(program, sh);
    gl.deleteShader(sh);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const target = gl.TEXTURE_3D;
  gl.bindTexture(target, gl.createTexture());
  for (const param of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(target, param, gl.LINEAR);
  for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
    gl.texParameteri(target, param, gl.CLAMP_TO_EDGE);
  const U = (name) => gl.getUniformLocation(program, name);
  gl.uniform1i(U('field'), 0);
  let uploaded;
  return (f, state, volume, active, rotating) => {
    const { n, vox } = volume;
    if (uploaded !== volume) {
      gl.texImage3D(target, 0, gl.R8, n, n, n, 0, gl.RED, gl.UNSIGNED_BYTE, vox);
      if (gl.getError() !== gl.NO_ERROR) throw Error('Dust texture allocation failed');
      uploaded = volume;
    }
    // Bayestar integrates many more distant samples. Limit work during
    // navigation, especially at high zoom where a voxel spans many pixels.
    const pixels = state.bay
      ? rotating
        ? 240000
        : active
          ? 110000
          : 780000
      : rotating
        ? 760000
        : active
          ? 375000
          : 2450000;
    const ratio = Math.min(
      devicePixelRatio || 1,
      rotating ? 1 : active ? 0.8 : 1.75,
      Math.sqrt(pixels / (f.w * f.h)),
    );
    const w = Math.max(1, Math.round(f.w * ratio)),
      h = Math.max(1, Math.round(f.h * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U('resolution'), w, h);
    gl.uniform2f(U('viewport'), f.w, f.h);
    gl.uniform2f(U('sun'), f.cx, f.cy);
    gl.uniform1f(U('scale'), f.px);
    gl.uniform3fv(U('side'), f.right);
    gl.uniform3fv(U('down'), f.down);
    gl.uniform3fv(U('nearAxis'), f.near);
    gl.uniform1i(U('useRose'), +(state.palette === 'rose'));
    gl.uniform1f(U('cut'), state.cut);
    gl.uniform1f(U('gain'), gain(state));
    gl.uniform1i(U('bayestar'), +state.bay);
    gl.uniform1f(U('radius'), state.radius);
    gl.uniform1f(U('innerPc'), state.bay ? BAY_MIN : INNER_PC);
    gl.uniform1f(
      U('stepSize'),
      state.bay ? (rotating ? 5 : active ? 8 : 3) : rotating ? 6 : active ? 10 : 3,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

// The dust viewer's Canvas fallback uses nearest cells and a table for the
// 256 stored log-density codes. Keep attenuation and emitted colour separate
// to retain bright channels that would clip in a straight-alpha bitmap.
export function transfer(state, step) {
  const stops = state.palette === 'rose' ? rose : amber;
  const rgb = new Float32Array(1024);
  for (let i = 0; i < 256; i++) {
    const d = Math.exp((i / 255) * Math.log(65)) - 1;
    let j = 1;
    while (j < stops.length - 1 && d > stops[j][0]) j++;
    const [a, x] = stops[j - 1],
      [b, y] = stops[j],
      u = Math.min(1, (d - a) / (b - a));
    for (let k = 0; k < 3; k++) rgb[i * 4 + k] = 1.18 * (x[k] * (1 - u) + y[k] * u);
    const v = Math.max(0, Math.fround(d) - state.cut);
    rgb[i * 4 + 3] =
      1 - Math.exp((-gain(state) * step * v) / (state.palette === 'rose' ? 1 + 0.055 * v : 1));
  }
  return rgb;
}

export function dustFrame(F) {
  const [cx, cy] = F.project([0, 0, 0]);
  const { w, h, px, right, down, near } = F;
  return { w, h, px, cx, cy, right, down, near };
}

// Each Bayestar cell spans at least 7 pc. Tabulate integer parsecs, then
// resolve the only possible boundary within that parsec using its exact
// physical position. This avoids three asinh calls per ray step on the CPU.
const grids = new Map();
export function bayestarGrid(n) {
  if (grids.has(n)) return grids.get(n);
  const max = Math.ceil(BAY_MAX);
  const indices = new Uint16Array(2 * max + 1);
  const next = new Float64Array(n);
  for (let i = 0; i < n - 1; i++) next[i] = BAY_SCALE * Math.sinh(((2 * (i + 1)) / n - 1) * BAY_WARP);
  next[n - 1] = Infinity;
  let j = 0;
  for (let i = -max; i <= max; i++) {
    if (i >= next[j]) j++;
    indices[i + max] = j;
  }
  const cell = (v) => {
    const k = indices[max + Math.floor(v)];
    return v >= next[k] ? k + 1 : k;
  };
  grids.set(n, cell);
  return cell;
}

export function integrate(f, state, { n, vox }, active, w, h, shade, light) {
  const { bay = false, radius = RADIUS } = state;
  const inner = bay ? BAY_MIN : INNER_PC;
  const step = bay ? (active ? 11 : 4) : active ? 16 : 5;
  const rgb = transfer(state, step);
  const { cx, cy, px, right, down, near } = f;
  const sx = f.w / w / px,
    sy = f.h / h / px,
    s = bay ? 1 : n / (2 * RADIUS);
  const start = bay ? 0 : n / 2;
  const cell = bay ? bayestarGrid(n) : (v) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  const dx = near[0] * s,
    dy = near[1] * s,
    dz = near[2] * s;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) * sy - cy / px;
    if (Math.abs(v) >= radius) continue;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) * sx - cx / px;
      const r2 = u * u + v * v;
      if (r2 >= radius * radius) continue;
      const bound = Math.sqrt(radius * radius - r2);
      const ox = start + s * (right[0] * u + down[0] * v),
        oy = start + s * (right[1] * u + down[1] * v),
        oz = start + s * (right[2] * u + down[2] * v);
      let T = 1,
        R = 0,
        G = 0,
        B = 0;
      for (let z = bound; z > -bound && T > 0.006; ) {
        const ds = bay ? Math.min(z + bound, step * (1 + Math.sqrt(r2 + z * z) / 210)) : step;
        if (ds < 0.001) break;
        const t = z - 0.45 * ds;
        z -= ds;
        if (r2 + t * t < inner * inner) continue;
        const i = cell(ox + t * dx),
          j = cell(oy + t * dy),
          k = cell(oz + t * dz);
        const c = vox[(k * n + j) * n + i] * 4;
        const a = rgb[c + 3];
        if (!a) continue;
        const m = (bay ? 1 - (1 - a) ** (ds / step) : a) * T;
        R += m * rgb[c];
        G += m * rgb[c + 1];
        B += m * rgb[c + 2];
        T -= m;
      }
      const idx = 4 * (y * w + x);
      shade[idx + 3] = 255 * 0.87 * (1 - T);
      light[idx] = R;
      light[idx + 1] = G;
      light[idx + 2] = B;
      light[idx + 3] = 255;
    }
  }
}

function canvasRenderer(layer) {
  const shade = document.createElement('canvas'),
    light = document.createElement('canvas');
  layer.replaceChildren(shade, light);
  light.style.mixBlendMode = 'plus-lighter';
  const a = shade.getContext('2d'),
    b = light.getContext('2d');
  return (f, state, volume, active) => {
    // At Fit all the sphere occupies only a tiny part of the viewport.
    const covered = Math.min(f.w, 2 * f.px * state.radius) * Math.min(f.h, 2 * f.px * state.radius);
    const ratio = Math.min(
      1,
      Math.sqrt((active ? 43000 : 600000) / (f.w * f.h)),
      Math.sqrt((state.bay ? (active ? 6800 : 74000) : active ? 28000 : 190000) / covered),
    );
    const w = Math.max(1, Math.round(f.w * ratio)),
      h = Math.max(1, Math.round(f.h * ratio));
    if (shade.width !== w || shade.height !== h) {
      shade.width = light.width = w;
      shade.height = light.height = h;
    }
    const dim = a.createImageData(w, h),
      glow = b.createImageData(w, h);
    integrate(f, state, volume, active, w, h, dim.data, glow.data);
    a.putImageData(dim, 0, 0);
    b.putImageData(glow, 0, 0);
  };
}

const $ = (id) => document.getElementById(id);
function legend(name) {
  const values = (name === 'rose' ? rose : amber).slice(1);
  // One doubling per tick, interpolating linearly in extinction within it.
  const gradient = values.flatMap(([, x], i) => {
    if (i === values.length - 1) return ['rgb(' + x.join(',') + ') 100%'];
    const y = values[i + 1][1];
    return [0, 0.25, 0.5, 0.75].map(
      (t) =>
        'rgb(' +
        x.map((v, k) => Math.round(v + (y[k] - v) * (2 ** t - 1))).join(',') +
        ') ' +
        (100 * (i + t)) / (values.length - 1) +
        '%',
    );
  });
  $('dustRamp').style.background = 'linear-gradient(90deg,' + gradient.join(',') + ')';
  $('dustTicks').replaceChildren(
    ...values.map(([d], i) => {
      const span = document.createElement('span');
      span.textContent = d + (i === values.length - 1 ? '+' : '');
      return span;
    }),
  );
}

export async function readCube(name, expected, signal) {
  const response = await fetch('/published-dust/' + name.replace(/^bayestar-(deep|model)-/,'bayestar/$1/').replace(/^edenhofer-/,'edenhofer/') + '.bin', { signal });
  if (!response.ok) throw Error('Missing dust cube');
  // Some static hosts apply Content-Encoding to precompressed assets.
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== expected && bytes[0] === 31 && bytes[1] === 139) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  if (bytes.length !== expected) throw Error('Unexpected dust cube size');
  return bytes;
}

export function dustLayer({ params, software, schedule, bookmark }) {
  const layer = $('dustLayer'),
    source = $('dust'),
    controls = $('dustControls'),
    status = $('dustStatus'),
    retry = $('dustRetry');
  const choice = $('dustPalette'),
    cut = $('dustCut'),
    opacity = $('dustOpacity');
  const coverage = $('dustCoverage'),
    radius = $('dustRadius');
  const state = {};
  const map = params.get('dust');
  source.value =
    map === 'bayestar19' || map === 'bayestar'
      ? 'bayestar19'
      : map === 'edenhofer'
        ? 'edenhofer'
        : 'off';
  choice.value = params.get('dustPalette') === 'amber' ? 'amber' : 'rose';
  coverage.value = params.get('dustCoverage') === 'reliable' ? 'reliable' : 'full';
  opacity.value = params.get('dustOpacity') ?? 68;
  let volume,
    request,
    failed = false,
    render,
    lastKey,
    lastCamera,
    timer,
    adjusting = false;
  let prefix;
  const on = () => source.value !== 'off';
  const preset = () => (state.bay && coverage.value === 'full' ? 0 : presets[choice.value]);

  function changeSource(first = false) {
    const bay = source.value === 'bayestar19',
      full = coverage.value === 'full';
    const slot = bay ? (full ? 'bayestar-model' : 'bayestar-deep') : 'edenhofer';
    if (on() && slot !== prefix) {
      // Do not show any pixels or accept late slabs from the previous survey.
      request?.abort();
      request = null;
      volume = null;
      lastKey = null;
      layer.hidden = true;
      prefix = slot;
    }
    const wasPreset = +cut.value === state.defaultCut;
    if (on()) state.bay = bay;
    const limit = full ? BAY_MAX : RELIABLE_MAX;
    const radii = [1000, 1250, 2000, 3000, 5000, 8000, 10000, ...(full ? [30000] : []), limit];
    const requested = first ? +params.get('dustRadius') : +radius.value;
    radius.replaceChildren(
      ...radii.map((pc) => new Option(Number((pc / 1000).toFixed(2)) + ' kpc', pc)),
    );
    radius.value = radii.includes(requested) ? requested : Math.min(30000, limit);
    $('bayestarControls').hidden = !bay;
    $('bayestarCredit').hidden = !bay;
    $('edenhoferCredit').hidden = bay;
    $('dustUnits').textContent = bay ? 'Differential Aᵥ' : 'Differential A₅₄₀';
    $('dustNote').textContent = full
      ? 'Includes estimates beyond reliable distances.'
      : 'Only converged sightlines within their reliable distance range.';
    state.defaultCut = preset();
    if (first) cut.value = params.get('dustCut') ?? state.defaultCut;
    else if (wasPreset) cut.value = state.defaultCut;
    failed = false;
    update(!first);
  }
  function update(save = true) {
    controls.hidden = !on();
    if (choice.value !== state.palette) {
      if (+cut.value === state.defaultCut) cut.value = preset();
      state.defaultCut = preset();
      legend(choice.value);
    }
    state.palette = choice.value;
    state.cut = +cut.value;
    state.opacity = +opacity.value / 100;
    state.radius = state.bay ? +radius.value : RADIUS;
    $('dustCutValue').textContent = cut.value + ' mag/kpc';
    $('dustOpacityValue').textContent = opacity.value + '%';
    if (save) {
      bookmark('dust', on() ? source.value : null);
      bookmark('dustCoverage', on() && state.bay && coverage.value === 'reliable' ? 'reliable' : null);
      bookmark('dustRadius', on() && state.bay ? radius.value : null);
      bookmark('dustPalette', on() && state.palette !== 'rose' ? state.palette : null);
      bookmark('dustCut', on() && state.cut !== state.defaultCut ? cut.value : null);
      bookmark('dustOpacity', on() && state.opacity !== 0.68 ? opacity.value : null);
      schedule();
    }
  }
  function refineSoon() {
    clearTimeout(timer);
    adjusting = true;
    timer = setTimeout(() => {
      adjusting = false;
      schedule();
    }, 150);
  }
  changeSource(true);
  source.oninput = coverage.oninput = () => {
    changeSource();
    if (on()) {
      // Reveal the added controls on smaller screens, keeping the selector visible.
      const panel = controls.parentElement;
      const rect = panel.getBoundingClientRect();
      const extra = controls.getBoundingClientRect().bottom - rect.bottom + 12;
      panel.scrollTop += Math.max(
        0,
        Math.min(extra, source.getBoundingClientRect().top - rect.top - 8),
      );
    }
  };
  choice.oninput = radius.oninput = () => update();
  cut.oninput = opacity.oninput = () => {
    refineSoon();
    update();
  };
  retry.onclick = () => {
    failed = false;
    schedule();
  };
  async function load() {
    const controller = (request = new AbortController());
    const { signal } = controller;
    try {
      if (!volume) {
        const vox = await readCube(prefix + '-cells', PREVIEW ** 3, signal);
        if (signal.aborted) return;
        volume = { vox, n: PREVIEW };
        schedule();
      }
      const vox = new Uint8Array(FULL ** 3);
      const length = vox.length / 4;
      await Promise.all(
        ['volume', 'volume1', 'volume2', 'volume3'].map(async (name, i) => {
          vox.set(await readCube(prefix + '-' + name, length, signal), i * length);
        }),
      );
      if (!signal.aborted) volume = { vox, n: FULL };
    } catch {
      if (!signal.aborted) {
        failed = true;
        controller.abort();
      }
    } finally {
      if (request === controller) {
        request = null;
        schedule();
      }
    }
  }

  function painter() {
    if (!software) {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        depth: false,
        antialias: false,
        preserveDrawingBuffer: true,
      });
      if (gl) {
        layer.replaceChildren(canvas);
        canvas.addEventListener('webglcontextlost', () => {
          software = true;
          render = null;
          lastKey = null;
          schedule();
        });
        return hardware(canvas, gl);
      }
    }
    software = true;
    return canvasRenderer(layer);
  }

  function draw(F, { time, uvw, moving, rotating }) {
    if (!on() || time || uvw || !state.opacity) {
      layer.hidden = true;
      request?.abort();
      request = null;
      if (!on()) return;
      $('dustSettings').hidden = time || uvw;
      retry.hidden = true;
      const message = time
        ? 'Exit Time to show present-day dust.'
        : uvw
          ? 'Switch to XYZ to show dust.'
          : 'Dust opacity is zero.';
      if (status.textContent !== message) status.textContent = message;
      return;
    }
    if (!request && !failed && volume?.n !== FULL) load();
    $('dustSettings').hidden = false;
    retry.hidden = !failed;
    if (!volume) {
      status.textContent = failed ? 'Dust map unavailable' : 'Loading dust map…';
      return;
    }
    const f = dustFrame(F);
    const camera = [f.w, f.h, f.cx, f.cy, f.px, ...f.right, ...f.near, devicePixelRatio].join('/');
    if (lastCamera && lastCamera !== camera && !rotating) refineSoon();
    lastCamera = camera;
    const active = moving || rotating || adjusting;
    const key = [
      camera,
      prefix,
      state.radius,
      volume.n,
      state.palette,
      state.cut,
      state.opacity,
      active,
      rotating,
    ].join('/');
    if (lastKey !== key) {
      try {
        render ??= painter();
        render(f, state, volume, active, rotating && !moving);
      } catch {
        // Limited 3D texture support must not break the model or its controls.
        software = true;
        render = canvasRenderer(layer);
        render(f, state, volume, active);
      }
      lastKey = key;
    }
    const message = failed
      ? 'Preview only · detail unavailable'
      : volume.n === PREVIEW
        ? '192³ preview · loading detail…'
        : 'Present day · 416³ · ' + (software ? 'Canvas' : 'WebGL');
    if (status.textContent !== message) status.textContent = message;
    layer.hidden = false;
  }
  return { draw };
}
