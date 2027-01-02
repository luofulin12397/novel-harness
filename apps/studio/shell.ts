import {
  apiUrlFor,
  currentBook,
  initialViewFromUrl,
  setCurrentBook,
  setCurrentView,
  type ViewId,
} from './book-context';
import type { StudioSnapshot } from '../../src/studio/snapshot';
import type { StudioShelfBook } from '../../src/studio/server';
import { isDraftDirty } from './draft';
import { createReadView, type ReaderTab } from './reader';
import { el, hydrateIcons, icon } from './ui-kit';
import { renderOverview } from './views/overview';
import { createStoryView, type StorySubTab } from './views/story';
import { createCanonView } from './views/canon';
import { createReviewCenterView } from './views/review-center';
import { createSettingsView } from './views/settings';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

hydrateIcons();

const bookPicker = $<HTMLSelectElement>('#bookPicker');
const newBookBtn = $<HTMLButtonElement>('#newBook');
const newBookDialog = $<HTMLDialogElement>('#newBookDialog');
const newBookForm = $<HTMLFormElement>('#newBookForm');
const newBookName = $<HTMLInputElement>('#newBookName');
const newBookSlug = $<HTMLInputElement>('#newBookSlug');
const newBookStatus = $('#newBookStatus');
const createBookBtn = $<HTMLButtonElement>('#createBookBtn');
const menu = $<HTMLDetailsElement>('#exports');
const overviewContainer = $('#view-overview');
const readContainer = $('#view-read');
const storyContainer = $('#view-story');
const canonContainer = $('#view-canon');
const reviewContainer = $('#view-review');
const settingsContainer = $('#view-settings');
const railButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#rail button[data-view]'));

interface ShellState {
  shelfMode: 'shelf' | 'single';
  books: StudioShelfBook[];
  activeBook: string;
  activeWorkspaceId: string;
  emptyShelf: boolean;
  snapshot: StudioSnapshot | undefined;
  activeView: ViewId;
  hasInitializedView: boolean;
}

const state: ShellState = {
  shelfMode: 'single',
  books: [],
  activeBook: currentBook(),
  activeWorkspaceId: '',
  emptyShelf: false,
  snapshot: undefined,
  activeView: initialViewFromUrl() ?? 'overview',
  hasInitializedView: initialViewFromUrl() !== null,
};

let revision = 0;

function setTheme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  $('#theme').replaceChildren(icon(dark ? 'sun' : 'moon'), el('span', dark ? '日间' : '夜航'));
  $('#theme').setAttribute('aria-label', dark ? '切换日间' : '切换夜航');
  $('#theme').setAttribute('aria-pressed', String(dark));
}
setTheme(localStorage.getItem('novel-reader-theme') === 'dark');
$('#theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark');
  setTheme(dark);
  localStorage.setItem('novel-reader-theme', dark ? 'dark' : 'light');
};

document.addEventListener('click', (e) => {
  if (!menu.contains(e.target as Node) || e.target instanceof HTMLAnchorElement) menu.open = false;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu.open) menu.open = false;
});

function updateExportLinks() {
  $<HTMLAnchorElement>('#exportMd').href = apiUrlFor('/api/export?format=md', state.activeBook);
  $<HTMLAnchorElement>('#exportTxt').href = apiUrlFor('/api/export?format=txt', state.activeBook);
}

const readView = createReadView({
  getSnapshot: () => state.snapshot,
  reload: () => load({ source: 'user' }),
});

const storyView = createStoryView(storyContainer, {
  openChapter: (chapterId, readerTab) => navigate('read', { chapterId, readerTab }),
});

const canonView = createCanonView(canonContainer);

const reviewCenterView = createReviewCenterView(reviewContainer, {
  openChapter: (chapterId, readerTab) => navigate('read', { chapterId, readerTab }),
  openChapterReview: (chapterId) => {
    applyView('read');
    readView.openReviewFor(chapterId);
  },
  reload: () => load({ source: 'user' }),
});

