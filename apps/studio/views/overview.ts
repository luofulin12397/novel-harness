import type { StudioChapter, StudioSnapshot } from '../../../src/studio/snapshot';
import type { StudioShelfBook } from '../../../src/studio/server';
import { el, icon } from '../ui-kit';

export interface OverviewState {
  shelfMode: 'shelf' | 'single';
  books: StudioShelfBook[];
  activeBook: string;
  emptyShelf: boolean;
  snapshot: StudioSnapshot | undefined;
}

export interface OverviewActions {
  switchBook: (dirName: string) => void;
  openNewBook: () => void;
  openChapter: (chapterId?: string, tab?: 'outline' | 'notes' | 'tasks') => void;
}

export function isChapterCommitted(chapter: StudioChapter): boolean {
  if (typeof chapter.committed === 'boolean') return chapter.committed;
  const gate = chapter.gate as { committedDeltaHash?: unknown } | null;
  return Boolean(gate && typeof gate.committedDeltaHash === 'string' && gate.committedDeltaHash.length > 0);
}

function gateLabel(chapter: StudioChapter): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (isChapterCommitted(chapter)) return { text: '已提交', tone: 'ok' };
  const status = typeof chapter.gate?.status === 'string' ? chapter.gate.status : '';
  if (status === 'approved') return { text: '已过审·待提交', tone: 'warn' };
  if (status === 'staged') return { text: '已暂存·待审', tone: 'warn' };
  if (status === 'rejected') return { text: '已打回', tone: 'warn' };
  return { text: '草稿中', tone: 'muted' };
}

function renderShelfSection(state: OverviewState, actions: OverviewActions): HTMLElement | null {
  if (state.shelfMode !== 'shelf') return null;
  const section = el('section', '', 'ovSection');
  const head = el('div', '', 'ovSectionHead');
  const titleWrap = el('div', '', 'ovTitleRow');
  titleWrap.append(icon('book'), el('h2', `我的书架 (${state.books.length})`));
  const addBtn = el('button', '+ 新建小说', 'primary');
  addBtn.type = 'button';
  addBtn.onclick = actions.openNewBook;
  head.append(titleWrap, addBtn);
  section.append(head);

  const grid = el('div', '', 'shelfGrid');
  for (const book of state.books) {
    const active = book.dirName === state.activeBook;
    const card = el('button', '', active ? 'bookCard active' : 'bookCard');
    card.type = 'button';
    if (active) card.setAttribute('aria-current', 'true');
    const top = el('div', '', 'bookCardTop');
    top.append(el('strong', book.title));
    if (active) top.append(el('span', '当前', 'pill ok'));
    const sub = el('div', '', 'bookCardMeta');
    sub.append(el('code', book.dirName), el('span', `${book.chapterCount} 章`));
    card.append(top, sub);
    card.onclick = () => {
      if (!active) actions.switchBook(book.dirName);
    };
    grid.append(card);
  }
  section.append(grid);
  return section;
}

function renderBudgetMeter(label: string, chars: number, limit: number): HTMLElement {
  const ratio = limit > 0 ? chars / limit : 0;
  const tone = ratio > 1 ? 'danger' : ratio >= 0.85 ? 'warn' : 'ok';
  const row = el('div', '', 'budgetRow');
  const head = el('div', '', 'budgetHead');
  head.append(
    el('span', label),
    el('small', `${chars.toLocaleString('zh-CN')} / ${limit.toLocaleString('zh-CN')} 字`, `tone-${tone}`),
  );
  const track = el('div', '', 'budgetTrack');
  const fill = el('div', '', `budgetFill ${tone}`);
  fill.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
  track.append(fill);
  row.append(head, track);
  return row;
}

