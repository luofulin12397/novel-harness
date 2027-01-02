import { apiUrl, currentBook, setCurrentBook } from './book-context';
import type { StudioChapter, StudioSnapshot } from '../../src/studio/snapshot';
import type { StudioShelfBook } from '../../src/studio/server';
import { openDraft } from './draft';
import { openHistory, showTasks, stopTasks } from './operations';
import { openReview } from './review';
import { bindNotes, locate, renderText } from './annotations';

const paths = {
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  down: 'm6 9 6 6 6-6', left: 'm15 6-6 6 6 6', right:'m9 6 6 6-6 6',
  arrow: 'M6 18 18 6M7 6h11v11',
  list:'M4 5h16M4 12h16M4 19h16',
  focus:'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  panel:'M3 4h18v16H3zM14 4v16',
  people:'M16 20v-2a6 5 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M18 4q5 3 0 6m1 4q3 1 3 6',
  pin:'M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  hook:'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z',
  box:'m12 2 9 5v10l-9 5-9-5V7Zm0 20V12L3 7m9 5 9-5',
};
type Icon = keyof typeof paths;
function icon(name: Icon) {
  const element = document.createElement('i');
  element.setAttribute('aria-hidden','true');
  element.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="'+paths[name]+'"/></svg>';
  return element;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const paper = $('#paper'), layout = $('.layout'), query = $<HTMLInputElement>('#query');
const menu = $<HTMLDetailsElement>('#exports');
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(i => i.replaceWith(icon(i.dataset.icon as Icon)));

let snapshot: StudioSnapshot | undefined;
let current: StudioChapter | undefined;
let tab: 'outline' | 'notes' | 'tasks' = 'outline';
let fontSize = 19;
const positions = new Map<string, number>();
const number = (i: number) => String(i + 1).padStart(2, '0');
const index = () => current && snapshot ? snapshot.chapters.indexOf(current) : -1;
function theme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  $('#theme').replaceChildren(icon(dark ? 'sun' : 'moon'), el('span', dark ? '日间' : '夜航'));
  $('#theme').setAttribute('aria-label', dark ? '切换日间' : '切换夜航');
  $('#theme').setAttribute('aria-pressed', String(dark));
}
theme(localStorage.getItem('novel-reader-theme') === 'dark');
$('#theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark');
  theme(dark);
  localStorage.setItem('novel-reader-theme', dark ? 'dark' : 'light');
};

function updateProgress() {
  const max = paper.scrollHeight - paper.clientHeight;
  const value = max <= 0 ? 100 : Math.min(100, Math.round(100 * paper.scrollTop / max));
  $<HTMLProgressElement>('progress').value = value;
  $('#percent').textContent = value + '%';
}
paper.onscroll = updateProgress;
new ResizeObserver(updateProgress).observe(paper);
function adjust(action: () => void) {
  const ratio = paper.scrollTop / Math.max(1, paper.scrollHeight - paper.clientHeight);
  action();
  paper.scrollTop = ratio * (paper.scrollHeight - paper.clientHeight);
  updateProgress();
}
function resize(delta: number) {
  adjust(() => {
    fontSize = Math.max(15, Math.min(30, fontSize + delta));
    paper.style.setProperty('--size', fontSize + 'px');
    $<HTMLButtonElement>('#larger').disabled = fontSize === 30;
    $<HTMLButtonElement>('#smaller').disabled = fontSize === 15;
  });
}
$('#larger').onclick = () => resize(1);
$('#smaller').onclick = () => resize(-1);
function focusMode() {
  adjust(() => {
    delete layout.dataset.open;
    const active = document.body.classList.toggle('focus');
    const label = active ? '退出专注' : '专注阅读';
    $('#focus span').textContent = label;
    $('#focus').setAttribute('aria-label',label);
    $('#focus').setAttribute('aria-pressed', String(active));
  });
}
$('#focus').onclick = focusMode;
$('#catalog').onclick = () => { layout.dataset.open = 'catalog'; };
$('#info').onclick = () => { layout.dataset.open = 'info'; };
$('#mask').onclick = () => { delete layout.dataset.open; };
document.addEventListener('click', e => {
  if (!menu.contains(e.target as Node) || e.target instanceof HTMLAnchorElement) menu.open = false;
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (menu.open) menu.open = false;
  else if (layout.dataset.open) delete layout.dataset.open;
  else if (document.body.classList.contains('focus')) focusMode();
});
window.addEventListener('resize', () => { delete layout.dataset.open; });

