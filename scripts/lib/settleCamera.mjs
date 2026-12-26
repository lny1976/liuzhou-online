// 传送或重置玩家后，等相机跟上玩家再按方向键。
//
// 相机是插值跟随玩家的：传送完成后相机仍在旧位置，若立刻按 KeyW，
// 移动方向会沿用相机旧朝向，实机会朝错误方向走出障碍。
// 这类探针的结果会随机器负载（帧率）漂移，因此在干净机器上通过、
// 在并行跑测试时偶发失败。统一在这里等相机就位，让实机探针可重复。

/**
 * @param {import('playwright-core').Page} page
 * @param {{ timeout?: number, distance?: number, settleMs?: number }} [options]
 * @returns {Promise<void>}
 */
export async function settleCameraOnPlayer(page, { timeout = 30000, distance = 6, settleMs = 350 } = {}) {
  await page
    .waitForFunction(
      (limit) => {
        const M = window.__MAP_STUDIO__;
        const c = M.engine?.camera?.position;
        const p = M.player?.position;
        if (!c || !p) return false;
        return Math.hypot(c.x - p.x, c.z - p.z) < limit;
      },
      distance,
      { polling: 200, timeout },
    )
    .catch(() => {});
  await page.waitForTimeout(settleMs);
}
