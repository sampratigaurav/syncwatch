import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const root = read('package.json');
const workspaces = ['', ...root.workspaces];
const lock = read('package-lock.json');
const [action = 'check', next] = process.argv.slice(2);
const changelogPath = 'CHANGELOG.md';
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const manifest = workspace => workspace ? workspace + '/package.json' : 'package.json';
const compare = (a, b) => {
  const xs = a.split('.').map(Number), ys = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (xs[i] !== ys[i]) return xs[i] - ys[i];
  return 0;
};
if (action === 'prepare') {
  if (!semver.test(next || '') || compare(next, root.version) <= 0) throw new Error('Choose a higher MAJOR.MINOR.PATCH version');
  const lastTag = execFileSync('git', ['tag', '--list', 'v[0-9]*', '--sort=-version:refname'], { encoding: 'utf8' }).trim().split('\n')[0];
  const range = lastTag ? lastTag + '..HEAD' : 'HEAD';
  const commits = execFileSync('git', ['log', '--first-parent', '--format=%s', range], { encoding: 'utf8' }).trim().split('\n');
  const notes = commits.filter(s => /^(feat|fix|perf|docs|refactor|security)(\(.+?\))?!?: /.test(s)).map(s => '- ' + s);
  const changelog = readFileSync(changelogPath, 'utf8');
  const date = new Date().toISOString().slice(0, 10);
  for (const workspace of workspaces) {
    const path = manifest(workspace);
    write(path, { ...read(path), version: next });
    lock.packages[workspace].version = next;
  }
  lock.version = next;
  write('package-lock.json', lock);
  writeFileSync(changelogPath, changelog.replace('# Changelog\n', '# Changelog\n\n## [' + next + '] - ' + date + '\n\n' + (notes.join('\n') || '- See GitHub release notes.') + '\n'));
} else if (action === 'check') {
  if (!semver.test(root.version) || lock.version !== root.version) throw new Error('Root/lock version mismatch');
  for (const w of workspaces) {
    if (read(manifest(w)).version !== root.version || lock.packages[w].version !== root.version) throw new Error('Version mismatch: ' + (w || 'root'));
  }
  if (!readFileSync(changelogPath, 'utf8').includes('## [' + root.version + ']')) throw new Error('Missing changelog entry');
  console.log('v' + root.version);
} else throw new Error('Usage: version.mjs check | prepare MAJOR.MINOR.PATCH');
