import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

/* ============================================================
   Robbers: проба зала. Порядок файла:
   1 настройки   2 рендер   3 загрузка   4 материалы   5 звук
   6 люди        7 витрины  8 оружие     9 игрок      10 прицел
   11 интерфейс  12 цикл
   ============================================================ */
const $ = id => document.getElementById(id), V3 = THREE.Vector3, Q4 = THREE.Quaternion;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t, sat = t => clamp(t, 0, 1);
const ease = t => (t = sat(t)) * t * (3 - 2 * t), damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt)), rnd = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const pick = a => a[Math.random() * a.length | 0];

/* ---------- 1 настройки ---------- */
const isTouch = matchMedia('(pointer:coarse)').matches && !matchMedia('(any-pointer:fine)').matches;
const cfg = { ctl: isTouch ? 'phone' : 'pc', sen: 1, q: isTouch ? 'mid' : 'high', vol: .8, main: 'm4', way: 'front' };
try { Object.assign(cfg, JSON.parse(localStorage.getItem('robbers.cfg') || '{}')); } catch (e) { }
const saveCfg = () => { try { localStorage.setItem('robbers.cfg', JSON.stringify(cfg)); } catch (e) { } };
const QUAL = { low: [.75, 0, 0], mid: [1.25, 4, 1], high: [2, 4, 1] };

/* ---------- 2 рендер ---------- */
const canvas = $('c');
const R = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!window.__test });
R.autoClear = false; R.toneMapping = THREE.NoToneMapping; R.outputColorSpace = THREE.LinearSRGBColorSpace;
const cam = new THREE.PerspectiveCamera(62, 1, .05, 60); cam.rotation.order = 'YXZ';
const vcam = new THREE.PerspectiveCamera(50, 1, .01, 5);
const sRoom = new THREE.Scene(), sLive = new THREE.Scene(), sGlass = new THREE.Scene(), sView = new THREE.Scene();
let rtMain, rtB = [];
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qs = new THREE.Scene(), qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); qs.add(quad); quad.frustumCulled = false;
const vs = 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}';
const mk = (fs, un) => new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: 'varying vec2 u;' + fs, uniforms: un, depthTest: false, depthWrite: false });
const mDown = mk(`uniform sampler2D t;uniform vec2 p;uniform float first;void main(){vec3 c=texture2D(t,u+p*vec2(-.5,-.5)).rgb+texture2D(t,u+p*vec2(.5,-.5)).rgb+texture2D(t,u+p*vec2(-.5,.5)).rgb+texture2D(t,u+p*vec2(.5,.5)).rgb;c*=.25;
 if(first>.5){float l=max(c.r,max(c.g,c.b));c*=smoothstep(.9,2.2,l);c=min(c,vec3(9.));}gl_FragColor=vec4(c,1.);}`, { t: { value: null }, p: { value: new THREE.Vector2() }, first: { value: 0 } });
const mUp = mk(`uniform sampler2D t;uniform vec2 p;void main(){vec3 c=vec3(0.);for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){float w=(x==0?2.:1.)*(y==0?2.:1.);c+=w*texture2D(t,u+p*vec2(float(x),float(y))).rgb;}gl_FragColor=vec4(c/16.,1.);}`, { t: { value: null }, p: { value: new THREE.Vector2() } });
mUp.blending = THREE.AdditiveBlending; mUp.transparent = true;
const mOut = mk(`uniform sampler2D t,b;uniform float time,hurt,exp,bl,dead;
 vec3 aces(vec3 x){x*=.82;return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
 float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+time)*43758.5453);}
 void main(){vec3 c=texture2D(t,u).rgb+texture2D(b,u).rgb*.16*bl;vec2 d=u-.5;c*=exp;
 c*=mix(1.,smoothstep(1.05,.28,length(d*vec2(1.15,1.))),.55);
 c=aces(c);float l=dot(c,vec3(.2126,.7152,.0722));c=mix(vec3(l),c,1.06-.75*max(hurt,dead));
 c=mix(c,c*vec3(1.03,1.,.95),smoothstep(.3,.9,l));c=mix(c,c*vec3(.94,.99,1.06),1.-smoothstep(0.,.35,l));
 c=pow(max(c,0.),vec3(1./2.2));c+=(h(gl_FragCoord.xy)-.5)*.022;gl_FragColor=vec4(c,1.);}`,
  { t: { value: null }, b: { value: null }, time: { value: 0 }, hurt: { value: 0 }, dead: { value: 0 }, exp: { value: 1.4 }, bl: { value: 1 } });
let W = 0, H = 0, S = 1;
function resize() {
  const q = QUAL[cfg.q]; W = innerWidth; H = innerHeight; S = Math.min(devicePixelRatio || 1, q[0]); if (cfg.q === 'low') S = Math.min(S, .75);
  const w = Math.max(2, W * S | 0), h = Math.max(2, H * S | 0); R.setPixelRatio(1); R.setSize(w, h, false);
  cam.aspect = vcam.aspect = W / H; vcam.updateProjectionMatrix();
  rtMain?.dispose(); rtB.forEach(r => r.dispose());
  const o = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  rtMain = new THREE.WebGLRenderTarget(w, h, { ...o, depthBuffer: true, samples: q[1] }); rtB = [];
  if (q[2]) for (let i = 1; i <= 5; i++) rtB.push(new THREE.WebGLRenderTarget(Math.max(2, w >> i), Math.max(2, h >> i), o));
}
addEventListener('resize', resize);
const pass = (m, rt) => { quad.material = m; R.setRenderTarget(rt); R.render(qs, qc); };
function draw() {
  R.setRenderTarget(rtMain); R.setClearColor(0x05070c); R.clear();
  R.render(sRoom, cam); R.render(sLive, cam); R.render(sGlass, cam);
  if (view.root.visible) { R.clearDepth(); R.render(sView, vcam); }
  if (rtB.length) {
    let src = rtMain.texture, w = rtMain.width, h = rtMain.height;
    rtB.forEach((r, i) => { mDown.uniforms.t.value = src; mDown.uniforms.p.value.set(1 / w, 1 / h); mDown.uniforms.first.value = i ? 0 : 1; pass(mDown, r); src = r.texture; w = r.width; h = r.height; });
    for (let i = rtB.length - 1; i > 0; i--) { mUp.uniforms.t.value = rtB[i].texture; mUp.uniforms.p.value.set(1 / rtB[i].width, 1 / rtB[i].height); pass(mUp, rtB[i - 1]); }
    mOut.uniforms.b.value = rtB[0].texture;
  }
  mOut.uniforms.bl.value = rtB.length ? 1 : 0; mOut.uniforms.t.value = rtMain.texture; pass(mOut, null);
}

