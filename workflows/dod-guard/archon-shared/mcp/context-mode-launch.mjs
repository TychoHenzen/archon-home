// Starts the newest installed context-mode MCP server, so a plugin update needs no edit here.
// Archon's mcp: files cannot use the ${CLAUDE_PLUGIN_ROOT} placeholder, so this finds the plugin itself.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const root = join(homedir(), '.claude', 'plugins', 'cache', 'context-mode', 'context-mode');
const newest = readdirSync(root)
  .filter((name) => /^\d+\.\d+\.\d+/.test(name))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .pop();
if (!newest) throw new Error(`context-mode is not installed under ${root}`);

const child = spawn(process.execPath, [join(root, newest, 'server.mjs'), '--agent', 'claude-code'], {
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
