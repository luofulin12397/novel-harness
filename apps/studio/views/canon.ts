import type { StudioEntity, StudioSnapshot } from '../../../src/studio/snapshot';
import { el, icon } from '../ui-kit';

type CanonFilter = 'all' | 'character' | 'location' | 'item' | 'other' | 'planned';

export interface CanonViewController {
  render(snapshot: StudioSnapshot | undefined): void;
  resetBookState(): void;
}

function entityTypeLabel(type: string): string {
  if (type === 'character') return '人物';
  if (type === 'location') return '地点';
  if (type === 'item') return '物品';
  return type || '设定';
}

function renderRuleBox(title: string, content: string, chars: number, limit: number): HTMLElement {
  const ratio = limit > 0 ? chars / limit : 0;
  const tone = ratio > 1 ? 'danger' : ratio >= 0.85 ? 'warn' : 'ok';
  const box = el('div', '', 'subCard');
  const head = el('div', '', 'budgetHead');
  head.append(
    el('strong', title),
    el('small', `${chars.toLocaleString('zh-CN')} / ${limit.toLocaleString('zh-CN')} 字`, `tone-${tone}`),
  );
  const track = el('div', '', 'budgetTrack');
  const fill = el('div', '', `budgetFill ${tone}`);
  fill.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
  track.append(fill);
  box.append(head, track);
  if (content.trim()) {
    const details = el('details', '', 'foldBlock');
    details.append(el('summary', '展开规则全文'), el('pre', content.trim(), 'textPre'));
    box.append(details);
  } else {
    box.append(el('small', '暂未填写内容。'));
  }
  return box;
}

