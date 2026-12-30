import * as THREE from 'three';
import { mergeWithVertexColors } from '../../player/ProceduralAssetUtils.js';
import { AIRSHIP_ROUTE_A } from './AirshipRouteA.js';

/**
 * 飞艇 A 线 · 4 座系留塔 + 环形浮台（AirshipStations.js）
 *
 * 每站（坐标/高度取自 AIRSHIP_ROUTE_A.stations）：
 *   - 基座石台（半径 ~7.6m，兼作地面碰撞障碍）
 *   - 白色渐变锥形系留塔（塔高 = dockAlt - groundY ≈ 122.2m），4 道朱红警示带
 *   - 6 根放射撑杆 + 朱红环形浮台（外径 26.4m，环心 y = dockAlt - 2）+ 米白站台甲板（y = dockAlt）+ 金色栏杆
 *   - 甲板中心信标柱 + 红色航空障碍灯；浮台下方暖光灯环（夜间自发光，0 动态光源）
 * 颜色与飞艇一致：米白 / 朱红 / 暖金 / 灰蓝金属。4 站共 4 个静态合并 Mesh（各 1 次 draw call）+ 8 个灯光 Mesh。
 */

const CREAM = 0xf1ece2;
const DECK = 0xece6d8;
const STONE = 0xd9d2c4;
const ACCENT = 0xe0603f;
const ACCENT_DARK = 0xb9482f;
const GOLD = 0xdcb56a;
const METAL = 0xb7c0c8;

const RING_RADIUS = 12.0; // 环形浮台半径（外径 24m，加管径后 26.6m）
const DECK_RADIUS = 13.2;

