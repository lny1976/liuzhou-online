import * as THREE from 'three';
import { mergeWithVertexColors } from '../../player/ProceduralAssetUtils.js';

/**
 * 飞艇 A 线 · 观景飞艇低模（AirshipModel.js）
 *
 * 局部坐标：+Z 朝前（艇首）、+Y 朝上、原点 = 气囊几何中心。
 * 比例：气囊长 44m（半长 22m）、最大直径 12.4m；吊舱 15.5m×4.1m；尾翼十字翼展 ~17.6m；两具侧置螺旋桨。
 * 配色与「二次元轻潮 × 建筑白膜」三渲二色板一致：米白气囊 + 朱红腰线/尾翼/舱顶 + 暖金细环 + 灰蓝舷窗。
 * 全部静态件 mergeWithVertexColors 合批为 1 个 Mesh（1 次 draw call，约 2k 三角面）；
 * 螺旋桨（2 个独立 Group，可旋转）共用 1 份几何；夜航灯/舷窗为独立自发光 Mesh（0 动态光源）。
 */

const CREAM = 0xf6f0e4;
const ACCENT = 0xe0603f;
const ACCENT_DARK = 0xb9482f;
const GOLD = 0xdcb56a;
const METAL = 0xb7c0c8;
const DARK = 0x4a515a;
const GONDOLA = 0xf3ede1;
const GLASS = 0x6fa6c4;
const DECK = 0xe9e0ce;

export const OBSERVATION_DECK = Object.freeze({ x: 0, y: 6.48, z: -0.1 });

const ENV_R = 6.2;
const ENV_HALF_LEN = 22;

function envelopeRadius(t) {
  const a = Math.min(1, Math.abs(t));
  return ENV_R * Math.pow(Math.max(0, 1 - Math.pow(a, 2.4)), 0.62);
}

