/* ==========================================================================
   Qwen4 Strata Studio v3.0 — Pi RPC Frontend Controller
   ========================================================================== */

const AGENT_MODES = {
  studio: {
    id: "studio",
    label: "Studio",
    thinking: "high",
    directive: "",
  },
  builder: {
    id: "builder",
    label: "Builder",
    thinking: "high",
    directive: "[Mode: Builder — implement clean workspace edits directly and verify with real tests/commands]",
  },
  research: {
    id: "research",
    label: "Research",
    thinking: "high",
    directive: "[Mode: Research — synthesize verified web_search, web_fetch, and fetch_github findings with real cited URLs]",
  },
  designer: {
    id: "designer",
    label: "Designer",
    thinking: "high",
    directive: "[Mode: Designer — craft refined interactive HTML/SVG/Mermaid artifacts via render_artifact with responsive layout]",
  },
  deep: {
    id: "deep",
    label: "Deep",
    thinking: "xhigh",
    directive: "[Mode: Deep — apply thorough multi-step reasoning and verify every edge case before answering]",
  },
  fast: {
    id: "fast",
    label: "Fast",
    thinking: "off",
    directive: "[Mode: Fast — give concise, direct answers without unnecessary tool calls or preamble]",
  },
};

const STARTER_PROMPTS = {
  canvas:
    "Use render_artifact (or write a fenced ```html block) to build a tactile Dieter Rams Braun-inspired analog synthesizer & precision timer with rotary dial, start/pause, and Web Audio tick/chime.",
  research:
    "Use web_search and web_fetch to research the latest Qwen3/Qwen4 Mixture-of-Experts architecture highlights and summarize the key design points in a concise structured table with real source URLs.",
  python:
    "Use run_python to generate a clean SVG or PNG visualization comparing exponential vs logistic growth curves, save it in the workspace, and summarize the computed milestones.",
  vision:
    "Inspect the attached image or code file in detail, identify any visual, structural, or logic issues, and suggest concrete improvements.",
};