export function createCanonView(container: HTMLElement): CanonViewController {
  let filter: CanonFilter = 'all';
  let searchQuery = '';
  let lastSnapshot: StudioSnapshot | undefined;

  function matchesEntity(e: StudioEntity, q: string): boolean {
    if (filter === 'character' && e.type !== 'character') return false;
    if (filter === 'location' && e.type !== 'location') return false;
    if (filter === 'item' && e.type !== 'item') return false;
    if (filter === 'other' && ['character', 'location', 'item'].includes(e.type)) return false;
    if (filter === 'planned') return false;
    if (!q) return true;
    return [e.id, e.name, ...e.aliases, e.body].join(' ').toLowerCase().includes(q);
  }

  function draw(preserveFocus = false) {
    const snap = lastSnapshot;
    const activeInput = preserveFocus ? document.activeElement : null;
    const wasSearchFocused = activeInput instanceof HTMLInputElement && activeInput.dataset.canonSearch === '1';
    const selStart = wasSearchFocused ? activeInput.selectionStart : null;
    const selEnd = wasSearchFocused ? activeInput.selectionEnd : null;

    const wrap = el('div', '', 'ovWrap');
    if (!snap) {
      const empty = el('section', '', 'emptyCard');
      empty.append(el('h2', '尚未选择书籍'), el('p', '请先在书架中选择或新建一部小说。'));
      wrap.append(empty);
      container.replaceChildren(wrap);
      return;
    }

    const header = el('section', '', 'ovBanner');
    const titleWrap = el('div', '', 'ovTitleRow');
    titleWrap.append(icon('canon'), el('h1', `设定库 · ${snap.book.title}`));
    const searchLabel = el('label', '', 'search canonSearch');
    searchLabel.append(icon('search'));
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = '搜索名称、别名或设定内容';
    input.value = searchQuery;
    input.dataset.canonSearch = '1';
    input.oninput = () => {
      searchQuery = input.value;
      draw(true);
    };
    searchLabel.append(input);
    header.append(titleWrap, searchLabel);
    wrap.append(header);

    const filters: Array<{ id: CanonFilter; label: string }> = [
      { id: 'all', label: `全部 (${snap.entities.length})` },
      { id: 'character', label: `人物 (${snap.entities.filter((e) => e.type === 'character').length})` },
      { id: 'location', label: `地点 (${snap.entities.filter((e) => e.type === 'location').length})` },
      { id: 'item', label: `物品 (${snap.entities.filter((e) => e.type === 'item').length})` },
      {
        id: 'other',
        label: `其他 (${snap.entities.filter((e) => !['character', 'location', 'item'].includes(e.type)).length})`,
      },
      { id: 'planned', label: `拟定角色 (${snap.plannedCast.length})` },
    ];
    const filterRow = el('div', '', 'filterRow');
    for (const f of filters) {
      const btn = el('button', f.label, f.id === filter ? 'pillTab active' : 'pillTab');
      btn.type = 'button';
      btn.onclick = () => {
        filter = f.id;
        draw();
      };
      filterRow.append(btn);
    }
    wrap.append(filterRow);

    const q = searchQuery.trim().toLowerCase();

    if (filter !== 'planned') {
      const entities = snap.entities.filter((e) => matchesEntity(e, q));
      if (entities.length === 0) {
        const empty = el('section', '', 'emptyCard');
        empty.append(el('p', q ? '没有匹配的设定词条。' : '当前分类暂无设定词条。'));
        wrap.append(empty);
      } else {
        const grid = el('div', '', 'canonGrid');
        for (const entity of entities) {
          const card = el('section', '', 'ovCard');
          const head = el('div', '', 'bookCardTop');
          head.append(el('strong', entity.name), el('span', entityTypeLabel(entity.type), 'pill muted'));
          card.append(head, el('small', entity.id));
          if (entity.aliases.length > 0) {
            card.append(el('small', `别名：${entity.aliases.join('、')}`));
          }
          if (entity.links.length > 0) {
            card.append(el('small', `关联：${entity.links.join('、')}`));
          }
          if (entity.eras.length > 0) {
            const erasBox = el('div', '', 'stackList');
            for (const era of entity.eras) {
              const row = el('div', '', 'subCard');
              row.append(
                el('small', `时期：${era.validFromStoryTime || era.id || '未标注'}`),
                el('p', era.content || '', 'ovMuted'),
              );
              erasBox.append(row);
            }
            card.append(erasBox);
          }
          if (entity.body) {
            const preview = entity.body.length > 260 ? entity.body.slice(0, 260) + '…' : entity.body;
            card.append(el('p', preview, 'ovMuted'));
          }
          grid.append(card);
        }
        wrap.append(grid);
      }
    }

    if (filter === 'all' || filter === 'planned') {
      const planned = snap.plannedCast.filter(
        (c) => !q || [c.name, c.subtitle, c.identity].join(' ').toLowerCase().includes(q),
      );
      if (planned.length > 0) {
        const pCard = el('section', '', 'ovCard');
        pCard.append(el('h3', `拟定角色表 (cast.md · ${planned.length})`, 'sectionTitle'));
        const grid = el('div', '', 'recentGrid');
        for (const item of planned) {
          const box = el('div', '', 'subCard');
          const head = el('div', '', 'bookCardTop');
          head.append(
            el('strong', item.name),
            el('span', item.inCanon ? '已入设定库' : '尚未入库', item.inCanon ? 'pill ok' : 'pill warn'),
          );
          box.append(head);
          if (item.subtitle) box.append(el('small', item.subtitle));
          if (item.identity) box.append(el('p', item.identity, 'ovMuted'));
          grid.append(box);
        }
        pCard.append(grid);
        wrap.append(pCard);
      }
    }

    // Core Rules: Pinned Axioms & Style Guide
    const rulesCard = el('section', '', 'ovCard');
    rulesCard.append(el('h3', '核心规则与字数预算', 'sectionTitle'));
    const rulesGrid = el('div', '', 'ovColumns');
    rulesGrid.append(
      renderRuleBox('固定公理 (canon/axioms/core.md)', snap.rules.axioms.content, snap.rules.axioms.chars, snap.rules.axioms.limit),
      renderRuleBox('文风手册 (style_guide.md)', snap.rules.styleGuide.content, snap.rules.styleGuide.chars, snap.rules.styleGuide.limit),
    );
    rulesCard.append(rulesGrid);
    wrap.append(rulesCard);

    container.replaceChildren(wrap);
    if (wasSearchFocused) {
      input.focus();
      if (selStart != null && selEnd != null) input.setSelectionRange(selStart, selEnd);
    }
  }

  return {
    render(snapshot) {
      lastSnapshot = snapshot;
      draw(true);
    },
    resetBookState() {
      filter = 'all';
      searchQuery = '';
    },
  };
}
