import { apiUrlFor, currentBook } from './book-context';
import type { StudioChapter, StudioSnapshot } from '../../src/studio/snapshot';
import { openDraft } from './draft';
import { openHistory, showTasks, stopTasks } from './operations';
import { openReview } from './review';
import { bindNotes, locate, renderText } from './annotations';
import { el, icon, type Icon } from './ui-kit';

export type ReaderTab = 'outline' | 'notes' | 'tasks';

export interface ReadViewController {
  updateSnapshot(next: StudioSnapshot | undefined, opts?: { emptyShelf?: boolean; isSse?: boolean }): void;
  selectById(chapterId?: string, nextTab?: ReaderTab): void;
  openReviewFor(chapterId: string): void;
  resetBookState(): void;
  exitFocusIfActive(): void;
  getSelectedChapterId(): string | undefined;
}

export function createReadView(callbacks: {
  getSnapshot: () => StudioSnapshot | undefined;
  reload: () => Promise<void>;
}): ReadViewController {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const paper = $('#paper');
  const layout = $('#view-read');
  const query = $<HTMLInputElement>('#query');

  let snapshot: StudioSnapshot | undefined;
  let current: StudioChapter | undefined;
  let tab: ReaderTab = 'outline';
  let fontSize = 19;
  const positions = new Map<string, number>();

  const number = (i: number) => String(i + 1).padStart(2, '0');
  const index = () => (current && snapshot ? snapshot.chapters.indexOf(current) : -1);

  function updateProgress() {
    const max = paper.scrollHeight - paper.clientHeight;
    const value = max <= 0 ? 100 : Math.min(100, Math.round((100 * paper.scrollTop) / max));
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
      $('#focus').setAttribute('aria-label', label);
      $('#focus').setAttribute('aria-pressed', String(active));
    });
  }
  $('#focus').onclick = focusMode;
  $('#catalog').onclick = () => { layout.dataset.open = 'catalog'; };
  $('#info').onclick = () => { layout.dataset.open = 'info'; };
  $('#mask').onclick = () => { delete layout.dataset.open; };

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (layout.dataset.open) delete layout.dataset.open;
    else if (document.body.classList.contains('focus')) focusMode();
  });
  window.addEventListener('resize', () => { delete layout.dataset.open; });

  function chapters() {
    const list = $('#chapters');
    list.replaceChildren();
    const q = query.value.trim().toLowerCase();
    snapshot?.chapters.forEach((ch, i) => {
      if (q && !(ch.id + ' ' + ch.title + ' ' + ch.prose).toLowerCase().includes(q)) return;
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
    const boundBook = currentBook();
    const boundWorkspaceId = snapshot.workspaceId;
    const notes = snapshot.notes.filter((n) => n.chapterId === current?.id);
    $('#notes').textContent = '批注 · ' + notes.length;
    for (const id of ['outline', 'notes', 'tasks']) {
      $('#' + id).setAttribute('aria-pressed', String(tab === id));
    }
    if (tab === 'tasks') {
      showTasks(panel, snapshot, current);
      return;
    }
    const heading = (title: string, key: Icon) => {
      const h = el('h3', title);
      h.prepend(icon(key));
      panel.append(h);
    };
    if (tab === 'notes') {
      heading('本章批注', 'book');
      if (!notes.length) panel.append(el('p', '本章暂无批注。'));
      for (const n of notes) {
        if (n.quote) panel.append(el('blockquote', n.quote));
        panel.append(el('p', n.note), el('small', n.status === 'resolved' ? '已解决' : '待处理'));
        const actions = el('div', '', 'noteActions');
        const ref = n.grant ?? n.selection;
        if (ref) {
          const stale = ref.baselineHash !== current.baselineHash;
          const jump = el('button', stale ? '原文版本已变化' : '定位原文');
          jump.disabled = stale;
          jump.onclick = () => {
            if (current && !locate(n, current)) jump.textContent = '请重新核对原文';
          };
          actions.append(jump);
        }
        const toggle = el('button', n.status === 'resolved' ? '重新打开' : '标记已解决');
        toggle.onclick = async () => {
          toggle.disabled = true;
          try {
            await fetch(apiUrlFor('/api/notes/' + encodeURIComponent(n.id), boundBook), {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                'X-Novel-Studio': '1',
                'X-Novel-Workspace': boundWorkspaceId,
              },
              body: JSON.stringify({ status: n.status === 'resolved' ? 'open' : 'resolved' }),
            });
            await callbacks.reload();
          } finally {
            toggle.disabled = false;
          }
        };
        const del = el('button', '删除');
        del.onclick = async () => {
          if (!confirm('确认删除这条批注？')) return;
          del.disabled = true;
          try {
            await fetch(apiUrlFor('/api/notes/' + encodeURIComponent(n.id), boundBook), {
              method: 'DELETE',
              headers: {
                'X-Novel-Studio': '1',
                'X-Novel-Workspace': boundWorkspaceId,
              },
            });
            await callbacks.reload();
          } finally {
            del.disabled = false;
          }
        };
        actions.append(toggle, del);
        panel.append(actions, el('hr'));
      }
      return;
    }
    const fm = current.outline?.frontmatter;
    const scenes = Array.isArray(fm?.scenes) ? fm.scenes : [];
    const ids = new Set<string>();
    heading('场景提要', 'book');
    for (const scene of scenes) {
      if (!scene || typeof scene !== 'object') continue;
      if (scene.title) panel.append(el('h4', String(scene.title)));
      if (scene.summary) panel.append(el('p', String(scene.summary)));
      if (Array.isArray(scene.entities)) for (const id of scene.entities) ids.add(id);
      if (scene.location) ids.add(scene.location);
      if (scene.pov) ids.add(scene.pov);
    }
    if (!scenes.length) panel.append(el('p', current.summary || current.outline?.body || '暂无场景提要。'));
    if (ids.size) {
      panel.append(el('hr'));
      heading('关联设定', 'people');
      for (const id of ids) {
        const entity = snapshot.entities.find((e) => e.id === id);
        const row = el('div', '', 'row');
        const kind = entity?.type;
        const [key, label]: [Icon, string] =
          kind === 'character'
            ? ['people', '人物']
            : kind === 'location'
              ? ['pin', '地点']
              : ['box', kind === 'item' ? '物品' : '设定'];
        row.append(icon(key), el('span', entity?.name || String(id)), el('small', label));
        panel.append(row);
      }
    }
    if (fm?.hook) {
      panel.append(el('hr'));
      heading('章末悬念', 'hook');
      panel.append(el('blockquote', String(fm.hook)));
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
    const i = index();
    const n = snapshot.chapters.length;
    $('#crumb').textContent = ch ? '正文　/　' + ch.title : '正文';
    $('#bookProgress').textContent = ch ? '第 ' + (i + 1) + ' 章 / 共 ' + n + ' 章' : '暂无章节';
    $('#number').textContent = ch ? '第 ' + number(i) + ' 章' : '';
    $('#title').textContent = ch?.title || '暂无正文章节';
    $('#meta').textContent = ch ? ch.wordCount.toLocaleString('zh-CN') + ' 字　·　原稿阅读' : '';
    $<HTMLButtonElement>('#prev').disabled = i <= 0;
    $<HTMLButtonElement>('#next').disabled = i < 0 || i >= n - 1;
    chapters();
    details();
    if (changed) {
      renderText(ch?.prose || '');
      paper.scrollTop = ch ? (positions.get(ch.id) ?? 0) : 0;
    }
    if (!refresh) $('#chapters [aria-current]')?.scrollIntoView({ block: 'nearest' });
    updateProgress();
  }

  $('#prev').onclick = () => { if (index() > 0) select(snapshot?.chapters[index() - 1]); };
  $('#next').onclick = () => { const next = snapshot?.chapters[index() + 1]; if (next) select(next); };
  $('#edit').onclick = () => { if (current && snapshot) void openDraft(current, snapshot.workspaceId); };
  $('#versions').onclick = () => { if (current && snapshot) openHistory(current, snapshot); };
  $('#review').onclick = () => { if (current && snapshot) openReview(current, snapshot.workspaceId); };

  bindNotes(
    () => current,
    () => callbacks.getSnapshot()?.workspaceId ?? '',
    async () => {
      if (document.body.classList.contains('focus')) focusMode();
      await callbacks.reload();
      const latest = callbacks.getSnapshot();
      tab = latest?.pilot?.editable && latest.notes[0]?.grant ? 'tasks' : 'notes';
      details();
      if (window.matchMedia('(max-width:1100px)').matches) layout.dataset.open = 'info';
    },
  );

  return {
    updateSnapshot(next, opts) {
      if (opts?.emptyShelf || !next) {
        snapshot = undefined;
        current = undefined;
        $('#book').textContent = '书架暂无小说';
        $('#stats').textContent = '点击顶部「+ 新建小说」开始创作';
        $('#chapters').replaceChildren(el('small', '暂无书籍'));
        $('#count').textContent = '0';
        $('#title').textContent = '欢迎使用 Novel Studio';
        $('#number').textContent = '';
        $('#meta').textContent = '';
        $<HTMLButtonElement>('#edit').disabled = true;
        $<HTMLButtonElement>('#versions').disabled = true;
        $<HTMLButtonElement>('#review').disabled = true;
        $<HTMLButtonElement>('#annotate').disabled = true;
        renderText('当前书架目录为空，请点击顶部「+ 新建小说」创建第一部作品。');
        return;
      }

      if (snapshot && snapshot.bookRoot !== next.bookRoot) {
        positions.clear();
        current = undefined;
        query.value = '';
      }
      if (next.pilot && !snapshot) {
        tab = 'tasks';
        if (window.matchMedia('(max-width:1100px)').matches && (!next.pilot.editable || next.notes.length)) {
          layout.dataset.open = 'info';
        }
      }
      snapshot = next;
      $('#book').textContent = next.book.title;
      $('#stats').textContent =
        next.stats.chapterCount + ' 章 · ' + next.stats.totalWords.toLocaleString('zh-CN') + ' 字';
      select(next.chapters.find((c) => c.id === current?.id) ?? next.chapters[0], true);
    },

    selectById(chapterId, nextTab) {
      if (nextTab) tab = nextTab;
      if (!snapshot) return;
      const target = chapterId
        ? snapshot.chapters.find((c) => c.id === chapterId)
        : (current ?? snapshot.chapters[0]);
      select(target ?? snapshot.chapters[0], false);
    },

    openReviewFor(chapterId) {
      if (!snapshot) return;
      const target = snapshot.chapters.find((c) => c.id === chapterId);
      if (!target) return;
      select(target, false);
      openReview(target, snapshot.workspaceId);
    },

    resetBookState() {
      positions.clear();
      current = undefined;
      query.value = '';
      delete layout.dataset.open;
    },

    exitFocusIfActive() {
      if (document.body.classList.contains('focus')) focusMode();
    },

    getSelectedChapterId() {
      return current?.id;
    },
  };
}