const TEXT_ATTACHMENT_EXTS = new Set([
  ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".csv", ".md",
  ".txt", ".html", ".htm", ".css", ".svg", ".yml", ".yaml", ".toml", ".sql",
  ".sh", ".ps1", ".xml", ".env", ".ini", ".log",
]);

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------
const appState = {
  piReady: false,
  piStatus: "starting",
  cwd: "",
  defaultWorkspaceDir: "",
  studioRoot: "",
  isStreaming: false,
  thinkingLevel: "high",
  activeModel: null,
  availableModels: [],
  profiles: [],
  activeProfileId: null,
  selectedContextTier: null,
  activeMaxContext: 262144,
  usedTokens: 0,
  activeSessionFile: null,
  contextPercent: 0,
  strataOnline: false,
  strataUrl: "http://127.0.0.1:8095",
  gpu: null,
  system: null,
  telemetry: {
    tokensPerSec: 0,
    estimated: true,
    outputTokens: 0,
    speedHistory: [],
  },
  agentSettings: {
    autoCompaction: true,
    autoRetry: true,
    agentMode: "studio",
  },
  taskPlan: null,
  taskPlanCollapsed: false,
  paletteItems: [],
  paletteActiveIdx: 0,

  // Sidebar & Capabilities
  sidebarCollapsed: false,
  sidebarTab: "chats", // "chats" | "files" | "skills"
  sessions: [],
  sessionFilter: "",
  workspaceTree: [],
  expandedDirs: new Set(),
  capabilities: {
    skills: [],
    tools: [],
    slashCommands: [
      { command: "/compact", description: "Compact conversation context window", kind: "studio" },
      { command: "/new", description: "Start a new Pi session", kind: "studio" },
      { command: "/export", description: "Export current session to Markdown", kind: "studio" },
    ],
  },

  // Slash Autocomplete State
  slashMatches: [],
  slashActiveIdx: 0,
  slashOpen: false,

  // Conversation entries
  turns: [],
  activeTurnId: null,
  toolMap: new Map(),

  // Composer Attachments
  imageAttachments: [], // { id, name, mimeType, data, dataUrl }
  fileAttachments: [],  // { id, name, size, content }

  // Artifacts & Sandbox Console
  artifacts: [], // { id, key, title, kind: "html"|"svg"|"mermaid"|"image", code?, fileUrl?, filePath? }
  activeArtifactId: null,
  artifactOpen: false,
  artifactTab: "preview", // "preview" | "source"
  htmlViewport: "desktop", // "desktop" | "tablet" | "phone"
  svgZoom: 1,
  svgBg: "grid", // "grid" | "dark" | "light"
  consoleLogs: new Map(), // artifactId -> [{ level, message, timestamp }]
  consoleExpanded: false,

  // Files Modal Browser
  filesDir: "",
  filesParentDir: null,
  selectedFile: null,
};

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------
const el = {
  sidebarToggleBtn: document.getElementById("sidebar-toggle-btn"),
  studioSidebar: document.getElementById("studio-sidebar"),
  sidebarTabs: document.querySelectorAll("[data-sidebar-tab]"),
  sidebarTabChats: document.getElementById("sidebar-tab-chats"),
  sidebarTabFiles: document.getElementById("sidebar-tab-files"),
  sidebarTabSkills: document.getElementById("sidebar-tab-skills"),

  sessionSearchInput: document.getElementById("session-search-input"),
  sidebarNewChatBtn: document.getElementById("sidebar-new-chat-btn"),
  sessionsList: document.getElementById("sessions-list"),

  sidebarWorkdirLabel: document.getElementById("sidebar-workdir-label"),
  workdirBtn: document.getElementById("workdir-btn"),
  treeRefreshBtn: document.getElementById("tree-refresh-btn"),
  workspaceTree: document.getElementById("workspace-tree"),

  skillsCountLabel: document.getElementById("skills-count-label"),
  skillsList: document.getElementById("skills-list"),
  toolsCountLabel: document.getElementById("tools-count-label"),
  toolsList: document.getElementById("tools-list"),

  profilePickerAnchor: document.getElementById("profile-picker-anchor"),
  profilePickerBtn: document.getElementById("profile-picker-btn"),
  profilePickerLabel: document.getElementById("profile-picker-label"),
  profilePopover: document.getElementById("profile-popover"),
  profileContextBar: document.getElementById("profile-context-bar"),
  profilePopoverList: document.getElementById("profile-popover-list"),

  thinkingControl: document.getElementById("thinking-control"),

  telemetryAnchor: document.getElementById("telemetry-anchor"),
  telemetryPill: document.getElementById("telemetry-pill"),
  strataDot: document.getElementById("strata-dot"),
  telemetrySummary: document.getElementById("telemetry-summary"),
  telemetryPopover: document.getElementById("telemetry-popover"),
  telemetryStrataBadge: document.getElementById("telemetry-strata-badge"),
  telVram: document.getElementById("tel-vram"),
  telGpuMeta: document.getElementById("tel-gpu-meta"),
  telRam: document.getElementById("tel-ram"),
  telSpeed: document.getElementById("tel-speed"),
  telCtx: document.getElementById("tel-ctx"),
  telModel: document.getElementById("tel-model"),
  telCtxTier: document.getElementById("tel-ctx-tier"),
  telAutocompact: document.getElementById("tel-autocompact"),
  telSparklineMeta: document.getElementById("tel-sparkline-meta"),
  telSparkline: document.getElementById("tel-sparkline"),
  vramFill: document.getElementById("vram-fill"),
  telEndpoint: document.getElementById("tel-endpoint"),

  agentControlsAnchor: document.getElementById("agent-controls-anchor"),
  agentControlsBtn: document.getElementById("agent-controls-btn"),
  agentModeBadge: document.getElementById("agent-mode-badge"),
  agentControlsPopover: document.getElementById("agent-controls-popover"),
  agentControlsStatus: document.getElementById("agent-controls-status"),
  agentModeGrid: document.getElementById("agent-mode-grid"),
  toggleAutoCompaction: document.getElementById("toggle-auto-compaction"),
  toggleAutoRetry: document.getElementById("toggle-auto-retry"),
  ctxMeterNumbers: document.getElementById("ctx-meter-numbers"),
  ctxMeterFill: document.getElementById("ctx-meter-fill"),
  popoverCompactBtn: document.getElementById("popover-compact-btn"),

  taskPlanBar: document.getElementById("task-plan-bar"),
  taskPlanGoal: document.getElementById("task-plan-goal"),
  taskPlanProgress: document.getElementById("task-plan-progress"),
  taskPlanToggleBtn: document.getElementById("task-plan-toggle-btn"),
  taskPlanFill: document.getElementById("task-plan-fill"),
  taskPlanSteps: document.getElementById("task-plan-steps"),

  compactBtn: document.getElementById("compact-btn"),
  exportBtn: document.getElementById("export-btn"),
  artifactsToggleBtn: document.getElementById("artifacts-toggle-btn"),
  artifactsCount: document.getElementById("artifacts-count"),
  newSessionBtn: document.getElementById("new-session-btn"),
  themeToggleBtn: document.getElementById("theme-toggle-btn"),
  themeIconSun: document.getElementById("theme-icon-sun"),
  themeIconMoon: document.getElementById("theme-icon-moon"),

  statusBanner: document.getElementById("status-banner"),
  statusBannerText: document.getElementById("status-banner-text"),
  statusBannerClose: document.getElementById("status-banner-close"),

  chatPane: document.getElementById("chat-pane"),
  chatScroll: document.getElementById("chat-scroll"),
  scrollBottomBtn: document.getElementById("scroll-bottom-btn"),
  welcomeView: document.getElementById("welcome-view"),
  messagesList: document.getElementById("messages-list"),

  composerWrap: document.getElementById("composer-wrap"),
  dropOverlay: document.getElementById("drop-overlay"),
  slashPopover: document.getElementById("slash-popover"),
  attachmentsStrip: document.getElementById("attachments-strip"),
  promptInput: document.getElementById("prompt-input"),
  fileAttachInput: document.getElementById("file-attach-input"),
  attachBtn: document.getElementById("attach-btn"),
  piConnLabel: document.getElementById("pi-conn-label"),
  abortBtn: document.getElementById("abort-btn"),
  sendBtn: document.getElementById("send-btn"),

  splitResizer: document.getElementById("split-resizer"),
  artifactPane: document.getElementById("artifact-pane"),
  artifactSelect: document.getElementById("artifact-select"),
  artifactTabGroup: document.getElementById("artifact-tab-group"),
  viewportControls: document.getElementById("viewport-controls"),
  svgControls: document.getElementById("svg-controls"),
  svgZoomOut: document.getElementById("svg-zoom-out"),
  svgZoomIn: document.getElementById("svg-zoom-in"),
  svgZoomLabel: document.getElementById("svg-zoom-label"),
  svgBgToggle: document.getElementById("svg-bg-toggle"),
  artifactReloadBtn: document.getElementById("artifact-reload-btn"),
  artifactCopyBtn: document.getElementById("artifact-copy-btn"),
  artifactDownloadBtn: document.getElementById("artifact-download-btn"),
  artifactOpenBtn: document.getElementById("artifact-open-btn"),
  artifactCloseBtn: document.getElementById("artifact-close-btn"),
  artifactPreviewStage: document.getElementById("artifact-preview-stage"),
  iframeStageWrap: document.getElementById("iframe-stage-wrap"),
  artifactIframe: document.getElementById("artifact-iframe"),
  artifactSvgStage: document.getElementById("artifact-svg-stage"),
  artifactSvgInner: document.getElementById("artifact-svg-inner"),
  artifactImageStage: document.getElementById("artifact-image-stage"),
  artifactImageEl: document.getElementById("artifact-image-el"),
  artifactSourceStage: document.getElementById("artifact-source-stage"),
  artifactSourceCode: document.getElementById("artifact-source-code"),

  artifactConsole: document.getElementById("artifact-console"),
  consoleToggleBtn: document.getElementById("console-toggle-btn"),
  consoleLogCount: document.getElementById("console-log-count"),
  consoleErrCount: document.getElementById("console-err-count"),
  consoleFixBtn: document.getElementById("console-fix-btn"),
  consoleClearBtn: document.getElementById("console-clear-btn"),
  consoleLogsBody: document.getElementById("console-logs-body"),

  workdirModal: document.getElementById("workdir-modal"),
  workdirInput: document.getElementById("workdir-input"),
  workdirPresets: document.getElementById("workdir-presets"),
  workdirError: document.getElementById("workdir-error"),
  workdirApplyBtn: document.getElementById("workdir-apply-btn"),

  filesModal: document.getElementById("files-modal"),
  filesBreadcrumb: document.getElementById("files-breadcrumb"),
  filesUpBtn: document.getElementById("files-up-btn"),
  filesRefreshBtn: document.getElementById("files-refresh-btn"),
  filesList: document.getElementById("files-list"),
  fileViewerName: document.getElementById("file-viewer-name"),
  fileViewerContent: document.getElementById("file-viewer-content"),
  fileInsertRefBtn: document.getElementById("file-insert-ref-btn"),
  filePreviewArtifactBtn: document.getElementById("file-preview-artifact-btn"),

  renameModal: document.getElementById("rename-modal"),
  renameInput: document.getElementById("rename-input"),
  renameApplyBtn: document.getElementById("rename-apply-btn"),

  lightboxModal: document.getElementById("lightbox-modal"),
  lightboxImg: document.getElementById("lightbox-img"),

  cmdPaletteTrigger: document.getElementById("cmd-palette-trigger"),
  shortcutsTrigger: document.getElementById("shortcuts-trigger"),
  cmdPaletteModal: document.getElementById("cmd-palette-modal"),
  cmdPaletteInput: document.getElementById("cmd-palette-input"),
  cmdPaletteList: document.getElementById("cmd-palette-list"),
  cmdPaletteCount: document.getElementById("cmd-palette-count"),
  shortcutsModal: document.getElementById("shortcuts-modal"),
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function uid(prefix = "id") {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showBanner(text, durationMs = 5000) {
  el.statusBannerText.textContent = text;
  el.statusBanner.classList.remove("hidden");
  if (durationMs > 0) {
    clearTimeout(showBanner._timer);
    showBanner._timer = setTimeout(() => {
      el.statusBanner.classList.add("hidden");
    }, durationMs);
  }
}

function hideBanner() {
  el.statusBanner.classList.add("hidden");
}

function shortPathLabel(p) {
  if (!p) return "workspace";
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function toRelativeWorkspacePath(fullPath) {
  if (!fullPath || !appState.cwd) return fullPath;
  const normFull = fullPath.replace(/\\/g, "/");
  const normCwd = appState.cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normFull.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return normFull.slice(normCwd.length + 1);
  }
  return fullPath;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(ms) {
  if (!ms) return "";
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString();
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok && !data.error) {
    data.error = `HTTP ${res.status}`;
  }
  return data;
}

// ---------------------------------------------------------------------------
// Theme Management
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("strata-webui-theme", theme);
  if (theme === "light") {
    el.themeIconSun.classList.add("hidden");
    el.themeIconMoon.classList.remove("hidden");
  } else {
    el.themeIconSun.classList.remove("hidden");
    el.themeIconMoon.classList.add("hidden");
  }
}

function initTheme() {
  const saved = localStorage.getItem("strata-webui-theme") || "dark";
  applyTheme(saved === "light" ? "light" : "dark");
}

// ---------------------------------------------------------------------------
// Left Studio Sidebar (Chats | Files | Skills)
// ---------------------------------------------------------------------------
function setSidebarCollapsed(collapsed) {
  appState.sidebarCollapsed = Boolean(collapsed);
  el.studioSidebar.classList.toggle("collapsed", appState.sidebarCollapsed);
  el.sidebarToggleBtn.classList.toggle("active", !appState.sidebarCollapsed);
  localStorage.setItem("strata-sidebar-collapsed", appState.sidebarCollapsed ? "1" : "0");
}

function initSidebar() {
  const saved = localStorage.getItem("strata-sidebar-collapsed");
  const defaultCollapsed = window.innerWidth <= 900 ? true : saved === "1";
  setSidebarCollapsed(defaultCollapsed);
}

function switchSidebarTab(tab) {
  appState.sidebarTab = tab;
  for (const btn of el.sidebarTabs) {
    const active = btn.dataset.sidebarTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  el.sidebarTabChats.classList.toggle("hidden", tab !== "chats");
  el.sidebarTabFiles.classList.toggle("hidden", tab !== "files");
  el.sidebarTabSkills.classList.toggle("hidden", tab !== "skills");

  if (tab === "chats") loadSessions();
  else if (tab === "files") loadWorkspaceTree();
  else if (tab === "skills") loadCapabilities();
}

async function loadSessions() {
  const data = await apiJson("/api/sessions").catch(() => null);
  if (!data?.ok) return;
  appState.sessions = Array.isArray(data.sessions) ? data.sessions : [];
  if (data.activeSessionFile) appState.activeSessionFile = data.activeSessionFile;
  renderSessionsList();
}

function renderSessionsList() {
  const q = appState.sessionFilter.trim().toLowerCase();
  const filtered = q
    ? appState.sessions.filter(
        (s) =>
          (s.name || "").toLowerCase().includes(q) ||
          (s.firstPrompt || "").toLowerCase().includes(q) ||
          (s.file || "").toLowerCase().includes(q),
      )
    : appState.sessions;

  if (filtered.length === 0) {
    el.sessionsList.innerHTML = `<div class="muted-sm" style="padding:10px 6px;">${q ? "No matching sessions." : "No saved sessions yet."}</div>`;
    return;
  }

  el.sessionsList.innerHTML = filtered
    .map((s) => {
      const isActive =
        appState.activeSessionFile &&
        s.path.toLowerCase() === appState.activeSessionFile.toLowerCase();
      return `
        <div class="session-item ${isActive ? "active" : ""}" data-session-path="${escapeHtml(s.path)}" data-session-file="${escapeHtml(s.file)}" title="${escapeHtml(s.firstPrompt || s.name)}">
          <div class="session-item-main">
            <div class="session-item-title">${escapeHtml(s.name || "Untitled session")}</div>
            <div class="session-item-meta mono">
              <span>${s.messageCount || 0} msgs</span>
              <span>·</span>
              <span>${escapeHtml(formatRelativeTime(s.mtimeMs))}</span>
            </div>
          </div>
          <div class="session-item-actions">
            ${isActive ? `<button type="button" class="mini-action-btn js-rename-session" title="Rename session">✎</button>` : ""}
            <button type="button" class="mini-action-btn danger js-delete-session" data-file="${escapeHtml(s.file)}" title="Delete session">&times;</button>
          </div>
        </div>
      `;
    })
    .join("");
}

async function switchToSession(sessionFile) {
  const res = await apiJson("/api/sessions/switch", {
    method: "POST",
    body: JSON.stringify({ sessionFile }),
  });
  if (!res.ok) {
    showBanner(res.error || "Failed to switch session", 5000);
    return;
  }
  appState.activeSessionFile = res.sessionFile;
  if (res.state) {
    appState.activeModel = res.state.model || appState.activeModel;
    updateThinkingButtons(res.state.thinkingLevel || "high");
    setStreamingState(Boolean(res.state.isStreaming));
  }
  if (res.stats?.contextUsage) {
    if (typeof res.activeMaxContext === "number" && res.activeMaxContext > 0) {
      appState.activeMaxContext = res.activeMaxContext;
    }
    updateContextPercent(res.stats.contextUsage.percent, res.stats.contextUsage.tokens);
  } else {
    updateContextPercent(0, 0);
  }
  appState.taskPlan = null;
  renderTaskPlanBar();
  hydrateTurnsFromMessages(res.messages || []);
  renderSessionsList();
  showBanner("Loaded saved session.", 2500);
}

async function deleteSession(fileName) {
  const res = await apiJson(`/api/sessions?file=${encodeURIComponent(fileName)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    showBanner(res.error || "Failed to delete session", 4500);
    return;
  }
  await loadSessions();
}

async function loadWorkspaceTree() {
  const data = await apiJson("/api/workspace-tree").catch(() => null);
  if (!data?.ok) return;
  appState.workspaceTree = Array.isArray(data.tree) ? data.tree : [];
  renderWorkspaceTree();
}

function renderTreeNodesHtml(nodes, depth = 0) {
  return nodes
    .map((node) => {
      const indent = depth * 12;
      if (node.isDirectory) {
        const expanded = appState.expandedDirs.has(node.path);
        const childrenHtml = expanded && Array.isArray(node.children)
          ? renderTreeNodesHtml(node.children, depth + 1)
          : "";
        return `
          <div>
            <div class="tree-row" data-tree-dir="${escapeHtml(node.path)}" style="padding-left:${6 + indent}px">
              <span class="tree-row-left">
                <span class="tree-chevron">${expanded ? "▾" : "▸"}</span>
                <span class="tree-icon dir">■</span>
                <span class="tree-name">${escapeHtml(node.name)}</span>
              </span>
              <button type="button" class="tree-insert-btn js-insert-file-ref" data-rel="${escapeHtml(node.relativePath)}" title="Insert path into prompt">+</button>
            </div>
            ${childrenHtml}
          </div>
        `;
      }

      return `
        <div class="tree-row" data-tree-file="${escapeHtml(node.path)}" style="padding-left:${6 + indent}px">
          <span class="tree-row-left">
            <span class="tree-chevron"></span>
            <span class="tree-icon">·</span>
            <span class="tree-name mono">${escapeHtml(node.name)}</span>
          </span>
          <button type="button" class="tree-insert-btn js-insert-file-ref" data-rel="${escapeHtml(node.relativePath)}" title="Insert file reference into prompt">+</button>
        </div>
      `;
    })
    .join("");
}

function renderWorkspaceTree() {
  if (appState.workspaceTree.length === 0) {
    el.workspaceTree.innerHTML = `<div class="muted-sm" style="padding:10px 6px;">Workspace directory is empty.</div>`;
    return;
  }
  el.workspaceTree.innerHTML = renderTreeNodesHtml(appState.workspaceTree, 0);
}

async function loadCapabilities() {
  const data = await apiJson("/api/capabilities").catch(() => null);
  if (!data?.ok) return;
  appState.capabilities = {
    skills: Array.isArray(data.skills) ? data.skills : [],
    tools: Array.isArray(data.tools) ? data.tools : [],
    slashCommands: Array.isArray(data.slashCommands) ? data.slashCommands : appState.capabilities.slashCommands,
  };
  renderSkillsSidebar();
}

function renderSkillsSidebar() {
  const { skills, tools } = appState.capabilities;
  el.skillsCountLabel.textContent = String(skills.length);
  el.toolsCountLabel.textContent = String(tools.length);

  if (skills.length === 0) {
    el.skillsList.innerHTML = `<div class="muted-sm" style="padding:6px 4px;">No Pi skills found in <code>webui/skills/</code> yet.</div>`;
  } else {
    el.skillsList.innerHTML = skills
      .map(
        (sk) => `
        <div class="skill-card">
          <div class="skill-card-head">
            <span class="skill-card-name mono">${escapeHtml(sk.name)}</span>
            <button type="button" class="btn-ghost-xs js-insert-skill" data-cmd="${escapeHtml(sk.slashCommand)}" title="Insert ${escapeHtml(sk.slashCommand)}">Use</button>
          </div>
          ${sk.description ? `<div class="skill-card-desc">${escapeHtml(sk.description)}</div>` : ""}
        </div>
      `,
      )
      .join("");
  }

  el.toolsList.innerHTML = tools
    .map(
      (t) =>
        `<span class="tool-cap-badge mono" title="${escapeHtml(t.description || t.name)}">${escapeHtml(t.name)}</span>`,
    )
    .join("");
}

function insertTextIntoComposer(snippet) {
  const cur = el.promptInput.value;
  const start = el.promptInput.selectionStart ?? cur.length;
  const end = el.promptInput.selectionEnd ?? cur.length;
  const before = cur.slice(0, start);
  const after = cur.slice(end);
  const needsSpaceBefore = before.length > 0 && !/\s$/.test(before);
  const insertStr = `${needsSpaceBefore ? " " : ""}${snippet}`;
  el.promptInput.value = `${before}${insertStr}${after}`;
  const cursor = before.length + insertStr.length;
  el.promptInput.setSelectionRange(cursor, cursor);
  autoResizeTextarea();
  el.promptInput.focus();
}

// ---------------------------------------------------------------------------
// Custom Strata Profile Picker, Context Matrix & Telemetry Popover
// ---------------------------------------------------------------------------
function normalizeContextTier(profile) {
  if (!profile) return "";
  if (typeof profile.contextLength === "number") {
    if (profile.contextLength >= 260000) return "262K";
    if (profile.contextLength >= 130000) return "131K";
    if (profile.contextLength >= 64000) return "65K";
    if (profile.contextLength >= 32000) return "32K";
  }
  const raw = String(profile.context || "").trim().toUpperCase();
  if (raw === "256K" || raw === "262K") return "262K";
  if (raw === "128K" || raw === "131K") return "131K";
  if (raw === "64K" || raw === "65K") return "65K";
  if (raw === "32K") return "32K";
  return raw;
}

function formatContextTierFromNumber(ctxNum) {
  const n = Number(ctxNum) || 262144;
  if (n >= 260000) return "262K";
  if (n >= 130000) return "131K";
  if (n >= 64000) return "65K";
  if (n >= 32000) return "32K";
  return `${Math.round(n / 1024)}K`;
}

function detectEngramTier(profile) {
  const s = `${profile?.engram || ""} ${profile?.id || ""} ${profile?.name || ""}`.toUpperCase();
  if (s.includes("Q8")) return "Q8";
  if (s.includes("Q4") || s.includes("IQ4")) return "Q4";
  return "";
}

function detectModelFamily(profile) {
  const s = `${profile?.id || ""} ${profile?.quant || ""} ${profile?.modelId || ""}`.toLowerCase();
  if (s.includes("q4_k") || s.includes("q4km") || s.includes("ud-q4")) return "ud-q4km";
  return "iq3xxs";
}

function extractMeasuredSpeedBadge(profile) {
  const desc = String(profile?.description || "");
  const m = desc.match(/(?:~|up to\s+)?(\d+(?:\.\d+)?)\s*tok\/s/i);
  return m ? `${m[1]} tok/s` : null;
}

function shortProfileLabel(profile) {
  if (!profile) return "Select Profile";
  const q = (profile.quant || profile.name || profile.id)
    .replace(/^GSQ-RCO\s+/i, "")
    .replace(/^Unsloth\s+/i, "");
  const ctx = normalizeContextTier(profile);
  const engram = detectEngramTier(profile);
  return [q, ctx, engram].filter(Boolean).join(" · ") || profile.name || profile.id;
}

function renderProfileCardHtml(p, filterTier) {
  const isActive = p.id === appState.activeProfileId;
  const tier = normalizeContextTier(p);
  const isMatch = Boolean(filterTier && tier === filterTier);
  const isDimmed = Boolean(filterTier && tier !== filterTier);
  const speedBadge = extractMeasuredSpeedBadge(p);
  const engram = detectEngramTier(p);
  const chips = [
    tier,
    p.kv || "",
    engram,
  ].filter(Boolean);

  return `
    <button type="button" class="profile-item ${isActive ? "active" : ""} ${isMatch ? "ctx-match" : ""} ${isDimmed ? "dimmed" : ""}" data-select-profile="${escapeHtml(p.id)}">
      <div class="profile-item-top">
        <span class="profile-item-name">${escapeHtml(p.name || p.id)}</span>
        ${speedBadge ? `<span class="profile-speed-badge mono">${escapeHtml(speedBadge)}</span>` : ""}
      </div>
      ${chips.length ? `<div class="profile-item-meta">${chips.map((c) => `<span class="meta-chip mono">${escapeHtml(c)}</span>`).join("")}</div>` : ""}
      ${p.description ? `<div class="profile-item-desc">${escapeHtml(p.description)}</div>` : ""}
    </button>
  `;
}

function renderProfilePicker() {
  const activeProf = appState.profiles.find((p) => p.id === appState.activeProfileId);
  if (activeProf) {
    el.profilePickerLabel.textContent = shortProfileLabel(activeProf);
  } else if (appState.activeModel) {
    el.profilePickerLabel.textContent = appState.activeModel.id;
  } else {
    el.profilePickerLabel.textContent = "Strata Profile";
  }

  const activeTier = appState.selectedContextTier || (activeProf ? normalizeContextTier(activeProf) : formatContextTierFromNumber(appState.activeMaxContext));
  for (const btn of el.profileContextBar.querySelectorAll("[data-ctx-tier]")) {
    btn.classList.toggle("active", btn.dataset.ctxTier === activeTier);
  }

  const filterTier = appState.selectedContextTier;
  const iq3Profiles = appState.profiles.filter((p) => detectModelFamily(p) === "iq3xxs");
  const q4Profiles = appState.profiles.filter((p) => detectModelFamily(p) === "ud-q4km");

  const sections = [];
  if (iq3Profiles.length > 0) {
    sections.push(`<div class="profile-section-label">GSQ-RCO IQ3_XXS (Fast ~92 tok/s)</div>`);
    for (const p of iq3Profiles) {
      sections.push(renderProfileCardHtml(p, filterTier));
    }
  }
  if (q4Profiles.length > 0) {
    sections.push(`<div class="profile-section-label">Unsloth UD-Q4_K_M (4-bit ~10–13 tok/s)</div>`);
    for (const p of q4Profiles) {
      sections.push(renderProfileCardHtml(p, filterTier));
    }
  }

  const extraModels = (appState.availableModels || []).filter(
    (m) => !appState.profiles.some((p) => p.modelId === m.id && (p.provider || "strata-local") === m.provider),
  );
  if (extraModels.length > 0) {
    sections.push(`<div class="profile-section-label">Other Pi Models</div>`);
    for (const m of extraModels) {
      const isActive =
        appState.activeModel &&
        appState.activeModel.provider === m.provider &&
        appState.activeModel.id === m.id;
      sections.push(`
        <button type="button" class="profile-item ${isActive ? "active" : ""}" data-select-model-provider="${escapeHtml(m.provider)}" data-select-model-id="${escapeHtml(m.id)}">
          <div class="profile-item-top">
            <span class="profile-item-name mono">${escapeHtml(m.provider)} / ${escapeHtml(m.name || m.id)}</span>
          </div>
        </button>
      `);
    }
  }

  el.profilePopoverList.innerHTML = sections.join("");
}

async function switchStrataProfile(profileId) {
  togglePopover(el.profilePopover, false);
  const res = await apiJson("/api/strata/switch", {
    method: "POST",
    body: JSON.stringify({ profileId }),
  });
  if (!res.ok) {
    showBanner(res.error || "Profile switch unavailable", 5500);
    const prof = appState.profiles.find((p) => p.id === profileId);
    if (prof?.modelId) {
      await apiJson("/api/model", {
        method: "POST",
        body: JSON.stringify({ provider: prof.provider || "strata-local", modelId: prof.modelId }),
      }).catch(() => {});
    }
  }
}

async function handleContextTierClick(tier) {
  const activeProf = appState.profiles.find((p) => p.id === appState.activeProfileId);
  if (activeProf) {
    const family = detectModelFamily(activeProf);
    const engram = detectEngramTier(activeProf);
    const exactMatch =
      appState.profiles.find(
        (p) =>
          normalizeContextTier(p) === tier &&
          detectModelFamily(p) === family &&
          (!engram || detectEngramTier(p) === engram),
      ) ||
      appState.profiles.find(
        (p) => normalizeContextTier(p) === tier && detectModelFamily(p) === family,
      );

    if (exactMatch && exactMatch.id !== appState.activeProfileId) {
      appState.selectedContextTier = null;
      await switchStrataProfile(exactMatch.id);
      return;
    }
  }

  appState.selectedContextTier = appState.selectedContextTier === tier ? null : tier;
  renderProfilePicker();
}

function togglePopover(popoverEl, forceState = null) {
  const shouldOpen = forceState !== null ? forceState : popoverEl.classList.contains("hidden");
  el.profilePopover.classList.add("hidden");
  el.telemetryPopover.classList.add("hidden");
  el.agentControlsPopover.classList.add("hidden");
  el.profilePickerBtn.setAttribute("aria-expanded", "false");
  el.agentControlsBtn.setAttribute("aria-expanded", "false");
  if (shouldOpen) {
    popoverEl.classList.remove("hidden");
    if (popoverEl === el.profilePopover) {
      el.profilePickerBtn.setAttribute("aria-expanded", "true");
    } else if (popoverEl === el.agentControlsPopover) {
      el.agentControlsBtn.setAttribute("aria-expanded", "true");
    }
  }
}

function renderSpeedSparkline() {
  const history = Array.isArray(appState.telemetry.speedHistory) ? appState.telemetry.speedHistory : [];
  if (history.length === 0) {
    el.telSparklineMeta.textContent = "No turns yet";
    el.telSparkline.innerHTML = `<text x="130" y="22" text-anchor="middle" fill="var(--ink-dim)" font-size="10" font-family="inherit">Awaiting completed turns</text>`;
    return;
  }

  const latest = history[history.length - 1];
  const avg = Number((history.reduce((s, v) => s + v, 0) / history.length).toFixed(1));
  el.telSparklineMeta.textContent = `${latest} last · ${avg} avg tok/s`;

  const w = 260;
  const h = 38;
  const padX = 6;
  const padY = 5;
  const minVal = Math.min(...history);
  const maxVal = Math.max(...history);
  const span = Math.max(1, maxVal - minVal);

  const pts = history.map((val, idx) => {
    const x = history.length === 1
      ? w / 2
      : padX + (idx / (history.length - 1)) * (w - padX * 2);
    const norm = (val - minVal) / span;
    const y = h - padY - norm * (h - padY * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  if (pts.length === 1) {
    const p = pts[0];
    el.telSparkline.innerHTML = `
      <line x1="${padX}" y1="${p.y}" x2="${w - padX}" y2="${p.y}" stroke="var(--border-strong)" stroke-dasharray="3 3" stroke-width="1"/>
      <circle cx="${p.x}" cy="${p.y}" r="3" fill="var(--accent)"/>
    `;
    return;
  }

  const linePoints = pts.map((p) => `${p.x},${p.y}`).join(" ");
  const areaPoints = `${pts[0].x},${h} ${linePoints} ${pts[pts.length - 1].x},${h}`;
  const lastPt = pts[pts.length - 1];
  el.telSparkline.innerHTML = `
    <polygon points="${areaPoints}" fill="var(--accent-soft)"/>
    <polyline points="${linePoints}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${lastPt.x}" cy="${lastPt.y}" r="2.6" fill="var(--accent)"/>
  `;
}

function updateTelemetryDisplay() {
  const statusWord = appState.strataOnline ? "Online" : "Offline";
  const vramStr = appState.gpu?.available
    ? `${(appState.gpu.vramUsedMb / 1024).toFixed(1)}/${Math.round(appState.gpu.vramTotalMb / 1024)}G`
    : "--/8G";
  const speedNum = appState.telemetry.tokensPerSec > 0
    ? `${appState.telemetry.estimated ? "~" : ""}${appState.telemetry.tokensPerSec} tok/s`
    : "-- tok/s";
  const ctxStr = `${appState.contextPercent}% ctx`;

  el.telemetrySummary.textContent = `${statusWord} · ${vramStr} · ${speedNum} · ${ctxStr}`;
  el.telemetryStrataBadge.textContent = statusWord;

  if (appState.gpu?.available) {
    const usedGb = (appState.gpu.vramUsedMb / 1024).toFixed(1);
    const totalGb = (appState.gpu.vramTotalMb / 1024).toFixed(1);
    const pct = Math.min(100, Math.round((appState.gpu.vramUsedMb / Math.max(1, appState.gpu.vramTotalMb)) * 100));
    el.telVram.textContent = `${usedGb} / ${totalGb} GB (${pct}%)`;
    el.telGpuMeta.textContent = `${appState.gpu.utilizationPct}% · ${appState.gpu.tempC}°C`;
    el.vramFill.style.width = `${pct}%`;
  } else {
    el.telVram.textContent = "N/A";
    el.telGpuMeta.textContent = "--% · --°C";
  }

  if (appState.system?.ramTotalMb) {
    const usedGb = (appState.system.ramUsedMb / 1024).toFixed(1);
    const totalGb = Math.round(appState.system.ramTotalMb / 1024);
    el.telRam.textContent = `${usedGb} / ${totalGb} GB`;
  }

  el.telSpeed.textContent = speedNum;
  el.telCtx.textContent = `${appState.contextPercent}%`;
  el.telModel.textContent = appState.activeModel?.id || "qwen4-35b-a3b";
  el.telCtxTier.textContent = formatContextTierFromNumber(appState.activeMaxContext);
  el.telAutocompact.textContent = appState.agentSettings.autoCompaction ? "ON" : "OFF";
  el.telEndpoint.textContent = appState.strataUrl || "http://127.0.0.1:8095";

  const maxCtx = Math.max(1, Number(appState.activeMaxContext) || 262144);
  const usedTok = Math.max(0, Number(appState.usedTokens) || 0);
  el.ctxMeterNumbers.textContent = `${usedTok.toLocaleString()} / ${maxCtx.toLocaleString()} (${appState.contextPercent}%)`;
  el.ctxMeterFill.style.width = `${Math.min(100, Math.max(0, appState.contextPercent))}%`;

  renderSpeedSparkline();
}

function updateContextPercent(pct, usedTokens = null) {
  appState.contextPercent = typeof pct === "number" && Number.isFinite(pct) ? Number(pct.toFixed(1)) : 0;
  if (typeof usedTokens === "number" && Number.isFinite(usedTokens)) {
    appState.usedTokens = usedTokens;
  } else if (appState.activeMaxContext > 0) {
    appState.usedTokens = Math.round((appState.contextPercent / 100) * appState.activeMaxContext);
  }
  updateTelemetryDisplay();
}

// ---------------------------------------------------------------------------
// Agent Controls (Modes, Auto-Compact, Auto-Retry)
// ---------------------------------------------------------------------------
function renderAgentSettingsUI() {
  const modeId = appState.agentSettings.agentMode || "studio";
  const modeObj = AGENT_MODES[modeId] || AGENT_MODES.studio;
  el.agentModeBadge.textContent = modeObj.label;
  el.agentControlsStatus.textContent = `${modeObj.label} · ${modeObj.thinking.toUpperCase()}`;

  for (const btn of el.agentModeGrid.querySelectorAll("[data-mode]")) {
    btn.classList.toggle("active", btn.dataset.mode === modeId);
  }

  el.toggleAutoCompaction.checked = Boolean(appState.agentSettings.autoCompaction);
  el.toggleAutoRetry.checked = Boolean(appState.agentSettings.autoRetry);
  updateTelemetryDisplay();
}

async function setThinkingLevel(level) {
  updateThinkingButtons(level);
  const res = await apiJson("/api/thinking", {
    method: "POST",
    body: JSON.stringify({ level }),
  });
  if (!res.ok) {
    showBanner(res.error || "Failed to set thinking level", 4000);
  }
}

async function selectAgentMode(modeId) {
  const mode = AGENT_MODES[modeId];
  if (!mode) return;
  appState.agentSettings.agentMode = mode.id;
  renderAgentSettingsUI();

  await Promise.all([
    apiJson("/api/agent-settings", {
      method: "POST",
      body: JSON.stringify({ agentMode: mode.id }),
    }),
    setThinkingLevel(mode.thinking),
  ]);
}

async function updateReliabilitySetting(patch) {
  appState.agentSettings = { ...appState.agentSettings, ...patch };
  renderAgentSettingsUI();
  const res = await apiJson("/api/agent-settings", {
    method: "POST",
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    showBanner(res.error || "Failed to update agent setting", 4500);
  } else if (res.agentSettings) {
    appState.agentSettings = res.agentSettings;
    renderAgentSettingsUI();
  }
}

// ---------------------------------------------------------------------------
// Live Task Plan Bar (`update_plan`)
// ---------------------------------------------------------------------------
function normalizePlanStatus(raw) {
  const s = String(raw || "pending").toLowerCase().trim();
  if (s === "done" || s === "completed" || s === "complete") return "done";
  if (s === "in_progress" || s === "in-progress" || s === "active" || s === "running") return "in_progress";
  if (s === "blocked" || s === "failed" || s === "error") return "blocked";
  return "pending";
}

function extractPlanFromTool(args, details) {
  const src = details?.plan || (Array.isArray(details?.steps) ? details : null) || (Array.isArray(args?.steps) ? args : null);
  if (!src || !Array.isArray(src.steps)) return null;
  const steps = src.steps
    .map((step) => {
      if (typeof step === "string") {
        return { title: step, status: "pending" };
      }
      if (!step || typeof step !== "object") return null;
      return {
        title: String(step.title || step.label || step.text || step.step || "Step"),
        status: normalizePlanStatus(step.status),
      };
    })
    .filter(Boolean);
  if (steps.length === 0) return null;
  return {
    goal: String(src.goal || src.title || args?.goal || args?.title || "Active Task Plan"),
    steps,
  };
}

function renderTaskPlanBar() {
  const plan = appState.taskPlan;
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
    el.taskPlanBar.classList.add("hidden");
    return;
  }

  el.taskPlanBar.classList.remove("hidden");
  const total = plan.steps.length;
  const doneCount = plan.steps.filter((s) => s.status === "done").length;
  const pct = Math.round((doneCount / total) * 100);

  el.taskPlanGoal.textContent = plan.goal;
  el.taskPlanProgress.textContent = `${doneCount} / ${total} done`;
  el.taskPlanFill.style.width = `${pct}%`;

  el.taskPlanToggleBtn.setAttribute("aria-expanded", appState.taskPlanCollapsed ? "false" : "true");
  el.taskPlanToggleBtn.textContent = appState.taskPlanCollapsed ? "Show" : "Hide";
  el.taskPlanSteps.classList.toggle("hidden", appState.taskPlanCollapsed);

  el.taskPlanSteps.innerHTML = plan.steps
    .map((s) => {
      let glyph = "○";
      if (s.status === "done") glyph = "✓";
      else if (s.status === "in_progress") glyph = `<span class="plan-step-dot"></span>`;
      else if (s.status === "blocked") glyph = "!";

      return `
        <div class="plan-step-row ${s.status === "done" ? "is-done" : ""}">
          <span class="plan-step-status status-${escapeHtml(s.status)}">${glyph}</span>
          <span>${escapeHtml(s.title)}</span>
        </div>
      `;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Lightweight Safe Syntax Highlighter & Streaming Markdown Renderer
// ---------------------------------------------------------------------------
function highlightCode(code, lang) {
  const cleanLang = (lang || "").toLowerCase();
  const escaped = escapeHtml(code);

  if (cleanLang === "json") {
    return escaped
      .replace(/(&quot;(?:\\.|[^&]|&(?!quot;))*&quot;)(\s*:)/g, '<span class="tok-fn">$1</span>$2')
      .replace(/:\s*(&quot;(?:\\.|[^&]|&(?!quot;))*&quot;)/g, ': <span class="tok-str">$1</span>')
      .replace(/\b(true|false|null)\b/g, '<span class="tok-kw">$1</span>')
      .replace(/\b(-?\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
  }

  if (cleanLang === "html" || cleanLang === "xml" || cleanLang === "svg") {
    return escaped
      .replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="tok-cm">$1</span>')
      .replace(/(&lt;\/?)([a-zA-Z0-9:-]+)/g, '$1<span class="tok-kw">$2</span>')
      .replace(/([a-zA-Z0-9:-]+)=(&quot;[^&]*&quot;)/g, '<span class="tok-fn">$1</span>=<span class="tok-str">$2</span>');
  }

  const tokens = [];
  const stash = (cls, text) => {
    const idx = tokens.length;
    tokens.push(`<span class="${cls}">${text}</span>`);
    return `\u0000TOK${idx}\u0000`;
  };

  let out = escaped;
  out = out.replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)/g, (m) => stash("tok-cm", m));
  out = out.replace(/(&quot;(?:\\.|[^&\n]|&(?!quot;))*&quot;|&#39;(?:\\.|[^&\n]|&(?!#39;))*&#39;|`[^`]*`)/g, (m) =>
    stash("tok-str", m),
  );
  out = out.replace(
    /\b(const|let|var|function|return|async|await|if|else|for|while|switch|case|break|import|export|from|default|class|extends|new|try|catch|throw|finally|def|elif|pass|with|as|in|not|and|or|true|false|null|undefined|None|True|False|interface|type)\b/g,
    '<span class="tok-kw">$1</span>',
  );
  out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
  out = out.replace(/\u0000TOK(\d+)\u0000/g, (_m, i) => tokens[Number(i)]);
  return out;
}

function renderInlineMarkdown(rawText) {
  const codeSpans = [];
  let text = rawText.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
    return `\u0001CODE${idx}\u0001`;
  });

  text = escapeHtml(text);

  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  text = text.replace(/\u0001CODE(\d+)\u0001/g, (_m, i) => codeSpans[Number(i)]);
  return text;
}

