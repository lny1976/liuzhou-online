import * as THREE from 'three';
import { ISLAND_FRAME } from '../map/landmarks/luobozhou-sunset-bar/IslandFrame.js';

// Mainland meshes can span kilometres. Their bounds intersect a tabletop
// frustum even though the nearest visible pavement is across the river.
// Use only for a live table or a camera inside a closed hall. It does not
// change simulation or visibility outside the render pass.
export function filterMainland(engine) {
  const layers = [
    'RoadNetworkLayer',
    'ViaductAndCreekBridgeLayer',
    'ProceduralBuildingsLayer',
    'CrossRiverBridgesLayer',
    'LandmarksLayer',
    'UrbanDistrictsLayer',
    'StreetChunkStreamer',
    'SkyMonorailLayer',
    'PublicSchoolsLayer',
    'LiuzhouMixCLayer',
    'LiuZongyuanStatueLayer',
    'OrientalPearlTowerLayer',
  ]
    .map((name) => engine.getLayer?.(name))
    .filter(Boolean);
  const hidden = [];
  function restore() {
    for (const layer of hidden) layer.visible = true;
    hidden.length = 0;
  }
  const unregister = engine.registerDetailFilter?.({
    apply(camera) {
      if (camera.far > 68 || !camera.userData.closeupFar) return;
      for (const layer of layers) {
        if (!layer.visible) continue;
        hidden.push(layer);
        layer.visible = false;
      }
    },
    restore,
  });
  return () => {
    restore();
    unregister?.();
  };
}

// Reuse the main camera and scene. The player's network transform is the chair
// (or the rail they walked up to), never the position of the camera.
export function holdTableView({ player, engine, parent, table, enclosed = false, onClose, update }) {
  const api = player.externalRideApi;
  const exit = player.position.clone();
  const { camYaw, camPitch } = api;
  const facing = player.facingYaw;
  const cam = engine.camera;
  const fov = cam.fov;
  const priorLimit = cam.userData.closeupFar;
  const unfilter = table.hall ? null : filterMainland(engine);
  const root = new THREE.Group();
  root.name = 'LiveTable_' + table.id;
  root.position.set(table.x, table.y, table.z);
  root.rotation.y = table.yaw;
  // Changing the top-level scene count forces a scan of the entire city.
  // This layer is already in world coordinates and moves with the venue.
  (parent || engine.scene).add(root);
  const focus = new THREE.Vector3();
  const eye = new THREE.Vector3();
  const local = new THREE.Vector3();
  const stand = { speed: 0, grounded: true, emote: null };
  const point = exit.clone();
  let disposed = false,
    seatYaw = facing;
  let motion = stand;
  function frame(x, y, z, tx, ty, tz, angle) {
    cam.position.copy(eye.set(x, y, z).applyMatrix4(root.matrixWorld));
    cam.lookAt(focus.set(tx, ty, tz).applyMatrix4(root.matrixWorld));
    // Keep the skyline on open waterfront tables. Limit only indoor shots
    // and angles where even the upper edge hits the water before the far plane.
    const top = Math.atan2(y - ty, Math.hypot(x - tx, z - tz)) - (angle * Math.PI) / 360;
    const aboveWater = cam.position.y - ISLAND_FRAME.WATER_Y;
    cam.userData.closeupFar = enclosed ? 64 : top > 0 && 68 * Math.tan(top) > aboveWater + 0.25 ? 68 : priorLimit;
    if (Math.abs(cam.fov - angle) > 0.015) {
      cam.fov = angle;
      cam.updateProjectionMatrix();
    }
  }
  function sit(x, y, z, yaw, rest) {
    root.updateWorldMatrix(true, false);
    point.copy(local.set(x, y, z).applyMatrix4(root.matrixWorld));
    seatYaw = root.rotation.y + yaw;
    motion = { rest, speed: 0, grounded: true, emote: null };
    api.setPose(point.x, point.y, point.z, seatYaw, motion, 0);
  }
  function leave(restore) {
    if (disposed) return;
    disposed = true;
    root.removeFromParent();
    unfilter?.();
    if (restore) {
      api.setPose(exit.x, exit.y, exit.z, facing, stand, 0);
      api.setLookAngles(camYaw, camPitch);
    }
    player.setExternalRide(null);
    cam.userData.closeupFar = priorLimit;
    cam.fov = fov;
    cam.updateProjectionMatrix();
    document.body.classList.remove('lz-table-live');
  }
  const controller = {
    id: 'club_table',
    keepIndoorZone: Boolean(table.hall),
    get restPose() {
      return motion.rest || 0;
    },
    restExit: exit,
    allowEmotes: () => false,
    onTeleport() {
      leave(false);
      onClose();
    },
    onReplaced() {
      leave(true);
      onClose();
    },
    update(dt, input) {
      input.setPose(point.x, point.y, point.z, seatYaw, motion, dt);
      input.setAvatarHidden(true);
      root.updateWorldMatrix(false, false);
      update(dt, frame, cam);
    },
  };
  document.body.classList.add('lz-table-live');
  player.setExternalRide(controller);
  root.updateWorldMatrix(true, false);
  return { root, sit, release: () => leave(true) };
}
