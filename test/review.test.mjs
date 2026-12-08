/** End-to-end tests: real Git, a temporary HOME, local remotes and a fake AI CLI. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const installDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandboxes = [];
after(() => sandboxes.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('fake 1.0'); process.exit(0); }
const input = args.includes('--setting-sources') ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, input }) + '\\n');
const review = { summary: 'Adds a line.', findings: JSON.parse(process.env.FAKE_FINDINGS || '[]') };
if (process.env.FAKE_MODE === 'hang') setTimeout(() => {}, 60000);
else if (process.env.FAKE_MODE === 'garbage') console.log('not json');
else if (args.includes('--setting-sources')) console.log(JSON.stringify({ structured_output: review }));
else if (args.includes('--print-timeout')) console.log(JSON.stringify({ status: 'SUCCESS', structured_output: review }));
else console.log(JSON.stringify({ result: 'Here:\\n\`\`\`json\\n' + JSON.stringify(review) + '\\n\`\`\`' }));
`;

const BLOCKER = JSON.stringify([
  {
    severity: 'High',
    category: 'security',
    file: 'app.js',
    line: 99,
    snippet: "const key = 'abc';",
    title: 'Hard-coded key',
    why: 'Leaks.',
    fix: 'Use env.',
  },
]);

function sandbox({ tool = 'claude', install = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-review-'));
  sandboxes.push(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|REVIEW_)/.test(key)));
  Object.assign(env, {
    HOME: dir,
    XDG_CONFIG_HOME: path.join(dir, '.config'),
    XDG_CACHE_HOME: path.join(dir, '.cache'),
    GIT_CONFIG_NOSYSTEM: '1',
    REVIEW_TTY: path.join(dir, 'no-tty'),
    FAKE_LOG: path.join(dir, 'calls.log'),
  });

  const run = (command, args, cwd = dir, extra = {}) => {
    const result = spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

  git(dir, 'config', '--global', 'user.name', 'Dev');
  git(dir, 'config', '--global', 'user.email', 'dev@example.com');
  git(dir, 'config', '--global', 'init.defaultBranch', 'main');

  const commit = (cwd, file, text, message = `change ${file}`) => {
    writeFileSync(path.join(cwd, file), text);
    git(cwd, 'add', file);
    git(cwd, 'commit', '--quiet', '-m', message);
  };

  // The shared skill repository.
  const skillRepo = path.join(dir, 'prompt-framework');
  git(dir, 'init', '--quiet', skillRepo);
  commit(skillRepo, 'skills.md', 'SKILL-MARKER: review carefully.\n');
  git(dir, 'config', '--global', 'aireview.skillRepo', skillRepo);

  const fake = path.join(dir, 'fake-cli');
  writeFileSync(fake, FAKE_CLI);
  chmodSync(fake, 0o755);
  const installer = (...args) => run('bash', [path.join(installDir, 'install.sh'), ...args]);
  if (install) {
    const result = installer('--tool', tool, '--bin', fake);
    assert.equal(result.status, 0, result.output);
  }

  /** A clone with a pushed `development` branch and a feature branch checked out. */
  const project = (remotePath = 'github.com/Ennovative-Genix/app.git') => {
    const remote = path.join(dir, remotePath);
    git(dir, 'init', '--quiet', '--bare', remote);
    const work = path.join(dir, `work-${path.basename(remotePath, '.git')}`);
    git(dir, 'clone', '--quiet', remote, work);
    git(work, 'checkout', '--quiet', '-b', 'development');
    commit(work, 'app.js', 'const a = 1;\n');
    git(work, 'push', '--quiet', '--no-verify', 'origin', 'development');
    git(work, 'checkout', '--quiet', '-b', 'feature/ADO-1-x');
    commit(work, 'app.js', "const a = 1;\nconst key = 'abc';\n");
    return { work, remote };
  };

  const push = (cwd, extra) => run('git', ['push', 'origin', 'HEAD'], cwd, extra);
  const calls = () =>
    existsSync(env.FAKE_LOG)
      ? readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      : [];
  const pushed = (remote) =>
    spawnSync('git', ['rev-parse', '--verify', 'refs/heads/feature/ADO-1-x'], { cwd: remote }).status === 0;

  return { dir, env, run, git, commit, project, push, calls, pushed, fake, installer, skillRepo };
}

