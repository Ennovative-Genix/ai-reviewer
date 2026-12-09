/** Loads the review skill: SKILL.md in the install folder, or the file set with `aireview.skillFile`. */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'SKILL.md');
const HOW_TO_SET = 'Use another file with `install.sh --skill-file /path/to/skill.md`.';

export function loadSkill(config) {
  const configured = config('aireview.skillFile');
  const file = configured ? configured.replace(/^~(?=\/)/, homedir()) : DEFAULT_FILE;
  // A relative path would be read from the repository under review.
  if (!path.isAbsolute(file)) throw new Error(`The skill file path ${file} is not absolute. ${HOW_TO_SET}`);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`The skill file ${file} does not exist. ${HOW_TO_SET}`);
  }
  return { text: readFileSync(file, 'utf8'), source: file };
}
