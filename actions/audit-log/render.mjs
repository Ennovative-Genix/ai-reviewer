/**
 * Writes the review history held in a pull request's commit messages into its description.
 * Run by action.yml. Only the part between the two markers is replaced.
 *
 * The commit messages can be written by anyone who can push, so the result informs reviewers
 * and is not a gate.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isBlocker, latest, numberIssues, parseLogs, stripBlocks } from '../../bin/audit.mjs';

export const START = '<!-- ai-review:start -->';
export const STOP = '<!-- ai-review:end -->';
const MAX_BODY = 65000;
const SHOWN_FIXED = 10;
const SHOWN_PASSES = 5;
const DEFAULT_TIME_ZONE = 'Asia/Kolkata';
const ICONS = { Critical: '🔴', High: '🟠', Medium: '🟡', Low: '🔵' };
const STATUS = { open: '⏳ **Open**', fixed: '✅ **Fixed**', accepted: '⚪ **Accepted**' };

const BREAK = '​';
// A description acts on what it contains: HTML, links, mentions, and "fixes #12", which closes issue 12.
const escapeText = (text) =>
  text
    .replaceAll('\\', '\\\\') // a trailing backslash would swallow the next table border
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('[', '\\[')
    .replaceAll('@', `@${BREAK}`)
    .replace(/#(?=\d)/g, `#${BREAK}`)
    .replace(/\bGH-(?=\d)/gi, `GH-${BREAK}`);

/** Keeps `inline code` readable, and shows everything else as plain text. */
function safe(value = '') {
  const text = value.includes('``') ? value.replaceAll('`', '') : value;
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 ? part.replaceAll('<!--', '<! --') : escapeText(part.replaceAll('`', "'"))))
    .join('');
}

const code = (value) => `\`${value.replaceAll('`', '').replaceAll('<!--', '<! --')}\``;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const details = (summary, lines) => ['<details>', `<summary>${summary}</summary>`, '', ...lines, '', '</details>'];
const row = (...cells) => `| ${cells.join(' | ')} |`;

