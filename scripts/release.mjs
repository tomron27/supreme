import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const kinds = ['major', 'minor', 'patch'];
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const unreleased = /^## \[Unreleased\][ \t]*$/m;
const released = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})[ \t]*$/gm;
const filenames = ['package.json', 'package-lock.json', 'CHANGELOG.md'];
const [manifestPath, lockPath, changelogPath] = filenames;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const parts = value => {
  const parsed = semver.exec(value);
  if (!parsed) throw Error(`Invalid release version: ${value}`);
  return parsed.slice(1).map(BigInt);
};
const bump = (value, kind) => {
  const index = kinds.indexOf(kind);
  return parts(value).map((part, i) => i < index ? part : i === index ? part + 1n : 0n).join('.');
};
const isLater = (a, b) => {
  const previous = parts(b);
  for (const [i, part] of parts(a).entries()) {
    if (part !== previous[i]) return part > previous[i];
  }
  return false;
};
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

function main([action, base, ...extra]) {
  if ((!kinds.includes(action) && action !== 'check') || (base && action !== 'check') || extra.length) {
    throw Error('Usage: npm run release -- <major|minor|patch>, or npm run release:check -- [previous-release-ref]');
  }
  const manifest = json(manifestPath);
  const lock = json(lockPath);
  const notes = readFileSync(changelogPath, 'utf8').replace(/\r\n/g, '\n');
  const version = manifest.version;
  parts(version);
  if (lock.version !== version || lock.packages?.['']?.version !== version) throw Error('The package and lockfile versions do not match.');
  const header = unreleased.exec(notes);
  const entries = [...notes.matchAll(released)];
  if (!header || !entries.length || entries[0].index <= header.index) throw Error('The changelog needs an Unreleased section above its dated releases.');
  if (entries[0][1] !== version) throw Error(`The newest changelog version must be ${version}.`);
  for (let i = 1; i < entries.length; i++) {
    if (!isLater(entries[i - 1][1], entries[i][1])) throw Error('Changelog versions must be in descending order without duplicates.');
  }
  const body = notes.slice(header.index + header[0].length, entries[0].index).trim();
  if (action === 'check') {
    if (base) {
      if (base.startsWith('-')) throw Error('Supply a Git release tag or commit, not an option.');
      const previous = JSON.parse(execFileSync('git', ['show', `${base}:package.json`], {encoding:'utf8'})).version;
      if (!kinds.some(kind => bump(previous, kind) === version)) throw Error(`Expected one major, minor, or patch bump from ${previous}; found ${version}.`);
    }
    console.log(`Supreme ${version}: package, lockfile and changelog agree.`);
    return;
  }
  if (!/^[-*] \S/m.test(body)) throw Error('Put at least one release note under Unreleased before bumping.');
  const next = bump(version, action);
  const date = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const updated = `${notes.slice(0, header.index)}## [Unreleased]\n\n## [${next}] - ${date}\n\n${body}\n\n${notes.slice(entries[0].index)}`;
  manifest.version = lock.version = lock.packages[''].version = next;
  writeJson(manifestPath, manifest);
  writeJson(lockPath, lock);
  writeFileSync(changelogPath, updated);
  console.log(`Prepared Supreme ${next} (${action}). Review the changelog and commit all three release files.`);
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(`Release check: ${error.message}`); process.exitCode = 1; }