function isPreviewableLang(lang) {
  const l = (lang || "").trim().toLowerCase();
  return l === "html" || l === "svg" || l === "mermaid";
}

function renderMarkdown(markdownText, turnId = "") {
  const src = String(markdownText || "").replace(/\r\n?/g, "\n");
  if (!src.trim()) return "";

  const lines = src.split("\n");
  const htmlParts = [];
  let i = 0;
  let blockIdx = 0;

  const isTableSeparator = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  while (i < lines.length) {
    const line = lines[i];

    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || "").toLowerCase();
      const codeLines = [];
      i += 1;
      let closed = false;
      while (i < lines.length) {
        if (/^```\s*$/.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }

      const codeStr = codeLines.join("\n");
      const currentBlockIdx = blockIdx++;
      const previewBtn =
        isPreviewableLang(lang)
          ? `<button type="button" class="btn-ghost-xs js-preview-code" data-turn-id="${escapeHtml(turnId)}" data-block-idx="${currentBlockIdx}" data-lang="${escapeHtml(lang)}">Preview</button>`
          : "";
      const streamingTag = closed ? "" : ' <span class="muted-sm">(streaming...)</span>';

      htmlParts.push(`
        <div class="code-block" data-code-block="${currentBlockIdx}">
          <div class="code-block-head">
            <span class="mono">${escapeHtml(lang || "text")}${streamingTag}</span>
            <div class="code-block-actions">
              ${previewBtn}
              <button type="button" class="btn-ghost-xs js-copy-code">Copy</button>
            </div>
          </div>
          <pre><code data-raw-code="1">${highlightCode(codeStr, lang)}</code></pre>
        </div>
      `);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      htmlParts.push("<hr />");
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      htmlParts.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      htmlParts.push(`<blockquote>${quoteLines.map(renderInlineMarkdown).join("<br />")}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const parseRow = (rowLine) =>
        rowLine
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());

      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(parseRow(lines[i]));
        i += 1;
      }

      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${headers.map((_h, idx) => `<td>${renderInlineMarkdown(r[idx] || "")}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      htmlParts.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*+]\s+/, "");
        items.push(`<li>${renderInlineMarkdown(itemText)}</li>`);
        i += 1;
      }
      htmlParts.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, "");
        items.push(`<li>${renderInlineMarkdown(itemText)}</li>`);
        i += 1;
      }
      htmlParts.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      htmlParts.push(`<p>${paraLines.map(renderInlineMarkdown).join("<br />")}</p>`);
    }
  }

  return htmlParts.join("\n");
}

function extractClosedArtifacts(markdownText) {
  const src = String(markdownText || "").replace(/\r\n?/g, "\n");
  const found = [];
  const regex = /^```(html|svg|mermaid)\s*\n([\s\S]*?)^```\s*$/gim;
  let match;
  let idx = 0;
  while ((match = regex.exec(src)) !== null) {
    const kind = match[1].toLowerCase();
    const code = match[2].trim();
    if (code) {
      found.push({ idx, kind, code });
    }
    idx += 1;
  }
  return found;
}

function extractBlockByIndex(markdownText, targetIdx) {
  const src = String(markdownText || "").replace(/\r\n?/g, "\n");
  const regex = /^```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)(?:^```\s*$|$)/gim;
  let match;
  let idx = 0;
  while ((match = regex.exec(src)) !== null) {
    if (idx === targetIdx) {
      return { lang: (match[1] || "").toLowerCase(), code: match[2].trim() };
    }
    idx += 1;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Artifact Preview Panel + Sandbox Console + Auto-Fix
// ---------------------------------------------------------------------------
function inferArtifactTitle(kind, code, fallback = "Artifact") {
  if (kind === "html" && code) {
    const m = code.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (m && m[1].trim()) return m[1].trim().slice(0, 48);
  }
  return fallback;
}

function registerArtifact({ key, title, kind, code = "", fileUrl = "", filePath = "", autoOpen = false }) {
  if (!code?.trim() && !fileUrl) return null;
  const existing = appState.artifacts.find((a) => a.key === key);
  if (existing) {
    const changed = existing.code !== code || existing.fileUrl !== fileUrl;
    existing.code = code;
    existing.fileUrl = fileUrl;
    existing.filePath = filePath || existing.filePath;
    existing.title = title || existing.title;
    if (changed && appState.activeArtifactId === existing.id) {
      renderArtifactPanel();
    }
    return existing;
  }

  const art = {
    id: uid("art"),
    key,
    title: inferArtifactTitle(kind, code, title || `${kind.toUpperCase()} #${appState.artifacts.length + 1}`),
    kind,
    code,
    fileUrl,
    filePath,
  };
  appState.artifacts.push(art);
  el.artifactsCount.textContent = String(appState.artifacts.length);

  if (autoOpen || !appState.activeArtifactId) {
    appState.activeArtifactId = art.id;
    if (autoOpen) openArtifactPanel(art.id);
    else renderArtifactSelect();
  } else {
    renderArtifactSelect();
  }
  return art;
}

function injectSandboxConsoleBridge(htmlCode, artifactId) {
  const safeId = JSON.stringify(artifactId || "");
  const bridgeScript = `<script>
(function(){
  const __artId = ${safeId};
  function send(level, args) {
    try {
      const msg = Array.from(args).map(function(a){
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === "object" && a !== null) {
          try { return JSON.stringify(a); } catch { return String(a); }
        }
        return String(a);
      }).join(" ");
      window.parent.postMessage({ __strataConsole: true, artifactId: __artId, level: level, message: msg, timestamp: Date.now() }, "*");
    } catch {}
  }
  const origLog = console.log, origWarn = console.warn, origErr = console.error;
  console.log = function(){ send("log", arguments); return origLog.apply(console, arguments); };
  console.warn = function(){ send("warn", arguments); return origWarn.apply(console, arguments); };
  console.error = function(){ send("error", arguments); return origErr.apply(console, arguments); };
  window.addEventListener("error", function(ev){
    const loc = ev.filename ? (" (" + ev.lineno + ":" + ev.colno + ")") : "";
    send("error", [(ev.message || "Script error") + loc]);
  });
  window.addEventListener("unhandledrejection", function(ev){
    const reason = ev.reason instanceof Error ? (ev.reason.stack || ev.reason.message) : String(ev.reason);
    send("error", ["Unhandled rejection: " + reason]);
  });
})();
</script>`;

  const src = String(htmlCode || "");
  if (/<head[^>]*>/i.test(src)) {
    return src.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  if (/<html[^>]*>/i.test(src)) {
    return src.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${bridgeScript}</head>`);
  }
  if (/<!doctype[^>]*>/i.test(src)) {
    return src.replace(/<!doctype[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  return `${bridgeScript}\n${src}`;
}

function appendConsoleLog(artifactId, level, message) {
  if (!artifactId) return;
  const list = appState.consoleLogs.get(artifactId) || [];
  list.push({ level: level || "log", message: String(message || ""), timestamp: Date.now() });
  if (list.length > 150) list.shift();
  appState.consoleLogs.set(artifactId, list);
  if (artifactId === appState.activeArtifactId) {
    renderArtifactConsole();
  }
}

function renderArtifactConsole() {
  const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);
  const isHtmlLike = art && (art.kind === "html" || art.kind === "mermaid");
  el.artifactConsole.classList.toggle("hidden", !isHtmlLike);
  if (!isHtmlLike) return;

  const logs = appState.consoleLogs.get(art.id) || [];
  const errCount = logs.filter((l) => l.level === "error").length;
  el.consoleLogCount.textContent = String(logs.length);
  el.consoleErrCount.textContent = `${errCount} err`;
  el.consoleErrCount.classList.toggle("hidden", errCount === 0);
  el.consoleFixBtn.classList.toggle("hidden", errCount === 0);

  el.consoleToggleBtn.setAttribute("aria-expanded", appState.consoleExpanded ? "true" : "false");
  el.consoleLogsBody.classList.toggle("hidden", !appState.consoleExpanded);

  if (appState.consoleExpanded) {
    if (logs.length === 0) {
      el.consoleLogsBody.innerHTML = `<div class="muted-sm">No console messages captured yet.</div>`;
    } else {
      el.consoleLogsBody.innerHTML = logs
        .map(
          (l) => `
          <div class="console-line level-${escapeHtml(l.level)} mono">
            <span class="console-level-tag">${escapeHtml(l.level)}</span>
            <span>${escapeHtml(l.message)}</span>
          </div>
        `,
        )
        .join("");
      el.consoleLogsBody.scrollTop = el.consoleLogsBody.scrollHeight;
    }
  }
}

function buildMermaidHtml(mermaidCode) {
  const escaped = escapeHtml(mermaidCode);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  body {
    margin: 0;
    padding: 24px;
    font-family: "Inter", "Segoe UI", system-ui, sans-serif;
    background: #1C1A17;
    color: #EDEAE4;
  }
  .card {
    background: #25221E;
    border: 1px solid #3F3932;
    border-radius: 8px;
    padding: 16px;
  }
  .label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #D97742;
    margin-bottom: 10px;
    font-weight: 600;
  }
  pre {
    margin: 0;
    font-family: "JetBrains Mono", "Cascadia Code", Consolas, monospace;
    font-size: 12.5px;
    line-height: 1.5;
    white-space: pre-wrap;
  }
  .mermaid {
    display: flex;
    justify-content: center;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="label">Mermaid Diagram</div>
    <div id="diagram-root" class="mermaid">${escaped}</div>
    <pre id="fallback-src" style="display:none">${escaped}</pre>
  </div>
  <script type="module">
    try {
      const { default: mermaid } = await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs");
      mermaid.initialize({ startOnLoad: false, theme: "dark" });
      const root = document.getElementById("diagram-root");
      const { svg } = await mermaid.render("mmd-svg", root.textContent);
      root.innerHTML = svg;
    } catch {
      document.getElementById("diagram-root").style.display = "none";
      document.getElementById("fallback-src").style.display = "block";
    }
  </script>
</body>
</html>`;
}

function renderArtifactSelect() {
  el.artifactsCount.textContent = String(appState.artifacts.length);
  el.artifactSelect.innerHTML = "";
  if (appState.artifacts.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No artifacts yet";
    el.artifactSelect.appendChild(opt);
    return;
  }
  for (const art of appState.artifacts) {
    const opt = document.createElement("option");
    opt.value = art.id;
    opt.textContent = `[${art.kind.toUpperCase()}] ${art.title}`;
    if (art.id === appState.activeArtifactId) opt.selected = true;
    el.artifactSelect.appendChild(opt);
  }
}

function renderArtifactPanel() {
  renderArtifactSelect();
  const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);

  if (!art) {
    el.iframeStageWrap.classList.remove("hidden");
    el.artifactSvgStage.classList.add("hidden");
    el.artifactImageStage.classList.add("hidden");
    el.artifactIframe.srcdoc =
      "<html><body style='font-family:system-ui;padding:24px;color:#666'>No artifact selected.</body></html>";
    el.artifactSvgInner.innerHTML = "";
    el.artifactSourceCode.textContent = "";
    el.svgControls.classList.add("hidden");
    el.viewportControls.classList.add("hidden");
    el.artifactConsole.classList.add("hidden");
    return;
  }

  for (const btn of el.artifactTabGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === appState.artifactTab);
  }

  const isHtmlLike = art.kind === "html" || art.kind === "mermaid";
  const isImage = art.kind === "image";

  if (appState.artifactTab === "source") {
    el.artifactPreviewStage.classList.add("hidden");
    el.artifactSourceStage.classList.remove("hidden");
    el.svgControls.classList.add("hidden");
    el.viewportControls.classList.add("hidden");
    el.artifactSourceCode.innerHTML = isImage
      ? escapeHtml(`Image artifact: ${art.filePath || art.fileUrl}`)
      : highlightCode(art.code || "", art.kind);
    renderArtifactConsole();
    return;
  }

  el.artifactSourceStage.classList.add("hidden");
  el.artifactPreviewStage.classList.remove("hidden");

  if (isImage) {
    el.iframeStageWrap.classList.add("hidden");
    el.artifactSvgStage.classList.add("hidden");
    el.svgControls.classList.add("hidden");
    el.viewportControls.classList.add("hidden");
    el.artifactImageStage.classList.remove("hidden");
    el.artifactImageEl.src = art.fileUrl;
  } else if (art.kind === "svg") {
    el.iframeStageWrap.classList.add("hidden");
    el.artifactImageStage.classList.add("hidden");
    el.viewportControls.classList.add("hidden");
    el.artifactSvgStage.classList.remove("hidden");
    el.svgControls.classList.remove("hidden");

    const safeSvg = (art.code || "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    el.artifactSvgInner.innerHTML = safeSvg;
    el.artifactSvgInner.style.transform = `scale(${appState.svgZoom})`;
    el.svgZoomLabel.textContent = `${Math.round(appState.svgZoom * 100)}%`;

    el.artifactSvgStage.classList.remove("bg-grid", "bg-dark", "bg-light");
    el.artifactSvgStage.classList.add(`bg-${appState.svgBg}`);
    el.svgBgToggle.textContent = appState.svgBg.charAt(0).toUpperCase() + appState.svgBg.slice(1);
  } else {
    el.artifactSvgStage.classList.add("hidden");
    el.artifactImageStage.classList.add("hidden");
    el.svgControls.classList.add("hidden");
    el.viewportControls.classList.remove("hidden");
    el.iframeStageWrap.classList.remove("hidden");

    el.iframeStageWrap.classList.remove("viewport-desktop", "viewport-tablet", "viewport-phone");
    el.iframeStageWrap.classList.add(`viewport-${appState.htmlViewport}`);
    for (const btn of el.viewportControls.querySelectorAll(".seg-btn")) {
      btn.classList.toggle("active", btn.dataset.viewport === appState.htmlViewport);
    }

    appState.consoleLogs.set(art.id, []);
    const baseHtml = art.kind === "mermaid" ? buildMermaidHtml(art.code) : art.code;
    el.artifactIframe.srcdoc = injectSandboxConsoleBridge(baseHtml, art.id);
  }

  renderArtifactConsole();
}

function openArtifactPanel(artifactId = null) {
  if (artifactId) appState.activeArtifactId = artifactId;
  appState.artifactOpen = true;
  el.artifactPane.classList.remove("hidden");
  el.splitResizer.classList.remove("hidden");
  renderArtifactPanel();
}

function closeArtifactPanel() {
  appState.artifactOpen = false;
  el.artifactPane.classList.add("hidden");
  el.splitResizer.classList.add("hidden");
}

function scanAndRegisterTurnArtifacts(turn, autoOpenNew = false) {
  if (!turn?.text) return;
  const blocks = extractClosedArtifacts(turn.text);
  for (const b of blocks) {
    const key = `${turn.id}:block:${b.idx}`;
    const hadBefore = appState.artifacts.some((a) => a.key === key);
    registerArtifact({
      key,
      title: `${b.kind.toUpperCase()} Artifact`,
      kind: b.kind,
      code: b.code,
      autoOpen: autoOpenNew && !hadBefore,
    });
  }
}

async function tryRegisterFileArtifact(filePath, autoOpen = true) {
  if (!filePath) return null;
  const resolved = /^[a-zA-Z]:[\\/]|^\\\\/.test(filePath)
    ? filePath
    : appState.cwd
      ? `${appState.cwd.replace(/[\\/]+$/, "")}\\${filePath}`
      : filePath;

  if (/\.(png|jpe?g|webp|gif)$/i.test(resolved)) {
    const fileUrl = `/api/artifact-file?path=${encodeURIComponent(resolved)}&t=${Date.now()}`;
    return registerArtifact({
      key: `file:${resolved.toLowerCase()}`,
      title: shortPathLabel(resolved),
      kind: "image",
      fileUrl,
      filePath: resolved,
      autoOpen,
    });
  }

  if (!/\.(html?|svg)$/i.test(resolved)) return null;
  const data = await apiJson(`/api/file?path=${encodeURIComponent(resolved)}`).catch(() => null);
  if (!data?.ok || typeof data.content !== "string") return null;
  const kind = /\.svg$/i.test(resolved) ? "svg" : "html";
  return registerArtifact({
    key: `file:${resolved.toLowerCase()}`,
    title: data.name || shortPathLabel(resolved),
    kind,
    code: data.content,
    filePath: resolved,
    autoOpen,
  });
}

function captureToolEndArtifacts(tc, record) {
  if (!tc || tc.isError) return;
  const details = record?.result?.details || null;
  const createdArtifacts = [];

  // 1. render_artifact tool output (support details.artifact or direct fields or args)
  if (tc.name === "render_artifact") {
    const artObj = details?.artifact || details || tc.args || {};
    const rawKind = String(artObj.kind || artObj.type || artObj.format || "html").toLowerCase();
    const kind = rawKind === "svg" || rawKind === "mermaid" ? rawKind : "html";
    const code = artObj.code || artObj.content || artObj.html || artObj.svg || tc.args?.content || tc.args?.code || "";
    const title = artObj.title || tc.args?.title || "Interactive Artifact";
    if (code && code.trim()) {
      const registered = registerArtifact({
        key: `tool:${tc.toolCallId}`,
        title,
        kind,
        code,
        autoOpen: true,
      });
      if (registered) createdArtifacts.push({ kind, title: registered.title, artifactId: registered.id });
    }
    if (artObj.filePath || artObj.path) {
      tryRegisterFileArtifact(artObj.filePath || artObj.path, true);
    }
  }

  // 2. write / edit creating HTML/SVG/PNG
  if ((tc.name === "write" || tc.name === "edit") && tc.args?.path) {
    tryRegisterFileArtifact(tc.args.path, true);
  }

  // 3. run_python generated files (.png, .svg, .html)
  if (tc.name === "run_python") {
    const candidatePaths = new Set();
    const lists = [details?.files, details?.artifacts, details?.generatedFiles, details?.outputs];
    for (const arr of lists) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        const p = typeof item === "string" ? item : item?.path || item?.filePath;
        if (p && /\.(png|jpe?g|webp|svg|html?)$/i.test(p)) candidatePaths.add(p);
      }
    }
    const textPool = `${tc.resultText || ""}\n${typeof details?.stdout === "string" ? details.stdout : ""}`;
    const pathMatches = textPool.match(/(?:[A-Za-z]:[\\/][^\s"'<>|]+|[.\w\\/-]+\.(?:png|jpe?g|webp|svg|html?))/gi) || [];
    for (const p of pathMatches) {
      candidatePaths.add(p.replace(/[.,;:)]+$/, ""));
    }
    for (const p of candidatePaths) {
      tryRegisterFileArtifact(p, true).then((art) => {
        if (art) {
          tc.inlineArtifacts = tc.inlineArtifacts || [];
          if (!tc.inlineArtifacts.some((x) => x.artifactId === art.id)) {
            tc.inlineArtifacts.push({
              artifactId: art.id,
              title: art.title,
              kind: art.kind,
              fileUrl: art.fileUrl || "",
            });
            scheduleRenderMessages(false);
          }
        }
      });
    }
  }

  // 4. update_plan live task plan capture
  if (tc.name === "update_plan") {
    const plan = extractPlanFromTool(tc.args, details);
    if (plan) {
      appState.taskPlan = plan;
      renderTaskPlanBar();
    }
  }

  // 5. inspect_visual captured screenshot thumbnail (inline card preview without hijacking live HTML drawer)
  if (tc.name === "inspect_visual" && details?.screenshotPath) {
    tryRegisterFileArtifact(details.screenshotPath, false).then((art) => {
      if (art) {
        tc.inlineArtifacts = tc.inlineArtifacts || [];
        if (!tc.inlineArtifacts.some((x) => x.artifactId === art.id)) {
          tc.inlineArtifacts.push({
            artifactId: art.id,
            title: `Inspect: ${details.target || art.title}`,
            kind: art.kind,
            fileUrl: art.fileUrl || "",
          });
          scheduleRenderMessages(false);
        }
      }
    });
  }

  if (createdArtifacts.length > 0) {
    tc.inlineArtifacts = createdArtifacts;
  }
}

// ---------------------------------------------------------------------------
// Conversation Rendering
// ---------------------------------------------------------------------------
function updateEmptyStateVisibility() {
  const hasMessages = appState.turns.length > 0;
  el.welcomeView.classList.toggle("hidden", hasMessages);
  el.messagesList.classList.toggle("hidden", !hasMessages);
}

function getToolGlyph(name) {
  const map = {
    web_search: "W",
    web_fetch: "F",
    fetch_github: "G",
    run_python: "Py",
    render_artifact: "UI",
    workspace_tree: "Tr",
    memory_save: "M+",
    memory_recall: "M",
    memory_read: "M",
    memory_write: "M+",
    system_info: "Sys",
    update_plan: "Pl",
    git_inspect: "Git",
    inspect_visual: "VIS",
    verify_code: "QA",
    bash: "$",
    read: "R",
    write: "W+",
    edit: "E",
  };
  return map[name] || "T";
}

function summarizeToolArgs(name, args) {
  if (!args || typeof args !== "object") return "";
  if (args.title) return String(args.title);
  if (args.target) return `${args.target}${args.viewport ? ` · ${args.viewport}` : ""}`;
  if (args.goal) return String(args.goal);
  if (args.path || args.file_path) return String(args.path || args.file_path);
  if (args.command) return String(args.command);
  if (args.action && name === "git_inspect") return String(args.action);
  if (args.query) return `"${args.query}"`;
  if (args.url) return String(args.url);
  if (args.code && name === "run_python") return String(args.code).split("\n")[0].slice(0, 60);
  const firstVal = Object.values(args)[0];
  if (typeof firstVal === "string") return firstVal.slice(0, 64);
  return "";
}

function computeUnifiedLineDiff(oldStr, newStr) {
  const oldLines = String(oldStr ?? "").replace(/\r\n?/g, "\n").split("\n");
  const newLines = String(newStr ?? "").replace(/\r\n?/g, "\n").split("\n");

  if (oldLines.length * newLines.length > 40000) {
    const lines = [
      ...oldLines.map((text) => ({ type: "del", text })),
      ...newLines.map((text) => ({ type: "add", text })),
    ];
    return { lines, adds: newLines.length, dels: oldLines.length };
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = oldLines[i] === newLines[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const raw = [];
  let i = 0;
  let j = 0;
  let adds = 0;
  let dels = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      raw.push({ type: "ctx", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: "del", text: oldLines[i] });
      dels += 1;
      i += 1;
    } else {
      raw.push({ type: "add", text: newLines[j] });
      adds += 1;
      j += 1;
    }
  }
  while (i < m) {
    raw.push({ type: "del", text: oldLines[i] });
    dels += 1;
    i += 1;
  }
  while (j < n) {
    raw.push({ type: "add", text: newLines[j] });
    adds += 1;
    j += 1;
  }
  return { lines: raw, adds, dels };
}

function renderEditDiffHtml(tc) {
  const args = tc.args || {};
  const pairs = [];
  if (Array.isArray(args.edits) && args.edits.length > 0) {
    for (const item of args.edits) {
      if (!item || typeof item !== "object") continue;
      const o = item.oldText ?? item.old_string ?? item.target ?? item.Target;
      const n = item.newText ?? item.new_string ?? item.replacement ?? item.Replacement;
      if (typeof o === "string" || typeof n === "string") {
        pairs.push({ oldText: o || "", newText: n || "" });
      }
    }
  } else {
    const oldText = args.oldText ?? args.old_string;
    const newText = args.newText ?? args.new_string;
    if (typeof oldText === "string" || typeof newText === "string") {
      pairs.push({ oldText: oldText || "", newText: newText || "" });
    }
  }
  if (pairs.length === 0) return "";

  const filePath = args.path || args.file_path || "file";
  let totalAdds = 0;
  let totalDels = 0;
  const blocksHtml = pairs
    .map((p, idx) => {
      const diff = computeUnifiedLineDiff(p.oldText, p.newText);
      totalAdds += diff.adds;
      totalDels += diff.dels;
      const sep =
        idx > 0
          ? `<div class="diff-line ctx"><span class="diff-gutter">…</span><span class="diff-code"> </span></div>`
          : "";
      const rows = diff.lines
        .map((l) => {
          const sign = l.type === "add" ? "+" : l.type === "del" ? "-" : " ";
          return `<div class="diff-line ${l.type}"><span class="diff-gutter">${sign}</span><span class="diff-code">${escapeHtml(l.text || " ")}</span></div>`;
        })
        .join("");
      return sep + rows;
    })
    .join("");

  return `
    <div class="diff-card">
      <div class="diff-head">
        <span class="diff-file-path mono">${escapeHtml(filePath)}</span>
        <span class="diff-stats mono">
          <span class="diff-add-stat">+${totalAdds}</span>
          <span class="diff-del-stat">-${totalDels}</span>
        </span>
      </div>
      <div class="diff-view mono">${blocksHtml}</div>
    </div>
  `;
}

function renderWritePreviewHtml(tc) {
  const args = tc.args || {};
  if (typeof args.content !== "string") return "";
  const filePath = args.path || args.file_path || "file";
  const ext = (filePath.split(".").pop() || "").toLowerCase();
  const lineCount = args.content ? args.content.replace(/\r\n?/g, "\n").split("\n").length : 0;
  const sizeLabel = formatBytes(new Blob([args.content]).size);
  const previewCode = args.content.length > 16000 ? `${args.content.slice(0, 16000)}\n... [truncated]` : args.content;

  return `
    <details class="write-preview-details" open>
      <summary class="write-preview-summary">
        <span class="diff-file-path mono">${escapeHtml(filePath)}</span>
        <span class="muted-sm mono">${lineCount} lines · ${escapeHtml(sizeLabel)}</span>
      </summary>
      <pre class="write-preview-pre mono"><code>${highlightCode(previewCode, ext)}</code></pre>
    </details>
  `;
}

function renderToolCardHtml(tc) {
  const statusBadge =
    tc.status === "running"
      ? `<span class="tool-badge tool-badge-running">Running</span>`
      : tc.isError
        ? `<span class="tool-badge tool-badge-err">Error${tc.durationMs != null ? ` · ${formatDuration(tc.durationMs)}` : ""}</span>`
        : `<span class="tool-badge tool-badge-ok">Done${tc.durationMs != null ? ` · ${formatDuration(tc.durationMs)}` : ""}</span>`;

  const argPreview = summarizeToolArgs(tc.name, tc.args);
  const editDiffHtml = tc.name === "edit" ? renderEditDiffHtml(tc) : "";
  const writePreviewHtml = tc.name === "write" ? renderWritePreviewHtml(tc) : "";
  const argsJson = !editDiffHtml && !writePreviewHtml && tc.args ? JSON.stringify(tc.args, null, 2) : "";
  const output = tc.resultText || tc.partialText || "";

  const inlineArtifactsHtml =
    Array.isArray(tc.inlineArtifacts) && tc.inlineArtifacts.length > 0
      ? `<div class="tool-inline-artifacts">${tc.inlineArtifacts
          .map(
            (a) => `
          <button type="button" class="tool-inline-thumb js-open-artifact" data-artifact-id="${escapeHtml(a.artifactId)}">
            ${a.fileUrl ? `<img src="${escapeHtml(a.fileUrl)}" alt="${escapeHtml(a.title)}" />` : ""}
            <span class="mono">Open ${escapeHtml(a.title)}</span>
          </button>
        `,
          )
          .join("")}</div>`
      : "";

  const isOpen = typeof tc.userOpen === "boolean" ? tc.userOpen : tc.status === "running";
  return `
    <details class="tool-card" data-tool-id="${escapeHtml(tc.toolCallId)}" ${isOpen ? "open" : ""}>
      <summary class="tool-summary">
        <span class="tool-summary-left">
          <span class="tool-glyph mono">${escapeHtml(getToolGlyph(tc.name))}</span>
          <span class="tool-name mono">${escapeHtml(tc.name)}</span>
          <span class="tool-args-preview mono">${escapeHtml(argPreview)}</span>
        </span>
        <span class="tool-summary-right">${statusBadge}</span>
      </summary>
      <div class="tool-body">
        ${editDiffHtml}
        ${writePreviewHtml}
        ${argsJson ? `<div class="tool-section-label">Arguments</div><pre class="tool-pre mono">${escapeHtml(argsJson)}</pre>` : ""}
        ${output ? `<div class="tool-section-label">Output</div><pre class="tool-pre mono">${escapeHtml(output)}</pre>` : ""}
        ${inlineArtifactsHtml}
      </div>
    </details>
  `;
}

function parseDisplayUserText(rawText) {
  const attachedFiles = [];
  let modeLabel = "";
  let cleanedText = String(rawText || "").replace(/^\[Mode:\s*([A-Za-z]+)\s*—[^\]]*\]\s*/i, (_m, mode) => {
    modeLabel = mode;
    return "";
  });
  cleanedText = cleanedText.replace(
    /<attached_file\s+name="([^"]+)">\n?([\s\S]*?)\n?<\/attached_file>\n*/g,
    (_m, name) => {
      attachedFiles.push(name);
      return "";
    },
  ).trim();
  return { modeLabel, attachedFiles, cleanedText };
}

