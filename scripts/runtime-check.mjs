import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const workspace = '/workspace/novel-harness';
const files = ['package-lock.json','scripts/runtime-check.mjs','dist/cli/index.js',
  'dist/mcp/server.js','dist/domain/edit-permission.js','dist/studio/handoff.js'];

// 固定字段和挂载目的地。不能把完整 inspect、环境变量或登录信息写入报告。
function mount(path, readOnly = false) {
  const value = readOnly ? '{{if not .RW}}ro{{else}}rw{{end}}' : '{{.Type}}';
  return '{{range .Mounts}}{{if eq .Destination "'+path+'"}}'+value+'{{end}}{{end}}';
}
const format = ['{{.State.Status}}','{{index .Config.Labels "com.docker.compose.service"}}',
  '{{.Config.User}}','{{.HostConfig.Privileged}}',mount(workspace),mount(workspace+'/node_modules'),
  mount(workspace+'/dist'),mount('/home/novel/.codex'),mount('/home/novel/.gemini'),
  mount('/home/novel/.config/herdr-core/templates',true)].join('|');

function docker(args) {
  return spawnSync('docker',args,{encoding:'utf8',shell:false,windowsHide:true,
    timeout:12000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
}

function localDigest() {
  return files.map(file=>createHash('sha256').update(readFileSync(resolve(root,file))).digest('hex'));
}

// 只输出固定顺序的摘要或错误码。文件名由宿主清单提供，不回显容器输出。
const probe = `
  const results = process.argv.slice(1).map(file => {
    try {
      const bytes = require('node:fs').readFileSync(file);
      return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    } catch (error) { return error.code || 'UNKNOWN'; }
  });
  process.stdout.write(JSON.stringify(results));
`;

function login(result, vendor) {
  const output = [result.stdout,result.stderr].join('\n').replace(/\x1b\[[0-9;]*m/g,'');
  if (/not logged in|not authenticated|signed out/i.test(output)) return 'signed-out';
  if (result.status !== 0 || /api[ _-]?key/i.test(output)) return 'unknown';
  if (vendor === 'codex' && /^Logged in using ChatGPT\s*$/im.test(output)) return 'chatgpt';
  if (vendor === 'agy' && /^(?:logged in as|authenticated as)\s+\S+/im.test(output)) return 'signed-in';
  return 'unknown';
}

function agyStatus(result) {
  const agy = login(result,'agy');
  if (agy !== 'unknown') return {agy};
  const output = [result.stdout,result.stderr].join('\n');
  const agyReason = result.error?.code === 'ETIMEDOUT' ? 'timeout'
    : /unknown (flag|option|command)|unrecognized (option|argument)|flag provided but not defined/i.test(output) ? 'unsupported-status'
    : /executable file not found|command not found/i.test(output) ? 'not-found'
    : result.status !== 0 ? 'command-failed' : 'unrecognized-output';
  return {agy,agyReason};
}

export function checkRuntime(run = docker, digest) {
  const info = run(['inspect','--type','container','--format',format,'novel-runtime']);
  if (info.status !== 0) {
    const error = info.stderr ?? '';
    const state = info.error?.code === 'ENOENT' ? 'no-docker'
      : info.error?.code === 'ETIMEDOUT' ? 'timeout'
      : /permission denied|access is denied|拒绝访问/i.test(error) ? 'docker-denied'
      : /no such (object|container)/i.test(error) ? 'missing' : 'unreachable';
    return {state};
  }
  const [status,...fields] = info.stdout.trim().split('|');
  if (status !== 'running') return {state:'stopped'};
  if (fields.join('|') !== 'novel-runtime|novel|false|bind|volume|volume|volume|volume|ro')
    return {state:'unexpected-config'};

  const exec = (...args) => run(['exec','-u','novel','novel-runtime',...args]);
  let expected;
  try { expected = digest ?? localDigest(); }
  catch { return {state:'local-build-missing'}; }
  // 容器内 dist 是独立卷。读取两端固定文件比对，不运行仓库中的 JS。
  const remote = exec('node','-e',probe,...files.map(file=>workspace+'/'+file));
  if (remote.error?.code === 'ETIMEDOUT') return {state:'remote-timeout'};
  if (remote.status !== 0) return {state:'remote-exec-failed',exitCode:remote.status};
  let values;
  try { values = JSON.parse(remote.stdout); }
  catch { return {state:'invalid-probe'}; }
  if (!Array.isArray(values) || values.length !== files.length) return {state:'invalid-probe'};
  const issues = [];
  for (const [i,file] of files.entries()) {
    const value = values[i];
    if (typeof value !== 'string') return {state:'invalid-probe'};
    if (/^[0-9a-f]{64}$/.test(value)) {
      if (value !== expected[i]) issues.push({file,reason:'different'});
    } else {
      const reason = ['ENOENT','EACCES','EPERM','ENOTDIR','EISDIR','EIO'].includes(value) ? value : 'unknown';
      issues.push({file,reason});
    }
  }
  if (issues.length) {
    const unreadable = issues.some(issue=>issue.reason !== 'different');
    return {state:unreadable ? 'remote-build-unreadable' : 'build-mismatch',issues};
  }
  return {
    state:'inspected',
    herdr:exec('hc','--version').status === 0 ? 'available' : 'unknown',
    codex:login(exec('codex','login','status'),'codex'),
    ...agyStatus(exec('agy','login','--status')),
  };
}

const explanations = {
  'no-docker':'找不到 Docker CLI。请在已安装 Docker Desktop 的宿主机运行。',
  timeout:'Docker 查询超时，容器状态未知。',
  'docker-denied':'当前终端无权访问 Docker。请在可运行 docker ps 的宿主机终端复查。容器状态未知。',
  unreachable:'无法取得 Docker 状态。请核对 Docker Desktop 和当前 Docker 上下文。',
  missing:'当前 Docker 上下文中没有 novel-runtime。',
  stopped:'novel-runtime 当前未处于运行状态。',
  'unexpected-config':'容器用户、服务标签、特权模式或挂载与预期不符。已停止检查。',
  'local-build-missing':'本机缺少构建文件。请先核对本机 npm run build 的结果。',
  'remote-exec-failed':'容器内 Node 探针执行失败，请先检查 docker exec -u novel novel-runtime node --version。',
  'remote-timeout':'容器内探针执行超时，尚未确认文件状态。',
  'invalid-probe':'容器内探针没有返回预期格式，尚未确认文件状态。',
  'remote-build-unreadable':'请查看 issues。ENOENT 表示文件缺失，EACCES 或 EPERM 表示无法访问，different 表示内容不同。',
  'build-mismatch':'两端抽检文件不一致。容器 dist 使用独立卷，请核对项目目录及两端构建。',
  inspected:'容器及抽检文件符合预期。登录状态不能证明后台接单或角色权限隔离。',
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = checkRuntime();
  console.log(JSON.stringify(report));
  console.log(explanations[report.state]);
  if (report.issues?.every(({file,reason})=>file.startsWith('dist/') && ['ENOENT','different'].includes(reason))) {
    console.log('仅容器构建产物缺失或不同。确认当前没有创作任务后，可在容器内更新构建并复查。');
    console.log('docker exec -u novel -w /workspace/novel-harness novel-runtime npm run build');
    console.log('npm.cmd run runtime:check');
  }
  if (report.state !== 'inspected' || report.herdr !== 'available' ||
      (report.codex !== 'chatgpt' && report.agy !== 'signed-in')) process.exitCode = 1;
}
