// npm run verify:endurance 为 30 分钟。发布检查用 --seconds=60 先跑完整一轮。
// 只支持隔离库和本机子进程。使用真实登录、WS 协议、商户与存档接口，位置是合成的环线。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { STARTING_COINS } from '../src/game/EconomyCatalog.js';
import { withLocalServer } from './lib/localFixture.mjs';

const seconds = Number(process.argv.find((a) => a.startsWith('--seconds='))?.slice(10) || 1800);
assert.ok(Number.isInteger(seconds) && seconds >= 6 && seconds <= 3600, '--seconds 范围 6–3600');
const artifacts = process.env.VERIFY_ARTIFACTS;
const population = 20;
const cost = 5;
const interval = 60000 / population;
const p95 = (a) =>
  a.length ? Math.round(a.slice().sort((a, b) => a - b)[Math.ceil(a.length * 0.95) - 1] * 10) / 10 : null;
// 读取子进程常驻内存。Windows 的 Git Bash 只有 MSYS 的 ps（不支持 -o rss=），
// 因此改用 tasklist 解析 "Mem Usage" 列；POSIX 仍用 ps。
function readRssKiB(pid) {
  if (process.platform === 'win32') {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    const m = /"([\d,\s]+)\s*K"\s*$/m.exec(out);
    return m ? Number(m[1].replace(/[,\s]/g, '')) : 0;
  }
  return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
}
const waitUntil = async (until) => {
  const ms = until - performance.now();
  if (ms > 0) await delay(ms);
};

function position(actor, elapsed) {
  const phase = (2 * Math.PI * (elapsed - actor.first)) / 60000;
  const alpha = phase - 0.7 * Math.sin(phase);
  const spd = ((2 * Math.PI * 110) / 60) * (1 - 0.7 * Math.cos(phase));
  const riding = spd > 5;
  return {
    x: -56 + 110 * Math.sin(alpha),
    y: -2.2,
    z: 366 + 110 * (1 - Math.cos(alpha)),
    yaw: Math.PI / 2 - alpha,
    mode: riding ? 'ride' : 'foot',
    vehicleId: riding ? 'ninebot' : null,
    spd,
  };
}

