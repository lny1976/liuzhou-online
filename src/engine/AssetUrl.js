/**
 * AssetUrl.js
 * Central URL resolver for static assets in /public/.
 * - Heavy media (/public/video/*, /public/audio/*) can be routed through
 *   window.__LZ_MEDIA_BASE__ (e.g. an optional CDN like `https://cdn.example.com`)
 *   so large media files are edge-cached at zero egress cost without consuming
 *   origin server peak bandwidth.
 * - Other /public/* assets (map JSON, textures) use window.__LZ_ASSET_BASE__ if set,
 *   otherwise load directly from same-origin HK Caddy (Brotli precompressed).
 */

const MEDIA_PREFIX_RE = /^\/?public\/(?:video|audio)\//i;

// 全城 2D 底图已重命名（旧名在 CDN 边缘仍缓存着旧版本），统一映射到新文件。
const CITY_MAP_URL_ALIASES = Object.freeze({
  '/public/textures/ui/liuzhou-city-map-base-2048.webp': '/public/textures/ui/liuzhou-city-map-base-2026.webp',
  '/public/textures/ui/liuzhou-city-map-base-4096.webp': '/public/textures/ui/liuzhou-city-map-base-7097.webp',
});

function normalizeCityMapAlias(relPath) {
  const key = relPath.startsWith('/') ? relPath : `/${relPath}`;
  return CITY_MAP_URL_ALIASES[key] || relPath;
}

export function getAssetBase() {
  return (typeof globalThis !== 'undefined' && typeof globalThis.__LZ_ASSET_BASE__ === 'string')
    ? globalThis.__LZ_ASSET_BASE__.trim().replace(/\/+$/, '')
    : '';
}

export function getMediaBase() {
  return (typeof globalThis !== 'undefined' && typeof globalThis.__LZ_MEDIA_BASE__ === 'string')
    ? globalThis.__LZ_MEDIA_BASE__.trim().replace(/\/+$/, '')
    : '';
}

export function originAssetUrl(relPath) {
  if (typeof relPath !== 'string' || !relPath) return relPath;
  const normalized = normalizeCityMapAlias(relPath);
  if (normalized.startsWith('/public/')) return normalized;
  if (normalized.startsWith('public/')) return `/${normalized}`;
  return normalized;
}

export function assetUrl(relPath) {
  if (typeof relPath !== 'string' || !relPath) return relPath;
  const normalized = normalizeCityMapAlias(relPath);
  if (MEDIA_PREFIX_RE.test(normalized)) {
    const mediaBase = getMediaBase();
    if (mediaBase) {
      return `${mediaBase}/${normalized.replace(/^\/+/, '')}`;
    }
  }
  const base = getAssetBase();
  if (!base) return normalized;
  if (normalized.startsWith('/public/') || normalized.startsWith('public/')) {
    return `${base}/${normalized.replace(/^\/+/, '')}`;
  }
  return normalized;
}
