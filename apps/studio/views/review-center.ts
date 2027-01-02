import { apiUrlFor, currentBook } from '../book-context';
import type { StudioSnapshot } from '../../../src/studio/snapshot';
import { el, icon } from '../ui-kit';

type NoteFilter = 'open' | 'resolved' | 'all';

export interface ReviewCenterActions {
  openChapter: (chapterId?: string, tab?: 'outline' | 'notes' | 'tasks') => void;
  openChapterReview: (chapterId: string) => void;
  reload: () => Promise<void>;
}

export interface ReviewCenterController {
  render(snapshot: StudioSnapshot | undefined): void;
  resetBookState(): void;
}

const ROLE_LABELS: Record<'reader' | 'consistency', string> = {
  reader: '读者视角审阅',
  consistency: '一致性审阅',
};

const DIM_LABELS: Record<'consistency' | 'reader' | 'delta', string> = {
  consistency: '一致性',
  reader: '读者体验',
  delta: '状态增量',
};

function matchesHealthItem(items: unknown[], chapterId: string): boolean {
  return items.some((item) => {
    if (typeof item === 'string') return item === chapterId || item.includes(chapterId);
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      return rec.chapterId === chapterId || rec.target === chapterId || rec.id === chapterId;
    }
    return false;
  });
}

