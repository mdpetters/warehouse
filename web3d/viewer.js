// Ontario NOx case 301: WebGL viewer of the model geometry, ground maps and NOx plume (three.js).
// Data come from pipeline/models/udales/realistic/viz3d/web3d_export.py and web3d_plume.py.
// URL parameters (for embedding, e.g. in reveal.js slides):
//   map=roads|emissions|sources|terrain  plume=0|1  time=10800  levels=0,1,2  zexag=2
//   view=overview|district|top  ui=0 (hide the control panel)  labels=0|1  stacks=0|1  legend=0|1
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const Q = new URLSearchParams(location.search);
const qp = (k, d) => (Q.has(k) ? Q.get(k) : d);
const S = 1 / 1000;                                   // model metres -> world km
const DATA = './data/';

function stateFrom(P) {
  const g = (k, d) => (P.has(k) ? P.get(k) : d);
  return {
    map: g('map', 'roads'), plume: g('plume', '0') === '1', time: +g('time', 10800),
    levels: new Set(g('levels', '0,1,2').split(',').filter(s => s !== '').map(Number)),
    zexag: +g('zexag', 2), labels: g('labels', '1') === '1', stacks: g('stacks', '0') === '1',
    buildings: g('bld', '1') === '1', view: g('view', 'overview'),
  };
}
const state = stateFrom(Q);
if (qp('ui', '1') === '0') document.body.classList.add('noui');
if (qp('title', '1') === '0') document.body.classList.add('notitle');
if (qp('legend', '1') === '0') document.getElementById('legend').classList.add('hidden');

// ---------------------------------------------------------------- renderer, scene, camera
const host = document.getElementById('view');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
} catch (err) {
  // WebGL can fail to start (no GPU, too many contexts); retry once, then explain
  if (!Q.has('retry')) { Q.set('retry', '1'); setTimeout(() => location.replace(location.pathname + '?' + Q.toString()), 800); }
  document.getElementById('loading').textContent = 'WebGL could not start in this browser (' + err.message + '). Try reloading the page.';
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(host.clientWidth, host.clientHeight);
renderer.setClearColor(0xffffff, 1);
host.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.setSize(host.clientWidth, host.clientHeight);
Object.assign(labelRenderer.domElement.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none' });
host.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, host.clientWidth / host.clientHeight, 0.05, 400);
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a857a, 1.55));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-20, 30, 25);
scene.add(sun);

const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.maxPolarAngle = 0.47 * Math.PI; controls.minDistance = 0.3; controls.maxDistance = 120;
controls.screenSpacePanning = false;

// world group: model coordinates (x east, y north, z up, metres) -> three.js (y up, km)
const world = new THREE.Group();
world.rotation.x = -Math.PI / 2;
scene.add(world);

let SC;                                   // scene.json
const tex = {};
let terrainMesh, terrainMatTex, terrainMatHyp, skirt, bldMesh, bldColWh, bldColGrey, stackMesh;
const labelObjs = [];
const plumeGroup = new THREE.Group(); world.add(plumeGroup);
const plumeCache = new Map();

function setExag(z) {
  state.zexag = z;
  world.scale.set(S, S, S * z);
  world.position.set(-SC.Lx / 2 * S, 0, SC.Ly / 2 * S);
  document.getElementById('zxv').textContent = z;
}

function views(name) {
  const tgt = new THREE.Vector3(), pos = new THREE.Vector3();
  const w = (x, y) => new THREE.Vector3((x - SC.Lx / 2) * S, 0, -(y - SC.Ly / 2) * S);
  if (name === 'district') { tgt.copy(w(20500, 11000)); pos.copy(tgt).add(new THREE.Vector3(-2.2, 4.2, 6.5)); }
  else if (name === 'top') { tgt.set(0, 0, 0); pos.set(0, 46, 0.01); }
  else { tgt.set(0.8, 0, -1.2); pos.set(-8, 21, 31); }
  camera.position.copy(pos); controls.target.copy(tgt); controls.update();
}