describe('each AI tool', () => {
  for (const tool of ['claude', 'antigravity', 'cursor']) {
    test(`${tool}: a clean review lets the push through`, () => {
      const s = sandbox({ tool });
      const { work, remote } = s.project();
      const result = s.push(work);
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /READY TO PUSH/);
      assert.ok(s.pushed(remote));
      assert.equal(s.calls().length, 1);
    });

    test(`${tool}: a High finding blocks the push`, () => {
      const s = sandbox({ tool });
      const { work, remote } = s.project();
      const result = s.push(work, { FAKE_FINDINGS: BLOCKER });
      assert.notEqual(result.status, 0);
      assert.match(result.output, /DO NOT PUSH/);
      assert.match(result.output, /app\.js:2/, 'line number is taken from the snippet');
      assert.ok(!s.pushed(remote));
    });

    test(`${tool}: an unreadable answer blocks the push`, () => {
      const s = sandbox({ tool });
      const { work, remote } = s.project();
      const result = s.push(work, { FAKE_MODE: 'garbage' });
      assert.notEqual(result.status, 0);
      assert.match(result.output, /could not run/);
      assert.ok(!s.pushed(remote));
    });
  }

  test('the CLI is run read-only and is given the shared skill', () => {
    const s = sandbox();
    const { work } = s.project();
    s.push(work);
    const [{ args, input }] = s.calls();
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
    assert.equal(args[args.indexOf('--setting-sources') + 1], 'user');
    assert.match(input, /SKILL-MARKER/);
  });

  test('a hanging CLI is stopped and blocks the push', () => {
    const s = sandbox();
    const { work } = s.project();
    const result = s.push(work, { FAKE_MODE: 'hang', REVIEW_TIMEOUT_MS: '1000' });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /timed out/);
  });
});

describe('accepting findings', () => {
  test('a justification is committed, and the next push reuses the review', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, 'a 1\nTest key only, never used in production\n');

    const first = s.push(work, { FAKE_FINDINGS: BLOCKER, REVIEW_INTERACTIVE: '1', REVIEW_TTY: answers });
    assert.match(first.output, /Run `git push` again/);
    assert.match(s.git(work, 'log', '-1', '--format=%B'), /Review-Accepted: .*High.*Test key only/);

    const second = s.push(work, { FAKE_FINDINGS: BLOCKER });
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /reusing it/);
    assert.ok(s.pushed(remote));
    assert.equal(s.calls().length, 1);
  });

  test('git ai-review runs a review without pushing', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const result = s.run('git', ['ai-review'], work);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /READY TO PUSH/);
    assert.ok(!s.pushed(remote));
  });
});

describe('which pushes are reviewed', () => {
  test('a repository outside the organisation is not reviewed', () => {
    const s = sandbox();
    const { work } = s.project('github.com/someone/personal.git');
    assert.equal(s.push(work).status, 0);
    assert.equal(s.calls().length, 0);
  });

  test("a repository's own core.hooksPath wins", () => {
    const s = sandbox();
    const { work } = s.project();
    mkdirSync(path.join(work, '.githooks'));
    s.git(work, 'config', 'core.hooksPath', '.githooks');
    assert.equal(s.push(work).status, 0);
    assert.equal(s.calls().length, 0);
    assert.match(s.run('git', ['ai-review', 'check'], work).output, /NOT reviewed here/);
  });

  test('aireview.enabled=false opts a repository out', () => {
    const s = sandbox();
    const { work } = s.project();
    s.git(work, 'config', 'aireview.enabled', 'false');
    assert.equal(s.push(work).status, 0);
    assert.equal(s.calls().length, 0);
  });

  test('the first push to an empty repository is reviewed', () => {
    const s = sandbox();
    const remote = path.join(s.dir, 'github.com/Ennovative-Genix/new.git');
    s.git(s.dir, 'init', '--quiet', '--bare', remote);
    const work = path.join(s.dir, 'new');
    s.git(s.dir, 'clone', '--quiet', remote, work);
    s.commit(work, 'app.js', 'const a = 1;\n');
    const result = s.push(work);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /empty repository/);
  });

  test('a push from a linked worktree is reviewed', () => {
    const s = sandbox();
    const { work } = s.project();
    const tree = path.join(s.dir, 'tree');
    s.git(work, 'worktree', 'add', '--quiet', '-b', 'feature/ADO-2-y', tree);
    s.commit(tree, 'other.js', 'const b = 2;\n');
    const result = s.push(tree);
    assert.equal(result.status, 0, result.output);
    assert.equal(s.calls().length, 1);
  });
});