export function createAirshipStations(route = AIRSHIP_ROUTE_A, mapCtx = null) {
  const group = new THREE.Group();
  group.name = 'AirshipStations';

  const structureMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.04 });
  const ringGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd08a,
    emissive: 0xffb45a,
    emissiveIntensity: 0.15,
    roughness: 0.5,
    metalness: 0,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff6a4a,
    emissive: 0xff3b24,
    emissiveIntensity: 0.6,
    roughness: 0.4,
    metalness: 0,
  });
  const obstacleMat = new THREE.MeshBasicMaterial({ visible: false });

  const stations = [];
  let totalTris = 0;

  route.stations.forEach((st, idx) => {
    const gx = st.x;
    const gz = st.z;
    const groundY = Number.isFinite(st.groundY) ? st.groundY : -2.2;
    const dockAlt = Number.isFinite(st.dockAlt) ? st.dockAlt : route.stationAltitude;

    const entries = [];
    const add = (geo, color, pos, rot = null, scale = null) => entries.push({ geo, color, pos, rot, scale });

    // 1) 基座石台
    const plinthH = 1.6;
    add(new THREE.CylinderGeometry(6.6, 7.6, plinthH, 12), STONE, [0, groundY + plinthH / 2, 0]);
    add(new THREE.TorusGeometry(7.0, 0.25, 4, 12), GOLD, [0, groundY + plinthH + 0.05, 0], [Math.PI / 2, 0, 0]);

    // 2) 系留塔（白膜锥形塔身 + 4 道朱红警示带）
    const mastBottom = groundY + plinthH;
    const mastTop = dockAlt - 1.2;
    const mastH = mastTop - mastBottom;
    const rBot = 2.9;
    const rTop = 1.05;
    add(new THREE.CylinderGeometry(rTop, rBot, mastH, 10), CREAM, [0, (mastBottom + mastTop) / 2, 0]);
    for (const frac of [0.18, 0.42, 0.66, 0.9]) {
      const r = rBot + (rTop - rBot) * frac + 0.1;
      add(new THREE.CylinderGeometry(r, r, 3.0, 10), ACCENT, [0, mastBottom + mastH * frac, 0]);
    }
    // 塔顶根部加强环
    add(new THREE.CylinderGeometry(rTop + 0.55, rTop + 0.2, 2.2, 10), ACCENT_DARK, [0, mastTop - 1.4, 0]);

    // 3) 放射撑杆 × 6（塔身 → 环形浮台）
    const strutY = dockAlt - 3.4;
    for (let k = 0; k < 6; k++) {
      const ang = (k * Math.PI) / 3;
      const rMid = 6.0;
      add(new THREE.BoxGeometry(9.6, 0.5, 0.65), METAL, [Math.sin(ang) * rMid, strutY, Math.cos(ang) * rMid], [0, ang, 0]);
    }
    // 斜拉杆 × 6（塔身中上部 → 环外缘）
    for (let k = 0; k < 6; k++) {
      const ang = ((k + 0.5) * Math.PI) / 3;
      const rMid = 6.6;
      add(new THREE.BoxGeometry(12.6, 0.28, 0.28), ACCENT_DARK, [Math.sin(ang) * rMid, dockAlt - 6.0, Math.cos(ang) * rMid], [0, ang, -0.52]);
    }

    // 4) 环形浮台（朱红环梁 + 米白甲板 + 金属栏杆）
    add(new THREE.TorusGeometry(RING_RADIUS, 1.3, 5, 22), ACCENT, [0, dockAlt - 2.0, 0], [Math.PI / 2, 0, 0]);
    add(new THREE.CylinderGeometry(DECK_RADIUS, DECK_RADIUS - 1.0, 0.9, 22), DECK, [0, dockAlt - 0.45, 0]);
    add(new THREE.TorusGeometry(DECK_RADIUS - 0.35, 0.2, 4, 22), GOLD, [0, dockAlt + 0.9, 0], [Math.PI / 2, 0, 0]);
    // 栏杆立柱 × 10
    for (let k = 0; k < 10; k++) {
      const ang = (k * Math.PI * 2) / 10;
      const r = DECK_RADIUS - 0.35;
      add(new THREE.CylinderGeometry(0.12, 0.12, 1.15, 5), GOLD, [Math.sin(ang) * r, dockAlt + 0.4, Math.cos(ang) * r]);
    }

    // 5) 甲板中心信标柱 + 塔帽
    add(new THREE.CylinderGeometry(1.5, 1.05, 2.6, 10), ACCENT, [0, dockAlt + 1.0, 0]);
    add(new THREE.CylinderGeometry(0.22, 0.3, 4.4, 6), METAL, [0, dockAlt + 4.4, 0]);

    // 6) 甲板上的 4 个系留柱（降落位视觉标记）
    for (let k = 0; k < 4; k++) {
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      const r = 8.6;
      add(new THREE.CylinderGeometry(0.28, 0.36, 1.5, 6), GOLD, [Math.sin(ang) * r, dockAlt + 0.55, Math.cos(ang) * r]);
    }

    // 7) 地面登艇接驳点（金色落客环 + 朱红登艇站牌）：S0–S2 在系留塔基座外 11.5m 地面，S3 在最近岸线
    const boardingAbsX = Number.isFinite(st.boarding?.x) ? st.boarding.x : gx - 11.5;
    const boardingAbsZ = Number.isFinite(st.boarding?.z) ? st.boarding.z : gz;
    const bx = boardingAbsX - gx;
    const bz = boardingAbsZ - gz;
    const boardingY =
      typeof mapCtx?.sampleHeight === 'function' ? mapCtx.sampleHeight(boardingAbsX, boardingAbsZ) : groundY;
    add(new THREE.TorusGeometry(1.4, 0.14, 5, 18), GOLD, [bx, boardingY + 0.14, bz], [Math.PI / 2, 0, 0]);
    add(new THREE.TorusGeometry(1.4, 0.06, 4, 18), ACCENT, [bx, boardingY + 0.28, bz], [Math.PI / 2, 0, 0]);
    add(new THREE.CylinderGeometry(0.1, 0.14, 2.8, 6), ACCENT_DARK, [bx + 1.65, boardingY + 1.4, bz]);
    add(new THREE.BoxGeometry(0.96, 0.62, 0.1), ACCENT, [bx + 1.65, boardingY + 2.72, bz]);
    add(new THREE.BoxGeometry(0.52, 0.2, 0.12), GOLD, [bx + 1.65, boardingY + 2.72, bz]);

    const merged = mergeWithVertexColors(entries, { name: `AirshipStation_${idx}_${st.id}_Structure` });
    for (const e of entries) e.geo.dispose();
    const structureMesh = new THREE.Mesh(merged, structureMat);
    structureMesh.name = `AirshipStation_${idx}_${st.id}_StructureMesh`;
    structureMesh.position.set(gx, 0, gz);
    structureMesh.castShadow = true;
    structureMesh.receiveShadow = false;
    structureMesh.matrixAutoUpdate = false;
    structureMesh.updateMatrix();
    structureMesh.userData.staticShadow = true;

    // 夜间发光灯环（浮台下方） + 红色航空障碍灯（信标柱顶）
    const ringGlow = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.42, 5, 24), ringGlowMat);
    ringGlow.name = `AirshipStation_${idx}_GlowRing`;
    ringGlow.position.set(0, dockAlt - 3.3, 0);
    ringGlow.rotation.x = Math.PI / 2;
    structureMesh.add(ringGlow);

    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.8, 10, 8), beaconMat);
    beacon.name = `AirshipStation_${idx}_Beacon`;
    beacon.position.set(0, dockAlt + 6.9, 0);
    structureMesh.add(beacon);

    // 地面碰撞障碍：只登记基座 + 塔身下段（高空浮台不设空气墙）
    const obstacleGeo = new THREE.CylinderGeometry(2.6, 3.2, 12, 8);
    const obstacleMesh = new THREE.Mesh(obstacleGeo, obstacleMat);
    obstacleMesh.name = `AirshipStation_${idx}_${st.id}_Obstacle`;
    obstacleMesh.position.set(gx, groundY + 6, gz);
    obstacleMesh.visible = false;
    obstacleMesh.userData.obstacle = true;
    obstacleMesh.userData.classifyAs = 'tower';
    obstacleMesh.matrixAutoUpdate = false;
    obstacleMesh.updateMatrix();

    const stGroup = new THREE.Group();
    stGroup.name = `AirshipStation_${idx}_${st.id}`;
    stGroup.add(structureMesh);
    stGroup.add(obstacleMesh);
    group.add(stGroup);

    const baseTris = merged.index ? merged.index.count : merged.attributes.position.count;
    totalTris += Math.round(baseTris / 3);

    stations.push({
      index: idx,
      id: st.id,
      name: st.name,
      x: gx,
      z: gz,
      groundY,
      dockAlt,
      boardingX: boardingAbsX,
      boardingZ: boardingAbsZ,
      boardingY,
      group: stGroup,
      structureMesh,
      ringGlow,
      beacon,
    });
  });

  let lastNight = -1;
  function setNight(nightFactor) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 0));
    if (Math.abs(nf - lastNight) <= 0.015) return;
    lastNight = nf;
    ringGlowMat.emissiveIntensity = 0.12 + nf * 1.15;
    beaconMat.emissiveIntensity = 0.5 + nf * 1.9;
  }

  function update(dt, elapsed = 0, nightFactor = 0) {
    setNight(nightFactor);
    const nf = Math.max(0, Math.min(1, nightFactor));
    // 障碍灯呼吸闪烁（每站错相，夜间更亮）
    for (const s of stations) {
      const breathe = 0.72 + 0.28 * Math.sin(elapsed * 1.9 + s.index * 1.57);
      s.beacon.scale.setScalar((0.8 + 0.35 * nf) * breathe);
      // registerLateStaticShadows 会把网格的 matrixAutoUpdate 冻结为 false，缩放动画需手动刷新矩阵
      if (s.beacon.matrixAutoUpdate === false) s.beacon.updateMatrix();
    }
  }

  return {
    group,
    stations,
    stats: {
      stationCount: stations.length,
      tris: totalTris,
      ringDiameterM: RING_RADIUS * 2 + 2.6,
      mastHeightM: Math.max(...route.stations.map((s) => s.mastHeight || route.stationAltitude - (s.groundY ?? -2.2))),
    },
    setNight,
    update,
    dispose() {
      for (const s of stations) {
        s.structureMesh.geometry.dispose();
        s.ringGlow.geometry.dispose();
        s.beacon.geometry.dispose();
        const obs = s.group.children.find((c) => c.userData?.obstacle);
        obs?.geometry?.dispose();
      }
      structureMat.dispose();
      ringGlowMat.dispose();
      beaconMat.dispose();
      obstacleMat.dispose();
    },
  };
}