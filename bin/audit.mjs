/**
 * The review audit log: what the AI raised and what became of it. It travels in commit messages,
 * so that every developer on a branch, and the GitHub action that renders it, read the same data.
 *
 *   passes: [{ id, commit, at, by }]
 *   issues: [{ key, severity, file, line, lineHash, lineCount, title, events }]
 *   events: [{ pass, status: open | fixed | accepted, at, by?, reason?, commit?, subject? }]
 *
 * An issue's current status is its latest event.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
const STATUSES = ['open', 'fixed', 'accepted'];
const BEGIN = '-----BEGIN AI-REVIEW-DATA-----';
const END = '-----END AI-REVIEW-DATA-----';
const MAX_TEXT = 500;

// Model output goes to a terminal and into a commit message: drop control characters.
export const clean = (value) => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trim();
export const oneLine = (value) => clean(value).replace(/\s+/g, ' ').replaceAll('|', '/');
export const hash = (...parts) => createHash('sha1').update(parts.join('\0')).digest('hex');

export const emptyLog = () => ({ passes: [], issues: [] });
export const latest = (issue) => issue.events[issue.events.length - 1];

// ---------------------------------------------------------------- offending lines

const lineHashOf = (line) => hash(oneLine(line)).slice(0, 12);
const countLines = (content, lineHash) => content.split('\n').filter((line) => lineHashOf(line) === lineHash).length;

/** Identifies the offending line without copying the code into the log. */
export function lineInfo(content, code) {
  if (content === null || !oneLine(code)) return { lineHash: '', lineCount: 0 };
  const lineHash = lineHashOf(code);
  return { lineHash, lineCount: countLines(content, lineHash) };
}

/** Whether an offending line was removed or changed. `content` is null when the file is gone. */
function isGone({ lineHash, lineCount }, content) {
  if (!lineHash) return false;
  return content === null || countLines(content, lineHash) < lineCount;
}

// ---------------------------------------------------------------- reading and combining

const text = (value) => oneLine(value).slice(0, MAX_TEXT);
const validDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const optional = (object, keys) =>
  Object.fromEntries(keys.filter((key) => typeof object[key] === 'string').map((key) => [key, text(object[key])]));

/** Commit messages can be written by hand: keep only what has the expected shape. */
function sanitise(data) {
  if (data?.v !== 1 || !Array.isArray(data.passes) || !Array.isArray(data.issues)) return emptyLog();
  const passes = data.passes
    .filter((p) => typeof p?.id === 'string' && validDate(p.at))
    .map((p) => ({ id: text(p.id), commit: text(p.commit), at: p.at, by: text(p.by) }));
  const issues = data.issues.flatMap((issue) => {
    if (typeof issue?.key !== 'string' || !SEVERITIES.includes(issue.severity) || !Array.isArray(issue.events)) return [];
    const events = issue.events
      .filter((e) => STATUSES.includes(e?.status) && typeof e.pass === 'string' && validDate(e.at))
      .map((e) => ({ pass: text(e.pass), status: e.status, at: e.at, ...optional(e, ['by', 'reason', 'commit', 'subject']) }));
    if (!events.length) return [];
    return [
      {
        key: text(issue.key),
        severity: issue.severity,
        file: text(issue.file),
        line: Number.isInteger(issue.line) ? issue.line : 1,
        lineHash: text(issue.lineHash),
        lineCount: Number.isInteger(issue.lineCount) ? issue.lineCount : 0,
        title: text(issue.title),
        events,
      },
    ];
  });
  return { passes, issues };
}

const eventId = (event) => [event.pass, event.status, event.at].join(' ');
const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at);

