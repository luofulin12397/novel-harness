import type { StudioChapter } from '../../src/studio/snapshot';
import type { reviewPreview } from '../../src/studio/review';
import { api } from './operations';

type Preview = Awaited<ReturnType<typeof reviewPreview>>;
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
const span = ([a,b]: number[]) => '['+a+', '+b+')';
function pair(before: string, after: string, left: string, right: string, context?: [string,string]) {
  const row = element('div','');
  row.className = 'reviewPair';
  for (const [title,text] of [[left,before],[right,after]] as const) {
    const pane = element('section','');
    const pre = element('pre',text || '∅');
    if (context) pre.replaceChildren(context[0],element('mark',text || '∅'),context[1]);
    pane.append(element('strong',title),pre);
    row.append(pane);
  }
  return row;
}
function excerpt(bytes: Uint8Array, start: number, end: number): [string,string] {
  const decode = new TextDecoder();
  const left = decode.decode(bytes.subarray(Math.max(0,start-160),start)).split(/\r?\n/).at(-1)!;
  const right = decode.decode(bytes.subarray(end,end+160)).split(/\r?\n/)[0]!;
  return [Array.from(left).slice(-32).join(''),Array.from(right).slice(0,32).join('')];
}
function full(before: string, after: string, left: string, right: string) {
  const details = element('details','');
  details.append(element('summary','全文对照 · '+left+' / '+right));
  details.ontoggle = () => {
    if (details.open && details.childElementCount === 1) details.append(pair(before,after,left,right));
  };
  return details;
}

function renderProgress(data: Preview) {
  const receipt = data.lastCommit;
  const submission = data.submission ?? receipt?.submission;
  const choice = data.candidate?.choice?.id ?? submission?.choiceId;
  if (!choice) return null;
  const section = element('section','');
  section.id = 'reviewProgress';
  const states = {draft:'草稿',staged:'已暂存，等待审核',lint_passed:'基础检查通过',critic_passed:'审稿通过',
    approved:'已批准，等待提交',dirty:'正文变化，需重新核对',stale:'依赖已变化',escalated:'等待人工处理'};
  const label = data.submission ? (data.gateStatus && states[data.gateStatus]) || '请核对暂存'
    : receipt ? '正式正文已提交 · '+new Date(receipt.at).toLocaleString('zh-CN') : '已选定，等待归档员暂存';
  section.append(element('strong',label));
  const missing = data.evidence?.missingRoles;
  if (missing === null) {
    section.append(element('p','无法核实审稿回执。请检查暂存内容和上下文依赖，核对后重新送审。'));
  } else if (missing) {
    const labels = {reader:'读者体验', consistency:'一致性（含状态变更）'};
    section.append(element('p',missing.length ? '等待审稿回执 · '+missing.map(role=>labels[role]).join('、')
      : '两份审稿回执已齐，审核结论以审稿报告为准。'));
  }
  if (receipt && !data.submission) {
    const ids = element('details','');
    ids.append(element('summary','查看提交凭据'),element('p','选版编号 '+choice),
      element('p','暂存编号 '+receipt.submission.id),element('p','审核编号 '+receipt.reviewId));
    section.append(element('p',receipt.affected.length ? '提交时标记需复核的章节 · '+receipt.affected.join('、') : '本次提交未标记需复核的后续章节。'),ids);
  } else {
    section.append(element('p','选版编号 '+choice));
    if (submission) section.append(element('p','暂存编号 '+submission.id));
  }
  return section;
}

function renderEvidence(data: Preview) {
  if (!data.evidence) return element('p','当前服务版本不支持显示审稿意见，请重启工作台后核对。');
  const {current,previousBlockers} = data.evidence;
  const section = element('section','');
  section.id = 'reviewEvidence';
  const target = data.candidate ? '候选稿' : '原稿';
  const dimensions = {reader:'读者体验',consistency:'情节与设定',delta:'状态变更'};
  const severity = {blocking:'须处理',warning:'修改建议',info:'观察'};
  const rank = {blocking:0,warning:1,info:2};
  const count = current.filter(f=>f.severity === 'blocking').length;
  const heading = element('h3',target+'审稿意见 · '+current.length);
  section.append(heading);
  if (!current.length) section.append(element('p',data.lastCommit && !data.submission
    ? '当前版本暂无有效意见。' : '当前版本暂无有效意见，审核是否完成仍需核对审稿报告。'));
  if (count) section.append(element('p','有 '+count+' 条阻塞意见。选定送审不会解除阻塞。'));
  function card(f: typeof current[number], previous: boolean) {
    const item = element('details','');
    item.className = f.severity;
    const line = f.startLine === f.endLine ? String(f.startLine) : f.startLine+'–'+f.endLine;
    const location = (previous ? '旧版 '+f.contentHash.slice(0,8) : target)+' · 正文第 '+line+' 行';
    const head = element('summary','');
    head.append(element('strong',severity[f.severity]),element('span',dimensions[f.dimension]),element('small',location));
    item.append(head,element('blockquote',f.excerpt),element('p',f.message));
    item.open = !previous && (f.severity === 'blocking' || current.length <= 3);
    return item;
  }
  for (const f of [...current].sort((a,b)=>rank[a.severity]-rank[b.severity])) section.append(card(f,false));
  if (previousBlockers.length) {
    section.append(element('h3','旧版待复核 · '+previousBlockers.length),
      element('p','下列引文来自早先版本。请让审稿人核对修订结果后再撤销对应意见。'));
    for (const f of previousBlockers) section.append(card(f,true));
  }
  return section;
}