export function createReviewCenterView(
  container: HTMLElement,
  actions: ReviewCenterActions,
): ReviewCenterController {
  let noteFilter: NoteFilter = 'open';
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

    const boundBook = currentBook();
    const boundWorkspaceId = snap.workspaceId;

    const header = el('section', '', 'ovBanner');
    const titleWrap = el('div', '', 'ovTitleRow');
    titleWrap.append(icon('review'), el('h1', `审阅中心 · ${snap.book.title}`));
    header.append(titleWrap);
    wrap.append(header);

    // 1. Actionable chapter queue (strictly driven by domain reviewSummary + health + committed)
    const actionable = snap.chapters
      .map((ch) => {
        const isDirty = matchesHealthItem(snap.health.dirty, ch.id);
        const isStale = matchesHealthItem(snap.health.stale, ch.id);
        const rs = ch.reviewSummary;
        const needsAction =
          rs.hasActiveCandidate ||
          rs.activeBlockingCount > 0 ||
          rs.staleBlockerCount > 0 ||
          rs.missingRoles.length > 0 ||
          rs.candidateUnverified ||
          isDirty ||
          isStale ||
          !ch.committed;
        return { ch, isDirty, isStale, rs, needsAction };
      })
      .filter((item) => item.needsAction);

    const queueCard = el('section', '', 'ovCard');
    queueCard.append(el('h3', `待处理章节队列 (${actionable.length})`, 'sectionTitle'));
    if (actionable.length === 0) {
      queueCard.append(el('p', '全部章节已提交且无当前版本阻塞项、待审候选或健康告警。', 'ovMuted'));
    } else {
      const list = el('div', '', 'stackList');
      for (const { ch, isDirty, isStale, rs } of actionable) {
        const row = el('div', '', 'subCard');
        const head = el('div', '', 'bookCardTop');
        head.append(el('strong', `${ch.title} (${ch.id})`));

        const pills = el('div', '', 'inlineActions');
        if (rs.hasActiveCandidate) pills.append(el('span', '有活跃候选', 'pill warn'));
        if (rs.activeBlockingCount > 0) pills.append(el('span', `${rs.activeBlockingCount} 个阻塞项`, 'pill danger'));
        if (rs.staleBlockerCount > 0) pills.append(el('span', `${rs.staleBlockerCount} 个旧版未撤销阻塞`, 'pill warn'));
        if (rs.missingRoles.length > 0) {
          pills.append(
            el('span', `缺双审：${rs.missingRoles.map((r) => ROLE_LABELS[r]).join('、')}`, 'pill warn'),
          );
        }
        if (rs.candidateUnverified) pills.append(el('span', '候选待核验', 'pill warn'));
        if (isDirty) pills.append(el('span', 'dirty', 'pill warn'));
        if (isStale) pills.append(el('span', 'stale', 'pill warn'));
        if (!ch.committed) pills.append(el('span', '未提交', 'pill muted'));
        head.append(pills);
        row.append(head);

        const activeBlockers = rs.findings.filter((f) => f.severity === 'blocking');
        if (activeBlockers.length > 0) {
          const ul = el('ul', '', 'plainList');
          for (const f of activeBlockers) {
            ul.append(el('li', `[${DIM_LABELS[f.dimension]}] L${f.startLine}–${f.endLine}：${f.message}`));
          }
          row.append(ul);
        }

        const btns = el('div', '', 'inlineActions');
        if (rs.hasActiveCandidate) {
          const reviewBtn = el('button', '打开候选审阅 Diff', 'primary');
          reviewBtn.type = 'button';
          reviewBtn.onclick = () => actions.openChapterReview(ch.id);
          btns.append(reviewBtn);
        }
        const readBtn = el('button', '定位到正文');
        readBtn.type = 'button';
        readBtn.onclick = () => actions.openChapter(ch.id, 'outline');
        btns.append(readBtn);
        row.append(btns);
        list.append(row);
      }
      queueCard.append(list);
    }
    wrap.append(queueCard);

    // 2. Cross-chapter Editor Notes
    const notesCard = el('section', '', 'ovCard');
    const notesHead = el('div', '', 'bookCardTop');
    notesHead.append(el('h3', `全书批注 (${snap.notes.length})`, 'sectionTitle'));
    const filterRow = el('div', '', 'pillTabs');
    const filters: Array<{ id: NoteFilter; label: string }> = [
      { id: 'open', label: `待处理 (${snap.notes.filter((n) => n.status === 'open').length})` },
      { id: 'resolved', label: `已解决 (${snap.notes.filter((n) => n.status === 'resolved').length})` },
      { id: 'all', label: `全部 (${snap.notes.length})` },
    ];
    for (const f of filters) {
      const btn = el('button', f.label, f.id === noteFilter ? 'pillTab active' : 'pillTab');
      btn.type = 'button';
      btn.onclick = () => {
        noteFilter = f.id;
        draw();
      };
      filterRow.append(btn);
    }
    notesHead.append(filterRow);
    notesCard.append(notesHead);

    const visibleNotes = snap.notes.filter((n) => noteFilter === 'all' || n.status === noteFilter);
    if (visibleNotes.length === 0) {
      notesCard.append(el('p', '当前筛选条件下没有批注。', 'ovMuted'));
    } else {
      const list = el('div', '', 'stackList');
      for (const note of visibleNotes) {
        const ch = snap.chapters.find((c) => c.id === note.chapterId);
        const card = el('div', '', 'subCard');
        const head = el('div', '', 'bookCardTop');
        head.append(
          el('strong', ch ? `${ch.title} (${note.chapterId})` : note.chapterId),
          el('span', note.status === 'resolved' ? '已解决' : '待处理', note.status === 'resolved' ? 'pill ok' : 'pill warn'),
        );
        card.append(head);
        if (note.quote) card.append(el('blockquote', note.quote, 'quoteBox'));
        card.append(el('p', note.note, 'ovMuted'));

        const btns = el('div', '', 'inlineActions');
        const jumpBtn = el('button', '定位章节');
        jumpBtn.type = 'button';
        jumpBtn.onclick = () => actions.openChapter(note.chapterId, 'notes');

        const toggleBtn = el('button', note.status === 'resolved' ? '重新打开' : '标记已解决');
        toggleBtn.type = 'button';
        toggleBtn.onclick = async () => {
          toggleBtn.disabled = true;
          try {
            await fetch(apiUrlFor('/api/notes/' + encodeURIComponent(note.id), boundBook), {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                'X-Novel-Studio': '1',
                'X-Novel-Workspace': boundWorkspaceId,
              },
              body: JSON.stringify({ status: note.status === 'resolved' ? 'open' : 'resolved' }),
            });
            await actions.reload();
          } finally {
            toggleBtn.disabled = false;
          }
        };

        const delBtn = el('button', '删除');
        delBtn.type = 'button';
        delBtn.onclick = async () => {
          if (!confirm('确认删除这条批注？')) return;
          delBtn.disabled = true;
          try {
            await fetch(apiUrlFor('/api/notes/' + encodeURIComponent(note.id), boundBook), {
              method: 'DELETE',
              headers: {
                'X-Novel-Studio': '1',
                'X-Novel-Workspace': boundWorkspaceId,
              },
            });
            await actions.reload();
          } finally {
            delBtn.disabled = false;
          }
        };

        btns.append(jumpBtn, toggleBtn, delBtn);
        card.append(btns);
        list.append(card);
      }
      notesCard.append(list);
    }
    wrap.append(notesCard);

    // 3. Collapsible recent audit log (latest 20)
    const auditCard = el('section', '', 'ovCard');
    const details = el('details', '', 'foldBlock');
    details.append(el('summary', `最近审计日志 (最新 ${Math.min(20, snap.audit.length)} 条)`));
    if (snap.audit.length === 0) {
      details.append(el('p', '暂无审计记录。', 'ovMuted'));
    } else {
      const list = el('div', '', 'stackList');
      for (const entry of snap.audit.slice(0, 20)) {
        const row = el('div', '', 'auditRow');
        const ts = entry.timestamp ? new Date(entry.timestamp).toLocaleString('zh-CN', { hour12: false }) : '';
        row.append(
          el('small', ts),
          el('code', entry.action),
          el('span', [entry.actor, entry.target, entry.summary].filter(Boolean).join(' · ')),
        );
        list.append(row);
      }
      details.append(list);
    }
    auditCard.append(details);
    wrap.append(auditCard);

    container.replaceChildren(wrap);
  }

  return {
    render(snapshot) {
      lastSnapshot = snapshot;
      draw();
    },
    resetBookState() {
      noteFilter = 'open';
    },
  };
}