// ---------------------------------------------------------------- loaders
const getBin = async f => (await fetch(DATA + f)).arrayBuffer();
const loader = new THREE.TextureLoader();
function getTex(name) {
  if (tex[name]) return tex[name];
  const t = loader.load(DATA + SC.maps[name], () => render());
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (name !== 'roads') { t.magFilter = THREE.NearestFilter; }
  tex[name] = t;
  return t;
}

function hypso(h, hmax) {
  const stops = [[0, [0xdf, 0xe8, 0xcf]], [0.25, [0xea, 0xe2, 0xc0]], [0.5, [0xd9, 0xc2, 0x9a]], [0.75, [0xb8, 0x97, 0x70]], [1, [0x8f, 0x74, 0x58]]];
  const x = Math.min(Math.max(h / hmax, 0), 1);
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [x0, c0] = stops[i - 1], [x1, c1] = stops[i], f = (x - x0) / (x1 - x0);
      return c0.map((c, k) => (c + f * (c1[k] - c)) / 255);
    }
  }
  return stops[4][1].map(c => c / 255);
}

async function buildTerrain() {
  const T = SC.terrain, nx = T.nx, ny = T.ny, dx = T.dx;
  const h = new Float32Array(await getBin(T.file));
  const pos = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), col = new Float32Array(nx * ny * 3);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, z = h[k];
    pos.set([i * dx, j * dx, z], 3 * k); uv.set([i / (nx - 1), j / (ny - 1)], 2 * k);
    col.set(hypso(z, T.zmax * 0.8), 3 * k);
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6); let n = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx[n++] = a; idx[n++] = b; idx[n++] = d; idx[n++] = a; idx[n++] = d; idx[n++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  terrainMatTex = new THREE.MeshLambertMaterial({ map: null });
  terrainMatHyp = new THREE.MeshLambertMaterial({ vertexColors: true });
  terrainMesh = new THREE.Mesh(g, terrainMatTex);
  world.add(terrainMesh);
  // skirt around the domain edge, down to 40 m below the domain base
  const zb = -40, sp = [], si = [];
  const edge = [];
  for (let i = 0; i < nx; i++) edge.push([i, 0]);
  for (let j = 1; j < ny; j++) edge.push([nx - 1, j]);
  for (let i = nx - 2; i >= 0; i--) edge.push([i, ny - 1]);
  for (let j = ny - 2; j > 0; j--) edge.push([0, j]);
  edge.push(edge[0]);
  edge.forEach(([i, j], m) => {
    sp.push(i * dx, j * dx, h[j * nx + i], i * dx, j * dx, zb);
    if (m > 0) { const a = 2 * (m - 1), b = 2 * m; si.push(a, a + 1, b + 1, a, b + 1, b); }
  });
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(sp), 3));
  sg.setIndex(si); sg.computeVertexNormals();
  skirt = new THREE.Mesh(sg, new THREE.MeshLambertMaterial({ color: 0xb3ada3, side: THREE.DoubleSide }));
  world.add(skirt);
}

async function buildBuildings() {
  const B = SC.buildings, buf = await getBin(B.file);
  const P = new Float32Array(buf, 0, B.nv * 3);
  const I = new Uint32Array(buf, B.nv * 12, B.nt * 3);
  const C = new Uint8Array(buf, B.nv * 12 + B.nt * 12, B.nv);
  // non-indexed copy so every face gets its own normal (crisp walls in any WebGL version)
  const n3 = I.length;
  const pos = new Float32Array(n3 * 3);
  bldColWh = new Uint8Array(n3 * 3); bldColGrey = new Uint8Array(n3 * 3);
  const wh = [0xb0, 0x7a, 0x4f], gr = [0x9a, 0x9f, 0xa8];
  for (let k = 0; k < n3; k++) {
    const v = I[k];
    pos[3 * k] = P[3 * v]; pos[3 * k + 1] = P[3 * v + 1]; pos[3 * k + 2] = P[3 * v + 2];
    bldColGrey.set(gr, 3 * k); bldColWh.set(C[v] ? wh : gr, 3 * k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(bldColWh), 3, true));
  g.computeVertexNormals();
  bldMesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  world.add(bldMesh);
}

