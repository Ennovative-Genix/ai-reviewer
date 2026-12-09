/**
 * VS Code has no command-line switch for "open as preview", so the report gets a fixed name
 * and an editor association for it.
 *
 *   node editor.mjs on|off
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPORT_NAME = 'ai-review-report.md';
const SETTING = 'workbench.editorAssociations';
const PATTERN = `**/${REPORT_NAME}`;
const VIEW = 'vscode.markdown.preview.editor';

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