function renderTurnHtml(turn) {
  if (turn.role === "user") {
    const { modeLabel, attachedFiles, cleanedText } = parseDisplayUserText(turn.text || "");
    const modeHtml = modeLabel
      ? `<div class="msg-mode-tag mono">${escapeHtml(modeLabel)} Mode</div>`
      : "";
    const filesHtml =
      attachedFiles.length > 0
        ? `<div class="msg-user-files">${attachedFiles.map((n) => `<span class="msg-file-tag mono">📄 ${escapeHtml(n)}</span>`).join("")}</div>`
        : "";
    const imgsHtml =
      Array.isArray(turn.images) && turn.images.length > 0
        ? `<div class="msg-user-images">${turn.images
            .map(
              (img) =>
                `<img src="data:${escapeHtml(img.mimeType)};base64,${img.data}" alt="User attachment" class="js-lightbox-img" />`,
            )
            .join("")}</div>`
        : "";
    return `
      <div class="msg-row" data-turn-id="${escapeHtml(turn.id)}">
        <div class="msg-user-wrap">
          <div class="msg-user">
            ${modeHtml}
            ${filesHtml}
            <div class="msg-user-text">${escapeHtml(cleanedText || turn.text || "")}</div>
            ${imgsHtml}
          </div>
          <div class="msg-hover-bar">
            <button type="button" class="btn-ghost-xs js-edit-resend" data-turn-id="${escapeHtml(turn.id)}" title="Edit and resend this prompt">Edit &amp; Resend</button>
          </div>
        </div>
      </div>
    `;
  }

  const thinkingElapsed = turn.thinkingElapsedMs ? ` · ${formatDuration(turn.thinkingElapsedMs)}` : "";
  const thinkingTokEst = turn.thinking ? `~${Math.max(1, Math.round(turn.thinking.length / 4))} tok` : "";
  const thinkingLabel = `${turn.streaming && !turn.text ? "Reasoning..." : "Reasoning"}${thinkingElapsed}`;
  const thinkingMeta = `${thinkingTokEst} · ${turn.thinking ? turn.thinking.length : 0} chars`;
  const thinkingHtml = turn.thinking
    ? `
      <details class="thinking-card" data-thinking-turn="${escapeHtml(turn.id)}" ${turn.thinkingCollapsed ? "" : "open"}>
        <summary class="thinking-summary">
          <span class="thinking-title-left">
            <svg class="thinking-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M4.2 2.5L7.8 6L4.2 9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="thinking-title-text">${escapeHtml(thinkingLabel)}</span>
          </span>
          <span class="muted-sm mono thinking-meta-text">${escapeHtml(thinkingMeta)}</span>
        </summary>
        <div class="thinking-body mono">${escapeHtml(turn.thinking)}</div>
      </details>
    `
    : "";

  const toolsHtml = Array.isArray(turn.toolCalls)
    ? turn.toolCalls.map((tc) => renderToolCardHtml(tc)).join("")
    : "";

  const bodyHtml = turn.text ? `<div class="md-body">${renderMarkdown(turn.text, turn.id)}</div>` : "";
  const errHtml = turn.errorMessage ? `<div class="msg-error-box">${escapeHtml(turn.errorMessage)}</div>` : "";

  const usageOut = turn.usage?.output || turn.estimatedTokens || 0;
  const speedPart =
    turn.speedTokPerSec > 0
      ? `${turn.speedTokPerSec} tok/s${turn.speedEstimated ? " (est.)" : " (measured)"}`
      : "";
  const durPart = turn.durationMs > 0 ? formatDuration(turn.durationMs) : "";
  const tokPart = usageOut > 0 ? `${usageOut} tokens${turn.usage?.output ? "" : " (est.)"}` : "";
  const metaParts = [speedPart, tokPart, durPart].filter(Boolean).join(" · ");

  const footerHtml =
    metaParts && !turn.streaming
      ? `<div class="msg-footer mono"><span>${escapeHtml(metaParts)}</span><span>${escapeHtml(appState.activeModel?.id || "qwen4-35b-a3b")}</span></div>`
      : "";

  return `
    <div class="msg-row" data-turn-id="${escapeHtml(turn.id)}">
      <article class="msg-assistant">
        <div class="msg-assistant-head">
          <span class="msg-role-label">
            <span class="role-pip"></span>
            <span>Pi Agent</span>
          </span>
          <span class="msg-assistant-head-right">
            ${turn.streaming ? `<span class="streaming-badge mono">Streaming...</span>` : ""}
            ${!turn.streaming && turn.text ? `<button type="button" class="btn-ghost-xs msg-hover-bar js-copy-turn-md" data-turn-id="${escapeHtml(turn.id)}" title="Copy Markdown response">Copy MD</button>` : ""}
          </span>
        </div>
        <div class="turn-thinking-slot">${thinkingHtml}</div>
        <div class="turn-tools-slot">${toolsHtml}</div>
        <div class="turn-body-slot">${bodyHtml}</div>
        <div class="turn-error-slot">${errHtml}</div>
        <div class="turn-footer-slot">${footerHtml}</div>
      </article>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Smart Sticky Scroll & Incremental In-Place Turn Patching
// ---------------------------------------------------------------------------
let chatPinnedToBottom = true;
let lastProgrammaticScrollTop = -1;
let renderTimer = null;
let renderRafId = null;
let pendingScrollToBottom = false;
let lastRenderAt = 0;
const STREAM_RENDER_INTERVAL_MS = 48;

function isChatNearBottom(threshold = 72) {
  const sc = el.chatScroll;
  if (!sc) return true;
  return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= threshold;
}

function updateScrollBottomBtn() {
  if (!el.scrollBottomBtn || !el.chatScroll) return;
  const hasOverflow = el.chatScroll.scrollHeight > el.chatScroll.clientHeight + 90;
  const shouldShow = !chatPinnedToBottom && hasOverflow && appState.turns.length > 0;
  el.scrollBottomBtn.classList.toggle("hidden", !shouldShow);
}

function scrollChatToBottom(force = false) {
  if (!el.chatScroll) return;
  if (force) chatPinnedToBottom = true;
  if (!chatPinnedToBottom) {
    updateScrollBottomBtn();
    return;
  }
  el.chatScroll.scrollTop = el.chatScroll.scrollHeight;
  lastProgrammaticScrollTop = el.chatScroll.scrollTop;
  updateScrollBottomBtn();
}

function createElementFromHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

function setDetailsOpenProgrammatically(det, openVal) {
  if (!det || det.open === openVal) return;
  det.dataset.progOpen = openVal ? "1" : "0";
  det.open = openVal;
}

function patchToolCardElement(existingDet, tc) {
  const freshDet = createElementFromHtml(renderToolCardHtml(tc));
  if (!freshDet) return;
  const oldPreview = existingDet.querySelector(".tool-args-preview");
  const newPreview = freshDet.querySelector(".tool-args-preview");
  if (oldPreview && newPreview && oldPreview.textContent !== newPreview.textContent) {
    oldPreview.textContent = newPreview.textContent;
  }
  const oldRight = existingDet.querySelector(".tool-summary-right");
  const newRight = freshDet.querySelector(".tool-summary-right");
  if (oldRight && newRight && oldRight.innerHTML !== newRight.innerHTML) {
    oldRight.innerHTML = newRight.innerHTML;
  }
  const oldBody = existingDet.querySelector(".tool-body");
  const newBody = freshDet.querySelector(".tool-body");
  if (oldBody && newBody && oldBody.innerHTML !== newBody.innerHTML) {
    oldBody.innerHTML = newBody.innerHTML;
  }
  if (typeof tc.userOpen === "boolean") {
    setDetailsOpenProgrammatically(existingDet, tc.userOpen);
  }
}

function patchAssistantRow(row, turn) {
  const headRight = row.querySelector(".msg-assistant-head-right");
  if (headRight) {
    const nextHeadHtml = `${turn.streaming ? `<span class="streaming-badge mono">Streaming...</span>` : ""}${!turn.streaming && turn.text ? `<button type="button" class="btn-ghost-xs msg-hover-bar js-copy-turn-md" data-turn-id="${escapeHtml(turn.id)}" title="Copy Markdown response">Copy MD</button>` : ""}`;
    if (headRight.dataset.renderKey !== nextHeadHtml) {
      headRight.dataset.renderKey = nextHeadHtml;
      headRight.innerHTML = nextHeadHtml;
    }
  }

  const thinkSlot = row.querySelector(".turn-thinking-slot");
  if (thinkSlot) {
    if (turn.thinking) {
      const thinkingElapsed = turn.thinkingElapsedMs ? ` · ${formatDuration(turn.thinkingElapsedMs)}` : "";
      const thinkingTokEst = `~${Math.max(1, Math.round(turn.thinking.length / 4))} tok`;
      const thinkingLabel = `${turn.streaming && !turn.text ? "Reasoning..." : "Reasoning"}${thinkingElapsed}`;
      const thinkingMeta = `${thinkingTokEst} · ${turn.thinking.length} chars`;

      let thinkDet = thinkSlot.querySelector("details.thinking-card");
      if (!thinkDet) {
        thinkDet = createElementFromHtml(`
          <details class="thinking-card" data-thinking-turn="${escapeHtml(turn.id)}" ${turn.thinkingCollapsed ? "" : "open"}>
            <summary class="thinking-summary">
              <span class="thinking-title-left">
                <svg class="thinking-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path d="M4.2 2.5L7.8 6L4.2 9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <span class="thinking-title-text">${escapeHtml(thinkingLabel)}</span>
              </span>
              <span class="muted-sm mono thinking-meta-text">${escapeHtml(thinkingMeta)}</span>
            </summary>
            <div class="thinking-body mono"></div>
          </details>
        `);
        thinkSlot.innerHTML = "";
        thinkSlot.appendChild(thinkDet);
      }

      const titleEl = thinkDet.querySelector(".thinking-title-text");
      if (titleEl && titleEl.textContent !== thinkingLabel) titleEl.textContent = thinkingLabel;
      const metaEl = thinkDet.querySelector(".thinking-meta-text");
      if (metaEl && metaEl.textContent !== thinkingMeta) metaEl.textContent = thinkingMeta;

      const bodyEl = thinkDet.querySelector(".thinking-body");
      if (bodyEl && bodyEl.textContent !== turn.thinking) {
        const wasBodyPinned = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight <= 28;
        bodyEl.textContent = turn.thinking;
        if (thinkDet.open && wasBodyPinned && turn.streaming) {
          bodyEl.scrollTop = bodyEl.scrollHeight;
        }
      }

      const desiredOpen = !turn.thinkingCollapsed;
      if (thinkDet.open !== desiredOpen) {
        setDetailsOpenProgrammatically(thinkDet, desiredOpen);
      }
    } else if (thinkSlot.childElementCount > 0) {
      thinkSlot.innerHTML = "";
    }
  }

  const toolsSlot = row.querySelector(".turn-tools-slot");
  if (toolsSlot) {
    const toolCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    const wantedIds = new Set(toolCalls.map((tc) => tc.toolCallId));
    for (const child of Array.from(toolsSlot.children)) {
      if (!wantedIds.has(child.dataset.toolId)) child.remove();
    }
    for (const tc of toolCalls) {
      const existing = toolsSlot.querySelector(`details.tool-card[data-tool-id="${CSS.escape(tc.toolCallId)}"]`);
      if (existing) {
        patchToolCardElement(existing, tc);
      } else {
        const created = createElementFromHtml(renderToolCardHtml(tc));
        if (created) toolsSlot.appendChild(created);
      }
    }
  }

  const bodySlot = row.querySelector(".turn-body-slot");
  if (bodySlot) {
    const prevText = bodySlot.dataset.rawText ?? "";
    const nextText = turn.text || "";
    if (prevText !== nextText) {
      bodySlot.dataset.rawText = nextText;
      if (nextText) {
        let mdEl = bodySlot.querySelector(".md-body");
        if (!mdEl) {
          mdEl = document.createElement("div");
          mdEl.className = "md-body";
          bodySlot.innerHTML = "";
          bodySlot.appendChild(mdEl);
        }
        mdEl.innerHTML = renderMarkdown(nextText, turn.id);
      } else {
        bodySlot.innerHTML = "";
      }
    }
  }

  const errSlot = row.querySelector(".turn-error-slot");
  if (errSlot) {
    const nextErr = turn.errorMessage || "";
    if ((errSlot.dataset.rawErr ?? "") !== nextErr) {
      errSlot.dataset.rawErr = nextErr;
      errSlot.innerHTML = nextErr ? `<div class="msg-error-box">${escapeHtml(nextErr)}</div>` : "";
    }
  }

  const footerSlot = row.querySelector(".turn-footer-slot");
  if (footerSlot) {
    const usageOut = turn.usage?.output || turn.estimatedTokens || 0;
    const speedPart =
      turn.speedTokPerSec > 0
        ? `${turn.speedTokPerSec} tok/s${turn.speedEstimated ? " (est.)" : " (measured)"}`
        : "";
    const durPart = turn.durationMs > 0 ? formatDuration(turn.durationMs) : "";
    const tokPart = usageOut > 0 ? `${usageOut} tokens${turn.usage?.output ? "" : " (est.)"}` : "";
    const metaParts = [speedPart, tokPart, durPart].filter(Boolean).join(" · ");
    const footerHtml =
      metaParts && !turn.streaming
        ? `<div class="msg-footer mono"><span>${escapeHtml(metaParts)}</span><span>${escapeHtml(appState.activeModel?.id || "qwen4-35b-a3b")}</span></div>`
        : "";
    if ((footerSlot.dataset.renderKey ?? "") !== footerHtml) {
      footerSlot.dataset.renderKey = footerHtml;
      footerSlot.innerHTML = footerHtml;
    }
  }
}

function flushScheduledRender() {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (renderRafId) {
    cancelAnimationFrame(renderRafId);
    renderRafId = null;
  }
  const shouldScroll = pendingScrollToBottom;
  pendingScrollToBottom = false;
  lastRenderAt = performance.now();
  renderAllMessages(shouldScroll, false);
}

function scheduleRenderMessages(scrollToBottom = true, immediate = false) {
  pendingScrollToBottom = pendingScrollToBottom || scrollToBottom;
  if (immediate) {
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
    if (!renderRafId) {
      renderRafId = requestAnimationFrame(flushScheduledRender);
    }
    return;
  }
  if (renderTimer || renderRafId) return;
  const elapsed = performance.now() - lastRenderAt;
  if (elapsed >= STREAM_RENDER_INTERVAL_MS) {
    renderRafId = requestAnimationFrame(flushScheduledRender);
  } else {
    renderTimer = setTimeout(() => {
      renderTimer = null;
      if (!renderRafId) {
        renderRafId = requestAnimationFrame(flushScheduledRender);
      }
    }, Math.max(8, STREAM_RENDER_INTERVAL_MS - elapsed));
  }
}

function renderAllMessages(scrollToBottom = false, forceFullRebuild = false) {
  updateEmptyStateVisibility();

  if (forceFullRebuild || appState.turns.length === 0) {
    el.messagesList.innerHTML = "";
  }

  const wantedTurnIds = new Set(appState.turns.map((t) => t.id));
  const existingRows = new Map();
  for (const child of Array.from(el.messagesList.children)) {
    const tid = child.dataset?.turnId;
    if (!tid || !wantedTurnIds.has(tid)) {
      child.remove();
    } else {
      existingRows.set(tid, child);
    }
  }

  for (const turn of appState.turns) {
    const existing = existingRows.get(turn.id);
    if (!existing) {
      const row = createElementFromHtml(renderTurnHtml(turn));
      if (row) {
        if (turn.role === "assistant") {
          const bodySlot = row.querySelector(".turn-body-slot");
          if (bodySlot) bodySlot.dataset.rawText = turn.text || "";
          const errSlot = row.querySelector(".turn-error-slot");
          if (errSlot) errSlot.dataset.rawErr = turn.errorMessage || "";
        }
        el.messagesList.appendChild(row);
      }
    } else if (turn.role === "assistant") {
      patchAssistantRow(existing, turn);
    } else if (turn.role === "user") {
      const textEl = existing.querySelector(".msg-user-text");
      const { cleanedText } = parseDisplayUserText(turn.text || "");
      const display = cleanedText || turn.text || "";
      if (textEl && textEl.textContent !== display) {
        textEl.textContent = display;
      }
    }
  }

  if (scrollToBottom) {
    scrollChatToBottom(forceFullRebuild);
  } else {
    updateScrollBottomBtn();
  }
}

// ---------------------------------------------------------------------------
// Hydrating History from Pi get_messages
// ---------------------------------------------------------------------------
function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

function hydrateTurnsFromMessages(messages) {
  appState.turns = [];
  appState.toolMap.clear();
  appState.artifacts = [];
  appState.activeArtifactId = null;
  appState.consoleLogs.clear();

  let currentAssistantTurn = null;

  for (const msg of messages || []) {
    if (msg.role === "user") {
      currentAssistantTurn = null;
      const images = Array.isArray(msg.content) ? msg.content.filter((c) => c?.type === "image") : [];
      appState.turns.push({
        id: uid("turn"),
        role: "user",
        text: extractTextFromContent(msg.content),
        images,
      });
    } else if (msg.role === "assistant") {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const thinking = blocks
        .filter((b) => b?.type === "thinking" && b.thinking)
        .map((b) => b.thinking)
        .join("\n\n");
      const text = blocks
        .filter((b) => b?.type === "text" && b.text)
        .map((b) => b.text)
        .join("\n");
      const toolCalls = blocks
        .filter((b) => b?.type === "toolCall")
        .map((b) => {
          const tc = {
            toolCallId: b.id || uid("tc"),
            name: b.name || "tool",
            args: b.arguments || {},
            partialText: "",
            resultText: "",
            isError: false,
            durationMs: null,
            status: "done",
          };
          appState.toolMap.set(tc.toolCallId, tc);
          return tc;
        });

      const turn = {
        id: uid("turn"),
        role: "assistant",
        thinking,
        thinkingCollapsed: Boolean(thinking && text),
        text,
        toolCalls,
        usage: msg.usage || null,
        errorMessage: msg.errorMessage || null,
        streaming: false,
      };
      currentAssistantTurn = turn;
      appState.turns.push(turn);
      scanAndRegisterTurnArtifacts(turn, false);
    } else if (msg.role === "toolResult" && msg.toolCallId) {
      const tc = appState.toolMap.get(msg.toolCallId);
      if (tc) {
        tc.resultText = extractTextFromContent(msg.content);
        tc.isError = Boolean(msg.isError);
        tc.status = "done";
        captureToolEndArtifacts(tc, { result: { details: msg.details } });
      } else if (currentAssistantTurn) {
        currentAssistantTurn.toolCalls.push({
          toolCallId: msg.toolCallId,
          name: msg.toolName || "tool",
          args: {},
          resultText: extractTextFromContent(msg.content),
          isError: Boolean(msg.isError),
          status: "done",
        });
      }
    }
  }

  renderAllMessages(true, true);
  renderArtifactPanel();
}

// ---------------------------------------------------------------------------
// Pi RPC Event Stream Handling (SSE)
// ---------------------------------------------------------------------------
function ensureActiveAssistantTurn() {
  let turn = appState.turns.find((t) => t.id === appState.activeTurnId && t.role === "assistant");
  if (!turn) {
    turn = {
      id: uid("turn"),
      role: "assistant",
      thinking: "",
      thinkingStartedAt: null,
      thinkingElapsedMs: 0,
      thinkingCollapsed: false,
      text: "",
      toolCalls: [],
      usage: null,
      startedAt: Date.now(),
      firstTokenAt: null,
      durationMs: 0,
      speedTokPerSec: 0,
      speedEstimated: true,
      estimatedTokens: 0,
      errorMessage: null,
      streaming: true,
    };
    appState.activeTurnId = turn.id;
    appState.turns.push(turn);
  }
  return turn;
}

function handlePiEvent(record) {
  switch (record.type) {
    case "agent_start": {
      setStreamingState(true);
      break;
    }

    case "message_start": {
      const msg = record.message;
      if (!msg) break;
      if (msg.role === "user") {
        const last = appState.turns[appState.turns.length - 1];
        const msgText = extractTextFromContent(msg.content);
        if (last && last.role === "user" && last.optimistic) {
          last.optimistic = false;
          last.text = msgText || last.text;
        } else {
          appState.turns.push({
            id: uid("turn"),
            role: "user",
            text: msgText,
            images: Array.isArray(msg.content) ? msg.content.filter((c) => c?.type === "image") : [],
          });
        }
        scheduleRenderMessages(true);
      } else if (msg.role === "assistant") {
        const turn = {
          id: uid("turn"),
          role: "assistant",
          thinking: "",
          thinkingStartedAt: null,
          thinkingElapsedMs: 0,
          thinkingCollapsed: false,
          text: "",
          toolCalls: [],
          usage: null,
          startedAt: Date.now(),
          firstTokenAt: null,
          durationMs: 0,
          speedTokPerSec: 0,
          speedEstimated: true,
          estimatedTokens: 0,
          errorMessage: null,
          streaming: true,
        };
        appState.activeTurnId = turn.id;
        appState.turns.push(turn);
        scheduleRenderMessages(true);
      }
      break;
    }

    case "message_update": {
      const turn = ensureActiveAssistantTurn();
      const ev = record.assistantMessageEvent;
      if (record.usage) turn.usage = record.usage;
      if (!ev) break;

      if (ev.type === "thinking_start") {
        if (!turn.thinkingStartedAt) turn.thinkingStartedAt = Date.now();
        if (!turn.firstTokenAt) turn.firstTokenAt = Date.now();
      } else if (ev.type === "thinking_delta") {
        if (!turn.thinkingStartedAt) turn.thinkingStartedAt = Date.now();
        if (!turn.firstTokenAt) turn.firstTokenAt = Date.now();
        turn.thinking += ev.delta || "";
        turn.thinkingElapsedMs = Date.now() - turn.thinkingStartedAt;
      } else if (ev.type === "thinking_end") {
        if (typeof ev.content === "string") turn.thinking = ev.content;
        if (turn.thinkingStartedAt) {
          turn.thinkingElapsedMs = Date.now() - turn.thinkingStartedAt;
        }
      } else if (ev.type === "text_start") {
        if (!turn.firstTokenAt) turn.firstTokenAt = Date.now();
        if (turn.thinking && !turn.thinkingUserToggled && !turn.thinkingCollapsed) {
          turn.thinkingCollapsed = true;
        }
      } else if (ev.type === "text_delta") {
        if (!turn.firstTokenAt) turn.firstTokenAt = Date.now();
        turn.text += ev.delta || "";
      } else if (ev.type === "text_end") {
        if (typeof ev.content === "string") turn.text = ev.content;
        scanAndRegisterTurnArtifacts(turn, true);
      }

      scheduleRenderMessages(true, ev.type === "text_end" || ev.type === "thinking_end");
      break;
    }

    case "message_end": {
      const msg = record.message;
      if (!msg || msg.role !== "assistant") break;
      const turn = ensureActiveAssistantTurn();
      const blocks = Array.isArray(msg.content) ? msg.content : [];

      const finalThinking = blocks
        .filter((b) => b?.type === "thinking" && b.thinking)
        .map((b) => b.thinking)
        .join("\n\n");
      const finalText = blocks
        .filter((b) => b?.type === "text" && b.text)
        .map((b) => b.text)
        .join("\n");

      if (finalThinking) turn.thinking = finalThinking;
      if (finalText) turn.text = finalText;
      if (turn.thinking && turn.text && !turn.thinkingUserToggled) turn.thinkingCollapsed = true;

      turn.usage = msg.usage || turn.usage;
      turn.errorMessage = msg.errorMessage || null;
      turn.streaming = false;

      const now = Date.now();
      const baseTime = turn.firstTokenAt || turn.startedAt || now;
      turn.durationMs = Math.max(0, now - (turn.startedAt || now));
      const genSec = Math.max(0.08, (now - baseTime) / 1000);
      const totalChars = (turn.text?.length || 0) + (turn.thinking?.length || 0);
      const outTok = turn.usage?.output > 0 ? turn.usage.output : Math.round(totalChars / 4);
      turn.estimatedTokens = outTok;
      turn.speedEstimated = !(turn.usage?.output > 0);
      turn.speedTokPerSec = outTok > 0 ? Number((outTok / genSec).toFixed(1)) : 0;

      scanAndRegisterTurnArtifacts(turn, true);
      scheduleRenderMessages(true, true);
      refreshStateMeta();
      break;
    }

    case "tool_execution_start": {
      const turn = ensureActiveAssistantTurn();
      let tc = appState.toolMap.get(record.toolCallId);
      if (!tc) {
        tc = {
          toolCallId: record.toolCallId || uid("tc"),
          name: record.toolName || "tool",
          args: record.args || {},
          partialText: "",
          resultText: "",
          isError: false,
          durationMs: null,
          status: "running",
        };
        appState.toolMap.set(tc.toolCallId, tc);
        turn.toolCalls.push(tc);
      } else {
        tc.status = "running";
        tc.args = record.args || tc.args;
      }
      if (tc.name === "update_plan") {
        const plan = extractPlanFromTool(tc.args, null);
        if (plan) {
          appState.taskPlan = plan;
          renderTaskPlanBar();
        }
      }
      scheduleRenderMessages(true);
      break;
    }

    case "tool_execution_update": {
      const tc = appState.toolMap.get(record.toolCallId);
      if (tc) {
        tc.partialText = extractTextFromContent(record.partialResult?.content);
        if (tc.name === "update_plan") {
          const plan = extractPlanFromTool(tc.args, record.partialResult?.details);
          if (plan) {
            appState.taskPlan = plan;
            renderTaskPlanBar();
          }
        }
        scheduleRenderMessages(true);
      }
      break;
    }

    case "tool_execution_end": {
      const tc = appState.toolMap.get(record.toolCallId);
      if (tc) {
        tc.resultText = extractTextFromContent(record.result?.content);
        tc.isError = Boolean(record.isError);
        tc.durationMs = typeof record.durationMs === "number" ? record.durationMs : null;
        tc.status = "done";
        captureToolEndArtifacts(tc, record);
        scheduleRenderMessages(true);

        if (!tc.isError && (tc.name === "write" || tc.name === "edit" || tc.name === "run_python")) {
          if (appState.sidebarTab === "files") loadWorkspaceTree();
        }
      }
      break;
    }

    case "thinking_level_changed": {
      updateThinkingButtons(record.level);
      break;
    }

    case "agent_settled": {
      setStreamingState(false);
      for (const t of appState.turns) t.streaming = false;
      appState.activeTurnId = null;
      scheduleRenderMessages(true, true);
      refreshStateMeta();
      if (appState.sidebarTab === "chats") loadSessions();
      break;
    }

    case "auto_retry_start": {
      showBanner(`Retrying provider request (attempt ${record.attempt}/${record.maxAttempts}): ${record.errorMessage || ""}`, 6000);
      break;
    }

    case "auto_retry_end": {
      if (record.success) {
        showBanner("Auto-retry succeeded.", 2500);
      } else {
        showBanner(`Auto-retry exhausted: ${record.finalError || "Request failed"}`, 6000);
      }
      break;
    }
  }
}

function setStreamingState(streaming) {
  appState.isStreaming = Boolean(streaming);
  el.abortBtn.classList.toggle("hidden", !appState.isStreaming);
  el.sendBtn.textContent = appState.isStreaming ? "Steer" : "Send";
  el.sendBtn.title = appState.isStreaming
    ? "Send steering instruction mid-turn (POST /api/steer)"
    : "Send prompt (Enter)";
}

function connectSSE() {
  const es = new EventSource("/api/events");

  es.addEventListener("init", (e) => {
    const data = JSON.parse(e.data);
    appState.piReady = Boolean(data.piReady);
    appState.piStatus = data.piStatus || "starting";
    if (data.cwd) updateWorkdirUI(data.cwd);
    if (data.activeProfileId) appState.activeProfileId = data.activeProfileId;
    if (typeof data.activeMaxContext === "number" && data.activeMaxContext > 0) {
      appState.activeMaxContext = data.activeMaxContext;
    }
    if (data.agentSettings) {
      appState.agentSettings = { ...appState.agentSettings, ...data.agentSettings };
      renderAgentSettingsUI();
    }
    if (Array.isArray(data.telemetry?.speedHistory)) {
      appState.telemetry.speedHistory = data.telemetry.speedHistory;
      updateTelemetryDisplay();
    }
    updatePiConnectionUI();
  });

  es.addEventListener("pi", (e) => {
    const record = JSON.parse(e.data);
    handlePiEvent(record);
  });

  es.addEventListener("telemetry", (e) => {
    const t = JSON.parse(e.data);
    let changed = false;
    if (typeof t.tokensPerSec === "number" && t.tokensPerSec > 0) {
      appState.telemetry.tokensPerSec = t.tokensPerSec;
      appState.telemetry.estimated = Boolean(t.estimated);
      changed = true;
    }
    if (Array.isArray(t.speedHistory)) {
      appState.telemetry.speedHistory = t.speedHistory;
      changed = true;
    }
    if (changed) updateTelemetryDisplay();
  });

  es.addEventListener("agent_settings", (e) => {
    const settings = JSON.parse(e.data);
    appState.agentSettings = { ...appState.agentSettings, ...settings };
    renderAgentSettingsUI();
  });

  es.addEventListener("compaction", (e) => {
    const c = JSON.parse(e.data);
    if (c.phase === "start") {
      showBanner("Compacting conversation context...", 0);
    } else if (c.phase === "end") {
      if (c.aborted) {
        showBanner("Context compaction aborted.", 3500);
      } else if (c.errorMessage) {
        showBanner(`Context compaction error: ${c.errorMessage}`, 6000);
      } else {
        const detail = c.tokensBefore && c.tokensAfter ? ` (${c.tokensBefore} -> ~${c.tokensAfter} tokens)` : "";
        showBanner(`Context compacted cleanly${detail}.`, 4500);
      }
      refreshStateMeta();
    }
  });

  es.addEventListener("pi_status", (e) => {
    const st = JSON.parse(e.data);
    appState.piStatus = st.status;
    appState.piReady = st.status === "ready";
    if (st.cwd) updateWorkdirUI(st.cwd);
    updatePiConnectionUI();
    if (st.status === "crashed") {
      showBanner("Pi RPC process exited unexpectedly — restarting automatically...", 6000);
    } else if (st.status === "ready") {
      loadInitialState();
      loadCapabilities();
    }
  });

  es.addEventListener("strata_switch", (e) => {
    const sw = JSON.parse(e.data);
    if (sw.inProgress) {
      const lastLog = sw.logs?.[sw.logs.length - 1] || `Switching to ${sw.profileId}...`;
      showBanner(`Switching Strata profile: ${lastLog}`, 0);
    } else if (sw.status === "completed") {
      showBanner(`Strata profile switched to ${sw.profileId}.`, 4500);
      pollStrataStatus();
      loadInitialState();
    } else if (sw.status === "failed") {
      showBanner(`Profile switch failed: ${sw.logs?.[sw.logs.length - 1] || "Unknown error"}`, 8000);
    }
  });

  es.addEventListener("session_reset", () => {
    appState.turns = [];
    appState.toolMap.clear();
    appState.artifacts = [];
    appState.activeArtifactId = null;
    appState.activeSessionFile = null;
    appState.consoleLogs.clear();
    appState.taskPlan = null;
    renderTaskPlanBar();
    updateContextPercent(0, 0);
    renderAllMessages(false);
    renderArtifactPanel();
    closeArtifactPanel();
    loadSessions();
  });

  es.addEventListener("extension_ui", (e) => {
    const req = JSON.parse(e.data);
    if (req.method === "notify" && req.message) {
      showBanner(req.message, 4500);
    }
  });

  es.onerror = () => {
    el.piConnLabel.textContent = "Reconnecting...";
  };
}

// ---------------------------------------------------------------------------
// State Sync & Live Hardware Telemetry
// ---------------------------------------------------------------------------
function updatePiConnectionUI() {
  if (appState.piReady) {
    el.piConnLabel.textContent = "Pi ready";
  } else if (appState.piStatus === "starting") {
    el.piConnLabel.textContent = "Pi starting...";
  } else {
    el.piConnLabel.textContent = `Pi ${appState.piStatus}`;
  }
}

function updateThinkingButtons(level) {
  appState.thinkingLevel = level || "high";
  for (const btn of el.thinkingControl.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("active", btn.dataset.level === appState.thinkingLevel);
  }
}

function updateWorkdirUI(cwd) {
  appState.cwd = cwd;
  el.sidebarWorkdirLabel.textContent = shortPathLabel(cwd);
  el.sidebarWorkdirLabel.title = cwd;
}

async function refreshStateMeta() {
  const data = await apiJson("/api/state").catch(() => null);
  if (!data?.ok) return;

  appState.piReady = Boolean(data.piReady);
  appState.piStatus = data.piStatus || "starting";
  if (data.cwd) updateWorkdirUI(data.cwd);
  if (data.defaultWorkspaceDir) appState.defaultWorkspaceDir = data.defaultWorkspaceDir;
  if (data.studioRoot) appState.studioRoot = data.studioRoot;
  if (data.strataUrl) appState.strataUrl = data.strataUrl;
  if (Array.isArray(data.profiles)) appState.profiles = data.profiles;
  if (data.activeProfileId) appState.activeProfileId = data.activeProfileId;
  if (typeof data.activeMaxContext === "number" && data.activeMaxContext > 0) {
    appState.activeMaxContext = data.activeMaxContext;
  }
  if (Array.isArray(data.availableModels)) appState.availableModels = data.availableModels;
  if (data.agentSettings) {
    appState.agentSettings = { ...appState.agentSettings, ...data.agentSettings };
    renderAgentSettingsUI();
  }
  if (Array.isArray(data.telemetry?.speedHistory)) {
    appState.telemetry.speedHistory = data.telemetry.speedHistory;
  }

  if (data.state) {
    appState.activeModel = data.state.model || null;
    if (data.state.sessionFile) appState.activeSessionFile = data.state.sessionFile;
    updateThinkingButtons(data.state.thinkingLevel || "high");
    setStreamingState(Boolean(data.state.isStreaming));
  }

  if (data.stats?.contextUsage) {
    updateContextPercent(data.stats.contextUsage.percent, data.stats.contextUsage.tokens);
  } else if (typeof data.usedTokens === "number") {
    const pct = appState.activeMaxContext > 0 ? (data.usedTokens / appState.activeMaxContext) * 100 : 0;
    updateContextPercent(pct, data.usedTokens);
  }

  renderProfilePicker();
  updatePiConnectionUI();
  updateTelemetryDisplay();
  return data;
}

async function loadInitialState() {
  const data = await refreshStateMeta();
  if (data && Array.isArray(data.messages) && appState.turns.length === 0 && data.messages.length > 0) {
    hydrateTurnsFromMessages(data.messages);
  }
  loadSessions();
  loadWorkspaceTree();
}

async function pollStrataStatus() {
  const data = await apiJson("/api/strata/status").catch(() => null);
  if (!data?.ok) return;

  appState.strataOnline = Boolean(data.strata?.online);
  appState.gpu = data.gpu || null;
  appState.system = data.system || null;
  if (data.activeProfileId) appState.activeProfileId = data.activeProfileId;
  if (typeof data.activeMaxContext === "number" && data.activeMaxContext > 0) {
    appState.activeMaxContext = data.activeMaxContext;
  }
  if (Array.isArray(data.profiles)) {
    appState.profiles = data.profiles;
  }
  if (data.agentSettings) {
    appState.agentSettings = { ...appState.agentSettings, ...data.agentSettings };
    renderAgentSettingsUI();
  }

  el.strataDot.classList.remove("dot-online", "dot-offline", "dot-busy");
  if (data.switching?.inProgress) {
    el.strataDot.classList.add("dot-busy");
  } else if (appState.strataOnline) {
    el.strataDot.classList.add("dot-online");
  } else {
    el.strataDot.classList.add("dot-offline");
  }

  updateTelemetryDisplay();
}

// ---------------------------------------------------------------------------
// Actions: Compact, Export Markdown, Rename Session
// ---------------------------------------------------------------------------
async function compactContext() {
  showBanner("Compacting conversation context...", 0);
  const res = await apiJson("/api/compact", {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    showBanner(`Compaction failed: ${res.error || "Unknown error"}`, 6000);
    return;
  }
  const before = res.data?.tokensBefore;
  const after = res.data?.estimatedTokensAfter;
  const detail = before && after ? ` (${before} -> ~${after} tokens)` : "";
  showBanner(`Context compacted cleanly${detail}.`, 4500);
  refreshStateMeta();
}

function exportConversationMarkdown() {
  if (appState.turns.length === 0) {
    showBanner("Nothing to export yet — start a conversation first.", 3000);
    return;
  }

  const lines = [
    `# Qwen4 Strata Studio Session Export`,
    ``,
    `- **Date:** ${new Date().toISOString()}`,
    `- **Model:** ${appState.activeModel?.id || "qwen4-35b-a3b"}`,
    `- **Thinking:** ${appState.thinkingLevel}`,
    `- **Workspace:** ${appState.cwd}`,
    ``,
    `---`,
    ``,
  ];

  for (const turn of appState.turns) {
    if (turn.role === "user") {
      lines.push(`## User`, ``, turn.text || "", ``);
    } else {
      lines.push(`## Pi Agent`, ``);
      if (turn.thinking) {
        lines.push(`<details><summary>Reasoning</summary>`, ``, "```text", turn.thinking, "```", ``, `</details>`, ``);
      }
      if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
        for (const tc of turn.toolCalls) {
          lines.push(`**Tool: \`${tc.name}\`** (${tc.isError ? "error" : "done"})`, ``);
        }
      }
      if (turn.text) lines.push(turn.text, ``);
    }
  }

  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `strata-session-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`;
  a.click();
  URL.revokeObjectURL(url);
  showBanner("Exported conversation as Markdown.", 3000);
}

