export function renderStudioHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Novel Studio</title>
<style>
:root {
  --bg: #F7F4EE;
  --surface: #FCFBF8;
  --rail: #EFECE4;
  --surface-hover: #F2EEE5;
  --ink: #1E1D1A;
  --ink-secondary: #5A554D;
  --ink-muted: #847E73;
  --border: #E2DCD0;
  --border-strong: #CFC7B8;
  --accent: #A83226;
  --accent-soft: rgba(168, 50, 38, 0.09);
  --green: #2A6B4E;
  --green-soft: rgba(42, 107, 78, 0.1);
  --amber: #9A6700;
  --amber-soft: rgba(154, 103, 0, 0.1);
  --blue: #2B5B84;
  --blue-soft: rgba(43, 91, 132, 0.1);
  --shadow: 0 2px 10px rgba(30, 29, 26, 0.05);
  --prose-size: 18px;
  --serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", Georgia, serif;
  --sans: "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
}

[data-theme="dark"] {
  --bg: #161513;
  --surface: #1D1C19;
  --rail: #12110F;
  --surface-hover: #25231F;
  --ink: #EAE5DC;
  --ink-secondary: #ACA69B;
  --ink-muted: #7C766C;
  --border: #2C2924;
  --border-strong: #3E3A33;
  --accent: #D66052;
  --accent-soft: rgba(214, 96, 82, 0.14);
  --green: #58B58A;
  --green-soft: rgba(88, 181, 138, 0.14);
  --amber: #E0A44B;
  --amber-soft: rgba(224, 164, 75, 0.14);
  --blue: #6AA3D5;
  --blue-soft: rgba(106, 163, 213, 0.14);
  --shadow: 0 2px 12px rgba(0, 0, 0, 0.3);
}

* { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

::selection { background: var(--accent-soft); color: var(--ink); }
::-webkit-scrollbar { width: 7px; height: 7px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }
::-webkit-scrollbar-thumb:hover { background: var(--ink-muted); }

button, input, textarea { font-family: inherit; color: inherit; }
button:focus-visible, input:focus-visible, textarea:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.app {
  display: grid;
  grid-template-columns: 224px 1fr;
  height: 100vh;
  overflow: hidden;
}

/* Left Navigation Rail */
.nav-rail {
  background: var(--rail);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 20px 14px 16px;
  overflow-y: auto;
}

.brand {
  padding: 4px 10px 16px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}

.brand-title {
  font-family: var(--serif);
  font-size: 17px;
  font-weight: 700;
  line-height: 1.35;
  margin: 0 0 6px;
  letter-spacing: -0.01em;
}

.brand-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ink-secondary);
  font-variant-numeric: tabular-nums;
}

.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
  flex-shrink: 0;
}
.live-dot.offline { background: var(--amber); }

.nav-list { display: flex; flex-direction: column; gap: 4px; }

.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  border: 0;
  background: transparent;
  padding: 9px 11px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  color: var(--ink-secondary);
  text-align: left;
  transition: background 140ms ease, color 140ms ease;
}
.nav-item:hover { background: var(--surface-hover); color: var(--ink); }
.nav-item.active { background: var(--surface); color: var(--accent); box-shadow: var(--shadow); }
.nav-item svg { width: 16px; height: 16px; flex-shrink: 0; }
.nav-count { margin-left: auto; font-size: 12px; color: var(--ink-muted); font-variant-numeric: tabular-nums; }
.nav-item.active .nav-count { color: var(--accent); }

.rail-footer {
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rail-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 0 4px;
}

.rail-stat-val { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.25; }
.rail-stat-lbl { font-size: 11px; color: var(--ink-muted); }

.rail-actions { display: flex; gap: 6px; }

.theme-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 8px;
  cursor: pointer;
  font-size: 12px;
  color: var(--ink-secondary);
  text-decoration: none;
  flex: 1;
}
.theme-toggle:hover { color: var(--ink); border-color: var(--border-strong); }

/* Main Stage */
.main-stage {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100vh;
  overflow: hidden;
}

/* Reader View */
.reader-layout {
  display: grid;
  grid-template-columns: 236px 1fr 330px;
  height: 100%;
  overflow: hidden;
}
.reader-layout.inspector-hidden { grid-template-columns: 236px 1fr; }

.chapter-list-pane {
  border-right: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pane-header {
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pane-title { font-size: 13px; font-weight: 600; color: var(--ink); margin: 0; }

.search-box { padding: 10px 12px; border-bottom: 1px solid var(--border); }
.search-input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  font-size: 13px;
}

.chapter-items {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.chapter-btn {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 10px 11px;
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  transition: background 120ms ease;
}
.chapter-btn:hover { background: var(--surface-hover); }
.chapter-btn.active { background: var(--accent-soft); }
.chapter-btn-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 3px; }
.chapter-id { font-family: var(--mono); font-size: 11px; color: var(--ink-muted); }
.chapter-btn.active .chapter-id { color: var(--accent); }
.chapter-btn-title { font-size: 13.5px; font-weight: 500; color: var(--ink); line-height: 1.4; }
.chapter-btn-meta { font-size: 11.5px; color: var(--ink-muted); margin-top: 3px; font-variant-numeric: tabular-nums; display: flex; gap: 8px; }

/* Reading Column */
.prose-pane { display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }

.reader-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 22px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  gap: 10px;
  flex-wrap: wrap;
}
.toolbar-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.tool-btn {
  border: 1px solid var(--border);
  background: transparent;
  padding: 5px 9px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  color: var(--ink-secondary);
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.tool-btn:hover { background: var(--surface-hover); color: var(--ink); }
.tool-btn.active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.tool-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.tool-btn.primary:hover { opacity: 0.92; }

.prose-scroll { flex: 1; overflow-y: auto; padding: 38px 32px 80px; }
.prose-container { max-width: 700px; margin: 0 auto; }
.prose-header { margin-bottom: 30px; padding-bottom: 18px; border-bottom: 1px solid var(--border); }
.prose-title {
  font-family: var(--serif);
  font-size: 27px;
  font-weight: 700;
  line-height: 1.3;
  margin: 0 0 10px;
  letter-spacing: -0.02em;
}
.prose-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: 12.5px; color: var(--ink-secondary); font-variant-numeric: tabular-nums; }
.prose-body { font-family: var(--serif); font-size: var(--prose-size); line-height: 1.92; color: var(--ink); }
.prose-body p { margin: 0 0 1.05em; white-space: pre-wrap; }
.prose-body.indented p { text-indent: 2em; }
.prose-body strong { font-weight: 700; }
.prose-body code { font-family: var(--mono); font-size: 0.85em; background: var(--rail); padding: 1px 5px; border-radius: 4px; }

.prose-nav {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 48px;
  padding-top: 22px;
  border-top: 1px solid var(--border);
  gap: 12px;
}

/* Inspector Sidebar */
.inspector-pane {
  border-left: 1px solid var(--border);
  background: var(--surface);
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.insp-section h3 {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-secondary);
  margin: 0 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.insp-text { font-size: 13px; line-height: 1.65; color: var(--ink); margin: 0; }

.scene-item {
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-bottom: 8px;
  background: var(--bg);
}
.scene-item-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; margin-bottom: 4px; }
.scene-item-body { font-size: 12px; color: var(--ink-secondary); line-height: 1.55; }

.note-form { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
.note-textarea {
  width: 100%;
  min-height: 64px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  font-size: 12.5px;
  resize: vertical;
}
.note-quote-preview {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--accent-soft);
  font-family: var(--serif);
  font-size: 12px;
  color: var(--ink);
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: start;
}

/* Badges */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.badge-green { background: var(--green-soft); color: var(--green); }
.badge-amber { background: var(--amber-soft); color: var(--amber); }
.badge-red { background: var(--accent-soft); color: var(--accent); }
.badge-blue { background: var(--blue-soft); color: var(--blue); }
.badge-neutral { background: var(--rail); color: var(--ink-secondary); }
.mono { font-family: var(--mono); font-size: 12px; }

/* Dashboard Pages */
.page-scroll { flex: 1; overflow-y: auto; padding: 28px 36px 72px; }
.page-inner { max-width: 1120px; margin: 0 auto; }
.page-heading { font-family: var(--serif); font-size: 24px; font-weight: 700; margin: 0 0 6px; letter-spacing: -0.02em; }
.page-sub { font-size: 13.5px; color: var(--ink-secondary); margin: 0 0 22px; }
.section-block { margin-bottom: 30px; }
.section-title { font-size: 15px; font-weight: 600; margin: 0 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }

