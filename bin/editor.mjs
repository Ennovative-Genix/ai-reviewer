/**
 * VS Code has no command-line switch for "open as preview", so the report gets a fixed name
 * and an editor association for it. Also opens files in VS Code.
 *
 *   node editor.mjs on|off
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPORT_NAME = 'ai-review-report.md';
const SETTING = 'workbench.editorAssociations';
const PATTERN = `**/${REPORT_NAME}`;
const VIEW = 'vscode.markdown.preview.editor';

/** Existing paths made of `dir`, each entry of it matching `pattern`, and `rest`. Newest first. */
function newest(dir, pattern, ...rest) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(dir, name, ...rest))
    .flatMap((file) => {
      const stat = statSync(file, { throwIfNoEntry: false });
      return stat ? [{ file, time: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.time - a.time)
    .map(({ file }) => file);
}

/**
 * Runs `code` with `args`, and says whether it worked. On WSL and SSH, a terminal outside VS Code
 * has no `code` command, and one that outlived its window (a reload, tmux) points at a closed
 * connection. Then the server's own command is tried with each open window, newest first.
 */
export function openInVsCode(args) {
  const run = (command, env = process.env) =>
    spawnSync(command, args, { env, stdio: 'ignore', timeout: 10_000 }).status === 0;
  if (run('code')) return true;

  const server = path.join(homedir(), '.vscode-server');
  const remote = ['bin', 'remote-cli', 'code'];
  const [cli] = [
    ...newest(path.join(server, 'cli/servers'), /./, 'server', ...remote),
    ...newest(path.join(server, 'bin'), /./, ...remote),
  ];
  if (!cli) return false;
  const runtime = process.env.XDG_RUNTIME_DIR || tmpdir();
  return newest(runtime, /^vscode-ipc-.*\.sock$/).some((socket) =>
    run(cli, { ...process.env, VSCODE_IPC_HOOK_CLI: socket }),
  );
}

/** Settings of the VS Code installations on this machine: remote (WSL, SSH) and desktop. */
function settingsFiles() {
  const home = homedir();
  const server = path.join(home, '.vscode-server/data');
  const config =
    process.platform === 'darwin'
      ? path.join(home, 'Library/Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const desktop = path.join(config, 'Code/User');
  return [
    ...(existsSync(server) ? [path.join(server, 'Machine/settings.json')] : []),
    ...(existsSync(desktop) ? [path.join(desktop, 'settings.json')] : []),
  ];
}

function setPreview(file, enable) {
  let settings;
  try {
    settings = JSON.parse((existsSync(file) && readFileSync(file, 'utf8').trim()) || '{}');
  } catch {
    // Rewriting a file with comments would lose them, so leave it to the developer.
    if (enable) console.log(`To open reports as a preview, add to ${file}:\n  "${SETTING}": { "${PATTERN}": "${VIEW}" }`);
    return;
  }
  const associations = { ...settings[SETTING] };
  if (enable === (associations[PATTERN] === VIEW)) return;
  if (enable) associations[PATTERN] = VIEW;
  else delete associations[PATTERN];
  if (Object.keys(associations).length) settings[SETTING] = associations;
  else delete settings[SETTING];
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 4)}\n`);
  console.log(`Report preview ${enable ? 'enabled' : 'removed'} in ${file}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of settingsFiles()) setPreview(file, process.argv[2] !== 'off');
}
