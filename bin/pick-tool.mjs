/**
 * Used by install.sh: lets the developer pick the AI tool with the arrow keys. The list is drawn on
 * stderr, so that stdout carries only the choice.
 *
 *   node pick-tool.mjs <configured or ''> <installed tool> ...
 */
import { choose } from './select.mjs';

const TOOLS = { claude: 'Claude', cursor: 'Cursor', antigravity: 'Antigravity' };
const [configured, ...installed] = process.argv.slice(2);

const options = Object.entries(TOOLS).map(([value, name]) => ({
  label: installed.includes(value) ? name : `${name}  (not found on this machine)`,
  value,
}));
const preferred = configured || installed[0];
const initial = Math.max(0, options.findIndex((option) => option.value === preferred));

const picked = await choose('Which AI tool should review your pushes?', options, { initial, output: process.stderr });
if (!picked) process.exit(1);
console.log(picked.value);
