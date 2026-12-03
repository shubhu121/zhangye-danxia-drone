import * as THREE from 'three';
import { CONFIG, readParams, sunDirection } from './config.js';
import { loadTerrain } from './terrain/loader.js';
import { Terrain } from './render/terrain.js';
import { Sky } from './render/sky.js';
import { VIEWS, applyView } from './debug/views.js';

const params = readParams();
const canvas = document.getElementById('view');
const label = document.getElementById('label'), bar = document.querySelector('#bar i'), loading = document.getElementById('loading');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!params.shot });
renderer.setPixelRatio(params.dpr || Math.min(window.devicePixelRatio || 1, CONFIG.quality.maxPixelRatio));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.78;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.5, 160000);
const sky = new Sky();
scene.add(sky.mesh);

const sunDir = sunDirection(CONFIG.sun.azimuth, CONFIG.sun.elevation, new THREE.Vector3());
sky.material.uniforms.uSunDir.value.copy(sunDir);
sky.material.uniforms.uHorizon.value.copy(new THREE.Color(0.50, 0.58, 0.72));
sky.material.uniforms.uSunGlow.value.copy(new THREE.Color(1.0, 0.82, 0.62));

function onResize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);

async function start() {
  const t0 = performance.now();
  const data = await loadTerrain({ nearN: params.nearN, farN: params.farN, gullyN: params.gullyN, seed: params.seed, v: 32, gv: 21 }, (stage, p) => {
    label.textContent = stage === 'cache' ? 'Opening the valley' : stage === 'far' ? 'Raising the distant ranges' : stage === 'gullies' ? 'Cutting the gullies' : 'Carving the valleys';
    bar.style.width = (stage === 'cache' ? 100 : stage === 'far' ? p * 15 : stage === 'gullies' ? 85 : 15 + p * 70).toFixed(1) + '%';
  }, { useCache: !params.noCache });
  const tLoad = performance.now() - t0;

  const quality = { ...CONFIG.quality, shadowRes: params.shadowRes, shadowSteps: params.shadowSteps, horizonBicubic: params.horizonBicubic, aniso: params.aniso, noBspline: params.noBspline, rill: params.rill, gully: params.gully, hollow: params.hollow, ledge: params.ledge, bench: params.bench, gullyAmp: params.gullyAmp, debugView: params.debugView, noVertStreak: params.noVertStreak, vdisp: params.vdisp };
  const terrain = new Terrain(renderer, data, quality);
  scene.add(terrain.group);
  terrain.setSun(sunDir);
  loading.classList.add('done');

  const info = { cached: data.cached, loadMs: Math.round(tLoad), genMs: Math.round(data.genMs || 0), floatLinear: terrain.floatLinear, colorFloat: terrain.colorFloat };
  window.__info = info;
  console.log('terrain ready', JSON.stringify(info));

  if (params.shot) {
    loading.style.display = 'none';
    const shoot = (name) => {
      const view = VIEWS[name];
      if (!view) throw new Error('unknown view ' + name);
      applyView(camera, terrain, view);
      const t = performance.now();
      terrain.update(camera, renderer.domElement.height); renderer.render(scene, camera);
      const gl = renderer.getContext();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));   // force completion
      return Math.round(performance.now() - t);
    };
    window.__shoot = shoot;
    shoot(params.shot);
    window.__ready = true;
    return;
  }

  // temporary free-fly camera until the drone is in
  camera.position.set(5200, terrain.heightAt(5200, 5500) + 780, 5500);
  applyView(camera, terrain, VIEWS.establishing);
  const keys = {};
  window.addEventListener('keydown', (e) => { keys[e.code] = true; });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  canvas.addEventListener('click', () => canvas.requestPointerLock());
  window.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return;
    camera.rotation.order = 'YXZ';
    camera.rotation.y -= e.movementX * 0.002; camera.rotation.x = Math.max(-1.5, Math.min(1.5, camera.rotation.x - e.movementY * 0.002));
  });
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const v = new THREE.Vector3();
    camera.getWorldDirection(v);
    const right = new THREE.Vector3().crossVectors(v, camera.up).normalize();
    const sp = (keys.ShiftLeft ? 600 : 150) * dt;
    if (keys.KeyW) camera.position.addScaledVector(v, sp);
    if (keys.KeyS) camera.position.addScaledVector(v, -sp);
    if (keys.KeyD) camera.position.addScaledVector(right, sp);
    if (keys.KeyA) camera.position.addScaledVector(right, -sp);
    if (keys.Space) camera.position.y += sp;
    if (keys.ControlLeft) camera.position.y -= sp;
    terrain.update(camera, renderer.domElement.height);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

start().catch((e) => { console.error(e); label.textContent = 'Error: ' + e.message; window.__error = String(e && e.stack || e); });
