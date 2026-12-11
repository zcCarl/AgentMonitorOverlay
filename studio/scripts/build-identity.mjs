import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const studio = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = dirname(studio);
const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });

/** No credentials/env files: only build inputs under studio/packages and scripts, plus workspace config. */
export function buildIdentity() {
  const hash = createHash('sha256');
  let commit = null, dirty = true;
  try {
    commit = git(['rev-parse', 'HEAD']).trim();
    dirty = !!git(['status', '--porcelain']).trim();
    const names = [...new Set(git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'studio']).split('\0'))]
      .filter(p => /^studio\/(packages\/|scripts\/|[^/]+$)/.test(p) && /\.(?:tsx?|m?js|json|css|html)$/.test(p)).sort();
    for (const path of names) {
      hash.update(path).update('\0');
      try { hash.update(readFileSync(join(repo, path))); } catch { hash.update('<deleted>'); }
      hash.update('\0');
    }
  } catch { hash.update('source-unavailable'); }
  return { commit, dirty, sourceHash: hash.digest('hex'), builtAt: new Date().toISOString() };
}

export function artifactHash(root) {
  const hash = createHash('sha256');
  const visit = dir => {
    for (const file of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      const path = join(dir, file.name);
      if (file.isDirectory()) visit(path);
      else if (file.name.endsWith('.js')) hash.update(relative(root, path).replaceAll('\\','/')).update('\0').update(readFileSync(path)).update('\0');
    }
  };
  visit(root);
  return hash.digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dist = join(studio, 'packages/host/dist');
  const info = { ...buildIdentity(), artifactHash: artifactHash(dist) };
  writeFileSync(join(dist, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
  console.log(`Host build: ${info.commit?.slice(0,12) ?? 'unknown'} / ${info.sourceHash.slice(0,12)}${info.dirty ? ' (working tree)' : ''}`);
}
