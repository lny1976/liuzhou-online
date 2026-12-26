// 只操作静态发布包，运行库、上传和配置均保持在发布目录之外。
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const manifestName = 'release-manifest.json';
const hash = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const versionPattern = /^v\d{8}-[0-9a-f]{8}$/;
const validRelease = (name) => typeof name === 'string' && /^v\d{8}-[a-f0-9]{8}-[A-Za-z0-9]{6,20}$/.test(name);
const exists = async (file) =>
  lstat(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
function validatePath(file) {
  assert.ok(
    typeof file === 'string' &&
      file.length &&
      !/[\x00-\x1f\x7f]/.test(file) &&
      !file.includes('\\') &&
      !file.startsWith('/') &&
      !file.split('/').some((p) => !p || p.startsWith('.')),
    '发布相对路径无效'
  );
  assert.ok(!file.startsWith('server/data/') && !file.split('/').includes('node_modules'), '禁止发布运行数据');
  assert.match(
    file,
    /^(?:(?:src|public|dist|deploy|server|scripts)\/|(?:index\.html|server\.mjs|package(?:-lock)?\.json)$)/,
    '文件超出发布范围'
  );
}
async function readManifest(dir) {
  assert.ok(
    (await lstat(dir)).isDirectory() && (await lstat(join(dir, manifestName))).isFile(),
    '需要本地版本目录和清单'
  );
  const manifest = JSON.parse(await readFile(join(dir, manifestName), 'utf8'));
  assert.match(manifest.buildVersion, versionPattern);
  for (const key of ['dist/index.html', 'dist/build-meta.json', 'server.mjs', 'package.json', 'package-lock.json'])
    assert.ok(manifest.files[key], '缺少核心文件 ' + key);
  const dirs = new Set();
  for (const [rel, digest] of Object.entries(manifest.files)) {
    validatePath(rel);
    assert.match(digest, /^[0-9a-f]{64}$/, '缺少文件指纹 ' + rel);
    let parent = dirname(rel);
    while (parent !== '.' && !dirs.has(parent)) {
      dirs.add(parent);
      // rsync 有意忽略 MP4。首次准备时目录可能不存在，禁止目录重定向。
      const stat = await exists(join(dir, parent));
      assert.ok(!stat || stat.isDirectory(), parent + ' 不是本地目录');
      parent = dirname(parent);
    }
  }
  return manifest;
}
export async function preparePackage(src, dest, files, buildVersion) {
  assert.match(buildVersion, versionPattern);
  await mkdir(dest, { recursive: false });
  const manifest = { buildVersion, files: {} };
  for (const rel of [...files].sort()) {
    validatePath(rel);
    const input = join(src, rel),
      output = join(dest, rel);
    assert.ok((await lstat(input)).isFile());
    await mkdir(dirname(output), { recursive: true });
    await copyFile(input, output, constants.COPYFILE_EXCL);
    manifest.files[rel] = await hash(input);
  }
  await writeFile(join(dest, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return verifyPackage(dest, buildVersion);
}
export async function verifyPackage(dir, version) {
  const manifest = await readManifest(dir);
  assert.equal(manifest.buildVersion, version);
  const metaFile = join(dir, 'dist/build-meta.json');
  assert.ok((await lstat(metaFile)).isFile());
  const metadata = JSON.parse(await readFile(metaFile, 'utf8'));
  assert.equal(metadata.buildVersion, version);
  assert.match(metadata.sourceHash, /^[0-9a-f]{64}$/, '缺少源文件指纹');
  for (const [rel, digest] of Object.entries(manifest.files)) {
    const file = join(dir, rel);
    assert.ok((await lstat(file)).isFile(), rel + ' 不是普通文件');
    assert.equal(await hash(file), digest, '文件内容与已验收版本不一致 ' + rel);
  }
  for (const rel of ['server/data', 'deploy/.secrets', '.env', '.git'])
    assert.ok(!(await exists(join(dir, rel))), rel + ' 不得进入发布目录');
  return manifest;
}
export async function activeRelease(root) {
  const link = join(root, 'current');
  if (!(await exists(link))) return '';
  const target = await readlink(link);
  // Windows 的 fs.symlink 会把目标规范化为绝对路径，这里统一换算成相对 root 的相对路径，
  // 保证 Windows 与 Linux 的指针校验完全一致。
  const relativeTarget = isAbsolute(target) ? relative(root, target) : target;
  const normalized = relativeTarget.split(sep).join('/');
  const name = normalized.slice('releases/'.length);
  assert.ok(normalized.startsWith('releases/') && validRelease(name), '当前链接未指向本项目版本目录');
  return name;
}
const hashedAsset = /^dist\/(?:admin\/)?assets\/[\w.-]+$/;
async function previousAssets(previous, isLegacy) {
  if (!isLegacy) return Object.keys((await readManifest(previous)).files).filter((path) => hashedAsset.test(path));
  const list = [];
  for (const rel of ['dist/assets', 'dist/admin/assets']) {
    if (!(await exists(join(previous, rel)))) continue;
    for (const file of await readdir(join(previous, rel), { withFileTypes: true })) {
      if (file.isFile() && hashedAsset.test(rel + '/' + file.name)) list.push(rel + '/' + file.name);
    }
  }
  return list;
}
// 保留上一版拥有的哈希文件，避免跨两次发布无限累积。视频留在原服务器，校验一致才允许切换。
export async function prepareSwitch(root, name) {
  assert.ok(validRelease(name));
  const dest = join(root, 'releases', name);
  const prev = await activeRelease(root);
  assert.notEqual(prev, name);
  const previous = prev ? join(root, 'releases', prev) : root;
  const manifest = await readManifest(dest);
  for (const file of Object.keys(manifest.files).filter((f) => /^public\/video\/[\w.-]+\.mp4$/.test(f))) {
    if (!(await exists(join(dest, file)))) {
      await mkdir(dirname(join(dest, file)), { recursive: true });
      await copyFile(join(previous, file), join(dest, file), constants.COPYFILE_EXCL);
    }
  }
  await verifyPackage(dest, name.slice(0, 18));
  for (const file of await previousAssets(previous, !prev)) {
    if (manifest.files[file]) continue;
    await mkdir(dirname(join(dest, file)), { recursive: true });
    const output = join(dest, file);
    const prior = join(previous, file);
    assert.ok((await lstat(prior)).isFile());
    if (!(await exists(output))) await copyFile(prior, output, constants.COPYFILE_EXCL);
    else {
      assert.ok((await lstat(output)).isFile());
      assert.equal(await hash(output), await hash(prior));
    }
  }
  return prev;
}
// 先校验文件再原子替换指针。回滚也使用相同校验，禁止覆盖第三个部署。
export async function selectRelease(root, name, expected) {
  assert.equal(await activeRelease(root), expected, '当前版本发生变化');
  const current = join(root, 'current');
  if (!name) {
    assert.ok(expected, '没有可撤回的版本');
    await unlink(current);
    return;
  }
  assert.ok(validRelease(name));
  const target = 'releases/' + name;
  await verifyPackage(join(root, target), name.slice(0, 18));
  const tmp = join(root, '.switch-' + randomUUID());
  await symlink(target, tmp);
  try {
    try {
      await rename(tmp, current);
    } catch (err) {
      if (err.code !== 'EPERM' && err.code !== 'EEXIST') throw err;
      // Windows 不允许 rename 直接覆盖已存在的符号链接。
      // 先把旧指针移到一旁，再把新指针换上，切换窗口内旧版本始终可用。
      const retired = join(root, '.retired-' + randomUUID());
      await rename(current, retired);
      try {
        await rename(tmp, current);
      } finally {
        await unlink(retired).catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });
      }
    }
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, rootArg, name, expected] = process.argv.slice(2);
  const root = resolve(rootArg);
  if (cmd === 'prepare') console.log(await prepareSwitch(root, name));
  else if (cmd === 'select') await selectRelease(root, name, expected);
  else if (cmd === 'verify') await verifyPackage(root, name);
  else throw Error('未知发布命令');
}
