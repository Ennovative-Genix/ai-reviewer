import { failure, parseJson, run } from './spawn.mjs';

export const name = 'Antigravity';

/** Plan mode in a sandbox, with Antigravity's own permission checks left on. */
export async function review({ bin, model, prompt, schema, stateDir, timeout }) {
  const args = [
    '-p', prompt,
    '--mode', 'plan',
    '--sandbox',
    '--disable-slash-commands',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
    '--add-dir', stateDir,
    '--print-timeout', `${Math.ceil(timeout / 1000)}s`,
    ...(model ? ['--model', model] : []),
  ];
  const output = await run(bin, args, { timeout });
  const result = parseJson(output.stdout);
  if (output.code !== 0 || result?.status !== 'SUCCESS' || !result.structured_output) {
    throw failure(name, result?.error || result?.response, output);
  }
  return result.structured_output;
}
