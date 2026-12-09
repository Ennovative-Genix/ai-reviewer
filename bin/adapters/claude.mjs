import { failure, parseJson, run } from './spawn.mjs';

export const name = 'Claude';

/**
 * Applies fixes in the working tree. It can read, search and edit files, but run no commands
 * (so no git), and it works only inside the repository it is started in.
 */
export async function fix({ bin, model, instructions, timeout }) {
  const tools = 'Read,Grep,Glob,Edit,Write';
  const args = [
    '-p',
    '--output-format', 'json',
    '--tools', tools,
    '--allowedTools', tools,
    '--permission-mode', 'dontAsk',
    '--setting-sources', 'user',
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ];
  const output = await run(bin, args, { input: instructions, timeout });
  const result = parseJson(output.stdout);
  if (output.code !== 0 || result?.is_error) throw failure(name, result?.result, output);
  return String(result?.result ?? '').trim();
}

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
