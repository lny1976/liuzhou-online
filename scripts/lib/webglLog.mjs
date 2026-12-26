// WebGL 控制台消息分类。
//
// Three.js 会把驱动编译器的 `Program Info Log` 原样打到 console。着色器已成功链接时，
// NVIDIA / AMD 驱动仍会输出 warning（例如 X3595「gradient instruction used in a loop」
// 与 X4000「use of potentially uninitialized variable」）。这类消息不是着色器错误，
// 不应计入"零 WebGL 错误"门禁，但真实的 Shader Error / 链接失败必须照常拦截。

const WEBGL_CANDIDATE = /WebGL|Shader Error|INVALID_OPERATION|GL_INVALID|THREE\.WebGLProgram/i;
const PROGRAM_INFO_LOG = /Program Info Log/i;

/**
 * 判断一条 console 消息是否应计入 WebGL 错误。
 * @param {string} text 控制台消息原文
 * @returns {boolean}
 */
export function isWebglErrorMessage(text) {
  const value = String(text || '');
  if (!WEBGL_CANDIDATE.test(value)) return false;
  // 只有 warning、且没有任何 error 关键字的 Info Log 视为驱动提示。
  if (PROGRAM_INFO_LOG.test(value) && /\bwarning\b/i.test(value) && !/\berrors?\b/i.test(value)) {
    return false;
  }
  return true;
}

/**
 * 判断一条 console 消息是否只是驱动编译警告（用于单独提示，不参与门禁）。
 * @param {string} text 控制台消息原文
 * @returns {boolean}
 */
export function isWebglWarningMessage(text) {
  const value = String(text || '');
  return (
    WEBGL_CANDIDATE.test(value) &&
    PROGRAM_INFO_LOG.test(value) &&
    /\bwarning\b/i.test(value) &&
    !/\berrors?\b/i.test(value)
  );
}
