// 打通用安装包：一份 zip 给所有环境用，平台地址先写成占位，由平台前端在用户点下载时换成当前页面的来源。
//
//   pnpm pack:zip [--out <目录>]      默认 release/
//
// 产出两个文件：
// - browser-extension.zip   插件文件直接放在根上，不套文件夹；同一份源码和依赖每次打出的字节一样
// - browser-extension.json  版本、来源提交、zip 的 sha256、占位地址，以及哪些脚本里有占位要换
//
// 有未提交改动时不打包：否则记下的提交和包里的内容对不上。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

/** .invalid 是保留域名，永远解析不到：万一没换成功，插件连不上任何真实地址。 */
const PLACEHOLDER = 'https://platform-origin.invalid';
/** 必须随包带上的第三方许可。 */
const LICENSES = ['third_party/playwright/LICENSE', 'third_party/playwright/NOTICE'];
/** zip 里统一的修改时间，不让打包时刻影响字节。 */
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
if (outArg >= 0 && !process.argv[outArg + 1]) throw new Error('--out 后面要写目录');
const outDir = path.resolve(outArg >= 0 ? process.argv[outArg + 1] : path.join(root, 'release'));

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('有未提交的改动，先提交再打包');

const dist = mkdtempSync(path.join(tmpdir(), 'browser-extension-pack-'));
try {
  execFileSync(process.execPath, ['scripts/build.mjs', '--platform-origin', PLACEHOLDER, '--out', dist], { cwd: root, stdio: 'inherit' });

  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dist, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  for (const name of LICENSES) if (!files.includes(name)) throw new Error(`包里缺第三方许可：${name}`);

  const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  if (JSON.stringify(manifest.host_permissions) !== JSON.stringify([`${PLACEHOLDER}/*`])) {
    throw new Error('manifest 的主机权限不是占位地址，平台前端换不了');
  }

  const zip = new JSZip();
  const originFiles = [];
  for (const name of files) {
    const data = readFileSync(path.join(dist, name));
    // 占位在脚本里必须是一个完整的字符串字面量，平台前端按带引号的整体替换。
    const text = data.toString('latin1');
    const all = text.split(PLACEHOLDER).length - 1;
    if (all > 0 && name !== 'manifest.json') {
      if (all !== 1 || !text.includes(JSON.stringify(PLACEHOLDER))) throw new Error(`${name} 里的占位地址不是单个字符串字面量`);
      originFiles.push(name);
    }
    zip.file(name, data, { date: FIXED_DATE, createFolders: false });
  }
  if (originFiles.length === 0) throw new Error('脚本里没有找到占位地址');

  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'DOS' });
  const info = {
    version: manifest.version,
    commit: git('rev-parse', 'HEAD'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    platformOrigin: PLACEHOLDER,
    originFiles,
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'browser-extension.zip'), bytes);
  writeFileSync(path.join(outDir, 'browser-extension.json'), `${JSON.stringify(info, null, 2)}\n`);
  console.log(`packed ${files.length} files, ${bytes.length} bytes`);
  console.log(JSON.stringify(info, null, 2));
} finally {
  rmSync(dist, { recursive: true, force: true });
}
