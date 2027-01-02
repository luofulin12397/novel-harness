import type {
  StudioChapter,
  StudioEvent,
  StudioForeshadowThread,
  StudioSnapshot,
} from '../../../src/studio/snapshot';
import { el, icon } from '../ui-kit';

export type StorySubTab = 'outline' | 'foreshadow' | 'timeline';

export interface StoryActions {
  openChapter: (chapterId?: string, tab?: 'outline' | 'notes' | 'tasks') => void;
}

export interface StoryViewController {
  render(snapshot: StudioSnapshot | undefined, opts?: { subTab?: StorySubTab }): void;
  resetBookState(): void;
}

const FORESHADOW_LABEL: Record<StudioForeshadowThread['status'], { text: string; tone: 'ok' | 'warn' | 'muted' }> = {
  planted: { text: '待回收', tone: 'warn' },
  advanced: { text: '已推进', tone: 'warn' },
  paid_off: { text: '已兑现', tone: 'ok' },
  cancelled: { text: '已取消', tone: 'muted' },
};

function chapterStatusBadge(ch: StudioChapter): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (ch.committed) return { text: '已提交', tone: 'ok' };
  const status = typeof ch.gate?.status === 'string' ? ch.gate.status : '';
  if (status === 'approved') return { text: '已过审·待提交', tone: 'warn' };
  if (status === 'staged') return { text: '已暂存', tone: 'warn' };
  if (status === 'rejected') return { text: '已打回', tone: 'warn' };
  return { text: '草稿中', tone: 'muted' };
}

function renderEventCard(ev: StudioEvent): HTMLElement {
  const card = el('div', '', 'subCard');
  const head = el('div', '', 'bookCardTop');
  head.append(el('strong', `${ev.title} (${ev.id})`));
  const tags = [ev.pacingBeat, ev.suggestedChapters ? `建议章节：${ev.suggestedChapters}` : '']
    .filter(Boolean)
    .join(' · ');
  if (tags) head.append(el('small', tags));
  card.append(head);

  if (ev.turn) card.append(el('p', `转折：${ev.turn}`, 'ovMuted'));
  if (ev.consequence) card.append(el('p', `后果：${ev.consequence}`, 'ovMuted'));

  const meta: string[] = [];
  if (ev.participants.length) meta.push(`角色：${ev.participants.join('、')}`);
  if (ev.locations.length) meta.push(`地点：${ev.locations.join('、')}`);
  if (ev.preconditions.length) meta.push(`前置：${ev.preconditions.join('；')}`);
  if (ev.postconditions.length) meta.push(`后置：${ev.postconditions.join('；')}`);
  if (meta.length) card.append(el('small', meta.join('　|　')));
  return card;
}