/* Graph */
.graph-wrap { display: grid; grid-template-columns: 1fr 330px; gap: 16px; align-items: start; }
.graph-box { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 12px; overflow: hidden; }
.graph-svg { width: 100%; height: 420px; display: block; }
.graph-detail { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }

/* Timeline Slider */
.timeline-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 16px;
  margin-bottom: 16px;
}
.timeline-bar input[type="range"] { flex: 1; accent-color: var(--accent); cursor: pointer; }

/* Tables */
.data-table {
  width: 100%;
  border-collapse: collapse;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  font-size: 13px;
}
.data-table th {
  text-align: left;
  padding: 10px 14px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-secondary);
  background: var(--rail);
  border-bottom: 1px solid var(--border);
}
.data-table td { padding: 10px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }
.data-table tr:last-child td { border-bottom: 0; }

/* Strips & Cards */
.gate-strip { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-bottom: 22px; }
.health-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 24px; }
.gate-step { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
.gate-step-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
.gate-step-label { font-size: 12px; color: var(--ink-secondary); }
.health-num { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 4px; }

.parts-list, .events-list, .foreshadow-list { display: flex; flex-direction: column; gap: 10px; }
.row-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }
.row-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
.row-card-title { font-size: 14.5px; font-weight: 600; }
.row-card-body { font-size: 13px; color: var(--ink-secondary); line-height: 1.65; }

.budget-bar-track { height: 7px; background: var(--rail); border-radius: 999px; overflow: hidden; margin-top: 8px; }
.budget-bar-fill { height: 100%; background: var(--green); border-radius: 999px; }
.budget-bar-fill.warn { background: var(--amber); }
.budget-bar-fill.over { background: var(--accent); }

/* Word Chart */
.word-bars { display: flex; flex-direction: column; gap: 8px; }
.word-bar-row { display: grid; grid-template-columns: 180px 1fr 120px; align-items: center; gap: 12px; font-size: 12.5px; }
.word-bar-track { height: 12px; background: var(--rail); border-radius: 6px; overflow: hidden; position: relative; }
.word-bar-fill { height: 100%; background: var(--blue); border-radius: 6px; }

/* Sub-tabs */
.sub-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); margin-bottom: 20px; padding-bottom: 10px; flex-wrap: wrap; }
.sub-tab {
  border: 1px solid transparent;
  background: transparent;
  padding: 6px 12px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--ink-secondary);
}
.sub-tab:hover { background: var(--surface-hover); color: var(--ink); }
.sub-tab.active { background: var(--surface); border-color: var(--border); color: var(--accent); }

/* Markdown Doc */
.md-doc { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 28px 34px; max-width: 860px; line-height: 1.78; }
.md-doc h1 { font-family: var(--serif); font-size: 22px; margin: 0 0 16px; }
.md-doc h2 { font-family: var(--serif); font-size: 17px; margin: 26px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
.md-doc h3 { font-size: 15px; margin: 18px 0 8px; }
.md-doc p { margin: 0 0 10px; }
.md-doc ul, .md-doc ol { margin: 0 0 12px; padding-left: 22px; }
.md-doc li { margin-bottom: 4px; }
.md-doc blockquote { margin: 12px 0; padding: 8px 14px; background: var(--bg); border-radius: 6px; color: var(--ink-secondary); font-size: 13px; }
.md-doc table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 12.5px; }
.md-doc th, .md-doc td { border: 1px solid var(--border); padding: 7px 10px; text-align: left; }
.md-doc th { background: var(--rail); font-weight: 600; }

.quote-box {
  margin-top: 6px;
  padding: 7px 11px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  font-family: var(--serif);
  font-size: 12.5px;
  color: var(--ink-secondary);
}

.empty-state { padding: 40px 24px; text-align: center; color: var(--ink-muted); font-size: 13px; }

@media (max-width: 1120px) {
  .reader-layout { grid-template-columns: 200px 1fr; }
  .inspector-pane { display: none; }
  .graph-wrap { grid-template-columns: 1fr; }
  .gate-strip { grid-template-columns: repeat(3, 1fr); }
  .health-strip { grid-template-columns: repeat(2, 1fr); }
}

