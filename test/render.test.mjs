import assert from 'node:assert/strict';
import { describe as suite, test } from 'node:test';
import { START, STOP, describe, render, splice } from '../actions/audit-log/render.mjs';
import { formatBlock, formatSummary, parseLogs } from '../bin/audit.mjs';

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
  test('merges commits and shows the header, scorecard, ledger and passes', () => {
    const text = render(log, { branch: 'feat/x', base: 'development' });
    assert.match(text, /^# AI Local Code Review Audit Log\n\*\*Branch:\*\* `feat\/x` \| \*\*Base:\*\* `development` \| /);
    assert.match(text, /\*\*Last Recorded Run:\*\* 2026-12-10 17:32 IST/);
    assert.match(text, /\*\*Review Passes:\*\* 2 \| \*\*Final Gate Status:\*\* ✅ Ready for Human Review \(0 Unresolved Blockers\)/);
    assert.match(text, /\| \*\*Total Issues Raised\*\* \| 3 \| 2 in Pass 1, 1 in later passes \|/);
    assert.match(text, /\| \*\*Accepted \(Won't Fix\)\*\* \| 0 \| — \|/);
    assert.match(text, /\| \*\*Open \/ Remaining\*\* \| 2 \| 1 Medium, 1 Low \|/);
    assert.match(
      text,
      /\| \*\*AI-001\*\* \| 🟠 High \| `src\/app\.ts:7` \| No signature check \| Pass 1 \| ✅ \*\*Fixed\*\* \| add guard \(a1b2c3d\)\. Verified in Pass 2\. \|/,
    );
    assert.match(text, /#### Pass 1: Initial Local Scan \(`commit c0ffeep1`\)[\s\S]*\*\*Raised:\*\* `AI-001` \(High\), `AI-002` \(Low\)\n\* \*\*Result:\*\* 1 blocker open, 1 other issue open\./);
    assert.match(
      text,
      /#### Pass 2: Re-Review[\s\S]*_Dev B · 2026-12-10 17:32 IST_[\s\S]*\*\*Verified Fixed:\*\* `AI-001`\n\* \*\*New Issues Flagged:\*\* `AI-003` \(Medium\)\n\* \*\*Result:\*\* No blockers; 2 issues open\./,
    );
    assert.match(render(log, { timeZone: 'UTC' }), /2026-12-10 12:02 UTC/);
    assert.match(render(log, { timeZone: 'Not/AZone' }), /12:02 UTC/);
  });

  test('shows open blockers and justifications', () => {
    const text = render({
      passes: [pass('p1', 1)],
      issues: [
        issue('a', 'Critical', 'Injection', [event('p1', 'open', 1)]),
        issue('b', 'High', 'No test', [event('p1', 'accepted', 1, { by: 'Dev A', reason: 'Covered by e2e' })]),
      ],
    });
    assert.match(text, /⛔ 1 Unresolved Blocker/);
    assert.match(text, /⚪ \*\*Accepted\*\* \| \*\*Dev Note \(Dev A\):\*\* Covered by e2e \|/);
  });

  test('says when a review run failed, also with no issues', () => {
    const text = render({ passes: [{ ...pass('p1', 1), error: 'Claude: usage limit @team' }], issues: [] });
    assert.match(text, /\*\*Final Gate Status:\*\* ⚠️ Review Incomplete/);
    assert.match(text, /1 review run failed\.\*\* That code was pushed without an AI review/);
    assert.match(text, /#### Pass 1: AI Review Failed[\s\S]*\*\*Not reviewed:\*\* Claude: usage limit/);
    assert.match(text, /No issues recorded\./);
    assert.doesNotMatch(text, /@team|No open issues|Ready for Human Review/);
  });

  test('collapses older passes, and shortens the ledger when space runs out', () => {
    const passes = Array.from({ length: 30 }, (_, i) => pass(`p${i}`, i));
    const issues = passes.map((p, i) =>
      issue(`k${i}`, 'Low', `Issue ${i}`, [event(p.id, 'open', i), event(p.id, 'fixed', i)]),
    );
    const full = render({ passes, issues });
    assert.match(full, /<summary>Older passes \(25\)<\/summary>/);
    assert.equal(full.match(/^\| \*\*AI-/gm).length, 30);
    const compact = render({ passes, issues }, { compact: true });
    assert.doesNotMatch(compact, /Older passes/);
    assert.equal(compact.match(/^\| \*\*AI-/gm).length, 10);
    assert.match(compact, /20 earlier fixed issues left out/);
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

  test('writes a readable summary: what changed, then what is still open', () => {
    const text = formatSummary(log, second);
    assert.match(text, /Issues:  3 raised, 1 fixed, 0 accepted, 2 open/);
    assert.match(
      text,
      /Changed in this update\n-+\nAI-001  FIXED     High      No signature check\n {8}src\/app\.ts:7\n {8}Fixed in a1b2c3d: add guard\n\nAI-003  OPEN/,
    );
    assert.match(text, /Still open from earlier\n-+\nAI-002  OPEN      Low       Weak name/);
  });

  test('removes raw data that GitHub copied from a commit message', () => {
    const message = `${formatSummary(log, first)}\n\n${formatBlock(first)}`;
    const prefilled = `Notes.\r\n\r\n${message.replaceAll('\n', '\r\n')}\r\n`;
    const text = describe(prefilled, log);
    assert.doesNotMatch(text, /AI-REVIEW-DATA|AI REVIEW SUMMARY|Still open from earlier/);
    assert.ok(text.startsWith(`Notes.\n\n${START}`));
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
