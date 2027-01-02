let activeBook = new URLSearchParams(location.search).get('book')?.trim() ?? '';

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

export function apiUrl(path: string): string {
  if (!activeBook) return path;
  const sep = path.includes('?') ? '&' : '?';
  return path + sep + 'book=' + encodeURIComponent(activeBook);
}