@media (max-width: 760px) {
  .app { grid-template-columns: 1fr; }
  .nav-rail { display: none; }
  .reader-layout { grid-template-columns: 1fr; }
  .chapter-list-pane { display: none; }
}
.revision { margin: 16px 0; padding: 16px; border: 1px solid var(--line); border-radius: 10px; font: 14px/1.7 system-ui; }
.revision:empty { display:none }
.revision pre { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; padding:8px 12px; margin:6px 0 }
.revision .old { background:#fff0ec; color:#832e20 }
.revision .new { background:#e4f6eb; color:#175032 }
.revision summary { cursor:pointer }
</style>
</head>
<body>
<div class="app">
  <aside class="nav-rail">
    <div class="brand">
      <h1 class="brand-title" id="bookTitle">加载中…</h1>
      <div class="brand-meta">
        <span class="live-dot" id="liveDot" title="实时文件监听已连接"></span>
        <span id="liveLabel">实时同步中</span>
      </div>
    </div>

    <nav class="nav-list" aria-label="主导航">
      <button class="nav-item active" data-view="read">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
        <span>正文阅读</span>
        <span class="nav-count" id="navChapterCount">0</span>
      </button>
      <button class="nav-item" data-view="cast">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0-3-3.85"/></svg>
        <span>人物与状态</span>
        <span class="nav-count" id="navEntityCount">0</span>
      </button>
      <button class="nav-item" data-view="outline">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        <span>大纲与伏笔</span>
        <span class="nav-count" id="navEventCount">0</span>
      </button>
      <button class="nav-item" data-view="rules">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
        <span>设定与红线</span>
      </button>
      <button class="nav-item" data-view="health">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        <span>健康与审计</span>
        <span class="nav-count" id="navNoteCount">0</span>
      </button>
    </nav>

    <div class="rail-footer">
      <div class="rail-stats">
        <div>
          <div class="rail-stat-val" id="statWords">0</div>
          <div class="rail-stat-lbl">累计字数</div>
        </div>
        <div>
          <div class="rail-stat-val" id="statForeshadow">0/0</div>
          <div class="rail-stat-lbl">伏笔回收</div>
        </div>
      </div>
      <div class="rail-actions">
        <a class="theme-toggle" href="/api/export?format=txt" download>导出 TXT</a>
        <a class="theme-toggle" href="/api/export?format=md" download>导出 MD</a>
      </div>
      <button class="theme-toggle" id="themeBtn" type="button">切换灯下暗色</button>
    </div>
  </aside>

  <main class="main-stage" id="mainStage"></main>
</div>

<script>
const state = {
  snapshot: null,
  view: 'read',
  chapterId: null,
  chapterFilter: '',
  inspectorOpen: true,
  fontSize: 18,
  indented: true,
  selectedEntityId: null,
  graphMode: 'planned', // 'canon' | 'planned'
  timelineIdx: null,
  selectedQuote: '',
  selection: null,
  rulesTab: 'premise',
  castTab: 'graph',
  outlineTab: 'events',
  theme: localStorage.getItem('novel-studio-theme') || 'light',
};

if (state.theme === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMd(text) {
  return esc(text)
    .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
    .replace(/\\*([^*]+)\\*/g, '<em>$1</em>')
    .replace(/\`([^\`]+)\`/g, '<code>$1</code>');
}

function renderMarkdown(md) {
  if (!md) return '<div class="empty-state">暂无内容</div>';
  const clean = md.replace(/^---[\\s\\S]*?---\\r?\\n?/, '').trim();
  const lines = clean.split(/\\r?\\n/);
  const out = [];
  let inList = false;
  let inTable = false;
  let tableRows = [];

  const flushList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const flushTable = () => {
    if (!inTable) return;
    if (tableRows.length >= 2) {
      const header = tableRows[0];
      const body = tableRows.slice(2);
      out.push('<table><thead><tr>' + header.map(c => '<th>' + formatInlineMd(c) + '</th>').join('') + '</tr></thead><tbody>');
      for (const r of body) {
        out.push('<tr>' + r.map(c => '<td>' + formatInlineMd(c) + '</td>').join('') + '</tr>');
      }
      out.push('</tbody></table>');
    }
    inTable = false;
    tableRows = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { flushList(); flushTable(); continue; }
    if (line.startsWith('|') && line.endsWith('|')) {
      flushList();
      inTable = true;
      tableRows.push(line.slice(1, -1).split('|').map(c => c.trim()));
      continue;
    }
    flushTable();
    if (line.startsWith('### ')) { flushList(); out.push('<h3>' + formatInlineMd(line.slice(4)) + '</h3>'); continue; }
    if (line.startsWith('## ')) { flushList(); out.push('<h2>' + formatInlineMd(line.slice(3)) + '</h2>'); continue; }
    if (line.startsWith('# ')) { flushList(); out.push('<h1>' + formatInlineMd(line.slice(2)) + '</h1>'); continue; }
    if (line.startsWith('> ')) { flushList(); out.push('<blockquote>' + formatInlineMd(line.slice(2)) + '</blockquote>'); continue; }
    if (line === '---') { flushList(); out.push('<hr style="border:0;border-top:1px solid var(--border);margin:20px 0;"/>'); continue; }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push('<li>' + formatInlineMd(line.slice(2)) + '</li>');
      continue;
    }
    flushList();
    out.push('<p>' + formatInlineMd(line) + '</p>');
  }
  flushList();
  flushTable();
  return out.join('\\n');
}

function renderProse(md) {
  const body = md
    .replace(/^---[\\s\\S]*?---\\r?\\n?/, '')
    .replace(/^#\\s+.*\\r?\\n?/, '');
  let cursor = md.length - body.length;
  return body.split(/\\r?\\n\\s*\\r?\\n/).map(p => p.trim()).filter(Boolean).map(p => {
    // 每段可见文字标记其在原始 Markdown 中的起点，重复句子也能定位。
    const start = md.indexOf(p, cursor);
    cursor = start + p.length;
    const token = (text, offset, tag = 'span') => text
      ? '<' + tag + ' data-source="' + (start + offset) + '">' + esc(text) + '</' + tag + '>' : '';
    let html = '', pos = 0;
    for (const m of p.matchAll(/\\*\\*([^*]+)\\*\\*|\\*([^*]+)\\*|\\x60([^\\x60]+)\\x60/g)) {
      html += token(p.slice(pos, m.index), pos);
      html += token(m[1] || m[2] || m[3], m.index + (m[1] ? 2 : 1), m[1] ? 'strong' : m[2] ? 'em' : 'code');
      pos = m.index + m[0].length;
    }
    return '<p>' + html + token(p.slice(pos), pos) + '</p>';
  }).join('\\n');
}

function selectedSource(ch, range) {
  // HTML 解析时会把 CRLF 合并成 LF。只在当前文本节点内换算偏移。
  function sourceOffset(node, offset) {
    if (node.nodeType !== 3 || node.parentElement?.dataset.source == null) return null;
    const start = Number(node.parentElement.dataset.source);
    let end = start + offset;
    for (let i = start; i < end; i++) {
      if (ch.prose[i] === '\\r' && ch.prose[i + 1] === '\\n') end++;
    }
    return ch.prose.slice(start, end).replace(/\\r\\n?/g, '\\n') === node.data.slice(0, offset) ? end : null;
  }
  const a = sourceOffset(range.startContainer, range.startOffset);
  const b = sourceOffset(range.endContainer, range.endOffset);
  if (a == null || b == null || a >= b) return null;
  const quote = ch.prose.slice(a, b);
  if (!quote.trim() || quote.length > 300) return null;
  const encoder = new TextEncoder();
  const start = encoder.encode(ch.prose.slice(0, a)).length;
  return { quote, selection: { baselineHash: ch.baselineHash, start, end: start + encoder.encode(quote).length } };
}

function gateBadge(status) {
  if (status === 'approved' || status === 'pass') return '<span class="badge badge-green">已批准</span>';
  if (status === 'staged') return '<span class="badge badge-amber">待审核</span>';
  if (status === 'revise') return '<span class="badge badge-red">需修订</span>';
  return '<span class="badge badge-neutral">' + esc(status || '草稿') + '</span>';
}

function stanceBadge(stance) {
  if (stance === 'believes_true' || stance === 'knows') return '<span class="badge badge-green">已知</span>';
  if (stance === 'suspects') return '<span class="badge badge-amber">怀疑</span>';
  if (stance === 'unaware') return '<span class="badge badge-neutral">未知</span>';
  return '<span class="badge badge-blue">' + esc(stance) + '</span>';
}

function entityName(id) {
  const ent = state.snapshot?.entities?.find(e => e.id === id);
  if (ent) return ent.name;
  const pl = state.snapshot?.plannedCast?.find(p => p.id === id);
  return pl ? pl.name : (id || '');
}

function formatMutation(m) {
  if (m.type === 'character.possession.add') {
    return '<strong>' + esc(entityName(m.characterId)) + '</strong> 获得物件 <span class="badge badge-amber">' + esc(entityName(m.itemId)) + '</span>';
  }
  if (m.type === 'character.possession.remove') {
    return '<strong>' + esc(entityName(m.characterId)) + '</strong> 移交物件 <span class="badge badge-neutral">' + esc(entityName(m.itemId)) + '</span>';
  }
  if (m.type === 'character.location') {
    return '<strong>' + esc(entityName(m.characterId)) + '</strong> 位于 <span class="badge badge-blue">' + esc(entityName(m.location ?? m.locationId)) + '</span>';
  }
  if (m.type === 'epistemic.belief') {
    return '<strong>' + esc(entityName(m.holderId)) + '</strong> 对 <span class="mono">' + esc(m.propositionId) + '</span> ' + stanceBadge(m.stance);
  }
  return '<span class="mono">' + esc(m.type) + '</span>';
}

function fmtTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch { return iso; }
}

function updateChrome() {
  const snap = state.snapshot;
  if (!snap) return;
  document.title = snap.book.title + ' · Novel Studio';
  document.getElementById('bookTitle').textContent = snap.book.title;
  document.getElementById('navChapterCount').textContent = String(snap.stats.chapterCount);
  document.getElementById('navEntityCount').textContent = String(snap.stats.entityCount);
  document.getElementById('navEventCount').textContent = String(snap.stats.eventCount);
  const issues = snap.health.dirty.length + snap.health.stale.length + snap.stats.openNoteCount;
  document.getElementById('navNoteCount').textContent = String(issues);
  document.getElementById('statWords').textContent = snap.stats.totalWords.toLocaleString('zh-CN');
  const totalFs = snap.stats.openForeshadowCount + snap.stats.paidOffForeshadowCount;
  document.getElementById('statForeshadow').textContent = snap.stats.paidOffForeshadowCount + '/' + totalFs;
  document.getElementById('themeBtn').textContent = state.theme === 'dark' ? '切换宣纸亮色' : '切换灯下暗色';

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });
}

function renderReadView() {
  const snap = state.snapshot;
  const chapters = snap.chapters;
  if (!chapters.length) {
    return '<div class="empty-state">尚未生成正文章节，请在终端启动智能体起草第 1 章。</div>';
  }
  if (!state.chapterId || !chapters.some(c => c.id === state.chapterId)) {
    state.chapterId = chapters[chapters.length - 1].id;
  }
  const idx = chapters.findIndex(c => c.id === state.chapterId);
  const ch = chapters[idx];
  if (state.selection && (state.selection.baselineHash !== ch.baselineHash || state.selectionChapter !== ch.id)) {
    state.selectedQuote = '';
    state.selection = null;
  }
  const prevCh = idx > 0 ? chapters[idx - 1] : null;
  const nextCh = idx < chapters.length - 1 ? chapters[idx + 1] : null;

  const q = state.chapterFilter.trim().toLowerCase();
  const filtered = q
    ? chapters.filter(c => (c.title + c.id + c.prose).toLowerCase().includes(q))
    : chapters;

  const listHtml = filtered.map(c => {
    const active = c.id === ch.id ? ' active' : '';
    const gStatus = c.gate?.status || 'draft';
    const dotColor = gStatus === 'approved' ? 'var(--green)' : 'var(--amber)';
    const openNotes = (snap.notes || []).filter(n => n.chapterId === c.id && n.status === 'open').length;
    return \`
      <button class="chapter-btn\${active}" data-ch="\${esc(c.id)}">
        <div class="chapter-btn-top">
          <span class="chapter-id">\${esc(c.id)}</span>
          <span style="display:flex;align-items:center;gap:5px;">
            \${openNotes ? '<span class="badge badge-red" style="padding:0 5px;font-size:10px;">' + openNotes + '批注</span>' : ''}
            <span style="width:6px;height:6px;border-radius:50%;background:\${dotColor};"></span>
          </span>
        </div>
        <div class="chapter-btn-title">\${esc(c.title)}</div>
        <div class="chapter-btn-meta">
          <span>\${c.wordCount.toLocaleString('zh-CN')} 字</span>
          \${c.submitCount > 1 ? '<span>' + c.submitCount + '轮审修</span>' : ''}
        </div>
      </button>
    \`;
  }).join('');

  const reviewReports = Array.isArray(ch.review?.reports) ? ch.review.reports : [];
  const latestReport = reviewReports[reviewReports.length - 1] || null;
  const scenes = Array.isArray(ch.outline?.frontmatter?.scenes) ? ch.outline.frontmatter.scenes : [];
  const chFs = snap.foreshadows.flatMap(f =>
    f.events.filter(e => e.chapterId === ch.id).map(e => ({ ...e, threadStatus: f.status }))
  );
  const chMutations = (ch.deltas || []).flatMap(d => (d.mutations || []).map(m => ({ ...m, sceneId: d.sceneId })));
  const chNotes = (snap.notes || []).filter(n => n.chapterId === ch.id);

  const inspectorHtml = state.inspectorOpen ? \`
    <aside class="inspector-pane">
      <div class="insp-section">
        <h3>评审与门控</h3>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          \${gateBadge(ch.gate?.status)}
          \${latestReport ? '<span class="badge badge-blue">双审 ' + esc(latestReport.verdict) + '</span>' : '<span class="badge badge-neutral">暂无评审</span>'}
          \${ch.submitCount ? '<span class="badge badge-neutral">共提交 ' + ch.submitCount + ' 轮</span>' : ''}
        </div>
        \${latestReport ? \`
          <div style="font-size:12px;color:var(--ink-secondary);">
            维度：\${(latestReport.requiredDimensions || []).map(d => '<span class="mono">' + esc(d) + '</span>').join(' · ')}
            · 阻塞项：\${(latestReport.findings || []).length}
          </div>
        \` : ''}
      </div>

      <div class="insp-section">
        <h3>总编批注（\${chNotes.length}）<span style="font-weight:400;font-size:11px;color:var(--ink-muted)">选中正文可摘录</span></h3>
        <div class="note-form">
          \${state.selectedQuote ? \`
            <div class="note-quote-preview">
              <span>“\${esc(state.selectedQuote)}”</span>
              <button class="tool-btn" id="clearQuoteBtn" style="padding:1px 6px;">×</button>
            </div>
          \` : ''}
          <textarea class="note-textarea" id="noteInput" placeholder="输入修改意见或观感（存入 .novel/studio-notes.json，供 4 窗口读取）…"></textarea>
          \${state.selectedQuote ? '<label><input type="checkbox" id="grantQuote"> 授权智能体仅修订所选原文，生成候选稿</label>' : ''}
          <button class="tool-btn primary" id="addNoteBtn" type="button" style="justify-content:center;">保存批注到本章</button>
        </div>
        \${chNotes.map(n => \`
          <div class="scene-item" style="\${n.status === 'resolved' ? 'opacity:0.6;' : ''}">
            <div class="scene-item-head">
              <span class="badge \${n.status === 'resolved' ? 'badge-green' : 'badge-red'}">\${n.status === 'resolved' ? '已处理' : '待处理'}</span>
              <div style="display:flex;gap:4px;">
                <button class="tool-btn" data-toggle-note="\${esc(n.id)}" data-next-status="\${n.status === 'resolved' ? 'open' : 'resolved'}" style="padding:2px 6px;font-size:11px;">\${n.status === 'resolved' ? '重开' : '完成'}</button>
                <button class="tool-btn" data-del-note="\${esc(n.id)}" style="padding:2px 6px;font-size:11px;">删</button>
              </div>
            </div>
            \${n.quote ? '<div class="quote-box" style="margin:4px 0 6px;font-size:11.5px;">“' + esc(n.quote) + '”</div>' : ''}
            \${n.grant ? '<span class="badge badge-blue">已附选区授权</span>' : ''}
            <div class="scene-item-body" style="color:var(--ink);">\${esc(n.note)}</div>
          </div>
        \`).join('')}
      </div>

      \${chMutations.length ? \`
        <div class="insp-section">
          <h3>本章状态变更（\${chMutations.length}）</h3>
          \${chMutations.map(m => \`
            <div class="scene-item">
              <div class="scene-item-body" style="color:var(--ink);">\${formatMutation(m)}</div>
              \${m.evidenceQuote ? '<div class="quote-box" style="font-size:11.5px;">“' + esc(m.evidenceQuote.slice(0, 80)) + (m.evidenceQuote.length > 80 ? '…' : '') + '”</div>' : ''}
            </div>
          \`).join('')}
        </div>
      \` : ''}

      \${ch.summary ? \`
        <div class="insp-section">
          <h3>本章梗概</h3>
          <p class="insp-text">\${esc(ch.summary)}</p>
        </div>
      \` : ''}

      \${scenes.length ? \`
        <div class="insp-section">
          <h3>场景拆解（\${scenes.length}）</h3>
          \${scenes.map(sc => \`
            <div class="scene-item">
              <div class="scene-item-head">
                <span>\${esc(sc.title || sc.id)}</span>
                <span class="mono" style="color:var(--ink-muted)">\${esc(sc.id)}</span>
              </div>
              <div class="scene-item-body">\${esc(sc.summary || '')}</div>
            </div>
          \`).join('')}
        </div>
      \` : ''}

      \${chFs.length ? \`
        <div class="insp-section">
          <h3>本章伏笔动作</h3>
          \${chFs.map(ev => \`
            <div class="scene-item">
              <div class="scene-item-head">
                <span class="mono">\${esc(ev.foreshadowId)}</span>
                <span class="badge \${ev.op === 'pay_off' ? 'badge-green' : 'badge-amber'}">\${esc(ev.op)}</span>
              </div>
              <div class="scene-item-body">\${esc(ev.description || '')}</div>
            </div>
          \`).join('')}
        </div>
      \` : ''}
    </aside>
  \` : '';

  return \`
    <div class="reader-layout \${state.inspectorOpen ? '' : 'inspector-hidden'}">
      <section class="chapter-list-pane">
        <div class="pane-header">
          <h2 class="pane-title">章节目录（\${chapters.length}）</h2>
        </div>
        <div class="search-box">
          <input class="search-input" id="chFilterInput" type="search" placeholder="筛选章节或正文关键词…" value="\${esc(state.chapterFilter)}" />
        </div>
        <div class="chapter-items">\${listHtml || '<div class="empty-state">无匹配章节</div>'}</div>
      </section>

      <section class="prose-pane">
        <div class="reader-toolbar">
          <div class="toolbar-group">
            <span class="mono" style="color:var(--ink-muted)">\${esc(ch.id)}</span>
            \${gateBadge(ch.gate?.status)}
            <span style="font-size:12px;color:var(--ink-muted);font-variant-numeric:tabular-nums;">\${ch.wordCount.toLocaleString('zh-CN')} 字</span>
          </div>
          <div class="toolbar-group">
            <button class="tool-btn \${state.fontSize === 16 ? 'active' : ''}" data-font="16">小字</button>
            <button class="tool-btn \${state.fontSize === 18 ? 'active' : ''}" data-font="18">标准</button>
            <button class="tool-btn \${state.fontSize === 20 ? 'active' : ''}" data-font="20">大字</button>
            <button class="tool-btn \${state.indented ? 'active' : ''}" id="indentBtn">首行缩进</button>
            <button class="tool-btn \${state.inspectorOpen ? 'active' : ''}" id="inspToggleBtn">审稿侧栏</button>
          </div>
        </div>

        <div class="prose-scroll" id="proseScroll">
          <article class="prose-container">
            <header class="prose-header">
              <h1 class="prose-title">\${esc(ch.title)}</h1>
              <div class="prose-meta">
                <span>视角：\${esc(entityName(ch.outline?.frontmatter?.pov || '')) || '未标注'}</span>
                <span>字数：\${ch.wordCount.toLocaleString('zh-CN')}</span>
                \${ch.outline?.frontmatter?.eventIds ? '<span>事件：' + esc((ch.outline.frontmatter.eventIds || []).join(', ')) + '</span>' : ''}
              </div>
            </header>
            <section class="revision" id="revision" aria-live="polite"></section>
            <div class="prose-body \${state.indented ? 'indented' : ''}" id="proseBody" style="--prose-size:\${state.fontSize}px">
              \${renderProse(ch.prose)}
            </div>
            <footer class="prose-nav">
              \${prevCh ? '<button class="tool-btn" data-ch="' + esc(prevCh.id) + '">← 上一章：' + esc(prevCh.title) + '</button>' : '<span></span>'}
              \${nextCh ? '<button class="tool-btn" data-ch="' + esc(nextCh.id) + '">下一章：' + esc(nextCh.title) + ' →</button>' : '<span style="font-size:12px;color:var(--ink-muted)">已至最新章</span>'}
            </footer>
          </article>
        </div>
      </section>

      \${inspectorHtml}
    </div>
  \`;
}

function buildRelationshipGraphSvg(snap, activeState) {
  const entities = snap.entities || [];
  const plannedOnly = state.graphMode === 'planned'
    ? (snap.plannedCast || []).filter(p => !p.inCanon).map(p => ({
        id: p.id,
        type: 'planned_character',
        name: p.name,
        subtitle: p.subtitle,
        identity: p.identity,
        links: ['char:chen-ye'],
      }))
    : [];

  const allNodes = [...entities, ...plannedOnly];
  if (!allNodes.length) return '<div class="empty-state">尚未建立实体卡（canon/entities/）</div>';

  const W = 700, H = 420, cx = W / 2, cy = H / 2;
  const rx = 235, ry = 152;
  const nodes = allNodes.map((e, i) => {
    const angle = (Math.PI * 2 * i) / allNodes.length - Math.PI / 2;
    return { ...e, x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));

  const edgeMap = new Map();
  const addEdge = (from, to, label, kind) => {
    if (!byId.has(from) || !byId.has(to) || from === to) return;
    const key = [from, to].sort().join('--') + ':' + label;
    if (!edgeMap.has(key)) edgeMap.set(key, { from, to, label, kind });
  };

  for (const e of allNodes) {
    for (const target of e.links || []) {
      const lbl = e.type === 'planned_character' ? '待交锋' : '';
      addEdge(e.id, target, lbl, e.type === 'planned_character' ? 'planned' : 'link');
    }
  }
  const chars = activeState?.characters || {};
  for (const [cid, cstate] of Object.entries(chars)) {
    if (cstate.location) addEdge(cid, cstate.location, '位于', 'loc');
    for (const item of cstate.possessions || []) {
      addEdge(cid, item, '持有', 'item');
    }
  }

  const edges = [...edgeMap.values()];
  const colorFor = (type) => {
    if (type === 'character') return 'var(--accent)';
    if (type === 'planned_character') return 'var(--ink-muted)';
    if (type === 'location') return 'var(--blue)';
    if (type === 'item') return 'var(--amber)';
    return 'var(--green)';
  };

  const edgeSvg = edges.map(ed => {
    const a = byId.get(ed.from);
    const b = byId.get(ed.to);
    const isSel = state.selectedEntityId && (ed.from === state.selectedEntityId || ed.to === state.selectedEntityId);
    const stroke = isSel ? 'var(--accent)' : 'var(--border-strong)';
    const opacity = state.selectedEntityId && !isSel ? '0.2' : '0.85';
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dash = ed.kind === 'link' ? '' : ed.kind === 'planned' ? '2 4' : '4 3';
    return \`
      <line x1="\${a.x}" y1="\${a.y}" x2="\${b.x}" y2="\${b.y}" stroke="\${stroke}" stroke-width="\${isSel ? 2 : 1.25}" stroke-opacity="\${opacity}" stroke-dasharray="\${dash}" />
      \${ed.label ? '<text x="' + mx + '" y="' + (my - 4) + '" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">' + esc(ed.label) + '</text>' : ''}
    \`;
  }).join('');

  const nodeSvg = nodes.map(n => {
    const isSel = n.id === state.selectedEntityId;
    const c = colorFor(n.type);
    const isPlanned = n.type === 'planned_character';
    const typeLabel = n.type === 'character' ? '已出场' : isPlanned ? '待出场' : n.type === 'location' ? '地点' : '道具';
    return \`
      <g class="graph-node" data-entity="\${esc(n.id)}" style="cursor:pointer;">
        <circle cx="\${n.x}" cy="\${n.y}" r="\${isSel ? 27 : 22}" fill="var(--surface)" stroke="\${c}" stroke-width="\${isSel ? 3 : 1.8}" stroke-dasharray="\${isPlanned ? '4 3' : ''}" />
        <text x="\${n.x}" y="\${n.y + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ink)">\${esc(n.name.slice(0, 4))}</text>
        <text x="\${n.x}" y="\${n.y + 39}" text-anchor="middle" font-size="11" fill="var(--ink-secondary)">\${esc(n.name)} · \${typeLabel}</text>
      </g>
    \`;
  }).join('');

  return \`<svg class="graph-svg" viewBox="0 0 \${W} \${H}" role="img" aria-label="实体与人物关系图">\${edgeSvg}\${nodeSvg}</svg>\`;
}

function renderCastView() {
  const snap = state.snapshot;
  const timeline = snap.stateTimeline || [];
  const maxIdx = Math.max(0, timeline.length - 1);
  if (state.timelineIdx === null || state.timelineIdx > maxIdx) state.timelineIdx = maxIdx;
  const activePoint = timeline[state.timelineIdx] || null;
  const activeChars = activePoint ? activePoint.characters : (snap.state?.characters || {});
  const activeBeliefs = activePoint ? activePoint.beliefs : (snap.state?.epistemic?.beliefs || []);

  const entities = snap.entities || [];
  if (!state.selectedEntityId && entities.length) state.selectedEntityId = entities[0].id;
  const selEntity = entities.find(e => e.id === state.selectedEntityId) || null;
  const selPlanned = !selEntity ? (snap.plannedCast || []).find(p => p.id === state.selectedEntityId) : null;

  const subNav = \`
    <div class="sub-tabs">
      <button class="sub-tab \${state.castTab === 'graph' ? 'active' : ''}" data-cast-tab="graph">关系拓扑与时间轴回放</button>
      <button class="sub-tab \${state.castTab === 'epistemic' ? 'active' : ''}" data-cast-tab="epistemic">知识边界审计（\${activeBeliefs.length}）</button>
      <button class="sub-tab \${state.castTab === 'bible' ? 'active' : ''}" data-cast-tab="bible">完整人物小传（cast.md）</button>
    </div>
  \`;

  const timelineHtml = timeline.length ? \`
    <div class="timeline-bar">
      <strong style="font-size:12.5px;white-space:nowrap;">世界状态回放</strong>
      <input type="range" id="timelineSlider" min="0" max="\${maxIdx}" value="\${state.timelineIdx}" />
      <span class="badge badge-blue mono">\${esc(activePoint.chapterId)} · \${esc(activePoint.asOfStoryTime)}</span>
    </div>
  \` : '';

  let body = '';
  if (state.castTab === 'graph') {
    let detailHtml = '<div class="graph-detail"><div class="empty-state">点击左侧节点查看详情</div></div>';
    if (selEntity) {
      detailHtml = \`
        <div class="graph-detail">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <strong style="font-size:16px;">\${esc(selEntity.name)}</strong>
            <span class="badge badge-neutral mono">\${esc(selEntity.id)}</span>
          </div>
          \${selEntity.aliases.length ? '<div style="font-size:12px;color:var(--ink-muted);margin-bottom:10px;">别名：' + esc(selEntity.aliases.join(' / ')) + '</div>' : ''}
          \${selEntity.eras.map(er => '<p style="font-size:13px;line-height:1.65;margin:0 0 10px;">' + esc(er.content || '') + '</p>').join('')}
          \${selEntity.body ? '<p style="font-size:12.5px;color:var(--ink-secondary);line-height:1.6;margin:0 0 12px;">' + esc(selEntity.body) + '</p>' : ''}
          \${activeChars[selEntity.id] ? \`
            <div style="padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;">
              <div style="margin-bottom:6px;">截至 \${esc(activePoint?.chapterId || '当前')} 位置：<span class="mono">\${esc(entityName(activeChars[selEntity.id].location || '未知'))}</span></div>
              <div>随身持有：\${(activeChars[selEntity.id].possessions || []).length
                ? activeChars[selEntity.id].possessions.map(p => '<span class="badge badge-amber" style="margin:2px 4px 2px 0;">' + esc(entityName(p)) + '</span>').join('')
                : '<span style="color:var(--ink-muted)">无</span>'}</div>
            </div>
          \` : ''}
        </div>
      \`;
    } else if (selPlanned) {
      detailHtml = \`
        <div class="graph-detail">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <strong style="font-size:16px;">\${esc(selPlanned.name)}</strong>
            <span class="badge badge-amber">规划待出场</span>
          </div>
          <div style="font-size:12.5px;color:var(--ink-secondary);margin-bottom:10px;">\${esc(selPlanned.subtitle)}</div>
          <p style="font-size:13px;line-height:1.65;margin:0;"><strong>开局身份：</strong>\${esc(selPlanned.identity || '详见完整人物小传')}</p>
        </div>
      \`;
    }

    const stateRows = Object.entries(activeChars).map(([cid, st]) => \`
      <tr>
        <td><strong>\${esc(entityName(cid))}</strong> <span class="mono" style="color:var(--ink-muted)">\${esc(cid)}</span></td>
        <td>\${st.alive ? '<span class="badge badge-green">活跃</span>' : '<span class="badge badge-red">退场</span>'}</td>
        <td>\${esc(entityName(st.location || '-'))}</td>
        <td>\${(st.possessions || []).map(p => '<span class="badge badge-amber" style="margin-right:4px;">' + esc(entityName(p)) + '</span>').join('') || '<span style="color:var(--ink-muted)">无</span>'}</td>
      </tr>
    \`).join('');

    body = \`
      \${timelineHtml}
      <div class="section-block">
        <div class="section-title">
          <span>关系与道具拓扑图</span>
          <div style="display:flex;gap:6px;">
            <button class="tool-btn \${state.graphMode === 'planned' ? 'active' : ''}" data-graph-mode="planned">全卷核心人物（含待出场）</button>
            <button class="tool-btn \${state.graphMode === 'canon' ? 'active' : ''}" data-graph-mode="canon">仅已出场实体</button>
          </div>
        </div>
        <div class="graph-wrap">
          <div class="graph-box">\${buildRelationshipGraphSvg(snap, { characters: activeChars })}</div>
          \${detailHtml}
        </div>
      </div>

      <div class="section-block">
        <h2 class="section-title">角色状态与持有物（截至 \${esc(activePoint?.chapterId || '最新')}）</h2>
        <table class="data-table">
          <thead><tr><th>角色</th><th>状态</th><th>当前位置</th><th>持有关键物件</th></tr></thead>
          <tbody>\${stateRows || '<tr><td colspan="4" class="empty-state">暂无状态记录</td></tr>'}</tbody>
        </table>
      </div>
    \`;
  } else if (state.castTab === 'epistemic') {
    const rows = activeBeliefs.map(b => \`
      <tr>
        <td><strong>\${esc(entityName(b.holderId))}</strong></td>
        <td class="mono">\${esc(b.propositionId)}\${b.aboutHolderId ? ' · 关于 ' + esc(entityName(b.aboutHolderId)) : ''}</td>
        <td>\${stanceBadge(b.stance)}</td>
        <td>\${b.truthValue ? '<span class="badge badge-green">事实为真</span>' : '<span class="badge badge-neutral">事实为假</span>'}</td>
      </tr>
    \`).join('');
    body = \`
      \${timelineHtml}
      <div class="section-block">
        <table class="data-table">
          <thead><tr><th>角色</th><th>命题 ID</th><th>截至 \${esc(activePoint?.chapterId || '当前')} 认知状态</th><th>世界真相</th></tr></thead>
          <tbody>\${rows || '<tr><td colspan="4" class="empty-state">暂无知识边界记录</td></tr>'}</tbody>
        </table>
      </div>
    \`;
  } else {
    body = '<div class="md-doc">' + renderMarkdown(snap.prewrite.cast) + '</div>';
  }

  return \`
    <div class="page-scroll">
      <div class="page-inner">
        <h1 class="page-heading">人物、关系与世界状态回放</h1>
        <p class="page-sub">支持按章节回放人物位置、持有物与知识边界，并可切换查看规划中即将登场的双女主与对手。</p>
        \${subNav}
        \${body}
      </div>
    </div>
  \`;
}

function renderOutlineView() {
  const snap = state.snapshot;
  const levels = [
    { key: 'prewrite:L0', name: 'L0 核心设定' },
    { key: 'prewrite:L1', name: 'L1 人物与公理' },
    { key: 'prewrite:L2', name: 'L2 弧线与文风' },
    { key: 'prewrite:L3', name: 'L3 分卷地图' },
    { key: 'prewrite:L4', name: 'L4 事件链细纲' },
  ];

  const gateStrip = \`
    <div class="gate-strip">
      \${levels.map(lv => {
        const g = snap.prewrite.gates[lv.key];
        return \`
          <div class="gate-step">
            <div class="gate-step-top">
              <strong style="font-size:13px;">\${lv.name}</strong>
              \${gateBadge(g?.status || 'draft')}
            </div>
            <div class="gate-step-label">\${g?.prewrite?.actor ? '批准人：' + esc(g.prewrite.actor) : '未锁定'}</div>
          </div>
        \`;
      }).join('')}
    </div>
  \`;

  const subNav = \`
    <div class="sub-tabs">
      <button class="sub-tab \${state.outlineTab === 'events' ? 'active' : ''}" data-outline-tab="events">当前卷事件链（\${snap.events.length}）</button>
      <button class="sub-tab \${state.outlineTab === 'parts' ? 'active' : ''}" data-outline-tab="parts">全书分卷地图（\${snap.parts.length}）</button>
      <button class="sub-tab \${state.outlineTab === 'foreshadow' ? 'active' : ''}" data-outline-tab="foreshadow">伏笔账本（\${snap.foreshadows.length}）</button>
      <button class="sub-tab \${state.outlineTab === 'pacing' ? 'active' : ''}" data-outline-tab="pacing">字数与修订走势</button>
    </div>
  \`;

  let body = '';
  if (state.outlineTab === 'events') {
    body = '<div class="events-list">' + snap.events.map(ev => \`
      <div class="row-card">
        <div class="row-card-head">
          <div>
            <span class="mono" style="color:var(--accent);margin-right:8px;">\${esc(ev.id)}</span>
            <span class="row-card-title">\${esc(ev.title)}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            \${ev.suggestedChapters ? '<span class="badge badge-neutral">第 ' + esc(ev.suggestedChapters) + ' 章</span>' : ''}
            \${ev.pacingBeat ? '<span class="badge badge-blue">' + esc(ev.pacingBeat) + '</span>' : ''}
          </div>
        </div>
        <div class="row-card-body">
          \${ev.turn ? '<div><strong>核心转折：</strong>' + esc(ev.turn) + '</div>' : ''}
          \${ev.consequence ? '<div style="margin-top:4px;"><strong>直接后果：</strong>' + esc(ev.consequence) + '</div>' : ''}
          <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
            \${(ev.participants || []).map(p => '<span class="badge badge-neutral">' + esc(entityName(p)) + '</span>').join('')}
          </div>
        </div>
      </div>
    \`).join('') + '</div>';
  } else if (state.outlineTab === 'parts') {
    body = '<div class="parts-list">' + snap.parts.map((pt, i) => {
      const done = i === 0 ? snap.stats.chapterCount : 0;
      const pct = pt.minChapters ? Math.min(100, Math.round((done / pt.minChapters) * 100)) : 0;
      return \`
        <div class="row-card">
          <div class="row-card-head">
            <div>
              <span class="mono" style="color:var(--ink-muted);margin-right:8px;">\${esc(pt.id)}</span>
              <span class="row-card-title">\${esc(pt.title)}</span>
            </div>
            \${pt.minChapters ? '<span class="badge badge-neutral">' + done + ' / ' + pt.minChapters + '–' + pt.maxChapters + ' 章</span>' : ''}
          </div>
          <div class="row-card-body">
            \${pt.arcGoal ? '<div><strong>阶段目标：</strong>' + esc(pt.arcGoal) + '</div>' : ''}
            \${pt.climax ? '<div style="margin-top:4px;"><strong>卷末高潮：</strong>' + esc(pt.climax) + '</div>' : ''}
            \${pt.minChapters ? '<div class="budget-bar-track"><div class="budget-bar-fill" style="width:' + pct + '%"></div></div>' : ''}
          </div>
        </div>
      \`;
    }).join('') + '</div>';
  } else if (state.outlineTab === 'foreshadow') {
    body = '<div class="foreshadow-list">' + (snap.foreshadows.length ? snap.foreshadows.map(fs => {
      const badge = fs.status === 'paid_off'
        ? '<span class="badge badge-green">已回收</span>'
        : fs.status === 'advanced'
          ? '<span class="badge badge-blue">推进中</span>'
          : '<span class="badge badge-amber">已埋设</span>';
      return \`
        <div class="row-card">
          <div class="row-card-head">
            <div>
              <span class="mono" style="color:var(--accent);margin-right:8px;">\${esc(fs.id)}</span>
              <span class="row-card-title">\${esc(fs.description.slice(0, 60))}</span>
            </div>
            \${badge}
          </div>
          <div class="row-card-body">
            \${fs.events.map(ev => \`
              <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">
                <div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;">
                  <span class="badge badge-neutral mono">\${esc(ev.chapterId || '')}</span>
                  <strong style="font-size:12.5px;">\${esc(ev.op)}</strong>
                </div>
                <div>\${esc(ev.description || '')}</div>
                \${ev.evidenceQuote ? '<div class="quote-box">“' + esc(ev.evidenceQuote) + '”</div>' : ''}
              </div>
            \`).join('')}
          </div>
        </div>
      \`;
    }).join('') : '<div class="empty-state">暂无伏笔记录</div>') + '</div>';
  } else {
    const maxW = Math.max(4500, ...snap.chapters.map(c => c.wordCount));
    body = \`
      <div class="row-card">
        <div class="row-card-head">
          <span class="row-card-title">各章字数与双 Critic 审修轮次</span>
          <span style="font-size:12px;color:var(--ink-muted)">目标区间：2500–3500 字（与 novel lint 口径一致）</span>
        </div>
        <div class="word-bars" style="margin-top:14px;">
          \${snap.chapters.map(c => {
            const pct = Math.min(100, Math.round((c.wordCount / maxW) * 100));
            return \`
              <div class="word-bar-row">
                <button class="tool-btn" data-jump-ch="\${esc(c.id)}" style="justify-content:flex-start;border:0;padding:2px 4px;font-weight:500;">\${esc(c.id)} · \${esc(c.title.slice(0, 10))}</button>
                <div class="word-bar-track"><div class="word-bar-fill" style="width:\${pct}%"></div></div>
                <div style="text-align:right;font-variant-numeric:tabular-nums;">
                  <strong>\${c.wordCount.toLocaleString('zh-CN')}</strong> 字
                  <span style="color:var(--ink-muted);margin-left:4px;">\${c.submitCount || 1}轮</span>
                </div>
              </div>
            \`;
          }).join('')}
        </div>
      </div>
    \`;
  }

  return \`
    <div class="page-scroll">
      <div class="page-inner">
        <h1 class="page-heading">大纲、事件链与伏笔账本</h1>
        <p class="page-sub">全书目标 \${snap.book.targetChapters || '-'} 章，共 \${snap.parts.length} 卷，当前已提交 \${snap.stats.chapterCount} 章。</p>
        \${gateStrip}
        \${subNav}
        \${body}
      </div>
    </div>
  \`;
}

function renderRulesView() {
  const snap = state.snapshot;
  const ax = snap.rules.axioms;
  const sg = snap.rules.styleGuide;
  const axPct = Math.min(100, Math.round((ax.chars / ax.limit) * 100));
  const sgPct = Math.min(100, Math.round((sg.chars / sg.limit) * 100));

  const tabs = [
    { id: 'premise', label: '核心立意（premise.md）', content: snap.prewrite.premise },
    { id: 'arc', label: '宏观弧线（arc.md）', content: snap.prewrite.arc },
    { id: 'axioms', label: '世界公理（core.md）', content: ax.content },
    { id: 'style', label: '文风红线（style_guide.md）', content: sg.content },
  ];
  const cur = tabs.find(t => t.id === state.rulesTab) || tabs[0];

  return \`
    <div class="page-scroll">
      <div class="page-inner">
        <h1 class="page-heading">设定基石与常驻预算</h1>
        <p class="page-sub">世界公理与文风红线会随每一章的 Context Pack 常驻注入，严格受字符预算约束。</p>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:24px;max-width:860px;">
          <div class="row-card">
            <div class="row-card-head">
              <span style="font-weight:600;">世界公理常驻预算</span>
              <span class="mono">\${ax.chars} / \${ax.limit} 字（\${axPct}%）</span>
            </div>
            <div class="budget-bar-track"><div class="budget-bar-fill \${axPct > 95 ? 'over' : axPct > 80 ? 'warn' : ''}" style="width:\${axPct}%"></div></div>
          </div>
          <div class="row-card">
            <div class="row-card-head">
              <span style="font-weight:600;">文风指南常驻预算</span>
              <span class="mono">\${sg.chars} / \${sg.limit} 字（\${sgPct}%）</span>
            </div>
            <div class="budget-bar-track"><div class="budget-bar-fill \${sgPct > 95 ? 'over' : sgPct > 80 ? 'warn' : ''}" style="width:\${sgPct}%"></div></div>
          </div>
        </div>

        <div class="sub-tabs">
          \${tabs.map(t => '<button class="sub-tab ' + (t.id === cur.id ? 'active' : '') + '" data-rules-tab="' + t.id + '">' + t.label + '</button>').join('')}
        </div>

        <div class="md-doc">\${renderMarkdown(cur.content)}</div>
      </div>
    </div>
  \`;
}

function renderHealthView() {
  const snap = state.snapshot;
  const h = snap.health;
  const openNotes = (snap.notes || []).filter(n => n.status === 'open');
  const audit = snap.audit || [];

  return \`
    <div class="page-scroll">
      <div class="page-inner">
        <h1 class="page-heading">工作区健康、批注汇总与审计流水</h1>
        <p class="page-sub">实时映射 novel status 健康指标与 .novel/audit.jsonl 完整操作日志（Profile：\${esc(h.profile)}）。</p>

        <div class="health-strip">
          <div class="gate-step">
            <div class="gate-step-label">人工改脏文件（Dirty）</div>
            <div class="health-num" style="color:\${h.dirty.length ? 'var(--accent)' : 'var(--green)'}">\${h.dirty.length}</div>
          </div>
          <div class="gate-step">
            <div class="gate-step-label">下游过期章节（Stale）</div>
            <div class="health-num" style="color:\${h.stale.length ? 'var(--amber)' : 'var(--green)'}">\${h.stale.length}</div>
          </div>
          <div class="gate-step">
            <div class="gate-step-label">未排期伏笔</div>
            <div class="health-num" style="color:\${h.unscheduledForeshadow.length ? 'var(--amber)' : 'var(--green)'}">\${h.unscheduledForeshadow.length}</div>
          </div>
          <div class="gate-step">
            <div class="gate-step-label">待处理总编批注</div>
            <div class="health-num" style="color:\${openNotes.length ? 'var(--accent)' : 'var(--green)'}">\${openNotes.length}</div>
          </div>
        </div>

        <div class="section-block">
          <h2 class="section-title">待处理总编批注（\${openNotes.length}）</h2>
          \${openNotes.length ? \`
            <table class="data-table">
              <thead><tr><th>章节</th><th>摘录与意见</th><th>时间</th><th>操作</th></tr></thead>
              <tbody>
                \${openNotes.map(n => \`
                  <tr>
                    <td><button class="tool-btn mono" data-jump-ch="\${esc(n.chapterId)}">\${esc(n.chapterId)}</button></td>
                    <td>
                      \${n.quote ? '<div style="font-family:var(--serif);font-size:12px;color:var(--ink-secondary);margin-bottom:4px;">“' + esc(n.quote) + '”</div>' : ''}
                      <div>\${esc(n.note)}</div>
                    </td>
                    <td class="mono" style="color:var(--ink-muted);white-space:nowrap;">\${esc(fmtTime(n.createdAt))}</td>
                    <td><button class="tool-btn" data-toggle-note="\${esc(n.id)}" data-next-status="resolved">标为已处理</button></td>
                  </tr>
                \`).join('')}
              </tbody>
            </table>
          \` : '<div class="row-card"><span style="color:var(--ink-muted)">当前无待处理批注。可在「正文阅读」页选中任意段落添加批注。</span></div>'}
        </div>

        <div class="section-block">
          <h2 class="section-title">全链路审计流水（最近 \${audit.length} 条）</h2>
          <table class="data-table">
            <thead><tr><th>时间</th><th>执行者</th><th>动作</th><th>目标</th><th>摘要</th></tr></thead>
            <tbody>
              \${audit.map(a => \`
                <tr>
                  <td class="mono" style="color:var(--ink-muted);white-space:nowrap;">\${esc(fmtTime(a.timestamp))}</td>
                  <td><span class="badge badge-neutral">\${esc(a.actor)}</span></td>
                  <td class="mono">\${esc(a.action)}</td>
                  <td class="mono">\${esc(a.target)}</td>
                  <td style="color:var(--ink-secondary)">\${esc(a.summary || '-')}</td>
                </tr>
              \`).join('') || '<tr><td colspan="5" class="empty-state">暂无审计记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  \`;
}

function render() {
  if (!state.snapshot) return;
  updateChrome();
  const stage = document.getElementById('mainStage');
  if (state.view === 'read') stage.innerHTML = renderReadView();
  else if (state.view === 'cast') stage.innerHTML = renderCastView();
  else if (state.view === 'outline') stage.innerHTML = renderOutlineView();
  else if (state.view === 'rules') stage.innerHTML = renderRulesView();
  else stage.innerHTML = renderHealthView();
  bindEvents();
}

async function showRevision(panel, chapterId) {
  try {
    const res = await fetch('/api/revisions?chapterId=' + encodeURIComponent(chapterId));
    const rev = await res.json();
    if (!res.ok) throw new Error(rev.error);
    if (!rev || !panel.isConnected) return;
    const { permissionId, candidateHash, baselineHash } = rev;
    const changes = rev.valid ? rev.changes.map(change =>
      '<small>UTF-8 字节 [' + change.start + ', ' + change.end + ')</small>' +
      '<pre class="old">− ' + esc(change.before) + '</pre><pre class="new">+ ' + esc(change.after) + '</pre>'
    ).join('') : '';
    panel.innerHTML = '<strong>局部修订 · ' +
      (rev.valid ? (changes ? '范围校验通过，尚未提交' : '等待候选稿') : '校验失败，请核对正文和授权范围') +
      '</strong>' + changes + '<details><summary>对照完整原文与候选稿</summary>' +
      '<pre class="old">' + esc(rev.baseline) + '</pre><pre class="new">' + esc(rev.candidate) +
      '</pre></details><p>保留候选后，仍需由协调者暂存、审稿、批准并提交。正式正文不变。</p>' +
      '<button type="button" class="tool-btn">拒绝并清除候选</button>';
    panel.querySelector('button').onclick = async () => {
      if (!confirm('拒绝此修订将清除候选稿和暂存内容，并可能撤销已有批准。确认继续？')) return;
      try {
        const result = await fetch('/api/revisions/reject', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' },
          body: JSON.stringify({ chapterId, permissionId, baselineHash, candidateHash }),
        });
        if (!result.ok) throw new Error((await result.json()).error);
        await loadSnapshot();
      } catch (err) { alert(err.message); }
    };
  } catch (err) { panel.textContent = '无法读取修订：' + err.message; }
}

function bindEvents() {
  const stage = document.getElementById('mainStage');
  const panel = stage.querySelector('#revision');
  if (panel) showRevision(panel, state.chapterId);
  stage.querySelectorAll('[data-ch]').forEach(el => {
    el.addEventListener('click', () => {
      state.chapterId = el.dataset.ch;
      state.selectedQuote = '';
      render();
      const sc = document.getElementById('proseScroll');
      if (sc) sc.scrollTop = 0;
    });
  });
  stage.querySelectorAll('[data-jump-ch]').forEach(el => {
    el.addEventListener('click', () => {
      state.chapterId = el.dataset.jumpCh;
      state.view = 'read';
      render();
    });
  });
  const filter = document.getElementById('chFilterInput');
  if (filter) {
    filter.addEventListener('input', (e) => {
      state.chapterFilter = e.target.value;
      render();
      const inp = document.getElementById('chFilterInput');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
  }
  stage.querySelectorAll('[data-font]').forEach(el => {
    el.addEventListener('click', () => { state.fontSize = Number(el.dataset.font); render(); });
  });
  const indentBtn = document.getElementById('indentBtn');
  if (indentBtn) indentBtn.addEventListener('click', () => { state.indented = !state.indented; render(); });
  const inspBtn = document.getElementById('inspToggleBtn');
  if (inspBtn) inspBtn.addEventListener('click', () => { state.inspectorOpen = !state.inspectorOpen; render(); });

  // Text selection capture for editorial annotations
  const proseBody = document.getElementById('proseBody');
  if (proseBody) {
    proseBody.addEventListener('mouseup', () => {
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const ch = state.snapshot.chapters.find(c => c.id === state.chapterId);
      const captured = proseBody.contains(range.commonAncestorContainer) && selectedSource(ch, range);
      if (captured) {
        state.selectedQuote = captured.quote;
        state.selection = captured.selection;
        state.selectionChapter = ch.id;
        if (!state.inspectorOpen) state.inspectorOpen = true;
        render();
        const input = document.getElementById('noteInput');
        if (input) input.focus();
      } else {
        state.selectedQuote = '';
        state.selection = null;
        render();
        alert('请选择正文中不超过 300 个字符的完整片段。');
      }
    });
  }
  const clearQuoteBtn = document.getElementById('clearQuoteBtn');
  if (clearQuoteBtn) clearQuoteBtn.addEventListener('click', () => { state.selectedQuote = ''; render(); });

  const addNoteBtn = document.getElementById('addNoteBtn');
  if (addNoteBtn) {
    addNoteBtn.addEventListener('click', async () => {
      const input = document.getElementById('noteInput');
      const note = input?.value.trim() || '';
      if (!note) return;
      addNoteBtn.disabled = true;
      try {
        const authorize = !!document.getElementById('grantQuote')?.checked;
        const result = await fetch('/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' },
          body: JSON.stringify({ chapterId: state.chapterId, quote: state.selectedQuote, note, authorize,
            selection: authorize ? state.selection : undefined }),
        });
        if (!result.ok) throw new Error((await result.json()).error);
        state.selectedQuote = '';
        await loadSnapshot();
      } catch (err) {
        alert(err.message);
      } finally {
        addNoteBtn.disabled = false;
      }
    });
  }

  stage.querySelectorAll('[data-toggle-note], [data-del-note]').forEach(el => {
    el.addEventListener('click', async () => {
      const { toggleNote, delNote, nextStatus } = el.dataset;
      try {
        const result = await fetch('/api/notes/' + encodeURIComponent(toggleNote || delNote), toggleNote ? {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        } : { method: 'DELETE' });
        if (!result.ok) throw new Error((await result.json()).error);
        await loadSnapshot();
      } catch (err) { alert(err.message); }
    });
  });

  stage.querySelectorAll('[data-entity]').forEach(el => {
    el.addEventListener('click', () => { state.selectedEntityId = el.dataset.entity; render(); });
  });
  stage.querySelectorAll('[data-graph-mode]').forEach(el => {
    el.addEventListener('click', () => { state.graphMode = el.dataset.graphMode; render(); });
  });
  const slider = document.getElementById('timelineSlider');
  if (slider) {
    slider.addEventListener('input', (e) => { state.timelineIdx = Number(e.target.value); render(); });
  }

  stage.querySelectorAll('[data-cast-tab]').forEach(el => {
    el.addEventListener('click', () => { state.castTab = el.dataset.castTab; render(); });
  });
  stage.querySelectorAll('[data-outline-tab]').forEach(el => {
    el.addEventListener('click', () => { state.outlineTab = el.dataset.outlineTab; render(); });
  });
  stage.querySelectorAll('[data-rules-tab]').forEach(el => {
    el.addEventListener('click', () => { state.rulesTab = el.dataset.rulesTab; render(); });
  });
}

document.querySelectorAll('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => { state.view = btn.dataset.view; render(); });
});

document.getElementById('themeBtn').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('novel-studio-theme', state.theme);
  if (state.theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  updateChrome();
});

async function loadSnapshot() {
  const res = await fetch('/api/snapshot');
  if (!res.ok) throw new Error('Snapshot failed');
  state.snapshot = await res.json();
  render();
}

function connectSse() {
  const dot = document.getElementById('liveDot');
  const lbl = document.getElementById('liveLabel');
  const es = new EventSource('/api/events');
  es.addEventListener('connected', () => {
    dot.classList.remove('offline');
    lbl.textContent = '实时同步中';
  });
  es.addEventListener('update', () => {
    loadSnapshot().catch(() => {});
  });
  es.onerror = () => {
    dot.classList.add('offline');
    lbl.textContent = '连接重连中…';
  };
}

loadSnapshot().then(connectSse).catch(err => {
  document.getElementById('mainStage').innerHTML = '<div class="empty-state">加载失败：' + esc(err.message) + '</div>';
});
</script>
</body>
</html>`;
}