export function createStoryView(container: HTMLElement, actions: StoryActions): StoryViewController {
  let activeTab: StorySubTab = 'outline';
  let foreshadowFilter: 'all' | StudioForeshadowThread['status'] = 'all';
  let selectedTimelineChapterId = '';
  let lastSnapshot: StudioSnapshot | undefined;

  function draw() {
    const snap = lastSnapshot;
    const wrap = el('div', '', 'ovWrap');

    if (!snap) {
      const empty = el('section', '', 'emptyCard');
      empty.append(el('h2', '尚未选择书籍'), el('p', '请先在书架中选择或新建一部小说。'));
      wrap.append(empty);
      container.replaceChildren(wrap);
      return;
    }

    // Header + Sub-tabs
    const header = el('section', '', 'ovBanner');
    const titleWrap = el('div', '', 'ovTitleRow');
    titleWrap.append(icon('story'), el('h1', `剧情 · ${snap.book.title}`));
    const subTabs = el('div', '', 'pillTabs');
    const tabs: Array<{ id: StorySubTab; label: string }> = [
      { id: 'outline', label: `大纲 (${snap.parts.length} 卷 / ${snap.events.length} 事件)` },
      { id: 'foreshadow', label: `伏笔 (${snap.foreshadows.length})` },
      { id: 'timeline', label: `时间线 (${snap.stateTimeline.length})` },
    ];
    for (const t of tabs) {
      const btn = el('button', t.label, t.id === activeTab ? 'pillTab active' : 'pillTab');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(t.id === activeTab));
      btn.onclick = () => {
        activeTab = t.id;
        draw();
      };
      subTabs.append(btn);
    }
    header.append(titleWrap, subTabs);
    wrap.append(header);

    if (activeTab === 'outline') {
      renderOutline(wrap, snap);
    } else if (activeTab === 'foreshadow') {
      renderForeshadow(wrap, snap);
    } else {
      renderTimeline(wrap, snap);
    }

    container.replaceChildren(wrap);
  }

  function renderOutline(wrap: HTMLElement, snap: StudioSnapshot) {
    if (snap.prewrite.premise.trim() || snap.prewrite.arc.trim()) {
      const preCard = el('section', '', 'ovCard');
      preCard.append(el('h3', '前期设定（核心梗概 / 全书弧光）', 'sectionTitle'));
      if (snap.prewrite.premise.trim()) {
        const d = el('details', '', 'foldBlock');
        d.append(el('summary', '核心梗概 (premise.md)'), el('pre', snap.prewrite.premise.trim(), 'textPre'));
        preCard.append(d);
      }
      if (snap.prewrite.arc.trim()) {
        const d = el('details', '', 'foldBlock');
        d.append(el('summary', '全书弧光 (arc.md)'), el('pre', snap.prewrite.arc.trim(), 'textPre'));
        preCard.append(d);
      }
      wrap.append(preCard);
    }

    const partsCard = el('section', '', 'ovCard');
    partsCard.append(el('h3', `分卷与事件链 (${snap.parts.length} 卷 · ${snap.events.length} 事件)`, 'sectionTitle'));
    if (snap.parts.length === 0 && snap.events.length === 0) {
      partsCard.append(el('p', '当前尚未创建分卷或事件大纲（outline/parts、outline/events）。', 'ovMuted'));
    } else {
      const usedEventIds = new Set<string>();
      for (const part of snap.parts) {
        const partBox = el('div', '', 'partBlock');
        const head = el('div', '', 'bookCardTop');
        const budget =
          part.minChapters != null || part.maxChapters != null
            ? `章节预算：${part.minChapters ?? '?'}–${part.maxChapters ?? '?'} 章`
            : '';
        head.append(el('strong', `${part.title} (${part.id})`));
        if (budget) head.append(el('span', budget, 'pill muted'));
        partBox.append(head);
        if (part.arcGoal) partBox.append(el('p', `卷目标：${part.arcGoal}`, 'ovMuted'));
        if (part.climax) partBox.append(el('p', `高潮：${part.climax}`, 'ovMuted'));

        const partEvents = snap.events.filter(
          (ev) => ev.partId === part.id || part.events.includes(ev.id),
        );
        if (partEvents.length > 0) {
          const evList = el('div', '', 'stackList');
          for (const ev of partEvents) {
            usedEventIds.add(ev.id);
            evList.append(renderEventCard(ev));
          }
          partBox.append(evList);
        }
        partsCard.append(partBox);
      }

      const orphanEvents = snap.events.filter((ev) => !usedEventIds.has(ev.id));
      if (orphanEvents.length > 0) {
        partsCard.append(el('h4', '未归卷事件', 'ovSubHeading'));
        const evList = el('div', '', 'stackList');
        for (const ev of orphanEvents) evList.append(renderEventCard(ev));
        partsCard.append(evList);
      }
    }
    wrap.append(partsCard);

    // Chapter index
    const chCard = el('section', '', 'ovCard');
    chCard.append(el('h3', `章节清单 (${snap.chapters.length} 章)`, 'sectionTitle'));
    if (snap.chapters.length === 0) {
      chCard.append(el('p', '暂无正文章节。', 'ovMuted'));
    } else {
      const list = el('div', '', 'actionList');
      for (const ch of snap.chapters) {
        const badge = chapterStatusBadge(ch);
        const btn = el('button', '', 'actionRow');
        btn.type = 'button';
        const left = el('div', '', 'actionRowMain');
        left.append(
          el('strong', `${ch.title}`),
          el('span', `${ch.id} · ${ch.wordCount.toLocaleString('zh-CN')} 字${ch.summary ? ' · ' + ch.summary : ''}`),
        );
        btn.append(left, el('span', badge.text, `pill ${badge.tone}`));
        btn.onclick = () => actions.openChapter(ch.id, 'outline');
        list.append(btn);
      }
      chCard.append(list);
    }
    wrap.append(chCard);
  }

  function renderForeshadow(wrap: HTMLElement, snap: StudioSnapshot) {
    if (snap.health.unscheduledForeshadow.length > 0) {
      const warnCard = el('section', '', 'ovCard warnBorder');
      warnCard.append(
        el('h3', `未排期伏笔提醒 (${snap.health.unscheduledForeshadow.length})`, 'sectionTitle'),
        el(
          'p',
          snap.health.unscheduledForeshadow
            .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
            .join(' · '),
          'ovMuted',
        ),
      );
      wrap.append(warnCard);
    }

    const filterRow = el('div', '', 'filterRow');
    const filters: Array<{ id: 'all' | StudioForeshadowThread['status']; label: string }> = [
      { id: 'all', label: `全部 (${snap.foreshadows.length})` },
      { id: 'planted', label: `待回收 (${snap.foreshadows.filter((f) => f.status === 'planted').length})` },
      { id: 'advanced', label: `已推进 (${snap.foreshadows.filter((f) => f.status === 'advanced').length})` },
      { id: 'paid_off', label: `已兑现 (${snap.foreshadows.filter((f) => f.status === 'paid_off').length})` },
      { id: 'cancelled', label: `已取消 (${snap.foreshadows.filter((f) => f.status === 'cancelled').length})` },
    ];
    for (const f of filters) {
      const btn = el('button', f.label, f.id === foreshadowFilter ? 'pillTab active' : 'pillTab');
      btn.type = 'button';
      btn.onclick = () => {
        foreshadowFilter = f.id;
        draw();
      };
      filterRow.append(btn);
    }
    wrap.append(filterRow);

    const visible = snap.foreshadows.filter(
      (f) => foreshadowFilter === 'all' || f.status === foreshadowFilter,
    );
    if (visible.length === 0) {
      const empty = el('section', '', 'emptyCard');
      empty.append(el('p', '当前筛选条件下没有伏笔记录。'));
      wrap.append(empty);
      return;
    }

    const list = el('div', '', 'stackList');
    for (const thread of visible) {
      const badge = FORESHADOW_LABEL[thread.status];
      const card = el('section', '', 'ovCard');
      const head = el('div', '', 'bookCardTop');
      head.append(el('strong', thread.id), el('span', badge.text, `pill ${badge.tone}`));
      card.append(head);
      if (thread.description) card.append(el('p', thread.description, 'ovMuted'));

      const jumps = el('div', '', 'inlineActions');
      if (thread.plantedChapter) {
        const b = el('button', `埋设：${thread.plantedChapter}`);
        b.type = 'button';
        b.onclick = () => actions.openChapter(thread.plantedChapter!, 'outline');
        jumps.append(b);
      }
      if (thread.lastChapter && thread.lastChapter !== thread.plantedChapter) {
        const b = el('button', `最新进展：${thread.lastChapter}`);
        b.type = 'button';
        b.onclick = () => actions.openChapter(thread.lastChapter!, 'outline');
        jumps.append(b);
      }
      if (jumps.childElementCount) card.append(jumps);

      const evList = el('div', '', 'stackList');
      for (const ev of thread.events) {
        const row = el('div', '', 'subCard');
        const label = [ev.op, ev.chapterId ?? '', ev.origin ?? ''].filter(Boolean).join(' · ');
        row.append(el('small', label));
        if (ev.description) row.append(el('p', ev.description, 'ovMuted'));
        if (ev.evidenceQuote) row.append(el('blockquote', ev.evidenceQuote, 'quoteBox'));
        evList.append(row);
      }
      card.append(evList);
      list.append(card);
    }
    wrap.append(list);
  }

  function renderTimeline(wrap: HTMLElement, snap: StudioSnapshot) {
    if (snap.stateTimeline.length === 0) {
      const empty = el('section', '', 'emptyCard');
      empty.append(el('p', '暂无故事时间线快照（需要至少一章正文或状态记录）。'));
      wrap.append(empty);
      return;
    }

    const activePoint =
      snap.stateTimeline.find((p) => p.chapterId === selectedTimelineChapterId) ??
      snap.stateTimeline[snap.stateTimeline.length - 1]!;
    selectedTimelineChapterId = activePoint.chapterId;

    const bar = el('section', '', 'ovCard');
    const barRow = el('div', '', 'bookCardTop');
    const selectWrap = el('label', '', 'inlineField');
    selectWrap.append(el('span', '查看章节节点：'));
    const select = document.createElement('select');
    for (const pt of snap.stateTimeline) {
      select.add(new Option(`${pt.chapterTitle} (${pt.asOfStoryTime})`, pt.chapterId));
    }
    select.value = activePoint.chapterId;
    select.onchange = () => {
      selectedTimelineChapterId = select.value;
      draw();
    };
    selectWrap.append(select);

    const openBtn = el('button', '打开本章正文', 'primary');
    openBtn.type = 'button';
    openBtn.onclick = () => actions.openChapter(activePoint.chapterId, 'outline');
    barRow.append(selectWrap, openBtn);
    bar.append(barRow, el('small', `当前故事时间：${activePoint.asOfStoryTime}`));
    wrap.append(bar);

    // Characters state
    const charEntries = Object.entries(activePoint.characters);
    const charCard = el('section', '', 'ovCard');
    charCard.append(el('h3', `角色状态 (${charEntries.length})`, 'sectionTitle'));
    if (charEntries.length === 0) {
      charCard.append(el('p', '该时间点暂无已记录的角色状态。', 'ovMuted'));
    } else {
      const grid = el('div', '', 'recentGrid');
      for (const [id, st] of charEntries) {
        const entity = snap.entities.find((e) => e.id === id);
        const c = el('div', '', 'subCard');
        const head = el('div', '', 'bookCardTop');
        head.append(
          el('strong', entity ? `${entity.name} (${id})` : id),
          el('span', st.alive ? '存活' : '已故', st.alive ? 'pill ok' : 'pill warn'),
        );
        c.append(head);
        c.append(el('small', `位置：${st.location ?? '未知'}`));
        if (st.possessions.length > 0) {
          c.append(el('small', `持有物品：${st.possessions.join('、')}`));
        }
        grid.append(c);
      }
      charCard.append(grid);
    }
    wrap.append(charCard);

    // Epistemic facts (readerKnows / beliefs)
    const epCard = el('section', '', 'ovCard');
    epCard.append(el('h3', '信息差与认知状态', 'sectionTitle'));
    const readerKnows = Array.isArray(activePoint.readerKnows) ? activePoint.readerKnows : [];
    const beliefs = Array.isArray(activePoint.beliefs) ? activePoint.beliefs : [];
    const stanceLabel: Record<string, string> = {
      believes_true: '信以为真',
      believes_false: '以为是假',
      suspects: '怀疑',
      unaware: '不知情',
    };
    if (readerKnows.length === 0 && beliefs.length === 0) {
      epCard.append(el('p', '该时间点暂无认知与信息差记录。', 'ovMuted'));
    } else {
      if (readerKnows.length > 0) {
        epCard.append(el('h4', '读者已知信息', 'ovSubHeading'));
        const ul = el('ul', '', 'plainList');
        for (const fact of readerKnows) ul.append(el('li', String(fact)));
        epCard.append(ul);
      }
      if (beliefs.length > 0) {
        epCard.append(el('h4', '角色认知 / 误判', 'ovSubHeading'));
        const list = el('div', '', 'stackList');
        for (const b of beliefs) {
          const entity = snap.entities.find((e) => e.id === b.holderId);
          const row = el('div', '', 'subCard');
          row.append(
            el('strong', entity ? `${entity.name} (${b.holderId})` : b.holderId),
            el(
              'p',
              `${b.propositionId} · ${stanceLabel[b.stance] ?? b.stance}（事实：${b.truthValue ? '真' : '假'}）`,
              'ovMuted',
            ),
          );
          list.append(row);
        }
        epCard.append(list);
      }
    }
    wrap.append(epCard);
  }

  return {
    render(snapshot, opts) {
      lastSnapshot = snapshot;
      if (opts?.subTab) activeTab = opts.subTab;
      draw();
    },
    resetBookState() {
      foreshadowFilter = 'all';
      selectedTimelineChapterId = '';
    },
  };
}
