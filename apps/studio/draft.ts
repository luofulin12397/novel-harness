import { apiUrl } from './book-context';
import type { StudioChapter } from '../../src/studio/snapshot';
import type { Draft } from '../../src/studio/drafts';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const dialog = get<HTMLDialogElement>('editor');
const box = get<HTMLTextAreaElement>('draftText');
const status = get('draftStatus');
const save = get<HTMLButtonElement>('saveDraft');
const restart = get<HTMLButtonElement>('restartDraft');
const compare = get('comparison');
const plain = (raw: string) => raw.replace(/\r\n?/g, '\n');

// textarea 只保留 LF。按上次选区限定变动的两端，未编辑的换行留在原稿中。
export function spliceText(raw: string, next: string, from: number, to: number) {
  const old = plain(raw);
  if (old === next) return raw;
  let start = 0, tail = 0;
  while (start < from && start < next.length && old[start] === next[start]) start++;
  while (old.length - tail > Math.max(start, to) && next.length - tail > start &&
    old[old.length-1-tail] === next[next.length-1-tail]) tail++;
  // 对退格、输入法及撤销，浏览器的编辑区间可能包含选区之外的文字。
  const offset = (n: number) => {
    for (let i = 0; i < n; i++) if (raw[i] === '\r' && raw[i+1] === '\n') n++;
    return n;
  };
  const inserted = next.slice(start, next.length - tail).replace(/\n/g, raw.match(/\r\n?|\n/)?.[0] ?? '\n');
  return raw.slice(0, offset(start)) + inserted + raw.slice(offset(old.length-tail));
}

function split(raw: string) {
  const header = raw.match(/^\uFEFF?(?:---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))?/)![0];
  return { header, body: raw.slice(header.length) };
}

let dirty = false, busy = false;
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = true; }
});

export function isDraftDirty(): boolean {
  return dirty || (dialog.open && busy);
}

export function isDraftOpen(): boolean {
  return dialog.open;
}

