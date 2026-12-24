import * as THREE from 'three';

/**
 * 网上柳州 · 作者专属导演与航拍工作台（DirectorStudio）
 * - 默认完全关闭并隐藏，普通用户 100% 不可见、不可触达
 * - 解锁方式：URL ?director=1 / ?creator=1、隐秘组合键 Ctrl+Shift+Alt+D、或控制台 enableDirectorMode('lz86')
 * - 能力：
 *   1. 全城无碰撞自由无人机航拍（WASD / Q-E / Shift-Ctrl / 鼠标拖拽阻尼转向 / 滚轮调速 / [/] 焦段 FOV）
 *   2. 电影关键帧 Catmull-Rom 平滑样条运镜轨道（录制、回放、采样）
 *   3. 浏览器一键录制纯净 WebM（captureStream + MediaRecorder）
 *   4. 离线逐帧确定性渲染接口（beginOfflineCapture / stepOfflineFrame / endOfflineCapture），用于 0 掉帧宣传片制作
 */

const PASSCODE = 'lz86';

const CSS = `
#lz-director-bar{
  position:fixed;top:14px;left:16px;z-index:85;
  display:flex;align-items:center;gap:6px;flex-wrap:wrap;
  max-width:calc(100vw - 32px);
  padding:6px 10px;border-radius:11px;
  font-family:var(--font-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif);
  font-size:11.5px;color:#f4f8ee;user-select:none;
  background:rgba(11,22,25,.78);
  border:1px solid rgba(255,255,255,.22);
  backdrop-filter:blur(14px) saturate(1.35);
  -webkit-backdrop-filter:blur(14px) saturate(1.35);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.32),0 12px 30px rgba(0,0,0,.38);
}
#lz-director-bar[hidden]{display:none!important}
.dir-badge{
  display:inline-flex;align-items:center;gap:5px;
  padding:3px 7px;border-radius:6px;
  background:rgba(217,239,151,.16);border:1px solid rgba(217,239,151,.44);
  font-family:var(--font-display);font-size:10.5px;font-weight:800;letter-spacing:.14em;
  color:#d9ef97;
}
.dir-dot{
  width:6px;height:6px;border-radius:50%;background:#d9ef97;
  box-shadow:0 0 8px rgba(217,239,151,.85);
}
.dir-sep{width:1px;height:16px;background:rgba(255,255,255,.16);margin:0 2px}
.dir-btn{
  all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:4px;
  height:26px;padding:0 9px;border-radius:6px;
  font-size:11.5px;font-weight:700;letter-spacing:.03em;color:#f4f8ee;
  background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);
  transition:background .14s,color .14s,border-color .14s;
}
.dir-btn:hover{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.34)}
.dir-btn.active{
  background:#d9ef97;color:#0d1b1a;border-color:#d9ef97;
}
.dir-btn.rec{
  background:rgba(232,74,54,.24);border-color:rgba(255,112,92,.55);color:#ffd5cf;
}
.dir-btn.rec.active{
  background:#e53935;border-color:#ff7b72;color:#fff;
}
.dir-btn.exit{
  color:rgba(244,248,238,.72);background:rgba(255,255,255,.04);
}
.dir-btn.exit:hover{background:rgba(232,98,44,.25);border-color:rgba(232,98,44,.55);color:#fff}
.dir-btn kbd{
  font:700 9.5px/1 var(--font-ui);padding:2px 4px;border-radius:3px;
  background:rgba(0,0,0,.28);color:inherit;opacity:.85;
}
.dir-seg{display:inline-flex;gap:3px}
.dir-seg .dir-btn{padding:0 7px;font-size:11px}
.dir-meta{
  font-variant-numeric:tabular-nums;font-size:11px;color:rgba(217,239,151,.9);
  padding:0 4px;letter-spacing:.04em;
}
.dir-meta[hidden]{display:none}
`;

function damp(k, dt) {
  return 1 - Math.exp(-k * Math.max(0, dt));
}

function easeInOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

