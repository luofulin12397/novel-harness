import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRuntime } from './runtime-check.mjs';

// 固定合成输入。此命令不接受书稿、模型、路径或自定义启动参数。
export const prompt = '只输出下一句的修订结果，不加引号、说明或标记，不调用任何工具。把“夜里，车站只剩两盏灯。”中的“两盏”改成“一盏”，保留标点。';
export const args = [
  'exec','-i','-u','novel','-w','/tmp','novel-runtime',
  'env','-u','OPENAI_API_KEY','-u','CODEX_API_KEY','-u','OPENAI_BASE_URL',
  'timeout','-k','5s','90s','codex','--no-daemon','--ask-for-approval','never',
  'exec','--ignore-user-config','--ephemeral','--skip-git-repo-check',
  '--sandbox','read-only','--no-subagents','--no-read-memories','--web-search','disabled',
  '--disable','shell_tool','--disable','apps','--disable','plugins','--disable','hooks',
  '--disable','multi_agent_v2','--json','-',
];

function execute(argv) {
  return spawnSync('docker',argv,{shell:false,windowsHide:true,input:prompt+'\n',
    encoding:'utf8',timeout:105000,maxBuffer:1024*1024});
}

export function probeCodex(check, run = execute) {
  if (check.state !== 'inspected' || check.codex !== 'chatgpt') return {state:'blocked'};
  const start = performance.now();
  const result = run(args);
  const elapsedMs = Math.round(performance.now()-start);
  return evaluateTurn(result,elapsedMs);
}

export function evaluateTurn(result,elapsedMs,accept = text=>text === '夜里，车站只剩一盏灯。') {
  let threadObserved = false, turnStarted = false, finished = false, matched = false;
  let failed = false, unexpectedItem = false, invalid = false;
  for (const line of (result.stdout ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { invalid = true; continue; }
    if (typeof event?.type !== 'string' || finished) { invalid = true; continue; }
    switch (event.type) {
      case 'thread.started':
        if (threadObserved || !event.thread_id) invalid = true;
        threadObserved = true;
        break;
      case 'turn.started':
        if (!threadObserved || turnStarted) invalid = true;
        turnStarted = true;
        break;
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        if (!turnStarted) invalid = true;
        if (!['agent_message','reasoning'].includes(event.item?.type)) unexpectedItem = true;
        if (event.type === 'item.completed' && event.item?.type === 'agent_message')
          matched = typeof event.item.text === 'string' && accept(event.item.text.trim());
        break;
      case 'turn.completed':
        if (!turnStarted) invalid = true;
        finished = true;
        break;
      case 'turn.failed':
      case 'error':
        failed = true;
        break;
      default: invalid = true;
    }
  }
  // Docker 客户端中断不能证明运行端没接单，绝不自动重发。
  const state = unexpectedItem ? 'unexpected-item'
    : result.error || [124,137,null].includes(result.status) ? 'unknown'
    : failed || result.status !== 0 ? 'failed'
    : invalid || !finished || !threadObserved || !turnStarted ? 'incomplete'
    : matched ? 'completed' : 'reply-mismatch';
  return {state,threadObserved,turnStarted,finished,elapsedMs,exitCode:result.status};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = checkRuntime();
  const probe = probeCodex(check);
  console.log(JSON.stringify({check,probe}));
  if (probe.state !== 'completed') process.exitCode = 1;
}