// ---------------------------------------------------------------------------
// Slash Command & Skill Autocomplete Popover
// ---------------------------------------------------------------------------
function updateSlashPopover() {
  const val = el.promptInput.value;
  const cursor = el.promptInput.selectionStart ?? val.length;
  const beforeCursor = val.slice(0, cursor);
  const match = beforeCursor.match(/(^|\s)(\/[a-zA-Z0-9_:-]*)$/);

  if (!match) {
    closeSlashPopover();
    return;
  }

  const needle = match[2].toLowerCase();
  const matches = appState.capabilities.slashCommands.filter((c) =>
    c.command.toLowerCase().includes(needle),
  );

  if (matches.length === 0) {
    closeSlashPopover();
    return;
  }

  appState.slashMatches = matches.slice(0, 10);
  appState.slashActiveIdx = Math.min(appState.slashActiveIdx, appState.slashMatches.length - 1);
  appState.slashOpen = true;
  renderSlashPopover();
}

function closeSlashPopover() {
  appState.slashOpen = false;
  appState.slashMatches = [];
  appState.slashActiveIdx = 0;
  el.slashPopover.classList.add("hidden");
}

function renderSlashPopover() {
  if (!appState.slashOpen || appState.slashMatches.length === 0) {
    el.slashPopover.classList.add("hidden");
    return;
  }

  el.slashPopover.classList.remove("hidden");
  el.slashPopover.innerHTML = appState.slashMatches
    .map(
      (item, idx) => `
      <button type="button" class="slash-item ${idx === appState.slashActiveIdx ? "active" : ""}" data-slash-idx="${idx}" role="option" aria-selected="${idx === appState.slashActiveIdx ? "true" : "false"}">
        <span class="slash-item-left">
          <span class="slash-cmd mono">${escapeHtml(item.command)}</span>
          ${item.description ? `<span class="slash-desc">${escapeHtml(item.description)}</span>` : ""}
        </span>
        <span class="slash-kind mono">${escapeHtml(item.kind || "cmd")}</span>
      </button>
    `,
    )
    .join("");
}

