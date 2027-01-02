const sample = '\uFEFF# 合成样本\r\n雾还没散。  \n**灯塔**与鲸🐋。\r\n组合：👩🏽‍🚀、e\u0301。\r雾还没散。\n末行  ';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const box = document.querySelector('textarea');
const preview = document.querySelector('article');
const bytesOutput = document.querySelector('#bytes');
const noteOutput = document.querySelector('#note');
const statusOutput = document.querySelector('#status');
let bytes, projection, original, anchor, undoStack, redoStack;
let pending = null;
let composition = null;
let loadMs = 0;
let editMs = 0;

function snapshot() {
  return { bytes, anchor: anchor ? { ...anchor } : null, start: box.selectionStart, end: box.selectionEnd };
}
function renderPreview() {
  const fragment = document.createDocumentFragment();
  for (const line of projection.view.split('\n')) {
    if (line.startsWith('# ')) {
      const heading = document.createElement('h3');
      heading.textContent = line.slice(2);
      fragment.append(heading);
      continue;
    }
    const paragraph = document.createElement('div');
    line.split(/(\*\*[^*]+\*\*)/).forEach(part => {
      if (part.startsWith('**') && part.endsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        paragraph.append(strong);
      } else {
        paragraph.append(document.createTextNode(part));
      }
    });
    if (!line) paragraph.append(document.createElement('br'));
    fragment.append(paragraph);
  }
  preview.replaceChildren(fragment);
}
function show() {
  const equal = bytes.length === original.length && bytes.every((value, index) => value === original[index]);
  let selectionText;
  try {
    const [start, end] = projection.range(box.selectionStart, box.selectionEnd);
    selectionText = 'UTF-8 区间 [' + start + ', ' + end + ')\n' + JSON.stringify(decoder.decode(bytes.slice(start, end)));
  } catch (error) {
    selectionText = error.message;
  }
  bytesOutput.textContent = '原始 ' + original.length + ' 字节 / 当前 ' + bytes.length + ' 字节\n' +
    (equal ? '与原始字节完全一致' : '当前草稿有改动') + '\n' + selectionText;
  noteOutput.textContent = !anchor ? '尚无批注' : anchor.invalid ? '选区已变，请重新选择。' :
    '批注「' + anchor.quote + '」\n显示位置 [' + anchor.start + ', ' + anchor.end + ')\n字节位置 [' +
    projection.range(anchor.start, anchor.end).join(', ') + ')\n授权需另行核对。';
  document.querySelector('#undo').disabled = !undoStack.length;
  document.querySelector('#redo').disabled = !redoStack.length;
}
function render(state) {
  bytes = state.bytes;
  anchor = state.anchor;
  projection = probe.project(bytes);
  box.value = projection.view;
  box.setSelectionRange(state.start, state.end);
  renderPreview();
  show();
}
function load(text) {
  const started = performance.now();
  original = encoder.encode(text);
  undoStack = [];
  redoStack = [];
  pending = null;
  composition = null;
  render({ bytes: original, anchor: null, start: 0, end: 0 });
  loadMs = performance.now() - started;
  editMs = 0;
  statusOutput.textContent = '加载 ' + loadMs.toFixed(1) + ' ms';
}
// 以上一次真实选区为坐标，避免公共前后缀匹配误定位重复文字。
function replacement(previous, next, start, end, inputType) {
  const removed = previous.length - next.length;
  if (start === end && removed > 0) {
    if (inputType.endsWith('Backward')) start -= removed;
    else if (inputType.endsWith('Forward')) end += removed;
  }
  const insertedLength = next.length - previous.length + end - start;
  if (start < 0 || end > previous.length || insertedLength < 0 ||
      next.slice(0, start) !== previous.slice(0, start) ||
      next.slice(start + insertedLength) !== previous.slice(end)) {
    throw Error('无法确认本次编辑区间，请重新选择。');
  }
  return { start, end, text: next.slice(start, start + insertedLength) };
}
function commit(before, inputType) {
  const started = performance.now();
  const next = box.value;
  if (projection.view === next) return show();
  try {
    const edit = replacement(projection.view, next, before.start, before.end, inputType);
    const result = projection.patch(edit.start, edit.end, edit.text);
    const nextProjection = probe.project(result);
    if (nextProjection.view !== next) throw Error('字节映射核对失败。');
    let nextAnchor = anchor;
    if (anchor && !anchor.invalid) {
      const moved = probe.follow(projection, nextProjection, [anchor.start, anchor.end], edit.start, edit.end);
      const shift = edit.end <= anchor.start ? next.length - projection.view.length : 0;
      nextAnchor = moved ? { ...anchor, start: anchor.start + shift, end: anchor.end + shift } : { ...anchor, invalid: true };
    }
    undoStack.push(before);
    redoStack = [];
    bytes = result;
    projection = nextProjection;
    anchor = nextAnchor;
    renderPreview();
    show();
    editMs = performance.now() - started;
    statusOutput.textContent = '编辑 ' + editMs.toFixed(1) + ' ms';
  } catch (error) {
    box.value = projection.view;
    box.setSelectionRange(before.start, before.end);
    show();
    statusOutput.textContent = error.message;
  }
}
function undo() {
  if (!undoStack.length || composition) return;
  redoStack.push(snapshot());
  render(undoStack.pop());
  statusOutput.textContent = '已撤销';
}
function redo() {
  if (!redoStack.length || composition) return;
  undoStack.push(snapshot());
  render(redoStack.pop());
  statusOutput.textContent = '已重做';
}
box.addEventListener('beforeinput', event => {
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
    event.preventDefault();
    (event.inputType === 'historyUndo' ? undo : redo)();
    return;
  }
  if (!composition) pending = snapshot();
});
box.addEventListener('input', event => {
  if (composition || event.isComposing) return;
  const before = pending;
  pending = null;
  if (before) commit(before, event.inputType || '');
  else if (box.value !== projection.view) {
    box.value = projection.view;
    statusOutput.textContent = '缺少编辑区间，请重试。';
  }
});
box.addEventListener('compositionstart', () => { composition = snapshot(); });
box.addEventListener('compositionend', () => {
  const before = composition;
  composition = null;
  pending = null;
  if (before) commit(before, 'insertCompositionText');
});
box.addEventListener('keydown', event => {
  if (event.isComposing || composition || !(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
    event.preventDefault();
    (event.shiftKey || event.key.toLowerCase() === 'y' ? redo : undo)();
  }
});
for (const event of ['select', 'keyup', 'mouseup']) box.addEventListener(event, () => { if (!composition) show(); });
document.querySelector('#reset').onclick = () => load(sample);
document.querySelector('#long').onclick = () => load('\uFEFF' + sample.slice(1).repeat(150));
document.querySelector('#second').onclick = () => {
  const phrase = '雾还没散。';
  const first = projection.view.indexOf(phrase);
  const second = first < 0 ? -1 : projection.view.indexOf(phrase, first + phrase.length);
  if (second < 0) { statusOutput.textContent = '未找到第二处重复句。'; return; }
  box.focus();
  box.setSelectionRange(second, second + phrase.length);
  show();
};
document.querySelector('#mark').onclick = () => {
  const start = box.selectionStart, end = box.selectionEnd;
  try {
    projection.range(start, end);
    if (start === end) throw Error('请选择批注文字。');
    anchor = { start, end, quote: projection.view.slice(start, end) };
    show();
  } catch (error) { statusOutput.textContent = error.message; }
};
document.querySelector('#undo').onclick = undo;
document.querySelector('#redo').onclick = redo;
load(sample);
// 自动化只读探针，不接触文件与正式书稿。
globalThis.lab = { state: () => ({ bytes: Array.from(bytes), view: projection.view, anchor, loadMs, editMs }) };
