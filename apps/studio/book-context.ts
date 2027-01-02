export type ViewId = 'overview' | 'read' | 'story' | 'canon' | 'review' | 'settings';

const VALID_VIEWS = new Set<ViewId>(['overview', 'read', 'story', 'canon', 'review', 'settings']);

let activeBook = new URLSearchParams(location.search).get('book')?.trim() ?? '';
const rawView = new URLSearchParams(location.search).get('view')?.trim() ?? '';
let activeView: ViewId | null = VALID_VIEWS.has(rawView as ViewId) ? (rawView as ViewId) : null;

export function currentBook(): string {
  return activeBook;
}

export function setCurrentBook(book: string): void {
  activeBook = book.trim();
  const url = new URL(location.href);
  if (activeBook) url.searchParams.set('book', activeBook);
  else url.searchParams.delete('book');
  history.replaceState(null, '', url);
}

export function initialViewFromUrl(): ViewId | null {
  return activeView;
}

export function setCurrentView(view: ViewId): void {
  activeView = view;
  const url = new URL(location.href);
  url.searchParams.set('view', view);
  history.replaceState(null, '', url);
}

export function apiUrlFor(path: string, book: string): string {
  const trimmed = book.trim();
  if (!trimmed) return path;
  const sep = path.includes('?') ? '&' : '?';
  return path + sep + 'book=' + encodeURIComponent(trimmed);
}

export function apiUrl(path: string): string {
  return apiUrlFor(path, activeBook);
}