function buildStacks() {
  const geo = new THREE.CylinderGeometry(45, 45, 1, 10); geo.rotateX(Math.PI / 2); geo.translate(0, 0, 0.5);
  stackMesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0x00a6c8 }), SC.stacks.length);
  const m = new THREE.Matrix4();
  SC.stacks.forEach(([x, y, z], k) => {
    m.makeScale(1, 1, Math.max(z, 40)); m.setPosition(x, y, 0);
    stackMesh.setMatrixAt(k, m);
  });
  world.add(stackMesh);
}

function buildLabels() {
  for (const mk of SC.markers) {
    const div = document.createElement('div');
    div.className = 'lbl ' + mk.kind; div.textContent = mk.label;
    const o = new CSS2DObject(div);
    const hz = mk.kind === 'aqs' ? 380 : mk.kind === 'place' ? 260 : 160;
    o.position.set(mk.x, mk.y, mk.z + hz);
    o.center.set(0.5, 1.0);
    world.add(o); labelObjs.push(o);
    const pin = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(mk.x, mk.y, mk.z),
      new THREE.Vector3(mk.x, mk.y, mk.z + hz)]), new THREE.LineBasicMaterial({ color: mk.kind === 'aqs' ? 0x00427a : 0x8b0000 }));
    world.add(pin); labelObjs.push(pin);
  }
}

async function plumeMeshes(time) {
  if (plumeCache.has(time)) return plumeCache.get(time);
  const e = SC.plume.times.find(t => t.time === time);
  const opac = [0.22, 0.4, 0.9];
  const meshes = await Promise.all(e.meshes.map(async (m, i) => {
    if (!m) return null;
    const buf = await getBin(m.file);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, 0, m.nv * 3), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, m.nv * 12, m.nt * 3), 1));
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ color: SC.plume.colors[i], transparent: true, opacity: opac[i] ?? 0.5,
      depthWrite: i === e.meshes.length - 1, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 10 - i;                      // innermost (highest level) first
    return mesh;
  }));
  plumeCache.set(time, meshes);
  return meshes;
}

// ---------------------------------------------------------------- state -> scene
async function apply() {
  if (state.map === 'terrain') { terrainMesh.material = terrainMatHyp; }
  else { terrainMatTex.map = getTex(state.map); terrainMatTex.needsUpdate = true; terrainMesh.material = terrainMatTex; }
  bldMesh.visible = state.buildings;
  bldMesh.geometry.attributes.color.array.set(state.map === 'roads' || state.map === 'terrain' ? bldColWh : bldColGrey);
  bldMesh.geometry.attributes.color.needsUpdate = true;
  stackMesh.visible = state.stacks;
  labelObjs.forEach(o => { o.visible = state.labels; });
  plumeGroup.clear();
  document.getElementById('plumeBox').classList.toggle('hidden', !state.plume);
  if (state.plume) {
    const ms = await plumeMeshes(state.time);
    ms.forEach((m, i) => { if (m && state.levels.has(i)) plumeGroup.add(m); });
  }
  legend(); syncUI(); render();
}

function fmt(v) { return v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v >= 0.1 ? v.toFixed(2) : v.toPrecision(1); }

