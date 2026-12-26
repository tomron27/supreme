import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/release.mjs', import.meta.url));
function fixture(run, {note=true, lockVersion='2.5.6', changelogVersion='2.5.6'}={}) {
  const dir = mkdtempSync(join(tmpdir(), 'supreme-release-test-'));
  const file = name => join(dir, name);
  writeFileSync(file('package.json'), JSON.stringify({version:'2.5.6'}));
  writeFileSync(file('package-lock.json'), JSON.stringify({version:lockVersion,packages:{'':{version:lockVersion}}}));
  writeFileSync(file('CHANGELOG.md'), `# Changelog\n\n## [Unreleased]\n\n${note?'### Added\n\n- Example feature.\n\n':''}## [${changelogVersion}] - 2026-12-20\n\n### Added\n\n- Prior work.\n`);
  const cmd = (...args) => spawnSync(process.execPath, [script,...args], {cwd:dir,encoding:'utf8'});
  const read = name => readFileSync(file(name),'utf8');
  try { run(cmd, read); }
  finally { rmSync(dir, {recursive:true,force:true}); }
}

test('major, minor and patch bumps promote notes and update both lockfile versions', () => {
  for (const [kind,version] of [['major','3.0.0'],['minor','2.6.0'],['patch','2.5.7']]) fixture((cmd,read)=>{
    assert.equal(cmd('check').status,0);
    const result=cmd(kind);
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(read('package.json')).version,version);
    const lock=JSON.parse(read('package-lock.json'));
    assert.equal(lock.version,version);
    assert.equal(lock.packages[''].version,version);
    assert.ok(read('CHANGELOG.md').includes(`## [Unreleased]\n\n## [${version}] - `));
    assert.ok(read('CHANGELOG.md').indexOf('Example feature.')<read('CHANGELOG.md').indexOf('[2.5.6]'));
    assert.equal(cmd('check').status,0);
    const repeat=cmd(kind);
    assert.equal(repeat.status,1);
    assert.match(repeat.stderr,/at least one release note/);
    assert.equal(JSON.parse(read('package.json')).version,version);
  });
});

test('release guard rejects mismatched package metadata or changelog before writing', () => {
  for (const [options, pattern] of [[{lockVersion:'2.5.5'},/lockfile versions do not match/],[{changelogVersion:'2.5.5'},/newest changelog version/]]) fixture((cmd,read)=>{
    const before=read('CHANGELOG.md');
    assert.match(cmd('check').stderr,pattern);
    assert.equal(cmd('patch').status,1);
    assert.equal(read('CHANGELOG.md'),before);
    assert.equal(JSON.parse(read('package.json')).version,'2.5.6');
  },options);
});
