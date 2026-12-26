import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createSqliteStore } from '../../server/SqliteStore.mjs';
import { checkHealth } from '../../deploy/check-health.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));

async function openPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// 固定本机新端口、全新 SQLite 和随机凭据。绝不复用调用者的 DATA_DIR、外部服务或管理员账号。
export async function withLocalServer(run, { coinCost = 50, perUserLimit = 1, o2o = false, withOps = false, tableStakes = false } = {}) {
  const { buildVersion } = JSON.parse(await readFile(join(root, 'dist/build-meta.json'), 'utf8'));
  const port = await openPort();
  const url = 'http://127.0.0.1:' + port;
  const credential = randomBytes(12).toString('hex');
  const dataDir = await mkdtemp(join(tmpdir(), 'liuzhou-fixture-'));
  let server, exited;
  async function api(path, actor, body, headers = {}, method = body === undefined ? 'GET' : 'POST') {
    assert.ok(path.startsWith('/api/'));
    const response = await fetch(url + path, {
      method,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    return { ...(await response.json()), status: response.status };
  }
  async function health() {
    const result = await api('/api/health');
    assert.equal(result.status, 200);
    return checkHealth(result, buildVersion);
  }
  try {
    const db = createSqliteStore({ dataDir });
    let invite, merchant;
    try {
      if (o2o) db.setOpsConfig('feature_flags', { o2o_coupons: true }, 'fixture');
      if (withOps) assert.ok((await db.createAdminUser({ username: 'qa_flags', password: credential, role: 'ops' })).ok);
      invite = db.adminCreateInviteBatch({ count: 1, maxUses: 48, prefix: 'QA' }).codes[0].code;
      const shop = db.createO2OMerchant({
        id: 'lobby',
        name: '滨江小店',
        x: -56,
        z: 366,
        radius: 18,
        district: '城中',
      }).merchant;
      assert.ok(db.createO2OCoupon({ merchantId: shop.id, title: '临时券', coinCost, totalStock: 0, perUserLimit }).ok);
      merchant = db.getActiveO2OMerchants().find((m) => m.id === shop.id);
      assert.ok((await db.createAdminUser({ username: 'qa_operator', password: credential, role: 'o2o_ops' })).ok);
    } finally {
      db.close();
    }
    server = spawn(process.execPath, ['server.mjs'], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        TZ: 'Asia/Shanghai',
        NODE_ENV: 'production',
        ...(tableStakes ? { ENABLE_TABLE_STAKES: '1' } : {}),
        ADMIN_INIT_PASSWORD: randomBytes(18).toString('hex'),
      },
      stdio: 'ignore',
    });
    exited = new Promise((resolve) => server.once('exit', resolve).once('error', resolve));
    let ready = false;
    for (let n = 0; n < 120; n++) {
      if (server.exitCode !== null || server.signalCode || !server.pid) break;
      try {
        const res = await fetch(url + '/api/health', { signal: AbortSignal.timeout(900), redirect: 'error' });
        checkHealth(await res.json(), buildVersion);
        ready = res.ok;
        break;
      } catch (e) {
        if (e.code === 'ERR_ASSERTION') throw e;
        await delay(90);
      }
    }
    assert.ok(ready && server.exitCode === null, '隔离服务启动失败');
    const admin = await api('/api/admin/auth/login', null, { username: 'qa_operator', password: credential });
    assert.ok(admin.ok && admin.token, '测试商户登录失败');
    const ops = withOps ? await api('/api/admin/auth/login', null, { username: 'qa_flags', password: credential }) : null;
    const setO2O = async (enabled) => {
      assert.ok(ops?.token);
      const result = await api('/api/admin/ops/feature-flags', ops, { flags: { o2o_coupons: enabled } }, {}, 'PATCH');
      assert.equal(result.flags?.o2o_coupons, enabled);
    };
    return await run({ url, credential, invite, merchant, admin, api, health, buildVersion, pid: server.pid, dataDir, setO2O });
  } finally {
    // Windows 下 SIGTERM 结束 Node 进程通常返回非 0，仅对非主动终止的意外退出报错。
    const terminatingByFixture = Boolean(server?.pid && server.exitCode === null && !server.signalCode);
    if (terminatingByFixture) {
      server.kill('SIGTERM');
      await Promise.race([exited, delay(5000, null, { ref: false })]);
      if (server.exitCode === null && !server.signalCode) {
        server.kill('SIGKILL');
        await exited;
      }
    }
    await rm(dataDir, { recursive: true, force: true });
    if (server?.pid && !terminatingByFixture) assert.equal(server.exitCode, 0, '临时服务异常退出');
  }
}