function applySlashSelection(idx) {
  const item = appState.slashMatches[idx];
  if (!item) return;

  const val = el.promptInput.value;
  const cursor = el.promptInput.selectionStart ?? val.length;
  const beforeCursor = val.slice(0, cursor);
  const afterCursor = val.slice(cursor);
  const replacedBefore = beforeCursor.replace(/\/[a-zA-Z0-9_:-]*$/, `${item.command} `);

  // If user selected a standalone studio command on an empty prompt, run it right away
  if ((item.command === "/compact" || item.command === "/new" || item.command === "/export") && !replacedBefore.trim().replace(item.command, "") && !afterCursor.trim()) {
    el.promptInput.value = "";
    autoResizeTextarea();
    closeSlashPopover();
    if (item.command === "/compact") compactContext();
    else if (item.command === "/new") el.newSessionBtn.click();
    else if (item.command === "/export") exportConversationMarkdown();
    return;
  }

  el.promptInput.value = `${replacedBefore}${afterCursor}`;
  const newPos = replacedBefore.length;
  el.promptInput.setSelectionRange(newPos, newPos);
  autoResizeTextarea();
  closeSlashPopover();
  el.promptInput.focus();
}

// ---------------------------------------------------------------------------
// Composer, Attachments (Images + Text/Code Files) & Sending / Steering
// ---------------------------------------------------------------------------
function isTextAttachmentFile(file) {
  const ext = `.${(file.name.split(".").pop() || "").toLowerCase()}`;
  if (TEXT_ATTACHMENT_EXTS.has(ext)) return true;
  if (file.type && (file.type.startsWith("text/") || file.type === "application/json")) return true;
  return false;
}

