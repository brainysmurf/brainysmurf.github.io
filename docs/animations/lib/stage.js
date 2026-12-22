// Shared plumbing for the 3D animations: renderer, post, theme, resize, pausing.
//
//   ?theme=dark|light   palette, set by the page that embeds the iframe
//   ?t=12               jump to second 12 and freeze (used to capture stills)
//
// Each page sets its still as the body background, so a browser without WebGL,
// or a reader who prefers reduced motion, sees that instead.
import * as T from './three.bundle.js';
export { T };

const params = new URLSearchParams(window.location.search);
export const isLight = params.get('theme') === 'light';
export const freezeAt = params.has('t') ? parseFloat(params.get('t')) : null;

export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const easeInOut = x => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;

// Seeded, so stills are repeatable.
export function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function canvasTexture(w, h, draw, { srgb = true, repeat } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new T.CanvasTexture(c);
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  if (repeat) { tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.repeat.set(repeat[0], repeat[1]); }
  tex.anisotropy = 8;
  return tex;
}

// 3D value noise, 0..1
function hash3(x, y, z) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let u = x - xi, v = y - yi, w = z - zi;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const a = hash3(xi, yi, zi), b = hash3(xi, yi + 1, zi), c = hash3(xi, yi, zi + 1), d = hash3(xi, yi + 1, zi + 1);
  const p = a + (hash3(xi + 1, yi, zi) - a) * u, q = b + (hash3(xi + 1, yi + 1, zi) - b) * u;
  const r = c + (hash3(xi + 1, yi, zi + 1) - c) * u, s = d + (hash3(xi + 1, yi + 1, zi + 1) - d) * u;
  const m = p + (q - p) * v, n = r + (s - r) * v;
  return m + (n - m) * w;
}
export function fbm(x, y, z, oct = 4) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) { s += a * noise3(x, y, z); n += a; a *= 0.5; x *= 2.03; y *= 2.03; z *= 2.03; }
  return s / n;
}

// ── Signed distance shapes, blended and baked to one smooth mesh ────────────
export const sdf = {
  ellipsoid: (c, r) => (x, y, z) => {
    const a = (x - c[0]) / r[0], b = (y - c[1]) / r[1], d = (z - c[2]) / r[2];
    const k0 = Math.hypot(a, b, d), k1 = Math.hypot(a / r[0], b / r[1], d / r[2]);
    return k1 < 1e-9 ? -Math.min(...r) : k0 * (k0 - 1) / k1;
  },
  // capsule whose radius runs from ra to rb
  limb: (a, b, ra, rb) => {
    const d = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], l2 = d[0]*d[0]+d[1]*d[1]+d[2]*d[2];
    return (x, y, z) => {
      const h = clamp(((x-a[0])*d[0] + (y-a[1])*d[1] + (z-a[2])*d[2]) / l2);
      return Math.hypot(x-a[0]-d[0]*h, y-a[1]-d[1]*h, z-a[2]-d[2]*h) - lerp(ra, rb, h);
    };
  },
  blend: (k, ...fs) => (x, y, z) => {
    let d = fs[0](x, y, z);
    for (let i = 1; i < fs.length; i++) {
      const e = fs[i](x, y, z), h = clamp(0.5 + 0.5 * (e - d) / k);
      d = lerp(e, d, h) - k * h * (1 - h);
    }
    return d;
  },
};