await withLocalServer(
  async ({ url, api, health, credential, invite, admin, merchant, pid, buildVersion }) => {
    const actors = Array.from({ length: population }, (_, i) => ({
      username: 'qariver' + String(i).padStart(2, '0'),
      credits: STARTING_COINS,
      first: (i + 0.5) * interval,
      claims: 0,
    }));
    const timers = [],
      minutes = [],
      issues = [];
    let sent = 0,
      riding = 0,
      received = 0,
      start = 0,
      checked = 0,
      maxCells = 0;
    const couponId = merchant.coupons[0].id;
    const login = async (a) => {
      const logged = await api('/api/auth/login', null, { username: a.username, password: credential });
      assert.ok(logged.ok && logged.token && logged.user.id === a.id, '登录或身份核对失败 ' + logged.status);
      a.token = logged.token;
    };
    async function connect(a) {
      const ws = (a.ws = new WebSocket(url.replace('http:', 'ws:') + '/ws'));
      let ready = false;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('WS 握手超时')), 8000);
        ws.on('open', () => {
          const { x, y, z, yaw } = position(a, start ? performance.now() - start : 0);
          ws.send(JSON.stringify({ t: 'hello', token: a.token, deviceTier: 'high', x, y, z, yaw }));
        });
        ws.on('error', () => {
          if (!ready) reject(Error('WS 握手失败'));
          else issues.push('连接错误');
        });
        ws.on('close', () => {
          clearTimeout(timer);
          if (a.ws === ws) issues.push('意外断开');
          if (!ready) reject(Error('WS 提前断开'));
        });
        ws.on('message', (raw) => {
          received += raw.length;
          if (ready) return;
          const m = JSON.parse(raw.toString());
          if (m.t !== 'welcome') return;
          clearTimeout(timer);
          if (m.self?.userId !== a.id || m.self?.guest) return reject(Error('WS 身份不符'));
          ready = true;
          resolve();
        });
      });
    }
    async function disconnect(a, drop = false) {
      const ws = a.ws;
      a.ws = null;
      if (!ws || ws.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => ws.terminate(), 2000);
        ws.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        if (drop) ws.terminate();
        else ws.close();
      });
    }
    async function audit(a) {
      const me = await api('/api/auth/me', a);
      assert.ok(me.ok && me.user.id === a.id, '账号读回失败');
      assert.equal(me.profile?.coins, a.credits, '余额不符');
      assert.equal(me.profile?.coupons?.filter((c) => c.status === 'redeemed').length || 0, a.claims, '券包与流水不符');
      return me;
    }
    async function transact(a, latencies) {
      const { profile, saveRevision } = await audit(a);
      const state = position(a, performance.now() - start);
      assert.ok(Math.hypot(state.x - merchant.x, state.z - merchant.z) < merchant.radius, '玩家未到门店');
      const then = performance.now();
      const saved = await api('/api/save', a, {
        state,
        baseRevision: saveRevision,
        profile,
        writeId: randomBytes(16).toString('hex'),
      });
      latencies.push(performance.now() - then);
      assert.ok(saved.ok && !saved.clamped && saved.saveRevision > saveRevision, '存档失败 ' + saved.status);
      const visitId = randomUUID();
      const shop = { merchantId: merchant.id, targetId: merchant.id };
      const events = [
        { ...shop, eventType: 'merchant_dwell', visitId, eventId: randomUUID(), dwellMs: 1200 },
        { ...shop, eventType: 'coupon_view', couponId, eventId: randomUUID() },
      ];
      const uploaded = await api('/api/o2o/analytics', a, { events });
      assert.equal(uploaded.inserted, 2, '到访或浏览未入库');
      const claimPath = '/api/o2o/coupons/' + couponId + '/claim';
      const header = { 'Idempotency-Key': randomUUID() };
      const claimed = await api(claimPath, a, {}, header);
      assert.equal(claimed.status, 200, '领券失败 ' + claimed.error);
      a.credits -= cost;
      assert.equal(claimed.coins, a.credits);
      const replay = await api(claimPath, a, {}, header);
      assert.ok(
        replay.replayed && replay.coins === a.credits && replay.claim.code === claimed.claim.code,
        '重传重复扣款'
      );
      const redeemed = await api('/api/admin/o2o/coupons/redeem', admin, { code: claimed.claim.code });
      assert.equal(redeemed.claim?.status, 'redeemed', '核销失败 ' + redeemed.status);
      a.claims++;
      await disconnect(a, true);
      assert.ok((await api('/api/auth/logout', a, {})).ok);
      await login(a);
      await connect(a);
      await audit(a);
      checked++;
    }
    try {
      for (const a of actors) {
        const reg = await api('/api/auth/register', null, {
          username: a.username,
          password: credential,
          inviteCode: invite,
        });
        assert.ok(reg.ok && reg.token, '注册失败 ' + reg.status);
        a.id = reg.user.id;
        assert.ok((await api('/api/auth/logout', reg, {})).ok);
      }
      await Promise.all(actors.map(login));
      await Promise.all(actors.map(connect));
      assert.equal((await health()).onlineCount, population);
      console.log('起测', buildVersion, seconds + 's', population + ' 个登录玩家');
      start = performance.now();
      timers.push(
        setInterval(() => {
          for (const a of actors) {
            if (a.ws?.readyState !== WebSocket.OPEN) continue;
            const { x, y, z, yaw, spd, vehicleId } = position(a, performance.now() - start);
            a.ws.send(JSON.stringify({ t: 'm', x, y, z, yaw, spd, act: vehicleId ? 'drive' : 'walk', veh: vehicleId }));
            sent++;
            if (vehicleId) riding++;
          }
        }, 100)
      );
      let peakQueue = 0,
        peakDirty = 0;
      timers.push(
        setInterval(async () => {
          try {
            const h = await health();
            maxCells = Math.max(h.aoiCells, maxCells);
            peakQueue = Math.max(peakQueue, h.bufferedBytes);
            peakDirty = Math.max(peakDirty, h.dirtySavesPending);
          } catch {
            issues.push('健康检查未通过');
          }
        }, 1000)
      );
      for (let base = 0; base < seconds * 1000; base += 60000) {
        const end = Math.min(base + 60000, seconds * 1000);
        const latencies = [],
          before = checked;
        for (const a of actors) {
          if (base + a.first >= end) break;
          await waitUntil(start + base + a.first);
          await transact(a, latencies);
        }
        await waitUntil(start + end);
        const h = await health();
        const rssKiB = readRssKiB(pid);
        const row = {
          seconds: end / 1000,
          online: h.onlineCount,
          cells: h.aoiCells,
          rssMiB: +(rssKiB / 1024).toFixed(1),
          bufferedBytes: h.bufferedBytes,
          peakBufferedBytes: peakQueue,
          peakPendingSaves: peakDirty,
          saveP95Ms: p95(latencies),
          trades: checked - before,
          failures: issues.length,
        };
        minutes.push(row);
        console.log(JSON.stringify(row));
        if (artifacts) {
          await mkdir(artifacts, { recursive: true });
          await writeFile(
            join(artifacts, 'endurance.json'),
            JSON.stringify({ buildVersion, minutes, sent, riding, received, checked, issues }, null, 2)
          );
        }
        assert.equal(h.onlineCount, population);
        assert.deepEqual(issues, []);
        peakQueue = peakDirty = 0;
      }
      assert.ok(maxCells > 1 && riding > 0 && sent > riding && received > 0, '未覆盖多区域骑行与步行');
      await Promise.all(actors.map((a) => disconnect(a)));
      await Promise.all(actors.map(audit));
      const summary = await api('/api/admin/o2o/analytics?days=7', admin);
      const stats = summary.summary?.byMerchant.find((m) => m.targetId === merchant.id);
      assert.ok(stats, '商户报表缺失');
      for (const column of ['visits', 'couponViews', 'couponClaims', 'couponRedemptions', 'redeemedFromClaims'])
        assert.equal(stats[column], checked, column);
      assert.equal(stats.uniqueUsers, Math.min(population, checked));
      assert.equal(stats.visitorsWhoClaimed, stats.uniqueUsers);
      let h = await health();
      for (let n = 0; n < 50 && (h.connectedSockets || h.dirtySavesPending || h.aoiCells); n++) {
        await delay(100);
        h = await health();
      }
      assert.deepEqual(
        [h.onlineCount, h.connectedSockets, h.aoiCells, h.bufferedBytes, h.dirtySavesPending],
        [0, 0, 0, 0, 0]
      );
      assert.deepEqual(issues, []);
      console.log(
        '通过',
        checked + ' 轮存档、扣款重传、核销与重连对账',
        maxCells + ' 个并发区域',
        sent + ' 条移动消息，离线后积压归零'
      );
    } finally {
      timers.forEach(clearInterval);
      await Promise.all(actors.map((a) => disconnect(a)));
    }
  },
  { coinCost: cost, perUserLimit: 99, o2o: true }
);
