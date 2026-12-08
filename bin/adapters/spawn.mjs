import { spawn } from 'node:child_process';

/**
 * Runs an AI CLI and collects its output. The process is killed after `timeout`, and the
 * promise settles even if a grandchild keeps the pipes open.
 */
export function run(bin, args, { input = '', timeout }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let grace;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);

    const finish = (code, signal) => {
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      if (timedOut || signal) return reject(new Error(`The review timed out or was stopped (${signal ?? 'timeout'}).`));
      resolve({ code, stdout, stderr });
    };

    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${bin}: ${error.message}`));
    });
    child.on('exit', (code, signal) => (grace = setTimeout(finish, 2000, code, signal)));
    child.on('close', finish);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function failure(tool, detail, { code, stdout, stderr }) {
  const text = detail || stderr.trim() || stdout.trim() || `exit code ${code}`;
  return new Error(`${tool} did not return a review: ${String(text).slice(0, 800)}`);
}
