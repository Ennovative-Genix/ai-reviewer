import { failure, parseJson, run } from './spawn.mjs';

export const name = 'Claude';

/** Read-only tools, no MCP servers, and none of the reviewed repo's settings or hooks. */
export async function review({ bin, model, instructions, schema, stateDir, timeout }) {
  const args = [
    '-p',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
    '--add-dir', stateDir,
    '--tools', 'Read,Grep,Glob',
    '--permission-mode', 'dontAsk',
    '--setting-sources', 'user',
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ];
  const output = await run(bin, args, { input: instructions, timeout });
  const result = parseJson(output.stdout);
  if (output.code !== 0 || result?.is_error || !result?.structured_output) {
    throw failure(name, result?.result, output);
  }
  return result.structured_output;
}