/* ---------- 3 загрузка ---------- */
const SURF = ['floor', 'floor2', 'brick', 'asph', 'velvet', 'bench', 'bwall', 'wall', 'carpet', 'pave', 'brickb'], NON = { metal: 'n' };
const FILES = ['a/room.glb', 'a/gun.glb', 'a/guard1.glb', 'a/guard2.glb', 'a/clerk.glb', 'a/lady.glb', 'a/gent.glb', 'a/swat.glb', 'a/cop.glb', 'a/arm.glb', 'a/snd.mp3', 'a/snd.json', 'a/sleeve_c.jpg', 'a/sleeve_n.jpg', 'a/room.json', 'a/env.hdr', 'a/env2.hdr', 'a/street.glb', 'a/lm_street.avif', 'a/loot.glb', 'a/lm_drf.avif', 'a/lm_shell.avif', 'a/lm_furn.avif', 'a/lm_back.avif', 'a/lm_yard.avif', 'a/lm_door1.avif', 'a/lm_door2.avif', 'a/lm_safedoor.avif', 'a/marble_c.jpg', 'a/plaster_n.jpg', 'a/fabric_n.jpg'];
FILES.push('a/tex.json', 'a/tex_c0.webp', 'a/tex_c1.webp', 'a/tex_c2.webp', 'a/tex_n0.webp', 'a/tex_n1.webp', 'a/tex_n2.webp', 'a/tex_n3.webp');   // листы текстур
const MOB = (isTouch || /[?&]m=1/.test(location.search)) && !!R.extensions.get('WEBGL_compressed_texture_astc');
if (MOB) { const L = FILES.filter(f => /glb$|hdr$|snd|room\.json/.test(f)).map(f => f.replace(/^a\/(clerk|cop|gent|guard1|guard2|lady|swat|gun)\.glb$/, 'm/$1.glb')); FILES.length = 0; FILES.push(...L, 'm/tex.json', 'm/tex_c.bin', 'm/tex_n.bin', 'm/tex_l.bin'); }
const stage = s => { try { s ? localStorage.setItem('robbers.stage', s) : localStorage.removeItem('robbers.stage'); } catch (e) { } };
try { const s = localStorage.getItem('robbers.stage'); if (s) { const d = document.createElement('div'); d.style.cssText = 'margin-top:14px;font-size:17px;opacity:.6'; d.textContent = 'Last run stopped at: ' + s; $('play').parentNode.appendChild(d); } } catch (e) { }
async function loadMob(P) {      // по одному, исходники сразу выбрасываем
  for (const n of ['room', 'gun', 'guard1', 'guard2', 'clerk', 'lady', 'gent', 'swat', 'cop', 'street', 'loot', 'arm']) { stage('model ' + n); const f = buf[`m/${n}.glb`] ? `m/${n}.glb` : `a/${n}.glb`; A[n] = await P(f); delete buf[f]; }
  const I = JSON.parse(new TextDecoder().decode(buf['m/tex.json'])), B = {}, FM = { 5: THREE.RGBA_ASTC_5x5_Format, 6: THREE.RGBA_ASTC_6x6_Format, 8: THREE.RGBA_ASTC_8x8_Format }, an = R.capabilities.getMaxAnisotropy();
  for (const k of 'cnl') { stage('textures ' + k); const f = `m/tex_${k}.bin`; B[k] = await new Response(new Blob([buf[f]]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); delete buf[f]; }
  for (const n in I) { const [f, off, w, h, b, s, L] = I[n], mp = []; let o = off; L.forEach((l, i) => { mp.push({ data: new Uint8Array(B[f], o, l), width: Math.max(1, w >> i), height: Math.max(1, h >> i) }); o += l; });
    const t = new THREE.CompressedTexture(mp, w, h, FM[b]); if (s) t.colorSpace = THREE.SRGBColorSpace; if (f === 'l') t.minFilter = THREE.LinearFilter; else { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(4, an); } t.needsUpdate = true; A[n] = t; }
  A.info = JSON.parse(new TextDecoder().decode(buf['a/room.json']));
}
const buf = {}, A = {};
async function loadAll() {
  A.ph = await (await fetch('a/ph.json')).json(); for (const f of ['ph_street', 'ph_loot']) Object.assign(A.ph, await (await fetch(`a/${f}.json`)).json()); 
  let got = 0, done = 0; const total = MOB ? 93213993 : 62899495;
  const upd = () => { $('play').textContent = `Loading ${Math.min(99, Math.round(100 * Math.max(got / total, done / FILES.length * .5)))}%`; };
  const queue = FILES.slice(), worker = async () => { while (queue.length) await grab(queue.shift()); }, grab = async f => {
    const r = await fetch(f); if (!r.ok) throw Error(f + ' ' + r.status);
    if (r.body?.getReader) { const rd = r.body.getReader(), p = []; for (; ;) { const { done, value } = await rd.read(); if (done) break; p.push(value); got += value.length; upd(); } buf[f] = await new Blob(p).arrayBuffer(); }
    else buf[f] = await r.arrayBuffer(); done++; upd();
  }; await Promise.all(Array.from({ length: 8 }, worker));
  const gl = new GLTFLoader(), P = f => gl.parseAsync(buf[f], '');
  if (MOB) { const c = self.createImageBitmap; self.createImageBitmap = undefined; await loadMob(P); self.createImageBitmap = c; } else {
  const cib = self.createImageBitmap; self.createImageBitmap = undefined;   // текстуры моделей через <img>, а не fetch(blob:)
  const jobs = ['room', 'gun', 'guard1', 'guard2', 'clerk', 'lady', 'gent', 'swat', 'cop', 'street', 'loot', 'arm'].map(n => P(`a/${n}.glb`)); self.createImageBitmap = cib;
  [A.room, A.gun, A.guard1, A.guard2, A.clerk, A.lady, A.gent, A.swat, A.cop, A.street, A.loot, A.arm] = await Promise.all(jobs);
  A.info = JSON.parse(new TextDecoder().decode(buf['a/room.json']));
  const an = R.capabilities.getMaxAnisotropy();
  const mkTex = (im, f) => { const t = new THREE.Texture(im); t.flipY = false; t.anisotropy = Math.min(8, an); t.needsUpdate = true; const n = f.slice(2).replace(/\..*/, ''); if (/_[cd]$/.test(n)) t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; A[n] = t; };
  { const I = JSON.parse(new TextDecoder().decode(buf['a/tex.json'])), by = {}; for (const f in I) (by[I[f][0]] ??= []).push(f); for (const s in by) { const im = await createImageBitmap(new Blob([buf[`a/${s}.webp`]], { type: 'image/webp' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); await Promise.all(by[s].map(async f => { const [, x, y, w] = I[f], small = cfg.q !== 'high' && /_[nr]\./.test(f) ? { resizeWidth: 256, resizeHeight: 256 } : {}; mkTex(await createImageBitmap(im, x, y, w, w, { premultiplyAlpha: 'none', ...small }), f); })); im.close(); } }
  await Promise.all(FILES.filter(f => /jpg|webp|avif/.test(f) && !/tex_/.test(f)).map(async f => {
    const small = cfg.q !== 'high' && /lm_(shell|furn)/.test(f) ? { resizeWidth: 2048, resizeHeight: 2048, resizeQuality: 'high' } : cfg.q !== 'high' && /\/(ph|s)\/.*_[nr]\./.test(f) ? { resizeWidth: 256, resizeHeight: 256 } : {}, im = await createImageBitmap(new Blob([buf[f]], { type: f.endsWith('webp') ? 'image/webp' : f.endsWith('avif') ? 'image/avif' : 'image/jpeg' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none', ...small });
    const t = new THREE.Texture(im); t.flipY = false; t.anisotropy = Math.min(8, an); t.needsUpdate = true; const n = f.slice(2).replace(/\..*/, '');
    if (/^lm|_[cd]$|street/.test(n)) t.colorSpace = THREE.SRGBColorSpace; if (/^lm/.test(n)) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.anisotropy = 1; } if (!/^lm|street/.test(n)) t.wrapS = t.wrapT = THREE.RepeatWrapping; A[n] = t;
  }));
  } stage('reflections');
  const pm = new THREE.PMREMGenerator(R); for (const k of ['env', 'env2']) { const h = new HDRLoader().parse(buf[`a/${k}.hdr`]); const e = new THREE.DataTexture(h.data, h.width, h.height, THREE.RGBAFormat, h.type); e.minFilter = e.magFilter = THREE.LinearFilter; e.mapping = THREE.EquirectangularReflectionMapping; e.flipY = true; e.needsUpdate = true;
  A[k] = pm.fromEquirectangular(e).texture; e.dispose(); }
  A.snd = buf['a/snd.mp3']; A.sndi = JSON.parse(new TextDecoder().decode(buf['a/snd.json'])); for (const k in buf) delete buf[k];
}

/* ---------- 4 материалы ---------- */
const COL = {
  wall: [.30, .215, .185], trim: [.72, .68, .63], ceil: [.66, .62, .57], floor: [.15, .085, .05], ebony: [.026, .036, .032], cutmat: [.03, .075, .06], cutline: [.20, .27, .22], marble: [.95, .93, .90], brass: [.62, .43, .20], gold: [.72, .50, .22], steel: [.62, .62, .63], black: [.02, .02, .022], deck: [.40, .40, .42], door: [.58, .52, .44], velvet: [.09, .018, .028], rug: [.10, .022, .03], rug2: [.42, .33, .22], leaf: [.06, .14, .04], petal: [.80, .74, .72], petal2: [.62, .10, .16], plastic: [.05, .05, .055], paper: [.75, .72, .66], side: [.22, .21, .20], grey: [.30, .30, .32],
  p_velvet: [.10, .10, .12], cream: [.62, .55, .44], kraft: [.36, .24, .14], terra: [.24, .11, .07], soil: [.03, .02, .015], red: [.45, .03, .03], green: [.03, .22, .09], blue: [.05, .10, .22], art1: [.55, .42, .30], art2: [.09, .14, .15], art3: [.38, .16, .12], white: [.75, .74, .72], curtain: [.13, .035, .045], mat: [.035, .035, .038],
  bwall: [.20, .235, .27], bceil: [.50, .50, .49], floor2: [.30, .21, .14], bench: [.24, .155, .09], brick: [.24, .115, .085], asph: [.075, .075, .08], conc: [.30, .29, .28], dump: [.05, .13, .10], rust: [.22, .10, .05], cork: [.42, .26, .14], safe: [.035, .037, .042], cab: [.17, .18, .19], bag2: [.018, .018, .02], yellow: [.62, .43, .03], orange: [.60, .20, .03], teal: [.04, .26, .27], pal: [.33, .24, .15], bdoor: [.115, .15, .15], gate: [.05, .05, .055], wet: [.03, .03, .035], brickb: [.20, .13, .10], stucco: [.40, .34, .27], pave: [.27, .26, .25], wdark: [.012, .014, .018], strap: [.74, .64, .38], paintg: [.045, .075, .06], paintr: [.13, .05, .042], paintb: [.05, .062, .09], line: [.45, .43, .38], cash: [.22, .34, .20]
};
const ROU = { wall: .8, trim: .5, ceil: .9, marble: .16, brass: .26, gold: .24, steel: .22, black: .4, deck: .35, velvet: .85, rug2: .95, leaf: .42, petal: .6, petal2: .6, plastic: .35, green: .12, red: .3, paper: .8, p_velvet: .8, cream: .55, wet: .05, cork: .95, white: .45, kraft: .85, gate: .5, wdark: .06, paintg: .45, paintr: .45, paintb: .45 };
// поверхность: отсканированная текстура и её размер в метрах, множитель шероховатости
const TX = { floor: ['floor', 2.2, .8], wall: ['wall', 1.7], ceil: ['wall', 1.7, 1, .35], bwall: ['bwall', 1.9], bceil: ['bwall', 2.4], floor2: ['floor2', 1.9], brick: ['brick', 1.6], asph: ['asph', 2.6], conc: ['wall', 1.1], pave: ['pave', 1.9], brickb: ['brickb', 1.5], stucco: ['wall', 2.2], line: ['asph', 1.2], bench: ['bench', 1.5, 1, 1.4], pal: ['bench', .9, 1, 1.2], ebony: ['wall', .9, .42, .22], velvet: ['velvet', .55], p_velvet: ['velvet', .4], curtain: ['velvet', .6], rug: ['carpet', 1.4], rug2: ['carpet', 1], mat: ['carpet', .7], cab: ['wall', .8, .62, .5], safe: ['wall', .7, .6, .5], cutmat: ['wall', .5, .95, .5], door: ['wall', 1.1, .62, .35], bdoor: ['wall', .9, .68, .6], dump: ['wall', .8, .8], rust: ['wall', .8, 1.2], gate: ['wall', .6, .7] };
const METAL = { brass: 1, gold: 1, steel: 1 }, LMS = 4;
// отражения привязаны к стенам зала, а не к бесконечности: лампы отражаются там, где висят
const BOX = { hall: ['4.5,3.2,4.', '-4.5,0.,-5.', '-1.2,1.45,1.6'], back: ['1.2,2.75,-5.2', '-4.5,0.,-9.2', '-1.4,1.4,-7.3'] }, boxEnv = (s, k = 'hall') => { s.fragmentShader = s.fragmentShader.replace('#include <envmap_physical_pars_fragment>', THREE.ShaderChunk.envmap_physical_pars_fragment.replace('reflectVec = inverseTransformDirection( reflectVec, viewMatrix );', 'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );{vec3 a=(vec3(BMAX)-vWp)/reflectVec,b=(vec3(BMIN)-vWp)/reflectVec,c=max(a,b);float k=min(min(c.x,c.y),c.z);vec3 h=vWp+reflectVec*max(k,0.)-vec3(PANO);reflectVec=normalize(mix(reflectVec,h,.999));}').replace('PANO', BOX[k][2]).replace('BMAX', BOX[k][0]).replace('BMIN', BOX[k][1])); };
function lit(n, lm, env = A.env, grp = '') {
  const m = new THREE.MeshStandardMaterial({ roughness: ROU[n] ?? .7, metalness: METAL[n] || 0, name: n }), rep = (t, s) => { const c = t.clone(); c.repeat.set(1 / s, 1 / s); c.needsUpdate = true; return c; };
  const P = A.ph[n]; if (P) {      // предметы Poly Haven со своими текстурами
    const f = n.slice(3), g = k => { const t = A[`ph/${f}_${k}`]; return t; }; if (P.d) m.map = g('d'); else m.color.setRGB(...P.c); if (P.n) m.normalMap = g('n'); m.roughness = P.r ? 1 : P.ro; m.metalness = P.me;
    if (P.r) { m.roughnessMap = g('r'); if (P.m) { m.metalnessMap = g('r'); m.metalness = 1; } } if (P.a) { m.alphaTest = .45; m.side = THREE.DoubleSide; } if (/street_lamp.*(glass|bulb)/.test(n)) { m.emissive.setRGB(1, .56, .24); m.emissiveIntensity = /bulb/.test(n) ? 14 : 2.2; }
  } else {
    const c = COL[n] || [.5, .5, .5], t = TX[n]; m.color.setRGB(...c); if (/^note|^bond/.test(n)) { m.map = A[`s/${n}_c`]; m.color.setRGB(.92, .92, .92); m.roughness = .82; }
    if (t) { m.color.multiplyScalar(1 / .36); m.map = rep(A[`s/${t[0]}_c`], t[1]); m.roughnessMap = rep(A[`s/${t[0]}_r`], t[1]); m.roughness = t[2] || 1; if (A[`s/${t[0]}_n`]) { m.normalMap = rep(A[`s/${t[0]}_n`], t[1]); m.normalScale.setScalar(t[3] || { brick: 1.7, pave: 1.5, brickb: 1.6, asph: 1.6, conc: 1.5, wall: 1.3, bwall: 1.4, carpet: 1.5, velvet: 1.3 }[t[0]] || 1.8); } else { m.normalMap = rep(A.plaster_n, .5); m.normalScale.set(.12, .12); } }
    if (n === 'marble') m.map = rep(A.marble_c, 1.3);
    if (n === 'curtain' || /petal|leaf|white|cream|paper|kraft|bag2/.test(n)) m.side = THREE.DoubleSide;
  }
  if (lm) { m.lightMap = lm; m.lightMapIntensity = Math.PI * LMS; }
  if (n === 'brass') { m.emissive.setRGB(.62, .43, .20); m.emissiveIntensity = .09; }
  const me = m.metalness > .5, vary = { brick: .55, asph: .5, conc: .35, pave: .4, brickb: .5, stucco: .35, bwall: .22, wall: .14, floor2: .22, floor: .24, bdoor: .55, dump: .55, safe: .3, cab: .28, door: .3, rust: .5 }[n] || 0; m.envMap = env; m.envMapIntensity = grp === 'yard' ? (METAL[n] ? .8 : .4) : grp ? .3 : METAL[n] ? 1.9 : 1;
  // крупные неровные пятна поверх плитки текстуры, чтобы узор не повторялся на глаз
  const macro = vary ? `#include <map_fragment>
{vec2 q=vWuv;float a=mN(q*.55),b=mN(q*1.35+7.3),c=mN(q*4.1-3.1),k=smoothstep(.22,.78,a*.5+b*.32+c*.18);diffuseColor.rgb*=mix(${(1 - vary).toFixed(2)},${(1 + vary * .55).toFixed(2)},k);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.3,.6,.1)))*vec3(1.02,.98,.94),${(vary * .8).toFixed(2)}*(1.-b));}` : '';
  const boxed = lm && !grp ? (env === A.env ? 'hall' : 'back') : '', relief = lm && m.normalMap && cfg.q !== 'low', lamps = grp === 'street' ? [[-6.2, 3.05, 13.6, 1], [2.6, 3.05, 13.6, 1], [10.6, 3.05, 13.6, 1], [-3.9, 3.05, 7, 1], [6.6, 3.05, 7, 1]] : env === A.env ? [[0, 2.35, .2, 1], [-4.2, 2, 0, .35], [4.2, 2, 0, .35], [.75, 2, -4.6, .3], [0, 2.4, 3, .35]] : [[-1.6, 2.68, -6.3, 1], [-1.6, 2.68, -8.1, 1], [-4, 1.45, -7.9, .25], [-.55, 2.6, -9.95, .8], [6.2, 2.6, -12.2, 1.3]];
  if (lm || macro) m.onBeforeCompile = s => {   // рассеянный свет из запечённой карты; рельеф освещает ближайшая лампа; блики гасим там, где темно
    if (lm) s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', '') + `
{float o=dot(lightMapTexel.rgb,vec3(.33));radiance*=clamp(o*${(LMS * 3.2).toFixed(1)}+${me ? '.30' : '.05'},0.,1.2);` + (relief ? `
 vec3 wn=inverseTransformDirection(normal,viewMatrix),wg=inverseTransformDirection(nonPerturbedNormal,viewMatrix),ld=vec3(0.,.02,0.);
 ${lamps.map(l => `{vec3 d=vec3(${l.slice(0, 3).map(x => x.toFixed(2)).join(',')})-vWp;float q=max(dot(d,d),.12);ld+=d*(${l[3].toFixed(2)}${grp === 'street' ? '' : `*step(0.,(vWp.z+9.3)*(${(l[2] + 9.3).toFixed(2)}))`}/(q*sqrt(q)))*(.15+max(dot(normalize(d),wg),0.));}`).join('\n ')}
 ld=normalize(ld);float g0=max(dot(wg,ld),0.)*.8+.2,g1=max(dot(wn,ld),0.)*.8+.2;irradiance*=clamp(g1/g0,.3,2.);
 vec3 hv=normalize(ld+normalize(cameraPosition-vWp));float sh=mix(90.,6.,sqrt(material.roughness));radiance+=lightMapTexel.rgb*${(LMS * .55).toFixed(1)}*smoothstep(.3,.6,material.roughness)*pow(max(dot(wn,hv),0.),sh)*(1.-material.roughness*.75);` : '') + '}\n');
    if (boxed) boxEnv(s, boxed); const vv = (macro ? 'varying vec2 vWuv;' : '') + (relief || boxed ? 'varying vec3 vWp;' : ''); if (!vv) return;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + vv).replace('#include <project_vertex>', '#include <project_vertex>\n' + (macro ? 'vWuv=uv;' : '') + (relief || boxed ? 'vWp=(modelMatrix*vec4(transformed,1.)).xyz;' : ''));
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + vv + (macro ? 'float mH(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*7.13);}float mN(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mH(i),mH(i+vec2(1,0)),f.x),mix(mH(i+vec2(0,1)),mH(i+vec2(1,1)),f.x),f.y);}' : '')); if (macro) s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', macro);
  }; m.customProgramCacheKey = () => (lm ? 'lm' : 'lv') + me + vary + boxed + (env === A.env) + grp + !!m.normalMap;
  return m;
}
const EM = { e_led: [5, 5.6, 6.4], e_shade: [3.0, 1.9, 1.0], e_globe: [5.2, 3.3, 1.75], e_spot: [8, 6, 4], e_tube: [5, 6.2, 7], e_screen: [.25, .5, .7], e_exit: [.4, .95, .5] };
const glassMat = o => { const m = new THREE.MeshStandardMaterial({ color: 0x0a0f10, roughness: .04, metalness: 0, transparent: true, opacity: o, envMap: A.env, envMapIntensity: .8, side: THREE.DoubleSide, depthWrite: false }); m.onBeforeCompile = s => { boxEnv(s); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <project_vertex>', '#include <project_vertex>\nvWp=(modelMatrix*vec4(transformed,1.)).xyz;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;'); }; return m; };

/* ---------- 5 звук ---------- */
const snd = { ctx: null, buf: null, amb: {} };
function audioOn() {
  if (snd.ctx) { snd.ctx.resume(); return; }
  const C = window.AudioContext || window.webkitAudioContext; if (!C) return; const c = snd.ctx = new C(); snd.out = c.createGain(); snd.out.gain.value = cfg.vol; const cp = c.createDynamicsCompressor(); snd.out.connect(cp); cp.connect(c.destination);
  const n = snd.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = n.getChannelData(0); for (let i = 0; i < d.length; i++)d[i] = Math.random() * 2 - 1;
  // отзвук комнаты: ранние отражения и мягкий хвост
  const ir = c.createBuffer(2, c.sampleRate * .9 | 0, c.sampleRate); for (let k = 0; k < 2; k++) { const q = ir.getChannelData(k); let lp = 0; for (let i = 0; i < q.length; i++) { const t = i / c.sampleRate; lp += ((Math.random() * 2 - 1) - lp) * (.75 * Math.exp(-t * 4) + .06); q[i] = lp * Math.exp(-t * 7.5) * Math.min(1, t * 90) * .8; } for (const [t, a] of [[.007, .5], [.013, -.38], [.019, .32], [.028, -.24], [.041, .18]]) q[(t * (k ? 1.13 : 1)) * c.sampleRate | 0] += a; }
  snd.rev = c.createConvolver(); snd.rev.buffer = ir; const g = c.createGain(); g.gain.value = .5; snd.rev.connect(g); g.connect(snd.out);
  if (A.snd) c.decodeAudioData(A.snd.slice(0), b => { snd.buf = b; for (const k of ['shop', 'street', 'hum', 'siren']) { const [t, d] = A.sndi['L_' + k], s = c.createBufferSource(), f = c.createBiquadFilter(), a = c.createGain(); s.buffer = b; s.loop = true; s.loopStart = t; s.loopEnd = t + d; f.type = 'lowpass'; f.frequency.value = 900; a.gain.value = 0; s.connect(f); f.connect(a); a.connect(snd.out); s.start(0, t + Math.random() * d); snd.amb[k] = { a, f }; } }, () => { });
}
// записи: name или name0..nameN, повтор одного и того же подряд исключён
const last_ = {}; function play(name, { g = 1, r = 1, rj = .04, p = null, w = .25, t = 0, cut = 0 } = {}) {
  const c = snd.ctx; if (!c || !snd.buf) return; let k = name; if (!A.sndi[k]) { let n = 0; while (A.sndi[name + n]) n++; if (!n) return; let i = Math.random() * n | 0; if (n > 1 && i === last_[name]) i = (i + 1) % n; last_[name] = i; k = name + i; }
  const [o, d] = A.sndi[k], s = c.createBufferSource(), a = c.createGain(), T = c.currentTime + t; s.buffer = snd.buf; s.playbackRate.value = r * (1 + rnd(-rj, rj)); let L = 1, dist = 0; if (p) { dist = p.distanceTo(cam.position); L = 1 / (1 + dist * .16); }
  a.gain.setValueAtTime(g * L, T); if (cut) { a.gain.setValueAtTime(g * L, T + cut * .6); a.gain.exponentialRampToValueAtTime(.001, T + cut); }
  let e = s; if (dist > 4 || (p && zone(p) !== zone())) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = p && zone(p) !== zone() ? 1300 : 9000 / (1 + dist * .08); s.connect(f); e = f; } e.connect(a); route(a, w * (zone() === 'yard' ? .35 : zone() === 'back' ? .8 : 1), p ? pan(p) : 0); s.start(T, o, d);
}
function ambient(dt) {     // фон по местам и далёкая сирена
  if (!snd.buf) return; const z = zone(), on = game.state === 'play' ? 1 : .35, si = game.police !== null && game.police < 34 ? .02 + .25 * sat(1 - game.police / 34) : game.cops ? .16 : 0; const set = (k, v, f) => { const q = snd.amb[k]; if (!q) return; q.a.gain.value = damp(q.a.gain.value, v * on, 1.6, dt); q.f.frequency.value = damp(q.f.frequency.value, f, 2, dt); };
  const op = doors.yard.t, st = doors.staff.t; set('shop', z === 'hall' ? .16 : .03 + .05 * st, z === 'hall' ? 5200 : 700); set('street', z === 'yard' ? .30 : z === 'back' ? .04 + .10 * op : .05, z === 'yard' ? 9000 : z === 'back' ? 500 + 2600 * op : 420); set('hum', z === 'back' ? .20 : z === 'yard' ? .02 : .015 + .04 * st, z === 'back' ? 6000 : 500); set('siren', si, z === 'yard' ? 7000 : 1500);
}
function nz(t, dur, type, f, q, g, f2, wet = .3, pan = 0) {
  const c = snd.ctx; if (!c) return; const s = c.createBufferSource(), b = c.createBiquadFilter(), a = c.createGain(), T = c.currentTime + t; s.buffer = snd.noise; b.type = type; b.frequency.setValueAtTime(f, T); if (f2) b.frequency.exponentialRampToValueAtTime(f2, T + dur); b.Q.value = q;
  a.gain.setValueAtTime(0, T); a.gain.linearRampToValueAtTime(g, T + .002); a.gain.exponentialRampToValueAtTime(.0004, T + dur); s.connect(b); b.connect(a); route(a, wet, pan); s.start(T, Math.random() * 1.2); s.stop(T + dur + .03);
}
function tn(t, dur, f, f2, g, type = 'sine', wet = .3, pan = 0) {
  const c = snd.ctx; if (!c) return; const o = c.createOscillator(), a = c.createGain(), T = c.currentTime + t; o.type = type; o.frequency.setValueAtTime(f, T); if (f2) o.frequency.exponentialRampToValueAtTime(f2, T + dur); a.gain.setValueAtTime(0, T); a.gain.linearRampToValueAtTime(g, T + .002); a.gain.exponentialRampToValueAtTime(.0004, T + dur); o.connect(a); route(a, wet, pan); o.start(T); o.stop(T + dur + .03);
}
function route(a, wet, pan) { const c = snd.ctx; let n = a; if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); a.connect(p); n = p; } n.connect(snd.out); const w = c.createGain(); w.gain.value = wet; n.connect(w); w.connect(snd.rev); }
const pan = p => { const v = p.clone().sub(cam.position).applyQuaternion(cam.quaternion.clone().invert()); return clamp(v.x / (Math.abs(v.z) + 1), -.85, .85); };
const sfx = {
  shot() { play('usp', { g: .75, w: .35 }); }, m4() { play('m4', { g: .8, w: .3 }); }, mp7() { play('mp7', { g: .85, w: .7 }); }, loud(p, ar) { play(ar ? 'ar' : 'pistol', { g: ar ? 1.1 : 1.15, p, w: .8 }); }, dry() { play('dry'); },
  tick(k) { if (k === 2) play('head', { g: .55, w: .1 }); tn(0, .045, k === 2 ? 1500 : 2300, k === 2 ? 800 : 1900, .10, 'triangle', 0); }, flesh(p) { play('flesh', { g: .7, p, w: .15 }); }, wall(p) { play('wall', { g: .5, r: rnd(.9, 1.25), p }); }, metal(p) { play(p.y < .1 ? 'drop' : 'metal', { g: .55, p }); }, shell() { play('case', { g: .35, rj: .12 }); },
  glass(p) { play('glass', { g: 1, p, w: .5, rj: .06 }); play('glass2', { g: .3, p, t: .12, w: .4 }); },
  whoosh() { play('cloth', { g: .9, r: 1.5 }); }, cloth() { play('cloth', { g: .8 }); }, take() { play('jew', { g: .8 }); play('jew', { g: .5, t: .07, r: 1.12 }); play('cloth', { g: .5, t: .05 }); }, heavy() { play('duffel', { g: .9 }); play('cloth', { g: .6 }); }, bills() { play('paper', { g: 1 }); play('cloth', { g: .5, t: .1 }); }, zip() { play('zip', { g: .55, r: 1.1 }); }, cash() { }, count() { play('type', { g: .10, r: 1.6, w: 0 }); },
  step(v) { const z = zone(); play(z === 'yard' ? 'conc' : 'wood', { g: .34 * v * rnd(.75, 1.15), rj: .09, r: z === 'back' ? 1.06 : .96, w: .2 }); if (v > .5 && Math.random() < .35) play('cloth', { g: .12 * v, r: 1.3 }); }, stepAt(p, v) { play(zone(p) === 'yard' ? 'conc' : 'wood', { g: .7 * v, p, rj: .12, r: .9 }); },
  magOut() { play(wpn.d.auto ? 'armagout' : 'magout', { g: .7 }); play('cloth', { g: .35 }); }, magIn() { play(wpn.d.auto ? 'armagin' : 'magin', { g: .8 }); }, rack() { play(wpn.d.auto ? 'arrack' : 'rack', { g: .75 }); }, draw() { play('draw', { g: .8 }); play('cloth', { g: .6 }); },
  hurt() { play('flesh', { g: .9, w: 0 }); play('hurt', { g: .8, w: .1 }); }, die(p) { if (Math.random() < .7) play('die', { g: .6, p }); }, fall(p) { play('fall', { g: .9, p }); }, gasp(p, f = 520) { play(f > 450 ? 'gaspf' : 'gaspm', { g: .8, p, rj: .06 }); },
  pick() { play('pick', { g: .7, rj: .1 }); }, latch(p) { play('latch', { g: .8, p }); play('open', { g: .7, p, t: .05 }); }, hinge(p) { play('creak', { g: .5, p, t: .15, r: 1.15, cut: 1.5 }); }, bang(p) { play('bang', { g: 1.2, p, w: .6 }); }, safe() { play('safe', { g: .9 }); }, key() { play('key', { rj: 0 }); }, bad() { play('denied', { rj: 0 }); }, good() { play('good', { rj: 0 }); play('good', { rj: 0, t: .16 }); },
  type() { play('type', { g: .7, rj: .1 }); }, snip() { play('snip', { g: .8 }); }, sheet() { play('paper', { g: .8 }); }, ui() { play('type', { g: .5, w: 0 }); }, siren() { }
};

/* ---------- столкновения ---------- */
let boxes = [], allBoxes = [], room;
function collide(p, r) {
  for (let k = 0; k < 2; k++) for (const b of boxes) { const x = clamp(p.x, b.x0, b.x1), z = clamp(p.z, b.z0, b.z1), dx = p.x - x, dz = p.z - z, d = dx * dx + dz * dz; if (d < r * r) { if (d > 1e-8) { const l = Math.sqrt(d); p.x = x + dx / l * r; p.z = z + dz / l * r; } else { const e = [p.x - b.x0, b.x1 - p.x, p.z - b.z0, b.z1 - p.z], i = e.indexOf(Math.min(...e)); if (i === 0) p.x = b.x0 - r; else if (i === 1) p.x = b.x1 + r; else if (i === 2) p.z = b.z0 - r; else p.z = b.z1 + r; } } }
}
function rayBoxes(o, d, max, glassToo) {   // ближайшее препятствие по прямой видимости
  let best = max, hit = null; for (const b of boxes) { if (b.soft) continue; let h = b.h; if (b.c !== undefined && !glassToo) h = .76; let t0 = 0, t1 = best, ok = true; for (const [a, l, u] of [['x', b.x0, b.x1], ['y', 0, h], ['z', b.z0, b.z1]]) { const i = 1 / (d[a] || 1e-9); let p = (l - o[a]) * i, q = (u - o[a]) * i; if (p > q) [p, q] = [q, p]; t0 = Math.max(t0, p); t1 = Math.min(t1, q); if (t0 > t1) { ok = false; break; } } if (ok && t0 < best) { best = t0; hit = b; } } return { t: best, b: hit };
}

/* ---------- 6 люди ---------- */
const folk = [], cops = [], tintM = []; const T0 = new V3, T1 = new V3, T2 = new V3, QA = new Q4, QB = new Q4, UP = new V3(0, 1, 0);
const BN = { pel: 'Pelvis', sp: 'Spine', sp1: 'Spine1', sp2: 'Spine2', neck: 'Neck', head: 'Head', la: 'L_UpperArm', lf: 'L_Forearm', lh: 'L_Hand', ra: 'R_UpperArm', rf: 'R_Forearm', rh: 'R_Hand', lt: 'L_Thigh', lc: 'L_Calf', lft: 'L_Foot', lto: 'L_Toe0', rt: 'R_Thigh', rc: 'R_Calf', rft: 'R_Foot', rto: 'R_Toe0', lm: 'L_Finger2', rm: 'R_Finger2' };
const PJ = ['pel', 'sp2', 'neck', 'head', 'la', 'lf', 'lh', 'ra', 'rf', 'rh', 'lt', 'lc', 'lft', 'rt', 'rc', 'rft'], RAD = { pel: .12, sp2: .12, neck: .09, head: .11, la: .08, lf: .05, lh: .045, ra: .08, rf: .05, rh: .045, lt: .10, lc: .07, lft: .06, rt: .10, rc: .07, rft: .06 };
const BONES = [['pel', 'sp2'], ['sp2', 'neck'], ['neck', 'head'], ['neck', 'la'], ['neck', 'ra'], ['la', 'ra'], ['sp2', 'la'], ['sp2', 'ra'], ['pel', 'la'], ['pel', 'ra'], ['la', 'lf'], ['lf', 'lh'], ['ra', 'rf'], ['rf', 'rh'], ['lt', 'rt'], ['pel', 'lt'], ['pel', 'rt'], ['sp2', 'lt'], ['sp2', 'rt'], ['la', 'rt'], ['ra', 'lt'], ['lt', 'lc'], ['lc', 'lft'], ['rt', 'rc'], ['rc', 'rft'], ['sp2', 'head']];
class Person {
  constructor(g, o) {
    Object.assign(this, o); this.g = new THREE.Group(); this.g.add(g.scene); sLive.add(this.g); this.home = new V3(o.x, 0, -o.y); this.g.position.copy(this.home); this.yaw0 = o.yaw; this.g.rotation.y = o.yaw;
    this.b = {}; const all = {}; g.scene.traverse(n => {
      if (n.isBone || n.isObject3D) all[n.name.replace(/^Bip01[_ ]?/, '').replace(/ /g, '_')] = n;
      if (n.isMesh) { n.frustumCulled = false; const m = n.material; m.envMap = A.env; m.envMapIntensity = .55; m.metalness = 0; if (m.transparent || /opacity/.test(m.name)) { m.transparent = false; m.alphaTest = .42; m.side = THREE.DoubleSide; m.depthWrite = true; } m.userData.e = .55; tintM.push(m); }
    });
    for (const k in BN) this.b[k] = all[BN[k]]; this.root = g.scene; this.fing = Object.entries(all).filter(([k]) => /^[LR]_Finger[1-4]/.test(k)).map(([k, n]) => ({ n, r: k[0] === 'R' }));
    this.g.updateMatrixWorld(true); this.hb = this.b.head.getWorldQuaternion(new Q4).premultiply(this.g.getWorldQuaternion(new Q4).invert()).invert(); this.mix = new THREE.AnimationMixer(g.scene); this.act = {}; for (const c of g.animations) this.act[c.name] = this.mix.clipAction(c); this.cur = null; this.shadow = blob(.62); sLive.add(this.shadow);
    this.prop = o.cop ? copGun() : o.guard || o.carry ? guardGun() : null; if (this.prop) sLive.add(this.prop); this.reset();
  }
  reset() {
    this.hp = 100; this.st = 'idle'; this.t = 0; this.w = { aim: 0, hands: 0, belly: 0, reach: 0 }; this.ph = 0; this.rag = null; this.shots = 0; this.nextShot = 0; this.armed = !!this.prop; this.last = null; this.vis = false; this.visT = rnd(.15); this.resist = this.carry && Math.random() < .14 ? rnd(6, 14) : 0; this.asked = 0; this.on = !this.cop; this.g.visible = this.shadow.visible = this.on; this.walk = 0; this.gone = 0; this.react = rnd(.25, .7); this.g.position.copy(this.home); this.g.rotation.y = this.yaw0; this.flinch = 0; this.drop = null; if (this.prop) this.prop.visible = false;
    this.mix.stopAllAction(); this.cur = null; this.play(this.clip || 'idle', 0); this.mix.setTime(0); this.mix.update(rnd(3));
  }
  play(n, f = .35) { const a = this.act[n]; if (!a || this.cur === a) return; a.reset().setEffectiveWeight(1).play(); if (this.cur && f) a.crossFadeFrom(this.cur, f, false); else if (this.cur) this.cur.stop(); this.cur = a; }
  pos(k, out = new V3) { return this.b[k].getWorldPosition(out); }
  turn(bone, from, to, w = 1) {   // повернуть кость в мире: направление from -> to
    QA.setFromUnitVectors(from.clone().normalize(), to.clone().normalize()); if (w < 1) QA.slerp(QB.identity(), 1 - w); this.wq(bone, QA);
  }
  wq(bone, q) { const pw = bone.parent.getWorldQuaternion(new Q4), bw = bone.getWorldQuaternion(new Q4); bone.quaternion.copy(pw.invert().multiply(q.clone().multiply(bw))); bone.updateMatrixWorld(true); }
  ik(a, f, h, target, pole, w) {
    if (w < .002) return; const A0 = this.pos(a), F0 = this.pos(f), H0 = this.pos(h), l1 = A0.distanceTo(F0), l2 = F0.distanceTo(H0), T = H0.clone().lerp(target, w), D = T.clone().sub(A0), L = clamp(D.length(), .12, (l1 + l2) * .995); D.normalize();
    const x = (l1 * l1 - l2 * l2 + L * L) / (2 * L), y = Math.sqrt(Math.max(l1 * l1 - x * x, 1e-5)), P = pole.clone().addScaledVector(D, -pole.dot(D)).normalize(), P0 = F0.clone().sub(A0); P0.addScaledVector(D, -P0.dot(D)).normalize(); P.lerp(P0, 1 - w).normalize();
    const E = A0.clone().addScaledVector(D, x).addScaledVector(P, y), G = A0.clone().addScaledVector(D, L); this.turn(this.b[a], F0.sub(A0), E.clone().sub(A0)); this.pos(f, F0); this.pos(h, H0); this.turn(this.b[f], H0.sub(F0), G.sub(F0));
  }
  curl(a, side) { for (const f of this.fing) if (f.r === (side === 'R')) { f.n.quaternion.multiply(QA.setFromAxisAngle(T0.set(0, 0, 1), a)); } }
  watch(dt) { this.visT -= dt; if (this.visT < 0) { this.visT = .14; this.vis = !pl.dead && this.see(); } if (this.vis) (this.last ??= new V3).copy(pl.eye); this.gone = this.vis ? 0 : this.gone + dt; return this.vis; }
  see() { const a = this.pos('head', new V3), d = pl.eye.clone().sub(a), L = d.length(); d.normalize(); return rayBoxes(a, d, L - .3).t >= L - .31; }
  update(dt) {
    if (!this.on) return; this.t += dt; if (this.rag) { this.ragStep(dt); this.shade(); return; }
    this.mix.update(dt); const g = this.g, me = g.position, dx = pl.pos.x - me.x, dz = pl.pos.z - me.z, face = Math.atan2(dx, dz), W = this.w, dist = Math.hypot(dx, dz); let yaw = this.yaw0, aim = 0, hands = 0, belly = 0;
    this.watch(dt); const L = this.last || pl.eye;
    if (this.st === 'idle' && game.alarm && !this.cop) { if (!this.guard || this.vis) this.react -= dt; if (this.react < 0) this.go(this.guard ? 'warn' : 'scared'); }
    if (this.st === 'scared' && this.resist && this.vis && (this.resist -= dt) <= 0) { this.resist = 0; this.play('idle2', .5); say(this.name, 'Not today!'); this.go('fight'); this.nextShot = 1.1; }
    if (this.cop) { const m = this.cStep(dt, dist); yaw = m.yaw; aim = 1; }
    if (this.st === 'warn' || this.st === 'fight') {
      if (!this.cop) yaw = Math.atan2(L.x - me.x, L.z - me.z); aim = 1; if (this.st === 'warn' && (this.t > 3.6 || game.shotsFired)) { this.go('fight'); this.nextShot = rnd(.15, .5); }
      if (this.st === 'fight' && !this.cop && W.aim > .9 && !pl.dead) { this.nextShot -= dt; if (this.nextShot < 0) { if (this.see()) this.fire(); this.nextShot = rnd(.65, 1.35); } }
    }
    let reach = 0; if (this.st === 'serve') { const tx = 3.02 - me.x, tz = -1.45 - me.z, D = Math.hypot(tx, tz); if (this.ph === 0) { if (this.t > .55) { yaw = Math.atan2(tx, tz); this.play('walk', .3); const v = Math.min(1.35, 1.35 * (this.t - .5) * 2.2, D * 3 + .2); me.x += tx / D * v * dt; me.z += tz / D * v * dt; if ((this.ft = (this.ft || 0) - dt) < 0) { this.ft = .46; sfx.stepAt(me.clone(), .5); } if (D < .07) { this.ph = 1; this.t = 0; } } else { this.play('idle', .5); yaw = g.rotation.y; } } else { this.play('idle', .3); yaw = -Math.PI / 2; reach = this.t > .25 && this.t < 1.7 ? 1 : 0; if (this.t > 1.15) openReg(); if (this.t > 2.2) { this.st = 'scared'; this.t = 0; say(this.name, 'Take it! Just take it!', 2.6); } } }
    if (this.st === 'scared') { this.play('crouch', .45); hands = this.t > .25 ? 1 : 0; }
    if (this.st === 'hurt') { yaw = g.rotation.y; this.play('crouch', .5); belly = this.cop || this.guard ? 1 : 0; hands = 1 - belly; }
    let dy = (yaw - g.rotation.y + Math.PI * 3) % (Math.PI * 2) - Math.PI; if (this.st !== 'idle' && this.st !== 'hurt' && this.st !== 'scared') g.rotation.y += clamp(dy, -4.6 * dt, 4.6 * dt);
    W.aim = damp(W.aim, aim, 5.5, dt); W.hands = damp(W.hands, hands, 5, dt); W.belly = damp(W.belly, belly, 6, dt); this.flinch = damp(this.flinch, 0, 6, dt); g.updateMatrixWorld(true);
    const f = T1.set(Math.sin(g.rotation.y), 0, Math.cos(g.rotation.y)).clone(), r = new V3(f.z, 0, -f.x).negate();    // f вперёд, r вправо от человека
    if (this.flinch > .01) { this.wq(this.b.sp1, new Q4().setFromAxisAngle(r, -this.flinch * .5)); }
    if (this.st === 'hurt') { this.wq(this.b.sp, new Q4().setFromAxisAngle(r, .28 * W.belly + Math.sin(this.t * 2.1) * .03)); this.wq(this.b.head, new Q4().setFromAxisAngle(r, .3 * W.belly)); }
    if (W.aim > .01) {
      const sh = this.pos('neck'), tgt = this.cop && !(this.vis || this.gone < 1.5) ? me.clone().addScaledVector(f, 4).setY(1.05) : L.clone(); if (!this.cop || this.vis) tgt.y -= .12; if (tgt.clone().sub(sh).normalize().dot(f) < .25) tgt.copy(me).addScaledVector(f, 4).setY(1.3); const d = tgt.sub(sh).normalize(), rf = this.cop, gp = sh.clone().addScaledVector(d, rf ? .30 : .50).addScaledVector(r, rf ? .12 : .05); gp.y -= rf ? .13 : .02;
      this.wq(this.b.sp1, new Q4().setFromAxisAngle(UP, -.16 * W.aim)); this.ik('ra', 'rf', 'rh', gp, r.clone().multiplyScalar(.7).addScaledVector(UP, -1), W.aim); this.ik('la', 'lf', 'lh', rf ? gp.clone().addScaledVector(d, .27).addScaledVector(r, -.05).addScaledVector(UP, .02) : gp.clone().addScaledVector(r, -.055).addScaledVector(UP, -.035).addScaledVector(d, -.01), r.clone().multiplyScalar(-.8).addScaledVector(UP, -1), W.aim);
      for (const [h, m] of [['rh', 'rm'], ['lh', 'lm']]) { const a = this.pos(h), b = this.pos(m); this.turn(this.b[h], b.sub(a), d, W.aim); }
      this.curl(.75 * W.aim, 'R'); this.curl(.65 * W.aim, 'L');
      if (this.prop && this.armed) { this.prop.visible = W.aim > .12; const hp = this.pos('rh'); this.prop.position.copy(hp).addScaledVector(d, .085).addScaledVector(r, -.035).addScaledVector(UP, .03); this.prop.lookAt(this.prop.position.clone().sub(d)); this.prop.rotateX((1 - W.aim) * -1.2 + (this.kick || 0)); this.kick = damp(this.kick || 0, 0, 12, dt); this.aimDir = d; }
    } else if (this.prop && this.armed) this.prop.visible = false;
    if (W.hands > .01) { const hd = this.pos('head'), u = this.pos('neck').sub(hd).negate().normalize(); for (const s of [1, -1]) { const k = s > 0 ? 'r' : 'l'; this.ik(k + 'a', k + 'f', k + 'h', hd.clone().addScaledVector(r, s * .13).addScaledVector(u, .085).addScaledVector(f, -.055), r.clone().multiplyScalar(s).addScaledVector(UP, .1), W.hands); const a = this.pos(k + 'h'), b = this.pos(k + 'm'); this.turn(this.b[k + 'h'], b.sub(a), r.clone().multiplyScalar(-s).addScaledVector(f, -.35).addScaledVector(u, .25), W.hands); } this.wq(this.b.neck, new Q4().setFromAxisAngle(r, -.26 * W.hands)); this.wq(this.b.head, new Q4().setFromAxisAngle(r, -.42 * W.hands + Math.sin(this.t * 1.7 + this.home.x) * .02)); }
    const lk = (this.st === 'warn' || this.st === 'fight') && this.vis ? .8 : 0; this.lk = damp(this.lk || 0, lk, 5, dt); if (this.lk > .01) { const hq = this.b.head.getWorldQuaternion(new Q4).multiply(this.hb), cur = new V3(0, 0, 1).applyQuaternion(hq), to = pl.eye.clone().sub(this.pos('head')).normalize(); if (to.dot(f) > .1) this.turn(this.b.head, cur, to, this.lk); }
    W.reach = damp(W.reach || 0, reach, 7, dt); if (W.reach > .01) for (const s of [1, -1]) { const k = s > 0 ? 'r' : 'l'; this.ik(k + 'a', k + 'f', k + 'h', new V3(2.60 + .27 * reg.t * .6, 1.03, -1.45).addScaledVector(r, s * .10), r.clone().multiplyScalar(s * .8).addScaledVector(UP, -1), W.reach); }
    if (W.belly > .01) { const p = this.pos('sp1').addScaledVector(f, .17).addScaledVector(r, .03); p.y -= .06; this.ik('ra', 'rf', 'rh', p, r.clone().addScaledVector(UP, -.6), W.belly); }
    this.shade();
  }
  shade() { const p = this.pos('pel', T0); this.shadow.position.set(p.x, .016, p.z); const h = p.y; this.shadow.scale.setScalar(h < .45 ? 1.5 : 1); if (this.drop) dropStep(this.drop); }
  // полиция: бежит по полю расстояний, ломает двери, стреляет очередями
  cStep(dt, dist) {
    const me = this.g.position; if (this.st === 'hurt' || this.st === 'dead') return { yaw: this.g.rotation.y }; let mv = null; if (this.delay > 0) { this.delay -= dt; return { yaw: this.g.rotation.y }; }
    if (this.st === 'idle') this.st = 'run';
    if (this.st === 'run') { const F = this.field || nav.toPl; mv = nav.dir(F, me); if (this.field && (!mv || nav.at(F, me) < 2.5 || (this.vis && dist < 3))) this.field = null; if (!this.field && this.vis && (dist < 2.2 || (dist < 8.5 && Math.hypot(me.x + 2.9, me.z + 5.3) > 1.25 && Math.hypot(me.x, me.z - 3.9) > 1.1))) { this.st = 'fight'; this.t = 0; this.nextShot = rnd(.25, .7); this.hold = rnd(1.5, 4); } }
    else if (this.gone > this.hold || (this.vis && dist > 10.5)) this.st = 'run';
    const sp = mv ? 3.3 : 0; this.sp = damp(this.sp || 0, sp, 6, dt); if (mv) (this.mv ??= new V3).lerp(mv, 1 - Math.exp(-9 * dt)).normalize(); if (this.sp > .1 && this.mv) { me.x += this.mv.x * this.sp * dt; me.z += this.mv.z * this.sp * dt; }
    for (const o of cops) if (o !== this && o.on && o.st !== 'dead') { const x = me.x - o.g.position.x, z = me.z - o.g.position.z, d = Math.hypot(x, z); if (d < .62 && d > 1e-3) { me.x += x / d * (.62 - d) * .3; me.z += z / d * (.62 - d) * .3; } }
    this.play(this.sp > .6 ? 'run' : 'idle', .22); if (this.act.run) this.act.run.timeScale = clamp(this.sp / 3.2, .5, 1.2); if (this.sp > 1 && (this.ft = (this.ft || 0) - dt) < 0) { this.ft = .33; sfx.stepAt(me.clone(), 1); }
    for (const D of [doors.staff, doors.yard, doors.front, doors.gate]) if (!D.open && Math.hypot(me.x - D.c.x, me.z - D.c.z) < 1.3) { openDoor(D, true); }
    if ((this.vis || this.gone < .5) && this.w.aim > .85 && !pl.dead) { this.nextShot -= dt; if (this.nextShot < 0 && this.vis) { this.fire(); this.burst = (this.burst || 0) + 1; if (this.burst >= 3) { this.burst = 0; this.nextShot = rnd(.7, 1.5); } else this.nextShot = .11; } }
    return { yaw: this.vis || this.gone < .6 ? Math.atan2(pl.pos.x - me.x, pl.pos.z - me.z) : this.mv ? Math.atan2(this.mv.x, this.mv.z) : this.g.rotation.y };
  }
  go(s) {
    if (this.st === s) return; this.st = s; this.t = 0; if (s === 'warn') { this.play('nervous', .3); say(this.name, pick(['Drop the weapon!', 'Gun down! Now!', 'Hands where I can see them!'])); } if (s === 'scared') { sfx.gasp(this.pos('head'), this.f0 || 500); if (Math.random() < .6) say(this.name, pick(['Please, take it all!', "Don't shoot!", 'Oh my God...'])); }
    if (s === 'hurt') { this.dropGun(); if (!this.cop) say(this.name, pick(["I'm down! I'm down!", 'My arm...', 'Okay! Okay!'])); }
  }
  dropGun() { if (!this.prop || !this.armed) return; this.armed = false; this.prop.visible = true; if (this.w.aim < .1) this.pos('rh', this.prop.position); this.drop = { o: this.prop, v: new V3(rnd(-.8, .8), 1.2, rnd(-.8, .8)), w: rnd(4, 9) }; }
  fire() {
    this.kick = .22; const p = this.prop.position.clone().addScaledVector(this.aimDir, this.cop ? .42 : .17); sfx.loud(p, this.cop); flashAt(p); this.shots++; const D = p.distanceTo(pl.eye), moving = pl.vel.length() > .8, ch = clamp(.82 - D * .07 - (moving ? .22 : 0) - (pl.crouch > .5 ? .1 : 0) - (this.cop ? .30 + (this.sp > 1 ? .12 : 0) : 0), .07, .8);
    const to = pl.eye.clone(); if (Math.random() < ch) hurtMe(this.cop ? 9 : 12, this.g.position); else { to.x += rnd(-.6, .6); to.y += rnd(-.3, .5); to.z += rnd(-.6, .6); } tracer(p, to); game.shotsFired = true;
  }
  hitTest(o, d) {    // капсулы по костям
    let best = null; const cap = (a, b, r, z, a2, b2) => { const p = this.pos(a), q = this.pos(b); if (a2) p.y += a2; if (b2) q.addScaledVector(q.clone().sub(p).normalize(), b2); const h = rayCap(o, d, p, q, r); if (h !== null && (!best || h < best.t)) best = { t: h, z }; };
    cap('neck', 'head', .112, 'head', .05, .12); cap('pel', 'neck', .165, 'body'); cap('la', 'lf', .06, 'arm'); cap('lf', 'lh', .055, 'arm'); cap('ra', 'rf', .06, 'arm'); cap('rf', 'rh', .055, 'arm'); cap('lt', 'lc', .095, 'leg'); cap('lc', 'lft', .07, 'leg'); cap('rt', 'rc', .095, 'leg'); cap('rc', 'rft', .07, 'leg'); return best;
  }
  hit(z, d, p, dist, base = 46) {    // 0 белый, 1 жёлтый, 2 красный
    if (this.st === 'dead') { this.push(d, p, 2.2); return null; } const dmg = Math.round(({ head: 3.5, body: 1, arm: .65, leg: .74 })[z] * base); this.hp -= dmg; this.flinch = 1; blood(p, d); sfx.flesh(p); let k = 0;
    if (z === 'head' || this.st === 'hurt' || (this.hp <= 0 && z === 'body')) k = 2; else if (this.hp <= 34 || (z === 'arm' && this.prop)) k = 1; if (k < 2 && this.st === 'dead') k = 2;
    if (k === 2) this.die(d, p); else if (k === 1) { this.hp = Math.max(this.hp, 15); this.go('hurt'); } else if (this.st === 'idle') this.react = 0; return { k, dmg: Math.min(100, dmg) };
  }
  die(d, p) {
    this.dropGun(); sfx.die(this.pos('head')); this.st = 'dead'; this.t = 0; this.root.updateMatrixWorld(true); const P = {}; for (const k of PJ) { const x = this.pos(k); if (k === 'head') x.addScaledVector(x.clone().sub(this.pos('neck')).normalize(), .1); P[k] = { p: x, o: x.clone(), r: RAD[k] }; }
    const C = BONES.map(([a, b]) => [P[a], P[b], P[a].p.distanceTo(P[b].p)]), min = [['la', 'lh'], ['ra', 'rh'], ['lt', 'lft'], ['rt', 'rft']].map(([a, b], i) => [P[a], P[b], (C.find(c => c[0] === P[a] && c[1] === P[['lf', 'rf', 'lc', 'rc'][i]])[2]) * (i > 1 ? .95 : .7)]);
    const q0 = {}; for (const k in this.b) if (this.b[k]) q0[k] = this.b[k].getWorldQuaternion(new Q4); this.rag = { P, C, min, q0, F0: this.frames(P), t: 0, pel0: this.pos('pel'), done: false, thud: false, dir: {} };
    for (const [k, a, b] of LIMB) this.rag.dir[k] = P[b].p.clone().sub(P[a].p).normalize(); const f = new V3(Math.sin(this.g.rotation.y), 0, Math.cos(this.g.rotation.y));
    for (const k in P) P[k].o.addScaledVector(d, -.006 * (k === 'head' || k === 'neck' || k === 'sp2' ? 2 : .6)).addScaledVector(f, k === 'lc' || k === 'rc' ? -.012 : 0); this.push(d, p, 5.5);
  }
  push(d, p, v) { if (!this.rag) return; this.rag.t = Math.min(this.rag.t, 3); this.rag.done = false; for (const k in this.rag.P) { const q = this.rag.P[k], w = Math.exp(-q.p.distanceToSquared(p) * 22); q.o.addScaledVector(d, -v * w / 60); } }
  frames(P) { const X = P.la.p.clone().sub(P.ra.p).normalize(), up = P.neck.p.clone().sub(P.sp2.p).normalize(), Z = new V3().crossVectors(X, up).normalize(), c = new Q4().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, new V3().crossVectors(Z, X), Z)); const X2 = P.lt.p.clone().sub(P.rt.p).normalize(), u2 = P.sp2.p.clone().sub(P.pel.p).normalize(), Z2 = new V3().crossVectors(X2, u2).normalize(); return { c, p: new Q4().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X2, new V3().crossVectors(Z2, X2), Z2)) }; }
  ragStep(dt) {
    const r = this.rag; if (r.done) return; r.t += dt; r.acc = Math.min((r.acc || 0) + dt, .06); while (r.acc >= 1 / 90) {
      r.acc -= 1 / 90; for (const k in r.P) { const q = r.P[k], v = q.p.clone().sub(q.o).multiplyScalar(r.t > 1.6 ? .955 : .992); q.o.copy(q.p); q.p.add(v); q.p.y -= 9.8 / 8100; }
      for (let i = 0; i < 9; i++) { for (const [a, b, L] of r.C) { const d = T0.copy(b.p).sub(a.p), l = d.length() || 1e-6; d.multiplyScalar((l - L) / l * .5); a.p.add(d); b.p.sub(d); } for (const [a, b, L] of r.min) { const d = T0.copy(b.p).sub(a.p), l = d.length() || 1e-6; if (l < L) { d.multiplyScalar((l - L) / l * .5); a.p.add(d); b.p.sub(d); } }
        for (const k in r.P) { const q = r.P[k]; if (q.p.y < q.r) { if (!r.thud && (k === 'sp2' || k === 'pel') && q.o.y - q.p.y > .012) { r.thud = true; sfx.fall(q.p); } q.p.y = q.r; q.o.x = lerp(q.o.x, q.p.x, .28); q.o.z = lerp(q.o.z, q.p.z, .28); } if (q.p.y < 1.05) for (const b of boxes) if (q.p.y < b.h && q.p.x > b.x0 - q.r && q.p.x < b.x1 + q.r && q.p.z > b.z0 - q.r && q.p.z < b.z1 + q.r) { const e = [q.p.x - b.x0 + q.r, b.x1 + q.r - q.p.x, q.p.z - b.z0 + q.r, b.z1 + q.r - q.p.z, b.h - q.p.y + .02], i = e.indexOf(Math.min(...e)); if (i === 0) q.p.x -= e[0]; else if (i === 1) q.p.x += e[1]; else if (i === 2) q.p.z -= e[2]; else if (i === 3) q.p.z += e[3]; else q.p.y += e[4]; } } }
    }
    const P = r.P, F = this.frames(P), dc = F.c.multiply(r.F0.c.clone().invert()), dp = F.p.multiply(r.F0.p.clone().invert()), set = (k, dq) => { const b = this.b[k]; b.quaternion.copy(b.parent.getWorldQuaternion(new Q4).invert().multiply(dq.clone().multiply(r.q0[k]))); b.updateMatrixWorld(true); };
    const pb = this.b.pel; pb.parent.updateWorldMatrix(true, false); pb.position.copy(pb.parent.worldToLocal(P.pel.p.clone())); set('pel', dp); set('sp', dp.clone().slerp(dc, .3)); set('sp1', dp.clone().slerp(dc, .65)); set('sp2', dc);
    for (const [k, a, b, base] of LIMB) { const D = base === 'c' ? dc : dp, was = r.dir[k].clone().applyQuaternion(D), now = P[b].p.clone().sub(P[a].p).normalize(); set(k, new Q4().setFromUnitVectors(was, now).multiply(D)); }
    if (r.t > 6) r.done = true;
  }
}
const LIMB = [['neck', 'neck', 'head', 'c'], ['head', 'neck', 'head', 'c'], ['la', 'la', 'lf', 'c'], ['lf', 'lf', 'lh', 'c'], ['ra', 'ra', 'rf', 'c'], ['rf', 'rf', 'rh', 'c'], ['lt', 'lt', 'lc', 'p'], ['lc', 'lc', 'lft', 'p'], ['rt', 'rt', 'rc', 'p'], ['rc', 'rc', 'rft', 'p']];

function rayCap(o, d, a, b, r) {
  const ba = b.clone().sub(a), oa = o.clone().sub(a), baba = ba.dot(ba), bard = ba.dot(d), baoa = ba.dot(oa), rdoa = d.dot(oa), oaoa = oa.dot(oa), A_ = baba - bard * bard; let B = baba * rdoa - baoa * bard, C = baba * oaoa - baoa * baoa - r * r * baba, h = B * B - A_ * C;
  if (h >= 0) { const t = (-B - Math.sqrt(h)) / A_, y = baoa + t * bard; if (y > 0 && y < baba && t > 0) return t; const oc = y <= 0 ? oa : o.clone().sub(b); B = d.dot(oc); C = oc.dot(oc) - r * r; h = B * B - C; if (h > 0) { const q = -B - Math.sqrt(h); return q > 0 ? q : null; } } return null;
}
let blobTex; function blob(s) { if (!blobTex) { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 2, 32, 32, 32); g.addColorStop(0, 'rgba(0,0,0,.72)'); g.addColorStop(.45, 'rgba(0,0,0,.38)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); blobTex = new THREE.CanvasTexture(c); } const m = new THREE.Mesh(new THREE.PlaneGeometry(s * 2, s * 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false })); m.renderOrder = -1; return m; }
function guardGun() { const g = new THREE.Group(), i = new THREE.Group(); for (const n of ['g_frame', 'g_slide', 'g_mag']) { const m = A.gp[n].clone(); i.add(m); } i.position.set(0, .0, 0); g.add(i); return g; }
function copGun() { const g = new THREE.Group(), i = new THREE.Group(); for (const n of ['g_m4frame', 'g_m4mag']) i.add(A.gp[n].clone()); g.add(i); return g; }
function dropStep(d) { if (d.done) return; const dt = game.dt, o = d.o; d.v.y -= 9.8 * dt; o.position.addScaledVector(d.v, dt); o.rotateZ(d.w * dt); if (o.position.y < .02) { o.position.y = .02; if (d.v.y < -1) { d.v.y *= -.25; d.v.x *= .5; d.v.z *= .5; sfx.metal(o.position); } else { d.done = true; o.rotation.set(0, o.rotation.y, Math.PI / 2); } } }

/* ---------- 7 витрины, украшения, осколки ---------- */
const cases = [], loot = []; const NAMES = { necklace: ['NECKLACE', 1800, 3400], watch: ['WATCH', 900, 2600], ring: ['RING', 700, 1900], bracelet: ['BRACELET', 600, 1500] };
function buildCases() {
  const get = n => A.room.scene.getObjectByName(n), LM = {
    p_gold: [[.80, .55, .23], 1, .18], p_steel: [[.72, .72, .74], 1, .18], p_steel2: [[.5, .5, .52], 1, .3], p_dial: [[.02, .05, .13], 0, .15], p_diamond: [[.92, .95, 1], .75, .03], p_sapphire: [[.02, .07, .5], .55, .05], p_emerald: [[.01, .30, .12], .55, .05], p_velvet: [[.15, .145, .165], 0, .85], p_box: [[.05, .02, .025], 0, .4]
  }, mats = {}; for (const k in LM) { const [c, m, r] = LM[k]; mats[k] = new THREE.MeshStandardMaterial({ metalness: m, roughness: r, envMap: A.env, envMapIntensity: m ? 4.2 : 2.2, name: k }); mats[k].color.setRGB(...c); if (!m) { mats[k].emissive.copy(mats[k].color).multiplyScalar(1.1); } else { mats[k].emissive.copy(mats[k].color).multiplyScalar(.10); } }
  const proto = n => { const o = get(n); o.traverse(m => { if (m.isMesh) m.material = mats[m.material.name] || m.material; }); return o; };
  const PR = {}; for (const k in NAMES) PR[k] = [proto('B_' + k), proto('L_' + k)]; const kinds = ['necklace', 'watch', 'ring', 'bracelet'];
  A.info.cases.forEach((c, i) => {
    const g = new THREE.Group(); g.position.set(c.x, c.deck, -c.y); g.rotation.y = c.rot; sLive.add(g); const n = c.L > 1.4 ? 5 : 4, C = { i, g, L: c.L, deck: c.deck, top: c.top, x: c.x, z: -c.y, broken: false, pane: get('case' + i), items: [], f: new V3(Math.sin(c.rot), 0, Math.cos(c.rot)) };
    for (let k = 0; k < n; k++) {
      const kind = kinds[(k + i) % 4], h = new THREE.Group(); h.position.set((k - (n - 1) / 2) * (c.L - .22) / (n - 1), 0, .02 + (k % 2 ? .07 : -.04)); h.position.x += rnd(-.016, .016); h.position.z += rnd(-.02, .02); h.rotation.y = rnd(-.2, .2); h.scale.setScalar(1.12); const b = PR[kind][0].clone(), l = PR[kind][1].clone(); b.position.set(0, 0, 0); l.position.set(0, 0, 0); h.add(b, l); const s = blob(.075); s.position.y = .001; h.add(s); g.add(h);
      const v = Math.round(rnd(NAMES[kind][1], NAMES[kind][2]) / 50) * 50, it = { C, h, l, kind, v, taken: false }; C.items.push(it); loot.push(it);
    }
    C.gm = glassMat(.16); C.pane.traverse(m => { if (m.isMesh) m.material = C.gm; }); sGlass.add(C.pane); cases.push(C);
  });
}
const bits = [];    // осколки, гильзы, искры
const shardGeo = () => { const g = new THREE.BufferGeometry(), s = rnd(.018, .075), a = rnd(6.3); const p = []; for (let i = 0; i < 3; i++)p.push(Math.cos(a + i * 2.09 + rnd(-.4, .4)) * s, 0, Math.sin(a + i * 2.09 + rnd(-.4, .4)) * s); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3)); return g; };
let shardMat, shardPool = []; function shardM() { if (!shardMat) { shardMat = glassMat(.42); shardMat.color.setRGB(.10, .16, .16); shardMat.envMapIntensity = 2.6; for (let i = 0; i < 10; i++)shardPool.push(shardGeo()); } return shardMat; }
function smash(C, p, d) {
  if (C.broken) return; C.broken = true; C.pane.visible = false; sfx.glass(p); shake(.5); alarm(); const ry = C.g.rotation.y;
  for (let i = 0; i < 64; i++) { const m = new THREE.Mesh(pickS(), shardM()); const lx = rnd(-C.L / 2 + .04, C.L / 2 - .04), top = i < 46, lz = top ? rnd(-.27, .27) : .3, y = top ? C.top : rnd(C.deck + .03, C.top); m.position.set(C.x + Math.cos(ry) * lx + Math.sin(ry) * lz, y, C.z - Math.sin(ry) * lx + Math.cos(ry) * lz); m.rotation.set(top ? 0 : 1.57, rnd(6), 0); const k = Math.exp(-m.position.distanceToSquared(p) * 9); sGlass.add(m); bits.push({ o: m, v: d.clone().multiplyScalar(1.5 * k).add(new V3(rnd(-.5, .5), top ? rnd(-.4, .9 * k + .1) : rnd(.6), rnd(-.5, .5))).addScaledVector(C.f, top ? rnd(0, .5) : rnd(.3, 1.3)), w: new V3(rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)), C, kind: 0, t: 0 }); }
}
const pickS = () => (shardM(), pick(shardPool));
function bitsStep(dt) {
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i], o = b.o; b.t += dt; if (b.life && b.t > b.life) { o.parent?.remove(o); bits.splice(i, 1); continue; } if (b.rest) continue; b.v.y -= (b.gy ?? 9.8) * dt; o.position.addScaledVector(b.v, dt); if (b.w) { o.rotation.x += b.w.x * dt; o.rotation.y += b.w.y * dt; o.rotation.z += b.w.z * dt; }
    if (b.fade) { o.material.opacity = b.fade * (1 - b.t / b.life); o.scale.addScalar(dt * (b.grow || 0)); continue; }
    let fl = .008; if (b.C) { const c = b.C, dx = o.position.x - c.x, dz = o.position.z - c.z, a = c.g.rotation.y, lx = Math.cos(a) * dx - Math.sin(a) * dz, lz = Math.sin(a) * dx + Math.cos(a) * dz; if (Math.abs(lx) < c.L / 2 - .03 && Math.abs(lz) < .27 && o.position.y > c.deck - .12) fl = c.deck + .004; }
    if (o.position.y < fl) { o.position.y = fl; if (b.v.y < -.9) { b.v.y *= -.28; b.v.x *= .55; b.v.z *= .55; if (b.kind === 1 && !b.snd) { b.snd = 1; sfx.shell(); } } else { b.rest = true; o.rotation.x = b.kind === 1 ? Math.PI / 2 : rnd(-.08, .08); o.rotation.z = rnd(-.08, .08); } }
  } while (bits.length > 520) { const b = bits.shift(); b.o.parent?.remove(b.o); }
}
let puffTex; function puff(p, col, op, life, grow, size, v) { if (!puffTex) { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); for (let i = 0; i < 26; i++) { const a = rnd(6.3), r = rnd(15), q = x.createRadialGradient(32 + Math.cos(a) * r, 32 + Math.sin(a) * r, 0, 32 + Math.cos(a) * r, 32 + Math.sin(a) * r, 14); q.addColorStop(0, 'rgba(255,255,255,.16)'); q.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = q; x.fillRect(0, 0, 64, 64); } puffTex = new THREE.CanvasTexture(c); } const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffTex, color: col, transparent: true, opacity: op, depthWrite: false, rotation: rnd(6) })); s.position.copy(p); s.scale.setScalar(size); sGlass.add(s); bits.push({ o: s, v: v || new V3, gy: 0, life, fade: op, grow, t: 0 }); }
const blood = (p, d) => { for (let i = 0; i < 4; i++)puff(p.clone().addScaledVector(d, rnd(-.05, .06)), 0x5a0a08, .75, rnd(.22, .4), .75, rnd(.05, .11), d.clone().multiplyScalar(rnd(.2, 1.3)).add(new V3(rnd(-.35, .35), rnd(-.2, .5), rnd(-.35, .35)))); };
const holes = []; let holeTex; function hole(p, n) { if (!holeTex) { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 1, 32, 32, 30); g.addColorStop(0, 'rgba(6,5,5,1)'); g.addColorStop(.24, 'rgba(12,10,9,.96)'); g.addColorStop(.34, 'rgba(120,108,96,.62)'); g.addColorStop(.62, 'rgba(80,70,62,.2)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); holeTex = new THREE.CanvasTexture(c); } const m = new THREE.Mesh(new THREE.PlaneGeometry(.045, .045), new THREE.MeshBasicMaterial({ map: holeTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 })); m.position.copy(p).addScaledVector(n, .002); m.lookAt(p.clone().add(n)); m.rotateZ(rnd(6)); sLive.add(m); holes.push(m); if (holes.length > 40) sLive.remove(holes.shift()); }
let flashL, flashS; function flashAt(p) { flashL.position.copy(p); flashL.intensity = 9; flashS.position.copy(p); flashS.visible = true; flashS.material.rotation = rnd(6); flashS.scale.setScalar(rnd(.22, .34)); flashT = .045; } let flashT = 0;
const trMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3.6, 2), transparent: true, opacity: .5, depthWrite: false }); function tracer(a, b) { const L = a.distanceTo(b), m = new THREE.Mesh(new THREE.BoxGeometry(.006, .006, Math.min(L, 2.2)), trMat.clone()); m.position.copy(a).lerp(b, .5); m.lookAt(b); sGlass.add(m); bits.push({ o: m, v: b.clone().sub(a).normalize().multiplyScalar(40), gy: 0, life: .05, fade: .5, t: 0 }); }

/* ---------- 8 оружие от первого лица ---------- */
const view = { root: new THREE.Group(), g: null, left: null, slide: null, mag: null, sl: 0, back: 0, backV: 0, sw: new THREE.Vector2(), show: 0, ads: 0, bob: 0, act: null, held: null, sets: {} };
// характеристики оружия: магазин, запас, пауза между выстрелами, урон, отдача, положение у бедра и в прицеле
const GUNS = {
  usp: { name: 'USP-S', parts: ['g_frame', 'g_slide', 'g_supp'], mag: 'g_mag', left: 'a_left', cap: 12, res: 36, gap: .165, dmg: 46, fall: [6, 16, .7], kick: .9, rc: { p: 1.5, y: .35, k: 9, z: .075, r: .20, j: 1.0 }, rel: 2.05, up: .34, snd: 'shot', hip: new V3(.098, -.112, -.365), ads: new V3(0, -.0655, -.27), mz: -.62, fov: 46 },
  m4: { name: 'M4A1-S', auto: 1, parts: ['g_m4frame', 'g_m4framex', 'g_m4supp'], mag: 'g_m4mag', left: 'a_leftm4', cap: 25, res: 75, gap: .1, dmg: 42, fall: [14, 28, .85], kick: .42, rc: { p: .40, y: .13, k: 7.5, z: .060, r: .075, j: .55 }, rel: 2.6, up: .50, snd: 'm4', hip: new V3(.105, -.150, -.300), ads: new V3(0, -.122, -.185), mz: -.85, fov: 42, dot: 1 },
  mp7: { name: 'MP7', auto: 1, parts: ['g_smframe', 'g_smframex'], mag: 'g_smmag', left: 'a_leftsm', cap: 30, res: 90, gap: .066, dmg: 38, fall: [3.5, 10, .42], kick: .55, rc: { p: .78, y: .42, k: 9.5, z: .085, r: .11, j: 1.25 }, rel: 2.2, up: .42, snd: 'mp7', loud: 1, hip: new V3(.100, -.135, -.330), ads: new V3(0, -.105, -.215), mz: -.60, fov: 44, dot: 1 }
};
function buildView() {
  const G = n => (A.gp ??= {})[n] ??= A.gun.scene.getObjectByName(n), M = (c, r, m, e = 1.2) => { const q = new THREE.MeshStandardMaterial({ roughness: r, metalness: m, envMap: A.env, envMapIntensity: e }); q.color.setRGB(...c); q.userData.e = e; q.userData.gun = 1; tintM.push(q); return q; };
  const mt = { glove: M([.022, .020, .020], .52, 0, .9), slide: M([.055, .057, .062], .30, .85), gunblk: M([.04, .041, .044], .36, .7), polymer: M([.018, .018, .019], .58, 0, .8), gsteel: M([.5, .5, .51], .22, 1), dotw: new THREE.MeshBasicMaterial({ color: new THREE.Color(.75, 1.3, .75) }), supp: M([.03, .03, .033], .40, .6), lens: view.lens = new THREE.MeshStandardMaterial({ color: 0x0c2a30, roughness: .06, metalness: .2, envMap: A.env, envMapIntensity: 1.5, transparent: true, opacity: .9, depthWrite: false, side: THREE.DoubleSide }) };
  mt.gunblk.normalMap = mt.supp.normalMap = mt.polymer.normalMap = A.plaster_n; for (const k of ['gunblk', 'supp', 'polymer']) mt[k].normalScale.set(.10, .10);
  A.gun.scene.traverse(m => { if (!m.isMesh) return; const n = m.material.name; if (mt[n]) m.material = mt[n]; else { m.material.envMap = A.env; m.material.envMapIntensity = m.material.userData.e = .8; m.material.userData.gun = 1; tintM.push(m.material); m.material.color.setRGB(.8, .8, .8); m.material.metalness = 0; } m.frustumCulled = false; });
  for (const k in GUNS) { const D = GUNS[k], g = new THREE.Group(); G('a_right'); for (const n of D.parts) g.add(k === 'usp' ? G(n) : G(n)); const S = view.sets[k] = { g, left: G(D.left), mag: G(D.mag), slide: k === 'usp' ? G('g_slide') : null }; g.add(S.left, S.mag, G('a_right').clone()); g.visible = false; view.root.add(g); }
  sView.add(view.root); arm.build();
  view.hemi = new THREE.HemisphereLight(0xffe3c4, 0x33251c, .9); sView.add(view.hemi); const k = view.key = new THREE.DirectionalLight(0xffd9b0, 1.15); k.position.set(.6, 1.4, .3); sView.add(k); const b = new THREE.DirectionalLight(0xbfd6ff, .35); b.position.set(-1, .2, -.6); sView.add(b);
  view.fl = new THREE.PointLight(0xffc27a, 0, 2, 2); view.fl.position.set(.05, 0, -.75); sView.add(view.fl);
}
function hold(k) { const v = view; wpn.k = k; wpn.d = GUNS[k]; for (const n in v.sets) v.sets[n].g.visible = n === k; Object.assign(v, v.sets[k]); v.lock = false; $('gn').textContent = wpn.d.name; hudAmmo(); }
// живая левая рука: скелет, IK от плеча к предмету, пальцы сжимаются на вещи
const arm = {
  g: new THREE.Group(), b: {}, q: [], base: new V3(-.24, -.29, .02),
  build() {
    this.g.add(A.arm.scene); this.g.rotation.y = Math.PI; view.root.add(this.g); const rep = (t, k) => { const c = t.clone(); c.repeat.set(k, k); c.needsUpdate = true; return c; }; A.sleeve_c.wrapS = A.sleeve_c.wrapT = THREE.RepeatWrapping;
    this.g.traverse(o => { const n = o.name.replace(/^Bip01[_ ]/, '').replace(/ /g, '_'); if (/^L_/.test(n)) { this.b[n.slice(2)] = o; this.q.push([o, o.quaternion.clone()]); } if (o.isMesh) { o.frustumCulled = false; const gl = /glove/.test(o.material.name), m = o.material = new THREE.MeshStandardMaterial({ envMap: A.env, envMapIntensity: gl ? .75 : .7, roughness: gl ? .55 : .85, metalness: 0 }); if (gl) { m.color.setRGB(.020, .018, .017); m.normalMap = rep(A.plaster_n, 9); m.normalScale.set(.5, .5); } else { m.map = A.sleeve_c; m.normalMap = A.sleeve_n; m.color.setRGB(1.15, 1.1, 1.05); } m.userData.e = m.envMapIntensity; m.userData.gun = 1; tintM.push(m); } });
    this.g.visible = false; this.c2 = cloneRig(this.g); this.c2.visible = true; this.q2 = []; const nm = this.q.map(([o]) => o.name), by = {}; this.c2.traverse(o => { by[o.name] = o; if (o.isMesh) o.frustumCulled = false; }); this.q2 = nm.map(n => by[n]); this.m.add(this.c2); this.m.visible = false; view.root.add(this.m);
  },
  m: new THREE.Group(), dig: [0, 0, 0, 0], tip2: new V3(), hist: [],
  twin(cx, dy, lag) {     // правая рука: зеркало левой, пальцы с опозданием
    if (!this.c2) return; this.m.visible = true; this.m.scale.set(-1, 1, 1); this.m.position.set(2 * cx, dy, 0); this.c2.position.copy(this.g.position); this.c2.quaternion.copy(this.g.quaternion); const now = this.q.map(([o]) => o.quaternion.clone()); this.hist.push([clock, now]); while (this.hist.length > 2 && this.hist[1][0] < clock - lag) this.hist.shift(); const old = lag ? this.hist[0][1] : now; this.q2.forEach((o, i) => o.quaternion.copy(/Finger/.test(o.name) ? old[i] : now[i])); this.tip2.set(2 * cx - this.tip.x, this.tip.y + dy, this.tip.z);
  },
  p(k) { return this.b[k].getWorldPosition(new V3); }, rot(k, q) { Person.prototype.wq(this.b[k], q); },
  pose(tip, grip, flat = 0) { this.solve(tip, grip, flat); const e = tip.clone().sub(this.tip); this.solve(tip.clone().add(e), grip, flat); },
  solve(tip, grip, flat = 0) {     // tip: точка, куда должны прийти кончики пальцев
    const g = this.g; g.visible = true; for (const [o, q] of this.q) o.quaternion.copy(q); view.root.updateMatrixWorld(true); const M = view.root.matrixWorld, w = v => v.clone().applyMatrix4(M), base = this.base.clone(), iq = cam.quaternion.clone().invert(), fh = new V3(-Math.sin(pl.yaw), 0, -Math.cos(pl.yaw)), rt = new V3(-fh.z, 0, fh.x), want = (flat === 2 ? fh.clone().multiplyScalar(.66).addScaledVector(UP, .66).addScaledVector(rt, .26) : flat ? fh.clone().multiplyScalar(.96).addScaledVector(UP, -.16).addScaledVector(rt, .20) : fh.clone().multiplyScalar(.90).addScaledVector(UP, -.48).addScaledVector(rt, .16)).normalize().applyQuaternion(iq), up = (flat === 2 ? UP.clone().multiplyScalar(.70).addScaledVector(fh, -.70).addScaledVector(rt, .12) : flat ? UP.clone().multiplyScalar(1).addScaledVector(fh, .16).addScaledVector(rt, -.12) : UP.clone().multiplyScalar(.75).addScaledVector(fh, .62).addScaledVector(rt, .12)).normalize().applyQuaternion(iq), wr = tip.clone().addScaledVector(want, -.135).addScaledVector(up, .045); const far = wr.distanceTo(base); if (far > .52) base.add(wr.clone().sub(base).setLength(far - .52)); g.position.set(0, 0, 0); g.updateMatrixWorld(true); const sh = view.root.worldToLocal(this.p('UpperArm')); g.position.copy(base.sub(sh)); g.updateMatrixWorld(true);
    const T = w(wr), P = new V3(-.45, -1, .1); Person.prototype.ik.call({ pos: (k, out = new V3) => this.b[{ a: 'UpperArm', f: 'Forearm', h: 'Hand' }[k]].getWorldPosition(out), turn: (b, f, t) => { QA.setFromUnitVectors(f.clone().normalize(), t.clone().normalize()); Person.prototype.wq(b, QA); }, b: { a: this.b.UpperArm, f: this.b.Forearm } }, 'a', 'f', 'h', T, P, 1);
    const ax = () => this.p('Hand').sub(this.p('Forearm')).normalize(), nrm = () => { const d = this.p('Finger2').sub(this.p('Hand')); return d.cross(this.p('Finger4').sub(this.p('Finger1'))).normalize(); };
    { const a = ax(), n = nrm(), u = up.clone().addScaledVector(a, -up.dot(a)).normalize(), m = n.clone().addScaledVector(a, -n.dot(a)).normalize(), an = Math.atan2(new V3().crossVectors(m, u).dot(a), m.dot(u)); this.rot('Forearm', new Q4().setFromAxisAngle(a, an * .55)); this.rot('Hand', new Q4().setFromAxisAngle(a, an * .45)); }
    { const d = this.p('Finger2').sub(this.p('Hand')).normalize(), u0 = 0; QA.setFromUnitVectors(d, want); this.rot('Hand', QA); const n = nrm(), u = up.clone().addScaledVector(want, -up.dot(want)).normalize(); QA.setFromAxisAngle(want, Math.atan2(new V3().crossVectors(n, u).dot(want), n.dot(u))); this.rot('Hand', QA); }
    const cx = this.p('Finger4').sub(this.p('Finger1')).normalize(), C = [[.30, .42, .26], [.34, .50, .30], [.42, .56, .34], [.50, .62, .38]]; for (let f = 1; f < 5; f++)['', '1', '2'].forEach((x, j) => this.rot('Finger' + f + x, new Q4().setFromAxisAngle(cx, flat === 2 ? (f === 1 ? [.16, .10, .06][j] : [1.15, 1.45, .8][j]) : flat ? [.34 + this.dig[f - 1] * .30, .62, .40][j] + (j ? 0 : [.04, 0, .02, .10][f - 1]) : CURL * C[f - 1][j] * lerp(.45, 1.7, grip))));
    const td = (flat === 2 ? fh.clone().multiplyScalar(.62).addScaledVector(UP, .52).addScaledVector(rt, .42) : flat ? fh.clone().multiplyScalar(.70).addScaledVector(UP, -.30).addScaledVector(rt, .62) : fh.clone().multiplyScalar(.75).addScaledVector(UP, -.75).addScaledVector(rt, .35)).normalize(); ['', '1', '2'].forEach((x, j) => { const a = this.p('Finger0' + x), b = j < 2 ? this.p('Finger0' + (j + 1)) : null; if (b) { QA.setFromUnitVectors(b.sub(a).normalize(), td); QA.slerp(QB.identity(), 1 - lerp(.45, .8, grip)); this.rot('Finger0' + x, QA); } });
    this.tip = view.root.worldToLocal(flat === 2 ? this.p('Finger12').multiplyScalar(1.9).addScaledVector(this.p('Finger11'), -.9) : flat ? this.p('Finger12').add(this.p('Finger22')).add(this.p('Finger32')).multiplyScalar(1 / 3) : this.p('Finger12').add(this.p('Finger02')).multiplyScalar(.5));
  }
}; const CURL = .42;
const LOW = new V3(.12, -.42, -.22);
const wpn = { k: 'usp', d: GUNS.usp, all: {}, next: 0, rel: 0, drawn: false, to: null, get mag() { return this.all[this.k].mag; }, set mag(v) { this.all[this.k].mag = v; }, get res() { return this.all[this.k].res; }, set res(v) { this.all[this.k].res = v; } };
function viewStep(dt, t) {
  const v = view, a = v.act, D = wpn.d, want = wpn.drawn && !pl.dead && !wpn.to && a?.kind !== 'work' ? 1 : 0; v.show = damp(v.show, want, want ? 7 : 11, dt); if (wpn.to && v.show < .06) { hold(wpn.to); wpn.to = null; sfx.draw(); } const adsOn = want && inp.aim && !a && !wpn.rel && v.show > .85; v.ads = clamp(v.ads + (adsOn ? dt / D.up : -dt / (D.up * .9)), 0, 1); const e = v.ads * v.ads * v.ads * (v.ads * (v.ads * 6 - 15) + 10), arc = Math.sin(Math.PI * e), set = Math.sin(Math.PI * sat((v.ads - .72) / .28)) * (adsOn ? 1 : 0); v.e = e; v.lens.opacity = lerp(.93, .05, sat((e - .35) / .5)); v.lens.envMapIntensity = lerp(1.5, .15, e);
  { const n = Math.max(1, Math.ceil(dt / .006)), h = dt / n, K = D.auto ? 760 : 420, C = D.auto ? 34 : 26; for (let i = 0; i < n; i++) { v.backV += (-v.back * K - v.backV * C) * h; v.back += v.backV * h; } } rcStep(dt); v.sl = Math.max(0, v.sl - dt * 11); const slide = v.lock ? 1 : Math.sin(sat(v.sl) * Math.PI); if (v.slide) v.slide.position.z = slide * .036;
  const sp = pl.vel.length(), bw = sat(sp / 1.6) * (1 - .82 * e); v.sw.x = damp(v.sw.x, clamp(-pl.dyaw * .9, -.05, .05), 9, dt); v.sw.y = damp(v.sw.y, clamp(pl.dpit * .9, -.04, .04), 9, dt);
  const p = v.g.position.copy(D.hip).lerp(D.ads, e); p.y -= .016 * arc; p.x += .010 * arc; p.z += .022 * arc + .006 * set; p.y -= .3 * (1 - ease(v.show)); p.x += Math.sin(pl.bob) * .0085 * bw + v.sw.x * (1 - .7 * e); p.y += -Math.abs(Math.cos(pl.bob)) * .009 * bw + Math.sin(t * 1.25) * .0016 * (1 - .6 * e) + v.sw.y * (1 - .7 * e); p.x += Math.sin(t * .8) * .0012; p.z += v.back * D.rc.z * (1 - .25 * e) + pl.run * .03; p.x += RC.x[0] * .010 * (1 - .5 * e); p.y += RC.x[1] * .006 * (1 - .4 * e); p.y -= pl.run * .05;
  const r = v.g.rotation; r.set((1 - v.show) * -1.0 + v.back * D.rc.r * (1 - .6 * e) - pl.run * .32, (1 - e) * .035 + v.sw.x * 1.1 + pl.run * .28, (1 - e) * -.03 + v.sw.x * 1.6 + pl.side * -.05); r.z -= .13 * arc; r.z += RC.x[2] * .05 * (1 - .55 * e); r.y += RC.x[0] * .022 * (1 - .6 * e); r.x += .045 * arc; r.y += .05 * arc; v.left.position.set(0, 0, 0); v.left.rotation.set(0, 0, 0); v.mag.position.set(0, 0, 0); v.mag.visible = true; v.left.visible = true; arm.g.visible = arm.m.visible = false; mov.pick2 && (mov.pick2.visible = false);
  if (wpn.rel > 0) {     // перезарядка
    const T = D.rel, k = 1 - wpn.rel / T, up = ease(k / .14) * (1 - ease((k - .86) / .14)); r.z += up * (D.auto ? .34 : .42); r.x += up * (D.auto ? .03 : .18); p.y += up * .02; p.x -= up * .02;
    const out = ease((k - .12) / .13), back = ease((k - .40) / .22); const y = -.34 * out * (1 - back); v.left.position.set(-.02 * up, y - .035 * up * (1 - back * .5), .05 * out * (1 - back)); if (k > .13 && k < .62) { v.mag.position.y = -.36 * out * (1 - back); v.mag.visible = !(k > .27 && k < .40); }
    if (k > .13 && !wpn.s1) { wpn.s1 = 1; sfx.magOut(); } if (k > .60 && !wpn.s2) { wpn.s2 = 1; sfx.magIn(); v.backV -= 1.2; } if (k > .78 && !wpn.s3) { wpn.s3 = 1; if (v.lock) { v.lock = false; v.sl = .5; } sfx.rack(); }
    wpn.rel -= dt; if (wpn.rel <= 0) { const n = Math.min(D.cap - wpn.mag, wpn.res); wpn.mag += n; wpn.res -= n; wpn.rel = 0; hudAmmo(); }
  }
  if (a) {
    a.t += dt; const k = a.t / a.T;
    if (a.kind === 'smash') { const up = ease(k / .34) * (1 - ease((k - .37) / .10)), hit = ease((k - .37) / .10) * (1 - ease((k - .55) / .40)); v.left.visible = false; p.lerp(T0.set(.10, .06, -.27), up); r.x += up * .75; r.z += up * -.35; p.lerp(T0.set(.0, -.15, -.52), hit); r.x += hit * -.95; r.z += hit * .30; r.y += hit * .4; pl.nod = hit * .055 - up * .03; if (k > .44 && !a.did) { a.did = 1; const P = a.C.g.position.clone(); P.y = a.C.top; const q = pl.eye.clone().addScaledVector(pl.look, .8); P.x = q.x; P.z = q.z; smash(a.C, P, pl.look.clone().setY(-.4)); v.backV += 3; } if (k > .2 && !a.w) { a.w = 1; sfx.whoosh(); } }
    if (a.kind === 'take') {   // левая рука тянется к предмету и убирает его в сумку
      p.x += .045 * Math.sin(sat(k) * Math.PI); p.y -= .035 * Math.sin(sat(k) * Math.PI); v.left.visible = false; const s = a.it.h.getWorldPosition(new V3); s.y += a.it.kind === 'necklace' ? .13 : a.it.kind === 'watch' ? .09 : .055; const c = s.applyMatrix4(cam.matrixWorldInverse), K = Math.tan(vcam.fov * Math.PI / 360) / Math.tan(cam.fov * Math.PI / 360), tgt = new V3(c.x * K, c.y * K, c.z); tgt.setLength(Math.min(tgt.length(), .60)); if (!a.at) a.at = tgt.clone(); if (k < .5) a.at.lerp(tgt, .5);
      const go = ease(k / .40), bk = ease((k - .56) / .40), from = T1.set(-.20, -.50, -.22), pos = from.clone().lerp(a.at, go); pos.lerp(T0.set(-.10, -.52, -.20), bk); pos.y += Math.sin(go * Math.PI) * .07 * (1 - bk) + Math.sin(bk * Math.PI) * .05; const grip = ease((k - .38) / .12); arm.pose(pos, grip); pl.nod = Math.sin(sat(k) * Math.PI) * .045;
      if (k > .49 && !a.did) { a.did = 1; sfx.take(); a.it.taken = true; const h = a.it.l; h.visible = false; const c2 = h.clone(); c2.visible = true; const bb = new THREE.Box3().setFromObject(h), q = new V3(); h.updateWorldMatrix(true, false); bb.setFromObject(h); bb.getCenter(q); a.off = h.worldToLocal(q).negate(); view.root.add(c2); c2.scale.setScalar(.8); a.off.multiplyScalar(.8); v.held = c2; } if (v.held) { v.held.rotation.set(.25 + bk * .4, .3, .1); v.held.position.copy(arm.tip).add(T0.copy(a.off).applyEuler(v.held.rotation)); v.held.position.y -= .018; } if (k > .86 && !a.m) { a.m = 1; sfx.zip(); game.money += a.it.v; game.jew += a.it.v; game.got++; sfx.cash(); if (v.held) { view.root.remove(v.held); v.held = null; } }
    }
    if (a.kind === 'work') {   // работа левой рукой: замок, щиток, клавиатура, сейф, дверь
      v.left.visible = false; const tg = a.at.clone(); if (a.jig) { tg.x += Math.sin(a.t * a.jig) * .012; tg.y += Math.sin(a.t * a.jig * 1.7 + 1) * .012; } const c = tg.applyMatrix4(cam.matrixWorldInverse), K = Math.tan(vcam.fov * Math.PI / 360) / Math.tan(cam.fov * Math.PI / 360), g2 = new V3(c.x * K, c.y * K, c.z); g2.setLength(Math.min(g2.length(), .58));
      const go = ease(a.t / .5), bk = ease((a.t - a.T + (a.hold ? .55 : .35)) / (a.hold ? .55 : .35)), busy = a.t > .55 && a.t < a.T - .4, rest = T0.set(-.24, -.52, -.20).clone(), put = p => new V3(-.22, -.50, -.22).lerp(p, go).lerp(rest, bk); if (a.tick && busy && (a.nt = (a.nt ?? 0) - dt) < 0) { a.nt = a.every?.() ?? rnd(.09, .34); a.tick(); a.hit = true; }
      if (a.keys) {     // две руки на клавиатуре, пальцы бьют по очереди
        const D_ = arm.dig; for (let f = 0; f < 4; f++) D_[f] = damp(D_[f], 0, 15, dt); if (a.hit) { a.hit = false; let f = Math.random() * 4 | 0; if (f === a.lf) f = (f + 1) % 4; a.lf = f; D_[f] = 1; a.dx = rnd(-.012, .012); a.dz = rnd(-.008, .008); } a.sx = damp(a.sx || 0, a.dx || 0, 7, dt); a.sz = damp(a.sz || 0, a.dz || 0, 7, dt);
        const p = g2.clone(); p.x += -.075 + a.sx; p.y += .012 + Math.sin(a.t * 3.1) * .002; p.z += a.sz; arm.pose(put(p), .2, 1); arm.twin(g2.x, 0, .17);
      } else if (a.lock) {     // левая рука водит отмычкой, правая держит натяжитель
        if (a.hit) { a.hit = false; a.tw = rnd(-1, 1); a.pu = rnd(.3, 1); } a.tw2 = damp(a.tw2 || 0, a.tw || 0, 16, dt); a.pu = damp(a.pu || 0, 0, 9, dt); const dir = g2.clone().normalize(), L = g2.length(), slow = Math.sin(a.t * 2.3) * .004 * (busy ? 1 : 0), p = dir.clone().multiplyScalar(L - .088 + slow + a.pu * .007); p.x += -.022 + a.tw2 * .003; p.y += .010 + a.tw2 * .004; arm.pose(put(p), .75); arm.twin(g2.x + .004, -.030, .0);
        const aim = (o, tip, tx, ty, roll) => { o.position.copy(tip); o.lookAt(view.root.localToWorld(new V3(g2.x + tx, g2.y + ty, g2.z))); o.rotateY(Math.PI); o.rotateZ(roll); }; if (v.held) { v.held.visible = go > .15 && bk < .5; view.root.updateMatrixWorld(true); aim(v.held, arm.tip, 0, .003, a.tw2 * .5); mov.pick2.visible = v.held.visible; aim(mov.pick2, arm.tip2, 0, -.006, Math.PI + Math.sin(a.t * 1.1) * .10); }
      } else if (a.code) {     // указательный палец набирает код
        const n = a.code.length, st = (a.T - 1.1) / n, u = clamp((a.t - .45) / st, 0, n - .001), i = Math.floor(u), fr = u - i, key = a.code[i]; a.px = damp(a.px ?? key.x, key.x, 13, dt); a.py = damp(a.py ?? key.y, key.y, 13, dt); const hit = busy ? ease((fr - .52) / .16) * (1 - ease((fr - .72) / .18)) : 0; if (busy && fr > .62 && a.li !== i) { a.li = i; sfx.key(); }
        const e = new V3(a.px, a.py, a.at.z).applyMatrix4(cam.matrixWorldInverse), p = new V3(e.x * K, e.y * K, e.z); p.setLength(Math.min(p.length(), .56)); p.multiplyScalar(1 - .045 * (1 - hit)); arm.pose(put(p), 1, 2);
      } else arm.pose(put(g2), a.grip ?? .8, a.flat || 0); if (a.hold) { a.hold.visible = !!a.did && bk < .92; a.hold.position.copy(arm.tip); a.hold.position.y -= .012; a.hold.rotation.set(.35, .5, .12); }
      if (a.t > a.T - (a.hold ? .62 : .35) && !a.did) { a.did = 1; a.done(); }
    }
    if (k >= 1) { v.act = null; if (a.hold) a.hold.visible = false; pl.nod = 0; if (v.held) { view.root.remove(v.held); v.held = null; } }
  }
  // отдача: весь вид оружия поворачивается вместе с прицелом
  const f = (H / 2) / Math.tan(vcam.fov * Math.PI / 360); v.root.rotation.set(-Math.atan(aimer.y / f), -Math.atan(aimer.x / f), 0); v.fl.intensity = damp(v.fl.intensity, 0, 40, dt); v.root.visible = v.show > .02 || !!a;
  cam.fov = lerp(62, D.fov, e) + pl.run * 2; cam.updateProjectionMatrix();
}

/* ---------- 9 игрок ---------- */
const inp = { f: 0, r: 0, run: false, crouch: false, aim: false, fire: false, look: [0, 0] };
const pl = { pos: new V3(), eye: new V3(), look: new V3(), vel: new V3(), yaw: 0, pit: 0, hp: 100, dead: false, bob: 0, crouch: 0, run: 0, side: 0, dyaw: 0, dpit: 0, nod: 0, lean: 0, h: 1.66, shk: 0, step: 0 };
const shake = a => pl.shk = Math.max(pl.shk, a);
// отдача: ствол уводит взгляд, игрок гасит её мышью, остаток частично возвращается сам
const RC = { p: 0, y: 0, bp: 0, by: 0, n: 0, last: -9, x: [0, 0, 0], v: [0, 0, 0] };
function recoil(D, t) {
  const C = D.rc, k = Math.PI / 180; RC.n = t - RC.last < D.gap + .12 ? RC.n + 1 : 0; RC.last = t; const m = lerp(1.15, .78, sat(RC.n / 8)) * lerp(1, .74, view.e || 0) * lerp(1, .8, pl.crouch) * (pl.vel.length() > 1 ? 1.15 : 1);
  RC.p += C.p * k * m * rnd(.8, 1.2); RC.y += (C.y * Math.sin(RC.n * .55 + .6) * .7 + rnd(-C.y, C.y)) * k * m; RC.v[0] += rnd(-1, 1) * 26 * C.j; RC.v[1] += rnd(.2, 1) * 22 * C.j; RC.v[2] += rnd(-1, 1) * 30 * C.j; shake(.10 * C.j); LV.v[1] += .035 * C.j; LV.v[2] += rnd(-.06, .06) * C.j;
}
function rcView(dt, dy) {
  const a = 1 - Math.exp(-30 * dt), p = RC.p * a, y = RC.y * a; RC.p -= p; RC.y -= y; pl.pit = clamp(pl.pit + p, -1.35, 1.35); pl.yaw += y; RC.bp += p; RC.by += y; if (dy > 0) RC.bp = Math.max(0, RC.bp - dy);
  if (clock - RC.last > .11) { const r = 1 - Math.exp(-6.5 * dt), q = RC.bp * r, w = RC.by * r; RC.bp -= q; RC.by -= w; pl.pit -= q * .6; pl.yaw -= w * .6; }
}
function rcStep(dt) { const n = Math.max(1, Math.ceil(dt / .006)), h = dt / n; for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) { RC.v[j] += (-RC.x[j] * 620 - RC.v[j] * 26) * h; RC.x[j] += RC.v[j] * h; } }
// живая камера: пружины на шаг (высота, наклон вперёд, крен, рыскание), инерция разгона, дыхание
const LV = { qx: 0, qy: 0, x: [0, 0, 0, 0], v: [0, 0, 0, 0], foot: 1, tp: 0, tr: 0, ip: 0, iy: 0, br: 0, t: 0, f: 0, s: 0 }, LK = [190, 150, 90, 80], LD = [17, 13, 10, 10];
function liveStep(dt, v, a) {
  const L = LV, m = lerp(1, .28, view.e || 0) * lerp(1, .7, pl.crouch) * (a ? .5 : 1), n = Math.max(1, Math.ceil(dt / .008)), h = dt / n; L.t += dt; for (let k = 0; k < n; k++) for (let i = 0; i < 4; i++) { L.v[i] += (-L.x[i] * LK[i] - L.v[i] * LD[i]) * h; L.x[i] += L.v[i] * h * m; }
  const sn = Math.sin(pl.yaw), cs = Math.cos(pl.yaw), f = -pl.vel.x * sn - pl.vel.z * cs, s = pl.vel.x * cs - pl.vel.z * sn; L.f = damp(L.f, f, 4.5, dt); L.s = damp(L.s, s, 4.5, dt); L.tp = damp(L.tp, -(f - L.f) * .020 * m, 10, dt); L.tr = damp(L.tr, (-(s - L.s) * .022 + clamp(pl.dyaw / Math.max(dt, .004), -5, 5) * .0035) * m, 7, dt);
  const t = L.t, calm = (1 - .55 * sat(v / 1.5)) * m * (pl.hp < 40 ? 1.8 : 1), b = t * 1.55 + Math.sin(t * .31) * .8; L.br = Math.sin(b) * calm; L.ip = (Math.sin(b - .6) * .0021 + Math.sin(t * .53) * .0022 + Math.sin(t * .23 + 2) * .0015) * calm; L.iy = (Math.sin(t * .67 + 1.3) * .0024 + Math.sin(t * .37) * .0022 + Math.sin(t * 1.21) * .0008) * calm;
}
function plStep(dt) {
  const a = view.act, lk = game.pad ? 0 : a ? .35 : 1; const dx0 = inp.look[0] * lk * lerp(1, .6, view.ads), dy0 = inp.look[1] * lk * lerp(1, .6, view.ads); inp.look[0] = inp.look[1] = 0;
  // поворот догоняет мышь и мягко останавливается
  LV.qx += dx0; LV.qy += dy0; const lag = 1 - Math.exp(-lerp(19, 27, view.e || 0) * dt), dx = LV.qx * lag, dy = LV.qy * lag; LV.qx -= dx; LV.qy -= dy; rcView(dt, dy); if (!pl.dead) { pl.yaw -= dx; pl.pit = clamp(pl.pit - dy, -1.35, 1.35); } pl.dyaw = -dx; pl.dpit = dy;
  let f = inp.f, r = inp.r; const L = Math.hypot(f, r); if (L > 1) { f /= L; r /= L; } if (a || pl.dead || game.pad || game.state !== 'play') f = r = 0;
  const run = inp.run && f > .3 && !inp.aim && !inp.crouch && !wpn.rel && !game.pad; pl.run = damp(pl.run, run ? 1 : 0, 6, dt); pl.crouch = damp(pl.crouch, inp.crouch ? 1 : 0, 6, dt); const sp = lerp(lerp(1.75, 3.05, pl.run), .95, pl.crouch) * lerp(1, .6, view.ads) * (wpn.drawn ? .94 : 1);
  const s = Math.sin(pl.yaw), c = Math.cos(pl.yaw), tx = (-s * f + c * r) * sp, tz = (-c * f - s * r) * sp, k = L > .05 ? 5.2 : 8.5; pl.vel.x = damp(pl.vel.x, tx, k, dt); pl.vel.z = damp(pl.vel.z, tz, k, dt); pl.pos.addScaledVector(pl.vel, dt); collide(pl.pos, .27);
  if (a && a.stand) { pl.pos.x = damp(pl.pos.x, a.stand.x, 6, dt); pl.pos.z = damp(pl.pos.z, a.stand.z, 6, dt); const w = a.at0; const d = T0.set(w.x - pl.pos.x, w.y - pl.h + .10 * pl.lean, w.z - pl.pos.z), ty = Math.atan2(-d.x, -d.z), tp = Math.atan2(d.y, Math.hypot(d.x, d.z)); let q = (ty - pl.yaw + Math.PI * 3) % (Math.PI * 2) - Math.PI; if (a.t < a.T * .5) { pl.yaw += q * (1 - Math.exp(-7 * dt)); pl.pit = damp(pl.pit, tp, 7, dt); } collide(pl.pos, .24); }
  const v = Math.hypot(pl.vel.x, pl.vel.z); pl.side = damp(pl.side, r, 5, dt); const o = pl.bob; pl.bob += v * dt * lerp(4.1, 3.6, pl.run); if (v > .3 && Math.floor(o / Math.PI) !== Math.floor(pl.bob / Math.PI)) { sfx.step(lerp(.6, 1.1, pl.run) * lerp(1, .3, pl.crouch)); const q = sat(v / 1.9) * rnd(.75, 1.25) * lerp(1, 1.7, pl.run); LV.foot = -LV.foot; LV.v[0] -= .30 * q; LV.v[1] -= .25 * q; LV.v[2] += LV.foot * .19 * q; LV.v[3] += LV.foot * .15 * q * rnd(.5, 1.3); } liveStep(dt, v, a);
  pl.h = damp(pl.h, pl.dead ? .28 : lerp(1.66, 1.08, pl.crouch), pl.dead ? 3 : 14, dt); pl.shk = damp(pl.shk, 0, 7, dt); const w = sat(v / 1.8) * lerp(1, .3, view.e || 0), sh = pl.shk, X_ = LV.x;
  pl.lean = damp(pl.lean, a && (a.kind === 'take' ? a.t < a.T * .72 : a.kind === 'work' && !a.far && a.t < a.T - .35) ? 1 : 0, 5.5, dt); cam.position.set(pl.pos.x - Math.sin(pl.yaw) * .16 * pl.lean + Math.cos(pl.yaw) * Math.sin(pl.bob) * .019 * w, pl.h - Math.abs(Math.cos(pl.bob)) * .024 * w + .012 * w - pl.nod * .6 - .27 * pl.lean + X_[0] + LV.br * .0035, pl.pos.z - Math.cos(pl.yaw) * .16 * pl.lean - Math.sin(pl.yaw) * Math.sin(pl.bob) * .019 * w);
  cam.rotation.set(pl.pit - pl.nod + aimer.cam + X_[1] + LV.tp + LV.ip + rnd(-1, 1) * .012 * sh, pl.yaw + X_[3] + LV.iy + rnd(-1, 1) * .012 * sh, -pl.side * .015 + X_[2] + LV.tr + Math.sin(pl.bob) * .0045 * w + (pl.dead ? lerp(.75, 0, sat((pl.h - .28) / 1.3)) : 0)); cam.updateMatrixWorld(true); pl.eye.copy(cam.position); cam.getWorldDirection(pl.look);
}
const ray = new THREE.Raycaster(); let solidMeshes = [];
function trigger(t) {
  if (!wpn.drawn || view.act || wpn.rel || wpn.to || view.show < .8 || pl.dead || game.pad || t < wpn.next) return; const D = wpn.d; wpn.next = t + D.gap; if (wpn.mag <= 0) { sfx.dry(); wpn.next = t + .3; reload(); return; }
  wpn.mag--; hudAmmo(); sfx[D.snd](); view.sl = 1; view.backV += D.rc.k; recoil(D, t); if (!wpn.mag) view.lock = true; view.fl.intensity = D.loud ? 1.6 : .3; if (D.loud || zone() === 'hall') { game.shotsFired = true; alarm(); }
  // луч идёт ровно туда, где прицел в этот момент
  ray.setFromCamera(new THREE.Vector2((aimer.x + aimer.sx()) / (W / 2), (aimer.y + aimer.sy()) / (H / 2)), cam); const o = ray.ray.origin.clone(), d = ray.ray.direction.clone();
  let best = null; for (const p of all()) { const h = p.on && p.hitTest(o, d); if (h && (!best || h.t < best.t)) best = { ...h, p }; }
  const lim = best ? best.t : 40; for (const C of cases) if (!C.broken) { const h = ray.intersectObject(C.pane, true)[0]; if (h && h.distance < lim) { smash(C, h.point, d); } }
  ray.firstHitOnly = true; const h = ray.intersectObjects(solidMeshes.filter(m => m.visible), true)[0]; const mu = new V3(.0, -.03, D.mz).applyMatrix4(cam.matrixWorld); if (h && h.distance < lim) { const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); if (n.dot(d) > 0) n.negate(); hole(h.point, n); const m = h.object.material; m.metalness > .5 ? sfx.metal(h.point) : sfx.wall(h.point); const c = m.map ? 0xb9a792 : m.color; for (let i = 0; i < 3; i++)puff(h.point.clone().addScaledVector(n, .02), c, .42, rnd(.35, .7), .5, rnd(.05, .10), n.clone().multiplyScalar(rnd(.2, .8)).add(new V3(rnd(-.2, .2), rnd(.25), rnd(-.2, .2)))); }
  else if (best) { const P = o.clone().addScaledVector(d, best.t), r = best.p.hit(best.z, d, P, best.t, D.dmg * lerp(1, D.fall[2], sat((best.t - D.fall[0]) / (D.fall[1] - D.fall[0])))); if (r) { aimer.mark(r.k, r.dmg); sfx.tick(r.k); if (r.k === 2) killed(best.p); } }
  // гильза
  const s = new THREE.Mesh(caseGeo, caseMat); s.position.set(.10, -.07, -.32).applyMatrix4(cam.matrixWorld); sLive.add(s); bits.push({ o: s, v: new V3(rnd(1.1, 1.7), rnd(1.0, 1.6), rnd(.1, .5)).applyQuaternion(cam.quaternion).add(pl.vel), w: new V3(rnd(-20, 20), rnd(-20, 20), rnd(-20, 20)), kind: 1, t: 0 }); puff(mu, 0xcfc7bd, D.auto ? .05 : .11, .5, .45, .06, d.clone().multiplyScalar(.5).setY(.18)); aimer.kick(D.kick);
}
const caseGeo = new THREE.CylinderGeometry(.0036, .0036, .016, 8), caseMat = new THREE.MeshStandardMaterial({ color: 0xb08a4a, metalness: .5, roughness: .4 });
function reload() { if (wpn.rel || wpn.to || wpn.mag >= wpn.d.cap || !wpn.res || !wpn.drawn || view.act) return; wpn.rel = wpn.d.rel; wpn.s1 = wpn.s2 = wpn.s3 = 0; }
function toggleGun() { if (game.state !== 'play' || view.act || wpn.rel || pl.dead) return; wpn.drawn = !wpn.drawn; sfx.draw(); }
function slot(k) { if (game.state !== 'play' || view.act || pl.dead || wpn.to) return; wpn.rel = 0; if (k === wpn.k) { toggleGun(); return; } if (!wpn.drawn) { hold(k); wpn.drawn = true; sfx.draw(); } else wpn.to = k; }
const swap = () => slot(wpn.k === 'usp' ? cfg.main : 'usp');
function hurtMe(n, from) { if (pl.dead || game.state !== 'play') return; pl.hp = Math.max(0, pl.hp - n); sfx.hurt(); shake(.9); game.hurt = 1; if (view.act && !view.act.did && view.act.kind !== 'work') { view.act = null; pl.nod = 0; } hudHp(); if (pl.hp <= 0) { pl.dead = true; setTimeout(() => finish(false), 2600); } }

/* ---------- 10 прицел и хитмаркер ---------- */
const X = $('x').getContext('2d');
const aimer = {
  x: 0, y: 0, vx: 0, vy: 0, cam: 0, cv: 0, gap: 0, m: null,
  sx: () => 0, sy: () => 0,
  kick(q = 1) { const a = lerp(1, .62, view.ads) * q; this.vy += 640 * a * rnd(.92, 1.1); this.vx += rnd(-120, 120) * a; this.cv += .34 * a; this.gap = Math.min(1.6, this.gap + 1); },
  mark(k, dmg) { this.m = { k, t: 0, L: k === 2 ? 14 : k === 1 ? 12 : lerp(4.5, 11, sat((dmg - 20) / 45)), life: k === 2 ? .60 : k === 1 ? .45 : .28 }; },
  step(dt) { const n = Math.ceil(dt / .008), h = dt / n; for (let i = 0; i < n; i++) { this.vy += (-this.y * 300 - this.vy * 25) * h; this.y += this.vy * h; this.vx += (-this.x * 300 - this.vx * 25) * h; this.x += this.vx * h; this.cv += (-this.cam * 170 - this.cv * 24) * h; this.cam += this.cv * h; } this.gap = damp(this.gap, 0, 9, dt); if (this.m && (this.m.t += dt) > this.m.life) this.m = null; },
  draw() {
    const c = X; c.setTransform(2, 0, 0, 2, 180, 180); c.clearRect(-90, -90, 180, 180); if (game.state !== 'play' || pl.dead) return; const x = this.x, y = -this.y, e = view.e || 0, w = wpn.drawn ? 1 : 0; c.translate(x, y);
    const u = clamp(H / 1080, .72, 1.5) * 1.12;    // размеры сняты со скрина 1080p
    const tick = (x0, y0, w0, h0, al) => { c.globalAlpha = al; c.fillStyle = 'rgba(0,0,0,.92)'; c.fillRect(x0 - 1.1 * u, y0 - 1.1 * u, w0 + 2.2 * u, h0 + 2.2 * u); c.fillStyle = '#c9c7c6'; c.fillRect(x0, y0, w0, h0); };
    if (wpn.d.dot && e > .9 && w) { const a = sat((e - .9) / .1), g = c.createRadialGradient(0, 0, 0, 0, 0, 9 * u); g.addColorStop(0, 'rgba(255,40,30,.55)'); g.addColorStop(1, 'rgba(255,30,20,0)'); c.globalAlpha = a; c.fillStyle = g; c.beginPath(); c.arc(0, 0, 9 * u, 0, 7); c.fill(); c.fillStyle = '#ff3a2c'; c.beginPath(); c.arc(0, 0, 2.3 * u, 0, 7); c.fill(); c.fillStyle = '#ffd9d0'; c.beginPath(); c.arc(0, 0, .9 * u, 0, 7); c.fill(); }
    const al = w * (1 - e) * (view.act || wpn.rel ? .25 : 1), g = (25 + this.gap * 7 + sat(pl.vel.length() / 2) * 7 + pl.run * 8) * u, L = 10.5 * u, th = 2.1 * u; if (al > .02) { tick(-g - L, -th / 2, L, th, al); tick(g, -th / 2, L, th, al); tick(-th / 2, g, th, L, al); }
    if (!w) { c.globalAlpha = game.pad ? 0 : .8; c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 1; c.beginPath(); c.arc(0, 0, 2, 0, 7); c.fill(); c.stroke(); }
    const m = this.m; if (m) {
      const q = m.t / m.life, a = 1 - ease((q - .62) / .38), pop = 1 + .30 * Math.exp(-m.t * 30), [c0, c1, co] = [['#ffffff', '#d2d0ce', '#161514'], ['#ffc41c', '#c98d1e', '#2e1d02'], ['#fb0a1e', '#b8323c', '#3a0206']][m.k];
      const r0 = 4.6 * u * 1.414, r1 = r0 + m.L * u * 1.18, wi = 2.75 * u, wo = 1.35 * u; c.globalAlpha = a;
      for (let i = 0; i < 4; i++) {
        c.save(); c.rotate(Math.PI / 4 + i * Math.PI / 2); c.scale(pop, pop); c.lineJoin = 'round';
        const path = () => { c.beginPath(); c.moveTo(r0 + 1.1 * u, -wi); c.lineTo(r1 - wo, -wo); c.quadraticCurveTo(r1, -wo, r1, 0); c.quadraticCurveTo(r1, wo, r1 - wo, wo); c.lineTo(r0 + 1.1 * u, wi); c.quadraticCurveTo(r0, wi, r0, wi - 1.1 * u); c.lineTo(r0, -wi + 1.1 * u); c.quadraticCurveTo(r0, -wi, r0 + 1.1 * u, -wi); c.closePath(); };
        path(); c.strokeStyle = co; c.lineWidth = 2.7 * u; c.stroke(); const gr = c.createLinearGradient(r0, 0, r1, 0); gr.addColorStop(0, c0); gr.addColorStop(.6, c0); gr.addColorStop(1, c1); c.fillStyle = gr; c.fill(); c.restore();
      }
    }
    c.globalAlpha = 1;
  }
};

/* ---------- 11а места: зоны, двери, путь полиции, точки действий ---------- */
const all = () => cops.length && cops[0].on ? folk.concat(cops) : folk, zone = (p = pl.pos) => -p.z < 5.1 ? 'hall' : -p.z < 9.3 ? 'back' : 'yard', near = (x, y) => Math.hypot(pl.pos.x - x, -pl.pos.z - y);
const doors = {}, mov = {};
function openDoor(D, bang) { if (D.open) return; D.open = true; D.fast = bang; setBoxes(); bang ? sfx.bang(D.c) : (sfx.latch(D.c), sfx.hinge(D.c)); if (bang && D.c.distanceTo(pl.pos) < 4) shake(.4); }
const setBoxes = () => boxes = allBoxes.filter(b => !b.door || !doors[b.door].open);
function doorStep(dt) { for (const k in doors) { const D = doors[k]; D.t = D.open ? Math.min(1, D.t + dt / (D.fast ? .28 : .95)) : 0; for (const p of D.piv) p.g.rotation.y = p.a * ease(D.t); } }
const nav = {      // сетка 25 см, поле расстояний до цели
  x0: -5, y0: -6.6, c: .25, w: 46, h: 86, free: null, toPl: null, acc: 0,
  build() { const n = this; n.free = new Uint8Array(n.w * n.h); for (let j = 0; j < n.h; j++)for (let i = 0; i < n.w; i++) { const x = n.x0 + (i + .5) * n.c, y = n.y0 + (j + .5) * n.c, gate = x > 3.4 && y > 11.4 && y < 13.0; let ok = 1; if (!gate) for (const b of allBoxes) { if (b.door || b.front) continue; const r = b.h > 5 ? .2 : b.soft ? .14 : .22; if (x > b.x0 - r && x < b.x1 + r && -y > b.z0 - r && -y < b.z1 + r) { ok = 0; break; } } n.free[j * n.w + i] = ok; } },
  id(p) { const i = clamp((p.x - this.x0) / this.c | 0, 0, this.w - 1), j = clamp((-p.z - this.y0) / this.c | 0, 0, this.h - 1); return j * this.w + i; },
  snap(k) { if (this.free[k]) return k; const x = k % this.w, y = k / this.w | 0; for (let r = 1; r < 6; r++)for (let a = -r; a <= r; a++)for (let b = -r; b <= r; b++) { if (Math.max(Math.abs(a), Math.abs(b)) !== r) continue; const i = x + a, j = y + b; if (i >= 0 && j >= 0 && i < this.w && j < this.h && this.free[j * this.w + i]) return j * this.w + i; } return k; },
  field(p) { const n = this, F = new Float32Array(n.w * n.h).fill(1e9), q = [n.snap(n.id(p))]; F[q[0]] = 0; for (let a = 0; a < q.length; a++) { const k = q[a], x = k % n.w, y = k / n.w | 0; for (let dy = -1; dy < 2; dy++)for (let dx = -1; dx < 2; dx++) { const i = x + dx, j = y + dy; if ((!dx && !dy) || i < 0 || j < 0 || i >= n.w || j >= n.h) continue; const m = j * n.w + i; if (!n.free[m] || (dx && dy && (!n.free[y * n.w + i] || !n.free[j * n.w + x]))) continue; const v = F[k] + (dx && dy ? 1.414 : 1); if (v < F[m] - 1e-3) { F[m] = v; q.push(m); } } } return F; },
  at(F, p) { return F[this.snap(this.id(p))]; },
  dir(F, p) { const n = this; if (!F) return null; let k = n.snap(n.id(p)); if (F[k] > 1e8 || F[k] < 1.5) return null; for (let s = 0; s < 3; s++) { const x = k % n.w, y = k / n.w | 0; let b = k; for (let dy = -1; dy < 2; dy++)for (let dx = -1; dx < 2; dx++) { const i = x + dx, j = y + dy; if (i < 0 || j < 0 || i >= n.w || j >= n.h) continue; const m = j * n.w + i; if (F[m] < F[b] && (!dx || !dy || (n.free[y * n.w + i] && n.free[j * n.w + x]))) b = m; } if (b === k) break; k = b; } return new V3(n.x0 + (k % n.w + .5) * n.c - p.x, 0, -(n.y0 + ((k / n.w | 0) + .5) * n.c) - p.z).normalize(); }
};
function sendPolice() {
  game.cops = true; sfx.siren(false); say('POLICE', 'Police! Drop it!'); const fr = [[-1.9, -2.3], [.1, -2.2], [1.45, -2.4], [-.3, -1.2]], bk = [[-2.9, 6.6], [-.2, 6.6], [-1.6, 7.3], [.0, 8.5]];
  cops.forEach((p, i) => { const f = i < 4, k = i % 4; p.home.set(f ? (k % 2 ? .45 : -.45) : 5.3 + (k >> 1) * .7, 0, f ? 5.1 + (k >> 1) * .8 : -12.2 + (k % 2 ? .4 : -.4)); p.yaw0 = f ? Math.PI : -Math.PI / 2; p.reset(); p.on = p.g.visible = p.shadow.visible = true; p.sp = 0; p.mv = null; p.delay = k * .45 + (f ? 0 : .3); const T = (f ? fr : bk)[k]; p.field = nav.field(new V3(T[0], 0, -T[1])); });
}
const LZ = { hall: [[0, 2.5, .3, 15, 14, 0xffc890], [-3.7, 2.5, .8, 5, 7, 0xffbf86], [3.4, 2.5, .8, 5, 7, 0xffbf86], [0xffdcb8, 0x3a251a, .62], 1, 1.4], back: [[-1.6, 2.45, -6.3, 6, 7, 0xd8e8ff], [-1.6, 2.45, -8.1, 6, 7, 0xd8e8ff], [-3.8, 1.4, -8, 1.6, 3, 0xffbf86], [0xc6d4e2, 0x3a3128, .75], .9, 1.35], yard: [[-.55, 2.5, -9.9, 9, 8, 0xffb066], [5.8, 3.2, -12.2, 12, 10, 0xffa050], [-.5, 5, -12, 9, 14, 0x7f9cff], [0x5a6da0, 0x15130f, .40], .32, 2.3] };
let zl, zNow = '', zk = 1; function zoneStep(dt) {
  const z = game.state === 'menu' ? 'hall' : zone(), L = LZ[z]; const jump = zNow === ''; if (z !== zNow) { zNow = z; zl.p.forEach((p, i) => { p.position.set(L[i][0], L[i][1], L[i][2]); p.distance = L[i][4]; p.color.set(L[i][5]); }); zl.h.color.set(L[3][0]); zl.h.groundColor.set(L[3][1]); view.hemi.color.set(L[3][0]); for (const m of tintM) if (m.userData.gun) m.envMap = z === 'hall' ? A.env : A.env2; view.key.color.set(L[0][5]); }
  zl.p.forEach((p, i) => p.intensity = damp(p.intensity, L[i][3], 6, dt)); zl.h.intensity = damp(zl.h.intensity, L[3][2], 6, dt); zk = damp(zk, L[4], jump ? 99 : 4, dt); view.hemi.intensity = .9 * zk; view.key.intensity = 1.15 * zk; for (const m of tintM) m.envMapIntensity = m.userData.e * zk; mOut.uniforms.exp.value = damp(mOut.uniforms.exp.value, L[5], 3, dt);
  const hall = z === 'hall' || doors.staff.t > 0 || game.state === 'menu', back = z !== 'hall' || doors.staff.t > 0; for (const o of mov.hall) o.visible = hall; for (const o of mov.back) o.visible = back; const yv = z === 'yard' || (back && doors.yard.t > 0); for (const o of mov.yard) o.visible = yv; for (const C of cases) { C.g.visible = hall; C.pane.visible = hall && !C.broken; } for (const p of folk) p.g.visible = hall;
}
const cnv = (w, h, f) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'), t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.draw = (...a) => { x.save(); f(x, w, h, ...a); x.restore(); t.needsUpdate = true; }; return t; };
const T_ = {};
const drawers = [], reg = { t: 0, open: false, g: null };
// что можно найти в картотеке
const TREAT = [{ m: 'it_envelope', n: 'CASH ENVELOPE', v: 1200, z: .10, r: .12 }, { m: 'it_bonds', n: 'BEARER BONDS', v: 5000, z: .11, r: -.08 }, { m: 'it_camera', n: 'VINTAGE CAMERA', v: 900, z: .105, r: 1.5, s: .82 }, { m: 'it_compass', n: 'ANTIQUE COMPASS', v: 650, z: .10, r: .7 }, { m: 'it_binoculars', n: 'BINOCULARS', v: 400, z: .10, r: 1.45, s: .9 }, { m: 'it_ammo', n: 'AMMO', v: 0, z: .10, r: 1.52 }];
function openDrawer(D) { for (const E of drawers) if (E.k === D.k) E.open = false; D.open = true; play('drawer', { g: .8, p: P3(D.x, 5.85, D.h) }); }
function openReg() { if (reg.open) return; reg.open = true; T_.pos.draw(true); play('till', { g: 1, p: P3(2.4, 1.45, 1) }); }
function boxStep(dt) { for (const D of drawers) { D.t = clamp(D.t + (D.open ? dt / .55 : -dt / .4), 0, 1); D.g.position.z = -.40 * ease(D.t); D.tr.visible = D.t > .01; if (D.item) D.item.o.visible = D.tr.visible; } reg.t = clamp(reg.t + (reg.open ? dt / .32 : -1), 0, 1); reg.d.position.z = .19 + .27 * (1 - (1 - reg.t) ** 3); }
function boxReset() {
  for (const D of drawers) { D.open = false; D.t = 0; D.item = null; } for (const T of TREAT) { T.o.removeFromParent(); T.got = false; } const ix = drawers.map((_, i) => i).sort(() => Math.random() - .5); TREAT.forEach((T, n) => { const D = drawers[ix[n]]; D.item = T; T.o.position.set(D.x + rnd(-.03, .03), D.h - .122, -5.845 + T.z); D.g.add(T.o); }); reg.open = false; T_.pos.draw(false); reg.t = 0; reg.cash.visible = true; reg.v = Math.round(rnd(1800, 3400) / 20) * 20; for (const k in mov.hands) mov.hands[k].visible = false; boxStep(0);
}
const grab = (at, T, hold, label, done) => work({ at, T, grip: 1, hold: mov.hands[hold], label, done });
function takeItem(D) { const T = D.item; grab(P3(D.x, 5.95 + .3, D.h - .06), 1.5, T.m, 'TAKING', () => { T.o.removeFromParent(); T.got = true; D.item = null; if (T.v) { game.money += T.v; game.jew += T.v; game.got++; sfx.bills(); } else { for (const k in GUNS) wpn.all[k].res += GUNS[k].cap * 2; hudAmmo(); sfx.magIn(); say('AMMO', 'Two spare magazines.', 2.5); } }); }
// кассирша идёт к кассе, открывает её и садится обратно
function serveClerk(c) { say('CLERK', pick(['Okay, okay! I\'m opening it!', 'Don\'t shoot, I\'ll open it!']), 3); sfx.gasp(c.pos('head'), 620); c.go('serve'); c.ph = 0; }
function buildProps() {
  const s = A.room.scene, memo = {}, get = n => memo[n] ??= s.getObjectByName(n), live = (o, env = A.env2) => { const lm = A['lm_' + o.name]; if (lm) lm.channel = 1; o.traverse(m => { if (m.isMesh) { const n = m.material.name; m.material = lit(n, lm, env); if (lm) return; if (/bdoor|cab|gate/.test(n)) m.material.color.multiplyScalar(.8); m.material.envMapIntensity *= .7; } }); return o; };
  const piv = (o, x, y, a, sc = sLive) => { const g = new THREE.Group(); g.position.set(x, 0, -y); o.position.set(-x, 0, y); g.add(o); sc.add(g); return { g, a }; }, D = (k, x, y, ...p) => doors[k] = { c: new V3(x, 1, -y), piv: p, t: 0, open: false };
  D('staff', -2.9, 5.05, piv(live(get('door1')), -3.4, 5.03, 1.85)); D('yard', -.55, 9.35, piv(live(get('door2')), -1.05, 9.36, -1.75)); for (const k of ['0', '1']) get('fg' + k).traverse(m => { if (m.isMesh) m.material = glassMat(.14); });
  D('front', 0, -4, piv(live(get('fd0'), A.env), -.93, -3.98, 1.5), piv(live(get('fd1'), A.env), .93, -3.98, -1.5), piv(get('fg0'), -.93, -3.98, 1.5, sGlass), piv(get('fg1'), .93, -3.98, -1.5, sGlass)); D('gate', 3.8, 12.2, piv(live(get('gate1')), 3.8, 11.05, 1.3), piv(live(get('gate2')), 3.8, 13.35, -1.3));
  doors.safe = { c: new V3(.45, .5, -7.75), piv: [piv(live(get('safedoor')), .485, 7.3825, 1.9)], t: 0, open: false };
  const lp = (n, env = A.env2) => { const o = A.loot.scene.getObjectByName(n).clone(); o.position.set(0, 0, 0); o.traverse(m => { if (!m.isMesh) return; const k = m.material.name; m.material = lit(k, null, env); m.material.envMapIntensity = k === 'gold' ? 1.7 : k === 'steel' ? 1.3 : .8; if (k === 'gold') { m.material.color.setRGB(1, .68, .22); m.material.envMap = A.env; m.material.envMapIntensity = 2.6; m.material.emissive.setRGB(1, .60, .16); m.material.emissiveIntensity = .07; m.material.roughness = .24; const t = A.plaster_n.clone(); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(9, 9); t.needsUpdate = true; m.material.normalMap = t; m.material.normalScale.set(.18, .18); } }); return o; };
  mov.loot = new THREE.Group(); mov.loot.position.set(.82, 0, -7.75); mov.loot.rotation.y = -Math.PI / 2; mov.gold = lp('safegold'); mov.cash = lp('safecash'); mov.loot.add(mov.gold, mov.cash); sLive.add(mov.loot);
  mov.hands = {}; for (const [k, n] of [['cash', 'hbundle'], ['gold', 'hbar'], ['it_envelope'], ['it_bonds'], ['it_camera'], ['it_compass'], ['it_binoculars'], ['it_ammo']]) { const o = mov.hands[k] = new THREE.Group(), q = lp(n || k); q.scale.setScalar(k === 'gold' ? .8 : k === 'cash' ? .95 : .7); o.add(q); o.visible = false; view.root.add(o); }
  {     // картотека: 12 ящиков из одной запечённой модели
    const F = get('drf'), lm = A.lm_drf; lm.channel = 1; mov.cab = new THREE.Group(); sLive.add(mov.cab); for (let k = 0; k < 3; k++) for (let i = 0; i < 4; i++) { const g = new THREE.Group(), D = { g, k, i, t: 0, open: false, item: null, h: .17 + i * .325, x: -1.75 + k * .5 }; const tr = lp('dtray'); tr.position.set(D.x, D.h - .135, -5.845); g.add(tr); D.tr = tr; mov.cab.add(g); drawers.push(D); }
    F.traverse(m => { if (!m.isMesh) return; const G0 = m.geometry, I = G0.index.array, P = G0.attributes.position, out = drawers.map(() => []), mt = lit(m.material.name, lm, A.env2); for (let q = 0; q < I.length; q += 3) { const x = (P.getX(I[q]) + P.getX(I[q + 1]) + P.getX(I[q + 2])) / 3, y = (P.getY(I[q]) + P.getY(I[q + 1]) + P.getY(I[q + 2])) / 3, k = clamp(Math.round((x + 1.75) / .5), 0, 2), i = clamp(Math.floor((y - .0075) / .325), 0, 3); out[k * 4 + i].push(I[q], I[q + 1], I[q + 2]); } out.forEach((ix, n) => { const g = new THREE.BufferGeometry(); for (const a in G0.attributes) g.setAttribute(a, G0.attributes[a]); g.setIndex(ix); drawers[n].g.add(new THREE.Mesh(g, mt)); }); });
    F.removeFromParent(); for (const T of TREAT) { T.o = lp(T.m); T.o.rotation.y = T.r || 0; T.o.scale.setScalar(T.s || 1); }
  }
  {     // касса: лоток с купюрами
    const g = reg.g = new THREE.Group(); g.position.set(2.28, .955, -1.45); g.rotation.y = Math.PI / 2; reg.d = new THREE.Group(); reg.d.position.z = .19; reg.cash = lp('regcash', A.env); reg.d.add(lp('regtray', A.env), reg.cash); g.add(reg.d); sLive.add(g); T_.pos = cnv(512, 330, (c, w, h, open) => { c.fillStyle = '#0f1c22'; c.fillRect(0, 0, w, h); c.fillStyle = '#183039'; c.fillRect(0, 0, w, 54); c.fillStyle = '#d6e6ea'; c.font = '700 30px "Barlow Condensed",sans-serif'; c.fillText('HALDEN  FINE JEWELRY', 20, 38); c.font = '600 24px "Barlow Condensed",sans-serif'; [['Pearl strand', '2,850'], ['Ring, size 6', '1,400'], ['Watch strap', '180']].forEach((r, i) => { c.fillStyle = '#9fb8c0'; c.fillText(r[0], 24, 98 + i * 36); c.textAlign = 'right'; c.fillText('$' + r[1], w - 170, 98 + i * 36); c.textAlign = 'left'; }); c.fillStyle = '#24434e'; for (let i = 0; i < 6; i++) c.fillRect(w - 140 + (i % 2) * 64, 72 + (i / 2 | 0) * 58, 56, 48); c.fillStyle = open ? '#e8a317' : '#2f7d4f'; c.fillRect(24, h - 78, w - 48, 54); c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '700 30px "Barlow Condensed",sans-serif'; c.fillText(open ? 'DRAWER OPEN' : 'READY', w / 2, h - 40); }); const pm = new THREE.Mesh(new THREE.PlaneGeometry(.325, .21), new THREE.MeshBasicMaterial({ map: T_.pos, color: new THREE.Color(.75, .75, .75) })); pm.position.set(0, .265, -.02); pm.rotation.x = -.35; pm.translateZ(.0186); g.add(pm);
  }
  const flat = (o, map, col = 1) => { o.traverse(m => { if (!m.isMesh) return; const g = m.geometry = m.geometry.clone(), P = g.attributes.position; g.computeBoundingBox(); const b = g.boundingBox, uv = new Float32Array(P.count * 2); for (let i = 0; i < P.count; i++) { uv[i * 2] = (P.getX(i) - b.min.x) / (b.max.x - b.min.x); uv[i * 2 + 1] = (P.getY(i) - b.min.y) / (b.max.y - b.min.y); } g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); m.material = new THREE.MeshBasicMaterial({ map, color: new THREE.Color(col, col, col), side: THREE.DoubleSide }); mov[o.name + 'M'] = m.material; }); sRoom.add(o); return o; };
  T_.cal = cnv(420, 610, (c, w, h, day) => { c.fillStyle = '#efeae0'; c.fillRect(0, 0, w, h); c.fillStyle = '#8f2a22'; c.fillRect(0, 0, w, 104); c.fillStyle = '#fff'; c.font = '700 58px "Barlow Condensed",sans-serif'; c.textAlign = 'center'; c.fillText('NOVEMBER', w / 2, 72); c.fillStyle = '#2a2723'; c.font = '600 42px "Barlow Condensed",sans-serif'; for (let d = 1; d <= 30; d++) { const i = d + 5, x = 38 + (i % 7) * 57, y = 178 + (i / 7 | 0) * 78; c.fillText(d, x, y); if (d === day) { c.save(); c.strokeStyle = '#d01818'; c.lineWidth = 6; c.beginPath(); c.ellipse(x, y - 14, 31, 27, .3, .3, 6.9); c.stroke(); c.restore(); } } });
  T_.note = cnv(300, 310, c => { c.fillStyle = '#f0d774'; c.fillRect(0, 0, 300, 310); c.fillStyle = '#23304d'; c.font = 'italic 600 34px "Segoe Print","Bradley Hand",cursive'; ['Safe, 4 digits.', 'Hour where the', 'clock died, then', 'my red day.', '        M.'].forEach((t, i) => c.fillText(t, 22, 62 + i * 50)); });
  T_.pc = cnv(512, 300, (c, w, h, k) => { c.fillStyle = k < 0 ? '#10202c' : k < 1 ? '#1a1410' : '#0c1a10'; c.fillRect(0, 0, w, h); c.textAlign = 'center'; c.font = '700 40px "Barlow Condensed",sans-serif'; c.fillStyle = '#d8e6ee'; c.fillText('HALDEN CAMERA ARCHIVE', w / 2, 64); if (k < 0) { c.font = '600 30px "Barlow Condensed",sans-serif'; for (let i = 0; i < 4; i++) { c.fillStyle = '#1d3950'; c.fillRect(40, 96 + i * 44, 432, 36); c.fillStyle = '#9fc4da'; c.textAlign = 'left'; c.fillText('CAM ' + (i + 1) + '     today     REC', 56, 124 + i * 44); } } else if (k < 1) { c.fillStyle = '#e8a317'; c.fillText('DELETING ' + Math.round(k * 100) + '%', w / 2, 150); c.strokeStyle = '#e8a317'; c.lineWidth = 4; c.strokeRect(70, 180, 372, 40); c.fillRect(76, 186, 360 * k, 28); } else { c.fillStyle = '#58d07a'; c.fillText('NO RECORDINGS', w / 2, 175); } });
  flat(get('calendar'), T_.cal, .42); flat(get('note'), T_.note, .42); T_.pc.draw(-1); flat(get('pcscr'), T_.pc, .8); T_.cam = new THREE.WebGLRenderTarget(512, 300, { type: THREE.HalfFloatType }); mov.cctvO = flat(get('cctv'), T_.cam.texture, 1.1); const led = get('alarmled'); led.traverse(m => { if (m.isMesh) m.material = mov.led = new THREE.MeshBasicMaterial(); }); sRoom.add(led);
  const cl = mov.clock = new THREE.Group(); cl.position.set(1.172, 2.02, -6.55); cl.rotation.y = -Math.PI / 2; const hm = new THREE.MeshBasicMaterial({ color: 0x0a0a0a }); mov.hand = new THREE.Mesh(new THREE.BoxGeometry(.011, .085, .003).translate(0, .036, 0), hm); cl.add(mov.hand, new THREE.Mesh(new THREE.BoxGeometry(.007, .125, .003).translate(0, .055, .004), hm), new THREE.Mesh(new THREE.CylinderGeometry(.009, .009, .008, 16).rotateX(Math.PI / 2), hm)); sRoom.add(cl);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, vertexShader: 'varying vec3 p;void main(){p=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'varying vec3 p;float h(vec3 q){return fract(sin(dot(q,vec3(12.9,78.2,37.7)))*43758.5);}void main(){float y=max(p.y,0.);vec3 c=mix(vec3(.12,.085,.075),vec3(.012,.022,.055),smoothstep(0.,.42,y));vec3 g=floor(p*140.);c+=step(.9975,h(g))*.16*smoothstep(.15,.5,y);float az=atan(p.z,p.x)*14.;float id=floor(az),f=fract(az);float r=h(vec3(id,3.1,7.7));float top=.05+.15*r;if(p.y<top){vec2 w=vec2(f*7.,p.y*95.);vec2 wi=floor(w),wf=fract(w);float on=step(.74,h(vec3(wi,id)))*step(.25,wf.x)*step(wf.x,.75)*step(.25,wf.y)*step(wf.y,.8)*step(.01,p.y);c=vec3(.012,.013,.019)*(1.+r)+on*vec3(.26,.17,.08)*(.4+h(vec3(wi.yx,id)));}gl_FragColor=vec4(c,1.);}' })); sky.position.set(0, 0, -11); sky.renderOrder = -2; sRoom.add(sky); mov.sky = sky;
  { const m = new THREE.MeshStandardMaterial({ color: 0xa8a8a8, metalness: .9, roughness: .28, envMap: A.env2, envMapIntensity: 1.6 }), B = (w, h, d, x, y, z) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(x, y, z), m), hd = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: .5, envMap: A.env2 }), H = (w, h, d, z) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(0, 0, z), hd);
    mov.pickTool = new THREE.Group(); mov.pickTool.add(H(.005, .009, .060, .012), B(.0022, .0035, .085, 0, 0, -.052), B(.0022, .008, .004, 0, .0035, -.093)); mov.pick2 = new THREE.Group(); mov.pick2.add(B(.003, .006, .105, 0, 0, -.035), B(.003, .020, .005, 0, -.009, -.088)); mov.pick2.visible = false; view.root.add(mov.pick2); }
  mov.yard = [mov.yardG, doors.gate.piv[0].g, doors.gate.piv[1].g]; mov.back = [mov.cab, mov.backG, get('note'), get('calendar'), get('pcscr'), get('cctv'), led, cl, mov.loot, doors.yard.piv[0].g, doors.safe.piv[0].g]; mov.hall.push(...doors.front.piv.map(p => p.g), reg.g);
}
function camShot() {     // кадр для монитора охраны
  if (!T_.cam) return; for (const L of [mov.hall, mov.back, mov.yard]) for (const o of L) o.visible = true; for (const p of folk) p.g.visible = true; for (const C of cases) C.g.visible = true; mov.cctvO.visible = false; const c = new THREE.PerspectiveCamera(78, 512 / 300, .1, 40), V = [[-4.2, 2.8, -4.7, 1, .8, 0], [4.2, 2.8, 3.6, -1, .9, -1], [3.4, 3, -14.2, -.6, .6, -10], [1, 2.6, -8.9, -2.6, .6, -6.6]]; cam.updateMatrixWorld(); R.setRenderTarget(T_.cam); R.setClearColor(0x05070c); R.clear(); T_.cam.scissorTest = true;
  V.forEach((v, i) => { const x = i % 2 * 257, y = (i < 2 ? 151 : 0); T_.cam.viewport.set(x, y, 255, 149); T_.cam.scissor.set(x, y, 255, 149); c.position.set(v[0], v[1], v[2]); c.lookAt(v[3], v[4], v[5]); c.updateMatrixWorld(true); R.setRenderTarget(T_.cam); R.render(sRoom, c); R.render(sLive, c); }); R.setRenderTarget(null); mov.cctvO.visible = true;
}
const work = o => { view.act = { kind: 'work', t: 0, at0: o.at.clone(), ...o }; if (o.tool) { view.held = mov.pickTool; view.root.add(view.held); } sfx.cloth(); };
const P3 = (x, y, z) => new V3(x, z, -y);
// точки, на которые можно посмотреть и нажать E
const SPOTS = [
  { p: P3(-2.5, 5.05, 1.05), r: 1.7, on: () => !doors.staff.open, t: 'OPEN DOOR', f() { work({ at: this.p, T: .9, far: 1, label: '', done: () => openDoor(doors.staff) }); } },
  { p: P3(-.16, 9.36, 1.05), r: 1.7, on: () => !doors.yard.open, t: () => zone() === 'yard' && !game.picked ? 'PICK THE LOCK' : 'OPEN DOOR', f() { const go = () => { openDoor(doors.yard); game.picked = true; }; zone() === 'yard' && !game.picked ? work({ at: P3(-.15, 9.42, 1.14), stand: P3(-.22, 10.12, 0), T: 6, tool: 1, lock: 1, tick: sfx.pick, label: 'PICKING THE LOCK', done: go }) : work({ at: this.p, T: .9, far: 1, label: '', done: go }); } },
  { p: P3(.32, 9.12, 1.5), r: 1.8, on: () => !game.cut && !game.cops, t: 'TURN OFF THE ALARM', f() { const kp = (i, j) => P3(.27 + .05 * j, 9.133, 1.47 - .04 * i); work({ at: kp(1, 1), at0: P3(.32, 9.13, 1.46), stand: P3(.30, 8.52, 0), T: 4.2, code: [[0, 1], [2, 0], [1, 2], [3, 1], [1, 0], [3, 2]].map(k => kp(...k)), label: 'TURNING OFF THE ALARM', done() { game.cut = true; sfx.good(); sfx.siren(false); say('ALARM', 'Disarmed.'); } }); } },
  { p: P3(-2.24, 8.85, 1.07), r: 1.9, on: () => !game.wiped, t: 'DELETE FOOTAGE', f() { work({ at: P3(-2.27, 8.60, .785), at0: P3(-2.27, 8.75, .92), stand: P3(-2.27, 8.0, 0), T: 5, keys: 1, tick: sfx.type, every: () => rnd(.07, .2), prog: k => T_.pc.draw(sat(k)), label: 'DELETING FOOTAGE', done() { game.wiped = true; T_.pc.draw(1); mov.cctvM.map = null; mov.cctvM.color.setRGB(.015, .02, .03); mov.cctvM.needsUpdate = true; sfx.good(); } }); } },
  { p: P3(.44, 7.72, .62), r: 2, on: () => !doors.safe.open, t: 'ENTER THE CODE', f() { openPad(); } },
  { p: P3(.62, 7.75, .14), r: 1.9, on: () => doors.safe.t > .8 && !game.gold, t: 'TAKE GOLD', v: 24000, f() { take2(this, 'gold'); } },
  { p: P3(.62, 7.75, .58), r: 1.9, on: () => doors.safe.t > .8 && !game.cash, t: 'TAKE CASH', v: 12500, f() { take2(this, 'cash'); } },
  { p: P3(-2.49, 9.17, 1.91), r: 1.9, on: () => !doors.safe.open, t: 'READ NOTE', f() { sfx.sheet(); say('NOTE', 'Safe, 4 digits. The hour where the clock died, then my red day.', 7); } }
];
for (let k = 0; k < 3; k++) for (let i = 0; i < 4; i++) { const D = () => drawers[k * 4 + i], x = -1.75 + k * .5, h = .17 + i * .325; SPOTS.push({ p: P3(x, 5.89, h + .07), r: 1.95, on: () => !D().open, t: 'OPEN DRAWER', f() { work({ at: this.p, T: .95, far: 1, grip: 1, label: '', done: () => openDrawer(D()) }); } }, { p: P3(x, 6.15, h - .04), r: 1.95, pri: .4, on: () => D().open && D().t > .8 && D().item, t: () => 'TAKE ' + D().item.n, get v() { return D().item?.v; }, f() { takeItem(D()); } }); }
SPOTS.push({ p: P3(2.49, 1.34, .99), r: 1.7, on: () => !reg.open && pl.pos.x > 2.5, t: 'FORCE THE REGISTER', f() { work({ at: P3(2.485, 1.34, .990), at0: P3(2.42, 1.40, 1.02), stand: P3(3.02, 1.42, 0), T: 5, tool: 1, lock: 1, tick: sfx.pick, label: 'FORCING THE REGISTER', done: openReg }); } }, { p: P3(2.60, 1.45, .98), r: 2.0, pri: .6, on: () => reg.open && reg.t > .9 && reg.cash.visible, t: 'TAKE CASH', get v() { return reg.v; }, f() { grab(this.p, 1.8, 'cash', 'TAKING', () => { reg.cash.visible = false; game.money += reg.v; game.jew += reg.v; game.got++; sfx.bills(); }); } });
function take2(S, k) { work({ at: S.p, hold: mov.hands[k], stand: P3(-.18, 7.72, 0), T: 1.9, grip: 1, label: 'TAKING', done() { game[k] = true; game.got++; game.money += S.v; game.jew += S.v; k === 'gold' ? sfx.heavy() : sfx.bills(); mov[k].visible = false; } }); }
// клавиатура сейфа
let padS = ''; function padShow() { $('pads').textContent = padS.padEnd(4, '\u2013').split('').join(' '); }
function openPad() { game.pad = true; padS = ''; padShow(); $('pad').classList.add('on'); inp.aim = false; if (cfg.ctl === 'phone') $('touch').classList.remove('on'); }
function closePad() { game.pad = false; $('pad').classList.remove('on'); if (cfg.ctl === 'phone' && game.state === 'play') $('touch').classList.add('on'); }
function padKey(k) {
  if (!game.pad) return; if (k === 'x') { closePad(); return; } if (k === '<') { padS = padS.slice(0, -1); sfx.key(); padShow(); return; } if (padS.length > 3) return; padS += k; sfx.key(); padShow();
  if (padS.length === 4) setTimeout(() => { if (!game.pad) return; if (padS === game.code) { sfx.good(); closePad(); work({ at: P3(.44, 7.95, .62), stand: P3(-.22, 7.72, 0), T: 1.1, label: '', done() { sfx.safe(); openDoor(doors.safe); } }); } else { sfx.bad(); padS = ''; $('pads').textContent = 'WRONG'; setTimeout(() => game.pad && padShow(), 500); } }, 180);
}
function askClerk(c) { c.asked++; const ok = c.asked > 1 || Math.random() < .6; sfx.gasp(c.pos('head'), 620); if (ok) { game.told = true; say('CLERK', `It's ${game.code.split('').join(' ')}! Please!`, 6); } else say('CLERK', pick(["I only sell the rings, I swear!", "The boss never told me!"]), 3); }
const LEFT = () => { const L = [!game.cut && 'turn off the alarm by the yard door', !game.wiped && 'delete footage on the PC', !(game.gold && game.cash) && 'open the safe under the clock'].filter(Boolean), t = L.join(', '); return t && t[0].toUpperCase() + t.slice(1) + '.'; };
let gT = 0; function tick(dt) {     // свидетели, сирена, полиция, цель
  ambient(dt); doorStep(dt); boxStep(dt); if (game.state !== 'play') return; if (view.act?.prog) view.act.prog(view.act.t / view.act.T);
  if (!game.alarm) for (const p of folk) if (p.vis && p.st !== 'dead') { const h = p.g.position, dx = pl.pos.x - h.x, dz = pl.pos.z - h.z, d = Math.hypot(dx, dz), f = (dx * Math.sin(p.g.rotation.y) + dz * Math.cos(p.g.rotation.y)) / (d || 1); if (f < -.15 && d > 1.6) continue; if ((wpn.drawn && view.show > .8) || (p.guard && (zone() === 'back' || view.act?.kind === 'work'))) { if (!wpn.drawn && p.guard) say('GUARD', "Hey! You can't be back there!"); alarm(); break; } }
  if (game.police !== null && !game.cops) { if (game.cut) game.police = null; else { game.police -= dt; if (game.police < 28 && !snd.si) sfx.siren(true); if (game.police <= 0) sendPolice(); } }
  if (game.cops) { nav.acc -= dt; if (nav.acc < 0) { nav.acc = .35; nav.toPl = nav.field(pl.pos); } }
  mov.led.color.setRGB(...(game.cut ? [.02, .02, .02] : game.alarm ? (clock * 3 % 1 < .5 ? [6, .2, .1] : [.3, .01, .01]) : [.2, 3, .4]));
  if ((gT -= dt) < 0) { gT = .2; const c = game.told ? ` Safe code ${game.code}.` : ''; if (game.cops) goal('Get out', 'Police are inside. Leave by the front door or the gate.' + c); else if (game.alarm && game.police !== null) goal(`Police in ${game.police / 60 | 0}:${String(Math.max(0, Math.ceil(game.police % 60 - .01) % 60)).padStart(2, '0')}`, 'Turn off the alarm in the staff room, next to the yard door.' + c); else if (game.alarm || (game.got && !(zone() === 'back' && LEFT()))) goal('Fill the bag', (game.cut ? 'The alarm is off, nobody is coming.' : 'Leave by the front door or the gate.') + c); else if (cfg.way === 'yard' && !doors.yard.open) goal('Get into the staff room', 'Pick the lock on the back door.'); else if (zone() !== 'hall' && LEFT()) goal('Use the staff room', LEFT() + c); else goal('Rob the jewelry store', cfg.ctl === 'pc' ? 'Press 1 to draw. The staff door is left of the HALDEN sign.' : 'Tap GUN to draw. The staff door is left of the HALDEN sign.'); }
}

/* ---------- 11 интерфейс и ход игры ---------- */
const game = { jew: 0, police: null, cops: false, cut: false, wiped: false, told: false, gold: false, cash: false, picked: false, pad: false, code: '0000', state: 'menu', alarm: false, shotsFired: false, money: 0, shown: 0, kills: 0, got: 0, time: 0, hurt: 0, dt: 0, tick: 0, fine: 0 };
$('hpb').innerHTML = '<span></span>'.repeat(8);
const hudHp = () => [...$('hpb').children].forEach((s, i) => s.style.setProperty('--f', clamp((pl.hp / 12.5 - i) * 100, 0, 100) + '%')), hudAmmo = () => { $('a1').textContent = wpn.mag; $('a2').textContent = '/ ' + wpn.res; $('gn').textContent = wpn.d.name; };
let sayT = 0; const say = (n, s, T = 2.4) => { $('s1').textContent = n + ':'; $('s2').textContent = s; $('say').style.opacity = 1; sayT = T; };
let gK = ''; const goal = (a, b) => { if (gK === a + b) return; gK = a + b; $('o1').textContent = a; $('o2').textContent = b; };
function alarm() { if (game.alarm) return; game.alarm = true; if (!game.cut) game.police = 100; }
let killT = 0; function killed(p) { if (zone(p.g.position) === 'hall') alarm(); if ($('s1').textContent === p.name + ':') sayT = 0; game.kills++; game.fine += 500; game.money -= 500; $('k1').textContent = game.kills; $('k2').textContent = '-$500'; killT = 3.4; }
let focus = null;
function findFocus() {
  focus = null; if (game.state !== 'play' || view.act || wpn.rel || pl.dead || game.pad) return; let best = 9; for (const C of cases) {
    const dx = pl.pos.x - C.x, dz = pl.pos.z - C.z, a = C.g.rotation.y, lx = Math.cos(a) * dx - Math.sin(a) * dz, lz = Math.sin(a) * dx + Math.cos(a) * dz; if (Math.abs(lx) > C.L / 2 + .45 || Math.abs(lz) > 1.0) continue;
    for (const it of C.items) { if (it.taken) continue; const p = it.h.getWorldPosition(new V3); p.y += .05; const d = p.clone().sub(pl.eye), l = d.length(); if (l > 1.75) continue; const an = d.normalize().angleTo(pl.look); if (an < .5 && an * (1 + l * .2) < best) { best = an * (1 + l * .2); focus = { it, C, p, lx, lz }; } }
  }
  for (const S of SPOTS) { if (!S.on()) continue; const d = S.p.clone().sub(pl.eye), l = d.length(); if (l > S.r) continue; const an = d.normalize().angleTo(pl.look); const w = an * (1 + l * .2) * (S.pri || 1); if (an < .42 && w < best) { best = w; focus = { S }; } }
  const c = folk[2]; if (!focus && c && c.st === 'scared' && (!reg.open || (!game.told && !doors.safe.open)) && wpn.drawn && view.show > .7) { const d = c.pos('head').sub(pl.eye), l = d.length(); if (l < 2.9 && d.normalize().angleTo(pl.look) < .3) focus = { ask: c, reg: !reg.open }; }
  if (!focus && game.got) { if (pl.pos.z > 3.1 && Math.abs(pl.pos.x) < 1.1 && pl.look.z > .5) focus = { door: true }; if (pl.pos.x > 2.6 && near(3.5, 12.2) < 1.5 && pl.look.x > .5) focus = { door: true }; }
}
function use() {
  if (game.pad) { closePad(); return; } if (view.act?.kind === 'work' && !view.act.did && view.act.label) { view.act = null; pl.nod = 0; if (view.held) { view.root.remove(view.held); view.held = null; } if (!game.wiped) T_.pc.draw(-1); return; } if (!focus) return; if (focus.door) { finish(true); return; } if (focus.S) { focus.S.f(); return; } if (focus.ask) { focus.reg ? serveClerk(focus.ask) : askClerk(focus.ask); return; } const { C, it, p, lz } = focus, a = C.g.rotation.y, side = lz > 0 ? 1 : -1; const il = p.clone().sub(T0.set(C.x, 0, C.z)), lx = Math.cos(a) * il.x - Math.sin(a) * il.z, sx = clamp(lx, -C.L / 2 + .2, C.L / 2 - .2), sz = side * .66; const stand = new V3(C.x + Math.cos(a) * sx + Math.sin(a) * sz, 0, C.z - Math.sin(a) * sx + Math.cos(a) * sz);
  if (!C.broken) { if (!wpn.drawn) { wpn.drawn = true; sfx.draw(); } alarm(); view.act = { kind: 'smash', t: view.show > .5 ? 0 : -.35, T: 1.25, C, stand, at0: p.clone().setY(C.top) }; } else { view.act = { kind: 'take', t: 0, T: 1.55, it, C, stand, at0: p.clone() }; sfx.cloth(); }
}
let prK = ''; function hud(dt) {
  if (Math.abs(game.shown - game.money) > .5) { const d = game.money - game.shown; game.shown += Math.sign(d) * Math.min(Math.abs(d), Math.max(500, Math.abs(d) * 5) * dt); game.tick -= dt; if (game.tick < 0) { game.tick = .05; sfx.count(); } } else game.shown = game.money; const s = Math.round(game.shown); $('money').textContent = (s < 0 ? '-$' : '$') + Math.abs(s).toLocaleString('en-US'); const b = game.got / (loot.length + 8); $('ring').setAttribute('stroke-dasharray', (213.6 * b).toFixed(1) + ' 214'); $('bagp').textContent = 'BAG ' + Math.round(b * 100) + '%';
  killT = Math.max(0, killT - dt); const k = $('kills'); k.style.opacity = sat(killT / .5); k.style.transform = `scale(${1 + .4 * sat((killT - 3.15) / .25)})`; sayT -= dt; if (sayT < 0) $('say').style.opacity = 0; game.hurt = damp(game.hurt, 0, 1.6, dt); const low = sat((40 - pl.hp) / 40); $('hurt').style.opacity = pl.dead ? 1 : Math.max(game.hurt * .85, low * .75); mOut.uniforms.hurt.value = low * .5; mOut.uniforms.dead.value = damp(mOut.uniforms.dead.value, pl.dead ? 1 : 0, 2, dt);
  findFocus(); const wk = view.act?.kind === 'work' && view.act.label ? view.act : null, FS = focus?.S; const t = wk ? wk.label + ' ' + Math.round(sat(wk.t / wk.T) * 100) + '%' : FS ? (typeof FS.t === 'function' ? FS.t() : FS.t) : focus?.ask ? (focus.reg ? 'MAKE HER OPEN THE REGISTER' : 'ASK FOR THE SAFE CODE') : focus ? focus.door ? 'LEAVE' : !focus.C.broken ? 'SMASH GLASS' : 'TAKE ' + NAMES[focus.it.kind][0] : ''; const V = FS ? FS.v : focus?.C?.broken ? focus.it.v : 0, key = t + (V || ''); if (key !== prK) { prK = key; $('prompt').classList.toggle('on', !!t); $('prompt').classList.toggle('low', !!wk); $('pt').textContent = t; $('pv').textContent = V ? '$' + V.toLocaleString('en-US') : ''; $('pk').textContent = cfg.ctl === 'pc' ? 'E' : '+'; }
}
function start() {
  audioOn(); if (snd.out) snd.out.gain.value = cfg.vol; game.state = 'play'; for (const p of ['start', 'plan', 'settings', 'end']) $(p).classList.remove('on'); $('hud').classList.add('on'); applyCtl(); lock();
}
function reset() {
  Object.assign(game, { alarm: false, shotsFired: false, money: 0, shown: 0, kills: 0, got: 0, time: 0, hurt: 0, fine: 0, jew: 0, police: null, cops: false, cut: false, wiped: false, told: false, gold: false, cash: false, picked: false }); closePad(); sfx.siren(false); Object.assign(pl, { yaw: 0, pit: -.05, hp: 100, dead: false, nod: 0, h: 1.66 }); pl.pos.set(0, 0, 3.05); if (cfg.way === 'yard') { pl.pos.set(3.15, 0, -11.75); pl.yaw = 2.15; } pl.vel.set(0, 0, 0); for (const k in GUNS) wpn.all[k] = { mag: GUNS[k].cap, res: GUNS[k].res }; Object.assign(wpn, { rel: 0, next: 0, to: null, drawn: false }); hold(cfg.main); view.show = 0;
  for (const k in doors) { doors[k].open = false; doors[k].t = 0; doors[k].fast = false; } setBoxes(); { const H = 1 + (Math.random() * 12 | 0), d = 10 + (Math.random() * 19 | 0); game.code = String(H).padStart(2, '0') + d; mov.hand.rotation.z = -H * Math.PI / 6; T_.cal.draw(d); T_.note.draw(); T_.pc.draw(-1); } mov.gold.visible = mov.cash.visible = true; boxReset(); mov.cctvM.map = T_.cam.texture; mov.cctvM.color.setRGB(1.1, 1.25, 1.15); mov.cctvM.needsUpdate = true; zNow = ''; gT = 0; cops.forEach(p => p.reset()); view.act = null; view.lock = false; inp.crouch = false; aimer.m = null; killT = 0;
  if (view.held) { view.root.remove(view.held); view.held = null; } for (const C of cases) { C.broken = false; C.pane.visible = true; C.items.forEach(i => { i.taken = false; i.l.visible = true; }); } bits.forEach(b => b.o.parent?.remove(b.o)); bits.length = 0; holes.forEach(h => sLive.remove(h)); holes.length = 0; folk.forEach(p => p.reset()); hudHp(); hudAmmo(); gK = '';
}
function finish(ok) { if (game.state === 'end') return; game.state = 'end'; closePad(); sfx.siren(false); const cut = game.wiped ? 0 : Math.round(game.jew * .25 / 50) * 50; document.exitPointerLock?.(); $('hud').classList.remove('on'); $('touch').classList.remove('on'); $('gear').classList.remove('on'); $('prompt').classList.remove('on'); prK = ''; $('e1').textContent = ok ? 'You got out' : 'You went down'; const m = v => (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US'), t = game.time | 0; $('e2').innerHTML = [['Items taken', `${game.got} of ${loot.length + 8}`], ['Loot', m(game.jew)], ['Kill penalty', m(-game.fine)], [game.wiped ? 'Footage deleted' : 'Cameras saw you', m(-cut)], ['Time', `${t / 60 | 0}:${String(t % 60).padStart(2, '0')}`], ['Take home', ok ? m(game.money - cut) : '$0']].map(([a, b]) => `<div class="st"><span>${a}</span><b>${b}</b></div>`).join(''); $('end').classList.add('on'); }
function openSet() { if (game.state === 'play') game.state = 'pause'; $('settings').classList.add('on'); $('start').classList.remove('on'); $('restart').style.display = game.state === 'pause' ? '' : 'none'; document.exitPointerLock?.(); applyCtl(); }
function closeSet() { $('settings').classList.remove('on'); if (game.state === 'pause') start(); else $('start').classList.add('on'); }
function applyCtl() {
  const ph = cfg.ctl === 'phone'; $('touch').classList.toggle('on', ph && game.state === 'play'); document.body.classList.toggle('t', ph); $('gear').classList.toggle('on', game.state === 'play' && (ph || free)); $('keys').style.display = ph ? 'none' : ''; for (const [id, k] of [['pW', 'main'], ['pE', 'way']]) for (const b of $(id).children) { const y = b.dataset.v === cfg[k]; b.classList.toggle('on', y); b.setAttribute('aria-pressed', y); } for (const [id, k] of [['sCtl', 'ctl'], ['sQ', 'q']]) for (const b of $(id).children) b.classList.toggle('on', b.dataset.v === cfg[k]); $('sSen').value = cfg.sen; $('sVol').value = cfg.vol; prK = '';
}
for (const [id, k] of [['sCtl', 'ctl'], ['sQ', 'q']]) $(id).onclick = e => { const v = e.target.dataset.v; if (!v) return; cfg[k] = v; saveCfg(); applyCtl(); if (k === 'q') resize(); sfx.ui(); };
$('sSen').oninput = e => { cfg.sen = +e.target.value; saveCfg(); }; $('sVol').oninput = e => { cfg.vol = +e.target.value; if (snd.out) snd.out.gain.value = cfg.vol; saveCfg(); };
for (const [id, k] of [['pW', 'main'], ['pE', 'way']]) $(id).onclick = e => { const v = e.target.closest('button')?.dataset.v; if (!v) return; cfg[k] = v; saveCfg(); applyCtl(); audioOn(); sfx.ui(); };
const toPlan = () => { audioOn(); sfx.ui(); game.state = 'menu'; for (const p of ['start', 'end', 'settings']) $(p).classList.remove('on'); $('plan').classList.add('on'); applyCtl(); }; $('play').onclick = $('change').onclick = toPlan; $('back1').onclick = () => { $('plan').classList.remove('on'); $('start').classList.add('on'); }; $('go').onclick = () => { reset(); start(); camShot(); }; $('pad').onclick = e => { const k = e.target.dataset.k; if (k) padKey(k); }; $('set1').onclick = $('gear').onclick = openSet; $('resume').onclick = closeSet; $('restart').onclick = $('again').onclick = () => { reset(); start(); camShot(); };
$('prompt').onclick = () => use();
// клавиатура и мышь
let locked = false, free = false; function lock() { if (cfg.ctl !== 'pc') return; canvas.focus(); try { const p = canvas.requestPointerLock?.(); p?.catch?.(() => { free = true; applyCtl(); }); } catch (e) { free = true; } }
document.addEventListener('pointerlockchange', () => { const was = locked; locked = document.pointerLockElement === canvas; if (locked) free = false; if (was && !locked && game.state === 'play' && !pl.dead) openSet(); }); document.addEventListener('pointerlockerror', () => { free = true; applyCtl(); });
const keys = {}; const mv = () => { inp.f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0); inp.r = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0); inp.run = !!(keys.ShiftLeft || keys.ShiftRight); };
addEventListener('keydown', e => { if (e.code === 'Escape') { if (game.state === 'play') openSet(); else if ($('settings').classList.contains('on')) closeSet(); return; } if (game.state !== 'play' || cfg.ctl !== 'pc') return; if (/Arrow|Space|Tab/.test(e.code)) e.preventDefault(); if (e.repeat) return; if (game.pad) { const n = /^(?:Digit|Numpad)(\d)$/.exec(e.code); if (n) { padKey(n[1]); return; } if (e.code === 'Backspace') { padKey('<'); return; } } keys[e.code] = 1; mv(); if (e.code === 'KeyE') use(); if (e.code === 'KeyR') reload(); if (e.code === 'Digit1') slot(cfg.main); if (e.code === 'Digit2') slot('usp'); if (e.code === 'KeyQ') toggleGun(); if (e.code === 'KeyC' || e.code === 'ControlLeft') inp.crouch = !inp.crouch; });
addEventListener('keyup', e => { keys[e.code] = 0; if (cfg.ctl === 'pc') mv(); }); addEventListener('blur', () => { for (const k in keys) keys[k] = 0; mv(); inp.aim = inp.fire = false; });
canvas.addEventListener('mousedown', e => { if (game.state !== 'play' || cfg.ctl !== 'pc') return; if (!locked && !free) { lock(); return; } if (e.button === 0) { if (!wpn.drawn) toggleGun(); else inp.fire = true; } if (e.button === 2) inp.aim = true; }); addEventListener('mouseup', e => { if (e.button === 0) inp.fire = false; if (e.button === 2) inp.aim = false; }); addEventListener('wheel', () => { if (game.state === 'play' && cfg.ctl === 'pc' && !game.pad) swap(); }, { passive: true }); addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => { if (game.state !== 'play' || cfg.ctl !== 'pc' || !(locked || free)) return; const k = .0021 * cfg.sen; inp.look[0] += clamp(e.movementX, -250, 250) * k; inp.look[1] += clamp(e.movementY, -250, 250) * k; });
// сенсор
{ const st = $('stick'), kn = $('knob'); let id = null, ox = 0, oy = 0; const mvz = $('move'), lkz = $('look'); mvz.onpointerdown = e => { id = e.pointerId; mvz.setPointerCapture(id); ox = e.clientX; oy = e.clientY; st.style.left = ox + 'px'; st.style.top = oy + 'px'; }; mvz.onpointermove = e => { if (e.pointerId !== id) return; let x = e.clientX - ox, y = e.clientY - oy; const l = Math.hypot(x, y), m = 46; inp.run = l > 78; if (l > m) { x *= m / l; y *= m / l; } kn.style.transform = `translate(${x}px,${y}px)`; inp.r = x / m; inp.f = -y / m; }; mvz.onpointerup = mvz.onpointercancel = e => { if (e.pointerId !== id) return; id = null; inp.f = inp.r = 0; inp.run = false; kn.style.transform = ''; };
  const drag = (el, dn, up) => { let i = null, x = 0, y = 0; el.addEventListener('pointerdown', e => { i = e.pointerId; el.setPointerCapture(i); x = e.clientX; y = e.clientY; dn?.(); }); el.addEventListener('pointermove', e => { if (e.pointerId !== i) return; const k = .0052 * cfg.sen; inp.look[0] += (e.clientX - x) * k; inp.look[1] += (e.clientY - y) * k; x = e.clientX; y = e.clientY; }); const f = e => { if (e.pointerId !== i) return; i = null; up?.(); }; el.addEventListener('pointerup', f); el.addEventListener('pointercancel', f); };
  drag(lkz); drag($('tFire'), () => { if (!wpn.drawn) toggleGun(); else inp.fire = true; }, () => inp.fire = false); $('tAim').onpointerdown = () => inp.aim = !inp.aim; $('tRel').onpointerdown = reload; $('tCr').onpointerdown = () => inp.crouch = !inp.crouch; $('tDraw').onpointerdown = toggleGun; $('tSwap').onpointerdown = swap; }

/* ---------- сцена ---------- */
function buildRoom() {
  const s = A.room.scene, I = A.info; for (const g of ['shell', 'furn', 'back', 'yard']) { const o = s.getObjectByName(g), lm = A['lm_' + g]; lm.channel = 1; o.traverse(m => { if (m.isMesh) { m.material = lit(m.material.name, lm, g === 'back' || g === 'yard' ? A.env2 : A.env, g === 'yard' ? 'yard' : ''); m.raycast = acceleratedRaycast; computeBoundsTree.call(m.geometry); if (m.material.name === 'side') { m.visible = false; m.raycast = () => { }; } } }); sRoom.add(o); solidMeshes.push(o); }
  mov.hall = [solidMeshes[0], solidMeshes[1]]; mov.backG = solidMeshes[2]; mov.yardG = solidMeshes[3];
  const e = s.getObjectByName('emis'); e.traverse(m => { if (m.isMesh) { const c = EM[m.material.name] || [2, 2, 2]; m.material = new THREE.MeshBasicMaterial({ color: new THREE.Color(...c), side: THREE.DoubleSide }); } }); sRoom.add(e);
  const mi = s.getObjectByName('mirror'); mi.traverse(m => { if (m.isMesh) m.material = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: .02, envMap: A.env, side: THREE.DoubleSide }); }); sRoom.add(mi); mov.hall.push(mi);
  const w = s.getObjectByName('winglass'); w.traverse(m => { if (m.isMesh) m.material = glassMat(.14); }); sGlass.add(w); mov.hall.push(w); const vg = s.getObjectByName('vaseglass'); vg.traverse(m => { if (m.isMesh) { m.material = glassMat(.34); m.material.color.setRGB(.05, .16, .15); } }); sGlass.add(vg);
  { const S = A.street.scene, o = S.getObjectByName('street'), lm = A.lm_street; lm.channel = 1; o.traverse(m => { if (m.isMesh) m.material = lit(m.material.name, lm, A.env2, 'street'); }); sRoom.add(o); mov.hall.push(o);
    // комнаты за окнами дома напротив: ложный объём в шейдере
    const wm = shop => new THREE.ShaderMaterial({ side: THREE.DoubleSide, vertexShader: 'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}', fragmentShader: `varying vec3 w;float h(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*7.13);}
void main(){vec2 P=vec2(${shop ? '4.8,3.1' : '2.4,3.0'});vec2 o=vec2(${shop ? '-16.8,0.' : '-16.8,3.6'});vec2 q=(w.xy-o)/P;vec2 id=floor(q);vec2 f=fract(q)*P;float dp=${shop ? '3.4' : '2.6'};vec3 d=normalize(w-cameraPosition);
vec3 t;t.x=d.x>0.?(P.x-f.x)/d.x:-f.x/min(d.x,-1e-4);t.y=d.y>0.?(P.y-f.y)/d.y:-f.y/min(d.y,-1e-4);t.z=dp/max(abs(d.z),1e-4);float k=min(t.x,min(t.y,t.z));vec3 p=vec3(f,0.)+vec3(d.x,d.y,abs(d.z))*k;float r=h(id+${shop ? '3.1' : '1.7'}),r2=h(id*1.7+9.2);
vec3 wall=mix(vec3(.62,.44,.27),mix(vec3(.42,.46,.44),vec3(.60,.34,.24),r2),r);vec3 c=wall;
if(k==t.z){${shop ? 'vec2 s=vec2(p.x/(.16+.14*h(vec2(floor(p.y/.42),id.x))),p.y/.42);vec2 si=floor(s),sf=fract(s);float on=step(.16,h(si+id*7.))*step(.3,p.y)*step(p.y,2.3);vec3 bc=mix(vec3(.62,.50,.36),vec3(.30,.20,.14),h(si+1.1));bc=mix(bc,vec3(.70,.68,.62),step(.72,h(si+4.7)));bc=mix(bc,vec3(.36,.14,.10),step(.86,h(si+8.3)));c=mix(wall*.55,bc*.8,on*step(.08,sf.x)*step(sf.x,.92)*step(sf.y,.45+.45*h(si+2.2)));c*=1.-.6*step(.93,sf.y);' : 'float a=step(abs(p.x-P.x*(.35+.3*r2)),.34)*step(abs(p.y-1.75),.26);c=mix(wall,vec3(.10,.13,.17)+.3*r,a);c*=1.-.45*step(p.y,.9)*step(.25,p.x)*step(p.x,1.6);'}}
else if(k==t.y)c=d.y>0.?vec3(.75,.70,.62):vec3(.20,.13,.08);else c=wall*.8;
vec3 L=vec3(P.x*.5,P.y-.45,dp*.5);float ld=distance(p,L);c*=${shop ? '1.7/(1.+ld*ld*.35)' : '1.35/(1.+ld*ld*.75)'};c*=vec3(1.,.80,.56);
${shop ? 'c*=.95;' : 'float e=min(f.x-.65,1.75-f.x);float cu=step(e,.13+.16*r2);float fold=.75+.25*sin(f.x*70.);vec3 cl=mix(vec3(.55,.42,.30),vec3(.42,.24,.18),r)*fold*.55;c=mix(c,cl,cu);if(r2>.62)c=mix(c,vec3(.70,.55,.36)*.62*(.9+.1*sin(w.y*120.)),step(1.75-r,f.y-.0));'}
gl_FragColor=vec4(c*${shop ? '1.5' : '1.0'},1.);}` });
    for (const [n, k] of [['win', false], ['shop', true]]) { const o = S.getObjectByName(n); o.traverse(m => { if (m.isMesh) m.material = wm(k); }); sRoom.add(o); mov.hall.push(o); }
    const sg = S.getObjectByName('sign'); sg.traverse(m => { if (m.isMesh) m.material = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.15, .72) }); }); sRoom.add(sg); mov.hall.push(sg); }
  allBoxes = I.boxes.map(b => ({ x0: b[0], x1: b[2], z0: -b[3], z1: -b[1], h: b[4], soft: b[5] === 'soft' || b[5] === 'front', front: b[5] === 'front', c: /^case/.test(b[5]) ? +b[5].slice(4) : undefined, door: { door1: 'staff', door2: 'yard' }[b[5]] })); nav.build();
  // свет для людей и предметов
  zl = { h: new THREE.HemisphereLight(), p: [0, 1, 2].map(() => new THREE.PointLight(0xffffff, 0, 10, 1.7)) }; sLive.add(zl.h, ...zl.p); const b = new THREE.DirectionalLight(0x8fb0ff, .28); b.position.set(0, 1.5, 5); sLive.add(b);
  flashL = new THREE.PointLight(0xffb060, 0, 7, 1.6); sLive.add(flashL); const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 1, 32, 32, 30); g.addColorStop(0, '#fff'); g.addColorStop(.25, 'rgba(255,220,140,.9)'); g.addColorStop(1, 'rgba(255,120,20,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); x.globalCompositeOperation = 'lighter'; for (let i = 0; i < 5; i++) { x.save(); x.translate(32, 32); x.rotate(i * 1.26); x.fillStyle = 'rgba(255,200,110,.7)'; x.beginPath(); x.moveTo(0, -3); x.lineTo(30, 0); x.lineTo(0, 3); x.fill(); x.restore(); } flashS = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), color: new THREE.Color(5, 4, 3), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); flashS.visible = false; sGlass.add(flashS);
}
function cast() {
  const h = Math.PI / 2; folk.push(new Person(A.guard1, { x: -1.75, y: 4.35, yaw: 0, guard: true, name: 'GUARD', clip: 'idle' }), new Person(A.guard2, { x: 3.15, y: -3.45, yaw: -h - .5, guard: true, name: 'GUARD', clip: 'idle2' }), new Person(A.clerk, { x: 3.2, y: -.35, yaw: -h, name: 'CLERK', f0: 620, clip: 'idle' }), new Person(A.lady, { x: -2.98, y: -.55, yaw: -h + .15, name: 'CUSTOMER', f0: 690, clip: 'idle2' }), new Person(A.gent, { x: -.25, y: 1.42, yaw: 0 + .1, name: 'CUSTOMER', f0: 330, clip: 'idle2', carry: true }));
  for (let i = 0; i < 8; i++) { const g = i % 4 === 2 ? A.cop : A.swat; cops.push(new Person({ scene: cloneRig(g.scene), animations: g.animations }, { x: 0, y: -6, yaw: 0, cop: true, name: 'POLICE', clip: 'idle' })); }
}

/* ---------- 12 цикл ---------- */
let last = 0, clock = 0; function step(dt) {
  clock += dt; game.dt = dt; if (game.state === 'play') { game.time += dt; }
  if (game.state !== 'pause') { aimer.step(dt); plStep(dt); if (game.state === 'play' && inp.fire) { if (!wpn.d.auto || !wpn.drawn) inp.fire = false; trigger(clock); } tick(dt); for (const p of folk) p.update(dt); if (game.cops) for (const p of cops) p.update(dt); zoneStep(dt); bitsStep(dt); viewStep(dt, clock); flashT -= dt; if (flashT < 0) { flashS.visible = false; flashL.intensity = 0; } }
  if (game.state === 'play') hud(dt); if (game.state === 'menu') { const a = clock * .05; cam.position.set(-1.9 + Math.sin(a) * .35, 1.55, 2.7); cam.rotation.set(-.06, -.36 + Math.sin(a * 1.3) * .06, 0); cam.fov = 58; cam.updateProjectionMatrix(); cam.updateMatrixWorld(true); view.root.visible = false; } aimer.draw(); mOut.uniforms.time.value = clock % 10;
}
function loop(t) { requestAnimationFrame(loop); const dt = Math.min(.05, (t - last) / 1000 || .016); last = t; step(dt); draw(); }
applyCtl(); resize();
stage('download'); loadAll().then(() => { stage('building'); buildRoom(); buildCases(); buildView(); cast(); buildProps(); reset(); stage('first frames'); setTimeout(() => stage(''), 9000); const b = $('play'); b.textContent = 'Plan the job'; b.disabled = false; if (window.__test) window.__g = { arm, step, draw, game, pl, wpn, view, folk, cases, inp, aimer, start, doors, drawers, reg, TREAT, serveClerk, cops, nav, SPOTS, alarm, sendPolice, hold, slot, cfg, padKey, camShot, view, zone, tick, all, mov, use, trigger, reset, cam, THREE, smash, clock: () => clock }; else requestAnimationFrame(loop); }).catch(e => { console.error(e); stage(''); $('play').textContent = 'Could not load: ' + e.message; });
