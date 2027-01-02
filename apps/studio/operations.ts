import type { StudioChapter, StudioSnapshot } from '../../src/studio/snapshot';
import type { listHistory, previewHistory, restoreHistory } from '../../src/studio/drafts';
import type { listTasks } from '../../src/studio/tasks';
import { openHandoff } from './handoff';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function make<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
const date = (value: string) => new Date(value).toLocaleString('zh-CN',{hour12:false});
const message = (err: unknown) => err instanceof Error ? err.message : '连接失败，请刷新核对。';
export function api(workspaceId: string) {
  return async <T>(route: string, input?: object): Promise<T> => {
    const res = await fetch('/api/'+route, {
      headers: {'X-Novel-Studio':'1','X-Novel-Workspace':workspaceId,'Content-Type':'application/json'},
      method:input ? 'POST':'GET', body:input && JSON.stringify(input), cache:'no-store',
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || '请求失败，请刷新核对。');
    return data;
  };
}

// 用共同前后缀标出变化范围，避免把多处修改之间的正文误报为删除。
function compare(left: string, right: string) {
  const a = Array.from(left), b = Array.from(right);
  const limit = Math.min(a.length,b.length);
  let start = 0, end = 0;
  while (start < limit && a[start] === b[start]) start++;
  while (end < limit-start && a[a.length-end-1] === b[b.length-end-1]) end++;
  for (const [id,chars] of [['beforeText',a],['afterText',b]] as const) {
    const mark = make('mark',chars.slice(start,chars.length-end).join('') || '∅');
    get(id).replaceChildren(chars.slice(0,start).join(''),mark,chars.slice(chars.length-end).join(''));
    get(id).scrollTop = Math.max(0,mark.offsetTop-65);
  }
}

let generation = 0;
export function openHistory(chapter: StudioChapter, snapshot: StudioSnapshot) {
  const call = api(snapshot.workspaceId);
  const dialog = get<HTMLDialogElement>('historyDialog');
  const list = get('versionsList'), hint = get('historyHint'), status = get('historyStatus');
  const restore = get<HTMLButtonElement>('restore'), reload = get<HTMLButtonElement>('historyReload');
  const close = get<HTMLButtonElement>('historyClose');
  function reset(text: string) {
    restore.disabled = true;
    restore.onclick = null;
    restore.textContent = '恢复版本';
    status.textContent = '';
    get('diffPanes').hidden = true;
    get('impact').textContent = '';
    hint.textContent = text;
    return ++generation;
  }
  async function load() {
    const ticket = reset('正在读取历史版本…');
    list.replaceChildren();
    try {
      const history = await call<Awaited<ReturnType<typeof listHistory>>>('history?chapterId='+encodeURIComponent(chapter.id));
      if (ticket !== generation) return;
      hint.textContent = history.versions.length ? '选择左侧版本查看差异。' :
        '还没有历史版本。先在「写工作稿」保存两次不同的内容，就能在这里找回上一版。';
      for (const version of history.versions) {
        const draft = version.kind === 'draft';
        const button = make('button',draft ? '工作稿':'已提交');
        button.append(make('small',date(version.updatedAt)),make('small',version.hash.slice(0,8)+' · '+version.bytes+' B'));
        list.append(button);
        button.onclick = async () => {
          const request = reset('正在核对版本…');
          for (const item of list.querySelectorAll('button')) item.setAttribute('aria-pressed',String(item === button));
          const choice = {chapterId:chapter.id,kind:version.kind,hash:version.hash,
            baselineHash:history.baselineHash,previousDraftHash:history.previousDraftHash};
          try {
            const data = await call<Awaited<ReturnType<typeof previewHistory>>>('history/preview',choice);
            if (request !== generation) return;
            hint.textContent = data.current === data.selected ? '两版内容相同。' : '高亮从首处到末处的变化范围，∅ 表示空白。';
            get('beforeLabel').textContent = draft ? '当前工作稿':'当前正文';
            get('afterLabel').textContent = draft ? '历史工作稿':'历史正文';
            get('diffPanes').hidden = false;
            compare(data.current,data.selected);
            restore.textContent = draft ? '恢复工作稿':'生成待审修订';
            if (data.readOnly) {
              hint.textContent = '只读预览 · 工作稿所依据的正文已变化，无法直接恢复。';
              get('impact').textContent = '可复制需要的文字，再到「写工作稿」中核对当前正文。';
              return;
            }
            get('impact').textContent = (draft ? '恢复前会备份当前工作稿，正式正文保持不变。':'仅生成待审修订，不覆盖正文或回滚台账。')+
              ' 后续影响待分析。'+(data.affected.length ? '请核对 '+data.affected.join('、') : '');
            restore.disabled = data.current === data.selected;
            restore.onclick = async () => {
              if (!confirm(draft ? '备份当前工作稿并恢复所选版本？':'确认授权使用此历史版本的差异范围创建待审候选？仍需审稿与批准。')) return;
              close.disabled = reload.disabled = restore.disabled = true;
              list.inert = true;
              status.textContent = '正在核对并保存…';
              try {
                const result = await call<Awaited<ReturnType<typeof restoreHistory>>>('history/restore',choice);
                status.textContent = result.kind === 'draft' ? '已恢复。返回阅读后点「写工作稿」查看。':'已生成待审修订，请到旧版工作台查看。';
                hint.textContent = '下方为操作前的对比。请刷新查看最新版本。';
              } catch (err) { status.textContent = message(err)+' 请刷新核对。'; }
              finally { close.disabled = reload.disabled = list.inert = false; }
            };
          } catch (err) { if (request === generation) hint.textContent = message(err); }
        };
      }
      list.querySelector('button')?.click();
    } catch (err) { if (ticket === generation) hint.textContent = message(err); }
  }
  get('historyTitle').textContent = chapter.title;
  close.onclick = () => dialog.close();
  dialog.oncancel = e => { if (close.disabled) e.preventDefault(); };
  dialog.onclose = () => { generation++; };
  reload.onclick = load;
  dialog.showModal();
  void load();
}

type Task = Awaited<ReturnType<typeof listTasks>>[number];
const labels = {dispatching:'等待回执',running:'运行中',unknown:'待核对',completed:'已完成',cancelled:'已取消'};
let timer: number | undefined;
let active = 0;
const preferences = new Map<string,{note:string,mode:string}>();
export function stopTasks() {
  active++;
  clearTimeout(timer);
}

export function showTasks(panel: HTMLElement, snapshot: StudioSnapshot, chapter: StudioChapter) {
  const call = api(snapshot.workspaceId);
  const ticket = active;
  if (snapshot.pilot?.chapterId === chapter.id) {
    const {taskId,noteId,editable} = snapshot.pilot;
    const grants = snapshot.notes.filter(n=>n.chapterId === chapter.id && n.status === 'open' &&
      n.grant?.baselineHash === chapter.baselineHash && (editable || n.id === noteId));
    const picker = make('select','');
    picker.setAttribute('aria-label','选择已授权批注');
    for (const n of grants) picker.add(new Option(n.note,n.id));
    const excerpt = make('blockquote',''), instruction = make('p','');
    const selectGrant = () => {
      const selected = grants.find(n=>n.id === picker.value);
      excerpt.hidden = !selected;
      excerpt.textContent = selected?.quote ?? '';
      instruction.textContent = editable ? selected?.note ??
        '在原文中选一段文字，点击「选段批注」，写下修改要求并勾选授权。'
        : '将“两盏”改成“一盏”，保留标点。';
    };
    picker.hidden = grants.length < 2;
    picker.onchange = selectGrant;
    selectGrant();
    const state = make('p','正在核对任务…'), info = make('small','');
    const start = make('button','发送给 Codex'), refresh = make('button','刷新状态');
    const review = make('button','审阅候选');
    start.id = 'sendPilot';
    state.id = 'pilotState';
    state.setAttribute('role','status');
    review.hidden = start.disabled = true;
    panel.append(make('h3',editable ? 'Codex · 自由修订':'Codex · 订阅演示'),picker,excerpt,
      instruction,make('hr',''),state,info,
      make('p',editable ? '仅发送所选原文和批注。请勿填写隐私信息。每次启动限发一次，关闭页面不会取消任务。'
        : '仅发送固定合成短句，使用一次订阅额度。关闭网页不取消执行，请保持启动终端开启。'),
      start,review,refresh);
    const labels = {
      ready:'等待确认',checking:'正在检查容器和登录状态…',dispatching:'已登记，等待接单…',
      running:'Codex 已接单，等待修订…',completed:'候选已生成，原文未变。',
      changed:'候选已变化或已清除，不再派单。',
      unknown:'结果待核对。请打开审阅检查候选，系统不会重发。',
      blocked:'未派单。请核对订阅登录、构建和选段授权。',
    };
    type Result = {taskId:string;noteId:string;state:keyof typeof labels;runRef?:string;elapsedMs?:number};
    async function poll(send = false) {
      if (ticket !== active) return;
      clearTimeout(timer);
      start.disabled = refresh.disabled = picker.disabled = true;
      try {
        const selected = grants.find(n=>n.id === picker.value);
        let payload;
        if (send && selected) {
          payload = {taskId,noteId:selected.id};
          if (editable) {
            const packet = await call<{taskId:string;quote:string;instruction:string}>('review/handoff',
              {chapterId:chapter.id,noteId:selected.id,baselineHash:chapter.baselineHash});
            if (ticket !== active) return;
            if (packet.quote !== selected.quote || packet.instruction !== selected.note) throw Error('批注内容已变化。');
            payload = {...payload,handoffId:packet.taskId};
          }
        }
        const result = await call<Result>('tasks/pilot',payload);
        if (ticket !== active || result.taskId !== taskId) return;
        const ready = result.state === 'ready';
        picker.disabled = !ready;
        if (!ready) {
          picker.value = result.noteId;
          selectGrant();
          if (!picker.value) instruction.textContent = '原批注已关闭或撤回。';
        }
        state.textContent = ready && !chapter.canAuthorize ? '授权已失效或本章已有候选。'
          : ready && !selected ? '等待已授权的选段批注' : labels[result.state];
        start.hidden = !ready;
        start.disabled = !ready || !selected || !chapter.canAuthorize;
        review.hidden = !['completed','unknown'].includes(result.state);
        info.textContent = '任务 '+taskId.slice(0,10)+(result.runRef ? ' · 运行 '+result.runRef : '')+
          (result.elapsedMs ? ' · '+(result.elapsedMs/1000).toFixed(1)+' 秒' : '');
        if (['checking','dispatching','running'].includes(result.state))
          timer = window.setTimeout(()=>void poll(),1000);
      } catch (err) { state.textContent = message(err)+' 请刷新状态核对，系统不会重发。'; }
      finally { refresh.disabled = false; }
    }
    start.onclick = () => {
      const question = editable ? '将面板中的选段和批注发送给 Codex？使用一次 ChatGPT 订阅额度，提交后无法从网页取消。'
        : '使用一次 ChatGPT 订阅额度修订演示短句？提交后无法从网页取消。';
      if (!start.disabled && confirm(question)) void poll(true);
    };
    review.onclick = () => {
      document.getElementById('mask')?.click();
      document.getElementById('review')?.click();
    };
    refresh.onclick = () => poll();
    void poll();
    return;
  }
  const key = snapshot.workspaceId+'/'+chapter.id;
  const notes = snapshot.notes.filter(n=>n.chapterId === chapter.id && n.status === 'open');
  const note = make('select',''), mode = make('select','');
  note.setAttribute('aria-label','选择本章批注');
  mode.setAttribute('aria-label','模拟场景');
  for (const n of notes) note.add(new Option(n.note,n.id));
  mode.add(new Option('正常接单','normal'));
  mode.add(new Option('回执丢失','lost-receipt'));
  const pref = preferences.get(key);
  if (pref) {
    if (notes.some(n=>n.id === pref.note)) note.value = pref.note;
    mode.value = pref.mode;
  }
  const start = make('button','开始模拟'), refresh = make('button','刷新记录');
  start.id = 'simulate';
  const feedback = make('div',''), cards = make('div','');
  feedback.setAttribute('role','status');
  cards.id = 'taskList';
  const handoff = make('button','手动交接'), hint = make('p','');
  handoff.id = 'handoff';
  handoff.onclick = () => openHandoff(call,chapter,note.value);
  function updateHandoff() {
    const selected = notes.find(n=>n.id === note.value);
    handoff.disabled = !chapter.canAuthorize || selected?.grant?.baselineHash !== chapter.baselineHash;
    hint.textContent = !chapter.canAuthorize ? '需要已提交且无活跃候选的章节。'
      : handoff.disabled ? '请在原文选段，添加批注并勾选修订授权。'
      : '复制已授权选段与批注，粘贴回复后生成候选。不会自动发送。';
  }
  panel.append(make('h3','本章修订'));
  if (notes.length) panel.append(note);
  panel.append(hint,handoff,make('h3','模拟派单'),make('p','仅演练派单和重连，不调用模型。'));
  updateHandoff();
  if (notes.length) panel.append(mode,start);
  else panel.append(make('p','请先给本章添加一条批注。'));
  panel.append(feedback,make('h3','全书模拟记录'),refresh,cards);

  let rows: Task[] = [], busy = false, ready = false;
  function controls() {
    refresh.disabled = busy;
    start.disabled = busy || !ready || rows.some(t=>t.noteId === note.value && t.chapterId === chapter.id &&
      !['completed','cancelled'].includes(t.state));
    cards.inert = busy;
  }
  mode.onchange = note.onchange = () => {
    updateHandoff();
    preferences.set(key,{note:note.value,mode:mode.value});
    controls();
  };
  function render() {
    cards.replaceChildren();
    if (!rows.length) cards.append(make('p','还没有模拟记录。'));
    for (const task of [...rows].reverse()) {
      const card = make('section','');
      const title = snapshot.chapters.find(c=>c.id === task.chapterId)?.title ?? task.chapterId;
      const text = snapshot.notes.find(n=>n.id === task.noteId)?.note ?? task.noteId;
      card.append(make('strong',labels[task.state]),make('small',date(task.updatedAt)),
        make('p',title+' · '+text),make('div',task.note));
      const detail = make('details','');
      detail.append(make('summary','运行信息'),make('small','任务 '+task.taskId),
        make('small','运行 '+(task.runId ?? '等待确认')),make('small','正文版本 '+task.baselineHash.slice(0,12)));
      card.append(detail);
      if (task.state !== 'completed' && task.state !== 'cancelled') {
        const cancel = task.state === 'running';
        const action = make('button',cancel ? '取消模拟':'核对状态');
        action.onclick = () => update(async () => {
          await call(cancel ? 'tasks/cancel':'tasks/reconcile',{taskId:task.taskId});
        });
        card.append(action);
      }
      cards.append(card);
    }
  }
  async function update(action?: () => Promise<void>) {
    if (ticket !== active || busy) return;
    clearTimeout(timer);
    busy = true;
    controls();
    feedback.textContent = action ? '正在处理…':'';
    try {
      if (action) await action();
      const result = await call<Task[]>('tasks');
      if (ticket !== active) return;
      feedback.textContent = '';
      ready = true;
      if (!cards.childElementCount || JSON.stringify(rows) !== JSON.stringify(result)) {
        rows = result;
        render();
      }
      if (rows.some(t=>t.state === 'running' || t.state === 'dispatching')) {
        timer = window.setTimeout(()=>void update(),1800);
      }
    } catch (err) {
      ready = false;
      feedback.textContent = message(err)+' 请刷新记录核对。';
    } finally { busy = false; controls(); }
  }
  start.onclick = () => update(async () => {
    const input = {chapterId:chapter.id,noteId:note.value,baselineHash:chapter.baselineHash,mode:mode.value};
    const pending = 'novel.pending/'+key+'/'+JSON.stringify(input);
    const requestId = sessionStorage.getItem(pending) ?? crypto.randomUUID();
    sessionStorage.setItem(pending,requestId);
    await call('tasks',{...input,requestId});
    sessionStorage.removeItem(pending);
  });
  refresh.onclick = () => update();
  void update();
}
