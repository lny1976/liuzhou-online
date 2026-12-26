// npm test / npm run verify:release。只构造本地快照，不调用部署或其他外部业务。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, readFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputDigest, releaseFiles, runtimeDigest } from './lib/releaseFiles.mjs';
import { preparePackage } from '../deploy/release-package.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const exportAt = args.indexOf('--stage');
if (exportAt !== -1)
  assert.ok(args[exportAt + 1] && !args[exportAt + 1].startsWith('-'), '--stage 后需要一个不存在的目标目录');
const stage = exportAt === -1 ? null : resolve(args[exportAt + 1]);
const flags = args.filter((_, index) => exportAt === -1 || index !== exportAt + 1);
assert.ok(
  flags.every((flag) => ['--stage', '--require-tracked', '--extended'].includes(flag)) &&
    flags.length === new Set(flags).size,
  '仅支持 --stage 目录、--require-tracked 和 --extended，每个选项最多一次'
);
const extended = flags.includes('--extended');
const artifacts = process.env.VERIFY_ARTIFACTS
  ? resolve(process.env.VERIFY_ARTIFACTS)
  : await mkdtemp(join(tmpdir(), 'liuzhou-verification-'));
await mkdir(artifacts, { recursive: true, mode: 0o700 });
const work = await mkdtemp(join(tmpdir(), 'liuzhou-candidate-'));
const candidate = join(work, 'app');
const summary = { passed: false, node: process.version, extended, checks: [] };
const report = () => writeFile(join(artifacts, 'release.json'), JSON.stringify(summary, null, 2) + '\n');
const log = (msg) => console.log(new Date().toISOString().slice(11, 19), 'UTC', msg);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const forwarded = [
  'HOME',
  'USER',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PATH',
  'LANG',
  'LC_ALL',
  'SystemRoot',
  'CHROME_PATH',
  'CADDY_PATH',
  'PLAYWRIGHT_BROWSERS_PATH',
  'npm_config_cache',
  'ASSET_CDN_BASE',
  'MEDIA_CDN_BASE',
  'USE_COS_CDN',
  'COS_CDN_BASE',
];
const env = Object.fromEntries(forwarded.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
async function step(label, command, params) {
  log('开始 ' + label);
  const folder = label.replaceAll(':', '-');
  const detail = join(artifacts, folder);
  const data = join(work, 'data', folder);
  await mkdir(detail, { recursive: true });
  await mkdir(data, { recursive: true });
  const path = join(detail, 'result.log');
  const stream = createWriteStream(path, { mode: 0o600 });
  const t0 = performance.now();
  let tail = '';
  const child = spawn(command, params, {
    cwd: candidate,
    env: { ...env, TZ: 'Asia/Shanghai', DATA_DIR: data, VERIFY_ARTIFACTS: detail },
    // Windows 上 Node 18.20.2+/20.12.2+/22 起禁止直接 spawn .cmd 批处理（npm.cmd），
    // 必须显式走 shell，否则抛 spawn EINVAL。
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = (b) => {
    stream.write(b);
    tail = (tail + b.toString('utf8')).slice(-12288);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const code = await new Promise((done, reject) => child.once('close', done).once('error', reject));
  await new Promise((done) => stream.end(done));
  const seconds = +(0.001 * (performance.now() - t0)).toFixed(1);
  summary.checks.push({ label, code, seconds, log: path });
  await report();
  log((code === 0 ? '通过 ' : '失败 ') + label + ' (' + seconds + ' s)');
  if (code !== 0)
    console.error(
      tail
        .split('\n')
        .filter(Boolean)
        .slice(-12)
        .map((l) => l.slice(0, 200))
        .join('\n')
    );
  return code === 0;
}

function gitInventory(files) {
  const git = (...options) =>
    execFileSync('git', options, { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0')
      .filter(Boolean);
  try {
    const tracked = new Set(git('ls-files', '-z'));
    const deleted = git('ls-files', '--deleted', '-z').filter((f) => /^(src|public|server|scripts|deploy)\//.test(f));
    return { untracked: files.filter((f) => !tracked.has(f)), deleted };
  } catch {
    return null;
  }
}
async function build() {
  const files = await releaseFiles(source);
  summary.inputs = files.length;
  summary.sourceDigest = await inputDigest(source, files);
  summary.git = gitInventory(files);
  if (summary.git) {
    log(
      files.length +
        ' 份输入，含 ' +
        summary.git.untracked.length +
        ' 份未跟踪文件，另有 ' +
        summary.git.deleted.length +
        ' 份工作区删除，详见 release.json'
    );
  } else log('无 Git 索引，使用目录快照');
  if (args.includes('--require-tracked'))
    assert.ok(summary.git && !summary.git.untracked.length, '待发布输入尚未全部纳入 Git');
  for (const rel of files) {
    const dest = join(candidate, rel);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(source, rel), dest, constants.COPYFILE_EXCL);
  }
  assert.equal(await inputDigest(candidate, files), summary.sourceDigest, '复制过程中源文件已变化');
  const pkg = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'));
  const suites = Object.keys(pkg.scripts).filter((k) => k.startsWith('verify:') && k !== 'verify:release');
  for (const key of [
    'style',
    'collision',
    'parity',
    'multiplayer',
    'admin',
    'moderation',
    'roads',
    'world',
    'sop',
    'wallet',
    'club',
    'tables',
    'arcade',
    'fishing',
    'o2o',
    'map',
    'rendering',
    'recovery',
    'performance',
    'life',
    'endurance',
  ]) {
    assert.ok(suites.includes('verify:' + key), '缺少验证命令 ' + key);
  }
  const scripts = files.filter((f) => f.startsWith('deploy/') && f.endsWith('.sh'));
  for (const file of scripts) execFileSync('bash', ['-n', file], { cwd: candidate });
  assert.ok(await step('install', npm, ['ci', '--prefer-offline', '--no-audit', '--no-fund']), '干净安装失败');
  assert.ok(await step('build', npm, ['run', 'build']), '构建失败');
  const dist = async () =>
    (await readdir(join(candidate, 'dist'), { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => 'dist/' + join(f.parentPath, f.name).slice(join(candidate, 'dist').length + 1))
      .sort();
  const output = await dist();
  const meta = JSON.parse(await readFile(join(candidate, 'dist/build-meta.json'), 'utf8'));
  summary.buildVersion = meta.buildVersion;
  summary.runtimeDigest = meta.sourceHash;
  assert.match(meta.sourceHash, /^[0-9a-f]{64}$/);
  assert.equal(meta.sourceHash, await runtimeDigest(candidate), '源文件指纹与构建记录不一致');
  summary.outputDigest = await inputDigest(candidate, output);
  log('本轮构建 ' + meta.buildVersion);
  // 独占浏览器/GPU。性能、逻辑和持续负载按顺序执行，失败时保留其余验证结果。
  const ordered = [
    'verify:performance',
    ...suites.filter((k) => !['verify:performance', 'verify:endurance'].includes(k)),
    'verify:endurance',
  ];
  for (const key of ordered) {
    const params = ['run', key];
    if (key === 'verify:endurance' && !extended) params.push('--', '--seconds=60');
    if (key === 'verify:admin') params.push('--', '--screenshots-dir', join(artifacts, 'verify-admin'));
    await step(key, npm, params);
  }
  // 用线上完全相同的依赖集合再次启动。防止应用误用只在构建机上存在的依赖。
  if (await step('install-production', npm, ['ci', '--omit=dev', '--prefer-offline', '--no-audit', '--no-fund'])) {
    await step('smoke-production', process.execPath, ['scripts/verify-recovery.mjs']);
  }
  const failures = summary.checks.filter((row) => row.code !== 0);
  assert.equal(failures.length, 0, '检查失败 ' + failures.map((f) => f.label).join(', '));
  assert.equal(await inputDigest(candidate, await releaseFiles(candidate)), summary.sourceDigest, '验证中输入已改变');
  assert.equal(await inputDigest(candidate, await dist()), summary.outputDigest, '验证中构建产物已改变');
  assert.equal(
    await inputDigest(source, await releaseFiles(source)),
    summary.sourceDigest,
    '运行期间工程有变更，需要复测新快照'
  );
  const dest = stage || join(work, 'package');
  const publish = [...files.filter((f) => !f.startsWith('.') && !f.startsWith('docs/')), ...output];
  await preparePackage(candidate, dest, publish, meta.buildVersion);
  summary.packageFiles = publish.length;
  summary.passed = true;
  log('通过 ' + ordered.length + '/' + ordered.length + ' 组验证，已校验 ' + publish.length + ' 个发布文件');
}
console.log('检查记录', artifacts);
try {
  await build();
} catch (err) {
  console.error(err.message);
  summary.error = err.message;
  process.exitCode = 1;
} finally {
  await report();
  await rm(work, { recursive: true, force: true });
}
