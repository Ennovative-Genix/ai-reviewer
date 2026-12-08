/** Loads the shared review skill from its git repository, with a cached copy as fallback. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const DEFAULT_REPO = 'git@github.com:Ennovative-Genix/prompt-framework.git';
const REF = 'refs/ai-review/skill';
const FETCH_TIMEOUT_MS = 15_000;

const expandHome = (file) => file.replace(/^~(?=\/)/, homedir());

/**
 * Git sets GIT_DIR and friends while running a hook. Left in place they would point these
 * commands at the repository being pushed instead of the skill cache.
 */
function cleanEnv(config) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[key];
  if (!env.GIT_SSH_COMMAND && !config('core.sshCommand')) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  return env;
}

export function loadSkill(config) {
  const local = config('aireview.skillFile');
  if (local) {
    const file = expandHome(local);
    if (!existsSync(file)) throw new Error(`The skill file ${file} does not exist.`);
    return { text: readFileSync(file, 'utf8'), source: file };
  }

  const repo = config('aireview.skillRepo') || DEFAULT_REPO;
  const ref = config('aireview.skillRef') || 'main';
  const skillPath = config('aireview.skillPath') || 'skills.md';
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache');
  const dir = path.join(cacheHome, 'ai-review', createHash('sha1').update(`${repo}\0${ref}`).digest('hex').slice(0, 12));
  const env = cleanEnv(config);
  const git = (args, options = {}) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, ...options });

  if (!existsSync(path.join(dir, 'HEAD'))) {
    mkdirSync(dir, { recursive: true });
    git(['init', '--quiet', '--bare']);
  }

  let warning;
  try {
    git(['fetch', '--quiet', '--depth', '1', '--no-tags', repo, ref], { timeout: FETCH_TIMEOUT_MS });
    git(['update-ref', REF, 'FETCH_HEAD']);
  } catch (error) {
    const detail = String(error.stderr || error.message).trim().split('\n')[0];
    try {
      const date = git(['log', '-1', '--format=%cs', REF]).trim();
      warning = `Could not update the review skill (${detail}). Using the cached copy from ${date}.`;
    } catch {
      throw new Error(`Cannot download the review skill from ${repo} (${ref}): ${detail}`);
    }
  }

  const source = `${skillPath} in ${repo} (${ref})`;
  try {
    return { text: git(['show', `${REF}:${skillPath}`]), source, warning };
  } catch {
    throw new Error(`${source} does not exist.`);
  }
}
