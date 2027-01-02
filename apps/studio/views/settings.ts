import { apiUrlFor, currentBook } from '../book-context';
import type { StudioSnapshot } from '../../../src/studio/snapshot';
import type { StudioCapabilities } from '../../../src/studio/config';
import { el, icon } from '../ui-kit';

export interface SettingsActions {
  reload: () => Promise<void>;
}

export interface SettingsViewController {
  render(snapshot: StudioSnapshot | undefined, opts?: { isSse?: boolean }): void;
  resetBookState(): void;
  isDirty(): boolean;
}

const GATE_LABELS: Record<string, string> = {
  bookOutline: '全书大纲门禁',
  partOutline: '分卷大纲门禁',
  eventOutline: '事件大纲门禁',
  chapterDraft: '章节正文门禁',
};

function renderBudgetBar(label: string, chars: number, limit: number): HTMLElement {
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

export function createSettingsView(
  container: HTMLElement,
  actions: SettingsActions,
): SettingsViewController {
  let lastSnapshot: StudioSnapshot | undefined;
  let capabilities: StudioCapabilities | undefined;
  let capabilitiesForWorkspace = '';
  let capabilitiesLoading = false;
  let cmdMode: 'host' | 'container' = 'host';

  // Form state — never clobbered by SSE while dirty
  let formWorkspaceId = '';
  let formExpectedHash = '';
  let titleVal = '';
  let authorVal = '';
  let targetChaptersVal = '';
  let defaultTokensVal = '12000';
  let dirty = false;
  let externalHashChanged = false;
  let statusMessage = '';
  let saving = false;

  function syncFormFromSnapshot(snap: StudioSnapshot) {
    const raw = snap.book.raw ?? {};
    const cb = (raw.contextBudget && typeof raw.contextBudget === 'object'
      ? raw.contextBudget
      : {}) as Record<string, unknown>;
    formWorkspaceId = snap.workspaceId;
    formExpectedHash = snap.book.configHash;
    titleVal = snap.book.title;
    authorVal = snap.book.author || '';
    targetChaptersVal = snap.book.targetChapters != null ? String(snap.book.targetChapters) : '';
    defaultTokensVal = typeof cb.defaultTokens === 'number' ? String(cb.defaultTokens) : '12000';
    dirty = false;
    externalHashChanged = false;
  }

  async function ensureCapabilities(snap: StudioSnapshot) {
    if (capabilitiesForWorkspace === snap.workspaceId || capabilitiesLoading) return;
    const boundBook = currentBook();
    const boundWorkspaceId = snap.workspaceId;
    capabilitiesLoading = true;
    try {
      const res = await fetch(apiUrlFor('/api/capabilities', boundBook), { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as StudioCapabilities;
      if (lastSnapshot?.workspaceId !== boundWorkspaceId) return;
      capabilities = data;
      capabilitiesForWorkspace = boundWorkspaceId;
      draw();
    } finally {
      capabilitiesLoading = false;
    }
  }

  async function submitConfig(snap: StudioSnapshot, acknowledgedImpact?: string[]) {
    if (saving) return;
    const boundBook = currentBook();
    const boundWorkspaceId = snap.workspaceId;
    const trimmedTitle = titleVal.trim();
    if (!trimmedTitle) {
      statusMessage = '书名不能为空。';
      draw();
      return;
    }
    const parsedTarget = targetChaptersVal.trim() === '' ? null : Number(targetChaptersVal.trim());
    if (parsedTarget !== null && (!Number.isInteger(parsedTarget) || parsedTarget <= 0)) {
      statusMessage = '目标章数必须为正整数，或留空以清除。';
      draw();
      return;
    }
    const parsedTokens = Number(defaultTokensVal.trim());
    if (!Number.isInteger(parsedTokens) || parsedTokens <= 0) {
      statusMessage = '默认上下文预算必须为正整数。';
      draw();
      return;
    }

    saving = true;
    statusMessage = '正在保存配置…';
    draw();
    try {
      const res = await fetch(apiUrlFor('/api/book-config', boundBook), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Novel-Studio': '1',
          'X-Novel-Workspace': boundWorkspaceId,
        },
        body: JSON.stringify({
          expectedHash: formExpectedHash,
          ...(acknowledgedImpact ? { acknowledgedImpact } : {}),
          patch: {
            title: trimmedTitle,
            author: authorVal.trim(),
            targetChapters: parsedTarget,
            contextBudget: { defaultTokens: parsedTokens },
          },
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        impactedChapters?: string[];
        configHash?: string;
      };
      if (res.status === 409 && Array.isArray(data.impactedChapters) && data.impactedChapters.length > 0) {
        saving = false;
        const ok = confirm(
          `当前有未提交的暂存/已过审章节（${data.impactedChapters.join('、')}）。\n确认继续保存 book.yaml 配置？`,
        );
        if (ok) {
          await submitConfig(snap, data.impactedChapters);
        } else {
          statusMessage = '已取消保存。';
          draw();
        }
        return;
      }
      if (!res.ok) {
        statusMessage = data.error || '保存失败。';
        saving = false;
        draw();
        return;
      }
      dirty = false;
      externalHashChanged = false;
      if (data.configHash) formExpectedHash = data.configHash;
      statusMessage = '配置已安全写入 book.yaml 并记录审计日志。';
      saving = false;
      await actions.reload();
    } catch (err) {
      statusMessage = err instanceof Error ? err.message : String(err);
      saving = false;
      draw();
    }
  }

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

    const header = el('section', '', 'ovBanner');
    const titleWrap = el('div', '', 'ovTitleRow');
    titleWrap.append(icon('settings'), el('h1', `设置与能力 · ${snap.book.title}`));
    const exportBtns = el('div', '', 'inlineActions');
    const mdLink = el('a', '导出 Markdown', 'pillTab') as HTMLAnchorElement;
    mdLink.href = apiUrlFor('/api/export?format=md', currentBook());
    mdLink.download = '';
    const txtLink = el('a', '导出 TXT', 'pillTab') as HTMLAnchorElement;
    txtLink.href = apiUrlFor('/api/export?format=txt', currentBook());
    txtLink.download = '';
    exportBtns.append(mdLink, txtLink);
    header.append(titleWrap, exportBtns);
    wrap.append(header);

    const columns = el('div', '', 'ovColumns');

    // 1. Editable Book Config Form
    const formCard = el('section', '', 'ovCard');
    formCard.append(
      el('h3', '作品配置 (book.yaml)', 'sectionTitle'),
      el('small', `ID：${snap.book.id} · 仅修改白名单字段并保留原注释`),
    );

    if (externalHashChanged) {
      const warn = el('div', '', 'subCard warnBorder');
      warn.append(
        el('small', '检测到 book.yaml 已在外部更新；当前保留你的未保存输入。'),
      );
      const reloadBtn = el('button', '放弃草稿并重新载入最新配置');
      reloadBtn.type = 'button';
      reloadBtn.onclick = () => {
        syncFormFromSnapshot(snap);
        statusMessage = '';
        draw();
      };
      warn.append(reloadBtn);
      formCard.append(warn);
    }

    const form = document.createElement('form');
    form.className = 'settingsForm';
    form.onsubmit = (e) => {
      e.preventDefault();
      void submitConfig(snap);
    };

    const addField = (
      labelText: string,
      value: string,
      onChange: (v: string) => void,
      opts?: { type?: string; placeholder?: string; required?: boolean },
    ) => {
      const label = el('label', '', 'fieldRow');
      label.append(el('span', labelText));
      const input = document.createElement('input');
      input.type = opts?.type ?? 'text';
      input.value = value;
      if (opts?.placeholder) input.placeholder = opts.placeholder;
      if (opts?.required) input.required = true;
      input.oninput = () => {
        onChange(input.value);
        dirty = true;
      };
      label.append(input);
      form.append(label);
    };

    addField('书名', titleVal, (v) => { titleVal = v; }, { required: true });
    addField('作者（可选）', authorVal, (v) => { authorVal = v; }, { placeholder: '留空则移除 author 字段' });
    addField('目标章数（可选）', targetChaptersVal, (v) => { targetChaptersVal = v; }, {
      type: 'number',
      placeholder: '留空则清除目标章数',
    });
    addField('默认上下文 Token 预算 (contextBudget.defaultTokens)', defaultTokensVal, (v) => {
      defaultTokensVal = v;
    }, { type: 'number', required: true });

    const foot = el('div', '', 'bookCardTop');
    const saveBtn = el('button', saving ? '保存中…' : '保存配置', 'primary');
    saveBtn.type = 'submit';
    saveBtn.disabled = saving;
    foot.append(el('small', statusMessage), saveBtn);
    form.append(foot);
    formCard.append(form);

    // 2. Read-only Genre Profile, Gates & Budgets
    const rulesCard = el('section', '', 'ovCard');
    rulesCard.append(
      el('h3', '门禁与写作规则（只读）', 'sectionTitle'),
      el('small', 'v1 保持门禁模式与重试上限只读，避免误放宽写作约束。'),
    );
    const raw = snap.book.raw ?? {};
    const gates = (raw.gates && typeof raw.gates === 'object' ? raw.gates : {}) as Record<string, unknown>;
    const profileBox = el('div', '', 'subCard');
    const wordRange = snap.chapters[0]?.targetWords;
    profileBox.append(
      el('strong', `题材画像：${snap.health.profile}`),
      el(
        'small',
        wordRange ? `建议单章字数：${wordRange[0].toLocaleString('zh-CN')} – ${wordRange[1].toLocaleString('zh-CN')} 字` : '使用默认字数范围',
      ),
    );
    rulesCard.append(profileBox);

    const gateList = el('div', '', 'partMiniList');
    for (const [key, label] of Object.entries(GATE_LABELS)) {
      const row = el('div', '', 'partMiniRow');
      row.append(el('span', label), el('code', String(gates[key] ?? 'manual')));
      gateList.append(row);
    }
    const retryRow = el('div', '', 'partMiniRow');
    retryRow.append(el('span', '最大审阅重试次数 (maxCriticRetries)'), el('code', String(gates.maxCriticRetries ?? 2)));
    gateList.append(retryRow);
    rulesCard.append(gateList);

    const budgetWrap = el('div', '', 'budgetWrap');
    budgetWrap.append(
      renderBudgetBar('固定公理 (Pinned Axioms)', snap.rules.axioms.chars, snap.rules.axioms.limit),
      renderBudgetBar('文风手册 (Style Guide)', snap.rules.styleGuide.chars, snap.rules.styleGuide.limit),
    );
    rulesCard.append(budgetWrap);

    columns.append(formCard, rulesCard);
    wrap.append(columns);

    // 3. MCP Integration & Repository Skills (Read-only)
    const capCard = el('section', '', 'ovCard');
    const capHead = el('div', '', 'bookCardTop');
    capHead.append(el('h3', 'MCP 接入与工具权限（只读）', 'sectionTitle'));
    const modeTabs = el('div', '', 'pillTabs');
    for (const [id, label] of [['host', '本机路径'], ['container', '容器 / 远端路径']] as const) {
      const b = el('button', label, cmdMode === id ? 'pillTab active' : 'pillTab');
      b.type = 'button';
      b.onclick = () => {
        cmdMode = id;
        draw();
      };
      modeTabs.append(b);
    }
    capHead.append(modeTabs);
    capCard.append(capHead);

    if (!capabilities) {
      capCard.append(el('p', '正在读取 MCP 工具清单与仓库技能…', 'ovMuted'));
    } else {
      const cmd = capabilities.mcp.commands[cmdMode];
      const cmdBox = el('div', '', 'subCard');
      const cmdRow = el('div', '', 'bookCardTop');
      const code = el('code', cmd, 'cmdCode');
      const copyBtn = el('button', '复制命令');
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(cmd);
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制命令'; }, 1600);
        } catch {
          copyBtn.textContent = '请手动复制';
        }
      };
      cmdRow.append(code, copyBtn);
      cmdBox.append(cmdRow);
      capCard.append(cmdBox);

      const roCount = capabilities.mcp.tools.filter((t) => t.readOnly).length;
      const rwCount = capabilities.mcp.tools.length - roCount;
      capCard.append(
        el(
          'h4',
          `已注册 MCP 工具 (${capabilities.mcp.tools.length} 个：只读 ${roCount} / 受控写入 ${rwCount})`,
          'ovSubHeading',
        ),
      );
      const toolGrid = el('div', '', 'recentGrid');
      for (const t of capabilities.mcp.tools) {
        const box = el('div', '', 'subCard');
        const head = el('div', '', 'bookCardTop');
        head.append(
          el('code', t.name),
          el('span', t.readOnly ? '只读' : '受控写入', t.readOnly ? 'pill ok' : 'pill warn'),
        );
        box.append(head, el('small', t.description));
        toolGrid.append(box);
      }
      capCard.append(toolGrid);

      capCard.append(
        el('h4', `${capabilities.skillsLabel} (${capabilities.skills.length})`, 'ovSubHeading'),
      );
      if (capabilities.skills.length === 0) {
        capCard.append(el('p', '当前仓库 skills/ 目录未发现技能定义。', 'ovMuted'));
      } else {
        const skillGrid = el('div', '', 'recentGrid');
        for (const sk of capabilities.skills) {
          const box = el('div', '', 'subCard');
          box.append(el('strong', sk.name), el('small', sk.description || sk.dirName));
          skillGrid.append(box);
        }
        capCard.append(skillGrid);
      }
    }
    wrap.append(capCard);

    container.replaceChildren(wrap);
  }

  return {
    render(snapshot, opts) {
      lastSnapshot = snapshot;
      if (!snapshot) {
        draw();
        return;
      }
      const switchedBook = formWorkspaceId !== snapshot.workspaceId;
      if (switchedBook) {
        syncFormFromSnapshot(snapshot);
        statusMessage = '';
        capabilities = undefined;
        capabilitiesForWorkspace = '';
      } else if (dirty) {
        // Never overwrite a dirty form on SSE; only flag if external hash changed
        if (snapshot.book.configHash !== formExpectedHash) {
          externalHashChanged = true;
        }
        if (opts?.isSse) return;
      } else {
        syncFormFromSnapshot(snapshot);
      }
      void ensureCapabilities(snapshot);
      draw();
    },
    resetBookState() {
      formWorkspaceId = '';
      formExpectedHash = '';
      dirty = false;
      externalHashChanged = false;
      statusMessage = '';
      capabilities = undefined;
      capabilitiesForWorkspace = '';
    },
    isDirty() {
      return dirty;
    },
  };
}
