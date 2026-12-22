// Materials and small builders shared by the 3D scenes.
import { T, clamp, noise3, fbm, canvasTexture } from './stage.js';

export const std = (color, o = {}) => new T.MeshStandardMaterial({ color, roughness: 0.6, ...o });
export const rbox = (w, h, d, r = 0.01) => new T.RoundedBoxGeometry(w, h, d, 4, r);
export const lathe = (pts, seg = 48) => new T.LatheGeometry(pts.map(p => new T.Vector2(p[0], p[1])), seg);

export const adder = scene => (geo, mat, x = 0, y = 0, z = 0, parent = scene, shadow = true) => {
  const m = new T.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = shadow;
  parent.add(m);
  return m;
};

export function wood(base, planks, repeat) {
  const s = new T.Color(base).convertLinearToSRGB();
  const tex = canvasTexture(1024, 512, (g, w, h) => {
    const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const pl = Math.floor(y / h * planks), tone = 0.86 + 0.24 * noise3(pl * 7.7, 3.1, 0.5);
      for (let x = 0; x < w; x++) {
        const u = x / w * 5 + pl * 13.7, v = y / h * 14;
        const ring = 0.5 + 0.5 * Math.sin((v * 1.1 + fbm(u * 0.7, v * 1.5, pl, 3) * 7) * 3.1);
        let k = tone * (0.80 + 0.17 * ring + 0.16 * noise3(u * 5, y * 0.8, 9));
        if (planks > 1 && (y % (h / planks)) < 2) k *= 0.45;
        const o = (y * w + x) * 4;
        img.data[o] = 255 * clamp(s.r * k); img.data[o+1] = 255 * clamp(s.g * k);
        img.data[o+2] = 255 * clamp(s.b * k); img.data[o+3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }, { repeat });
  tex.wrapS = tex.wrapT = T.MirroredRepeatWrapping;   // no seam where it tiles
  return tex;
}

// Grey noise, for bump maps
export const grain = (repeat, scale = 9, low = 110, range = 90) => canvasTexture(256, 256, (g, w, h) => {
  const img = g.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = low + range * fbm((i % w) / scale, (i / w | 0) / scale, 1, 3);
    img.data[i*4] = img.data[i*4+1] = img.data[i*4+2] = v; img.data[i*4+3] = 255;
  }
  g.putImageData(img, 0, 0);
}, { srgb: false, repeat });

export const puff = () => canvasTexture(64, 64, g => {
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,.5)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
});

// A canvas that is redrawn while the scene runs
export function liveCanvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 8;
  return { g: c.getContext('2d'), tex, w, h };
}

export function keyLight(scene, color, intensity, pos, size, map = 2048) {
  const l = new T.DirectionalLight(color, intensity);
  l.position.set(...pos); l.castShadow = true;
  l.shadow.mapSize.set(map, map);
  Object.assign(l.shadow.camera, { left:-size, right:size, top:size, bottom:-size, near:0.1, far:30 });
  l.shadow.bias = -0.0004; l.shadow.normalBias = 0.01 * size / 2; l.shadow.radius = 5;
  scene.add(l, l.target);
  return l;
}