function chapters() {
  const list = $('#chapters');
  list.replaceChildren();
  const q = query.value.trim().toLowerCase();
  snapshot?.chapters.forEach((ch, i) => {
    if (q && !(ch.id+' '+ch.title+' '+ch.prose).toLowerCase().includes(q)) return;
    const b = el('button');
    b.append(el('span', number(i)), document.createTextNode(ch.title));
    if (current === ch) b.setAttribute('aria-current', 'page');
    b.onclick = () => select(ch);
    list.append(b);
  });
  $('#count').textContent = String(list.childElementCount);
  if (!list.childElementCount) list.append(el('small', q ? '没有匹配的章节' : '暂无章节'));
}
query.oninput = chapters;

function details() {
  stopTasks();
  const panel = $('#details');
  panel.replaceChildren();
  if (!snapshot || !current) return;
  const notes = snapshot.notes.filter(n => n.chapterId === current?.id);
  $('#notes').textContent = '批注 · ' + notes.length;
  for (const id of ['outline','notes','tasks']) $('#'+id).setAttribute('aria-pressed',String(tab === id));
  if (tab === 'tasks') {
    showTasks(panel,snapshot,current);
    return;
  }
  const heading = (title: string, key: Icon) => {
    const h = el('h3', title);
    h.prepend(icon(key));
    panel.append(h);
  };
  if (tab === 'notes') {
    heading('本章批注','book');
    if (!notes.length) panel.append(el('p','本章暂无批注。'));
    for (const n of notes) {
      if (n.quote) panel.append(el('blockquote',n.quote));
      panel.append(el('p',n.note),el('small',n.status === 'resolved' ? '已解决' : '待处理'));
      const actions = el('div');
      actions.className = 'noteActions';
      const ref = n.grant ?? n.selection;
      if (ref) {
        const stale = ref.baselineHash !== current.baselineHash;
        const jump = el('button', stale ? '原文版本已变化' : '定位原文');
        jump.disabled = stale;
        jump.onclick = () => {
          if (current && !locate(n,current)) jump.textContent = '请重新核对原文';
        };
        actions.append(jump);
      }
      const toggle = el('button', n.status === 'resolved' ? '重新打开' : '标记已解决');
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          await fetch(apiUrl('/api/notes/' + encodeURIComponent(n.id)), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1', 'X-Novel-Workspace': snapshot?.workspaceId ?? '' },
            body: JSON.stringify({ status: n.status === 'resolved' ? 'open' : 'resolved' }),
          });
          await load();
        } finally { toggle.disabled = false; }
      };
      const del = el('button', '删除');
      del.onclick = async () => {
        if (!confirm('确认删除这条批注？')) return;
        del.disabled = true;
        try {
          await fetch(apiUrl('/api/notes/' + encodeURIComponent(n.id)), {
            method: 'DELETE',
            headers: { 'X-Novel-Studio': '1', 'X-Novel-Workspace': snapshot?.workspaceId ?? '' },
          });
          await load();
        } finally { del.disabled = false; }
      };
      actions.append(toggle, del);
      panel.append(actions, el('hr'));
    }
    return;
  }
  const fm = current.outline?.frontmatter;
  const scenes = Array.isArray(fm?.scenes) ? fm.scenes : [];
  const ids = new Set<string>();
  heading('场景提要','book');
  for (const scene of scenes) {
    if (!scene || typeof scene !== 'object') continue;
    if (scene.title) panel.append(el('h4', String(scene.title)));
    if (scene.summary) panel.append(el('p',String(scene.summary)));
    if (Array.isArray(scene.entities)) for (const id of scene.entities) ids.add(id);
    if (scene.location) ids.add(scene.location);
    if (scene.pov) ids.add(scene.pov);
  }
  if (!scenes.length) panel.append(el('p',current.summary || current.outline?.body || '暂无场景提要。'));
  if (ids.size) {
    panel.append(el('hr'));
    heading('关联设定','people');
    for (const id of ids) {
      const entity = snapshot.entities.find(e => e.id === id);
      const row = el('div');
      row.className = 'row';
      const kind = entity?.type;
      const [key, label]: [Icon,string] = kind === 'character' ? ['people','人物'] :
        kind === 'location' ? ['pin','地点'] : ['box', kind === 'item' ? '物品' : '设定'];
      row.append(icon(key),el('span',entity?.name || String(id)),el('small',label));
      panel.append(row);
    }
  }
  if (fm?.hook) {
    panel.append(el('hr'));
    heading('章末悬念','hook');
    panel.append(el('blockquote',String(fm.hook)));
  }
  panel.scrollTop = 0;
}
$('#outline').onclick = () => { tab = 'outline'; details(); };
$('#notes').onclick = () => { tab = 'notes'; details(); };
$('#tasks').onclick = () => { tab = 'tasks'; details(); };