function addFiles(fileList) {
  for (const file of fileList || []) {
    if (file.type && file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const commaIdx = dataUrl.indexOf(",");
        if (commaIdx === -1) return;
        const base64 = dataUrl.slice(commaIdx + 1);
        appState.imageAttachments.push({
          id: uid("img"),
          name: file.name || "image.png",
          mimeType: file.type || "image/png",
          data: base64,
          dataUrl,
        });
        renderAttachments();
      };
      reader.readAsDataURL(file);
    } else if (isTextAttachmentFile(file)) {
      if (file.size > 512 * 1024) {
        showBanner(`File "${file.name}" exceeds 512 KB attachment limit.`, 4000);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        appState.fileAttachments.push({
          id: uid("file"),
          name: file.name,
          size: file.size,
          content: String(reader.result || ""),
        });
        renderAttachments();
      };
      reader.readAsText(file);
    } else {
      showBanner(`Unsupported attachment type: ${file.name}`, 3500);
    }
  }
}

function renderAttachments() {
  const hasAny = appState.imageAttachments.length > 0 || appState.fileAttachments.length > 0;
  if (!hasAny) {
    el.attachmentsStrip.classList.add("hidden");
    el.attachmentsStrip.innerHTML = "";
    return;
  }
  el.attachmentsStrip.classList.remove("hidden");

  const imgHtml = appState.imageAttachments
    .map(
      (att) => `
      <div class="attach-thumb" title="${escapeHtml(att.name)}">
        <img src="${att.dataUrl}" alt="${escapeHtml(att.name)}" />
        <button type="button" class="attach-remove" data-remove-img="${escapeHtml(att.id)}" aria-label="Remove image">&times;</button>
      </div>
    `,
    )
    .join("");

  const fileHtml = appState.fileAttachments
    .map(
      (att) => `
      <div class="attach-file-chip mono" title="${escapeHtml(att.name)}">
        <span class="attach-file-chip-name">${escapeHtml(att.name)}</span>
        <span class="muted-sm">${escapeHtml(formatBytes(att.size))}</span>
        <button type="button" class="attach-chip-remove" data-remove-file="${escapeHtml(att.id)}" aria-label="Remove file">&times;</button>
      </div>
    `,
    )
    .join("");

  el.attachmentsStrip.innerHTML = `${imgHtml}${fileHtml}`;
}

function autoResizeTextarea() {
  el.promptInput.style.height = "auto";
  el.promptInput.style.height = `${Math.min(220, el.promptInput.scrollHeight)}px`;
}

async function sendPrompt(overrideText = null) {
  const rawMessage = overrideText !== null ? String(overrideText) : el.promptInput.value;
  const trimmed = rawMessage.trim();

  // Client-side studio slash shortcuts when typed directly
  if (overrideText === null && appState.imageAttachments.length === 0 && appState.fileAttachments.length === 0) {
    if (trimmed === "/new") {
      el.promptInput.value = "";
      autoResizeTextarea();
      el.newSessionBtn.click();
      return;
    }
    if (trimmed === "/compact") {
      el.promptInput.value = "";
      autoResizeTextarea();
      compactContext();
      return;
    }
    if (trimmed === "/export") {
      el.promptInput.value = "";
      autoResizeTextarea();
      exportConversationMarkdown();
      return;
    }
  }

  const filePrefix = appState.fileAttachments
    .map((f) => `<attached_file name="${f.name}">\n${f.content}\n</attached_file>`)
    .join("\n\n");

  const activeMode = AGENT_MODES[appState.agentSettings.agentMode] || AGENT_MODES.studio;
  const isSlash = rawMessage.trim().startsWith("/");
  const modePrefix = !isSlash && activeMode.directive ? `${activeMode.directive}\n\n` : "";

  const baseBody = filePrefix ? `${filePrefix}\n\n${rawMessage}`.trim() : rawMessage;
  const message = baseBody ? `${modePrefix}${baseBody}` : "";
  const images = appState.imageAttachments.map((a) => ({
    type: "image",
    data: a.data,
    mimeType: a.mimeType,
  }));

  if (!message.trim() && images.length === 0) return;

  const isSteer = appState.isStreaming;

  // Optimistic user turn
  appState.turns.push({
    id: uid("turn"),
    role: "user",
    optimistic: true,
    text: message,
    images,
  });
  chatPinnedToBottom = true;
  renderAllMessages(true, false);
  scrollChatToBottom(true);

  if (overrideText === null) {
    el.promptInput.value = "";
    autoResizeTextarea();
    closeSlashPopover();
  }
  appState.imageAttachments = [];
  appState.fileAttachments = [];
  renderAttachments();

  if (isSteer) {
    const res = await apiJson("/api/steer", {
      method: "POST",
      body: JSON.stringify({ message, images }),
    });
    if (!res.ok) {
      showBanner(`Steer failed: ${res.error || "Unknown error"}`, 5000);
    } else {
      showBanner("Steering message queued for Pi.", 2500);
    }
    return;
  }

  const res = await apiJson("/api/prompt", {
    method: "POST",
    body: JSON.stringify({ message, images }),
  });

  if (!res.ok) {
    showBanner(`Prompt failed: ${res.error || "Unknown error"}`, 6000);
  }
}

// ---------------------------------------------------------------------------
// Working Directory & Workspace Files Modals
// ---------------------------------------------------------------------------
function openWorkdirModal() {
  el.workdirInput.value = appState.cwd || "";
  el.workdirError.classList.add("hidden");

  const presets = [
    { label: "Studio Workspace", path: appState.defaultWorkspaceDir },
    { label: "Studio Root", path: appState.studioRoot },
  ].filter((p) => p.path);

  el.workdirPresets.innerHTML = presets
    .map(
      (p) =>
        `<button type="button" class="btn-ghost-xs js-preset-dir" data-dir="${escapeHtml(p.path)}">${escapeHtml(p.label)}</button>`,
    )
    .join("");

  el.workdirModal.classList.remove("hidden");
  el.workdirInput.focus();
}

async function applyWorkdir() {
  const cwd = el.workdirInput.value.trim();
  if (!cwd) return;
  el.workdirError.classList.add("hidden");
  el.workdirApplyBtn.disabled = true;

  const res = await apiJson("/api/workdir", {
    method: "POST",
    body: JSON.stringify({ cwd }),
  });
  el.workdirApplyBtn.disabled = false;

  if (!res.ok) {
    el.workdirError.textContent = res.error || "Failed to switch working directory";
    el.workdirError.classList.remove("hidden");
    return;
  }

  updateWorkdirUI(res.cwd);
  el.workdirModal.classList.add("hidden");
  loadWorkspaceTree();
  showBanner(`Working directory switched to ${res.cwd}`, 4000);
}

async function loadFilesDir(dir = "") {
  const query = dir ? `?dir=${encodeURIComponent(dir)}` : "";
  const data = await apiJson(`/api/files${query}`).catch(() => null);
  if (!data?.ok) {
    el.filesList.innerHTML = `<div class="muted-sm" style="padding:8px">${escapeHtml(data?.error || "Unable to read directory")}</div>`;
    return;
  }

  appState.filesDir = data.dir;
  appState.filesParentDir = data.parentDir;
  el.filesBreadcrumb.textContent = data.dir;
  el.filesUpBtn.disabled = !data.parentDir;

  if (data.entries.length === 0) {
    el.filesList.innerHTML = `<div class="muted-sm" style="padding:8px">Empty directory</div>`;
    return;
  }

  el.filesList.innerHTML = data.entries
    .map(
      (entry) => `
      <button type="button" class="file-row" data-path="${escapeHtml(entry.path)}" data-dir="${entry.isDirectory ? "1" : "0"}">
        <span class="file-row-name mono">${entry.isDirectory ? "[dir] " : ""}${escapeHtml(entry.name)}</span>
        <span class="file-row-meta mono">${entry.isDirectory ? "" : formatBytes(entry.size)}</span>
      </button>
    `,
    )
    .join("");
}

async function inspectWorkspaceFile(filePath, openModal = false) {
  if (openModal) {
    el.filesModal.classList.remove("hidden");
    const parentDir = filePath.replace(/[\\/][^\\/]+$/, "");
    await loadFilesDir(parentDir || "");
  }

  const data = await apiJson(`/api/file?path=${encodeURIComponent(filePath)}`).catch(() => null);
  if (!data?.ok) {
    el.fileViewerName.textContent = "Error";
    el.fileViewerContent.querySelector("code").textContent = data?.error || "Unable to read file";
    el.filePreviewArtifactBtn.classList.add("hidden");
    el.fileInsertRefBtn.classList.add("hidden");
    return;
  }

  appState.selectedFile = data;
  el.fileViewerName.textContent = data.name;
  el.fileInsertRefBtn.classList.remove("hidden");

  if (data.isBinary) {
    el.fileViewerContent.querySelector("code").textContent = `[Binary file · ${formatBytes(data.size)}]`;
  } else {
    const lang = (data.ext || "").replace(/^\./, "");
    el.fileViewerContent.querySelector("code").innerHTML = highlightCode(data.content || "", lang);
  }

  const canPreview =
    (!data.isBinary && /^\.(html?|svg|mermaid|mmd)$/i.test(data.ext || "")) ||
    /^\.(png|jpe?g|webp|gif)$/i.test(data.ext || "");
  el.filePreviewArtifactBtn.classList.toggle("hidden", !canPreview);
}

// ---------------------------------------------------------------------------
// Split-Screen Resizer
// ---------------------------------------------------------------------------
function initSplitResizer() {
  let dragging = false;

  el.splitResizer.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    document.body.style.cursor = "col-resize";
    el.artifactIframe.style.pointerEvents = "none";
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const totalW = window.innerWidth;
    const paneW = Math.max(320, Math.min(totalW * 0.72, totalW - e.clientX));
    el.artifactPane.style.width = `${paneW}px`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = "";
    el.artifactIframe.style.pointerEvents = "";
  });
}