const settingsView = createSettingsView(settingsContainer, {
  reload: () => load({ source: 'user' }),
});

function renderAllNonReadViews(isSse = false) {
  renderActiveOverview();
  storyView.render(state.snapshot);
  canonView.render(state.snapshot);
  reviewCenterView.render(state.snapshot);
  settingsView.render(state.snapshot, { isSse });
}

function resetAllViewsForBookSwitch() {
  readView.resetBookState();
  storyView.resetBookState();
  canonView.resetBookState();
  reviewCenterView.resetBookState();
  settingsView.resetBookState();
}

function applyView(view: ViewId) {
  if (view !== 'read') readView.exitFocusIfActive();
  state.activeView = view;
  setCurrentView(view);
  overviewContainer.hidden = view !== 'overview';
  readContainer.hidden = view !== 'read';
  storyContainer.hidden = view !== 'story';
  canonContainer.hidden = view !== 'canon';
  reviewContainer.hidden = view !== 'review';
  settingsContainer.hidden = view !== 'settings';
  for (const btn of railButtons) {
    const active = btn.dataset.view === view;
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
}

export function navigate(
  view: ViewId,
  opts?: { chapterId?: string; readerTab?: ReaderTab; subTab?: StorySubTab },
) {
  applyView(view);
  if (view === 'read' && (opts?.chapterId || opts?.readerTab)) {
    readView.selectById(opts.chapterId, opts.readerTab);
  }
  if (view === 'overview') renderActiveOverview();
  else if (view === 'story') storyView.render(state.snapshot, { subTab: opts?.subTab });
  else if (view === 'canon') canonView.render(state.snapshot);
  else if (view === 'review') reviewCenterView.render(state.snapshot);
  else if (view === 'settings') settingsView.render(state.snapshot);
}

for (const btn of railButtons) {
  btn.onclick = () => {
    const view = btn.dataset.view as ViewId | undefined;
    if (view) navigate(view);
  };
}

function openNewBookModal() {
  newBookName.value = '';
  newBookSlug.value = '';
  newBookStatus.textContent = '';
  newBookDialog.showModal();
  newBookName.focus();
}

function renderActiveOverview() {
  renderOverview(
    overviewContainer,
    {
      shelfMode: state.shelfMode,
      books: state.books,
      activeBook: state.activeBook,
      emptyShelf: state.emptyShelf,
      snapshot: state.snapshot,
    },
    {
      switchBook: (dirName) => { void switchBook(dirName); },
      openNewBook: openNewBookModal,
      openChapter: (chapterId, readerTab) => {
        navigate('read', { chapterId, readerTab });
      },
    },
  );
}

function syncHeaderBooks() {
  const isShelf = state.shelfMode === 'shelf';
  newBookBtn.hidden = !isShelf;
  bookPicker.hidden = !isShelf || state.books.length === 0;
  bookPicker.replaceChildren();
  for (const b of state.books) {
    bookPicker.add(new Option(`${b.title} (${b.chapterCount} 章)`, b.dirName));
  }
  if (isShelf && state.activeBook) {
    bookPicker.value = state.activeBook;
  }
  updateExportLinks();
}

async function switchBook(targetDirName: string): Promise<boolean> {
  if (targetDirName === state.activeBook) return true;
  if (isDraftDirty() || settingsView.isDirty()) {
    if (!confirm('当前有未保存的工作稿或设置更改，切换书籍将放弃未保存内容。确定切换？')) {
      bookPicker.value = state.activeBook;
      return false;
    }
  }
  state.activeBook = targetDirName;
  state.activeWorkspaceId = '';
  setCurrentBook(targetDirName);
  resetAllViewsForBookSwitch();
  syncHeaderBooks();
  await load({ source: 'user' });
  return true;
}

bookPicker.onchange = () => {
  void switchBook(bookPicker.value);
};

newBookBtn.onclick = openNewBookModal;
$('#cancelNewBook').onclick = () => newBookDialog.close();
newBookForm.onsubmit = async (event) => {
  event.preventDefault();
  const title = newBookName.value.trim();
  const dirName = newBookSlug.value.trim();
  if (!title) {
    newBookStatus.textContent = '请输入书名。';
    return;
  }
  if (isDraftDirty() && !confirm('当前有未保存的工作稿，创建并切换新书将放弃未保存的编辑。确定继续？')) {
    return;
  }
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
    state.activeBook = data.dirName;
    state.activeWorkspaceId = '';
    setCurrentBook(data.dirName);
    resetAllViewsForBookSwitch();
    await load({ source: 'user' });
  } catch (err) {
    newBookStatus.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    createBookBtn.disabled = false;
  }
};