export async function openDraft(ch: StudioChapter, workspaceId: string) {
  if (dialog.open) return;
  const headers = { 'X-Novel-Workspace': workspaceId, 'X-Novel-Studio': '1', 'Content-Type': 'application/json' };
  const fetchDraft = async (): Promise<Draft | null> => {
    const res = await fetch(apiUrl('/api/drafts?chapterId='+encodeURIComponent(ch.id)), { headers, cache:'no-store' });
    if (!res.ok) throw Error((await res.json()).error);
    return res.json();
  };
  get('draftTitle').textContent = ch.title;
  get('exitDraft').onclick = () => {
    if (busy || (dirty && !confirm('还有未保存的文字，确定放弃本次修改？'))) return;
    dirty = false;
    dialog.close();
  };
  dialog.oncancel = e => { e.preventDefault(); get('exitDraft').click(); };
  box.value = '';
  box.disabled = save.disabled = true;
  restart.hidden = restart.disabled = true;
  compare.hidden = true;
  get('compare').hidden = get('downloadDraft').hidden = true;
  status.textContent = '正在读取工作稿…';
  dialog.showModal();
  busy = true;
  let prior: Draft | null;
  try { prior = await fetchDraft(); }
  catch (error) { status.textContent = String(error); return; }
  finally { busy = false; }
  let {header, body:raw} = split(prior?.text ?? ch.prose);
  let saved = raw;
  let conflict = !!prior && prior.baselineHash !== ch.baselineHash && prior.draftHash !== ch.baselineHash;
  let composing = false;
  box.disabled = false;
  box.value = plain(raw);
  box.scrollTop = 0;
  get('downloadDraft').hidden = false;
  const displayOther = (title: string, text: string) => {
    get('compareTitle').textContent = title;
    get<HTMLTextAreaElement>('otherText').value = split(text).body;
    compare.hidden = false;
    get('compare').textContent = '收起对照';
  };
  get('compare').hidden = conflict;
  get('compare').textContent = '对照原稿';
  get('compare').onclick = () => {
    if (compare.hidden) displayOther('本章原稿',ch.prose);
    else { compare.hidden = true; get('compare').textContent = '对照原稿'; }
  };
  restart.hidden = restart.disabled = !conflict;
  const conflictMessage = () => restart.hidden || dirty
    ? '版本冲突，已保留左侧内容。请先导出，再核对最新版本。'
    : '版本冲突。可保留旧稿备份，从当前正文续写。';
  if (conflict) displayOther('已变化的原稿',ch.prose);
  status.textContent = conflict ? conflictMessage() : prior ? '已载入上次保存的工作稿' : '从原稿开始编辑 · Ctrl+S 保存';
  let start = 0, end = 0;
  const remember = () => { start = box.selectionStart; end = box.selectionEnd; };
  // 原生撤销只返回 LF 视图。记录原始文本的局部逆操作，以便恢复跨行选区中的混合换行。
  type Edit = { at: number; remove: number; insert: string; viewLength: number };
  const undo: Edit[] = [], redo: Edit[] = [];
  const updateRaw = (next: string, kind: string) => {
    const old = plain(raw);
    if (old === next) return;
    const history = kind === 'historyUndo' ? undo : kind === 'historyRedo' ? redo : null;
    let restored: string | undefined;
    if (history) {
      // 浏览器可把连续输入合成一次撤销。按顺序回放到与浏览器结果完全一致的位置。
      let value = raw;
      while (history.length) {
        const edit = history.pop()!;
        value = value.slice(0, edit.at) + edit.insert + value.slice(edit.at + edit.remove);
        if (edit.viewLength === next.length && plain(value) === next) {
          restored = value;
          break;
        }
      }
    }
    if (history && restored === undefined) undo.length = redo.length = 0;
    if (!history) redo.length = 0;
    const result = restored ?? (next === plain(saved) ? saved : spliceText(raw, next, start, end));
    let at = 0, tail = 0;
    const limit = Math.min(raw.length, result.length);
    while (at < limit && raw[at] === result[at]) at++;
    while (tail < limit - at && raw[raw.length-1-tail] === result[result.length-1-tail]) tail++;
    const inverse = history === undo ? redo : undo;
    inverse.push({at, remove:result.length-at-tail, insert:raw.slice(at, raw.length-tail), viewLength:old.length});
    raw = result;
  };
  const applyInput = (kind = '') => {
    updateRaw(box.value, kind);
    dirty = raw !== saved;
    save.disabled = busy || !dirty || conflict;
    restart.disabled = busy || dirty || restart.hidden;
    status.textContent = conflict ? conflictMessage() : dirty ? '有未保存的修改' : '没有新修改';
    remember();
  };
  box.onbeforeinput = () => { if (!composing) remember(); };
  box.oninput = event => { if (!composing) applyInput(event instanceof InputEvent ? event.inputType : ''); };
  const controller = new AbortController();
  dialog.onclose = () => controller.abort();
  box.addEventListener('compositionstart', () => { remember(); composing = save.disabled = restart.disabled = true; }, {signal:controller.signal});
  box.addEventListener('compositionend', () => { composing = false; applyInput(); }, {signal:controller.signal});
  get('downloadDraft').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([header+raw], {type:'text/markdown;charset=utf-8'}));
    a.download = ch.id+'-工作稿.md';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  };
  box.onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save.click(); }
  };
  save.onclick = () => submit(false);
  restart.onclick = () => submit(true);
  async function submit(restarting: boolean) {
    if (busy || composing) return;
    if (restarting) {
      if (restart.hidden || !conflict || dirty || !prior || box.value !== plain(saved)) return;
      if (!confirm('从当前正文续写？旧工作稿会先备份，可在「历史」中查看。正式正文不会改动。')) return;
    } else if (conflict || !dirty) return;
    busy = save.disabled = restart.disabled = box.readOnly = true;
    status.textContent = restarting ? '正在备份旧稿并载入当前正文…' : '保存中…';
    try {
      const res = await fetch(apiUrl('/api/drafts'), {method:'POST', headers, body: JSON.stringify({
        chapterId: ch.id, baselineHash: ch.baselineHash, previousDraftHash: prior?.draftHash ?? null,
        ...(restarting ? {action:'restartFromOriginal'} : {text:header+raw}),
      })});
      if (res.status === 409) {
        conflict = true;
        restart.hidden = true;
        get('compare').hidden = true;
        compare.hidden = true;
        status.textContent = conflictMessage();
        const latest = await fetchDraft();
        if (latest && latest.draftHash !== prior?.draftHash) displayOther('另一窗口保存的工作稿',latest.text);
        else {
          const snapshot = await fetch(apiUrl('/api/snapshot'),{headers});
          if (snapshot.ok) {
            const chapter = (await snapshot.json()).chapters.find((c:StudioChapter) => c.id === ch.id);
            if (chapter) displayOther('已变化的原稿',chapter.prose);
          }
        }
        return;
      }
      if (!res.ok) throw Error((await res.json()).error);
      const draft: Draft = await res.json();
      if (restarting) {
        ({header, body:raw} = split(draft.text));
        undo.length = redo.length = 0;
        box.value = plain(raw);
        box.setSelectionRange(0,0);
        box.scrollTop = 0;
        remember();
        conflict = false;
        restart.hidden = compare.hidden = true;
        get('compare').hidden = false;
        get('compare').textContent = '对照原稿';
        box.focus();
      }
      prior = draft;
      saved = raw;
      dirty = false;
      status.textContent = restarting ? '已载入当前正文，旧工作稿可在「历史」中查看。' : '工作稿已保存 · 原稿未改动';
    } catch (error) {
      status.textContent = conflict && restart.hidden ? conflictMessage() : '未能确认保存，请保留本页或导出。'+String(error);
    } finally {
      busy = box.readOnly = false;
      save.disabled = composing || !dirty || conflict;
      restart.disabled = composing || dirty || restart.hidden;
    }
  }
  box.focus();
}
