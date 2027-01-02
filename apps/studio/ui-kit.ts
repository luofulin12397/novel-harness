const paths = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1v-9.5Z',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  story: 'M4 6h6v6H4zm10 0h6v6h-6zM9 12v3h6v-3M12 15v5',
  canon: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 4 2.5 5.5L20 14l-5.5 2.5L12 22l-2.5-5.5L4 14l5.5-2.5Z',
  review: 'M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9',
  settings: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M10 16v4',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l-1-1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  down: 'm6 9 6 6 6-6',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  arrow: 'M6 18 18 6M7 6h11v11',
  list: 'M4 5h16M4 12h16M4 19h16',
  focus: 'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  panel: 'M3 4h18v16H3zM14 4v16',
  people: 'M16 20v-2a6 5 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M18 4q5 3 0 6m1 4q3 1 3 6',
  pin: 'M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  hook: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z',
  box: 'm12 2 9 5v10l-9 5-9-5V7Zm0 20V12L3 7m9 5 9-5',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  plus: 'M12 5v14M5 12h14',
} as const;

export type Icon = keyof typeof paths;

export function icon(name: Icon): HTMLElement {
  const element = document.createElement('i');
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="' +
    paths[name] +
    '"/></svg>';
  return element;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function hydrateIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((node) => {
    const key = node.dataset.icon as Icon | undefined;
    if (key && key in paths) node.replaceWith(icon(key));
  });
}