function legend() {
  const el = document.getElementById('legend');
  const L = SC.legends[state.map];
  let h = '';
  if (state.map === 'terrain') {
    h += `<div class="title">Model terrain (USGS 3DEP, regional slope removed)</div>
      <div class="bar" style="background:linear-gradient(90deg,#dfe8cf,#eae2c0,#d9c29a,#b89770,#8f7458)"></div>
      <div class="ticks"><span>0 m</span><span>${(SC.terrain.zmax * 0.8).toFixed(0)} m above the domain base</span></div>`;
  } else if (L) {
    h += `<div class="title">${L.title}</div>`;
    if (L.kind === 'cat') {
      for (const [lab, c] of L.entries) h += `<div class="row"><span class="sw" style="background:${c}"></span>${lab}</div>`;
      for (const [lab, c] of (L.buildings || [])) if (state.buildings) h += `<div class="row"><span class="sw" style="background:${c}"></span>${lab}</div>`;
      if (L.note) h += `<div class="note">${L.note}</div>`;
    } else if (L.kind === 'div') {
      const n = Math.round(Math.log10(L.vmax / L.vmin));
      const ticks = Array.from({ length: n + 1 }, (_, k) => L.vmin * 10 ** k);
      h += `<div class="note" style="margin-top:2px">upward</div>
            <div class="bar" style="background:linear-gradient(90deg,${L.pos_stops.join(',')})"></div>
            <div class="ticks">${ticks.map(t => `<span>${fmt(t)}</span>`).join('')}</div>
            <div class="note" style="margin-top:4px">downward</div>
            <div class="bar" style="background:linear-gradient(90deg,${L.neg_stops.join(',')})"></div>
            <div class="ticks">${ticks.map(t => `<span>−${fmt(t)}</span>`).join('')}</div>
            <div class="note">${L.label}</div><div class="note">${L.note}</div>`;
    } else {
      const n = Math.round(Math.log10(L.vmax / L.vmin));
      const ticks = Array.from({ length: n + 1 }, (_, k) => L.vmin * 10 ** k);
      h += `<div class="bar" style="background:linear-gradient(90deg,${L.stops.join(',')})"></div>
            <div class="ticks">${ticks.map(t => `<span>${fmt(t)}</span>`).join('')}</div>
            <div class="note">${L.label}; light grey: no emission</div>`;
    }
    if (state.stacks && (L.points || []).length) h += `<div class="row"><span class="dot" style="background:#00a6c8"></span>NEI point source (stack)</div>`;
  }
  if (state.plume) {
    const e = SC.plume.times.find(t => t.time === state.time);
    h += `<div class="title" style="margin-top:8px">NOx plume, ${e.label}</div>`;
    SC.plume.levels.forEach((lv, i) => {
      if (state.levels.has(i)) h += `<div class="row"><span class="sw" style="background:${SC.plume.colors[i]}"></span>NOx excess &gt; ${lv} ppb</div>`;
    });
    h += `<div class="note">sum of the 7 source tracers (NO₂-eq.), 100 m block means; the boundary layer is ~0.9–1.3 km deep</div>`;
  }
  h += `<div class="note">Heights ×${state.zexag}. Ontario case 301, 36 × 20 km, 20 m grid.</div>`;
  el.innerHTML = h;
}