// Surface nets over a box; returns an indexed geometry with gradient normals.
export function bakeSdf(f, min, max, cell) {
  const n = [0,1,2].map(i => Math.ceil((max[i] - min[i]) / cell) + 1);
  const [nx, ny, nz] = n, at = (i, j, k) => i + nx * (j + ny * k);
  const v = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    v[at(i,j,k)] = f(min[0] + i*cell, min[1] + j*cell, min[2] + k*cell);
  const id = new Int32Array(v.length).fill(-1), pos = [], nor = [], idx = [];
  for (let k = 0; k < nz-1; k++) for (let j = 0; j < ny-1; j++) for (let i = 0; i < nx-1; i++) {
    let sx = 0, sy = 0, sz = 0, c = 0;
    for (let e = 0; e < 12; e++) {
      const ax = e >> 2, p = e & 1, q = (e >> 1) & 1;
      const o = [0,0,0]; o[(ax+1)%3] = p; o[(ax+2)%3] = q;
      const a = v[at(i+o[0], j+o[1], k+o[2])];
      const o2 = o.slice(); o2[ax] = 1;
      const b = v[at(i+o2[0], j+o2[1], k+o2[2])];
      if ((a < 0) !== (b < 0)) { const t = a / (a - b); o[ax] = t; sx += o[0]; sy += o[1]; sz += o[2]; c++; }
    }
    if (!c) continue;
    const x = min[0] + (i + sx/c)*cell, y = min[1] + (j + sy/c)*cell, z = min[2] + (k + sz/c)*cell;
    const h = cell * 0.5;
    const g = [f(x+h,y,z)-f(x-h,y,z), f(x,y+h,z)-f(x,y-h,z), f(x,y,z+h)-f(x,y,z-h)];
    const l = Math.hypot(...g) || 1;
    id[at(i,j,k)] = pos.length / 3; pos.push(x,y,z); nor.push(g[0]/l, g[1]/l, g[2]/l);
  }
  const step = [1, nx, nx*ny];
  for (let k = 1; k < nz-1; k++) for (let j = 1; j < ny-1; j++) for (let i = 1; i < nx-1; i++) {
    const o = at(i,j,k);
    for (let ax = 0; ax < 3; ax++) {
      const a = v[o] < 0, b = v[o + step[ax]] < 0;
      if (a === b) continue;
      const u = step[(ax+1)%3], w = step[(ax+2)%3];
      const q = [id[o-u-w], id[o-w], id[o], id[o-u]];
      if (a) idx.push(q[0],q[1],q[2], q[0],q[2],q[3]); else idx.push(q[0],q[2],q[1], q[0],q[3],q[2]);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
  geo.setIndex(idx);
  return geo;
}

// ── Shapes computed ahead of time ───────────────────────────────────────────
// Sculpting takes most of a second, so a scene can ship the results as
// baked/<name>.bin. geo() and bytes() return the stored copy, or compute it if
// the file is missing. After changing a baked shape, open the page with ?bake
// and replace the file with the one it downloads.
// (Stored as differences from the previous vertex or quad, which compress far better.)
const delta = (a, n) => { for (let i = a.length - 1; i >= n; i--) a[i] -= a[i - n]; return a; };
const undelta = (a, n) => { for (let i = n; i < a.length; i++) a[i] += a[i - n]; return a; };
export async function loadBaked(name) {
  const baking = params.has('bake'), out = [], store = {};
  if (!baking) try {
    const res = await fetch('baked/' + name + '.bin', { signal: AbortSignal.timeout(700) });
    if (!res.ok) throw new Error(res.status);
    const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const len = new Uint32Array(buf, 0, 1)[0];
    for (const e of JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len)))) store[e.key] = { e, at: k => buf.slice(e.parts[k][0], e.parts[k][0] + e.parts[k][1]) };
  } catch (e) { /* missing, or slower to fetch than to compute */ }
  return {
    geo(key, make) {
      const s = store[key];
      if (!s) {
        const g = make();
        if (baking) {
          const p = g.attributes.position.array, k = Math.max(...Array.from(p, Math.abs)) / 32767;
          out.push({ key, scale: k, parts: [delta(Int16Array.from(p, v => Math.round(v / k)), 3), Int8Array.from(g.attributes.normal.array, v => Math.round(v * 127)), delta(Int32Array.from(g.index.array), 6)] });
        }
        return g;
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(Float32Array.from(undelta(new Int16Array(s.at(0)), 3), v => v * s.e.scale), 3));
      g.setAttribute('normal', new T.BufferAttribute(new Int8Array(s.at(1)), 3, true));
      g.setIndex(new T.BufferAttribute(new Uint32Array(undelta(new Int32Array(s.at(2)), 6).buffer), 1));
      return g;
    },
    bytes(key, make) {
      if (store[key]) return new Uint8Array(store[key].at(0));
      const d = make(); if (baking) out.push({ key, parts: [d] }); return d;
    },
    async save() {
      if (!baking) return;
      let head = '', off = 0;
      for (let pass = 0; pass < 4; pass++) {          // offsets depend on the header's own length
        off = 4 + head.length;
        head = JSON.stringify(out.map(o => ({ key: o.key, scale: o.scale, parts: o.parts.map(p => { off = Math.ceil(off / 4) * 4; const r = [off, p.byteLength]; off += p.byteLength; return r; }) })));
        head = head.padEnd(Math.ceil(head.length / 64) * 64);
      }
      const buf = new Uint8Array(off); new Uint32Array(buf.buffer, 0, 1)[0] = head.length; buf.set(new TextEncoder().encode(head), 4);
      JSON.parse(head).forEach((e, i) => e.parts.forEach((r, k) => { const p = out[i].parts[k]; buf.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), r[0]); }));
      const blob = await new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const a = document.createElement('a'); a.href = window.__baked = URL.createObjectURL(blob); a.download = name + '.bin'; a.click();
    }
  };
}

