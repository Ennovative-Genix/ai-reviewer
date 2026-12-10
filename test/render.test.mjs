import assert from 'node:assert/strict';
import { describe as suite, test } from 'node:test';
import { START, STOP, describe, render, splice } from '../actions/audit-log/render.mjs';
import { formatBlock, parseLogs } from '../bin/audit.mjs';

const at = (minute) => new Date(Date.UTC(2026, 11, 10, 12, minute)).toISOString();
const pass = (id, minute, by = 'Dev A') => ({ id, commit: `c0ffee${id}`, at: at(minute), by });
const event = (passId, status, minute, extra = {}) => ({ pass: passId, status, at: at(minute), ...extra });
const issue = (key, severity, title, events) => ({
  key, severity, file: 'src/app.ts', line: 7, lineHash: 'abc', lineCount: 1, title, events,
});
const commit = (log) => `chore(review): audit log\n\n${formatBlock(log)}\n`;

const first = {
  passes: [pass('p1', 1)],
  issues: [
    issue('k1', 'High', 'No signature check', [event('p1', 'open', 1)]),
    issue('k2', 'Low', 'Weak name', [event('p1', 'open', 1)]),
  ],
};
const second = {
  passes: [pass('p2', 2, 'Dev B')],
  issues: [
    issue('k1', 'High', 'No signature check', [event('p2', 'fixed', 2, { commit: 'a1b2c3d', subject: 'add guard' })]),
    issue('k3', 'Medium', 'Query in a loop', [event('p2', 'open', 2)]),
  ],
};
const log = parseLogs(`${commit(second)}\n${commit(first)}`);

suite('the PR description', () => {
  test('merges commits, numbers issues and separates what is new', () => {
    const text = render(log);
    assert.match(text, /2 passes · 3 raised: 1 fixed, 0 accepted, 2 open · no open blockers/);
    assert.match(text, /### New in the latest pass\n- \*\*AI-3 Medium:\*\* Query in a loop \(`src\/app\.ts:7`\)\. Open\./);
    assert.match(text, /### Open\n- \*\*AI-2 Low:\*\* Weak name .* Raised in pass 1\./);
    assert.match(text, /### Fixed\n- \*\*AI-1 High:\*\* No signature check .* Fixed in a1b2c3d, "add guard"\./);
    assert.doesNotMatch(text, /### Accepted/);
    assert.match(text, /Pass 2, Dev B, c0ffeep2, 2026-12-10 12:02 UTC: 1 new, 1 fixed/);
  });

  test('shows open blockers and justifications', () => {
    const text = render({
      passes: [pass('p1', 1)],
      issues: [
        issue('a', 'Critical', 'Injection', [event('p1', 'open', 1)]),
        issue('b', 'High', 'No test', [event('p1', 'accepted', 1, { by: 'Dev A', reason: 'Covered by e2e' })]),
      ],
    });
    assert.match(text, /\*\*1 open blocker\*\*/);
    assert.match(text, /Accepted by Dev A: "Covered by e2e"/);
  });

  test('stays short after many passes and issues', () => {
    const passes = Array.from({ length: 30 }, (_, i) => pass(`p${i}`, i));
    const issues = passes.map((p, i) =>
      issue(`k${i}`, 'Low', `Issue ${i}`, [event(p.id, 'open', i), event(p.id, 'fixed', i)]),
    );
    const text = render({ passes, issues });
    assert.match(text, /<summary>Fixed earlier \(19\)<\/summary>/);
    assert.match(text, /<summary>Older passes \(25\)<\/summary>/);
    assert.doesNotMatch(render({ passes, issues }, { compact: true }), /Older passes|Fixed earlier/);
  });

  test("keeps the author's text, and replaces its own part on the next run", () => {
    const written = 'My description.';
    const once = describe(written, parseLogs(commit(first)));
    assert.ok(once.startsWith(`${written}\n\n${START}`));
    const twice = describe(`${once}\n\nAdded later.`, log);
    assert.ok(twice.startsWith(written));
    assert.ok(twice.endsWith(`${STOP}\n\nAdded later.`));
    assert.equal(twice.split(START).length, 2);
    assert.equal(describe(twice, log), twice);
    assert.equal(splice('', 'x'), `${START}\nx\n${STOP}`);
  });

  test('defuses mentions, links, HTML, closing keywords and the markers', () => {
    const text = render({
      passes: [pass('p1', 1)],
      issues: [
        issue('a', 'Low', `@team fixes #12 <img> ![x](u) ${STOP} \`<b>\``, [
          event('p1', 'accepted', 1, { by: '@boss', reason: 'closes #3' }),
        ]),
      ],
    });
    assert.doesNotMatch(text, /@team|@boss|#12|#3|<img>|!\[x\]|ai-review:end -->/);
    assert.match(text, /`<b>`/, 'inline code stays readable');
  });

  test('ignores data that is not in the expected shape', () => {
    const broken = `-----BEGIN AI-REVIEW-DATA-----\n{oops\n-----END AI-REVIEW-DATA-----`;
    const odd = formatBlock({ passes: [{ id: 1 }], issues: [{ key: 'x', severity: 'Huge', events: [] }] });
    assert.deepEqual(parseLogs(`${broken}\n${odd}`), { passes: [], issues: [] });
  });
});
