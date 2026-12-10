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
import { latest, parseLogs } from '../../bin/audit.mjs';

export const START = '<!-- ai-review:start -->';
export const STOP = '<!-- ai-review:end -->';
const MAX_BODY = 65000;
const SHOWN_FIXED = 10;
const SHOWN_PASSES = 5;

const BREAK = '​';
// A description acts on what it contains: HTML, links, mentions, and "fixes #12", which closes issue 12.
const escapeText = (text) =>
  text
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
const section = (title, lines) => (lines.length ? ['', `### ${title}`, ...lines] : []);

/** `compact` leaves out the older entries, for a description close to GitHub's size limit. */
export function render({ passes, issues }, { compact = false } = {}) {
  const passNumber = new Map(passes.map((pass, index) => [pass.id, index + 1]));
  const lastPass = passes.at(-1);
  const numbered = [...issues]
    .sort((a, b) => Date.parse(a.events[0].at) - Date.parse(b.events[0].at))
    .map((issue, index) => ({ ...issue, number: index + 1, status: latest(issue).status }));
  const count = (status) => numbered.filter((issue) => issue.status === status).length;
  const blockers = numbered.filter((i) => i.status === 'open' && ['High', 'Critical'].includes(i.severity)).length;

  // "AI-1" rather than "#1", which GitHub would turn into a link to issue 1.
  const head = (i) =>
    `- **AI-${i.number} ${i.severity}:** ${safe(i.title).replace(/\.$/, '')} (${code(`${i.file}:${i.line}`)}).`;
  const outcome = (issue) => {
    const event = latest(issue);
    if (event.status === 'fixed') {
      if (!event.commit) return 'Fixed.';
      return `Fixed in ${safe(event.commit)}${event.subject ? `, "${safe(event.subject)}"` : ''}.`;
    }
    if (event.status === 'accepted') return `Accepted by ${safe(event.by || 'a developer')}: "${safe(event.reason)}"`;
    return 'Open.';
  };
  const line = (issue) => `${head(issue)} ${outcome(issue)}`;

  const isNew = (issue) => issue.events[0].pass === lastPass?.id;
  const older = numbered.filter((issue) => !isNew(issue));
  const open = older.filter((issue) => issue.status === 'open');
  const fixed = older
    .filter((issue) => issue.status === 'fixed')
    .sort((a, b) => Date.parse(latest(b).at) - Date.parse(latest(a).at));
  const accepted = older.filter((issue) => issue.status === 'accepted');
  const earlierFixed = fixed.slice(SHOWN_FIXED);

  const passLine = (pass) => {
    const events = numbered.flatMap((issue) => issue.events.map((event, index) => ({ ...event, first: index === 0 })));
    const mine = events.filter((event) => event.pass === pass.id);
    const changes = [
      [mine.filter((e) => e.first).length, 'new'],
      [mine.filter((e) => e.status === 'fixed').length, 'fixed'],
      [mine.filter((e) => e.status === 'accepted').length, 'accepted'],
    ]
      .filter(([n]) => n)
      .map(([n, what]) => `${n} ${what}`);
    const when = new Date(pass.at).toISOString().slice(0, 16).replace('T', ' ');
    return `- Pass ${passNumber.get(pass.id)}, ${safe(pass.by)}, ${safe(pass.commit)}, ${when} UTC: ${changes.join(', ') || 'no changes'}`;
  };
  const recent = passes.slice(-SHOWN_PASSES).reverse().map(passLine);
  const rest = passes.slice(0, -SHOWN_PASSES).reverse();

  return [
    '## AI review',
    `${plural(passes.length, 'pass', 'passes')} · ${numbered.length} raised: ${count('fixed')} fixed, ` +
      `${count('accepted')} accepted, ${count('open')} open · ` +
      (blockers ? `**${plural(blockers, 'open blocker')}**` : 'no open blockers'),
    ...section('New in the latest pass', numbered.filter(isNew).map(line)),
    ...section('Open', open.map((i) => `${line(i)} Raised in pass ${passNumber.get(i.events[0].pass) ?? '?'}.`)),
    ...section('Fixed', [
      ...fixed.slice(0, SHOWN_FIXED).map(line),
      ...(earlierFixed.length && !compact ? ['', ...details(`Fixed earlier (${earlierFixed.length})`, earlierFixed.map(line))] : []),
    ]),
    ...section('Accepted', accepted.map(line)),
    '',
    ...details(`Passes (${passes.length})`, [
      ...recent,
      ...(rest.length && !compact ? ['', ...details(`Older passes (${rest.length})`, rest.map(passLine))] : []),
    ]),
    '',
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

export function describe(body, log) {
  const full = splice(body, render(log));
  if (full.length <= MAX_BODY) return full;
  const compact = splice(body, render(log, { compact: true }));
  return compact.length <= MAX_BODY ? compact : body;
}

async function main() {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const messages = execFileSync('git', ['log', '--format=%B', `${pr.base.sha}..${pr.head.sha}`], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  const log = parseLogs(messages);
  if (!log.issues.length) return console.log('No review history in these commits.');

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
  const updated = describe(body, log);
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
