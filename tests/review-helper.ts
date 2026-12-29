import { runCli } from '../src/index.js';

export async function invoke(root: string, ...args: string[]) {
  let output = '';
  const code = await runCli(['node', 'novel', '--book', root, '--json', ...args], {
    stdout: (s) => {
      output += s;
    },
    stderr: (s) => {
      output += s;
    },
  });
  return { code, data: JSON.parse(output) };
}

export async function signOff(root: string, id: string) {
  for (const args of [
    ['review', 'finalize', '--chapter', id, '--complete', 'consistency,reader,delta'],
    ['gate', 'approve', '--target', id],
  ]) {
    const r = await invoke(root, ...args);
    if (r.code) throw Error(JSON.stringify(r.data));
  }
}