export function renderOverview(
  container: HTMLElement,
  state: OverviewState,
  actions: OverviewActions,
): void {
  const frag = document.createDocumentFragment();
  const wrap = el('div', '', 'ovWrap');

  // State 1: Empty shelf (0 books)
  if (state.emptyShelf || (state.shelfMode === 'shelf' && state.books.length === 0)) {
    const hero = el('section', '', 'emptyCard');
    hero.append(
      icon('book'),
      el('h2', '书架暂无小说'),
      el('p', '创建一个新的书稿工作区，系统会自动初始化 book.yaml、大纲与章节目录。'),
    );
    const cta = el('button', '+ 创建第一部小说', 'primary');
    cta.type = 'button';
    cta.onclick = actions.openNewBook;
    hero.append(cta);
    wrap.append(hero);
    frag.append(wrap);
    container.replaceChildren(frag);
    return;
  }

  const shelfSection = renderShelfSection(state, actions);
  if (shelfSection) wrap.append(shelfSection);

  const snap = state.snapshot;
  if (!snap) {
    const loading = el('section', '', 'emptyCard');
    loading.append(el('p', '正在读取当前书籍快照…'));
    wrap.append(loading);
    frag.append(wrap);
    container.replaceChildren(frag);
    return;
  }

  // Book header banner
  const banner = el('section', '', 'ovBanner');
  const bannerMain = el('div');
  const metaParts: string[] = [];
  if (state.activeBook) metaParts.push(state.activeBook);
  if (snap.book.author) metaParts.push(`作者：${snap.book.author}`);
  if (snap.book.targetChapters) metaParts.push(`目标 ${snap.book.targetChapters} 章`);
  metaParts.push(`健康画像：${snap.health.profile}`);
  bannerMain.append(el('h1', snap.book.title), el('small', metaParts.join(' · ')));

  const latest = snap.chapters.at(-1);
  const bannerActions = el('div', '', 'ovBannerActions');
  const continueBtn = el('button', latest ? `继续阅读 · ${latest.title}` : '打开正文工作台', 'primary');
  continueBtn.type = 'button';
  continueBtn.onclick = () => actions.openChapter(latest?.id, 'outline');
  bannerActions.append(continueBtn);
  banner.append(bannerMain, bannerActions);
  wrap.append(banner);

  // State 2: Empty book (0 chapters)
  if (snap.chapters.length === 0) {
    const emptyBook = el('section', '', 'emptyCard');
    emptyBook.append(
      el('h2', '本书尚无正文章节'),
      el(
        'p',
        `当前已建 ${snap.stats.partCount} 个分卷、${snap.stats.entityCount} 条设定词条。可以通过 CLI 或 MCP 起草第一章，保存后工作台会实时同步显示。`,
      ),
    );
    const goRead = el('button', '进入正文视图');
    goRead.type = 'button';
    goRead.onclick = () => actions.openChapter(undefined, 'outline');
    emptyBook.append(goRead);
    wrap.append(emptyBook);
    frag.append(wrap);
    container.replaceChildren(frag);
    return;
  }

  // State 3: Normal book — 10-second 4-question dashboard
  const committedCount = snap.chapters.filter(isChapterCommitted).length;
  const openNotes = snap.notes.filter((n) => n.status === 'open');
  const uncommittedChapters = snap.chapters.filter((c) => !isChapterCommitted(c));

  // Q1: Where am I? (KPI Strip)
  const kpiGrid = el('section', '', 'kpiGrid');
  const kpis: Array<{ label: string; value: string; sub: string }> = [
    {
      label: '全书字数',
      value: snap.stats.totalWords.toLocaleString('zh-CN'),
      sub: `共 ${snap.stats.chapterCount} 章`,
    },
    {
      label: '已提交章节',
      value: `${committedCount} / ${snap.stats.chapterCount}`,
      sub: uncommittedChapters.length ? `${uncommittedChapters.length} 章待定稿/提交` : '全部已提交',
    },
    {
      label: '分卷与设定',
      value: `${snap.stats.partCount} 卷 · ${snap.stats.entityCount} 词条`,
      sub: `伏笔 ${snap.stats.openForeshadowCount} 待回收 / ${snap.stats.paidOffForeshadowCount} 已回收`,
    },
    {
      label: '待处理批注',
      value: String(openNotes.length),
      sub: openNotes.length ? '点击下方条目直达定位' : '当前无积压批注',
    },
  ];
  for (const kpi of kpis) {
    const card = el('div', '', 'kpiCard');
    card.append(el('small', kpi.label), el('strong', kpi.value), el('span', kpi.sub));
    kpiGrid.append(card);
  }
  wrap.append(kpiGrid);

  // Two-column main dashboard: Health & Risks | Needs My Decision
  const columns = el('div', '', 'ovColumns');

  // Left: Health & Risks + Part Progress
  const healthCard = el('section', '', 'ovCard');
  const healthHead = el('div', '', 'ovTitleRow');
  healthHead.append(icon('alert'), el('h3', '健康与风险'));
  healthCard.append(healthHead);

  const healthGrid = el('div', '', 'healthPills');
  const riskItems = [
    { label: '待同步变更 (dirty)', count: snap.health.dirty.length },
    { label: '过期产物 (stale)', count: snap.health.stale.length },
    { label: '未排期伏笔', count: snap.health.unscheduledForeshadow.length },
  ];
  for (const item of riskItems) {
    const pill = el('div', '', item.count > 0 ? 'healthItem warn' : 'healthItem ok');
    pill.append(el('span', item.label), el('strong', String(item.count)));
    healthGrid.append(pill);
  }
  healthCard.append(healthGrid);

  const budgetWrap = el('div', '', 'budgetWrap');
  budgetWrap.append(
    renderBudgetMeter('固定公理 (Pinned Axioms)', snap.rules.axioms.chars, snap.rules.axioms.limit),
    renderBudgetMeter('文风手册 (Style Guide)', snap.rules.styleGuide.chars, snap.rules.styleGuide.limit),
  );
  healthCard.append(budgetWrap);

  if (snap.parts.length > 0) {
    const partHeading = el('h4', '分卷概览', 'ovSubHeading');
    healthCard.append(partHeading);
    const partList = el('div', '', 'partMiniList');
    for (const part of snap.parts) {
      const row = el('div', '', 'partMiniRow');
      const range =
        part.minChapters != null || part.maxChapters != null
          ? `${part.minChapters ?? '?'}–${part.maxChapters ?? '?'} 章`
          : `${part.events.length} 事件`;
      row.append(el('strong', part.title || part.id), el('small', range));
      partList.append(row);
    }
    healthCard.append(partList);
  }

  // Right: Needs My Decision
  const decisionCard = el('section', '', 'ovCard');
  const decisionHead = el('div', '', 'ovTitleRow');
  decisionHead.append(icon('review'), el('h3', '需要我拍板'));
  decisionCard.append(decisionHead);

  if (openNotes.length === 0 && uncommittedChapters.length === 0) {
    decisionCard.append(el('p', '当前没有待处理批注或未提交章节，可以安心继续下一章。', 'ovMuted'));
  } else {
    if (openNotes.length > 0) {
      decisionCard.append(el('h4', `待处理批注 (${openNotes.length})`, 'ovSubHeading'));
      const noteList = el('div', '', 'actionList');
      for (const note of openNotes.slice(0, 6)) {
        const ch = snap.chapters.find((c) => c.id === note.chapterId);
        const btn = el('button', '', 'actionRow');
        btn.type = 'button';
        const left = el('div', '', 'actionRowMain');
        left.append(
          el('strong', ch ? `${ch.title}` : note.chapterId),
          el('span', note.note.slice(0, 72) + (note.note.length > 72 ? '…' : '')),
        );
        btn.append(left, el('span', '查看批注', 'pill warn'));
        btn.onclick = () => actions.openChapter(note.chapterId, 'notes');
        noteList.append(btn);
      }
      decisionCard.append(noteList);
    }

    if (uncommittedChapters.length > 0) {
      decisionCard.append(el('h4', `未提交章节 (${uncommittedChapters.length})`, 'ovSubHeading'));
      const chList = el('div', '', 'actionList');
      for (const ch of uncommittedChapters.slice(0, 6)) {
        const badge = gateLabel(ch);
        const btn = el('button', '', 'actionRow');
        btn.type = 'button';
        const left = el('div', '', 'actionRowMain');
        left.append(el('strong', ch.title), el('span', `${ch.id} · ${ch.wordCount.toLocaleString('zh-CN')} 字`));
        btn.append(left, el('span', badge.text, `pill ${badge.tone}`));
        btn.onclick = () => actions.openChapter(ch.id, 'outline');
        chList.append(btn);
      }
      decisionCard.append(chList);
    }
  }

  columns.append(healthCard, decisionCard);
  wrap.append(columns);

  // Recent chapters quick-jump
  const recentCard = el('section', '', 'ovCard');
  const recentHead = el('div', '', 'ovTitleRow');
  recentHead.append(icon('list'), el('h3', '最近章节'));
  recentCard.append(recentHead);
  const recentList = el('div', '', 'recentGrid');
  for (const ch of snap.chapters.slice(-6).reverse()) {
    const badge = gateLabel(ch);
    const btn = el('button', '', 'recentCard');
    btn.type = 'button';
    const top = el('div', '', 'bookCardTop');
    top.append(el('strong', ch.title), el('span', badge.text, `pill ${badge.tone}`));
    btn.append(top, el('small', `${ch.id} · ${ch.wordCount.toLocaleString('zh-CN')} 字`));
    btn.onclick = () => actions.openChapter(ch.id, 'outline');
    recentList.append(btn);
  }
  recentCard.append(recentList);
  wrap.append(recentCard);

  frag.append(wrap);
  container.replaceChildren(frag);
}