async function load(opts: { source: 'init' | 'user' | 'sse' }) {
  const request = ++revision;
  try {
    const booksRes = await fetch('/api/books', { cache: 'no-store' });
    if (request !== revision) return;
    if (booksRes.ok) {
      const data = (await booksRes.json()) as { mode: 'shelf' | 'single'; books: StudioShelfBook[] };
      if (request !== revision) return;
      state.shelfMode = data.mode;
      state.books = data.books;
      if (data.mode === 'shelf') {
        if (data.books.length === 0) {
          state.activeBook = '';
          setCurrentBook('');
        } else {
          const preferred = data.books.some((b) => b.dirName === currentBook())
            ? currentBook()
            : data.books[0]!.dirName;
          state.activeBook = preferred;
          setCurrentBook(preferred);
        }
      }
      syncHeaderBooks();
    }

    const boundBook = state.activeBook;
    const response = await fetch(apiUrlFor('/api/snapshot', boundBook), { cache: 'no-store' });
    if (!response.ok) throw Error('snapshot');
    const next = (await response.json()) as StudioSnapshot & { emptyShelf?: boolean };

    // Strict cross-book & stale-response guard
    if (request !== revision || state.activeBook !== boundBook) return;

    if (next.emptyShelf) {
      state.emptyShelf = true;
      state.snapshot = undefined;
      state.activeWorkspaceId = '';
      document.title = '书架 · Novel Studio';
      readView.updateSnapshot(undefined, { emptyShelf: true, isSse: opts.source === 'sse' });
      if (!state.hasInitializedView) {
        state.hasInitializedView = true;
        applyView('overview');
      }
      renderAllNonReadViews();
      $('#error').hidden = true;
      return;
    }

    const bookChanged =
      state.activeWorkspaceId !== '' && state.activeWorkspaceId !== next.workspaceId;
    if (bookChanged) {
      resetAllViewsForBookSwitch();
    }

    state.emptyShelf = false;
    state.snapshot = next;
    state.activeWorkspaceId = next.workspaceId;
    document.title = next.book.title + ' · Novel Studio';

    if (!state.hasInitializedView) {
      state.hasInitializedView = true;
      applyView(next.pilot ? 'read' : 'overview');
    }

    readView.updateSnapshot(next, { isSse: opts.source === 'sse' });
    renderAllNonReadViews(opts.source === 'sse');
    $('#error').hidden = true;
  } catch {
    if (request !== revision) return;
    $('#error span').textContent = state.snapshot
      ? '同步失败，当前显示上次读取的内容。'
      : '加载失败，请检查工作台服务。';
    $('#error').hidden = false;
  }
}

$('#retry').onclick = () => { void load({ source: 'user' }); };

const events = new EventSource('/api/events');
events.addEventListener('connected', () => {
  $('#live').textContent = '实时同步';
  $('#live').className = 'connected';
  if (state.snapshot || $('#error').hidden === false) void load({ source: 'sse' });
});
events.addEventListener('update', () => {
  void load({ source: 'sse' });
});
events.onerror = () => {
  $('#live').textContent = '重连中';
  $('#live').className = '';
};

applyView(state.activeView);
void load({ source: 'init' });
