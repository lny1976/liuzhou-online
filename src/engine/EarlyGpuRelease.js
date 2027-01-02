import * as THREE from 'three';

// 仅用于上传：不访问灯光/贴图/真实材质，用单个极简 ShaderMaterial 把目标层所有几何属性逼进 GPU，
// 触发 armStaticCpuBufferRelease 挂好的 onUpload 回调后立即释放 CPU TypedArray。
const PROBE_VERTEX_SHADER = /* glsl */ `
  void main() {
    vec3 p = position;
    #ifdef USE_COLOR
      p += color.rgb * 1e-7;
    #endif
    p += normal * 1e-7;
    p += vec3(uv, 0.0) * 1e-7;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const PROBE_FRAGMENT_SHADER = /* glsl */ `
  void main() {
    gl_FragColor = vec4(1.0);
  }
`;

let probeMaterial = null;
let probeScene = null;
let probeCamera = null;
let probeTarget = null;

function ensureProbeObjects() {
  if (!probeMaterial) {
    probeMaterial = new THREE.ShaderMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      vertexShader: PROBE_VERTEX_SHADER,
      fragmentShader: PROBE_FRAGMENT_SHADER,
    });
    probeMaterial.name = 'EarlyGpuReleaseProbeMaterial';
  }
  if (!probeScene) probeScene = new THREE.Scene();
  if (!probeCamera) {
    probeCamera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    probeCamera.layers.enableAll();
  }
  if (!probeTarget) {
    probeTarget = new THREE.WebGLRenderTarget(4, 4, {
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }
}

const NOOP_RENDER_HOOK = () => {};

/**
 * 把某一层（或任意子树）的静态几何立刻上传到 GPU 并释放 CPU TypedArray。
 * 只改变 GPU 缓冲与 attribute.array 的存储位置，不改变位置/索引数据、碰撞与外观；
 * 默认 attrsOnly 只释放 normal/uv/color/tangent 等视觉属性，position/index 完整保留。
 * 需要在合并/碰撞等仍会读取 CPU position 的步骤之前调用时，请保持 attrsOnly。
 */
export function uploadAndReleaseStaticCpuBuffers(engine, root, opts = {}) {
  if (!engine || !root || typeof root.traverse !== 'function') return null;
  const renderer = engine.renderer;
  if (!renderer || typeof renderer.render !== 'function') return null;
  let gl = null;
  try {
    gl = renderer.getContext();
    if (gl && gl.isContextLost?.()) return null;
  } catch {
    gl = null;
  }
  if (!gl) return null;

  ensureProbeObjects();

  const mode = opts.mode === 'fullStatic' ? 'fullStatic' : 'attrsOnly';
  const before = typeof engine.getCpuReleaseStats === 'function' ? engine.getCpuReleaseStats() : null;
  if (typeof engine.armStaticCpuBufferRelease === 'function') {
    engine.armStaticCpuBufferRelease(root, { mode });
  } else {
    return null;
  }

  const savedHooks = [];
  const savedFlags = [];
  const traverseRoot = (obj) => {
    if (!obj) return;
    savedHooks.push([obj, obj.onBeforeRender, obj.onAfterRender]);
    if (typeof obj.onBeforeRender === 'function') obj.onBeforeRender = NOOP_RENDER_HOOK;
    if (typeof obj.onAfterRender === 'function') obj.onAfterRender = NOOP_RENDER_HOOK;
    savedFlags.push([obj, obj.visible, obj.frustumCulled, obj.layers ? obj.layers.mask : 0]);
    if (obj.frustumCulled !== undefined) obj.frustumCulled = false;
    if (obj.visible !== undefined) obj.visible = true;
    if (obj.layers && typeof obj.layers.set === 'function') obj.layers.set(0);
    const children = obj.children;
    if (children && children.length > 0) {
      for (let i = 0; i < children.length; i++) traverseRoot(children[i]);
    }
  };
  traverseRoot(root);

  // attrsOnly 模式只上传 normal/uv/color/tangent/aBase 等视觉属性，不需要（也不应）提前把 position/index
  // 复制进 GPU：临时用共享的极小占位 position 并摘掉 index 后做一次探测绘制，渲染结束再完整还原本体。
  const swappedGeos = [];
  const swappedSet = new Set();
  if (mode !== 'fullStatic') {
    const dummyPos = new THREE.BufferAttribute(new Float32Array(9), 3);
    root.traverse((obj) => {
      if (!obj || !obj.isMesh || !obj.geometry || Array.isArray(obj.material)) return;
      const geo = obj.geometry;
      if (swappedSet.has(geo)) return;
      const posAttr = geo.attributes ? geo.attributes.position : null;
      if (!posAttr || posAttr.isInterleavedBufferAttribute || !posAttr.array || posAttr.array.byteLength <= 0) return;
      swappedSet.add(geo);
      const origIndex = geo.index || null;
      const origDrawRange = geo.drawRange ? { start: geo.drawRange.start, count: geo.drawRange.count } : null;
      swappedGeos.push({ geo, posAttr, origIndex, origDrawRange });
      geo.setAttribute('position', dummyPos);
      if (origIndex) geo.index = null;
      if (origDrawRange) geo.setDrawRange(0, 3);
    });
  }

  const parent = root.parent || null;
  const prevIndex = parent ? parent.children.indexOf(root) : -1;
  const prevOverride = probeScene.overrideMaterial;
  const prevBackground = probeScene.background;
  const prevShadowAuto = renderer.shadowMap ? renderer.shadowMap.autoUpdate : undefined;
  const prevShadowNeeds = renderer.shadowMap ? renderer.shadowMap.needsUpdate : undefined;
  let prevRenderTarget = null;
  try {
    prevRenderTarget = renderer.getRenderTarget();
  } catch {
    prevRenderTarget = null;
  }

  try {
    if (parent) parent.remove(root);
    probeScene.background = null;
    probeScene.overrideMaterial = probeMaterial;
    probeScene.add(root);
    if (renderer.shadowMap) {
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
    }
    renderer.setRenderTarget(probeTarget);
    renderer.render(probeScene, probeCamera);
    renderer.setRenderTarget(prevRenderTarget);
    if (renderer.shadowMap) {
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;
    }
  } catch (err) {
    console.warn('[EarlyGpuRelease] 提前上传静态几何失败，保留 CPU 缓冲等待正常渲染:', err?.message || err);
    try {
      renderer.setRenderTarget(prevRenderTarget);
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = prevShadowAuto;
        renderer.shadowMap.needsUpdate = prevShadowNeeds;
      }
    } catch {
      /* ignore restore error */
    }
  } finally {
    for (let i = swappedGeos.length - 1; i >= 0; i--) {
      const { geo, posAttr, origIndex, origDrawRange } = swappedGeos[i];
      try {
        geo.setAttribute('position', posAttr);
        geo.index = origIndex;
        if (origDrawRange) geo.setDrawRange(origDrawRange.start, origDrawRange.count);
      } catch {
        /* ignore geometry restore error */
      }
    }
    swappedGeos.length = 0;
    swappedSet.clear();
    try {
      probeScene.overrideMaterial = prevOverride;
      probeScene.background = prevBackground;
      if (root.parent === probeScene) probeScene.remove(root);
      if (parent) {
        parent.add(root);
        const curIndex = parent.children.indexOf(root);
        if (curIndex !== prevIndex && prevIndex >= 0) {
          parent.children.splice(curIndex, 1);
          parent.children.splice(prevIndex, 0, root);
        }
        try {
          root.updateWorldMatrix(true, true);
        } catch {
          /* ignore matrix refresh error */
        }
      }
    } catch {
      /* ignore reparent restore error */
    }
    for (let i = savedHooks.length - 1; i >= 0; i--) {
      const [obj, beforeCb, afterCb] = savedHooks[i];
      obj.onBeforeRender = beforeCb;
      obj.onAfterRender = afterCb;
    }
    for (let i = savedFlags.length - 1; i >= 0; i--) {
      const [obj, vis, fc, layerMask] = savedFlags[i];
      obj.visible = vis;
      if (obj.frustumCulled !== undefined) obj.frustumCulled = fc;
      if (obj.layers && typeof obj.layers.set === 'function') obj.layers.mask = layerMask;
    }
    savedHooks.length = 0;
    savedFlags.length = 0;
  }

  const after = typeof engine.getCpuReleaseStats === 'function' ? engine.getCpuReleaseStats() : null;
  if (before && after) {
    const deltaBytes = after.releasedBytes - before.releasedBytes;
    const result = {
      mode,
      releasedAttrs: after.releasedAttrs - before.releasedAttrs,
      releasedMB: Number((deltaBytes / 1048576).toFixed(2)),
      totalReleasedMB: after.releasedMB,
    };
    return result;
  }
  return null;
}