export function merge(...logs) {
  const passes = new Map();
  const issues = new Map();
  for (const log of logs) {
    for (const pass of log.passes) {
      if (!passes.has(pass.id) || byTime(pass, passes.get(pass.id)) < 0) passes.set(pass.id, pass);
    }
    for (const issue of log.issues) {
      const known = issues.get(issue.key) ?? { ...issue, events: [] };
      const events = new Map([...known.events, ...issue.events].map((event) => [eventId(event), event]));
      issues.set(issue.key, { ...known, events: [...events.values()].sort(byTime) });
    }
  }
  return { passes: [...passes.values()].sort(byTime), issues: [...issues.values()] };
}

/** Reads every data block in a stretch of commit messages. */
export function parseLogs(messages) {
  const logs = [];
  for (const [, json] of messages.matchAll(new RegExp(`^${BEGIN}\\r?\\n([\\s\\S]*?)\\r?\\n${END}`, 'gm'))) {
    try {
      logs.push(sanitise(JSON.parse(json)));
    } catch {
      // A block that was edited by hand and no longer parses is left out.
    }
  }
  return merge(...logs);
}

export const formatBlock = (log) => `${BEGIN}\n${JSON.stringify({ v: 1, ...log })}\n${END}`;

/** The part of `log` that `recorded` does not hold yet. */
export function subtract(log, recorded) {
  const passes = new Set(recorded.passes.map((pass) => pass.id));
  const events = new Set(recorded.issues.flatMap((issue) => issue.events.map((event) => `${issue.key} ${eventId(event)}`)));
  return {
    passes: log.passes.filter((pass) => !passes.has(pass.id)),
    issues: log.issues.flatMap((issue) => {
      const added = issue.events.filter((event) => !events.has(`${issue.key} ${eventId(event)}`));
      return added.length ? [{ ...issue, events: added }] : [];
    }),
  };
}

// ---------------------------------------------------------------- recording a review

/**
 * What one review adds to `known`. Each finding is { key, severity, file, line, lineHash, lineCount,
 * title, accepted: { by, reason } | null }. A known issue counts as fixed only when the review no
 * longer reports it and its offending line is gone: a review can miss things, or not look there.
 */
export function addPass(known, { pass, findings, contentOf, at }) {
  const unmatched = new Map(known.issues.map((issue) => [issue.key, issue]));
  const unique = [...new Map(findings.map((finding) => [finding.key, finding])).values()];
  const matches = new Map();
  const take = (finding, issue) => {
    if (!issue) return;
    matches.set(finding, issue);
    unmatched.delete(issue.key);
  };
  for (const finding of unique) take(finding, unmatched.get(finding.key));
  // The AI may file the same problem under another category, which changes its key.
  for (const finding of unique.filter((f) => !matches.has(f) && f.lineHash)) {
    take(finding, [...unmatched.values()].find((i) => i.file === finding.file && i.lineHash === finding.lineHash));
  }

  const issues = [];
  const add = (issue, status, details) =>
    issues.push({ ...issue, events: [{ pass: pass.id, status, at, ...details }] });

  for (const finding of unique) {
    const { accepted, ...described } = finding;
    const issue = matches.get(finding);
    const status = accepted ? 'accepted' : 'open';
    if (!issue || latest(issue).status !== status) {
      add(issue ?? described, status, accepted ? { by: accepted.by, reason: accepted.reason } : {});
    }
  }
  for (const issue of unmatched.values()) {
    if (latest(issue).status !== 'fixed' && isGone(issue, contentOf(issue.file))) add(issue, 'fixed', {});
  }
  return { passes: [{ ...pass, at }], issues };
}

// ---------------------------------------------------------------- reviews not pushed yet

function readStore(file) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  } catch {
    return {};
  }
}

export const loadUnpushed = (file, branch) => readStore(file)[branch] ?? emptyLog();

/** Keeps `log` for the branch until it is pushed, or forgets the branch when `log` is null. */
export function saveUnpushed(file, branch, log) {
  const store = readStore(file);
  if (log) store[branch] = log;
  else delete store[branch];
  writeFileSync(file, JSON.stringify(store, null, 2));
}
