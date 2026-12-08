import { failure, parseJson, run } from './spawn.mjs';

export const name = 'Cursor';

/** Cursor has no schema flag, so the JSON object is taken out of its text answer. */
export function extractJson(text) {
  const start = String(text).indexOf('{');
  const end = String(text).lastIndexOf('}');
  return start === -1 ? null : parseJson(String(text).slice(start, end + 1));
}

/** Ask mode is read-only, and no flag that approves actions is passed. */
export async function review({ bin, model, prompt, timeout }) {
  const args = [
    '-p',
    '--mode', 'ask',
    '--trust',
    '--output-format', 'json',
    ...(model ? ['--model', model] : []),
    prompt,
  ];
  const output = await run(bin, args, { timeout });
  const result = parseJson(output.stdout);
  const review = extractJson(result?.result ?? '');
  if (output.code !== 0 || result?.is_error || !review) {
    throw failure(name, result?.result, output);
  }
  return review;
}