describe("the repository's own .git/hooks", () => {
  const hook = (work, name, body) => {
    const file = path.join(work, '.git/hooks', name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };

  test('still run, with the same arguments and input', () => {
    const s = sandbox();
    const { work } = s.project();
    const log = path.join(s.dir, 'own.log');
    hook(work, 'pre-push', `echo "$1" >> "${log}"; cat >> "${log}"`);
    hook(work, 'commit-msg', `echo commit-msg >> "${log}"`);
    s.commit(work, 'more.js', 'const c = 3;\n');
    assert.equal(s.push(work).status, 0);
    const seen = readFileSync(log, 'utf8');
    assert.match(seen, /commit-msg/);
    assert.match(seen, /^origin$/m);
    assert.match(seen, /refs\/heads\/feature\/ADO-1-x/);
  });

  test('Git LFS uploads still happen when the repository has no hook of its own', () => {
    const s = sandbox();
    const { work } = s.project();
    const bin = path.join(s.dir, 'bin');
    const log = path.join(s.dir, 'lfs.log');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'git-lfs'), `#!/bin/sh\necho "$@" >> "${log}"\ncat >> "${log}"\n`);
    chmodSync(path.join(bin, 'git-lfs'), 0o755);
    s.commit(work, '.gitattributes', '*.bin filter=lfs\n');
    assert.equal(s.push(work, { PATH: `${bin}:${process.env.PATH}` }).status, 0);
    assert.match(readFileSync(log, 'utf8'), /^pre-push origin /);
    assert.match(readFileSync(log, 'utf8'), /refs\/heads\/feature\/ADO-1-x/);
  });

  test('a failing pre-push hook still blocks', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    hook(work, 'pre-push', 'exit 1');
    assert.notEqual(s.push(work).status, 0);
    assert.ok(!s.pushed(remote));
    assert.equal(s.calls().length, 0);
  });
});

describe('the shared skill', () => {
  test('the cached copy is used when it cannot be updated', () => {
    const s = sandbox();
    const { work } = s.project();
    rmSync(s.skillRepo, { recursive: true });
    const result = s.push(work);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /cached copy/);
  });

  test('without any copy the push is blocked', () => {
    const s = sandbox();
    const { work } = s.project();
    rmSync(s.env.XDG_CACHE_HOME, { recursive: true });
    rmSync(s.skillRepo, { recursive: true });
    const result = s.push(work);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /Cannot download the review skill/);
  });
});

describe('install.sh', () => {
  const global = (s, key) => s.run('git', ['config', '--global', '--get', key]).output.trim();

  test('does not enable anything when the skill is missing', () => {
    const s = sandbox({ install: false });
    s.git(s.dir, 'config', '--global', 'aireview.skillPath', 'missing.md');
    const result = s.installer('--tool', 'claude', '--bin', s.fake);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /does not exist/);
    assert.equal(global(s, 'core.hooksPath'), '');
  });

  test('leaves an existing global hooks path alone', () => {
    const s = sandbox({ install: false });
    s.git(s.dir, 'config', '--global', 'core.hooksPath', '/somewhere/else');
    assert.notEqual(s.installer('--tool', 'claude', '--bin', s.fake).status, 0);
    assert.equal(global(s, 'core.hooksPath'), '/somewhere/else');
  });

  test('git ai-review update pulls the tool, also when run from a linked worktree', () => {
    const s = sandbox({ install: false });
    const source = path.join(s.dir, 'source');
    cpSync(installDir, source, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (file) => path.basename(file) !== '.git',
    });
    s.git(s.dir, 'init', '--quiet', source);
    s.git(source, 'add', '.');
    s.git(source, 'commit', '--quiet', '-m', 'v1');
    const installed = path.join(s.dir, '.ai-review');
    s.git(s.dir, 'clone', '--quiet', source, installed);
    const result = s.run('bash', [path.join(installed, 'install.sh'), '--tool', 'claude', '--bin', s.fake]);
    assert.equal(result.status, 0, result.output);

    s.commit(source, 'NEWER', 'v2\n');
    const { work } = s.project();
    const tree = path.join(s.dir, 'tree');
    s.git(work, 'worktree', 'add', '--quiet', '-b', 'other', tree);
    const update = s.run('git', ['ai-review', 'update'], tree);
    assert.equal(update.status, 0, update.output);
    assert.ok(existsSync(path.join(installed, 'NEWER')));
  });

  test('can switch tools, and uninstall removes its settings', () => {
    const s = sandbox();
    assert.equal(s.installer('--tool', 'cursor', '--bin', s.fake).status, 0);
    assert.equal(global(s, 'aireview.tool'), 'cursor');
    assert.equal(s.installer('--uninstall').status, 0);
    assert.equal(global(s, 'core.hooksPath'), '');
    assert.equal(global(s, 'aireview.tool'), '');
    assert.equal(global(s, 'alias.ai-review'), '');
  });
});