function select(ch: StudioChapter | undefined, refresh = false) {
  if (!snapshot) return;
  $<HTMLButtonElement>('#edit').disabled = !ch;
  $<HTMLButtonElement>('#versions').disabled = !ch;
  $<HTMLButtonElement>('#review').disabled = !ch;
  $<HTMLButtonElement>('#annotate').disabled = !ch;
  if (current) positions.set(current.id, paper.scrollTop);
  const changed = current?.id !== ch?.id || current?.baselineHash !== ch?.baselineHash;
  current = ch;
  if (!refresh) delete layout.dataset.open;
  const i = index(), n = snapshot.chapters.length;
  $('#crumb').textContent = ch ? '正文　/　' + ch.title : '正文';
  $('#bookProgress').textContent = ch ? '第 ' + (i+1) + ' 章 / 共 ' + n + ' 章' : '暂无章节';
  $('#number').textContent = ch ? '第 ' + number(i) + ' 章' : '';
  $('#title').textContent = ch?.title || '暂无正文章节';
  $('#meta').textContent = ch ? ch.wordCount.toLocaleString('zh-CN') + ' 字　·　原稿阅读' : '';
  $<HTMLButtonElement>('#prev').disabled = i <= 0;
  $<HTMLButtonElement>('#next').disabled = i < 0 || i >= n-1;
  chapters();
  details();
  if (changed) {
    renderText(ch?.prose || '');
    paper.scrollTop = ch ? positions.get(ch.id) ?? 0 : 0;
  }
  if (!refresh) $('#chapters [aria-current]')?.scrollIntoView({block:'nearest'});
  updateProgress();
}
$('#prev').onclick = () => { if (index()>0) select(snapshot?.chapters[index()-1]); };
$('#next').onclick = () => { const next = snapshot?.chapters[index()+1]; if (next) select(next); };

const bookPicker = $<HTMLSelectElement>('#bookPicker');
const newBookBtn = $<HTMLButtonElement>('#newBook');
const newBookDialog = $<HTMLDialogElement>('#newBookDialog');
const newBookForm = $<HTMLFormElement>('#newBookForm');
const newBookName = $<HTMLInputElement>('#newBookName');
const newBookSlug = $<HTMLInputElement>('#newBookSlug');
const newBookStatus = $('#newBookStatus');
const createBookBtn = $<HTMLButtonElement>('#createBookBtn');

function updateExportLinks() {
  $<HTMLAnchorElement>('#exportMd').href = apiUrl('/api/export?format=md');
  $<HTMLAnchorElement>('#exportTxt').href = apiUrl('/api/export?format=txt');
}

