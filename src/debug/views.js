// Named camera views for screenshots and for the autopilot route design. Positions are given as
// (x, z, height above local ground) with a look-at target given the same way.
export const VIEWS = {
  overview:     { pos: [9500, 9500, 3800], look: [-1500, 500, 0] },
  establishing: { pos: [5200, 5500, 780], look: [-2500, 3300, 180] },
  approach:     { pos: [2600, 5150, 330], look: [400, 3300, 230] },
  face:         { face: true },                       // resolved from the terrain: close to the steepest face of the hero ridge
  gorgeMouth:   { pos: [-2250, 4300, 190], look: [-2380, 2500, 260] },
  gorge:        { pos: [-2330, 3300, 150], look: [-2330, 2000, 240] },
  basin:        { pos: [-2380, 1300, 260], look: [-2600, -1900, 150] },
  panorama:     { pos: [-2500, -900, 900], look: [-6200, -7600, 120] },
};

// Steepest point of a region (used to place the camera against a real rock face).
function steepest(terrain, x0, x1, z0, z1, hMin, hMax) {
  let best = null, bs = 0;
  for (let z = z0; z <= z1; z += 20) {
    for (let x = x0; x <= x1; x += 20) {
      const h = terrain.heightAt(x, z);
      if (h < hMin || h > hMax) continue;
      const gx = (terrain.heightAt(x + 15, z) - terrain.heightAt(x - 15, z)) / 30;
      const gz = (terrain.heightAt(x, z + 15) - terrain.heightAt(x, z - 15)) / 30;
      // prefer a face that is steep over a broad area (where the flutes are well developed)
      const s = Math.hypot(gx, gz) * (0.3 + terrain.macroGradAt(x, z));
      if (s > bs) { bs = s; best = { x, z, h, gx, gz }; }
    }
  }
  return best;
}

export function applyView(camera, terrain, view) {
  if (view.face) {
    // 330 m out from the face and 220 m along it, a little above the mid-face, looking back at it
    // obliquely so the wall and its rills fill the frame
    const f = steepest(terrain, -1200, 2400, 3200, 4300, 160, 420) || { x: 600, z: 3600, h: 300, gx: 0, gz: 1 };
    const l = Math.hypot(f.gx, f.gz) || 1, dx = f.gx / l, dz = f.gz / l;      // downhill direction
    const cx = f.x + dx * 420 - dz * 260, cz = f.z + dz * 420 + dx * 260;
    const cy = Math.max(terrain.heightAt(cx, cz) + 60, f.h - 60);
    camera.position.set(cx, cy, cz);
    camera.up.set(0, 1, 0);
    camera.lookAt(f.x + dz * 80, f.h + 10, f.z - dx * 80);
    camera.updateMatrixWorld(true);
    return;
  }
  const p = view.pos, l = view.look;
  const py = terrain.heightAt(p[0], p[1]) + p[2];
  const ly = terrain.heightAt(l[0], l[1]) + l[2];
  camera.position.set(p[0], py, p[1]);
  camera.up.set(0, 1, 0);
  camera.lookAt(l[0], ly, l[1]);
  camera.updateMatrixWorld(true);
}
