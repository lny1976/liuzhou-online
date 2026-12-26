import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// 输入使用白名单。运行库、密钥、上传、缓存及本地历史版本均不进入快照。
// optional=true 用于上游仓库未纳入版本管理的目录（如 .agents/rules）：
// 缺失时静默跳过，保证干净克隆也能跑通 npm test，而不是直接抛错退出。
async function collect(root, dir, accept, recursive = true, optional = false) {
  const result = [];
  let stat;
  try {
    stat = await lstat(join(root, dir));
  } catch (err) {
    if (optional) return result;
    throw err;
  }
  if (!stat.isDirectory()) {
    if (optional) return result;
    throw new Error('需要本地目录 ' + dir);
  }
  for (const item of await readdir(join(root, dir), { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name === 'node_modules') continue;
    const rel = dir + '/' + item.name;
    if (rel === 'public/baked' || rel === 'server/data') continue;
    if (item.isSymbolicLink()) throw new Error('发布目录包含软链接 ' + rel);
    if (item.isFile() && accept.test(item.name)) result.push(rel);
    if (recursive && item.isDirectory()) result.push(...(await collect(root, rel, accept)));
  }
  return result;
}

export async function runtimeFiles(root) {
  return [
    'package.json',
    'package-lock.json',
    'index.html',
    'server.mjs',
    ...(await collect(root, 'server', /\.mjs$/, false)),
    ...(await collect(root, 'src', /\.(?:js|mjs|css|html|json|glsl)$/)),
    ...(await collect(root, 'public', /\.(?:json|mp3|mp4|wav|ogg|webp|png|jpe?g|svg|ico|glb|gltf|bin|woff2?)$/i)),
  ].sort();
}

export async function releaseFiles(root) {
  return [
    ...(await runtimeFiles(root)),
    ...(await collect(root, 'scripts', /\.mjs$/)),
    ...(await collect(root, 'deploy', /^(?:Caddyfile(?:\.maintenance)?|[\w-]+\.(?:sh|service|html|mjs))$/, false)),
    ...(await collect(root, '.agents/rules', /\.md$/, false, true)),
    'docs/UI_DESIGN_SPEC.md',
  ].sort();
}

export async function inputDigest(root, files) {
  const digest = createHash('sha256');
  for (const rel of files) {
    const abs = join(root, rel);
    if (!(await lstat(abs)).isFile()) throw new Error('发布输入必须是普通文件 ' + rel);
    const fileHash = createHash('sha256')
      .update(await readFile(abs))
      .digest('hex');
    digest.update(rel + '\0' + fileHash + '\n');
  }
  return digest.digest('hex');
}

export async function runtimeDigest(root) {
  return inputDigest(root, [...(await runtimeFiles(root)), 'scripts/build-prod.mjs', 'scripts/lib/releaseFiles.mjs']);
}