async function refreshBooks() {
  try {
    const res = await fetch('/api/books', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json() as { mode: 'shelf' | 'single'; books: StudioShelfBook[] };
    const isShelf = data.mode === 'shelf';
    newBookBtn.hidden = !isShelf;
    bookPicker.hidden = !isShelf || data.books.length === 0;
    bookPicker.replaceChildren();
    for (const b of data.books) {
      bookPicker.add(new Option(`${b.title} (${b.chapterCount} 章)`, b.dirName));
    }
    if (isShelf && data.books.length > 0) {
      const selected = data.books.some(b => b.dirName === currentBook())
        ? currentBook()
        : data.books[0]!.dirName;
      setCurrentBook(selected);
      bookPicker.value = selected;
    }
    updateExportLinks();
  } catch {
    // ignore shelf fetch errors; snapshot error banner handles offline state
  }
}

bookPicker.onchange = () => {
  setCurrentBook(bookPicker.value);
  updateExportLinks();
  positions.clear();
  current = undefined;
  query.value = '';
  void load();
};

newBookBtn.onclick = () => {
  newBookName.value = '';
  newBookSlug.value = '';
  newBookStatus.textContent = '';
  newBookDialog.showModal();
  newBookName.focus();
};
$('#cancelNewBook').onclick = () => newBookDialog.close();
newBookForm.onsubmit = async (event) => {
  event.preventDefault();
  const title = newBookName.value.trim();
  const dirName = newBookSlug.value.trim();
  if (!title) { newBookStatus.textContent = '请输入书名。'; return; }
  createBookBtn.disabled = true;
  newBookStatus.textContent = '正在创建…';
  try {
    const res = await fetch('/api/books', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' },
      body: JSON.stringify(dirName ? { title, dirName } : { title }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || '创建失败');
    newBookDialog.close();
    setCurrentBook(data.dirName);
    await refreshBooks();
    positions.clear();
    current = undefined;
    await load();
  } catch (err) {
    newBookStatus.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    createBookBtn.disabled = false;
  }
};

let revision = 0;
async function load() {
  const request = ++revision;
  try {
    await refreshBooks();
    const response = await fetch(apiUrl('/api/snapshot'), { cache:'no-store' });
    if (!response.ok) throw Error('snapshot');
    const next = await response.json() as StudioSnapshot & { emptyShelf?: boolean };
    if (request !== revision) return;
    if (next.emptyShelf) {
      snapshot = undefined;
      current = undefined;
      document.title = '书架 · Novel Studio';
      $('#book').textContent = '书架暂无小说';
      $('#stats').textContent = '点击顶部「+ 新建小说」开始创作';
      $('#chapters').replaceChildren(el('small', '暂无书籍'));
      $('#count').textContent = '0';
      $('#title').textContent = '欢迎使用 Novel Studio';
      $('#number').textContent = '';
      $('#meta').textContent = '';
      renderText('当前书架目录为空，请点击顶部「+ 新建小说」创建第一部作品。');
      $('#error').hidden = true;
      return;
    }
    if (snapshot && snapshot.bookRoot !== next.bookRoot) {
      positions.clear();
      current = undefined;
      query.value = '';
    }
    if (next.pilot && !snapshot) {
      tab = 'tasks';
      if (window.matchMedia('(max-width:1100px)').matches && (!next.pilot.editable || next.notes.length))
        layout.dataset.open = 'info';
    }
    snapshot = next;
    document.title = next.book.title + ' · Novel Studio';
    $('#book').textContent = next.book.title;
    $('#stats').textContent = next.stats.chapterCount + ' 章 · ' + next.stats.totalWords.toLocaleString('zh-CN') + ' 字';
    select(next.chapters.find(c=>c.id===current?.id) ?? next.chapters[0], true);
    $('#error').hidden = true;
  } catch {
    if (request !== revision) return;
    $('#error span').textContent = snapshot ? '同步失败，当前显示上次读取的内容。' : '加载失败，请检查工作台服务。';
    $('#error').hidden = false;
  }
}
$('#retry').onclick = load;
$('#edit').onclick = () => { if (current && snapshot) void openDraft(current,snapshot.workspaceId); };
$('#versions').onclick = () => { if (current && snapshot) openHistory(current,snapshot); };
$('#review').onclick = () => { if (current && snapshot) openReview(current,snapshot.workspaceId); };
bindNotes(() => current, () => snapshot?.workspaceId ?? '', async () => {
  if (document.body.classList.contains('focus')) focusMode();
  await load();
  tab = snapshot?.pilot?.editable && snapshot.notes[0]?.grant ? 'tasks':'notes';
  details();
  if (window.matchMedia('(max-width:1100px)').matches) layout.dataset.open = 'info';
});
const events = new EventSource('/api/events');
events.addEventListener('connected', () => {
  $('#live').textContent = '实时同步';
  $('#live').className = 'connected';
  if (snapshot || $('#error').hidden === false) void load();
});
events.addEventListener('update', load);
events.onerror = () => {
  $('#live').textContent = '重连中';
  $('#live').className = '';
};
void load();