// ---------------------------------------------------------------------------
// Event Wiring
// ---------------------------------------------------------------------------
function wireEvents() {
  // Theme toggle
  el.themeToggleBtn.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  el.statusBannerClose.addEventListener("click", hideBanner);

  // Sidebar Toggle & Tabs
  el.sidebarToggleBtn.addEventListener("click", () => {
    setSidebarCollapsed(!appState.sidebarCollapsed);
  });

  for (const tabBtn of el.sidebarTabs) {
    tabBtn.addEventListener("click", () => {
      switchSidebarTab(tabBtn.dataset.sidebarTab);
    });
  }

  el.sessionSearchInput.addEventListener("input", () => {
    appState.sessionFilter = el.sessionSearchInput.value;
    renderSessionsList();
  });

  el.sidebarNewChatBtn.addEventListener("click", () => el.newSessionBtn.click());

  el.sessionsList.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".js-delete-session");
    if (delBtn) {
      e.stopPropagation();
      deleteSession(delBtn.dataset.file);
      return;
    }

    const renBtn = e.target.closest(".js-rename-session");
    if (renBtn) {
      e.stopPropagation();
      const cur = appState.sessions.find((s) => s.path.toLowerCase() === (appState.activeSessionFile || "").toLowerCase());
      el.renameInput.value = cur?.sessionName || "";
      el.renameModal.classList.remove("hidden");
      el.renameInput.focus();
      return;
    }

    const item = e.target.closest(".session-item");
    if (item) {
      switchToSession(item.dataset.sessionPath);
    }
  });

  el.renameApplyBtn.addEventListener("click", async () => {
    const name = el.renameInput.value.trim();
    if (!name) return;
    const res = await apiJson("/api/sessions/rename", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      showBanner(res.error || "Failed to rename session", 4500);
      return;
    }
    el.renameModal.classList.add("hidden");
    await loadSessions();
    showBanner(`Renamed session to "${name}".`, 3000);
  });

  el.renameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") el.renameApplyBtn.click();
  });

  // Workspace Tree Events
  el.treeRefreshBtn.addEventListener("click", loadWorkspaceTree);
  el.workspaceTree.addEventListener("click", (e) => {
    const insertBtn = e.target.closest(".js-insert-file-ref");
    if (insertBtn) {
      e.stopPropagation();
      insertTextIntoComposer(`@${insertBtn.dataset.rel} `);
      return;
    }

    const dirRow = e.target.closest("[data-tree-dir]");
    if (dirRow) {
      const dirPath = dirRow.dataset.treeDir;
      if (appState.expandedDirs.has(dirPath)) appState.expandedDirs.delete(dirPath);
      else appState.expandedDirs.add(dirPath);
      renderWorkspaceTree();
      return;
    }

    const fileRow = e.target.closest("[data-tree-file]");
    if (fileRow) {
      inspectWorkspaceFile(fileRow.dataset.treeFile, true);
    }
  });

  // Skills Sidebar Events
  el.skillsList.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-insert-skill");
    if (!btn) return;
    insertTextIntoComposer(`${btn.dataset.cmd} `);
  });

  // Profile Picker, Telemetry & Agent Controls Popovers
  el.profilePickerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover(el.profilePopover);
  });

  el.profileContextBar.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ctx-tier]");
    if (!btn) return;
    handleContextTierClick(btn.dataset.ctxTier);
  });

  el.telemetryPill.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover(el.telemetryPopover);
  });

  el.agentControlsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover(el.agentControlsPopover);
  });

  el.agentModeGrid.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mode]");
    if (!btn) return;
    selectAgentMode(btn.dataset.mode);
  });

  el.toggleAutoCompaction.addEventListener("change", () => {
    updateReliabilitySetting({ autoCompaction: el.toggleAutoCompaction.checked });
  });

  el.toggleAutoRetry.addEventListener("change", () => {
    updateReliabilitySetting({ autoRetry: el.toggleAutoRetry.checked });
  });

  el.popoverCompactBtn.addEventListener("click", () => {
    togglePopover(el.agentControlsPopover, false);
    compactContext();
  });

  el.taskPlanToggleBtn.addEventListener("click", () => {
    appState.taskPlanCollapsed = !appState.taskPlanCollapsed;
    renderTaskPlanBar();
  });

  el.profilePopoverList.addEventListener("click", async (e) => {
    const profBtn = e.target.closest("[data-select-profile]");
    if (profBtn) {
      await switchStrataProfile(profBtn.dataset.selectProfile);
      return;
    }

    const modBtn = e.target.closest("[data-select-model-id]");
    if (modBtn) {
      const provider = modBtn.dataset.selectModelProvider;
      const modelId = modBtn.dataset.selectModelId;
      togglePopover(el.profilePopover, false);
      const res = await apiJson("/api/model", {
        method: "POST",
        body: JSON.stringify({ provider, modelId }),
      });
      if (res.ok) {
        appState.activeModel = res.model;
        renderProfilePicker();
        updateTelemetryDisplay();
        showBanner(`Switched model to ${provider}/${modelId}`, 3000);
      } else {
        showBanner(res.error || "Failed to switch model", 5000);
      }
    }
  });

  document.addEventListener("click", (e) => {
    if (!el.profilePickerAnchor.contains(e.target)) {
      el.profilePopover.classList.add("hidden");
      el.profilePickerBtn.setAttribute("aria-expanded", "false");
    }
    if (!el.telemetryAnchor.contains(e.target)) {
      el.telemetryPopover.classList.add("hidden");
    }
    if (!el.agentControlsAnchor.contains(e.target)) {
      el.agentControlsPopover.classList.add("hidden");
      el.agentControlsBtn.setAttribute("aria-expanded", "false");
    }
  });

  // Thinking level toggle
  el.thinkingControl.addEventListener("click", async (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    await setThinkingLevel(btn.dataset.level);
  });

  // Compact, Export, New Session & Abort
  el.compactBtn.addEventListener("click", compactContext);
  el.exportBtn.addEventListener("click", exportConversationMarkdown);

  el.newSessionBtn.addEventListener("click", async () => {
    const res = await apiJson("/api/new-session", { method: "POST" });
    if (!res.ok) showBanner(res.error || "Could not start new session", 4000);
  });

  el.abortBtn.addEventListener("click", async () => {
    await apiJson("/api/abort", { method: "POST" });
    setStreamingState(false);
  });

  // Starter cards
  el.welcomeView.addEventListener("click", (e) => {
    const card = e.target.closest(".starter-card");
    if (!card) return;
    const key = card.dataset.starter;
    const text = STARTER_PROMPTS[key] || "";
    el.promptInput.value = text;
    autoResizeTextarea();
    el.promptInput.focus();
    if (key === "vision") {
      el.fileAttachInput.click();
    } else {
      sendPrompt();
    }
  });

  // Composer input, Slash Autocomplete & Keyboard
  el.promptInput.addEventListener("input", () => {
    autoResizeTextarea();
    updateSlashPopover();
  });

  el.promptInput.addEventListener("keydown", (e) => {
    if (appState.slashOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        appState.slashActiveIdx = (appState.slashActiveIdx + 1) % appState.slashMatches.length;
        renderSlashPopover();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        appState.slashActiveIdx = (appState.slashActiveIdx - 1 + appState.slashMatches.length) % appState.slashMatches.length;
        renderSlashPopover();
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        applySlashSelection(appState.slashActiveIdx);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSlashPopover();
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  el.slashPopover.addEventListener("click", (e) => {
    const item = e.target.closest("[data-slash-idx]");
    if (!item) return;
    applySlashSelection(Number(item.dataset.slashIdx));
  });

  el.sendBtn.addEventListener("click", () => sendPrompt());

  // Attachments: button, paste, drag/drop
  el.attachBtn.addEventListener("click", () => el.fileAttachInput.click());
  el.fileAttachInput.addEventListener("change", () => {
    addFiles(el.fileAttachInput.files);
    el.fileAttachInput.value = "";
  });
  el.attachmentsStrip.addEventListener("click", (e) => {
    const imgBtn = e.target.closest("[data-remove-img]");
    if (imgBtn) {
      appState.imageAttachments = appState.imageAttachments.filter((a) => a.id !== imgBtn.dataset.removeImg);
      renderAttachments();
      return;
    }
    const fileBtn = e.target.closest("[data-remove-file]");
    if (fileBtn) {
      appState.fileAttachments = appState.fileAttachments.filter((a) => a.id !== fileBtn.dataset.removeFile);
      renderAttachments();
    }
  });

  window.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) addFiles(files);
  });

  el.chatPane.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      el.dropOverlay.classList.remove("hidden");
    }
  });
  el.chatPane.addEventListener("dragleave", (e) => {
    if (!el.chatPane.contains(e.relatedTarget)) {
      el.dropOverlay.classList.add("hidden");
    }
  });
  el.chatPane.addEventListener("drop", (e) => {
    e.preventDefault();
    el.dropOverlay.classList.add("hidden");
    if (e.dataTransfer?.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  });

  // Delegated clicks inside messages
  el.messagesList.addEventListener("click", async (e) => {
    const copyTurnBtn = e.target.closest(".js-copy-turn-md");
    if (copyTurnBtn) {
      const turn = appState.turns.find((t) => t.id === copyTurnBtn.dataset.turnId);
      if (turn?.text) {
        await navigator.clipboard.writeText(turn.text);
        copyTurnBtn.textContent = "Copied";
        setTimeout(() => (copyTurnBtn.textContent = "Copy MD"), 1500);
      }
      return;
    }

    const editBtn = e.target.closest(".js-edit-resend");
    if (editBtn) {
      const turn = appState.turns.find((t) => t.id === editBtn.dataset.turnId);
      if (turn) {
        const { cleanedText } = parseDisplayUserText(turn.text || "");
        el.promptInput.value = cleanedText || turn.text || "";
        autoResizeTextarea();
        el.promptInput.focus();
      }
      return;
    }

    const openArtBtn = e.target.closest(".js-open-artifact");
    if (openArtBtn) {
      openArtifactPanel(openArtBtn.dataset.artifactId);
      return;
    }

    const copyBtn = e.target.closest(".js-copy-code");
    if (copyBtn) {
      const codeEl = copyBtn.closest(".code-block")?.querySelector("code");
      if (codeEl) {
        await navigator.clipboard.writeText(codeEl.textContent || "");
        copyBtn.textContent = "Copied";
        setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
      }
      return;
    }

    const previewBtn = e.target.closest(".js-preview-code");
    if (previewBtn) {
      const turnId = previewBtn.dataset.turnId;
      const blockIdx = Number(previewBtn.dataset.blockIdx);
      const lang = previewBtn.dataset.lang || "html";
      const turn = appState.turns.find((t) => t.id === turnId);
      const extracted = turn ? extractBlockByIndex(turn.text, blockIdx) : null;
      const code =
        extracted?.code ||
        previewBtn.closest(".code-block")?.querySelector("code")?.textContent ||
        "";
      if (code) {
        const art = registerArtifact({
          key: `${turnId}:block:${blockIdx}`,
          title: `${lang.toUpperCase()} Artifact`,
          kind: lang === "svg" || lang === "mermaid" ? lang : "html",
          code,
          autoOpen: true,
        });
        if (art) openArtifactPanel(art.id);
      }
      return;
    }

    const imgEl = e.target.closest(".js-lightbox-img");
    if (imgEl) {
      el.lightboxImg.src = imgEl.src;
      el.lightboxModal.classList.remove("hidden");
    }
  });

  // Track user open/close toggles on Reasoning & Tool cards (toggle doesn't bubble, so capture=true)
  el.messagesList.addEventListener(
    "toggle",
    (e) => {
      const det = e.target;
      if (!(det instanceof HTMLDetailsElement)) return;
      if (det.dataset.progOpen !== undefined) {
        const expected = det.dataset.progOpen === "1";
        delete det.dataset.progOpen;
        if (det.open === expected) return;
      }
      if (det.classList.contains("thinking-card")) {
        const turnId = det.dataset.thinkingTurn || det.closest("[data-turn-id]")?.dataset.turnId;
        const turn = appState.turns.find((t) => t.id === turnId);
        if (turn) {
          turn.thinkingCollapsed = !det.open;
          turn.thinkingUserToggled = true;
        }
      } else if (det.classList.contains("tool-card")) {
        const tc = appState.toolMap.get(det.dataset.toolId);
        if (tc) {
          tc.userOpen = det.open;
        }
      }
    },
    true,
  );

  // Smart sticky scroll: detach immediately when user scrolls up via wheel, scrollbar drag, or touch
  if (el.chatScroll) {
    el.chatScroll.addEventListener(
      "wheel",
      (e) => {
        if (e.deltaY < 0) {
          chatPinnedToBottom = false;
          lastProgrammaticScrollTop = -1;
          updateScrollBottomBtn();
        }
      },
      { passive: true },
    );
    el.chatScroll.addEventListener(
      "scroll",
      () => {
        const curTop = el.chatScroll.scrollTop;
        const nearBottom = isChatNearBottom(56);
        if (nearBottom) {
          chatPinnedToBottom = true;
        } else if (Math.abs(curTop - lastProgrammaticScrollTop) > 2) {
          chatPinnedToBottom = false;
          lastProgrammaticScrollTop = -1;
        }
        updateScrollBottomBtn();
      },
      { passive: true },
    );
  }
  el.scrollBottomBtn?.addEventListener("click", () => {
    scrollChatToBottom(true);
  });

  // Artifact Drawer Controls
  el.artifactsToggleBtn.addEventListener("click", () => {
    if (appState.artifactOpen) closeArtifactPanel();
    else openArtifactPanel();
  });
  el.artifactCloseBtn.addEventListener("click", closeArtifactPanel);

  el.artifactSelect.addEventListener("change", () => {
    appState.activeArtifactId = el.artifactSelect.value || null;
    renderArtifactPanel();
  });

  el.artifactTabGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    appState.artifactTab = btn.dataset.tab;
    renderArtifactPanel();
  });

  el.viewportControls.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    appState.htmlViewport = btn.dataset.viewport || "desktop";
    renderArtifactPanel();
  });

  el.svgZoomIn.addEventListener("click", () => {
    appState.svgZoom = Math.min(4, Number((appState.svgZoom + 0.25).toFixed(2)));
    renderArtifactPanel();
  });
  el.svgZoomOut.addEventListener("click", () => {
    appState.svgZoom = Math.max(0.25, Number((appState.svgZoom - 0.25).toFixed(2)));
    renderArtifactPanel();
  });
  el.svgBgToggle.addEventListener("click", () => {
    const order = ["grid", "dark", "light"];
    appState.svgBg = order[(order.indexOf(appState.svgBg) + 1) % order.length];
    renderArtifactPanel();
  });

  el.artifactReloadBtn.addEventListener("click", renderArtifactPanel);

  el.artifactCopyBtn.addEventListener("click", async () => {
    const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);
    if (!art) return;
    await navigator.clipboard.writeText(art.code || art.fileUrl || "");
    el.artifactCopyBtn.textContent = "Copied";
    setTimeout(() => (el.artifactCopyBtn.textContent = "Copy"), 1500);
  });

  el.artifactDownloadBtn.addEventListener("click", () => {
    const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);
    if (!art) return;
    if (art.kind === "image" && art.fileUrl) {
      const a = document.createElement("a");
      a.href = art.fileUrl;
      a.download = art.title || "artifact.png";
      a.click();
      return;
    }
    const ext = art.kind === "svg" ? "svg" : art.kind === "mermaid" ? "mmd" : "html";
    const blob = new Blob([art.code || ""], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${art.title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "artifact"}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el.artifactOpenBtn.addEventListener("click", () => {
    const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);
    if (!art) return;
    if (art.kind === "image" && art.fileUrl) {
      window.open(art.fileUrl, "_blank", "noopener,noreferrer");
      return;
    }
    const mime = art.kind === "svg" ? "image/svg+xml" : "text/html";
    const content = art.kind === "mermaid" ? buildMermaidHtml(art.code) : art.code;
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
  });

  // Sandbox Console postMessage listener & controls
  window.addEventListener("message", (event) => {
    const d = event.data;
    if (!d || d.__strataConsole !== true) return;
    appendConsoleLog(d.artifactId, d.level, d.message);
  });

  el.consoleToggleBtn.addEventListener("click", () => {
    appState.consoleExpanded = !appState.consoleExpanded;
    renderArtifactConsole();
  });

  el.consoleClearBtn.addEventListener("click", () => {
    if (!appState.activeArtifactId) return;
    appState.consoleLogs.set(appState.activeArtifactId, []);
    renderArtifactConsole();
  });

  el.consoleFixBtn.addEventListener("click", () => {
    const art = appState.artifacts.find((a) => a.id === appState.activeArtifactId);
    if (!art) return;
    const errors = (appState.consoleLogs.get(art.id) || [])
      .filter((l) => l.level === "error")
      .map((l) => `- ${l.message}`)
      .slice(-5)
      .join("\n");
    if (!errors) return;
    const fixPrompt = `The interactive artifact "${art.title}" threw the following browser console error(s):\n\n${errors}\n\nPlease fix the bug and output the corrected artifact.`;
    sendPrompt(fixPrompt);
  });

  // Working Directory Modal
  el.workdirBtn.addEventListener("click", openWorkdirModal);
  el.workdirPresets.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-preset-dir");
    if (btn) el.workdirInput.value = btn.dataset.dir;
  });
  el.workdirApplyBtn.addEventListener("click", applyWorkdir);
  el.workdirInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyWorkdir();
  });

  // Files Modal
  el.filesRefreshBtn.addEventListener("click", () => loadFilesDir(appState.filesDir));
  el.filesUpBtn.addEventListener("click", () => {
    if (appState.filesParentDir) loadFilesDir(appState.filesParentDir);
  });
  el.filesList.addEventListener("click", (e) => {
    const row = e.target.closest(".file-row");
    if (!row) return;
    for (const r of el.filesList.querySelectorAll(".file-row")) r.classList.remove("active");
    row.classList.add("active");
    if (row.dataset.dir === "1") {
      loadFilesDir(row.dataset.path);
    } else {
      inspectWorkspaceFile(row.dataset.path, false);
    }
  });
  el.fileInsertRefBtn.addEventListener("click", () => {
    const f = appState.selectedFile;
    if (!f?.path) return;
    insertTextIntoComposer(`@${toRelativeWorkspacePath(f.path)} `);
    el.filesModal.classList.add("hidden");
  });
  el.filePreviewArtifactBtn.addEventListener("click", async () => {
    const f = appState.selectedFile;
    if (!f) return;
    el.filesModal.classList.add("hidden");
    const art = await tryRegisterFileArtifact(f.path, true);
    if (art) openArtifactPanel(art.id);
  });

  // Modal Close handlers
  document.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-close-modal]");
    if (closeBtn) {
      document.getElementById(closeBtn.dataset.closeModal)?.classList.add("hidden");
      return;
    }
    if (e.target.classList.contains("modal-backdrop")) {
      e.target.classList.add("hidden");
    }
  });

  // Command Palette & Keyboard Shortcuts Modals
  el.cmdPaletteTrigger?.addEventListener("click", () => openCommandPalette());
  el.shortcutsTrigger?.addEventListener("click", () => el.shortcutsModal.classList.remove("hidden"));

  el.cmdPaletteInput.addEventListener("input", () => {
    appState.paletteActiveIdx = 0;
    renderCommandPalette();
  });

  el.cmdPaletteInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (appState.paletteItems.length > 0) {
        appState.paletteActiveIdx = (appState.paletteActiveIdx + 1) % appState.paletteItems.length;
        renderCommandPalette();
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (appState.paletteItems.length > 0) {
        appState.paletteActiveIdx = (appState.paletteActiveIdx - 1 + appState.paletteItems.length) % appState.paletteItems.length;
        renderCommandPalette();
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      executeCommandPaletteItem(appState.paletteActiveIdx);
    }
  });

  el.cmdPaletteList.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-palette-idx]");
    if (!btn) return;
    executeCommandPaletteItem(Number(btn.dataset.paletteIdx));
  });

  // Global keyboard shortcuts (Ctrl+K palette, ? shortcuts, Ctrl+B sidebar, Escape modals/popovers)
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (el.cmdPaletteModal.classList.contains("hidden")) openCommandPalette();
      else el.cmdPaletteModal.classList.add("hidden");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      setSidebarCollapsed(!appState.sidebarCollapsed);
      return;
    }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = document.activeElement?.tagName;
      const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      if (!isEditable) {
        e.preventDefault();
        el.shortcutsModal.classList.toggle("hidden");
        return;
      }
    }
    if (e.key === "Escape") {
      closeSlashPopover();
      togglePopover(el.profilePopover, false);
      for (const m of document.querySelectorAll(".modal-backdrop")) {
        m.classList.add("hidden");
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Quick Command Palette (`Ctrl+K`)
// ---------------------------------------------------------------------------
function buildCommandPaletteItems(query) {
  const q = String(query || "").trim().toLowerCase();
  const items = [];

  for (const m of Object.values(AGENT_MODES)) {
    items.push({
      group: "Agent Modes",
      title: `${m.label} Mode`,
      subtitle: `Thinking: ${m.thinking.toUpperCase()}`,
      badge: "Mode",
      run: () => selectAgentMode(m.id),
    });
  }

  for (const tier of ["32K", "65K", "131K", "262K"]) {
    items.push({
      group: "Context Tiers",
      title: `Switch Context to ${tier}`,
      subtitle: "Match active model & engram or highlight profiles",
      badge: tier,
      run: async () => {
        await handleContextTierClick(tier);
        if (appState.selectedContextTier === tier) {
          togglePopover(el.profilePopover, true);
        }
      },
    });
  }

  for (const sk of appState.capabilities.skills || []) {
    items.push({
      group: "Skills",
      title: sk.slashCommand,
      subtitle: sk.description || sk.name,
      badge: "Skill",
      run: () => insertTextIntoComposer(`${sk.slashCommand} `),
    });
  }

  const actions = [
    { title: "New Chat Session", subtitle: "Reset conversation (/new)", badge: "Action", run: () => el.newSessionBtn.click() },
    { title: "Compact Context", subtitle: "Summarize & compact context window (/compact)", badge: "Action", run: () => compactContext() },
    { title: "Export Markdown", subtitle: "Download conversation as .md", badge: "Action", run: () => exportConversationMarkdown() },
    { title: "Toggle Light / Dark Theme", subtitle: "Switch between Warm Slate and Warm Paper", badge: "Action", run: () => el.themeToggleBtn.click() },
    { title: "Toggle Studio Sidebar", subtitle: "Show or hide Chats/Files/Skills (Ctrl+B)", badge: "Action", run: () => setSidebarCollapsed(!appState.sidebarCollapsed) },
    { title: "Toggle Artifact Drawer", subtitle: "Open or close live preview panel", badge: "Action", run: () => el.artifactsToggleBtn.click() },
    { title: "Change Working Directory", subtitle: appState.cwd || "Select workspace path", badge: "Action", run: () => openWorkdirModal() },
    { title: "Keyboard Shortcuts", subtitle: "View all keyboard shortcuts (?)", badge: "Help", run: () => el.shortcutsModal.classList.remove("hidden") },
  ];
  for (const act of actions) {
    items.push({ group: "Actions", ...act });
  }

  for (const s of (appState.sessions || []).slice(0, 8)) {
    items.push({
      group: "Recent Sessions",
      title: s.name || "Untitled session",
      subtitle: `${s.messageCount || 0} msgs · ${formatRelativeTime(s.mtimeMs)}`,
      badge: "Session",
      run: () => switchToSession(s.path),
    });
  }

  if (!q) return items;
  return items.filter(
    (it) =>
      it.title.toLowerCase().includes(q) ||
      it.subtitle.toLowerCase().includes(q) ||
      it.group.toLowerCase().includes(q),
  );
}

function openCommandPalette() {
  el.cmdPaletteInput.value = "";
  appState.paletteActiveIdx = 0;
  el.cmdPaletteModal.classList.remove("hidden");
  renderCommandPalette();
  el.cmdPaletteInput.focus();
}

function renderCommandPalette() {
  const items = buildCommandPaletteItems(el.cmdPaletteInput.value);
  appState.paletteItems = items;
  if (appState.paletteActiveIdx >= items.length) {
    appState.paletteActiveIdx = Math.max(0, items.length - 1);
  }
  el.cmdPaletteCount.textContent = `${items.length} item${items.length === 1 ? "" : "s"}`;

  if (items.length === 0) {
    el.cmdPaletteList.innerHTML = `<div class="muted-sm" style="padding:14px 10px;text-align:center;">No matching commands, skills, or sessions.</div>`;
    return;
  }

  let lastGroup = "";
  const html = [];
  items.forEach((it, idx) => {
    if (it.group !== lastGroup) {
      lastGroup = it.group;
      html.push(`<div class="palette-group-label">${escapeHtml(it.group)}</div>`);
    }
    html.push(`
      <button type="button" class="palette-item ${idx === appState.paletteActiveIdx ? "active" : ""}" data-palette-idx="${idx}" role="option" aria-selected="${idx === appState.paletteActiveIdx ? "true" : "false"}">
        <span class="palette-item-main">
          <span class="palette-item-title">${escapeHtml(it.title)}</span>
          <span class="palette-item-sub">${escapeHtml(it.subtitle)}</span>
        </span>
        <span class="kbd-chip mono">${escapeHtml(it.badge)}</span>
      </button>
    `);
  });
  el.cmdPaletteList.innerHTML = html.join("");
  const activeEl = el.cmdPaletteList.querySelector(".palette-item.active");
  activeEl?.scrollIntoView({ block: "nearest" });
}

function executeCommandPaletteItem(idx) {
  const item = appState.paletteItems[idx];
  el.cmdPaletteModal.classList.add("hidden");
  if (item && typeof item.run === "function") {
    item.run();
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
initTheme();
initSidebar();
initSplitResizer();
renderAgentSettingsUI();
renderTaskPlanBar();
wireEvents();
connectSSE();
loadInitialState();
loadCapabilities();
pollStrataStatus();
setInterval(pollStrataStatus, 3000);
