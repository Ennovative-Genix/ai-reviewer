/** Loads the review skill from the local file chosen at install time. */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const HOW_TO_SET = 'Set it with `git config --global aireview.skillFile /path/to/skills.md`.';

export function loadSkill(config) {
  const configured = config('aireview.skillFile');
  if (!configured) throw new Error(`No review skill file is configured. ${HOW_TO_SET}`);
  const file = configured.replace(/^~(?=\/)/, homedir());
  // A relative path would be read from the repository under review.
  if (!path.isAbsolute(file)) throw new Error(`The skill file path ${file} is not absolute. ${HOW_TO_SET}`);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`The skill file ${file} does not exist. ${HOW_TO_SET}`);
  }
  return { text: readFileSync(file, 'utf8'), source: file };
}
