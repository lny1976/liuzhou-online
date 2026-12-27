#!/usr/bin/env node
/**
 * 网上柳州 · 全城 2D Scheme A 手绘底图离线烘焙脚本（scripts/bake-city-map.mjs）
 *
 * 用法：
 *   node scripts/bake-city-map.mjs
 *   node scripts/bake-city-map.mjs --port=4308
 *   node scripts/bake-city-map.mjs --url=http://127.0.0.1:4308
 *   node scripts/bake-city-map.mjs --quality=0.9
 *
 * 功能：
 * - 启动临时本地静态服务器（绝不干扰端口 4300），在无头 Chromium 空白页中直接调用正式的
 *   CityMapRenderer.buildCityBaseMap() 对 17,502 栋建筑、路网、桥梁、柳江水系与喀斯特等高线
 *   进行 100% 一致烘焙；
 * - 输出双分辨率 WebP 底图与元数据清单至 public/textures/ui/：
 *     - liuzhou-city-map-base-2026.webp（移动端 2048×2048，轻量低内存）
 *     - liuzhou-city-map-base-7097.webp（桌面端 4000×4000，全屏 M 大地图超清细节）
 *     - liuzhou-city-map-base.json（bounds / width / height / S / bytes 元数据）
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROJECT_DIR, 'public', 'textures', 'ui');

const EXTERNAL_URL =
  process.argv.find((a) => a.startsWith('--url='))?.slice('--url='.length) || '';
const REQUESTED_PORT = Number(
  process.argv.find((a) => a.startsWith('--port='))?.slice('--port='.length) || 0
);
const QUALITY_MOBILE = Number(
  process.argv.find((a) => a.startsWith('--quality='))?.slice('--quality='.length) || 0.9
);
const QUALITY_DESKTOP = Number(
  process.argv.find((a) => a.startsWith('--quality-desktop='))?.slice('--quality-desktop='.length) || 0.88
);

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function startLocalServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(PROJECT_DIR, 'server.mjs')], {
      cwd: PROJECT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        NODE_ENV: 'development',
        DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    const timeout = setTimeout(() => {
      if (!started) {
        proc.kill('SIGTERM');
        reject(new Error(`Local server failed to start on port ${port} within 15s`));
      }
    }, 15000);

    const onChunk = (buf) => {
      const txt = buf.toString();
      if (!started && (txt.includes(`http://127.0.0.1:${port}`) || txt.includes('listening'))) {
        started = true;
        clearTimeout(timeout);
        resolve(proc);
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);
    proc.on('exit', (code) => {
      if (!started) {
        clearTimeout(timeout);
        reject(new Error(`Server exited early with code ${code}`));
      }
    });
  });
}

async function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // continue
    }
  }
  return undefined;
}

async function main() {
  const { chromium } = require('playwright-core');
  let serverProc = null;
  let browser = null;
  const tempDataDir = path.join(os.tmpdir(), `lz-bake-city-map-${process.pid}`);

  await fs.mkdir(OUT_DIR, { recursive: true });

  try {
    let baseUrl = EXTERNAL_URL;
    if (!baseUrl) {
      const port = REQUESTED_PORT > 0 ? REQUESTED_PORT : await findFreePort();
      await fs.mkdir(tempDataDir, { recursive: true });
      serverProc = await startLocalServer(port, tempDataDir);
      baseUrl = `http://127.0.0.1:${port}`;
    }

    const executablePath = await resolveChromePath();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (err) => console.error('[bake-city-map] pageerror:', err));

    const bakeUrl = `${baseUrl.replace(/\/$/, '')}/__bake_city_map__`;
    await page.route(bakeUrl, (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
      });
    });

    await page.goto(bakeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const baked = await page.evaluate(
      async ({ qualityMobile, qualityDesktop }) => {
        const [{ PLINTH_BOUNDS }, { buildCityBaseMap }] = await Promise.all([
          import('/src/map/MapBounds.js'),
          import('/src/ui/CityMapRenderer.js'),
        ]);
        const geoRes = await fetch('/public/data/geometry.json');
        if (!geoRes.ok) throw new Error(`Failed to fetch geometry.json: HTTP ${geoRes.status}`);
        const geo = await geoRes.json();

        const specs = [
          {
            id: 'mobile',
            filename: 'liuzhou-city-map-base-2026.webp',
            maxDim: 2048,
            scale: 0.68,
            quality: qualityMobile,
          },
          {
            id: 'desktop',
            filename: 'liuzhou-city-map-base-7097.webp',
            maxDim: 4096,
            scale: 0.68,
            quality: qualityDesktop,
          },
        ];

        const variants = [];
        for (const sp of specs) {
          const t0 = performance.now();
          const res = buildCityBaseMap(geo, {
            scale: sp.scale,
            bounds: PLINTH_BOUNDS,
            maxDim: sp.maxDim,
          });
          const renderMs = performance.now() - t0;

          const tEnc0 = performance.now();
          const dataUrl = res.canvas.toDataURL('image/webp', sp.quality);
          const encodeMs = performance.now() - tEnc0;

          const width = res.width;
          const height = res.height;
          const S = res.S;
          res.dispose?.();

          variants.push({
            id: sp.id,
            filename: sp.filename,
            width,
            height,
            S,
            quality: sp.quality,
            renderMs: Number(renderMs.toFixed(1)),
            encodeMs: Number(encodeMs.toFixed(1)),
            dataUrl,
          });
        }

        return {
          bounds: {
            minX: PLINTH_BOUNDS.minX,
            maxX: PLINTH_BOUNDS.maxX,
            minZ: PLINTH_BOUNDS.minZ,
            maxZ: PLINTH_BOUNDS.maxZ,
          },
          counts: {
            buildings: Array.isArray(geo.buildings) ? geo.buildings.length : 0,
            roads: Array.isArray(geo.roads) ? geo.roads.length : 0,
            parks: Array.isArray(geo.parks) ? geo.parks.length : 0,
            waters: Array.isArray(geo.waters) ? geo.waters.length : 0,
          },
          variants,
        };
      },
      { qualityMobile: QUALITY_MOBILE, qualityDesktop: QUALITY_DESKTOP }
    );

    const manifest = {
      version: 1,
      scheme: 'scheme-a',
      bounds: baked.bounds,
      counts: baked.counts,
      variants: {},
    };

    for (const v of baked.variants) {
      if (!v.dataUrl || !v.dataUrl.startsWith('data:image/webp')) {
        throw new Error(`Variant ${v.id} failed WebP encoding (got ${String(v.dataUrl).slice(0, 32)})`);
      }
      const commaIdx = v.dataUrl.indexOf(',');
      const buf = Buffer.from(v.dataUrl.slice(commaIdx + 1), 'base64');
      if (buf.length < 4096) {
        throw new Error(`Variant ${v.id} unexpectedly small: ${buf.length} bytes`);
      }
      const outPath = path.join(OUT_DIR, v.filename);
      await fs.writeFile(outPath, buf);
      manifest.variants[v.id] = {
        url: `/public/textures/ui/${v.filename}`,
        width: v.width,
        height: v.height,
        S: v.S,
        bytes: buf.length,
        quality: v.quality,
      };
      console.log(
        `  [OK] ${v.id.padEnd(8)} ${v.width}x${v.height}  S=${v.S.toFixed(6)}  ${(buf.length / 1024).toFixed(1).padStart(7)} KB  (render=${v.renderMs}ms encode=${v.encodeMs}ms) -> ${path.relative(PROJECT_DIR, outPath)}`
      );
    }

    const metaPath = path.join(OUT_DIR, 'liuzhou-city-map-base.json');
    await fs.writeFile(metaPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(
      `[bake-city-map] Wrote manifest -> ${path.relative(PROJECT_DIR, metaPath)} (${baked.counts.buildings} buildings, ${baked.counts.roads} roads)`
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (serverProc) {
      serverProc.kill('SIGTERM');
    }
    await fs.rm(tempDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[bake-city-map] Fatal error:', err);
  process.exit(1);
});
