/** End-to-end tests: real Git, a temporary HOME, local remotes and a fake AI CLI. */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
if (process.env.FAKE_APPEND) fs.appendFileSync(process.env.FAKE_APPEND, '// edited during review\\n');
const calls = fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\\n').length;
const findings = process.env.FAKE_FIXED_AFTER_FIRST && calls > 1 ? [] : JSON.parse(process.env.FAKE_FINDINGS || '[]');
if (args.includes('--allowedTools')) {
  if (process.env.FAKE_FIX_FILE) fs.appendFileSync(process.env.FAKE_FIX_FILE, '// fixed by ai\\n');
  console.log(JSON.stringify({ result: 'Changed it.' }));
  process.exit(0);
}
const review = { summary: 'Adds a line.', findings };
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

  // Stands in for VS Code, so that the tests never open files in a real editor.
  const bin = path.join(dir, 'editor-bin');
  const opened = path.join(dir, 'opened.log');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'code'), `#!/bin/sh\necho "$@" >> "${opened}"\n`);
  chmodSync(path.join(bin, 'code'), 0o755);
  env.PATH = `${bin}:${env.PATH}`;

  const run = (command, args, cwd = dir, extra = {}, input = '') => {
    const result = spawnSync(command, args, { cwd, env: { ...env, ...extra }, input, encoding: 'utf8' });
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

  const skillFile = path.join(dir, 'skills.md');
  writeFileSync(skillFile, 'SKILL-MARKER: review carefully.\n');

  const fake = path.join(dir, 'fake-cli');
  writeFileSync(fake, FAKE_CLI);
  chmodSync(fake, 0o755);
  const installer = (...args) => run('bash', [path.join(installDir, 'install.sh'), ...args]);
  if (install) {
    const result = installer('--tool', tool, '--bin', fake, '--skill-file', skillFile);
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

  return { dir, env, run, git, commit, project, push, calls, pushed, fake, installer, skillFile, opened };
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

  test('the CLI is run read-only and is given the review skill', () => {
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
  test('a justification is committed and pushed straight away', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, 'a 1\nTest key only, never used in production\n');

    const result = s.push(work, { FAKE_FINDINGS: BLOCKER, REVIEW_INTERACTIVE: '1', REVIEW_TTY: answers });
    assert.match(result.output, /Pushed [0-9a-f]+/);
    const message = s.git(work, 'log', '-1', '--format=%B');
    assert.match(message, /^chore\(review\): accept 1 High pre-push finding \[ADO-1\]$/m);
    assert.match(message, /^Review-Accepted\n-{15}\nSeverity:\s+High\nLocation:\s+app\.js:2\nIssue:\s+Hard-coded key\n/m);
    assert.match(message, /^JUSTIFICATION:\s+Test key only, never used in production$/m);
    assert.match(message, /^Accepted by:\s+Dev <dev@example\.com>\nRef:\s+[0-9a-f]{10}$/m);
    assert.equal(s.git(remote, 'rev-parse', 'refs/heads/feature/ADO-1-x'), s.git(work, 'rev-parse', 'HEAD'));
    assert.notEqual(result.status, 0, 'the original push, which lacks the justification commit, is stopped');
    assert.equal(s.calls().length, 1);
  });

  // The id the tool gives the finding in BLOCKER: a hash of its file, category and offending line.
  const BLOCKER_ID = createHash('sha1')
    .update(['app.js', 'security', "const key = 'abc';"].join('\0'))
    .digest('hex')
    .slice(0, 10);
  const showsAccepted = (s, work) => {
    const result = s.run('git', ['ai-review'], work, { FAKE_FINDINGS: BLOCKER });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Hard-coded key \(accepted\)/);
    assert.doesNotMatch(result.output, /DO NOT PUSH/);
  };

  test('the recorded justification is recognised by the next review', () => {
    const s = sandbox();
    const { work } = s.project();
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, 'a 1\nApproved by lead: see ADO-9 | temporary\n');
    s.push(work, { FAKE_FINDINGS: BLOCKER, REVIEW_INTERACTIVE: '1', REVIEW_TTY: answers });
    assert.match(s.git(work, 'log', '-1', '--format=%B'), /^JUSTIFICATION:\s+Approved by lead: see ADO-9 \/ temporary$/m);
    showsAccepted(s, work);
  });

  test('several accepted findings get one block each, and the subject counts them by severity', () => {
    const s = sandbox();
    const { work } = s.project();
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, 'a 1\nFirst reason, long enough\na 2\nSecond reason, long enough\n');
    const two = JSON.stringify([
      { ...JSON.parse(BLOCKER)[0], severity: 'Critical', title: 'Leaked key' },
      { ...JSON.parse(BLOCKER)[0], title: 'Weak hash', snippet: 'const a = 1;', line: 1 },
    ]);
    s.push(work, { FAKE_FINDINGS: two, REVIEW_INTERACTIVE: '1', REVIEW_TTY: answers });
    const message = s.git(work, 'log', '-1', '--format=%B');
    assert.match(message, /^chore\(review\): accept 2 pre-push findings \(1 Critical, 1 High\) \[ADO-1\]$/m);
    assert.equal(message.match(/^Review-Accepted$/gm).length, 2);
    assert.match(message, /Ref:\s+[0-9a-f]{10}\n\nReview-Accepted\n/, 'blocks are separated by a blank line');
  });

  test('a justification in the older one-line form is still recognised', () => {
    const s = sandbox();
    const { work } = s.project();
    s.git(
      work,
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      `chore(review): accept 1 pre-push finding(s)\n\nReview-Accepted: ${BLOCKER_ID} | High | app.js:2 | Hard-coded key | Test key only, legacy | Dev <dev@example.com>`,
    );
    showsAccepted(s, work);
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

describe('the report', () => {
  test('is written as Markdown and opened when there are findings', () => {
    const s = sandbox();
    const { work } = s.project();
    const findings = JSON.stringify([{ ...JSON.parse(BLOCKER)[0], why: '![x](https://example.com/a.png) <img>' }]);
    s.push(work, { FAKE_FINDINGS: findings });
    const report = readFileSync(path.join(work, '.git/ai-review/ai-review-report.md'), 'utf8');
    assert.match(report, /^# .*DO NOT PUSH/);
    assert.match(report, /\[app\.js:2\]\(\.\.\/\.\.\/app\.js#L2\)/);
    assert.match(report, /const key = 'abc';/);
    assert.doesNotMatch(report, /!\[x\]|<img>/);
    assert.match(readFileSync(s.opened, 'utf8'), /^-r .*ai-review-report\.md$/m);
  });

  test('is not opened for a clean review', () => {
    const s = sandbox();
    const { work } = s.project();
    s.push(work);
    assert.ok(!existsSync(s.opened));
  });

  test('install adds the preview setting, and uninstall removes only that', () => {
    const s = sandbox({ install: false });
    const file = path.join(s.dir, '.vscode-server/data/Machine/settings.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{ "editor.tabSize": 2 }');
    s.installer('--tool', 'claude', '--bin', s.fake, '--skill-file', s.skillFile);
    const settings = () => JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(
      settings()['workbench.editorAssociations']['**/ai-review-report.md'],
      'vscode.markdown.preview.editor',
    );
    s.installer('--uninstall');
    assert.deepEqual(settings(), { 'editor.tabSize': 2 });
  });
});

describe('re-review', () => {
  test('git ai-review includes new files that are not added yet', () => {
    const s = sandbox();
    const { work } = s.project();
    writeFileSync(path.join(work, 'new.js'), 'const brandNew = 1;\n');
    s.run('git', ['ai-review'], work);
    assert.match(readFileSync(path.join(work, '.git/ai-review/diff.patch'), 'utf8'), /\+\+\+ b\/new\.js[\s\S]*brandNew/);
  });

  const rereviewPush = (s, work, extra = {}) => {
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, 'r\nq\n');
    return s.push(work, {
      FAKE_FINDINGS: BLOCKER,
      FAKE_APPEND: path.join(work, 'app.js'),
      REVIEW_INTERACTIVE: '1',
      REVIEW_TTY: answers,
      ...extra,
    });
  };

  test('during a push, a re-review also reviews edits made since the push started', () => {
    const s = sandbox();
    const { work } = s.project();
    const result = rereviewPush(s, work);
    assert.match(result.output, /Now reviewing your working tree/);
    assert.equal(s.calls().length, 2);
    assert.match(readFileSync(path.join(work, '.git/ai-review/diff.patch'), 'utf8'), /edited during review/);
    assert.notEqual(result.status, 0);
  });

  const fixedThenChoose = (s, work, choice) => {
    const answers = path.join(s.dir, 'answers');
    writeFileSync(answers, `r\n${choice}\n`);
    return s.push(work, {
      FAKE_FINDINGS: BLOCKER,
      FAKE_FIXED_AFTER_FIRST: '1',
      FAKE_APPEND: path.join(work, 'app.js'),
      REVIEW_INTERACTIVE: '1',
      REVIEW_TTY: answers,
    });
  };

  test('a clean re-review offers to commit the working tree and push it', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const before = s.git(work, 'rev-parse', 'HEAD');
    const result = fixedThenChoose(s, work, 'p\nfix: remove the key');
    assert.match(result.output, /sends [0-9a-f]{8} without it/);
    assert.match(result.output, /Pushed [0-9a-f]+/);
    const head = s.git(work, 'rev-parse', 'HEAD');
    assert.notEqual(head, before);
    assert.equal(s.git(work, 'log', '-1', '--format=%s'), 'fix: remove the key');
    assert.equal(s.git(remote, 'rev-parse', 'refs/heads/feature/ADO-1-x'), head, 'the new commit is on the remote');
    assert.notEqual(result.status, 0, 'the original push, which carries the older commit, is stopped');
  });

  test('the choice to commit only leaves the push for later', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const before = s.git(work, 'rev-parse', 'HEAD');
    const result = fixedThenChoose(s, work, 'c\n');
    assert.match(result.output, /Committed [0-9a-f]+/);
    assert.equal(s.git(work, 'log', '-1', '--format=%s'), 'fix: address AI review findings');
    assert.notEqual(s.git(work, 'rev-parse', 'HEAD'), before);
    assert.ok(!s.pushed(remote));
  });

  test('cancelling commits and pushes nothing', () => {
    const s = sandbox();
    const { work, remote } = s.project();
    const before = s.git(work, 'rev-parse', 'HEAD');
    const result = fixedThenChoose(s, work, 'q');
    assert.match(result.output, /Push cancelled/);
    assert.equal(s.git(work, 'rev-parse', 'HEAD'), before);
    assert.ok(!s.pushed(remote));
    assert.notEqual(result.status, 0);
  });
});

describe('AI fixes', () => {
  const LOW = { ...JSON.parse(BLOCKER)[0], severity: 'Low', title: 'Unused variable', snippet: 'const a = 1;', line: 1 };
  const fixPush = (s, work, answers, findings, extra = {}) => {
    const file = path.join(s.dir, 'answers');
    writeFileSync(file, answers);
    return s.push(work, {
      FAKE_FINDINGS: findings,
      FAKE_FIX_FILE: path.join(work, 'app.js'),
      REVIEW_INTERACTIVE: '1',
      REVIEW_TTY: file,
      ...extra,
    });
  };

  test('fix <n> edits the working tree with edit-only access', () => {
    const s = sandbox();
    const { work } = s.project();
    const result = fixPush(s, work, 'fix 1\nq\n', BLOCKER);
    assert.match(result.output, /Changed: app\.js/);
    assert.match(readFileSync(path.join(work, 'app.js'), 'utf8'), /fixed by ai/);
    const { args, input } = s.calls()[1];
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob,Edit,Write');
    assert.match(input, /Hard-coded key/);
  });

  test('fix all sends every finding that is not accepted', () => {
    const s = sandbox();
    const { work } = s.project();
    fixPush(s, work, 'fix all\nq\n', JSON.stringify([...JSON.parse(BLOCKER), LOW]));
    const { input } = s.calls()[1];
    assert.match(input, /Hard-coded key/);
    assert.match(input, /Unused variable/);
  });

  test('fix is refused for a tool that cannot be limited to editing', () => {
    const s = sandbox({ tool: 'cursor' });
    const { work } = s.project();
    const result = fixPush(s, work, 'fix 1\nq\n', BLOCKER);
    assert.match(result.output, /only with the Claude CLI/);
    assert.equal(s.calls().length, 1);
  });
});

describe('the arrow-key menu', () => {
  const KEY = { up: '\x1b[A', down: '\x1b[B', enter: '\r' };
  const hasScript = process.platform === 'linux' && spawnSync('script', ['--version']).status === 0;

  /** Runs a command on a pseudo-terminal, pressing each key once the screen has shown its pattern. */
  const onTerminal = (s, cwd, command, steps, extra) =>
    new Promise((resolve, reject) => {
      const child = spawn('script', ['-qec', command, '/dev/null'], { cwd, env: { ...s.env, TERM: 'xterm', ...extra } });
      let screen = '';
      let step = 0;
      let seen = 0;
      const timer = setTimeout(() => (child.kill('SIGKILL'), reject(new Error(`stuck at step ${step}:\n${screen}`))), 20000);
      child.stdout.on('data', (chunk) => {
        screen += chunk;
        let match;
        while (step < steps.length && (match = steps[step][0].exec(screen.slice(seen)))) {
          seen += match.index + match[0].length;
          child.stdin.write(steps[step++][1]);
        }
      });
      child.on('close', (status) => (clearTimeout(timer), resolve({ status, screen })));
    });

  test('arrow keys and Enter select a finding and an action', { skip: !hasScript }, async () => {
    const s = sandbox();
    const { work } = s.project();
    const result = await onTerminal(
      s,
      work,
      'git ai-review',
      [
        [/Select a finding or an action/, KEY.enter], // the first finding
        [/Show details/, KEY.down + KEY.down + KEY.enter], // Fix with AI
        [/Changed: app\.js/, ''],
        [/Select a finding or an action/, KEY.up + KEY.enter], // wraps round to Quit
      ],
      { FAKE_FINDINGS: BLOCKER, FAKE_FIX_FILE: path.join(work, 'app.js') },
    );
    assert.match(result.screen, /Changed: app\.js/);
    assert.match(readFileSync(path.join(work, 'app.js'), 'utf8'), /fixed by ai/);
    assert.equal(s.calls().length, 2, 'one review, one fix');
  });

  test('Esc steps back, and a typed justification still works on a terminal', { skip: !hasScript }, async () => {
    const s = sandbox();
    const { work } = s.project();
    const result = await onTerminal(
      s,
      work,
      'git ai-review',
      [
        [/Select a finding or an action/, KEY.enter],
        [/Show details/, '\x1b'], // Esc: back to the list
        [/Select a finding or an action/, KEY.enter],
        [/Show details/, KEY.down + KEY.down + KEY.down + KEY.enter], // Accept with justification
        [/Justification for accepting/, 'Test key only, never used in production\r'],
        [/Accepted\./, ''],
        [/Select a finding or an action/, KEY.down + KEY.down + KEY.down + KEY.enter], // Quit
      ],
      { FAKE_FINDINGS: BLOCKER },
    );
    assert.match(result.screen, /Accepted\. 0 blocking/);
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
    assert.equal(s.push(work, { PATH: `${bin}:${s.env.PATH}` }).status, 0);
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

describe('the review skill', () => {
  test('the push is blocked when the file is gone', () => {
    const s = sandbox();
    const { work } = s.project();
    rmSync(s.skillFile);
    const result = s.push(work);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /skill file .* does not exist/);
    assert.equal(s.calls().length, 0);
  });
});

describe('install.sh', () => {
  const global = (s, key) => s.run('git', ['config', '--global', '--get', key]).output.trim();
  const install = (s, input) =>
    s.run('bash', [path.join(installDir, 'install.sh'), '--tool', 'claude', '--bin', s.fake], s.dir, {}, input);

  /** A copy of this tool without Git history, as a developer would have it after cloning. */
  const copyOfTool = (s, skill) => {
    const copy = path.join(s.dir, 'tool');
    cpSync(installDir, copy, { recursive: true, filter: (file) => !/[\\/](\.git|node_modules)$/.test(file) });
    if (skill === null) rmSync(path.join(copy, 'SKILL.md'));
    else if (skill) writeFileSync(path.join(copy, 'SKILL.md'), skill);
    return path.join(copy, 'install.sh');
  };

  test('uses SKILL.md from the install folder, without asking for a path', () => {
    const s = sandbox({ install: false });
    const installer = copyOfTool(s, 'FOLDER-SKILL-MARKER: review carefully.\n');
    const result = s.run('bash', [installer, '--tool', 'claude', '--bin', s.fake]);
    assert.equal(result.status, 0, result.output);
    assert.equal(global(s, 'aireview.skillFile'), '');
    const { work } = s.project();
    s.push(work);
    assert.match(s.calls()[0].input, /FOLDER-SKILL-MARKER/);
  });

  test('--skill-file takes precedence over SKILL.md', () => {
    const s = sandbox({ install: false });
    const installer = copyOfTool(s);
    assert.equal(s.run('bash', [installer, '--tool', 'claude', '--bin', s.fake, '--skill-file', s.skillFile]).status, 0);
    const { work } = s.project();
    s.push(work);
    assert.match(s.calls()[0].input, /SKILL-MARKER: review carefully/);
    assert.doesNotMatch(s.calls()[0].input, /FOLDER-SKILL/);
  });

  test('does not enable anything when SKILL.md is missing', () => {
    const s = sandbox({ install: false });
    const result = s.run('bash', [copyOfTool(s, null), '--tool', 'claude', '--bin', s.fake]);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /SKILL\.md does not exist/);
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
    const result = s.run('bash', [path.join(installed, 'install.sh'), '--tool', 'claude', '--bin', s.fake, '--skill-file', s.skillFile]);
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
