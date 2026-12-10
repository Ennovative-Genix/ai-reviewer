/** A list the developer moves through with the arrow keys. Needs a real terminal. */
import readline from 'node:readline';

export const canSelect = () => Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);

/**
 * Shows `options` ({ label, color?, value }) and resolves to the chosen one, or to null when the
 * developer cancels with Esc, q or Ctrl+C. The list is removed from the screen afterwards.
 */
export function choose(title, options, { initial = 0, output = process.stdout } = {}) {
  const { stdin } = process;
  return new Promise((resolve) => {
    let index = Math.min(initial, options.length - 1);
    let drawn = 0;
    const fit = (text) => {
      const width = Math.max(20, (output.columns || 100) - 1);
      return text.length > width ? `${text.slice(0, width - 1)}…` : text;
    };
    const clear = () => drawn && output.write(`\x1b[${drawn}A\r\x1b[J`);

    const draw = () => {
      clear();
      const rows = options.map((option, i) => {
        const row = fit(`${i === index ? '❯' : ' '} ${option.label}`);
        return i === index ? `\x1b[7m${row}\x1b[0m` : option.color ? `\x1b[${option.color}m${row}\x1b[0m` : row;
      });
      const lines = [`\x1b[1m${fit(title)}\x1b[0m`, ...rows, '\x1b[2m↑/↓ move · Enter select · Esc back\x1b[0m'];
      output.write(`${lines.join('\n')}\n`);
      drawn = lines.length;
    };

    const finish = (value) => {
      stdin.off('keypress', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      clear();
      output.write('\x1b[?25h');
      resolve(value);
    };

    function onKey(_, key = {}) {
      if (key.name === 'up' || key.name === 'k') index = (index + options.length - 1) % options.length;
      else if (key.name === 'down' || key.name === 'j') index = (index + 1) % options.length;
      else if (key.name === 'return' || key.name === 'enter') return finish(options[index]);
      else if (key.name === 'escape' || key.name === 'q' || (key.ctrl && key.name === 'c')) return finish(null);
      draw();
    }

    readline.emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    output.write('\x1b[?25l');
    stdin.on('keypress', onKey);
    draw();
  });
}
