import { apiUrl } from './book-context';
import type { StudioChapter } from '../../src/studio/snapshot';
import type { StudioEditorNote } from '../../src/studio/notes';

type SelectionRef = NonNullable<StudioEditorNote['selection']>;
const encoder = new TextEncoder();
const prose = document.querySelector<HTMLElement>('#prose')!;
const button = document.querySelector<HTMLButtonElement>('#annotate')!;
const dialog = document.querySelector<HTMLDialogElement>('#noteDialog')!;
const form = document.querySelector<HTMLFormElement>('#noteForm')!;
const note = document.querySelector<HTMLTextAreaElement>('#noteText')!;
const check = document.querySelector<HTMLInputElement>('#authorize')!;
const submit = document.querySelector<HTMLButtonElement>('#saveNote')!;
const status = document.querySelector<HTMLElement>('#noteStatus')!;
const offsets = new Map<Text,number>();
let picked: { quote:string, selection:SelectionRef } | undefined;
let source = '';

function reset() {
  picked = undefined;
  button.classList.remove('ready');
  button.textContent = '批注';
}

// 记录每段可见文本在原始 Markdown 中的起点，避免用字符串搜索猜测重复句位置。
export function renderText(text: string) {
  reset();
  offsets.clear();
  source = text;
  const body = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,'').replace(/^#\s+.*\r?\n?/,'');
  let cursor = text.length - body.length;
  const blocks = document.createDocumentFragment();
  for (const paragraph of body.split(/\r?\n\s*\r?\n/)) {
    if (!paragraph) continue;
    const base = text.indexOf(paragraph, cursor);
    cursor = base + paragraph.length;
    const p = document.createElement('p');
    if (/^[\s「『“]*\p{Script=Han}/u.test(paragraph)) p.dataset.zh = '';
    const append = (value: string, at: number, tag?: string) => {
      if (!value) return;
      const node = document.createTextNode(value);
      offsets.set(node,base+at);
      if (tag) {
        const parent = document.createElement(tag);
        parent.append(node);
        p.append(parent);
      } else p.append(node);
    };
    let pos = 0;
    for (const m of paragraph.matchAll(/\*\*([^*]+)\*\*|\*([^*]+)\*|\x60([^\x60]+)\x60/g)) {
      append(paragraph.slice(pos,m.index),pos);
      append(m[1] || m[2] || m[3]!, m.index!+(m[1]?2:1), m[1]?'strong':m[2]?'em':'code');
      pos = m.index!+m[0].length;
    }
    append(paragraph.slice(pos),pos);
    blocks.append(p);
  }
  prose.replaceChildren(blocks);
}

export function locate(n: StudioEditorNote, chapter: StudioChapter) {
  const ref = n.selection ?? (n.grant && {
    baselineHash:n.grant.baselineHash, start:n.grant.ranges[0]?.[0], end:n.grant.ranges[0]?.[1],
  });
  if (!ref || ref.start == null || ref.end == null || ref.baselineHash !== chapter.baselineHash) return;
  const bytes = encoder.encode(chapter.prose);
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const a = decoder.decode(bytes.slice(0,ref.start)).length;
  const b = decoder.decode(bytes.slice(0,ref.end)).length;
  if (chapter.prose.slice(a,b).replace(/\r\n?/g,'\n') !== n.quote.replace(/\r\n?/g,'\n')) return;
  const range = new Range();
  let found = false;
  for (const [text,start] of offsets) {
    if (start <= a && a < start+text.length) { range.setStart(text,a-start); found = true; }
    if (found && start < b && b <= start+text.length) {
      range.setEnd(text,b-start);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      const paper = document.getElementById('paper')!;
      paper.scrollTop += range.getBoundingClientRect().top - paper.getBoundingClientRect().top - 80;
      delete document.querySelector<HTMLElement>('.layout')!.dataset.open;
      return true;
    }
  }
}

export function bindNotes(getChapter:()=>StudioChapter|undefined, getWorkspace:()=>string, refresh:()=>Promise<void>) {
  function capture() {
    reset();
    const ch = getChapter();
    const sel = window.getSelection();
    if (!ch || !sel?.rangeCount || sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    const start = offsets.get(r.startContainer as Text), end = offsets.get(r.endContainer as Text);
    if (start === undefined || end === undefined) return;
    const a = start+r.startOffset, b = end+r.endOffset;
    const quote = source.slice(a,b);
    if (!quote.trim()) return;
    const lo = encoder.encode(source.slice(0,a)).length;
    picked = {quote,selection:{baselineHash:ch.baselineHash,start:lo,end:lo+encoder.encode(quote).length}};
    button.textContent = '选段批注';
    button.classList.add('ready');
  }
  document.addEventListener('selectionchange', () => { if (!dialog.open) capture(); });
  button.onmousedown = e => e.preventDefault();
  document.getElementById('cancelNote')!.onclick = () => dialog.close();
  button.onclick = () => {
    const ch = getChapter();
    if (!ch) return;
    const target = picked;
    const workspaceId = getWorkspace();
    form.reset();
    check.checked = false;
    const allow = !!target && ch.canAuthorize;
    document.getElementById('permission')!.hidden = !allow;
    document.getElementById('noteTitle')!.textContent = target ? '添加选段批注' : '添加章节批注';
    document.getElementById('excerpt')!.textContent = target?.quote || ch.title;
    document.getElementById('noteHint')!.textContent = allow ? '普通批注不会授权修改。' :
      target ? '只有已提交且没有活跃修订的原稿可授权。本次仅保存批注。' : '如需关联具体文字，请先在原稿中选中一段。';
    status.textContent = '';
    dialog.showModal();
    note.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (!note.value.trim()) { status.textContent = '请填写批注内容。'; return; }
      if (getWorkspace() !== workspaceId || getChapter()?.id !== ch.id ||
          getChapter()?.baselineHash !== ch.baselineHash) {
        status.textContent = '原稿已变化，请核对后重新选择。';
        return;
      }
      submit.disabled = true;
      try {
        const result = await fetch(apiUrl('/api/notes'), {
          method:'POST',headers:{'Content-Type':'application/json','X-Novel-Studio':'1','X-Novel-Workspace':workspaceId},
          body: JSON.stringify({chapterId:ch.id,note:note.value,quote:target?.quote ?? '',selection:target?.selection,
            authorize:allow && check.checked}),
        });
        if (!result.ok) throw Error((await result.json()).error);
        dialog.close();
        window.getSelection()?.removeAllRanges();
        reset();
        await refresh();
      } catch(error) { status.textContent = String(error); }
      finally { submit.disabled = false; }
    };
  };
}
