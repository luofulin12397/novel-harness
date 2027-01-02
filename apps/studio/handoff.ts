import type { StudioChapter } from '../../src/studio/snapshot';
import type { prepareHandoff } from '../../src/studio/handoff';
import type { api } from './operations';

type Packet = Awaited<ReturnType<typeof prepareHandoff>>;
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);
let generation = 0;

export async function openHandoff(call: ReturnType<typeof api>, chapter: StudioChapter, noteId: string) {
  const dialog = get<HTMLDialogElement>('handoffDialog');
  if (dialog.open) return;
  const ticket = ++generation;
  const data = {chapterId:chapter.id,baselineHash:chapter.baselineHash,noteId};
  const prompt = get<HTMLTextAreaElement>('handoffPrompt'), input = get<HTMLTextAreaElement>('handoffReply');
  const close = button('closeHandoff'), copy = button('copyHandoff'), submit = button('importHandoff');
  const status = get('handoffStatus'), preview = get('handoffPreview');
  const fail = (err: unknown) => { status.textContent = err instanceof Error ? err.message : '连接失败，请重新核对。'; };
  get('handoffTitle').textContent = chapter.title;
  status.textContent = '正在核对选段授权…';
  preview.hidden = submit.disabled = copy.disabled = input.disabled = true;
  prompt.value = input.value = '';
  submit.onclick = input.oninput = null;
  close.onclick = () => dialog.close();
  dialog.oncancel = e => { if (close.disabled) e.preventDefault(); };
  dialog.onclose = () => { generation++; prompt.value = input.value = ''; };
  dialog.showModal();
  try {
    const packet = await call<Packet>('review/handoff',data);
    if (ticket !== generation) return;
    prompt.value = [
      '你是小说修订编辑。仅根据作者批注改写所给选段，保留叙事视角。不要调用工具或操作文件。',
      '只返回一行 JSON，保留 taskId，text 填写完整替换文字，不要 Markdown。',
      '回复格式 '+JSON.stringify({taskId:packet.taskId,text:'替换文字'}),
      '原文选段 '+JSON.stringify(packet.quote),
      '作者批注 '+JSON.stringify(packet.instruction),
    ].join('\n');
    status.textContent = '仅包含选段、批注和交接编号。关闭窗口不会保存回复。';
    copy.disabled = input.disabled = false;
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(prompt.value);
        if (ticket === generation) status.textContent = '交接单已复制，请手动发送。';
      } catch {
        if (ticket !== generation) return;
        prompt.select();
        status.textContent = '已选中交接单，请按 Ctrl+C。';
      }
    };
    input.oninput = () => {
      preview.hidden = submit.disabled = true;
      submit.onclick = null;
      if (!input.value.trim()) { status.textContent = '请粘贴完整回复。'; return; }
      let reply;
      try { reply = JSON.parse(input.value.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1')); }
      catch { status.textContent = '回复格式有误，请粘贴完整 JSON。'; return; }
      if (reply?.taskId !== packet.taskId) { status.textContent = '交接编号不匹配，请检查批注。'; return; }
      if (Object.keys(reply).length !== 2 || typeof reply.text !== 'string' || !reply.text.trim() ||
          reply.text === packet.quote || reply.text.length > 32000) {
        status.textContent = '回复只能包含 taskId 和修改后的 text，正文不能留空或超过 32000 个字符。';
        return;
      }
      get('handoffBefore').textContent = packet.quote;
      get('handoffAfter').textContent = reply.text;
      preview.hidden = submit.disabled = false;
      status.textContent = '请核对下方改动。生成候选不会覆盖正式正文。';
      submit.onclick = async () => {
        if (submit.disabled || !confirm('确认只将所示选段替换为回复中的文字，生成待审候选？')) return;
        close.disabled = input.disabled = submit.disabled = true;
        status.textContent = '正在核对授权并保存…';
        try {
          await call('review/receive',{...data,reply});
          input.value = '';
          copy.disabled = true;
          status.textContent = '候选已生成。返回后点击顶部「审阅」核对。';
        } catch (err) { input.disabled = false; fail(err); }
        finally { close.disabled = false; }
      };
    };
  } catch (err) { if (ticket === generation) fail(err); }
}
