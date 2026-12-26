// 用隔离库验证健康检查、WAL 在线备份、上传恢复、券码和未结算资产。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { preparePackage, prepareSwitch, selectRelease, activeRelease } from '../deploy/release-package.mjs';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { checkStaticEncoding } from './lib/checkStaticEncoding.mjs';
import { checkHealth } from '../deploy/check-health.mjs';
import { createSqliteStore } from '../server/SqliteStore.mjs';
import { probeDatabase } from '../server/DatabaseHealth.mjs';
import { STARTING_COINS } from '../src/game/EconomyCatalog.js';
import { root, withLocalServer } from './lib/localFixture.mjs';

const dir = mkdtempSync(join(tmpdir(), "liuzhou restore ' "));
const dataDir = join(dir, 'live');
const backupDir = join(dir, 'archive');
const restoredDir = join(dir, 'restored');
let passed = 0;
function check(name, result, expected = true) {
  assert.deepEqual(result, expected, name);
  console.log('[通过]', name);
  passed++;
}
function backup(file, seconds = 15) {
  return spawnSync('bash', ['deploy/backup-db.sh'], {
    env: { PATH: process.env.PATH, DB_PATH: file, BACKUP_DIR: backupDir, BACKUP_TIMEOUT_SECONDS: String(seconds) },
    cwd: root,
    timeout: 25000,
    encoding: 'utf8',
  });
}
// deploy/backup-db.sh 依赖 sqlite3 CLI（Ubuntu 服务器标准组件）。
// 本机没有该命令时跳过备份用例，而不是把"缺少外部工具"判成产品缺陷。
function hasSqlite3Cli() {
  const probe = spawnSync('sqlite3', ['-version'], { encoding: 'utf8' });
  return !probe.error && probe.status === 0;
}
function resident(store, name) {
  return store.registerUserAtomic({
    username: name,
    usernameKey: name,
    skipInviteCheck: true,
    passwordSalt: 'sample',
    passwordHash: 'sample',
    referralCodeGenerator: () => name.toUpperCase(),
  }).user.id;
}
function verifyProxyConfig() {
  const conf = readFileSync(join(root, 'deploy/Caddyfile.maintenance'), 'utf8');
  // file_server 默认返回 200。维护时首页、后台和静态入口也要明确返回 503。
  const handlers = new Map(
    [...conf.matchAll(/^\s*handle(?:\s+@(\w+))?\s*\{([\s\S]*?)^\s*\}/gm)].map((m) => [m[1] || 'page', m[2]])
  );
  const page = handlers.get('page') || '';
  check(
    '维护页返回 503 且禁止缓存，接口和 WebSocket 也返回 503',
    /rewrite\s+\*\s+\/maintenance\.html/.test(page) &&
      /file_server\s*\{\s*status\s+503\b/.test(page) &&
      ['api', 'ws'].every((key) => /respond [^\n]+ 503\b/.test(handlers.get(key) || '')) &&
      ['page', 'api', 'ws'].every((key) => /Cache-Control\s+"no-store/.test(handlers.get(key) || ''))
  );
  if (!process.env.CADDY_PATH) return;
  for (const name of ['Caddyfile', 'Caddyfile.maintenance']) {
    execFileSync(process.env.CADDY_PATH, ['validate', '--adapter', 'caddyfile', '--config', join(root, 'deploy', name)], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir },
      stdio: 'pipe',
      timeout: 15000,
    });
    console.log('Caddy 校验通过', name);
  }
}