let revision = 0;
export function openReview(chapter: StudioChapter, workspaceId: string) {
  const call = api(workspaceId);
  const dialog = get<HTMLDialogElement>('reviewDialog');
  const body = get('reviewBody'), status = get('reviewStatus'), kind = get('reviewKind');
  const close = button('keepReview'), reload = button('reloadReview');
  const accept = button('acceptReview'), reject = button('rejectReview');
  get('reviewTitle').textContent = chapter.title;
  function reset() {
    accept.hidden = reject.hidden = true;
    accept.onclick = reject.onclick = null;
    accept.disabled = reject.disabled = false;
    kind.textContent = '候选审阅';
    status.textContent = '';
    body.replaceChildren();
  }
  function failed(err: unknown) {
    reset();
    body.append(element('p',err instanceof Error ? err.message : '无法读取审阅状态。'));
    status.textContent = '请重新读取，核对最新版本。';
  }
  async function submit(action: string, version: object, question: string) {
    if (close.disabled || !confirm(question)) return;
    close.disabled = reload.disabled = accept.disabled = reject.disabled = true;
    status.textContent = '正在核对版本…';
    try {
      await call('review/'+action,version);
      await load(action === 'reject' ? '已拒绝候选。工作稿仍保留。' : '');
    } catch (err) { failed(err); }
    finally { close.disabled = reload.disabled = false; }
  }
  function render(data: Preview) {
    const {proposal,candidate,message,otherDraft} = data;
    const progress = renderProgress(data);
    if (progress) body.append(progress);
    body.append(renderEvidence(data));
    if (message) { body.append(element('p',message)); return; }
    if (proposal) {
      const {version,baseline,edit,text,range} = proposal;
      const bytes = new TextEncoder().encode(baseline);
      const before = new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes.slice(edit.start,edit.end));
      kind.textContent = '工作稿授权 · '+version.draftHash.slice(0,8);
      body.append(element('p','拟授权原文 UTF-8 字节 '+span(range)+'。范围从首处到末处改动，包含中间未改动的文字。'),
        pair(before,edit.text,'正式原文','已保存工作稿',excerpt(bytes,edit.start,edit.end)),full(baseline,text,'原文','工作稿'));
      if (version.reauthorize) body.append(element('p','上次授权已撤销，生成候选将重新授权。'));
      status.textContent = '仅为所示范围创建候选，正式正文保持不变。';
      accept.hidden = false;
      accept.textContent = '授权生成候选';
      accept.onclick = () => submit('generate',version,'确认授权原文 UTF-8 字节 '+span(range)+'，使用这版工作稿生成候选？');
      return;
    }
    if (!candidate) return;
    const {revision:r,version,choice,conflict,staged} = candidate;
    kind.textContent = '候选 '+version.candidateHash.slice(0,8)+' · 授权 '+version.permissionId.slice(0,8);
    body.append(element('p','授权范围 · UTF-8 字节 '+r.ranges.map(span).join('、')));
    if (conflict) {
      const warning = element('p',conflict);
      warning.setAttribute('role','alert');
      body.append(warning);
    }
    if (r.valid) {
      const bytes = new TextEncoder().encode(r.baseline);
      for (const edit of r.changes) {
        const context = r.changes.length === 1 ? excerpt(bytes,edit.start,edit.end) : undefined;
        body.append(element('small','改动 '+span([edit.start,edit.end])),pair(edit.before,edit.after,'原文','候选',context));
      }
      body.append(full(r.baseline,r.candidate,'原文','候选'));
    } else body.append(pair(r.baseline,r.candidate,'授权时原文','当前候选 · 未通过校验'));
    if (otherDraft !== null) body.append(full(otherDraft,r.candidate,'工作稿','候选'));
    const warning = '拒绝将清除授权、候选和暂存，可能撤销批准。不会删除工作稿或正式正文。';
    body.append(element('p',(staged ? '本章已有暂存。' : '')+warning));
    reject.hidden = false;
    reject.onclick = () => submit('reject',version,warning+' 确认拒绝？');
    accept.hidden = false;
    accept.disabled = !!conflict || !!choice;
    accept.textContent = staged ? '已有暂存' : choice ? '已选定送审':'接受送审';
    status.textContent = choice ? '已记录选定版本 · '+new Date(choice.selectedAt).toLocaleString('zh-CN')+'，尚未自动发起审核。'
      : staged ? '请核对暂存和审核记录。' : '接受只记录选定版本，不批准、不提交。';
    accept.onclick = () => submit('select',version,'选定这版候选等待送审？此操作仅记录选择，不自动审核或提交。');
  }
  async function load(notice = '') {
    const ticket = ++revision;
    reset();
    status.textContent = '正在核对版本…';
    try {
      const data = await call<Preview>('review?chapterId='+encodeURIComponent(chapter.id));
      if (ticket !== revision) return;
      status.textContent = '';
      render(data);
      if (notice) status.textContent = notice;
      body.scrollTop = 0;
    } catch (err) { if (ticket === revision) failed(err); }
  }
  close.onclick = () => dialog.close();
  dialog.oncancel = e => { if (close.disabled) e.preventDefault(); };
  dialog.onclose = () => { revision++; };
  reload.onclick = () => load();
  dialog.showModal();
  void load();
}