export function createAirshipModel() {
  const group = new THREE.Group();
  group.name = 'AirshipA_Model';

  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: GLASS,
    roughness: 0.18,
    metalness: 0.12,
    emissive: 0xffc978,
    emissiveIntensity: 0.05,
  });
  const propMat = new THREE.MeshStandardMaterial({ color: 0x4c545d, roughness: 0.5, metalness: 0.3 });
  const beaconRedMat = new THREE.MeshStandardMaterial({ color: 0xff5a52, emissive: 0xff3b30, emissiveIntensity: 1.0, roughness: 0.4 });
  const beaconGreenMat = new THREE.MeshStandardMaterial({ color: 0x5ce08e, emissive: 0x2ecc71, emissiveIntensity: 1.0, roughness: 0.4 });

  const entries = [];
  const add = (geo, color, pos = [0, 0, 0], rot = null, scale = null) => {
    entries.push({ geo, color, pos, rot, scale });
  };

  // ---------- 1. 气囊（旋转体：尾 -22 → 首 +22） ----------
  const prof = [];
  const PROFILE_N = 16;
  for (let i = 0; i <= PROFILE_N; i++) {
    const t = Math.max(-0.995, Math.min(0.995, -1 + (2 * i) / PROFILE_N));
    prof.push(new THREE.Vector2(Math.max(0.06, envelopeRadius(t)), t * ENV_HALF_LEN));
  }
  add(new THREE.LatheGeometry(prof, 14), CREAM, [0, 0, 0], [Math.PI / 2, 0, 0]);

  // 朱红腰线 × 2（按该处气囊半径套环）
  for (const z of [-9.5, 9.5]) {
    const r = envelopeRadius(z / ENV_HALF_LEN) + 0.08;
    add(new THREE.TorusGeometry(r, 0.3, 6, 18), ACCENT, [0, 0, z]);
  }
  // 暖金细环 × 2
  for (const z of [-14, 14]) {
    const r = envelopeRadius(z / ENV_HALF_LEN) + 0.06;
    add(new THREE.TorusGeometry(r, 0.16, 5, 16), GOLD, [0, 0, z]);
  }
  // 艇首整流帽 + 系留锥
  add(new THREE.SphereGeometry(0.86, 10, 8), ACCENT, [0, 0, 21.7], null, [1, 1, 0.72]);
  add(new THREE.CylinderGeometry(0.34, 0.9, 1.7, 10), METAL, [0, 0, 22.75], [Math.PI / 2, 0, 0]);
  // 艇尾毂
  add(new THREE.CylinderGeometry(0.85, 0.85, 2.6, 10), DARK, [0, 0, -21.4], [Math.PI / 2, 0, 0]);

  // ---------- 2. 十字尾翼 + 金翼尖 ----------
  add(new THREE.BoxGeometry(0.45, 5.6, 10), ACCENT, [0, 6.3, -17]);
  add(new THREE.BoxGeometry(0.45, 5.6, 10), ACCENT, [0, -6.3, -17]);
  add(new THREE.BoxGeometry(5.6, 0.45, 10), ACCENT, [-6.3, 0, -17]);
  add(new THREE.BoxGeometry(5.6, 0.45, 10), ACCENT, [6.3, 0, -17]);
  add(new THREE.BoxGeometry(0.5, 0.7, 9.6), GOLD, [0, 8.85, -17]);
  add(new THREE.BoxGeometry(0.5, 0.7, 9.6), GOLD, [0, -8.85, -17]);
  add(new THREE.BoxGeometry(0.7, 0.5, 9.6), GOLD, [-8.85, 0, -17]);
  add(new THREE.BoxGeometry(0.7, 0.5, 9.6), GOLD, [8.85, 0, -17]);

  // ---------- 3. 吊舱 ----------
  add(new THREE.BoxGeometry(3.8, 3.2, 15.5), GONDOLA, [0, -9.7, 1.0]);
  add(new THREE.BoxGeometry(4.15, 0.45, 16.0), ACCENT, [0, -8.15, 1.0]); // 舱顶朱红檐
  add(new THREE.BoxGeometry(2.4, 0.5, 14.0), DARK, [0, -11.5, 1.0]); // 龙骨
  add(new THREE.BoxGeometry(0.6, 0.7, 5.2), ACCENT_DARK, [0, -9.7, 8.6]); // 舱首鼻
  // 吊索 4 根
  for (const x of [-1.3, 1.3]) {
    for (const z of [-4.8, 6.4]) add(new THREE.BoxGeometry(0.45, 5.2, 0.55), DARK, [x, -6.6, z]);
  }

  // ---------- 3b. 艇顶露天观景甲板（乘坐飞艇时的站立位：米白甲板 + 暖金栏杆 + 朱红舱口） ----------
  add(new THREE.BoxGeometry(3.8, 0.24, 6.8), DECK, [0, 6.36, -0.1]);
  add(new THREE.BoxGeometry(1.65, 0.42, 1.25), ACCENT, [0, 6.66, 2.35]);
  add(new THREE.BoxGeometry(1.78, 0.1, 1.38), GOLD, [0, 6.92, 2.35]);
  // 四周暖金栏杆（立柱 + 上下横杆，留出登艇安全感轮廓）
  for (const sx of [-1.78, 1.78]) {
    for (const z of [-3.32, -0.1, 3.12]) {
      add(new THREE.BoxGeometry(0.14, 1.02, 0.14), GOLD, [sx, 6.99, z]);
    }
    add(new THREE.BoxGeometry(0.12, 0.12, 6.62), GOLD, [sx, 7.48, -0.1]);
    add(new THREE.BoxGeometry(0.09, 0.09, 6.62), GOLD, [sx, 7.02, -0.1]);
  }
  for (const z of [-3.32, 3.12]) {
    add(new THREE.BoxGeometry(3.7, 0.12, 0.12), GOLD, [0, 7.48, z]);
    add(new THREE.BoxGeometry(3.7, 0.09, 0.09), GOLD, [0, 7.02, z]);
  }

  // ---------- 4. 发动机舱 + 挂架 ----------
  for (const sx of [-1, 1]) {
    add(new THREE.CylinderGeometry(1.1, 1.1, 3.8, 10), METAL, [sx * 6.4, -3.9, -4.0], [Math.PI / 2, 0, 0]);
    add(new THREE.TorusGeometry(1.12, 0.16, 5, 10), DARK, [sx * 6.4, -3.9, -5.9]);
    add(new THREE.BoxGeometry(2.3, 0.36, 0.7), DARK, [sx * 4.95, -4.55, -4.0]);
    add(new THREE.BoxGeometry(0.9, 0.9, 0.9), ACCENT, [sx * 6.4, -3.9, -2.0]);
  }

  const bodyGeo = mergeWithVertexColors(entries, { name: 'AirshipA_BodyGeo' });
  for (const e of entries) e.geo.dispose();

  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.name = 'AirshipA_Body';
  bodyMesh.castShadow = false;
  bodyMesh.receiveShadow = false;
  group.add(bodyMesh);

  // ---------- 5. 舷窗（夜间自发光） ----------
  const glassMesh = new THREE.Mesh(new THREE.BoxGeometry(3.86, 1.05, 13.4), glassMat);
  glassMesh.name = 'AirshipA_Glass';
  glassMesh.position.set(0, -9.5, 1.0);
  group.add(glassMesh);

  // ---------- 6. 螺旋桨 ×2（独立旋转） ----------
  const bladeEntries = [
    { geo: new THREE.CylinderGeometry(0.42, 0.42, 0.95, 8), rot: [Math.PI / 2, 0, 0] },
    { geo: new THREE.BoxGeometry(0.5, 5.4, 0.14), rot: [0, 0, 0] },
    { geo: new THREE.BoxGeometry(0.5, 5.4, 0.14), rot: [0, 0, Math.PI / 3] },
    { geo: new THREE.BoxGeometry(0.5, 5.4, 0.14), rot: [0, 0, (2 * Math.PI) / 3] },
  ];
  const propGeo = mergeWithVertexColors(bladeEntries, { name: 'AirshipA_PropGeo' });
  for (const e of bladeEntries) e.geo.dispose();
  const propellers = [];
  for (const sx of [-1, 1]) {
    const p = new THREE.Mesh(propGeo, propMat);
    p.name = sx < 0 ? 'AirshipA_PropL' : 'AirshipA_PropR';
    p.position.set(sx * 6.4, -3.9, -6.1);
    group.add(p);
    propellers.push(p);
  }

  // ---------- 7. 夜航灯（左红右绿 + 尾闪） ----------
  const tailBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), beaconRedMat);
  tailBeacon.name = 'AirshipA_TailBeacon';
  tailBeacon.position.set(0, 9.25, -17.2);
  group.add(tailBeacon);

  const portLight = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6), beaconRedMat);
  portLight.name = 'AirshipA_PortLight';
  portLight.position.set(-8.95, 0.65, -15.0);
  group.add(portLight);

  const starLight = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6), beaconGreenMat);
  starLight.name = 'AirshipA_StarLight';
  starLight.position.set(8.95, 0.65, -15.0);
  group.add(starLight);

  let lastNight = -1;
  let propAngle = 0;

  return {
    group,
    propellers,
    stats: {
      lengthM: ENV_HALF_LEN * 2,
      tris: Math.round((bodyGeo.index ? bodyGeo.index.count : bodyGeo.attributes.position.count) / 3) + propGeo.index.count / 3 * 2,
    },
    /** 夜景系数 0~1：只改 emissiveIntensity，不新增光源、不触发材质重编译 */
    setNight(nightFactor) {
      const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 0));
      if (Math.abs(nf - lastNight) <= 0.015) return;
      lastNight = nf;
      glassMat.emissiveIntensity = 0.06 + nf * 0.95;
      beaconRedMat.emissiveIntensity = 0.35 + nf * 1.4;
      beaconGreenMat.emissiveIntensity = 0.3 + nf * 1.1;
    },
    /** 每帧：按速度比例旋转螺旋桨 + 尾灯闪烁 */
    update(dt, speedFrac = 0.5, elapsed = 0) {
      const f = Math.max(0.12, Math.min(1.2, speedFrac));
      propAngle += dt * (5.5 + f * 16);
      for (const p of propellers) p.rotation.z = propAngle;
      const blink = 0.55 + 0.45 * Math.sin(elapsed * 3.1);
      tailBeacon.scale.setScalar(0.85 + 0.25 * blink);
    },
    dispose() {
      bodyGeo.dispose();
      propGeo.dispose();
      glassMesh.geometry.dispose();
      tailBeacon.geometry.dispose();
      portLight.geometry.dispose();
      starLight.geometry.dispose();
      bodyMat.dispose();
      glassMat.dispose();
      propMat.dispose();
      beaconRedMat.dispose();
      beaconGreenMat.dispose();
    },
  };
}