// ── Stage ───────────────────────────────────────────────────────────────────
// build(stage) returns update(t, dt). Returns false if the still should stand.
export function createStage({ fov = 35, exposure = 1, bloom, dof, env = 0.4 }, build) {
  const still = freezeAt === null && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still) return false;

  let renderer;
  try { renderer = new T.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }); }
  catch (e) { return false; }

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = exposure;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(fov, 680 / 420, 0.1, 60);
  const pm = new T.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new T.RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = env;
  pm.dispose();

  const target = new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType, samples: 4 });
  const composer = new T.EffectComposer(renderer, target);
  composer.addPass(new T.RenderPass(scene, camera));
  const dofPass = dof && new T.BokehPass(scene, camera, dof);
  if (dofPass) composer.addPass(dofPass);
  const bloomPass = bloom && new T.UnrealBloomPass(new T.Vector2(340, 210), bloom.strength, bloom.radius, bloom.threshold);
  if (bloomPass) composer.addPass(bloomPass);
  composer.addPass(new T.OutputPass());

  const update = build({ scene, camera, renderer, composer, dofPass, bloomPass });

  let ratio = Math.min(window.devicePixelRatio || 1, 2);
  function resize() {
    const w = window.innerWidth || 680, h = window.innerHeight || 420;
    renderer.setPixelRatio(ratio); renderer.setSize(w, h);
    composer.setPixelRatio(ratio); composer.setSize(w, h);
    if (dofPass) dofPass.uniforms.aspect.value = w / h;
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  if (freezeAt !== null) {
    let t = 0;
    while (t < freezeAt) { update(t, 1/30); t += 1/30; }
    composer.render();
    document.body.appendChild(renderer.domElement);
    window.__frozen = true;
    return true;
  }

  // Run only while on screen, and drop resolution if the machine can't keep up.
  // A page that keeps the iframe around can pause it: set data-paused, then post 'stage:sync'.
  const held = () => { try { return !!window.frameElement && window.frameElement.dataset.paused === '1'; } catch (e) { return false; } };
  let t = 0, last = 0, raf = 0, visible = true, slow = 0, frames = 0, shown = false;
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    const gap = last ? (ts - last) / 1000 : 1/60;
    last = ts;
    const dt = Math.min(gap, 0.05);
    t += dt;
    update(t, dt);
    composer.render();
    if (!shown) { document.body.appendChild(renderer.domElement); shown = true; }
    if (++frames > 20) {
      slow = lerp(slow, gap, 0.05);
      if (slow > 0.03 && ratio > 0.75) { ratio = Math.max(0.75, ratio * 0.75); slow = 0; frames = 0; resize(); }
    }
    window.__fps = { slow, ratio, t };
  }
  function sync() {
    const run = visible && !document.hidden && !held();
    if (run && !raf) { last = 0; raf = requestAnimationFrame(frame); }
    if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('message', e => { if (e.origin === location.origin && e.data === 'stage:sync') sync(); });
  new IntersectionObserver(e => { visible = e[e.length-1].isIntersecting; sync(); }).observe(document.documentElement);
  sync();
  return true;
}