// ---------------------------------------------------------------- UI
function seg(id, items, get, set) {
  const box = document.getElementById(id); box.innerHTML = '';
  for (const [val, lab] of items) {
    const b = document.createElement('button'); b.textContent = lab; b.dataset.v = val;
    b.onclick = () => { set(val); apply(); };
    box.appendChild(b);
  }
  box.sync = () => box.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(get()) === b.dataset.v));
}
function syncUI() {
  ['mapSeg', 'timeSeg'].forEach(id => document.getElementById(id).sync?.());
  document.getElementById('bld').checked = state.buildings;
  document.getElementById('lbls').checked = state.labels;
  document.getElementById('stk').checked = state.stacks;
  document.getElementById('plm').checked = state.plume;
  document.getElementById('zx').value = state.zexag;
  document.querySelectorAll('#levBox input').forEach(c => { c.checked = state.levels.has(+c.value); });
}
function initUI() {
  const mapItems = [['roads', 'Roads + land'], ['emissions', 'NOx emission'], ['sources', 'Source group'],
    ['flux20', 'Eddy flux 20 m'], ['flux100', 'Eddy flux 100 m'], ['terrain', 'Terrain']].filter(([k]) => k === 'terrain' || SC.maps[k]);
  seg('mapSeg', mapItems,
    () => state.map, v => { state.map = v; });
  seg('timeSeg', SC.plume.times.map(t => [String(t.time), t.label.replace(' PDT', '')]), () => state.time, v => { state.time = +v; });
  const lb = document.getElementById('levBox');
  SC.plume.levels.forEach((lv, i) => {
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" value="${i}"> <span class="sw" style="display:inline-block;width:14px;height:10px;border:1px solid #888;background:${SC.plume.colors[i]}"></span> &gt; ${lv} ppb`;
    l.querySelector('input').onchange = e => { e.target.checked ? state.levels.add(i) : state.levels.delete(i); apply(); };
    lb.appendChild(l);
  });
  document.getElementById('bld').onchange = e => { state.buildings = e.target.checked; apply(); };
  document.getElementById('lbls').onchange = e => { state.labels = e.target.checked; apply(); };
  document.getElementById('stk').onchange = e => { state.stacks = e.target.checked; apply(); };
  document.getElementById('plm').onchange = e => { state.plume = e.target.checked; apply(); };
  document.getElementById('zx').oninput = e => { setExag(+e.target.value); legend(); render(); };
  document.getElementById('vOver').onclick = () => { views('overview'); render(); };
  document.getElementById('vDist').onclick = () => { views('district'); render(); };
  document.getElementById('vTop').onclick = () => { views('top'); render(); };
  document.getElementById('snap').onclick = () => {
    render();
    const a = document.createElement('a'); a.download = `ontario_nox_3d_${state.map}${state.plume ? '_plume' + state.time : ''}.png`;
    a.href = renderer.domElement.toDataURL('image/png'); a.click();
  };
}

// ---------------------------------------------------------------- render loop (on demand)
let pending = false;
function render() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; renderer.render(scene, camera); labelRenderer.render(scene, camera); });
}
controls.addEventListener('change', render);
(function tick() { requestAnimationFrame(tick); if (controls.update()) render(); })();
window.addEventListener('resize', () => {
  camera.aspect = host.clientWidth / host.clientHeight; camera.updateProjectionMatrix();
  renderer.setSize(host.clientWidth, host.clientHeight); labelRenderer.setSize(host.clientWidth, host.clientHeight); render();
});

// ---------------------------------------------------------------- slide keys (when embedded in reveal.js)
// keyboard focus inside the iframe would otherwise swallow the presenter's next/previous keys
if (window.parent !== window) {
  // a reveal.js deck can drive one persistent viewer: postMessage({type: 'nox3d', query: 'map=...&view=...'})
  window.addEventListener('message', e => {
    let d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    if (!d || d.type !== 'nox3d' || !SC || !window.__ready) return;
    Object.assign(state, stateFrom(new URLSearchParams(d.query || '')));
    setExag(state.zexag); views(state.view); apply();
  });
  window.addEventListener('keydown', e => {
    const next = ['ArrowRight', 'PageDown', ' ', 'n'].includes(e.key), prev = ['ArrowLeft', 'PageUp', 'p'].includes(e.key);
    if (next || prev) { e.preventDefault(); window.parent.postMessage(JSON.stringify({ method: next ? 'next' : 'prev' }), '*'); }
  });
}

// ---------------------------------------------------------------- start
(async () => {
  SC = await (await fetch(DATA + 'scene.json')).json();
  setExag(state.zexag);
  await Promise.all([buildTerrain(), buildBuildings()]);
  buildStacks(); buildLabels(); initUI();
  views(state.view);
  await apply();
  document.getElementById('loading').remove();
  window.__ready = true;                              // for automated screenshots and the deck
  if (window.parent !== window) window.parent.postMessage(JSON.stringify({ type: 'nox3d-ready' }), '*');
})().catch(err => { document.getElementById('loading').textContent = 'Could not load the model data: ' + err; console.error(err); });