export function createDirectorStudio({
  engine,
  player,
  hud = null,
  titleStage = null,
  startMenu = null,
  garageMenu = null,
  emoteWheel = null,
  detailCuller = null,
  perfManager = null,
  setTimeOfDay = null,
  sound = null,
  onCreatorChange = null,
  onExitDroneToPlay = null,
  onExitDroneToTitle = null,
} = {}) {
  let creatorMode = false;
  let droneActive = false;
  let droneAvatarVisible = true;
  let offlineCapture = false;
  let offlineFrameCount = 0;
  let prevState = 'play'; // 'play' | 'title'
  let savedFov = engine?.camera?.fov || 62;

  // 无人机状态（全城无碰撞自由飞行 + 指数阻尼平滑转向）
  const drone = {
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    yaw: 0,
    pitch: -0.18,
    targetYaw: 0,
    targetPitch: -0.18,
    cruiseSpeed: 28,
    fov: 55,
    targetFov: 55,
    dragging: false,
  };
  const keys = new Set();

  // 电影关键帧轨道
  const keyframes = [];
  let playback = null; // { posCurve, targetCurve, fovs, duration, elapsed, ease, onComplete }

  // 浏览器 WebM 录制状态
  let mediaRecorder = null;
  let recordChunks = [];
  let recording = false;

  // 复用临时向量，避免逐帧 GC
  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _move = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0);
  const _target = new THREE.Vector3();
  const _posVec = new THREE.Vector3();
  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

  // ---------- 注入紧凑悬浮导演条（默认隐藏） ----------
  let styleEl = document.getElementById('lz-director-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'lz-director-style';
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
  }

  const bar = document.createElement('div');
  bar.id = 'lz-director-bar';
  bar.hidden = true;
  bar.innerHTML = `
    <span class="dir-badge"><i class="dir-dot"></i>DIRECTOR</span>
    <button type="button" class="dir-btn" data-dir="drone" title="开关自由无人机航拍 (F2)"><span>航拍</span><kbd>F2</kbd></button>
    <button type="button" class="dir-btn active" data-dir="avatar-vis" title="航拍时显示或隐藏人物">人物 显</button>
    <button type="button" class="dir-btn" data-dir="multi-veh" title="作者特权：允许车库同时召唤多辆车且暂停 200m 自动回收">多车同框</button>
    <span class="dir-sep"></span>
    <button type="button" class="dir-btn" data-dir="add-kf" title="记录当前镜头为关键帧">+关键帧 (<b data-dir-kfc>0</b>)</button>
    <button type="button" class="dir-btn" data-dir="play-kf" title="Catmull-Rom 平滑样条运镜播放">播放运镜</button>
    <button type="button" class="dir-btn" data-dir="clear-kf" title="清空关键帧轨道">清空</button>
    <span class="dir-sep"></span>
    <div class="dir-seg">
      <button type="button" class="dir-btn" data-dir-tod="day">晴昼</button>
      <button type="button" class="dir-btn" data-dir-tod="sunset">日落</button>
      <button type="button" class="dir-btn" data-dir-tod="night">夜景</button>
    </div>
    <span class="dir-sep"></span>
    <button type="button" class="dir-btn rec" data-dir="record" title="录制纯净画布 WebM (Esc 停止)">录制 WebM</button>
    <span class="dir-meta" data-dir-meta hidden>FOV 55° · 28m/s</span>
    <button type="button" class="dir-btn exit" data-dir="exit" title="退出作者模式并恢复普通用户态">退出</button>
  `;
  document.body.appendChild(bar);

  const $ = (s) => bar.querySelector(s);
  const droneBtn = $('[data-dir="drone"]');
  const avatarVisBtn = $('[data-dir="avatar-vis"]');
  const multiVehBtn = $('[data-dir="multi-veh"]');
  const kfcEl = $('[data-dir-kfc]');
  const playBtn = $('[data-dir="play-kf"]');
  const recBtn = $('[data-dir="record"]');
  const metaEl = $('[data-dir-meta]');

  function notifyToast(text) {
    if (hud && typeof hud.toast === 'function') {
      hud.toast(text);
    }
  }

  function getSound() {
    return sound || (typeof window !== 'undefined' ? window.__LZ_SOUND__ : null);
  }

  function applyAvatarVisibility(visible) {
    if (!player) return;
    const show = Boolean(visible);
    if (player.group) player.group.visible = show;
    if (player.avatar) {
      player.avatar.visible = show;
      if (show) {
        player.avatar.userData?.setHeadVisible?.(true);
        player.avatar.userData?.setArmsVisible?.(true);
        player.avatar.userData?.setTorsoVisible?.(true);
        player.avatar.userData?.setUpperArmsVisible?.(true);
      }
    }
  }

  function setDroneAvatarVisible(on) {
    droneAvatarVisible = Boolean(on);
    if (droneActive) {
      applyAvatarVisibility(droneAvatarVisible);
    }
    syncBarUI();
    return droneAvatarVisible;
  }

  function setMultiVehicle(on, { silent = false } = {}) {
    const next = Boolean(on);
    player?.setMultiVehicleAllowed?.(next);
    syncBarUI();
    if (!silent) {
      notifyToast(
        next
          ? '作者模式：已开启多车同框（车库可同时召唤多辆车且暂停 200m 自动回收）'
          : '已关闭多车同框，恢复单活跃载具与 200m 自动回收规则'
      );
    }
    return next;
  }

  function syncBarVisibility() {
    const shouldShow = creatorMode && !offlineCapture && !recording && !playback;
    bar.hidden = !shouldShow;
  }

  function syncBarUI() {
    if (droneBtn) droneBtn.classList.toggle('active', droneActive);
    if (avatarVisBtn) {
      avatarVisBtn.classList.toggle('active', droneAvatarVisible);
      avatarVisBtn.textContent = droneAvatarVisible ? '人物 显' : '人物 隐';
    }
    const multiOn = Boolean(player?.isMultiVehicleAllowed?.());
    if (multiVehBtn) {
      multiVehBtn.classList.toggle('active', multiOn);
      multiVehBtn.textContent = multiOn ? '多车同框 ON' : '多车同框';
    }
    if (kfcEl) kfcEl.textContent = String(keyframes.length);
    if (playBtn) playBtn.classList.toggle('active', Boolean(playback));
    if (recBtn) {
      recBtn.classList.toggle('active', recording);
      recBtn.textContent = recording ? '停止录制' : '录制 WebM';
    }
    const tod = engine?.getTimeOfDay?.() || 'day';
    bar.querySelectorAll('[data-dir-tod]').forEach((b) => {
      b.classList.toggle('active', b.dataset.dirTod === tod);
    });
    if (metaEl) {
      metaEl.hidden = !droneActive;
      if (droneActive) {
        metaEl.textContent = `FOV ${Math.round(drone.fov)}° · ${Math.round(drone.cruiseSpeed)}m/s`;
      }
    }
    syncBarVisibility();
  }

  function syncDroneAnglesFromCamera() {
    const cam = engine?.camera;
    if (!cam) return;
    drone.pos.copy(cam.position);
    drone.vel.set(0, 0, 0);
    _euler.setFromQuaternion(cam.quaternion, 'YXZ');
    drone.yaw = _euler.y;
    drone.pitch = THREE.MathUtils.clamp(_euler.x, -1.48, 1.48);
    drone.targetYaw = drone.yaw;
    drone.targetPitch = drone.pitch;
    drone.fov = cam.fov;
    drone.targetFov = cam.fov;
  }

  function applyCameraPoseInternal(posArr, lookAtArr, fov = null, forceCull = true) {
    const cam = engine?.camera;
    if (!cam) return;
    if (Array.isArray(posArr) && posArr.length >= 3) {
      cam.position.set(posArr[0], posArr[1], posArr[2]);
    } else if (posArr && posArr.isVector3) {
      cam.position.copy(posArr);
    }
    if (Array.isArray(lookAtArr) && lookAtArr.length >= 3) {
      _target.set(lookAtArr[0], lookAtArr[1], lookAtArr[2]);
    } else if (lookAtArr && lookAtArr.isVector3) {
      _target.copy(lookAtArr);
    } else {
      _target.copy(engine.controls.target);
    }
    if (Number.isFinite(fov)) {
      const clamped = THREE.MathUtils.clamp(Number(fov), 22, 95);
      if (Math.abs(cam.fov - clamped) > 1e-3) {
        cam.fov = clamped;
        cam.updateProjectionMatrix();
      }
    }
    engine.controls.target.copy(_target);
    cam.lookAt(_target);
    cam.updateMatrixWorld(true);
    syncDroneAnglesFromCamera();

    engine.setShadowFocus(_target, true);
    if (forceCull) {
      detailCuller?.update?.(0, cam, true);
      perfManager?.forceCull?.(_target, cam);
    }
  }

  function setCameraPose(posArr, lookAtArr, fov = null) {
    applyCameraPoseInternal(posArr, lookAtArr, fov, true);
    syncBarUI();
  }

  // ---------- 1. 自由无人机航拍相机 ----------
  function enterDrone() {
    if (droneActive) return true;
    prevState = titleStage?.isActive ? 'title' : 'play';
    savedFov = engine?.camera?.fov || 62;

    if (titleStage?.isActive) titleStage.exitTitle();
    if (startMenu?.isVisible) startMenu.hide();
    garageMenu?.close?.();
    emoteWheel?.close?.();
    if (player) {
      player.setInputLocked?.(true);
      player.setEnabled?.(false, { keepAvatarVisible: true });
    }
    hud?.setVisible?.(false);
    if (engine?.controls) engine.controls.enabled = false;

    droneActive = true;
    droneAvatarVisible = true;
    applyAvatarVisibility(true);
    keys.clear();
    drone.dragging = false;
    syncDroneAnglesFromCamera();
    syncBarUI();
    return true;
  }

  function exitDrone() {
    if (!droneActive) return false;
    stopKeyframes();
    droneActive = false;
    droneAvatarVisible = true;
    applyAvatarVisibility(true);
    keys.clear();
    drone.dragging = false;
    if (engine?.camera && Number.isFinite(savedFov)) {
      engine.camera.fov = savedFov;
      engine.camera.updateProjectionMatrix();
    }
    if (player) player.setInputLocked?.(false);

    if (prevState === 'title' && typeof onExitDroneToTitle === 'function') {
      onExitDroneToTitle();
    } else if (typeof onExitDroneToPlay === 'function') {
      onExitDroneToPlay();
    } else {
      player?.setEnabled?.(true);
      hud?.setVisible?.(true);
    }
    syncBarUI();
    return true;
  }

  function toggleDrone() {
    if (droneActive) return exitDrone();
    return enterDrone();
  }

  // ---------- 2. 电影关键帧运镜轨道 ----------
  function addKeyframe(custom = null) {
    const cam = engine?.camera;
    if (!cam) return null;
    let kf;
    if (custom && Array.isArray(custom.pos) && Array.isArray(custom.target)) {
      kf = {
        pos: custom.pos.slice(0, 3).map(Number),
        target: custom.target.slice(0, 3).map(Number),
        fov: Number.isFinite(custom.fov) ? Number(custom.fov) : cam.fov,
        tod: custom.tod || engine?.getTimeOfDay?.() || 'day',
      };
    } else {
      cam.getWorldDirection(_fwd);
      _target.copy(cam.position).addScaledVector(_fwd, 32);
      kf = {
        pos: [cam.position.x, cam.position.y, cam.position.z],
        target: [_target.x, _target.y, _target.z],
        fov: cam.fov,
        tod: engine?.getTimeOfDay?.() || 'day',
      };
    }
    keyframes.push(kf);
    syncBarUI();
    notifyToast(`已添加第 ${keyframes.length} 个运镜关键帧`);
    return kf;
  }

  function clearKeyframes() {
    stopKeyframes();
    keyframes.length = 0;
    syncBarUI();
    notifyToast('已清空关键帧轨道');
  }

  function buildTrackFromKeyframes(list) {
    const posPts = list.map((k) => new THREE.Vector3(k.pos[0], k.pos[1], k.pos[2]));
    const tgtPts = list.map((k) => new THREE.Vector3(k.target[0], k.target[1], k.target[2]));
    const posCurve = new THREE.CatmullRomCurve3(posPts, false, 'centripetal');
    const targetCurve = new THREE.CatmullRomCurve3(tgtPts, false, 'centripetal');
    const fovs = list.map((k) => (Number.isFinite(k.fov) ? k.fov : 55));
    return { posCurve, targetCurve, fovs };
  }

  function sampleTrack(track, rawU, useEase = true) {
    const u = useEase ? easeInOutCubic(rawU) : Math.max(0, Math.min(1, rawU));
    track.posCurve.getPoint(u, _posVec);
    track.targetCurve.getPoint(u, _target);
    const segF = u * (track.fovs.length - 1);
    const i0 = Math.min(track.fovs.length - 1, Math.floor(segF));
    const i1 = Math.min(track.fovs.length - 1, i0 + 1);
    const frac = segF - i0;
    const fov = THREE.MathUtils.lerp(track.fovs[i0], track.fovs[i1], frac);
    return { pos: _posVec, target: _target, fov };
  }

  function sampleKeyframeTrack(u, useEase = true) {
    if (keyframes.length < 2) return null;
    const track = buildTrackFromKeyframes(keyframes);
    const s = sampleTrack(track, u, useEase);
    return {
      pos: [s.pos.x, s.pos.y, s.pos.z],
      target: [s.target.x, s.target.y, s.target.z],
      fov: s.fov,
    };
  }

  function playKeyframes(durationSec = 8, opts = {}) {
    if (keyframes.length < 2) {
      notifyToast('请至少添加 2 个关键帧再播放运镜');
      return false;
    }
    if (!droneActive) enterDrone();
    const track = buildTrackFromKeyframes(keyframes);
    playback = {
      ...track,
      duration: Math.max(0.5, Number(durationSec) || 8),
      elapsed: 0,
      ease: opts.ease !== false,
      loop: Boolean(opts.loop),
      onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
    };
    syncBarUI();
    return true;
  }

  function stopKeyframes() {
    if (!playback) return;
    playback = null;
    syncBarUI();
  }

  // ---------- 3. 逐帧更新无人机 / 关键帧 ----------
  function update(dt) {
    if (!droneActive) return;
    player?.tickVisuals?.(dt);
    const cam = engine?.camera;
    if (!cam) return;

    if (playback) {
      playback.elapsed += dt;
      const rawU = Math.min(1, playback.elapsed / playback.duration);
      const sampled = sampleTrack(playback, rawU, playback.ease);
      cam.position.copy(sampled.pos);
      if (Math.abs(cam.fov - sampled.fov) > 1e-3) {
        cam.fov = sampled.fov;
        cam.updateProjectionMatrix();
      }
      engine.controls.target.copy(sampled.target);
      cam.lookAt(sampled.target);
      syncDroneAnglesFromCamera();

      if (rawU >= 1) {
        if (playback.loop) {
          playback.elapsed = 0;
        } else {
          const doneCb = playback.onComplete;
          playback = null;
          syncBarUI();
          if (doneCb) doneCb();
        }
      }
      return;
    }

    // 平滑阻尼转向与 FOV 渐变
    const aRot = damp(14, dt);
    drone.yaw += (drone.targetYaw - drone.yaw) * aRot;
    drone.pitch += (drone.targetPitch - drone.pitch) * aRot;
    drone.fov += (drone.targetFov - drone.fov) * damp(10, dt);
    if (Math.abs(cam.fov - drone.fov) > 0.02) {
      cam.fov = drone.fov;
      cam.updateProjectionMatrix();
      if (metaEl && !metaEl.hidden) {
        metaEl.textContent = `FOV ${Math.round(drone.fov)}° · ${Math.round(drone.cruiseSpeed)}m/s`;
      }
    }

    _euler.set(drone.pitch, drone.yaw, 0, 'YXZ');
    cam.quaternion.setFromEuler(_euler);

    // 速度控制：Shift 极速巡航（60~90 m/s）、Ctrl 慢速微调（4 m/s）
    const fast = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const slow = keys.has('ControlLeft') || keys.has('ControlRight');
    const moveSpeed = slow ? 4 : fast ? Math.max(68, Math.min(90, drone.cruiseSpeed * 2.5)) : drone.cruiseSpeed;

    _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    _right.crossVectors(_fwd, _up).normalize();
    _move.set(0, 0, 0);

    if (keys.has('KeyW') || keys.has('ArrowUp')) _move.add(_fwd);
    if (keys.has('KeyS') || keys.has('ArrowDown')) _move.sub(_fwd);
    if (keys.has('KeyD') || keys.has('ArrowRight')) _move.add(_right);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) _move.sub(_right);
    if (keys.has('KeyE') || keys.has('Space')) _move.y += 1;
    if (keys.has('KeyQ')) _move.y -= 1;

    if (_move.lengthSq() > 1e-6) {
      _move.normalize().multiplyScalar(moveSpeed);
    }

    // 指数阻尼加减速，画面如云台般丝滑
    const aVel = damp(_move.lengthSq() > 1e-6 ? 9.5 : 11.0, dt);
    drone.vel.lerp(_move, aVel);
    drone.pos.addScaledVector(drone.vel, dt);

    // 限制在柳州全城大范围（7.4km × 8.8km，含南扩区）内且不钻入河底过深
    drone.pos.x = THREE.MathUtils.clamp(drone.pos.x, -3400, 4400);
    drone.pos.z = THREE.MathUtils.clamp(drone.pos.z, -4600, 3200);
    drone.pos.y = THREE.MathUtils.clamp(drone.pos.y, 1.0, 1200);

    cam.position.copy(drone.pos);
    engine.controls.target.copy(drone.pos).addScaledVector(_fwd, 36);

    // 实时同步 FOV 键位（[ / ] 长按连续平滑调焦）
    if (keys.has('BracketLeft')) {
      drone.targetFov = THREE.MathUtils.clamp(drone.targetFov - 24 * dt, 22, 95);
    }
    if (keys.has('BracketRight')) {
      drone.targetFov = THREE.MathUtils.clamp(drone.targetFov + 24 * dt, 22, 95);
    }
  }

  // ---------- 4. 浏览器一键录制 WebM ----------
  function startRecording(opts = {}) {
    if (recording) return false;
    const canvas = engine?.renderer?.domElement;
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      notifyToast('当前浏览器不支持 MediaRecorder 画布录制');
      return false;
    }
    const fps = Number(opts.fps) || 30;
    const stream = canvas.captureStream(fps);
    const mimeCandidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    try {
      mediaRecorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: Number(opts.bitrate) || 12_000_000,
      });
    } catch (err) {
      console.warn('[DirectorStudio] MediaRecorder init failed:', err);
      return false;
    }

    recordChunks = [];
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordChunks.push(ev.data);
    };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recordChunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      a.href = url;
      a.download = `liuzhou-online-${stamp}.webm`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      recording = false;
      mediaRecorder = null;
      if (!offlineCapture) getSound()?.setDirectorSilent?.(false);
      syncBarUI();
      notifyToast('WebM 视频已导出下载');
    };

    recording = true;
    getSound()?.setDirectorSilent?.(true);
    syncBarUI();
    mediaRecorder.start(250);
    return true;
  }

  function stopRecording() {
    if (!recording || !mediaRecorder) return false;
    try {
      if (mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    } catch (err) {
      recording = false;
      mediaRecorder = null;
      if (!offlineCapture) getSound()?.setDirectorSilent?.(false);
      syncBarUI();
    }
    return true;
  }

  // ---------- 5. 精准离线逐帧渲染接口（0 掉帧宣传片管线） ----------
  function beginOfflineCapture(opts = {}) {
    if (offlineCapture) return true;
    offlineCapture = true;
    offlineFrameCount = 0;
    getSound()?.setDirectorSilent?.(true);
    if (opts.hideHud !== false) {
      hud?.setVisible?.(false);
    }
    if (opts.closeOverlays !== false) {
      garageMenu?.close?.();
      emoteWheel?.close?.();
    }
    const devBar = document.getElementById('dev-bar');
    if (devBar) devBar.style.display = 'none';
    syncBarVisibility();
    engine?.pause?.();
    return true;
  }

  function stepOfflineFrame(dt = 1 / 30, opts = {}) {
    if (!engine || typeof engine.stepExternal !== 'function') return null;
    const stepDt = Math.max(0, Number.isFinite(dt) ? dt : 1 / 30);
    engine.stepExternal(stepDt, {
      skipControls: droneActive || Boolean(opts.cameraPose),
      forceShadow: opts.forceShadow !== false,
      forceReflection: opts.forceReflection !== false,
      postTick: () => {
        if (opts.cameraPose) {
          applyCameraPoseInternal(
            opts.cameraPose.pos,
            opts.cameraPose.target,
            opts.cameraPose.fov ?? null,
            true
          );
        } else if (droneActive) {
          detailCuller?.update?.(0, engine.camera, true);
          perfManager?.forceCull?.(engine.controls.target, engine.camera);
        }
      },
    });
    offlineFrameCount += 1;
    return { frame: offlineFrameCount, elapsed: engine._elapsed };
  }

  function endOfflineCapture() {
    if (!offlineCapture) return false;
    offlineCapture = false;
    if (!recording) getSound()?.setDirectorSilent?.(false);
    syncBarUI();
    engine?.resume?.();
    return true;
  }

  // ---------- 6. 作者权限解锁 / 关闭 ----------
  function enableCreatorMode(code = '', opts = {}) {
    const ok = Boolean(opts.bypassPasscode) || String(code) === PASSCODE;
    if (!ok) return false;
    if (!creatorMode) {
      creatorMode = true;
      startMenu?.setCreatorMode?.(true);
      onCreatorChange?.(true);
      syncBarUI();
      if (!opts.silent) notifyToast('作者导演模式已开启 · F2 切换自由航拍');
    } else {
      syncBarUI();
    }
    return true;
  }

  function disableCreatorMode(opts = {}) {
    if (!creatorMode && !droneActive) return false;
    if (recording) stopRecording();
    if (playback) stopKeyframes();
    if (offlineCapture) endOfflineCapture();
    if (droneActive) exitDrone();
    player?.setMultiVehicleAllowed?.(false);
    creatorMode = false;
    startMenu?.setCreatorMode?.(false);
    onCreatorChange?.(false);
    syncBarUI();
    if (!opts.silent) notifyToast('已退出作者模式');
    return true;
  }

  // ---------- 事件绑定 ----------
  bar.addEventListener('click', (e) => {
    const todBtn = e.target.closest('[data-dir-tod]');
    if (todBtn) {
      setTimeOfDay?.(todBtn.dataset.dirTod);
      syncBarUI();
      return;
    }
    const btn = e.target.closest('[data-dir]');
    if (!btn) return;
    const act = btn.dataset.dir;
    if (act === 'drone') toggleDrone();
    else if (act === 'avatar-vis') setDroneAvatarVisible(!droneAvatarVisible);
    else if (act === 'multi-veh') setMultiVehicle(!player?.isMultiVehicleAllowed?.());
    else if (act === 'add-kf') addKeyframe();
    else if (act === 'play-kf') {
      if (playback) stopKeyframes();
      else playKeyframes(8);
    } else if (act === 'clear-kf') clearKeyframes();
    else if (act === 'record') {
      if (recording) stopRecording();
      else startRecording();
    } else if (act === 'exit') disableCreatorMode();
  });

  const canvas = engine?.renderer?.domElement;

  const onKeyDown = (e) => {
    // 隐秘作者解锁快捷键：Ctrl + Shift + Alt + D
    if (!e.repeat && e.ctrlKey && e.shiftKey && e.altKey && e.code === 'KeyD') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (creatorMode) disableCreatorMode();
      else enableCreatorMode('', { bypassPasscode: true });
      return;
    }

    if (!creatorMode) return;

    // 录制或回放时按 Esc 立即停止
    if (e.code === 'Escape' && !e.repeat) {
      if (recording) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stopRecording();
        return;
      }
      if (playback) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stopKeyframes();
        return;
      }
    }

    if (!droneActive) return;
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;

    keys.add(e.code);
    if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      e.preventDefault();
    }
  };

  const onKeyUp = (e) => {
    keys.delete(e.code);
  };

  const onBlur = () => {
    keys.clear();
    drone.dragging = false;
  };

  const onMouseDown = (e) => {
    if (!droneActive || playback) return;
    if (e.button === 0 || e.button === 2) {
      drone.dragging = true;
    }
  };

  const onMouseUp = () => {
    drone.dragging = false;
  };

  const onMouseMove = (e) => {
    if (!droneActive || playback || !drone.dragging) return;
    drone.targetYaw -= e.movementX * 0.0028;
    drone.targetPitch = THREE.MathUtils.clamp(drone.targetPitch - e.movementY * 0.0024, -1.48, 1.48);
  };

  const onWheel = (e) => {
    if (!droneActive || playback) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    drone.cruiseSpeed = THREE.MathUtils.clamp(drone.cruiseSpeed * factor, 6, 120);
    if (metaEl && !metaEl.hidden) {
      metaEl.textContent = `FOV ${Math.round(drone.fov)}° · ${Math.round(drone.cruiseSpeed)}m/s`;
    }
  };

  const onContextMenu = (e) => {
    if (droneActive) e.preventDefault();
  };

  window.addEventListener('keydown', onKeyDown, { capture: true });
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  if (canvas) {
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
  }
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('mousemove', onMouseMove);

  return {
    enableCreatorMode,
    disableCreatorMode,
    setMultiVehicle,
    setDroneAvatarVisible,
    enterDrone,
    exitDrone,
    toggleDrone,
    setCameraPose,
    addKeyframe,
    clearKeyframes,
    playKeyframes,
    stopKeyframes,
    sampleKeyframeTrack,
    getKeyframes: () => keyframes.map((k) => ({ ...k, pos: [...k.pos], target: [...k.target] })),
    startRecording,
    stopRecording,
    beginOfflineCapture,
    stepOfflineFrame,
    endOfflineCapture,
    update,
    syncBarUI,
    get isCreatorMode() {
      return creatorMode;
    },
    get isMultiVehicle() {
      return Boolean(player?.isMultiVehicleAllowed?.());
    },
    get isDroneActive() {
      return droneActive;
    },
    get isDroneAvatarVisible() {
      return droneAvatarVisible;
    },
    get isRecording() {
      return recording;
    },
    get isPlayingKeyframes() {
      return Boolean(playback);
    },
    get isOfflineCapture() {
      return offlineCapture;
    },
    get droneState() {
      return {
        pos: drone.pos.toArray(),
        yaw: drone.yaw,
        pitch: drone.pitch,
        fov: drone.fov,
        cruiseSpeed: drone.cruiseSpeed,
      };
    },
    destroy() {
      disableCreatorMode({ silent: true });
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (canvas) {
        canvas.removeEventListener('mousedown', onMouseDown);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('contextmenu', onContextMenu);
      }
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousemove', onMouseMove);
      bar.remove();
    },
  };
}