function formatTime(iso, timeZone) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const formatIn = (zone) => new Intl.DateTimeFormat('en-IN', { ...options, timeZone: zone, timeZoneName: 'short' });
  let format;
  try {
    format = formatIn(timeZone);
  } catch {
    format = formatIn('UTC'); // an unknown time zone name
  }
  const part = Object.fromEntries(format.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${part.timeZoneName}`;
}

/** `compact` leaves out the older entries, for a description close to GitHub's size limit. */
export function render({ passes, issues }, { compact = false, branch, base, timeZone = DEFAULT_TIME_ZONE } = {}) {
  const passNumber = new Map(passes.map((pass, index) => [pass.id, index + 1]));
  const numberOf = (passId) => passNumber.get(passId) ?? '?';
  const numbered = numberIssues(issues).map((issue) => ({
    ...issue,
    status: latest(issue).status,
    found: numberOf(issue.events[0].pass),
  }));
  const withStatus = (status) => numbered.filter((issue) => issue.status === status);
  const [open, fixed, accepted] = ['open', 'fixed', 'accepted'].map(withStatus);
  const blockers = open.filter(isBlocker).length;
  const later = numbered.filter((issue) => issue.found > 1);
  const failed = passes.filter((pass) => pass.error).length;

  const header = [
    '# AI Local Code Review Audit Log',
    [
      branch && `**Branch:** ${code(branch)}`,
      base && `**Base:** ${code(base)}`,
      passes.length && `**Last Recorded Run:** ${formatTime(passes.at(-1).at, timeZone)}`,
    ]
      .filter(Boolean)
      .join(' | ') + '  ',
    `**Review Passes:** ${passes.length} | **Final Gate Status:** ` +
      (blockers
        ? `⛔ ${plural(blockers, 'Unresolved Blocker')}`
        : failed
          ? '⚠️ Review Incomplete'
          : '✅ Ready for Human Review (0 Unresolved Blockers)') +
      (failed ? '  ' : ''),
    ...(failed ? [`⚠️ **${plural(failed, 'review run')} failed.** That code was pushed without an AI review.`] : []),
  ];

  const openBySeverity = ['Critical', 'High', 'Medium', 'Low']
    .map((severity) => [severity, open.filter((issue) => issue.severity === severity).length])
    .filter(([, n]) => n)
    .map(([severity, n]) => `${n} ${severity}`)
    .join(', ');
  const metric = (name, count, note) => row(`**${name}**`, count, count ? note : '—');
  const scorecard = [
    '### Summary Scorecard',
    row('Metric', 'Count', 'Details'),
    row(':---', ':---:', ':---'),
    metric('Total Issues Raised', numbered.length, `${numbered.length - later.length} in Pass 1, ${later.length} in later passes`),
    metric('Fixed & Verified', fixed.length, 'Confirmed resolved in a later AI pass'),
    metric("Accepted (Won't Fix)", accepted.length, 'Developer justification logged for reviewer sign-off'),
    metric(
      'New Issues After Pass 1',
      later.length,
      `Found in re-reviews (${later.filter((issue) => issue.status === 'fixed').length} since fixed)`,
    ),
    metric('Open / Remaining', open.length, openBySeverity),
  ];

  const resolution = (issue) => {
    const event = latest(issue);
    if (event.status === 'accepted') return `**Dev Note (${safe(event.by || 'developer')}):** ${safe(event.reason)}`;
    if (event.status === 'open') return '—';
    const change = event.commit ? `${safe(event.subject || 'Changed')} (${safe(event.commit)}). ` : '';
    return `${change}Verified in Pass ${numberOf(event.pass)}.`;
  };
  // In a compact ledger only the most recently fixed rows stay.
  const dropped = new Set(
    compact ? [...fixed].sort((a, b) => Date.parse(latest(b).at) - Date.parse(latest(a).at)).slice(SHOWN_FIXED) : [],
  );
  const table = [
    row('ID', 'Severity', 'Location', 'Issue Raised by AI', 'Pass Found', 'Current Status', 'Dev Action / Resolution Commit'),
    row(':---', ':---', ':---', ':---', ':---:', ':---', ':---'),
    ...numbered
      .filter((issue) => !dropped.has(issue))
      .map((i) =>
        row(
          `**${i.id}**`,
          `${ICONS[i.severity]} ${i.severity}`,
          code(`${i.file}:${i.line}`),
          safe(i.title),
          `Pass ${i.found}`,
          STATUS[i.status],
          resolution(i),
        ),
      ),
    ...(dropped.size ? ['', `_${plural(dropped.size, 'earlier fixed issue')} left out to fit the description._`] : []),
  ];
  const ledger = ['### Issue Lifecycle Ledger', ...(numbered.length ? table : ['No issues recorded.'])];

  const passSection = (pass) => {
    const number = passNumber.get(pass.id);
    const heading = (title) => [
      `#### Pass ${number}: ${title} (${code(`commit ${pass.commit}`)})`,
      `_${safe(pass.by)} · ${formatTime(pass.at, timeZone)}_`,
      '',
    ];
    if (pass.error) {
      return [...heading('AI Review Failed'), `* **Not reviewed:** ${safe(pass.error)}`, ''].join('\n');
    }
    const flagged = [];
    const verified = [];
    const skipped = [];
    const reopened = [];
    for (const issue of numbered) {
      issue.events.forEach((event, index) => {
        if (event.pass !== pass.id) return;
        if (index === 0) flagged.push(`\`${issue.id}\` (${issue.severity})`);
        else if (event.status === 'open') reopened.push(`\`${issue.id}\``);
        if (event.status === 'fixed') verified.push(`\`${issue.id}\``);
        if (event.status === 'accepted') skipped.push(`\`${issue.id}\``);
      });
    }
    // Where each issue stood when this pass ended.
    const stillOpen = numbered.filter(
      (issue) => issue.events.filter((event) => numberOf(event.pass) <= number).at(-1)?.status === 'open',
    );
    const blocking = stillOpen.filter(isBlocker).length;
    const result = blocking
      ? `${plural(blocking, 'blocker')} open, ${plural(stillOpen.length - blocking, 'other issue')} open.`
      : stillOpen.length
        ? `No blockers; ${plural(stillOpen.length, 'issue')} open.`
        : 'No open issues.';
    const item = (label, ids) => (ids.length ? [`* **${label}:** ${ids.join(', ')}`] : []);
    return [
      ...heading(number === 1 ? 'Initial Local Scan' : 'Re-Review'),
      ...item('Verified Fixed', verified),
      ...item('Accepted (Skipped)', skipped),
      ...item('Reopened', reopened),
      `* **${number === 1 ? 'Raised' : 'New Issues Flagged'}:** ${flagged.join(', ') || 'None'}`,
      `* **Result:** ${result}`,
      '',
    ].join('\n');
  };
  const older = passes.slice(0, -SHOWN_PASSES);

  return [
    ...header,
    '',
    '---',
    '',
    ...scorecard,
    '',
    '---',
    '',
    ...ledger,
    '',
    '---',
    '',
    '### Chronological Review Passes',
    '',
    ...(older.length && !compact ? [...details(`Older passes (${older.length})`, older.map(passSection)), ''] : []),
    ...passes.slice(-SHOWN_PASSES).map(passSection),
    '<sub>From the local pre-push review. A review that changes nothing adds no pass.</sub>',
  ].join('\n');
}

/** Puts `content` between the markers, adding them at the end of the description the first time. */
export function splice(body, content) {
  const block = `${START}\n${content}\n${STOP}`;
  const from = body.indexOf(START);
  const to = from === -1 ? -1 : body.indexOf(STOP, from);
  if (to !== -1) return body.slice(0, from) + block + body.slice(to + STOP.length);
  return body.trim() ? `${body.trimEnd()}\n\n${block}` : block;
}

export function describe(body, log, options = {}) {
  const written = stripBlocks(body);
  const full = splice(written, render(log, options));
  if (full.length <= MAX_BODY) return full;
  const compact = splice(written, render(log, { ...options, compact: true }));
  return compact.length <= MAX_BODY ? compact : body;
}

async function main() {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const messages = execFileSync('git', ['log', '--format=%B', `${pr.base.sha}..${pr.head.sha}`], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  const log = parseLogs(messages);
  if (!log.issues.length && !log.passes.some((pass) => pass.error)) {
    return console.log('No review history in these commits.');
  }

  const url = `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/pulls/${pr.number}`;
  const request = async (options = {}) => {
    const response = await fetch(url, {
      ...options,
      headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
    return response.json();
  };
  // Read the description now: the one in the event may be older than the author's last edit.
  const body = (await request()).body ?? '';
  const updated = describe(body, log, {
    branch: pr.head.ref,
    base: pr.base.ref,
    timeZone: process.env.REVIEW_TIMEZONE || DEFAULT_TIME_ZONE,
  });
  if (updated === body) return console.log('The description is up to date, or too long to add to.');
  await request({ method: 'PATCH', body: JSON.stringify({ body: updated }) });
  console.log('Description updated.');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