function verifyBackup() {
  mkdirSync(backupDir);
  check('数据库缺失会报警并退出', backup(join(dir, 'missing.db')).status, 1);
  if (!hasSqlite3Cli()) {
    console.log('[跳过] 独占锁超时与在线备份用例：本机缺少 sqlite3 CLI（部署机 Ubuntu 标准组件自带）');
    return;
  }
  const lockFile = join(dir, 'busy.db');
  const lock = new DatabaseSync(lockFile);
  try {
    lock.exec('CREATE TABLE test (id INTEGER); BEGIN EXCLUSIVE');
    const blocked = backup(lockFile, 1);
    check(
      '独占锁超时触发非零退出，未留下不完整文件',
      blocked.status === 1 && /ETIMEDOUT|timed out/.test(blocked.stderr) && !readdirSync(backupDir).length
    );
  } finally {
    lock.close();
  }
  let store = createSqliteStore({ dataDir });
  let a, b, code;
  try {
    const file = store.dbPath;
    const inspect = new DatabaseSync(file);
    try {
      inspect.exec("INSERT INTO meta (key,value) VALUES ('health_probe','preserve')");
      check('健康探针验证 WAL 读写', store.getHealth(), { readable: true, writable: true, journalMode: 'wal' });
      check(
        '写入被回滚，原有键值不变',
        inspect.prepare("SELECT value FROM meta WHERE key='health_probe'").get().value,
        'preserve'
      );
      inspect.exec('PRAGMA query_only=ON');
      check('只读连接不能报为可写', probeDatabase(inspect), { readable: true, writable: false, journalMode: 'wal' });
    } finally {
      inspect.close();
    }
    check('已关闭的连接不能报为可读', probeDatabase(inspect).readable, false);
    a = resident(store, 'restoreone');
    b = resident(store, 'restoretwo');
    const shop = store.createO2OMerchant({ id: 'onshore', name: '河边小店' }).merchant;
    const cp = store.createO2OCoupon({ merchantId: shop.id, title: '到店券', coinCost: 50 }).coupon;
    const claim = store.claimO2OCoupon(cp.id, a, Date.now(), 'backup-order');
    assert.ok(claim.ok);
    code = claim.claim.code;
    assert.ok(store.redeemO2OCoupon(code, '测试店员').ok);
    assert.ok(store.openBarDiceRound({ id: 'pending', tableId: 'test-table', wager: 100, userIds: [a, b] }).ok);
    mkdirSync(join(dataDir, 'uploads'), { recursive: true });
    writeFileSync(join(dataDir, 'uploads', 'sample.bin'), '门店测试资源');
    const snapshot = backup(file);
    assert.equal(snapshot.status, 0, snapshot.stderr);
    check('原库保持联机，含 WAL 的快照完整且未改变资产', store.getPlayerSave(a).progress.coins, STARTING_COINS - 150);
  } finally {
    store.close();
  }
  const files = readdirSync(backupDir);
  const dbName = files.find((f) => f.endsWith('.db.gz'));
  const uploadName = dbName?.replace('.db.gz', '.uploads.tar.gz');
  check(
    '数据库和上传文件配对，均只有所属用户可读写',
    files.length === 2 &&
      files.includes(uploadName) &&
      files.every((f) => (statSync(join(backupDir, f)).mode & 0o077) === 0)
  );
  mkdirSync(restoredDir);
  const restoredFile = join(restoredDir, 'liuzhou.db');
  writeFileSync(restoredFile, gunzipSync(readFileSync(join(backupDir, dbName))));
  execFileSync('tar', ['-xzf', join(backupDir, uploadName), '-C', restoredDir]);
  check('原始上传文件恢复', readFileSync(join(restoredDir, 'uploads', 'sample.bin'), 'utf8'), '门店测试资源');
  const raw = new DatabaseSync(restoredFile, { readOnly: true });
  try {
    check('恢复库 integrity_check 通过', raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    raw.close();
  }
  store = createSqliteStore({ dataDir: restoredDir });
  try {
    check(
      '恢复后仍能查到已核销券和领券成本',
      [store.lookupCouponClaim(code)?.status, store.lookupCouponClaim(code)?.coinCost],
      ['redeemed', 50]
    );
    check('恢复后重复核销被拒绝', store.redeemO2OCoupon(code, '测试店员').status, 409);
    check('含未结算局的恢复库只退款一次', [store.recoverBarDiceRounds(), store.recoverBarDiceRounds()], [1, 0]);
    check(
      '退款保留正常的领券扣款',
      [store.getPlayerSave(a).progress.coins, store.getPlayerSave(b).progress.coins],
      [STARTING_COINS - 50, STARTING_COINS]
    );
    const stats = store.getO2OAnalyticsSummary(7).byMerchant.find((m) => m.targetId === 'onshore');
    check('恢复库从流水重建领券和核销统计', [stats.couponClaims, stats.couponRedemptions], [1, 1]);
  } finally {
    store.close();
  }
}
async function verifySwitch() {
  const app = join(dir, 'switch');
  const list = [
    'index.html',
    'dist/index.html',
    'package.json',
    'package-lock.json',
    'server.mjs',
    'dist/build-meta.json',
    'public/video/intro.mp4',
  ];
  const version1 = 'v20261214-00000001',
    version2 = 'v20261214-00000002';
  const name1 = version1 + '-first001',
    name2 = version2 + '-second02';
  const releaseDir = (name) => join(app, 'releases', name);
  function put(path, content) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  function get(path) {
    return readFileSync(join(app, 'current', path), 'utf8');
  }
  put(join(app, 'dist/assets/legacy.js'), 'legacy');
  put(join(app, 'public/video/intro.mp4'), 'sample video');
  put(join(app, 'server/data/liuzhou.db'), 'sentinel data');
  mkdirSync(join(app, 'releases'), { recursive: true });
  for (const [version, name, asset] of [
    [version1, name1, 'a'],
    [version2, name2, 'b'],
  ]) {
    const source = join(dir, 'input-' + asset);
    const files = [...list, 'dist/assets/' + asset + '.js', 'dist/admin/assets/' + asset + '.js'];
    for (const file of files) {
      const value = file.endsWith('.mp4')
        ? 'sample video'
        : file === 'dist/build-meta.json'
          ? JSON.stringify({ buildVersion: version, sourceHash: asset.repeat(64) })
          : version;
      put(join(source, file), value);
    }
    await preparePackage(source, releaseDir(name), files, version);
    rmSync(join(releaseDir(name), 'public/video/intro.mp4'));
  }
  check('旧版目录可以无覆盖迁入', await prepareSwitch(app, name1), '');
  await selectRelease(app, name1, '');
  check(
    '首次切换保留原版静态文件并校验视频',
    [get('dist/assets/legacy.js'), get('public/video/intro.mp4')],
    ['legacy', 'sample video']
  );
  await selectRelease(app, '', name1);
  check('首次部署可以撤回到旧目录', await activeRelease(app), '');
  await selectRelease(app, name1, '');
  check('切换前记录当前版本', await prepareSwitch(app, name2), name1);
  const manifestPath = join(releaseDir(name2), 'release-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const tampered = structuredClone(manifest);
  delete tampered.files['dist/build-meta.json'];
  put(manifestPath, JSON.stringify(tampered));
  await assert.rejects(selectRelease(app, name2, name1), /缺少核心文件/);
  check('清单遗漏构建记录时拒绝切换', await activeRelease(app), name1);
  put(manifestPath, JSON.stringify(manifest));
  const bad = join(releaseDir(name2), 'server.mjs');
  put(bad, 'changed');
  await assert.rejects(selectRelease(app, name2, name1), /文件内容/);
  check('发布包被改动时拒绝切换，旧服务未变', await activeRelease(app), name1);
  put(bad, version2);
  await selectRelease(app, name2, name1);
  check(
    '服务端、前端和管理端共同切换',
    [get('server.mjs'), get('dist/index.html'), get('dist/admin/assets/b.js')],
    [version2, version2, version2]
  );
  check(
    '旧页面的哈希资源可用，未递归复制更早版本',
    get('dist/assets/a.js') === version1 && !existsSync(join(app, 'current/dist/assets/legacy.js'))
  );
  await assert.rejects(selectRelease(app, name1, name1), /当前版本/);
  check('过期回滚指令不能覆盖新版本', await activeRelease(app), name2);
  await selectRelease(app, name1, name2);
  check(
    '回切后服务和持久库各自保持正确',
    [get('server.mjs'), readFileSync(join(app, 'server/data/liuzhou.db'), 'utf8')],
    [version1, 'sentinel data']
  );
}

try {
  verifyProxyConfig();
  verifyBackup();
  await verifySwitch();
  await withLocalServer(async ({ url, health, buildVersion, api, invite, credential }) => {
    await checkStaticEncoding({ url, root, dir, check });
    const result = await health();
    check('健康接口不泄露数据库路径', !('dbPath' in result.db));
    for (const [name, change] of [
      ['旧版本', { buildVersion: 'stale' }],
      ['不可写', { db: { ...result.db, writable: false } }],
      ['异常连接数', { onlineCount: 10, connectedSockets: 1 }],
      ['缺少健康指标', { dirtySavesPending: undefined }],
    ]) {
      assert.throws(() => checkHealth({ ...result, ...change }, buildVersion));
      check('发布检查拒绝' + name, true);
    }
    const username = 'local_smoke';
    const registered = await api('/api/auth/register', null, { username, password: credential, inviteCode: invite });
    assert.ok(registered.token);
    const me = await api('/api/auth/me', registered);
    const saved = await api('/api/profile/save', registered, {
      baseRevision: me.saveRevision,
      profile: { ...me.profile, coins: STARTING_COINS + 90 },
    });
    assert.ok(saved.ok && (await api('/api/auth/logout', registered, {})).ok);
    check('退出后旧会话不可读档', (await api('/api/auth/me', registered)).status, 401);
    const logged = await api('/api/auth/login', null, { username, password: credential });
    const after = await api('/api/auth/me', logged);
    check(
      '合成用户保存并重登，账号、版本和余额读回一致',
      [after.user.id, after.saveRevision, after.profile.coins],
      [me.user.id, saved.saveRevision, STARTING_COINS + 90]
    );
    assert.ok((await api('/api/auth/logout', logged, {})).ok);
  });
  console.log('Recovery checks: ' + passed + '/' + passed + ' passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
