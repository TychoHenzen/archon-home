import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('uses the newest plugin in the selected assistant cache', () => {
  const home = mkdtempSync(join(tmpdir(), 'archon-context-mode-'));
  try {
    const codexHome = join(home, 'codex');
    for (const [cache, version] of [[codexHome, '2.2.9'], [codexHome, '2.2.20'], [join(home, '.claude'), '2.2.5']]) {
      const directory = join(cache, 'plugins', 'cache', 'context-mode', 'context-mode', version);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'server.mjs'), `console.log('${version}', ...process.argv.slice(2));`);
    }

    const launcher = fileURLToPath(new URL('./context-mode-launch.mjs', import.meta.url));
    const launch = (...args) => spawnSync(process.execPath, [launcher, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome },
      encoding: 'utf8',
    });
    const codex = launch('codex');
    assert.equal(codex.status, 0, codex.stderr);
    assert.equal(codex.stdout.trim(), '2.2.20 --agent codex');

    const claude = launch();
    assert.equal(claude.status, 0, claude.stderr);
    assert.equal(claude.stdout.trim(), '2.2.5 --agent claude-code');

    const unsupported = launch('unsupported');
    assert.notEqual(unsupported.status, 0);
    assert.match(unsupported.stderr, /Unsupported Context Mode agent/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
