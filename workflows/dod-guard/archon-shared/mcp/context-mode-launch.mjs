// Starts the newest installed context-mode MCP server, so a plugin update needs no edit here.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const agent = process.argv[2] ?? 'claude-code';
if (agent !== 'claude-code' && agent !== 'codex') throw new Error(`Unsupported Context Mode agent: ${agent}`);
const home = agent === 'codex' ? (process.env.CODEX_HOME ?? join(homedir(), '.codex')) : join(homedir(), '.claude');
const root = agent === 'codex' && process.env.ARCHON_CONTEXT_MODE_ROOT
  ? process.env.ARCHON_CONTEXT_MODE_ROOT
  : join(home, 'plugins', 'cache', 'context-mode', 'context-mode');
const newest = readdirSync(root)
  .filter((name) => /^\d+\.\d+\.\d+/.test(name))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .pop();
if (!newest) throw new Error(`context-mode is not installed under ${root}`);

const child = spawn(process.execPath, [join(root, newest, 'server.mjs'), '--agent', agent], {
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
