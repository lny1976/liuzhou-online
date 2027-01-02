import { primeFirstFramePrograms } from './SceneShaderWarmup.js';

// 只在上传期间按批隐藏图层。即使渲染中断，也必须还原图层原有可见性。
export function createFirstFrameUpload({
  engine, player, detailCuller, perfManager, reportBootDiag, crossRiverBridges, viaductAndCreekBridges,
  monorail, urbanDistricts, schools, landmarksLayer, liuZongyuanStatue, mixc, onProgress,
}) {
  const waitFrames = async (frames = 2, extraMs = 50) => {
    for (let f = 0; f < frames; f++) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const t = setTimeout(finish, 34);
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            clearTimeout(t);
            finish();
          });
        }
      });
    }
    if (extraMs > 0) {
      await new Promise((r) => setTimeout(r, extraMs));
    }
  };

  const runImmediatePreCull = (fallbackFocus = null) => {
    try {
      if (player.enabled) {
        player.update?.(0.016);
      }
      engine.camera.updateMatrixWorld(true);
      const focusPos = player.enabled ? player.position : fallbackFocus || engine.controls.target;
      detailCuller.update(engine.camera, true);
      perfManager.update(engine.camera, 1.0, { force: true, focusPos });
    } catch {
      /* ignore pre-cull error */
    }
  };

  const runStagedMobileFirstFrameUpload = async (fallbackFocus = null) => {
    const savedVis = new Map();
    const saveAndHide = (obj) => {
      if (!obj) return;
      if (!savedVis.has(obj)) savedVis.set(obj, obj.visible);
      obj.visible = false;
    };
    const restoreObj = (obj) => {
      if (!obj || !savedVis.has(obj)) return;
      obj.visible = savedVis.get(obj);
      savedVis.delete(obj);
    };

    const wave1Layers = [crossRiverBridges, viaductAndCreekBridges, monorail?.group].filter(Boolean);
    const baseLayers = [urbanDistricts, schools?.group].filter(Boolean);
    const keepInWave0Landmarks = new Set(['FengqingPortLandmark', 'PlayerApartmentBuildingLayer']);
    const hiddenLandmarks = landmarksLayer
      ? landmarksLayer.children.filter((c) => c && !keepInWave0Landmarks.has(c.name))
      : [];
    const extraLayers = [mixc?.group, liuZongyuanStatue?.group].filter(Boolean);
    const hiddenObjs = [...wave1Layers, ...baseLayers, ...hiddenLandmarks, ...extraLayers];
    const totalSteps = 1 + wave1Layers.length + baseLayers.length + hiddenLandmarks.length + extraLayers.length;
    let step = 0;

    engine.pause?.();
    try {
      // 99a: Pre-cull & Pre-Wave GC Breather (180ms so iOS JSC sweeps dead boot arrays before WebGL uploads)
      runImmediatePreCull(fallbackFocus);
      reportBootDiag('99a', { pct: '99a', label: '99a precull' });
      const pause = new Promise((resolve) => setTimeout(resolve, 180));
      try {
        const bootQuality = perfManager?.getQuality?.();
        if (bootQuality === 'mobile') {
          // 手机档首帧走分波渐进上传：整场景 compileAsync 在 iOS Safari / WebKit 与低端 GPU 上会一次性占满主线程，
          // 改为下面逐层 renderOnce 按需编译并让出绘制，避免卡死在 99% 首帧。
          await pause;
        } else {
          await engine.warmupSceneShaders(engine.scene, { visibleOnly: true, submitOnly: true });
          await primeFirstFramePrograms(engine.renderer, pause);
        }
      } catch (err) {
        // 部分浏览器不支持异步预热。仍按原来的分批顺序渲染，保留错误诊断。
        await pause;
        console.warn('[网上柳州] 首帧预热跳过:', err);
      }

      for (const obj of hiddenObjs) saveAndHide(obj);

      const renderStep = async (objs, label) => {
        for (const obj of objs) restoreObj(obj);
        step += 1;
        onProgress?.(`${label}（${step}/${totalSteps}）…`);
        // 先让出一帧把进度文案画到屏幕上，再上传这一批几何/着色器。
        await waitFrames(1, 12);
        engine.renderOnce({ skipShadowPass: true, forceReflection: false });
        await waitFrames(1, 0);
      };

      // Wave 0: Spawn Core Only (skip shadow depth pass)
      await renderStep([], '绘制入城首帧');
      await waitFrames(1, 30);
      reportBootDiag('99b', { pct: '99b', label: '99b wave0' });

      // Wave 1: 跨江桥 / 高架立交 / 云轨逐层载入，每层单独编译上传
      for (const obj of wave1Layers) {
        await renderStep([obj], '载入桥梁与云轨');
      }
      reportBootDiag('99c', { pct: '99c', label: '99c wave1' });

      // Wave 2: 城市功能区、学校逐层载入
      for (const obj of baseLayers) {
        await renderStep([obj], '载入街区与校园');
      }
      reportBootDiag('99d', { pct: '99d', label: '99d wave2' });

      // Wave 3: 其余地标逐个载入，单个超大模型不再拖住整批
      for (const obj of hiddenLandmarks) {
        await renderStep([obj], '载入城市地标');
      }
      for (const obj of extraLayers) {
        await renderStep([obj], '载入城市地标');
      }
      reportBootDiag('99e', { pct: '99e', label: '99e wave3' });

      // Wave 4: Bake crisp 1024x1024 sun shadow map after all geometry & shaders have uploaded & settled
      runImmediatePreCull(fallbackFocus);
      onProgress?.('烘焙首帧光影…');
      await waitFrames(1, 12);
      engine.invalidateShadows?.();
      engine.renderOnce({ forceShadow: true, forceReflection: false });
      await waitFrames(1, 20);
      reportBootDiag('99f', { pct: '99f', label: '99f shadow' });
    } finally {
      for (const [obj, prevVis] of savedVis.entries()) {
        obj.visible = prevVis;
      }
      savedVis.clear();
    }
  };

  return { runImmediatePreCull, runStagedMobileFirstFrameUpload };
}
