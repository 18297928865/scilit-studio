/**
 * SciLit Studio — Main Frontend Application
 * Features:
 * 1. Zotero-style Literature Library (Collections, Tags, Search, Sort, Inspector)
 * 2. Drag-and-Drop PDF (+ Supplementary PDFs & Movies) Auto-Translation Pipeline
 * 3. Arbitrary-Position Text Highlighting, Notes & Figure Coordinate Pin Annotations
 * 4. Full-Context AI Copilot + 1-Click 3-Question Passage Deep Analysis
 * 5. Dual-Mode Storage (Local FastAPI Disk + Browser IndexedDB) & Standalone HTML Export
 */

/* ====================== Per-User Isolated IndexedDB & Auth Helper ====================== */
function getActiveProfile() {
  if (window.scilitAuth) return window.scilitAuth.getActiveProfileKey();
  return localStorage.getItem("scilit_active_profile") || "default";
}

function isServerSessionActive() {
  // Requirement: Host user (`host`) stores files in Cloud/Server by default;
  // Non-Host users store files Locally on their own device by default!
  return !!(window.scilitAI && window.scilitAI.serverOnline && window.scilitAuth && window.scilitAuth.isHost() && window.scilitAuth.token);
}

function apiFetch(path, options = {}) {
  return window.scilitAuth ? window.scilitAuth.apiFetch(path, options) : fetch(path, options);
}

function getProfileDBName() {
  const prof = getActiveProfile();
  return prof === "default" ? "scilit_studio_db_v1" : `scilit_studio_db_v1__${prof}`;
}

function getCollectionsStorageKey() {
  const prof = getActiveProfile();
  return prof === "default" ? "scilit_collections_v1" : `scilit_collections_v1__${prof}`;
}

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(getProfileDBName(), 2);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("papers")) db.createObjectStore("papers", { keyPath: "id" });
      if (!db.objectStoreNames.contains("annotations")) db.createObjectStore("annotations", { keyPath: "paper_id" });
      if (!db.objectStoreNames.contains("chats")) db.createObjectStore("chats", { keyPath: "paper_id" });
      if (!db.objectStoreNames.contains("pdf_blobs")) db.createObjectStore("pdf_blobs", { keyPath: "paper_id" });
      if (!db.objectStoreNames.contains("fs_handles")) db.createObjectStore("fs_handles", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, val) {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(val);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, "readonly");
    const r = tx.objectStore(storeName).get(key);
    r.onsuccess = () => res(r.result || null);
    r.onerror = () => rej(r.error);
  });
}

async function idbGetAll(storeName) {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, "readonly");
    const r = tx.objectStore(storeName).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}

async function idbDelete(storeName, key) {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/* ====================== Application State ====================== */
const state = {
  catalog: [],
  customCollections: JSON.parse(localStorage.getItem(getCollectionsStorageKey()) || '["皮肤与干细胞稳态","神经发育与环路","睡眠与昼夜节律","化学生物学与肿瘤","组会待汇报"]'),
  activeCollection: "__ALL__",
  activeTag: "",
  searchQuery: "",
  sortBy: "added_desc",
  selectedPaperId: null,

  // Active Reader State
  currentPaper: null,
  readerLang: "zh", // "zh" | "en"
  annotations: [],
  chatHistory: [],
  pendingSelection: null, // { blockId, startOffset, endOffset, quote }
  pendingPin: null,       // { figStageId, figLabel, xPct, yPct }
  editingAnnId: null,
  quotedForChat: null,    // { quote, selectionSnapshot }
  pinMode: false,

  // Upload Staging State
  stagedMainPdf: null,
  stagedSuppPdfs: [],
  stagedMovies: [],
  abortCtrl: null
};

/* ====================== Markdown, Inline LaTeX & Figure Ref Helpers ====================== */
const LATEX_SYMBOL_MAP = {
  "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ", "\\epsilon": "ε", "\\varepsilon": "ε",
  "\\zeta": "ζ", "\\eta": "η", "\\theta": "θ", "\\iota": "ι", "\\kappa": "κ", "\\lambda": "λ",
  "\\mu": "μ", "\\nu": "ν", "\\xi": "ξ", "\\pi": "π", "\\rho": "ρ", "\\sigma": "σ",
  "\\tau": "τ", "\\upsilon": "υ", "\\phi": "φ", "\\varphi": "φ", "\\chi": "χ", "\\psi": "ψ", "\\omega": "ω",
  "\\Gamma": "Γ", "\\Delta": "Δ", "\\Theta": "Θ", "\\Lambda": "Λ", "\\Xi": "Ξ", "\\Pi": "Π",
  "\\Sigma": "Σ", "\\Phi": "Φ", "\\Psi": "Ψ", "\\Omega": "Ω",
  "\\dagger": "†", "\\ddagger": "‡", "\\ast": "*", "\\star": "★", "\\circ": "°", "\\degree": "°",
  "\\pm": "±", "\\mp": "∓", "\\times": "×", "\\cdot": "·", "\\div": "÷", "\\approx": "≈",
  "\\sim": "~", "\\simeq": "≃", "\\equiv": "≡", "\\neq": "≠", "\\ne": "≠",
  "\\leq": "≤", "\\le": "≤", "\\geq": "≥", "\\ge": "≥", "\\ll": "≪", "\\gg": "≫",
  "\\infty": "∞", "\\rightarrow": "→", "\\to": "→", "\\leftarrow": "←", "\\leftrightarrow": "↔",
  "\\Rightarrow": "⇒", "\\Leftarrow": "⇐", "\\prime": "′", "\\AA": "Å", "\\angstrom": "Å",
  "\\micro": "μ", "\\percent": "%", "\\,": " ", "\\;": " ", "\\:": " ", "\\!": "", "\\ ": " "
};

function latexExprToHtml(expr) {
  let s = String(expr || "").trim();
  if (!s) return "";
  // Unwrap \text{...}, \mathrm{...}, \mathbf{...}, \mathit{...}, \rm{...}
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|rm|bf)\{([^{}]*)\}/g, "$1");
  // Replace known LaTeX commands
  s = s.replace(/\\[a-zA-Z]+|\\[,;:! ]/g, cmd => (cmd in LATEX_SYMBOL_MAP ? LATEX_SYMBOL_MAP[cmd] : cmd));
  // Convert ^{...} and _{...}
  s = s.replace(/\^\{([^{}]+)\}/g, (_, inner) => `<sup>${escapeHtml(inner)}</sup>`);
  s = s.replace(/_\{([^{}]+)\}/g, (_, inner) => `<sub>${escapeHtml(inner)}</sub>`);
  // Convert single-char ^x and _x (e.g. \sigma_2, K_i, G_q)
  s = s.replace(/\^([A-Za-z0-9+\-*†‡°′])/g, (_, ch) => `<sup>${escapeHtml(ch)}</sup>`);
  s = s.replace(/_([A-Za-z0-9+\-*])/g, (_, ch) => `<sub>${escapeHtml(ch)}</sub>`);
  // Remove leftover stray braces
  s = s.replace(/[{}]/g, "");
  return s;
}

function stripInjectedChunkCritique(mdText) {
  if (!mdText) return "";
  let s = String(mdText);
  // Remove trailing per-chunk critical audit / defense talking points accidentally injected by global rules
  const cutPatterns = [
    /\n---+\s*\n+(?:#{1,4}\s*|>?\s*\*\*|【)[^\n]*(?:实验设计的?批判|批判性审视|潜在局限性|Critical\s+(?:Review|Audit)|组会(?:汇报)?答辩|Defense\s+Talking)[\s\S]*$/i,
    /\n(?:#{2,4}\s*|>\s*\*\*|【)[^\n]*(?:实验设计的?批判|批判性审视|潜在局限性|Critical\s+(?:Review|Audit)|博士生组会答辩|组会汇报答辩|Defense\s+Talking)[\s\S]*$/i,
  ];
  for (const re of cutPatterns) {
    const m = s.match(re);
    // Only strip if the remaining translated body before it is substantial (>= 180 chars)
    if (m && m.index >= 180) {
      s = s.slice(0, m.index).trimEnd();
    }
  }
  return s;
}

function renderMarkdownWithFigRefs(mdText) {
  if (!mdText) return "";
  // Use safe placeholders BEFORE Markdown parsing so `marked` NEVER corrupts `<a>` or splits `$^{1,*}$` with italic `*`!
  const tokens = [];
  let processed = String(mdText).replace(/\[\[\s*([^\]]+?)\s*\]\]/g, (_, label) => {
    const idx = tokens.length;
    const href = resolveFigHref(label);
    tokens.push(`<a href="${href}" class="fig-ref">${escapeHtml(label)}</a>`);
    return `@@SCILIT_TOKEN_${idx}@@`;
  });

  // Convert inline LaTeX `$...$` (e.g. `$^{1,2,\dagger}$`, `$_{2A}$`, `$\sigma_2$`, `$\text{EC}_{50}$`) cleanly to HTML
  processed = processed.replace(/(?<!\\)\$([^\$\n]{1,120}?)(?<!\\)\$/g, (full, expr) => {
    // Keep currency amounts like `$100` untouched if no backslash/caret/underscore/letter-math
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return full;
    const idx = tokens.length;
    tokens.push(latexExprToHtml(expr));
    return `@@SCILIT_TOKEN_${idx}@@`;
  });

  let html = window.marked ? window.marked.parse(processed) : `<p>${escapeHtml(processed)}</p>`;
  html = html.replace(/@@SCILIT_TOKEN_(\d+)@@/g, (_, idx) => tokens[Number(idx)] || "");
  return html;
}

function normalizeFigKeyFromText(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  // Never confuse Table references with Figures!
  if (/\btables?\b|附表|补充表|扩展(?:数据)?表/i.test(s)) return "";
  if (/graphical\s*abstract|图文摘要|\bga\b/i.test(s)) return "fig-ga";
  if (/video|movie|视频/i.test(s)) {
    const nm = s.match(/(\d+)/);
    return nm ? `video-s${nm[1]}` : "sec-supp";
  }
  if (/extend(?:ed)?\s+data|扩展(?:数据)?图|\bed\s+figs?\.?/i.test(s)) {
    const nm = s.match(/(\d+)/);
    return nm ? `ed-fig-${nm[1]}` : "sec-supp";
  }
  if (/(?:supplemental|supplementary)\s+(?:figures?|figs?\.?)/i.test(s) || /(?:Figure|Fig\.?|Figs\.?|补充图|附图)\s*S\s*(\d+)/i.test(s) || /^#?fig-?s(\d+)/i.test(s)) {
    const nm = s.match(/S?\s*(\d+)/i);
    return nm ? `fig-s${nm[1]}` : "sec-supp";
  }
  const m = s.match(/(?:Figures?|Figs?\.?|图|^#?fig(?:ure)?-?)\s*(\d+)/i) || (/^\d+$/.test(s) ? [s, s] : null);
  return m ? `fig-${m[1]}` : "";
}

function resolveFigHref(label) {
  const key = normalizeFigKeyFromText(label);
  if (!key) return "#";
  if (key === "sec-supp") return "#sec-supp-materials";
  if (key.startsWith("fig-s")) return `#fig-S${key.slice(5)}`;
  if (key.startsWith("video-s")) return `#video-S${key.slice(7)}`;
  return `#${key}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ====================== Initialization ====================== */
document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  await window.scilitAI.probeEnvironment();
  updateAIBadgeUI();
  bindTopBarAndModals();
  bindAuthModalEvents();
  bindLibraryEvents();
  bindUploadAndDragDrop();
  bindReaderAndAnnotations();
  bindBilingualRightClick();
  bindCopilotChat();
  await loadLibraryCatalog();
  if (window.scilitAI.serverOnline && window.scilitAuth && !window.scilitAuth.isLoggedIn()) {
    openAuthModal();
  }
});

function initTheme() {
  const saved = localStorage.getItem("scilit_theme");
  if (saved === "dark") document.documentElement.setAttribute("data-theme", "dark");
  document.getElementById("btn-theme-toggle").addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    if (isDark) {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("scilit_theme", "light");
    } else {
      document.documentElement.setAttribute("data-theme", "dark");
      localStorage.setItem("scilit_theme", "dark");
    }
  });
}

function updateAIBadgeUI() {
  const ai = window.scilitAI;
  const auth = window.scilitAuth;
  const cfg = ai.getActiveConfig();
  const dot = document.getElementById("ai-status-dot");
  const label = document.getElementById("ai-status-label");
  const profEl = document.getElementById("active-profile-name");
  if (profEl) {
    if (auth && auth.isLoggedIn()) {
      profEl.textContent = auth.isHost()
        ? `⚡ ${auth.user.username} (本机特权)`
        : `${auth.user.display_name || auth.user.username}`;
    } else {
      profEl.textContent = ai.serverOnline ? "点击登录" : "离线访客（点击登录）";
    }
  }
  if (window.updateStorageBadgeUI) window.updateStorageBadgeUI();
  const pubSingleBtn = document.getElementById("insp-btn-publish-single");
  if (pubSingleBtn) {
    pubSingleBtn.classList.toggle("hidden", !(ai.serverOnline && ai.ghAvailable && auth && auth.isHost()));
  }

  if (cfg.provider === "antigravity" && ai.antigravityReady) {
    dot.classList.add("online");
    label.textContent = `Antigravity · ${cfg.modelLabel || cfg.model}`;
  } else if (ai.isConfigured()) {
    dot.classList.add("online");
    label.textContent = `AI 已就绪: ${cfg.provider} (${cfg.model})`;
  } else if (ai.serverOnline && auth && auth.hostAntigravityReady && !auth.isHost()) {
    dot.classList.remove("online");
    label.textContent = `登录 host 解锁本机 Antigravity`;
  } else {
    dot.classList.remove("online");
    label.textContent = `未配置 API Key（点击设置 AI）`;
  }
}

/* ====================== View Switching ====================== */
function switchWorkspaceView(viewName) {
  document.getElementById("view-library").classList.toggle("active", viewName === "library");
  document.getElementById("view-reader").classList.toggle("active", viewName === "reader");
  document.getElementById("view-graph")?.classList.toggle("active", viewName === "graph");
  document.getElementById("tab-btn-library").classList.toggle("active", viewName === "library");
  document.getElementById("tab-btn-reader").classList.toggle("active", viewName === "reader");
  document.getElementById("tab-btn-graph")?.classList.toggle("active", viewName === "graph");
  document.getElementById("selection-toolbar").classList.add("hidden");
  if (viewName === "graph" && window.renderCitationNetworkView) {
    window.renderCitationNetworkView();
  }
}

/* ====================== Library Catalog Loading & Zotero UI ====================== */
async function loadLibraryCatalog() {
  // Strict per-user isolation:
  // - Server mode: only authenticated users fetch their own isolated server library (`host` -> host library/, normal user -> users_data/<user>/library/)
  // - Offline mode (GitHub Pages without remote server): each local account only sees its own IndexedDB!
  let serverPapers = [];
  if (isServerSessionActive()) {
    try {
      const r = await apiFetch("/api/library");
      if (r.ok) {
        const d = await r.json();
        serverPapers = d.papers || [];
      } else if (r.status === 401) {
        window.scilitAuth?.clearSession();
        updateAIBadgeUI();
      }
    } catch (_) {}
  }

  // Merge browser IndexedDB papers & local metadata/annotation/PDF overrides
  const localPapers = await idbGetAll("papers");
  const localAnns = await idbGetAll("annotations");
  const localPdfs = await idbGetAll("pdf_blobs");
  const localPdfSet = new Set(localPdfs.map(x => x.paper_id));
  const annCountMap = {};
  for (const a of localAnns) {
    annCountMap[a.paper_id] = (a.annotations || []).length;
  }

  const mergedMap = new Map();
  for (const p of serverPapers) {
    mergedMap.set(p.id, {
      ...p,
      has_pdf: Boolean(p.has_pdf || localPdfSet.has(p.id)),
      annotation_count: annCountMap[p.id] !== undefined ? Math.max(p.annotation_count || 0, annCountMap[p.id]) : (p.annotation_count || 0)
    });
  }
  for (const lp of localPapers) {
    const slim = { ...lp };
    delete slim.rendered_html;
    delete slim.ai_context;
    slim.annotation_count = annCountMap[lp.id] || 0;
    const prev = mergedMap.get(lp.id) || {};
    slim.has_pdf = Boolean(prev.has_pdf || slim.has_pdf || localPdfSet.has(lp.id));
    mergedMap.set(lp.id, { ...prev, ...slim });
  }

  // Apply deleted IDs in browser mode
  const deletedIds = new Set(JSON.parse(localStorage.getItem("scilit_deleted_ids__" + getActiveProfile()) || "[]"));
  state.catalog = Array.from(mergedMap.values()).filter(p => !deletedIds.has(p.id));
  if (window.updateAutoFetchPdfToolbarBtn) window.updateAutoFetchPdfToolbarBtn();

  // Ensure collections include all paper collections (preserving user's custom order & auto-creating parent folders)
  for (const p of state.catalog) {
    if (p.collection) {
      ensureCollectionPathExists(p.collection, false);
    }
  }
  normalizeAndSaveCollections(false);

  renderCollectionsAndTags();
  renderLibraryTable();
  if (state.selectedPaperId) {
    renderInspector(state.selectedPaperId);
  } else if (state.catalog.length > 0) {
    selectPaperRow(state.catalog[0].id);
  }
}

function renderCollectionsAndTags() {
  document.getElementById("count-all").textContent = state.catalog.length;
  document.getElementById("count-starred").textContent = state.catalog.filter(p => p.starred).length;

  document.querySelectorAll("#builtin-collections .collection-item").forEach(li => {
    li.classList.toggle("active", li.dataset.col === state.activeCollection);
  });

  renderHierarchicalCollectionsUI();

  // Tag cloud
  const tagCounts = {};
  for (const p of state.catalog) {
    for (const t of (p.tags || [])) {
      if (t) tagCounts[t] = (tagCounts[t] || 0) + 1;
    }
  }
  const cloud = document.getElementById("tag-cloud");
  cloud.innerHTML = "";
  Object.keys(tagCounts).sort().forEach(tag => {
    const btn = document.createElement("button");
    btn.className = "tag-chip" + (state.activeTag === tag ? " active" : "");
    btn.textContent = `${tag} (${tagCounts[tag]})`;
    btn.addEventListener("click", () => {
      state.activeTag = state.activeTag === tag ? "" : tag;
      document.getElementById("btn-clear-tag").classList.toggle("hidden", !state.activeTag);
      renderCollectionsAndTags();
      renderLibraryTable();
    });
    cloud.appendChild(btn);
  });
}

function getFilteredPapers() {
  let list = [...state.catalog];
  if (state.activeCollection === "__STARRED__") {
    list = list.filter(p => p.starred);
  } else if (state.activeCollection !== "__ALL__") {
    list = list.filter(p => {
      const c = p.collection || "";
      return c === state.activeCollection || c.startsWith(state.activeCollection + "/");
    });
  }
  if (state.activeTag) {
    list = list.filter(p => (p.tags || []).includes(state.activeTag));
  }
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    list = list.filter(p =>
      (p.title_zh || "").toLowerCase().includes(q) ||
      (p.title_en || "").toLowerCase().includes(q) ||
      (p.authors || "").toLowerCase().includes(q) ||
      (p.journal || "").toLowerCase().includes(q) ||
      (p.year || "").toLowerCase().includes(q) ||
      (p.doi || "").toLowerCase().includes(q) ||
      (p.tags || []).some(t => t.toLowerCase().includes(q))
    );
  }

  const citeStats = window.computeLibraryCitationIndex ? window.computeLibraryCitationIndex() : null;

  list.sort((a, b) => {
    if (state.sortBy === "year_desc") return (b.year || "").localeCompare(a.year || "");
    if (state.sortBy === "cited_desc" && citeStats) {
      const ca = (citeStats.citedByMap.get(a.id) || []).length;
      const cb = (citeStats.citedByMap.get(b.id) || []).length;
      if (cb !== ca) return cb - ca;
      return (b.global_cited_by_count || 0) - (a.global_cited_by_count || 0);
    }
    if (state.sortBy === "journal_asc") return (a.journal || "").localeCompare(b.journal || "");
    if (state.sortBy === "title_asc") return (a.title_zh || a.title_en || "").localeCompare(b.title_zh || b.title_en || "");
    return (b.added_at || "").localeCompare(a.added_at || "");
  });
  return list;
}

function isPaperTranslated(p) {
  if (!p) return false;
  if (p.status === "untranslated") return false;
  return !!(p.status === "completed" || p.rendered_html_zh || p.rendered_html || p.title_zh);
}

function renderLibraryTable() {
  const list = getFilteredPapers();
  const citeIndex = window.computeLibraryCitationIndex ? window.computeLibraryCitationIndex() : null;
  const tbody = document.getElementById("zotero-tbody");
  const empty = document.getElementById("library-empty-state");
  tbody.innerHTML = "";

  if (list.length === 0) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  for (const p of list) {
    const tr = document.createElement("tr");
    if (p.id === state.selectedPaperId) tr.classList.add("selected");
    const translated = isPaperTranslated(p);

    const figSummary = [
      p.fig_count ? `${p.fig_count} 主图` : "",
      p.supp_count ? `${p.supp_count} 补充图` : "",
      p.movie_count ? `${p.movie_count} 视频` : ""
    ].filter(Boolean).join(" · ") || (p.doi ? "元数据/摘要" : "—");

    const statusBadge = translated
      ? `<span class="status-badge-mini done">已精译</span>`
      : `<span class="status-badge-mini pending">未翻译</span>`;

    const pdfBadge = p.has_pdf
      ? `<span class="status-badge-mini pdf-ready-chip" data-open-pdf-id="${escapeHtml(p.id)}" title="已保存原始 PDF，点击直接进入原始 PDF 阅读模式">📄 PDF</span>`
      : `<button type="button" class="pdf-missing-chip" data-autofetch-id="${escapeHtml(p.id)}" title="检测到暂无原始 PDF，点击自动联网检索并下载保存 PDF">⚠️ 缺PDF·自动获取</button>`;

    const heatCellHtml = window.renderCitationHeatSquaresHtml
      ? window.renderCitationHeatSquaresHtml(p, citeIndex)
      : `<span>—</span>`;

    tr.innerHTML = `
      <td class="star-cell ${p.starred ? "starred" : ""}" title="切换星标">${p.starred ? "★" : "☆"}</td>
      <td>
        <div class="row-title-zh">${escapeHtml(p.title_zh || p.title_en)}${statusBadge}${pdfBadge}</div>
        <div class="row-title-en">${escapeHtml(p.title_zh ? (p.title_en || "") : "")}</div>
      </td>
      <td><div class="row-title-en" style="-webkit-line-clamp:2">${escapeHtml(p.authors || "—")}</div></td>
      <td>${p.journal ? `<span class="journal-pill">${escapeHtml(p.journal)}</span>` : "—"}</td>
      <td>${escapeHtml(p.year || "—")}</td>
      <td class="rel-heat-cell">${heatCellHtml}</td>
      <td style="font-size:0.78rem;color:var(--text-muted)">${escapeHtml(figSummary)}</td>
      <td><span class="count-pill">${p.annotation_count || 0}</span></td>
      <td>
        <div style="display:flex;gap:4px;">
          <button class="btn btn-primary btn-xs row-open-btn">📖 阅读</button>
          ${!translated ? `<button class="btn btn-outline btn-xs row-trans-btn" title="开始全文逐字精译">🌐 翻译</button>` : ""}
        </div>
      </td>
    `;

    tr.querySelector(".rel-heat-cell")?.addEventListener("click", e => {
      e.stopPropagation();
      if (window.openPaperRelationsModal) window.openPaperRelationsModal(p.id);
    });

    tr.addEventListener("contextmenu", e => {
      if (window.onLibraryRowRightClick) window.onLibraryRowRightClick(e, p.id);
    });

    tr.querySelector(".star-cell").addEventListener("click", async e => {
      e.stopPropagation();
      p.starred = !p.starred;
      await persistMetaUpdate(p.id, { starred: p.starred });
      renderCollectionsAndTags();
      renderLibraryTable();
    });

    tr.querySelector(".row-open-btn").addEventListener("click", e => {
      e.stopPropagation();
      openPaperInReader(p.id);
    });

    tr.querySelector(".pdf-ready-chip")?.addEventListener("click", async e => {
      e.stopPropagation();
      await openPaperInReader(p.id);
      setReaderLanguage("pdf");
    });

    tr.querySelector(".pdf-missing-chip")?.addEventListener("click", async e => {
      e.stopPropagation();
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "⏳ 获取中...";
      if (window.autoEnsurePaperPdf) {
        await window.autoEnsurePaperPdf(p.id, { interactive: true });
      }
    });

    tr.querySelector(".row-trans-btn")?.addEventListener("click", e => {
      e.stopPropagation();
      translateExistingPaperById(p.id);
    });

    tr.addEventListener("click", () => selectPaperRow(p.id));
    tr.addEventListener("dblclick", () => openPaperInReader(p.id));
    tbody.appendChild(tr);
  }
}

function selectPaperRow(paperId) {
  state.selectedPaperId = paperId;
  renderLibraryTable();
  renderInspector(paperId);
}

function renderInspector(paperId) {
  const p = state.catalog.find(x => x.id === paperId);
  const empty = document.getElementById("inspector-empty");
  const content = document.getElementById("inspector-content");
  if (!p) {
    empty.classList.remove("hidden");
    content.classList.add("hidden");
    return;
  }
  empty.classList.add("hidden");
  content.classList.remove("hidden");

  document.getElementById("insp-title-zh").value = p.title_zh || "";
  document.getElementById("insp-title-en").textContent = p.title_en || "—";
  document.getElementById("insp-journal").value = p.journal || "";
  document.getElementById("insp-year").value = p.year || "";
  document.getElementById("insp-authors").value = p.authors || "";
  document.getElementById("insp-doi").value = p.doi || "";
  document.getElementById("insp-collection").value = p.collection || "";
  document.getElementById("insp-tags").value = (p.tags || []).join(", ");
  document.getElementById("insp-summary").textContent = p.summary_preview || "双击进入阅读视图（可自由切换中/英文，或按需触发全文逐字精译）。";

  const transRow = document.getElementById("insp-translate-row");
  if (transRow) {
    transRow.classList.toggle("hidden", isPaperTranslated(p));
  } else {
    const transBtn = document.getElementById("insp-btn-translate-now");
    if (transBtn) transBtn.classList.toggle("hidden", isPaperTranslated(p));
  }

  const doiLink = document.getElementById("insp-doi-link");
  if (p.doi) {
    doiLink.href = p.doi.startsWith("http") ? p.doi : `https://doi.org/${p.doi}`;
    doiLink.classList.remove("hidden");
  } else {
    doiLink.classList.add("hidden");
  }

  const ghBtn = document.getElementById("insp-btn-github-url");
  if (p.github_url) {
    ghBtn.href = p.github_url;
    ghBtn.classList.remove("hidden");
  } else {
    ghBtn.classList.add("hidden");
  }

  const autoPdfBtn = document.getElementById("insp-btn-autofetch-pdf");
  if (autoPdfBtn) {
    autoPdfBtn.textContent = p.has_pdf ? "✅ 已存 PDF (重抓)" : "🌐 自动获取 PDF";
  }
}

async function persistMetaUpdate(paperId, updates) {
  const idx = state.catalog.findIndex(x => x.id === paperId);
  if (idx >= 0) Object.assign(state.catalog[idx], updates);

  const localPaper = await idbGet("papers", paperId);
  if (localPaper) {
    Object.assign(localPaper, updates);
    await idbPut("papers", localPaper);
  }
  if (isServerSessionActive()) {
    try {
      await apiFetch(`/api/library/${encodeURIComponent(paperId)}/meta`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates)
      });
    } catch (_) {}
  } else if (localPaper && window.scilitStorage) {
    await window.scilitStorage.mirrorPaperToLocalDisk(localPaper);
  }
}

function bindLibraryEvents() {
  document.querySelectorAll("#builtin-collections .collection-item").forEach(li => {
    li.addEventListener("click", () => {
      state.activeCollection = li.dataset.col;
      renderCollectionsAndTags();
      renderLibraryTable();
    });
  });

  document.getElementById("btn-add-collection").addEventListener("click", () => {
    openCreateFolderModal("", null);
  });

  document.getElementById("btn-clear-tag").addEventListener("click", () => {
    state.activeTag = "";
    document.getElementById("btn-clear-tag").classList.add("hidden");
    renderCollectionsAndTags();
    renderLibraryTable();
  });

  document.getElementById("library-search").addEventListener("input", e => {
    state.searchQuery = e.target.value.trim();
    renderLibraryTable();
  });

  document.getElementById("library-sort").addEventListener("change", e => {
    state.sortBy = e.target.value;
    renderLibraryTable();
  });

  document.getElementById("insp-btn-read").addEventListener("click", () => {
    if (state.selectedPaperId) openPaperInReader(state.selectedPaperId);
  });

  document.getElementById("insp-btn-translate-now")?.addEventListener("click", () => {
    if (state.selectedPaperId) translateExistingPaperById(state.selectedPaperId, "ai");
  });
  document.getElementById("insp-btn-translate-mt")?.addEventListener("click", () => {
    if (state.selectedPaperId) translateExistingPaperById(state.selectedPaperId, "mt");
  });

  // Refresh/enrich metadata via DOI or Title
  document.getElementById("insp-btn-fetch-meta")?.addEventListener("click", async e => {
    if (!state.selectedPaperId) return;
    const p = state.catalog.find(x => x.id === state.selectedPaperId);
    if (!p) return;
    const query = document.getElementById("insp-doi").value.trim() || p.doi || p.title_en || p.title_zh;
    if (!query) return;
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 检索中...";
    try {
      const cands = await window.searchScholarlyMetadata(query);
      if (!cands || cands.length === 0) throw new Error("未找到匹配的文献元数据");
      const best = cands[0];
      const mergedTags = Array.from(new Set([...(p.tags || []), ...(best.tags || [])]));
      const updates = {
        title_en: best.title_en || p.title_en,
        authors: best.authors || p.authors,
        journal: best.journal || p.journal,
        year: best.year || p.year,
        doi: best.doi || p.doi,
        tags: mergedTags
      };
      await persistMetaUpdate(p.id, updates);
      // Also enrich abstract if paper had no full text yet
      const fullPaper = await loadFullPaperData(p.id);
      if (fullPaper) {
        Object.assign(fullPaper, updates);
        if (best.abstract_en && !fullPaper.abstract_en) fullPaper.abstract_en = best.abstract_en;
        if (!fullPaper.raw_chunks?.length && best.abstract_en) {
          fullPaper.rendered_html_en = window.buildMetadataOnlyEnglishHtml(fullPaper);
          fullPaper.summary_preview = best.abstract_en.slice(0, 360) + "...";
        }
        await saveFullPaperRecord(fullPaper);
      }
      await loadLibraryCatalog();
      renderInspector(p.id);
      btn.textContent = "✅ 已更新！";
      setTimeout(() => { btn.textContent = orig; }, 1400);
    } catch (err) {
      alert("元数据检索提示：" + err.message);
      btn.textContent = orig;
    } finally {
      btn.disabled = false;
    }
  });

  // Attach full-text PDF to an existing entry (e.g. added by DOI/Title) without auto-translating!
  document.getElementById("insp-btn-attach-pdf")?.addEventListener("click", () => {
    if (!state.selectedPaperId) return;
    document.getElementById("insp-attach-pdf-input").click();
  });
  document.getElementById("insp-attach-pdf-input")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file || !state.selectedPaperId) return;
    const btn = document.getElementById("insp-btn-attach-pdf");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 解析 PDF 中...";
    try {
      const targetId = state.selectedPaperId;
      const existing = await loadFullPaperData(targetId) || state.catalog.find(x => x.id === targetId);
      let parsed = null;
      if (isServerSessionActive()) {
        const fd = new FormData();
        fd.append("pdf_file", file);
        await apiFetch(`/api/library/${encodeURIComponent(targetId)}/attach-pdf`, { method: "POST", body: fd });
        const fdParse = new FormData();
        fdParse.append("main_pdf", file);
        const r = await apiFetch("/api/upload-and-parse", { method: "POST", body: fdParse });
        if (!r.ok) throw new Error(await r.text());
        parsed = (await r.json()).parsed;
      } else {
        parsed = await window.parsePaperPdfInBrowser({ mainFile: file });
      }
      if (window.scilitStorage) await window.scilitStorage.savePdfBlob(targetId, file);
      const htmlEn = window.buildEnglishOriginalHtml({
        ...parsed,
        metadata: {
          ...parsed.metadata,
          title: existing?.title_en || parsed.metadata.title,
          authors: existing?.authors || parsed.metadata.authors,
          journal: existing?.journal || parsed.metadata.journal,
          year: existing?.year || parsed.metadata.year,
          doi: existing?.doi || parsed.metadata.doi
        }
      });
      const plainEn = htmlEn.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const updated = {
        ...existing,
        id: targetId,
        title_en: existing?.title_en || parsed.metadata.title,
        doi: existing?.doi || parsed.metadata.doi,
        year: existing?.year || parsed.metadata.year,
        journal: existing?.journal || parsed.metadata.journal,
        fig_count: (parsed.main_figures || []).length,
        supp_count: (parsed.supp_figures || []).length,
        movie_count: (parsed.supp_movies || []).length,
        rendered_html_en: htmlEn,
        raw_chunks: parsed.chunks || [],
        raw_main_figures: parsed.main_figures || [],
        raw_supp_figures: parsed.supp_figures || [],
        supp_movies: parsed.supp_movies || [],
        graphical_abstract: parsed.graphical_abstract || null,
        summary_preview: existing?.summary_preview || plainEn.slice(0, 360) + "...",
        ai_context: (existing?.ai_context || plainEn).slice(0, 30000)
      };
      await saveFullPaperRecord(updated);
      await loadLibraryCatalog();
      renderInspector(targetId);
      alert("✅ 已成功挂载 PDF 并提取英文原文与全部高清插图！（可随时阅读英文或点击“需要翻译”进行全文精译）");
    } catch (err) {
      alert("挂载 PDF 失败：" + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
      e.target.value = "";
    }
  });

  document.getElementById("insp-btn-save-meta").addEventListener("click", async () => {
    if (!state.selectedPaperId) return;
    const updates = {
      title_zh: document.getElementById("insp-title-zh").value.trim(),
      journal: document.getElementById("insp-journal").value.trim(),
      year: document.getElementById("insp-year").value.trim(),
      authors: document.getElementById("insp-authors").value.trim(),
      doi: document.getElementById("insp-doi").value.trim(),
      collection: document.getElementById("insp-collection").value.trim(),
      tags: document.getElementById("insp-tags").value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
    };
    if (updates.collection && !state.customCollections.includes(updates.collection)) {
      state.customCollections.push(updates.collection);
      localStorage.setItem(getCollectionsStorageKey(), JSON.stringify(state.customCollections));
    }
    await persistMetaUpdate(state.selectedPaperId, updates);
    renderCollectionsAndTags();
    renderLibraryTable();
    renderInspector(state.selectedPaperId);
    const btn = document.getElementById("insp-btn-save-meta");
    btn.textContent = "✅ 已保存！";
    setTimeout(() => { btn.textContent = "✓ 保存元数据修改"; }, 1400);
  });

  document.getElementById("insp-btn-export-html").addEventListener("click", async () => {
    if (state.selectedPaperId) await exportStandalonePaperHtml(state.selectedPaperId);
  });

  document.getElementById("insp-btn-delete").addEventListener("click", async () => {
    if (!state.selectedPaperId) return;
    const p = state.catalog.find(x => x.id === state.selectedPaperId);
    if (!confirm(`确定要从文献库中删除《${p?.title_zh || p?.title_en}》吗？`)) return;
    const delId = state.selectedPaperId;
    await idbDelete("papers", delId);
    await idbDelete("annotations", delId);
    await idbDelete("pdf_blobs", delId);
    if (isServerSessionActive()) {
      try { await apiFetch(`/api/library/${encodeURIComponent(delId)}`, { method: "DELETE" }); } catch (_) {}
    } else {
      const deleted = JSON.parse(localStorage.getItem("scilit_deleted_ids__" + getActiveProfile()) || "[]");
      deleted.push(delId);
      localStorage.setItem("scilit_deleted_ids__" + getActiveProfile(), JSON.stringify(deleted));
    }
    state.selectedPaperId = null;
    await loadLibraryCatalog();
  });
}

/* ====================== TopBar & Settings Modal ====================== */
function bindTopBarAndModals() {
  document.getElementById("brand-home").addEventListener("click", () => switchWorkspaceView("library"));
  document.getElementById("tab-btn-library").addEventListener("click", () => switchWorkspaceView("library"));
  document.getElementById("tab-btn-reader").addEventListener("click", () => {
    if (state.currentPaper) switchWorkspaceView("reader");
  });
  document.getElementById("btn-back-library").addEventListener("click", () => switchWorkspaceView("library"));
  document.getElementById("btn-export-current-html").addEventListener("click", () => {
    if (state.currentPaper) exportStandalonePaperHtml(state.currentPaper.id);
  });

  document.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.close).classList.add("hidden");
    });
  });

  // Lightbox close
  const lb = document.getElementById("lightbox");
  lb.addEventListener("click", () => lb.classList.add("hidden"));
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") lb.classList.add("hidden");
  });

  // Multi-user Auth & Host Remote Access Modal trigger
  document.getElementById("btn-profile-switch")?.addEventListener("click", () => {
    openAuthModal();
  });

  document.getElementById("insp-btn-publish-single")?.addEventListener("click", async () => {
    if (!state.selectedPaperId) return;
    const p = state.catalog.find(x => x.id === state.selectedPaperId);
    const defaultRepo = `paper-${state.selectedPaperId.slice(0, 26)}`;
    const repoName = prompt(
      `🚀 将《${p?.title_zh || p?.title_en}》单独发布为一个独立的 GitHub Pages 网页（仅导出干净译文与插图，不包含您的其他文献、私人批注与聊天记录）：\n\n请输入目标 GitHub 仓库名：`,
      defaultRepo
    );
    if (!repoName || !repoName.trim()) return;
    const btn = document.getElementById("insp-btn-publish-single");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 发布中...";
    try {
      const r = await apiFetch(`/api/library/${encodeURIComponent(state.selectedPaperId)}/publish-single`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repo_name: repoName.trim() })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || "发布失败");
      await loadLibraryCatalog();
      alert(`✅ 已单独发布至独立网页：\n${d.pages_url}`);
    } catch (err) {
      alert("单篇发布失败：" + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  // Settings Modal
  const openSettings = async () => {
    await window.scilitAI.probeEnvironment();
    updateAIBadgeUI();
    populateSettingsModal();
    document.getElementById("modal-settings").classList.remove("hidden");
  };
  document.getElementById("btn-open-settings").addEventListener("click", openSettings);
  document.getElementById("btn-ai-status").addEventListener("click", openSettings);

  document.getElementById("setting-provider").addEventListener("change", e => {
    updateSettingsFieldsForProvider(e.target.value);
  });

  document.getElementById("btn-save-settings").addEventListener("click", () => {
    const provider = document.getElementById("setting-provider").value;
    const model = provider === "antigravity"
      ? document.getElementById("setting-agy-model-select").value
      : document.getElementById("setting-model").value.trim();
    const baseUrl = document.getElementById("setting-baseurl").value.trim();
    const apiKey = document.getElementById("setting-apikey").value.trim();

    const apiKeys = { ...(window.scilitAI.settings.apiKeys || {}) };
    if (provider !== "antigravity") {
      apiKeys[provider] = apiKey;
      localStorage.setItem("scilit_user_chose_external", "1");
    } else {
      localStorage.removeItem("scilit_user_chose_external");
    }

    const mtEngine = document.getElementById("setting-mt-engine")?.value || "google_free";
    const mtAppId = document.getElementById("setting-mt-appid")?.value.trim() || "";
    const mtSecret = document.getElementById("setting-mt-secret")?.value.trim() || "";
    const mtCredentials = { ...(window.scilitAI.settings.mtCredentials || {}) };
    mtCredentials[mtEngine] = { appId: mtAppId, secretKey: mtSecret };

    window.scilitAI.saveSettings({ provider, model, baseUrl, apiKeys, mtEngine, mtCredentials });
    updateAIBadgeUI();
    document.getElementById("modal-settings").classList.add("hidden");
  });

  document.getElementById("btn-test-ai").addEventListener("click", async () => {
    const resEl = document.getElementById("setting-test-result");
    // Temporarily save first
    document.getElementById("btn-save-settings").click();
    document.getElementById("modal-settings").classList.remove("hidden");
    resEl.style.color = "var(--text-muted)";
    resEl.textContent = "⏳ 正在测试 AI 响应...";
    try {
      const reply = await window.scilitAI.stream({
        systemPrompt: "请简短回复。",
        userPrompt: "请只回复：AI连通测试成功！"
      });
      resEl.style.color = "#10b981";
      resEl.textContent = "✅ 连通成功：" + reply.slice(0, 80);
    } catch (err) {
      resEl.style.color = "var(--danger)";
      resEl.textContent = "❌ 连接失败：" + err.message;
    }
  });
}

function populateSettingsModal() {
  const ai = window.scilitAI;
  const auth = window.scilitAuth;
  const banner = document.getElementById("local-agy-banner");
  if (ai.antigravityReady) {
    banner.classList.remove("hidden");
    banner.innerHTML = "🟢 <strong>本机 Antigravity 已自动直连就绪！</strong> 无需填写任何 API Key 或端口即可直接翻译和对话。";
  } else if (auth && auth.isHost()) {
    banner.classList.remove("hidden");
    banner.innerHTML = "⚡ <strong>您已登录本机账号（<code>host</code>）：</strong> 如需调用本机 Antigravity，请在下方选择「⚡ 本机 Antigravity 直连」并填写端口/连接地址；若使用外部 API 或零 Token 翻译则无需配置端口。";
  } else {
    banner.classList.remove("hidden");
    banner.innerHTML = "🌐 <strong>AI 模型设置：</strong> 请在下方选择您偏好的 AI 服务商（DeepSeek / Gemini / OpenAI / Claude / 硅基流动 / Ollama 等），或使用下方「非 AI 零 Token 翻译」。";
  }

  const isLocalHost = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const canPickAgy = ai.antigravityReady || isLocalHost || !!(auth && auth.isHost());
  const sel = document.getElementById("setting-provider");
  sel.innerHTML = "";
  for (const [key, info] of Object.entries(window.AI_PROVIDERS_CATALOG)) {
    if (info.localOnly && !canPickAgy) continue;
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = info.name;
    sel.appendChild(opt);
  }
  const active = ai.getActiveConfig();
  sel.value = sel.querySelector(`option[value="${active.provider}"]`) ? active.provider : "deepseek";
  updateSettingsFieldsForProvider(sel.value);
  document.getElementById("setting-test-result").textContent = "";
  populateMTSettingsSection();
}

function refreshAntigravityPortBoxUI(forceExpand = false) {
  const ai = window.scilitAI;
  const auth = window.scilitAuth;
  const pill = document.getElementById("agy-port-status-pill");
  const fields = document.getElementById("agy-port-config-fields");
  const toggleBtn = document.getElementById("btn-toggle-agy-port-fields");
  const urlInput = document.getElementById("agy-server-url-input");
  const pwdWrap = document.getElementById("agy-host-pwd-wrap");
  const lanBox = document.getElementById("agy-lan-urls-box");
  if (!pill || !fields) return;

  if (urlInput && !urlInput.value) {
    urlInput.value = auth ? auth.getServerBase() : "";
  }

  if (ai.serverOnline && ai.antigravityReady) {
    pill.textContent = "🟢 已连通本机 Antigravity";
    pill.className = "auth-pill auth-pill-online";
    toggleBtn?.classList.remove("hidden");
    fields.classList.toggle("hidden", !forceExpand);
    pwdWrap?.classList.add("hidden");
  } else {
    pill.textContent = ai.serverOnline ? "🟡 待配置 Antigravity 端口/登录" : "⚪ 待连接本机服务端口";
    pill.className = "auth-pill";
    toggleBtn?.classList.add("hidden");
    fields.classList.remove("hidden");
    // Only ask password here if user isn't authenticated with a server token yet!
    pwdWrap?.classList.toggle("hidden", !!(ai.serverOnline && auth?.isHost() && auth?.token));
  }

  if (lanBox) {
    if (ai.serverOnline && auth?.lanUrls?.length > 0) {
      lanBox.classList.remove("hidden");
      lanBox.innerHTML = `📡 当前本机内网端口地址：` + auth.lanUrls.map(u => `<code>${escapeHtml(u)}</code>`).join(" &nbsp; ");
    } else {
      lanBox.classList.add("hidden");
    }
  }
}

window.openAntigravityPortConfigPrompt = function () {
  populateSettingsModal();
  const sel = document.getElementById("setting-provider");
  if (sel) {
    if (!sel.querySelector('option[value="antigravity"]')) {
      const opt = document.createElement("option");
      opt.value = "antigravity";
      opt.textContent = window.AI_PROVIDERS_CATALOG.antigravity.name;
      sel.prepend(opt);
    }
    sel.value = "antigravity";
    updateSettingsFieldsForProvider("antigravity");
  }
  refreshAntigravityPortBoxUI(true);
  document.getElementById("modal-settings")?.classList.remove("hidden");
  setTimeout(() => document.getElementById("agy-server-url-input")?.focus(), 60);
};

function updateSettingsFieldsForProvider(provider) {
  const cat = window.AI_PROVIDERS_CATALOG[provider] || window.AI_PROVIDERS_CATALOG.custom;
  const saved = window.scilitAI.settings;
  document.getElementById("setting-provider-hint").textContent = cat.hint || "";

  const isAgy = provider === "antigravity";
  const extBox = document.getElementById("setting-external-fields");
  extBox.classList.toggle("hidden", isAgy);

  const agyModelBox = document.getElementById("setting-agy-model-box");
  const extModelBox = document.getElementById("setting-ext-model-box");
  agyModelBox?.classList.toggle("hidden", !isAgy);
  extModelBox?.classList.toggle("hidden", isAgy);

  if (isAgy && agyModelBox) {
    const agySel = document.getElementById("setting-agy-model-select");
    agySel.innerHTML = "";
    const opts = cat.modelOptions || window.ANTIGRAVITY_DEFAULT_MODELS || [];
    const groups = new Map();
    for (const m of opts) {
      const gName = m.group || "可选模型";
      if (!groups.has(gName)) groups.set(gName, []);
      groups.get(gName).push(m);
    }
    for (const [gName, list] of groups.entries()) {
      const og = document.createElement("optgroup");
      og.label = gName;
      for (const m of list) {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = m.label;
        og.appendChild(o);
      }
      agySel.appendChild(og);
    }
    const targetId = (saved.provider === "antigravity" && saved.model && opts.some(x => x.id === saved.model))
      ? saved.model
      : (cat.defaultModel || "gemini-4-carbon-medium");
    agySel.value = targetId;
    refreshAntigravityPortBoxUI(false);
  } else {
    document.getElementById("setting-apikey").value = (saved.apiKeys && saved.apiKeys[provider]) || "";
    document.getElementById("setting-baseurl").value = (provider === saved.provider && saved.baseUrl) ? saved.baseUrl : (cat.baseUrl || "");

    const dl = document.getElementById("model-datalist");
    dl.innerHTML = "";
    for (const m of (cat.models || [])) {
      const o = document.createElement("option");
      o.value = m;
      dl.appendChild(o);
    }
    document.getElementById("setting-model").value =
      (provider === saved.provider && saved.model) ? saved.model : (cat.defaultModel || "");
  }
}

/* ====================== Drag & Drop + Auto-Translation Pipeline ====================== */
function bindUploadAndDragDrop() {
  const openUploadModal = () => {
    document.getElementById("upload-stage-form").classList.remove("hidden");
    document.getElementById("upload-progress-view").classList.add("hidden");
    document.getElementById("modal-upload").classList.remove("hidden");
  };

  document.getElementById("btn-open-upload").addEventListener("click", openUploadModal);
  document.getElementById("btn-quick-select-files")?.addEventListener("click", e => {
    e.stopPropagation();
    openUploadModal();
  });
  document.getElementById("quick-dropzone").addEventListener("click", e => {
    if (e.target.closest("#btn-quick-doi")) return;
    openUploadModal();
  });

  // Open DOI / Title Metadata Search Modal
  const openDoiModal = () => {
    document.getElementById("modal-doi-search").classList.remove("hidden");
    document.getElementById("doi-query-input").focus();
  };
  document.getElementById("btn-open-doi-search")?.addEventListener("click", openDoiModal);
  document.getElementById("btn-quick-doi")?.addEventListener("click", e => {
    e.stopPropagation();
    openDoiModal();
  });
  document.getElementById("btn-run-doi-search")?.addEventListener("click", handleDoiOrTitleSearch);
  document.getElementById("doi-query-input")?.addEventListener("keydown", e => {
    if (e.key === "Enter") handleDoiOrTitleSearch();
  });
  document.getElementById("modal-drop-area").addEventListener("click", () => {
    document.getElementById("file-input-multi").click();
  });
  document.getElementById("file-input-multi").addEventListener("change", e => {
    stageIncomingFiles(Array.from(e.target.files || []));
  });

  // Global window drag-and-drop
  let dragDepth = 0;
  const overlay = document.getElementById("global-drop-overlay");
  window.addEventListener("dragenter", e => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
      dragDepth++;
      overlay.classList.remove("hidden");
    }
  });
  window.addEventListener("dragover", e => { e.preventDefault(); });
  window.addEventListener("dragleave", e => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.classList.add("hidden");
  });
  window.addEventListener("drop", async e => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.add("hidden");
    if (window.hasDroppedDirectory && window.hasDroppedDirectory(e.dataTransfer)) {
      await window.importDroppedFoldersBatch(e.dataTransfer);
      return;
    }
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) {
      openUploadModal();
      stageIncomingFiles(files);
    }
  });

  document.getElementById("btn-ingest-only")?.addEventListener("click", () => ingestStagedFiles("none"));
  document.getElementById("btn-start-mt-translation")?.addEventListener("click", () => ingestStagedFiles("mt"));
  document.getElementById("btn-start-translation").addEventListener("click", () => ingestStagedFiles("ai"));
  document.getElementById("btn-cancel-translation").addEventListener("click", () => {
    if (state.abortCtrl) state.abortCtrl.abort();
  });
}

function stageIncomingFiles(files) {
  const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
  const movies = files.filter(f => /\.(mp4|webm|mov|avi|m4v)$/i.test(f.name));

  for (const mv of movies) {
    if (!state.stagedMovies.some(x => x.name === mv.name)) state.stagedMovies.push(mv);
  }
  for (const pdf of pdfs) {
    const looksSupp = /(supp|mmc\d|extended|si_|_si\b)/i.test(pdf.name);
    if (!state.stagedMainPdf && !looksSupp) {
      state.stagedMainPdf = pdf;
    } else if (!state.stagedMainPdf && pdfs.length === 1) {
      state.stagedMainPdf = pdf;
    } else if (state.stagedMainPdf?.name !== pdf.name && !state.stagedSuppPdfs.some(x => x.name === pdf.name)) {
      state.stagedSuppPdfs.push(pdf);
    }
  }
  if (!state.stagedMainPdf && state.stagedSuppPdfs.length > 0) {
    state.stagedMainPdf = state.stagedSuppPdfs.shift();
  }
  renderStagedFilesUI();
}

function renderStagedFilesUI() {
  const box = document.getElementById("staged-files-list");
  box.innerHTML = "";

  if (state.stagedMainPdf) {
    const d = document.createElement("div");
    d.className = "staged-file-pill";
    d.innerHTML = `<span>📄 <strong>[主论文 PDF]</strong> ${escapeHtml(state.stagedMainPdf.name)} (${(state.stagedMainPdf.size / 1048576).toFixed(2)} MB)</span>
      <button class="mini-btn" data-rm="main">移除</button>`;
    d.querySelector("button").onclick = () => { state.stagedMainPdf = null; renderStagedFilesUI(); };
    box.appendChild(d);
  }

  state.stagedSuppPdfs.forEach((f, idx) => {
    const d = document.createElement("div");
    d.className = "staged-file-pill";
    d.innerHTML = `<span>📎 <strong>[Supplementary PDF · 保留英文图注]</strong> ${escapeHtml(f.name)}</span>
      <div>
        <button class="mini-btn" data-promote="${idx}" title="设为主论文">设为主文</button>
        <button class="mini-btn" data-rms="${idx}">移除</button>
      </div>`;
    d.querySelector("[data-promote]").onclick = () => {
      const oldMain = state.stagedMainPdf;
      state.stagedMainPdf = f;
      state.stagedSuppPdfs.splice(idx, 1);
      if (oldMain) state.stagedSuppPdfs.push(oldMain);
      renderStagedFilesUI();
    };
    d.querySelector("[data-rms]").onclick = () => { state.stagedSuppPdfs.splice(idx, 1); renderStagedFilesUI(); };
    box.appendChild(d);
  });

  state.stagedMovies.forEach((f, idx) => {
    const d = document.createElement("div");
    d.className = "staged-file-pill";
    d.innerHTML = `<span>🎬 <strong>[Supplementary Movie · 原版嵌入]</strong> ${escapeHtml(f.name)}</span>
      <button class="mini-btn">移除</button>`;
    d.querySelector("button").onclick = () => { state.stagedMovies.splice(idx, 1); renderStagedFilesUI(); };
    box.appendChild(d);
  });

  document.getElementById("btn-ingest-only").disabled = !state.stagedMainPdf;
  if (document.getElementById("btn-start-mt-translation")) {
    document.getElementById("btn-start-mt-translation").disabled = !state.stagedMainPdf;
  }
  document.getElementById("btn-start-translation").disabled = !state.stagedMainPdf;
}

/* ====================== Helper: Load & Save Full Paper Record ====================== */
async function loadFullPaperData(paperId) {
  let paper = await idbGet("papers", paperId);
  if (isServerSessionActive()) {
    try {
      const r = await apiFetch(`/api/library/${encodeURIComponent(paperId)}`);
      if (r.ok) {
        const d = await r.json();
        paper = d.paper || paper;
      }
    } catch (_) {}
  }
  return paper;
}

async function saveFullPaperRecord(paperRecord) {
  await idbPut("papers", paperRecord);
  if (isServerSessionActive()) {
    try {
      await apiFetch(`/api/library/${encodeURIComponent(paperRecord.id)}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(paperRecord)
      });
    } catch (_) {}
  } else if (window.scilitStorage) {
    await window.scilitStorage.mirrorPaperToLocalDisk(paperRecord);
  }
}

/* ====================== Add Paper by Article Title or DOI ====================== */
async function handleDoiOrTitleSearch() {
  const input = document.getElementById("doi-query-input");
  const statusEl = document.getElementById("doi-search-status");
  const listEl = document.getElementById("doi-search-results");
  const q = input.value.trim();
  if (!q) return;

  const btn = document.getElementById("btn-run-doi-search");
  btn.disabled = true;
  btn.textContent = "⏳ 检索中...";
  statusEl.textContent = "正在从 OpenAlex 与 Crossref 学术数据库检索文献元数据...";
  listEl.innerHTML = "";

  try {
    const items = await window.searchScholarlyMetadata(q);
    if (!items || items.length === 0) {
      statusEl.textContent = "⚠️ 未找到匹配的文献，请尝试输入完整的英文标题或准确的 DOI（如 10.1016/j.cell.2018.10.013）。";
      return;
    }
    statusEl.textContent = `✅ 共检索到 ${items.length} 条匹配文献，点击右侧「➕ 加入文献库」即可入库（暂不翻译，可随时按需翻译或挂载 PDF）：`;

    items.forEach(item => {
      const card = document.createElement("div");
      card.className = "rc-item-card";
      card.innerHTML = `
        <div class="rc-item-main">
          <div class="rc-item-title">
            <strong>${escapeHtml(item.title_en)}</strong>
          </div>
          <div style="font-size:0.8rem;color:var(--text-muted);margin-top:3px;">
            ${escapeHtml([item.authors, item.journal ? `《${item.journal}》` : "", item.year, item.doi ? `DOI: ${item.doi}` : "", item.cited_by_count ? `被引 ${item.cited_by_count}` : ""].filter(Boolean).join(" · "))}
          </div>
          ${item.abstract_en ? `<div class="rc-preview" style="white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapeHtml(item.abstract_en)}</div>` : ""}
        </div>
        <div class="rc-item-actions" style="flex-direction:column;align-items:flex-end;">
          <button class="btn btn-primary btn-xs add-doi-item-btn">➕ 加入文献库</button>
          ${item.oa_pdf_url ? `<a href="${escapeHtml(item.oa_pdf_url)}" target="_blank" rel="noopener" class="mini-link" style="font-size:0.74rem;">🔗 下载 OA PDF ↗</a>` : ""}
        </div>
      `;

      card.querySelector(".add-doi-item-btn").addEventListener("click", async e => {
        const addBtn = e.currentTarget;
        addBtn.disabled = true;
        addBtn.textContent = "⏳ 入库中...";
        const colVal = document.getElementById("doi-collection-input").value.trim() || "组会待汇报";
        const extraTags = document.getElementById("doi-tags-input").value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        const mergedTags = Array.from(new Set([...(item.tags || []), ...extraTags]));
        ensureCollectionPathExists(normalizeColPath(colVal), true);

        const slug = (item.doi || item.title_en || "paper").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 32);
        const pid = `${slug}-${Date.now().toString(36).slice(-4)}`;
        const htmlEn = window.buildMetadataOnlyEnglishHtml(item);
        const plainEn = (item.title_en + " " + (item.abstract_en || "")).trim();

        const record = {
          id: pid,
          title_zh: "",
          title_en: item.title_en,
          authors: item.authors || "",
          journal: item.journal || "",
          year: item.year || "",
          doi: item.doi || "",
          abstract_en: item.abstract_en || "",
          collection: colVal,
          tags: mergedTags,
          starred: false,
          status: "untranslated",
          added_at: new Date().toISOString(),
          fig_count: 0,
          supp_count: 0,
          movie_count: 0,
          summary_preview: item.abstract_en ? item.abstract_en.slice(0, 360) + "..." : "已检索入库元数据（尚未挂载全文 PDF，尚未进行中文翻译）。",
          rendered_html: "",
          rendered_html_zh: "",
          rendered_html_en: htmlEn,
          raw_chunks: item.abstract_en ? [{ chunk_id: 0, section_heading: "Abstract", part: 1, text: `## Abstract\n\n${item.abstract_en}` }] : [],
          raw_main_figures: [],
          raw_supp_figures: [],
          supp_movies: [],
          ai_context: plainEn.slice(0, 30000)
        };

        await saveFullPaperRecord(record);
        await loadLibraryCatalog();
        selectPaperRow(pid);
        document.getElementById("modal-doi-search").classList.add("hidden");
        // Automatically detect & fetch full-text PDF in background right after DOI/Title ingest!
        if (window.autoEnsurePaperPdf) {
          window.autoEnsurePaperPdf(pid, {
            interactive: false,
            toast: true,
            directUrl: item.oa_pdf_url || ""
          });
        }
      });

      listEl.appendChild(card);
    });
  } catch (err) {
    statusEl.textContent = "❌ 检索出错：" + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "🔍 检索文献";
  }
}

/* ====================== Step A: Ingest PDF Only (or Ingest + Translate) ====================== */
async function ingestStagedFiles(translateMode = "none") {
  if (!state.stagedMainPdf) return;
  if (translateMode === true) translateMode = "ai";
  if (translateMode === false) translateMode = "none";
  if (translateMode === "ai" && !window.scilitAI.isConfigured()) {
    alert("请先在「⚙️ AI 设置」中选择可用的 AI 引擎并配置 API Key，或点击旁边的「🌐 入库并用非AI翻译（零Token）」。");
    document.getElementById("btn-open-settings").click();
    return;
  }

  document.getElementById("upload-stage-form").classList.add("hidden");
  document.getElementById("upload-progress-view").classList.remove("hidden");

  const stepTitle = document.getElementById("trans-step-title");
  const stepPct = document.getElementById("trans-step-pct");
  const fill = document.getElementById("trans-progress-fill");
  const logBox = document.getElementById("trans-log-stream");
  logBox.textContent = "";

  const setProg = (pct, title, logLine) => {
    stepPct.textContent = `${Math.round(pct)}%`;
    fill.style.width = `${Math.min(100, Math.max(2, pct))}%`;
    if (title) stepTitle.textContent = title;
    if (logLine) {
      logBox.textContent += logLine + "\n";
      logBox.scrollTop = logBox.scrollHeight;
    }
  };

  state.abortCtrl = new AbortController();
  const signal = state.abortCtrl.signal;

  try {
    setProg(15, "正在解析 PDF 英文原文、识别插图与检索文献元数据...", "▶ 正在提取 PDF 文本结构与高清插图...");
    let paperId = `paper-${Date.now().toString(36)}`;
    let parsed = null;

    if (isServerSessionActive()) {
      const fd = new FormData();
      fd.append("main_pdf", state.stagedMainPdf);
      for (const sf of state.stagedSuppPdfs) fd.append("supp_pdfs", sf);
      for (const mv of state.stagedMovies) fd.append("movies", mv);
      const r = await apiFetch("/api/upload-and-parse", { method: "POST", body: fd, signal });
      if (!r.ok) throw new Error(`PDF 解析错误: ${await r.text()}`);
      const resJson = await r.json();
      paperId = resJson.paper_id;
      parsed = resJson.parsed;
    } else {
      parsed = await window.parsePaperPdfInBrowser({
        mainFile: state.stagedMainPdf,
        suppFiles: state.stagedSuppPdfs,
        movieFiles: state.stagedMovies,
        onProgress: msg => setProg(35, msg)
      });
    }

    // Auto-enrich scholarly metadata via DOI or Title!
    setProg(65, "正在联网自动校准文献元数据（作者 / 期刊 / 年份 / DOI）...", "▶ 正在匹配 Crossref / OpenAlex 元数据...");
    try {
      const lookupKey = parsed.metadata?.doi || parsed.metadata?.title;
      if (lookupKey && lookupKey.length > 6) {
        const cands = await window.searchScholarlyMetadata(lookupKey);
        if (cands && cands.length > 0) {
          const hit = cands[0];
          if (parsed.metadata.doi || hit.title_en.toLowerCase().slice(0, 22) === (parsed.metadata.title || "").toLowerCase().slice(0, 22)) {
            parsed.metadata.title = hit.title_en || parsed.metadata.title;
            parsed.metadata.authors = hit.authors || parsed.metadata.authors;
            parsed.metadata.journal = hit.journal || parsed.metadata.journal;
            parsed.metadata.year = hit.year || parsed.metadata.year;
            parsed.metadata.doi = hit.doi || parsed.metadata.doi;
            parsed.metadata.auto_tags = hit.tags || [];
            setProg(80, null, `✓ 已自动补全元数据: ${parsed.metadata.journal} (${parsed.metadata.year}) · ${parsed.metadata.authors.slice(0, 50)}`);
          }
        }
      }
    } catch (_) {}

    const htmlEn = window.buildEnglishOriginalHtml(parsed);
    const plainEn = htmlEn.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const colVal = normalizeColPath(document.getElementById("upload-collection-input").value) || "组会待汇报";
    const userTags = document.getElementById("upload-tags-input").value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const mergedTags = Array.from(new Set([...(parsed.metadata.auto_tags || []), ...userTags]));
    if (parsed.metadata.journal && !mergedTags.includes(parsed.metadata.journal)) mergedTags.unshift(parsed.metadata.journal);
    ensureCollectionPathExists(colVal, true);

    const paperRecord = {
      id: paperId,
      title_zh: "",
      title_en: parsed.metadata.title,
      authors: parsed.metadata.authors || "",
      journal: parsed.metadata.journal || "",
      year: parsed.metadata.year || "",
      doi: parsed.metadata.doi || "",
      collection: colVal,
      tags: mergedTags,
      starred: false,
      status: "untranslated",
      added_at: new Date().toISOString(),
      fig_count: (parsed.main_figures || []).length,
      supp_count: (parsed.supp_figures || []).length,
      movie_count: (parsed.supp_movies || []).length,
      summary_preview: plainEn.slice(0, 360) + "...",
      rendered_html: "",
      rendered_html_zh: "",
      rendered_html_en: htmlEn,
      graphical_abstract: parsed.graphical_abstract || null,
      supp_movies: parsed.supp_movies || [],
      raw_chunks: parsed.chunks || [],
      raw_main_figures: parsed.main_figures || [],
      raw_supp_figures: parsed.supp_figures || [],
      ai_context: plainEn.slice(0, 30000)
    };

    const stagedPdfRef = state.stagedMainPdf;
    await saveFullPaperRecord(paperRecord);
    if (stagedPdfRef && window.scilitStorage) {
      await window.scilitStorage.savePdfBlob(paperId, stagedPdfRef, paperRecord);
    }

    state.stagedMainPdf = null;
    state.stagedSuppPdfs = [];
    state.stagedMovies = [];
    renderStagedFilesUI();

    await loadLibraryCatalog();
    selectPaperRow(paperId);

    if (translateMode === "ai") {
      await executeTranslationForRecord(paperRecord, { setProg, logBox, signal });
    } else if (translateMode === "mt") {
      await executeNonAITranslationForRecord(paperRecord, { setProg, logBox, signal });
    } else {
      setProg(100, "✅ 已入库！（未进行翻译，可随时阅读英文或按需点击翻译）", "✓ 入库完成！");
      document.getElementById("modal-upload").classList.add("hidden");
      await openPaperInReader(paperId, "en");
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      setProg(0, "❌ 解析入库失败", `\n❌ 错误: ${err.message}`);
      alert("处理 PDF 失败：" + err.message);
    }
  }
}

/* ====================== Step B: On-Demand Full Translation Anytime ====================== */
async function translateExistingPaperById(paperId, translateMode = "ai") {
  if (translateMode === "ai" && !window.scilitAI.isConfigured()) {
    alert("请先在右上角「⚙️ AI 设置」中选择可用的 AI 引擎并配置 API Key（或使用旁边的「🌐 非AI翻译（零Token）」）。");
    document.getElementById("btn-open-settings").click();
    return;
  }
  let paper = await loadFullPaperData(paperId);
  if (!paper) {
    alert("未找到该文献数据。");
    return;
  }

  // If this paper currently only has Abstract/metadata (<=1 chunk), ensure full PDF is parsed FIRST!
  if ((paper.raw_chunks || []).length <= 1) {
    if (isServerSessionActive()) {
      // Try auto-fetching PDF if not yet present, then reparse full text & figures from source.pdf
      if (!paper.has_pdf && window.autoEnsurePaperPdf) {
        await window.autoEnsurePaperPdf(paperId, { interactive: false, toast: false });
      }
      try {
        const rp = await apiFetch(`/api/library/${encodeURIComponent(paperId)}/reparse-pdf`, { method: "POST" });
        if (rp.ok) {
          const rdata = await rp.json();
          if (rdata?.paper && (rdata.paper.raw_chunks || []).length > 1) {
            paper = rdata.paper;
            await idbPut("papers", paper);
          }
        }
      } catch (_) {}
    } else if (window.scilitStorage && window.parsePdfInBrowser) {
      const localBlob = await window.scilitStorage.getLocalPdfBlob(paperId, paper);
      if (localBlob) {
        try {
          const parsed = await window.parsePdfInBrowser(localBlob, [], []);
          if (parsed?.chunks?.length > 1) {
            paper.raw_chunks = parsed.chunks;
            paper.raw_main_figures = parsed.main_figures || [];
            paper.graphical_abstract = parsed.graphical_abstract || null;
            paper.fig_count = paper.raw_main_figures.length;
            paper.has_pdf = true;
            await idbPut("papers", paper);
          }
        } catch (_) {}
      }
    }
  }

  if (!paper.raw_chunks || paper.raw_chunks.length === 0) {
    alert("该文献目前仅有标题元数据，尚无正文或摘要可翻译。请先在右侧栏点击「📎 手动挂载 PDF」或「🌐 自动获取 PDF」！");
    return;
  }

  document.getElementById("upload-stage-form").classList.add("hidden");
  document.getElementById("upload-progress-view").classList.remove("hidden");
  document.getElementById("modal-upload").classList.remove("hidden");

  const stepTitle = document.getElementById("trans-step-title");
  const stepPct = document.getElementById("trans-step-pct");
  const fill = document.getElementById("trans-progress-fill");
  const logBox = document.getElementById("trans-log-stream");
  logBox.textContent = "";

  const setProg = (pct, title, logLine) => {
    stepPct.textContent = `${Math.round(pct)}%`;
    fill.style.width = `${Math.min(100, Math.max(2, pct))}%`;
    if (title) stepTitle.textContent = title;
    if (logLine) {
      logBox.textContent += logLine + "\n";
      logBox.scrollTop = logBox.scrollHeight;
    }
  };

  state.abortCtrl = new AbortController();
  try {
    if (translateMode === "mt") {
      await executeNonAITranslationForRecord(paper, { setProg, logBox, signal: state.abortCtrl.signal });
    } else {
      await executeTranslationForRecord(paper, { setProg, logBox, signal: state.abortCtrl.signal });
    }
  } catch (err) {
    if (err.name === "AbortError") {
      setProg(0, "已中止翻译任务", "\n⚠ 用户中止了全文翻译（英文原文仍完好保留）。");
    } else {
      setProg(0, "❌ 翻译过程中出错", `\n❌ 错误详情: ${err.message}`);
      alert("翻译出错：" + err.message);
    }
  }
}

async function executeTranslationForRecord(paperRecord, { setProg, logBox, signal }) {
  const chunks = paperRecord.raw_chunks || [];
  const mainFigs = paperRecord.raw_main_figures || [];
  const suppFigs = paperRecord.raw_supp_figures || [];
  const suppMovies = paperRecord.supp_movies || [];

  let titleZh = paperRecord.title_en;
  setProg(10, "第一步：精译论文标题与全部主图图注（Main Figure Legends）...", `▶ 开始全文逐字精译: ${paperRecord.title_en}`);
  const titleReply = await window.scilitAI.stream({
    systemPrompt: "请将以下英文学术论文标题准确翻译为中文学术标题，只输出中文译题本身，不要引号或多余解释。",
    userPrompt: paperRecord.title_en,
    signal
  });
  if (titleReply && titleReply.trim()) titleZh = titleReply.trim().replace(/^["《]|["》]$/g, "");
  setProg(15, null, `✓ 中文标题: ${titleZh}`);

  if (mainFigs.length > 0) {
    const capInput = {};
    for (const f of mainFigs) capInput[f.id] = f.caption_en;
    const capRaw = await window.scilitAI.stream({
      systemPrompt: window.SCILIT_PROMPTS.CAPTION_SYSTEM,
      userPrompt: JSON.stringify(capInput, null, 2),
      signal
    });
    try {
      const jsonMatch = capRaw.match(/\{[\s\S]*\}/);
      const capObj = JSON.parse(jsonMatch ? jsonMatch[0] : capRaw);
      for (const f of mainFigs) {
        if (capObj[f.id]) f.caption_zh = capObj[f.id];
      }
      setProg(22, null, `✓ 已完成 ${mainFigs.length} 张主图图注的逐字翻译`);
    } catch (_) {
      for (const f of mainFigs) f.caption_zh = f.caption_en;
    }
  }

  const placedFigIds = new Set();
  const htmlSections = [];

  htmlSections.push(`
    <header id="sec-paper-header" class="paper-top-header">
      <div class="journal-pill" style="margin-bottom:10px;">
        ${escapeHtml([paperRecord.journal, paperRecord.year, paperRecord.doi ? `DOI: ${paperRecord.doi}` : ""].filter(Boolean).join(" · ") || "Academic Article")}
      </div>
      <h1>${escapeHtml(titleZh)}</h1>
      <p style="color:var(--text-muted);font-style:italic;margin-bottom:12px;">${escapeHtml(paperRecord.title_en)}</p>
      ${paperRecord.authors ? `<p style="font-size:0.9rem;"><strong>作者：</strong>${escapeHtml(paperRecord.authors)}</p>` : ""}
      ${paperRecord.graphical_abstract?.image ? `
        <figure id="fig-ga" class="paper-figure">
          <img src="${paperRecord.graphical_abstract.image}" alt="Graphical Abstract" />
          <figcaption><strong>Graphical Abstract（图文摘要）</strong></figcaption>
        </figure>
      ` : ""}
    </header>
  `);

  for (let i = 0; i < chunks.length; i++) {
    const ck = chunks[i];
    const basePct = 24 + ((i / Math.max(1, chunks.length)) * 58);
    setProg(
      basePct,
      `第二步：逐字精译正文 (${i + 1}/${chunks.length}) · ${ck.section_heading}...`,
      `\n▶ [${i + 1}/${chunks.length}] 正在逐字精译: ${ck.section_heading} ...`
    );

    let previewAnchor = logBox.textContent;
    let chunkZh = await window.scilitAI.stream({
      systemPrompt: window.SCILIT_PROMPTS.TRANSLATION_SYSTEM,
      userPrompt: `请严格逐句逐字忠实翻译以下论文正文片段（不要总结或删减任何内容，专业词汇在中文后加括号注英文原词，保留 Figure/Video 引用并用 [[Figure X]] 包裹）：\n\n${ck.text}`,
      signal,
      onDelta: (_, fullSoFar) => {
        logBox.textContent = previewAnchor + fullSoFar.slice(-420);
        logBox.scrollTop = logBox.scrollHeight;
      }
    });

    // Automatic Recheck Gate
    const trimmedZh = (chunkZh || "").trim();
    const tooShort = ck.text.length > 320 && trimmedZh.length < ck.text.length * 0.22;
    const hasLongUntranslatedEng = /\b[A-Za-z]{3,}(?:\s+[A-Za-z0-9,.;:()'\-]+){24,}/.test(trimmedZh);
    const abruptEnding = trimmedZh.length > 40 && !/[。！？.!?”"'\)\]）…|>`*:：]$/.test(trimmedZh);

    if (tooShort || hasLongUntranslatedEng || abruptEnding) {
      logBox.textContent = previewAnchor + `🔍 [自动 Recheck] 检测到该段疑似显示不全或截断，正在自动拆分重译修复...\n`;
      const subParas = ck.text.split(/\n{2,}/);
      const mid = Math.max(1, Math.ceil(subParas.length / 2));
      const subBatches = subParas.length > 1
        ? [subParas.slice(0, mid).join("\n\n"), subParas.slice(mid).join("\n\n")]
        : [ck.text];
      const fixedParts = [];
      for (const sb of subBatches) {
        if (!sb.trim()) continue;
        const subOut = await window.scilitAI.stream({
          systemPrompt: window.SCILIT_PROMPTS.TRANSLATION_SYSTEM,
          userPrompt: `请严格逐句逐字完整翻译以下英文段落（注意补全结尾，切勿遗漏或缩写任何句子，保留 [[Figure X]] 引用）：\n\n${sb}`,
          signal
        });
        fixedParts.push(subOut);
      }
      if (fixedParts.join("\n\n").trim().length >= trimmedZh.length) {
        chunkZh = fixedParts.join("\n\n");
      }
      logBox.textContent = previewAnchor + `🔧 [自动 Recheck 已修复] 该段已完成分段重译补全（${chunkZh.length} 字）\n`;
    } else {
      logBox.textContent = previewAnchor + `✓ 已完成该段逐字翻译并通过完整性自检（${chunkZh.length} 字）\n`;
    }

    chunkZh = stripInjectedChunkCritique(chunkZh);
    let chunkHtml = `<section id="trans-chunk-${i}" class="translated-section">${renderMarkdownWithFigRefs(chunkZh)}`;
    if (!Array.isArray(paperRecord.bilingual_pairs)) paperRecord.bilingual_pairs = [];
    paperRecord.bilingual_pairs[i] = { idx: i, en: ck.text || "", zh: chunkZh || "" };
    for (const mf of mainFigs) {
      if (placedFigIds.has(mf.id)) continue;
      const figRe = new RegExp(`\\b(?:Figure|Fig\\.?|Figures|Figs\\.?)\\s*${mf.num}[A-Za-z]?\\b`, "i");
      if (figRe.test(ck.text) || figRe.test(chunkZh)) {
        placedFigIds.add(mf.id);
        chunkHtml += renderMainFigureHtml(mf);
      }
    }
    chunkHtml += `</section>`;
    htmlSections.push(chunkHtml);
  }

  const remainingMain = mainFigs.filter(mf => !placedFigIds.has(mf.id));
  if (remainingMain.length > 0) {
    htmlSections.push(`<section id="sec-remaining-figs"><h2>主图汇总（Main Figures）</h2>${remainingMain.map(renderMainFigureHtml).join("\n")}</section>`);
  }

  if (suppFigs.length > 0 || suppMovies.length > 0) {
    let suppHtml = `<section id="sec-supp-materials">
      <h2>Supplementary Figures &amp; Movies（补充图表与视频 · 保留原版英文图注）</h2>`;
    for (const sf of suppFigs) {
      suppHtml += `
        <figure id="${escapeHtml(sf.id)}" class="paper-figure">
          ${sf.image ? `<img src="${sf.image}" alt="${escapeHtml(sf.label)}" />` : ""}
          <figcaption>
            <span class="supp-verbatim-tag">Original Caption Preserved</span><br/>
            ${escapeHtml(sf.caption_en).replace(/\n/g, "<br/>")}
          </figcaption>
        </figure>`;
    }
    for (const mv of suppMovies) {
      suppHtml += `
        <div id="${escapeHtml(mv.id)}" class="movie-card">
          <span class="supp-verbatim-tag">Supplementary Multimedia · Original Caption</span>
          <h4>🎬 ${escapeHtml(mv.label)}</h4>
          ${mv.file
            ? `<video controls preload="metadata" src="${mv.file}"></video>`
            : (paperRecord.doi
                ? `<p style="font-size:0.84rem;"><a href="https://doi.org/${encodeURIComponent(paperRecord.doi)}" target="_blank" rel="noopener">🔗 前往期刊官网查看原版在线视频 (${escapeHtml(mv.label)}) ↗</a></p>`
                : "")}
          <p style="font-size:0.86rem;margin:6px 0 0;">${escapeHtml(mv.caption_en)}</p>
        </div>`;
    }
    suppHtml += `</section>`;
    htmlSections.push(suppHtml);
  }

  setProg(98, "✅ 全文逐字翻译完成，正在保存...", "\n✅ 全部正文与主图图注翻译完成！（如需在文末添加总结、实验设计批判与答辩话术，可在阅读器文末一键按需生成）");

  const renderedHtmlZh = htmlSections.join("\n\n");
  const plainForAI = renderedHtmlZh.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  paperRecord.title_zh = titleZh;
  paperRecord.status = "completed";
  paperRecord.rendered_html = renderedHtmlZh;
  paperRecord.rendered_html_zh = renderedHtmlZh;
  paperRecord.summary_preview = plainForAI.slice(0, 360) + "...";
  paperRecord.ai_context = plainForAI.slice(0, 30000);

  await saveFullPaperRecord(paperRecord);
  document.getElementById("modal-upload").classList.add("hidden");
  await loadLibraryCatalog();
  await openPaperInReader(paperRecord.id, "zh");
}

async function generateOptionalCritiqueForCurrentPaper(replaceExisting = false) {
  const p = state.currentPaper;
  if (!p) return;
  if (!window.scilitAI.isConfigured()) {
    alert("请先在右上角「⚙️ AI 设置」中配置可用的 AI 引擎（或连通本机 Antigravity）。");
    document.getElementById("btn-open-settings")?.click();
    return;
  }

  const article = document.getElementById("reader-article");
  if (!article) return;

  const cta = document.getElementById("optional-critique-cta");
  const btn = document.getElementById(replaceExisting ? "btn-regenerate-optional-critique" : "btn-generate-optional-critique");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ 正在生成总结、实验设计批判与答辩话术...";
  }

  // Create or reuse live streaming container at the very bottom of the article
  let sec = article.querySelector("#sec-critical-summary");
  if (!sec) {
    sec = document.createElement("section");
    sec.id = "sec-critical-summary";
    sec.className = "critical-summary-section";
    if (cta) article.insertBefore(sec, cta);
    else article.appendChild(sec);
  }
  sec.innerHTML = `<p class="text-muted">⏳ 正在基于全文撰写【核心新颖点、科学意义、背景词汇、实验设计批判性审视与组会答辩话术】...</p>`;
  sec.scrollIntoView({ behavior: "smooth", block: "start" });

  const fullContextSample = (p.raw_chunks && p.raw_chunks.length > 0)
    ? p.raw_chunks.map(c => c.text).join("\n\n").slice(0, 26000)
    : (p.ai_context || article.textContent || "").slice(0, 26000);

  try {
    let critiqueMd = "";
    await window.scilitAI.stream({
      systemPrompt: window.SCILIT_PROMPTS.SUMMARY_CRITIQUE_SYSTEM,
      userPrompt: `论文标题：${p.title_en || ""}\n中文译题：${p.title_zh || ""}\n\n论文核心全文摘录：\n${fullContextSample}`,
      onDelta: (_, full) => {
        critiqueMd = full;
        sec.innerHTML = renderMarkdownWithFigRefs(full);
      }
    });

    const secHtml = `<section id="sec-critical-summary" class="critical-summary-section">${renderMarkdownWithFigRefs(critiqueMd)}</section>`;
    let baseHtml = (p.rendered_html_zh || p.rendered_html || "").replace(/<section[^>]*id="sec-critical-summary"[\s\S]*?<\/section>/gi, "").trim();
    const updatedHtml = baseHtml + "\n\n" + secHtml;

    p.rendered_html_zh = updatedHtml;
    p.rendered_html = updatedHtml;
    await saveFullPaperRecord(p);
    renderReaderArticle();
    renderReaderTOC();
    applyAllAnnotationsToDOM();
    if (typeof window.showStudioToast === "function") {
      window.showStudioToast("✅ 已在文末添加总结、实验设计批判与答辩话术！", "success", 3600);
    }
  } catch (err) {
    sec.innerHTML = `<p style="color:#dc2626;">❌ 生成失败：${escapeHtml(err.message)}</p>`;
    if (btn) {
      btn.disabled = false;
      btn.textContent = replaceExisting ? "🔄 重新生成文末总结与批判" : "✨ 生成并添加到文末";
    }
  }
}

async function removeOptionalCritiqueForCurrentPaper() {
  const p = state.currentPaper;
  if (!p) return;
  if (!confirm("确定移除文末的「总结、实验设计批判与答辩话术」章节吗？（不会影响正文译文，随时可重新生成）")) return;
  const cleaned = (p.rendered_html_zh || p.rendered_html || "").replace(/<section[^>]*id="sec-critical-summary"[\s\S]*?<\/section>/gi, "").trim();
  p.rendered_html_zh = cleaned;
  p.rendered_html = cleaned;
  await saveFullPaperRecord(p);
  renderReaderArticle();
  renderReaderTOC();
  applyAllAnnotationsToDOM();
  if (typeof window.showStudioToast === "function") {
    window.showStudioToast("🗑️ 已移除文末总结与批判章节", "info", 2600);
  }
}

function renderMainFigureHtml(mf) {
  const capHtml = mf.caption_zh
    ? renderMarkdownWithFigRefs(mf.caption_zh)
    : `<p>${escapeHtml(mf.caption_en)}</p>`;
  return `
    <figure id="${escapeHtml(mf.id)}" class="paper-figure">
      ${mf.image ? `<img src="${mf.image}" alt="${escapeHtml(mf.label)}" />` : ""}
      <figcaption>${capHtml}</figcaption>
    </figure>`;
}

/* ====================== Open Paper in Interactive Reader ====================== */
async function openPaperInReader(paperId, preferredLang = null) {
  let paper = await idbGet("papers", paperId);
  let anns = (await idbGet("annotations", paperId))?.annotations || null;
  let chat = (await idbGet("chats", paperId))?.chat_history || null;
  let lastFetchErr = "";

  if (isServerSessionActive()) {
    // Retry up to 2 times for remote tunnels so transient drops never fail silently
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const r = await apiFetch(`/api/library/${encodeURIComponent(paperId)}`);
        if (r.ok) {
          const d = await r.json();
          if (d.paper) {
            paper = d.paper;
            if (!paper.rendered_html && paper.rendered_html_zh) {
              paper.rendered_html = paper.rendered_html_zh;
            }
            // Cache locally in IDB so subsequent opens on this device are instant!
            try { await idbPut("papers", paper); } catch (_) {}
          }
          if (!anns || (d.annotations && d.annotations.length > anns.length)) anns = d.annotations;
          if (!chat || (d.chat_history && d.chat_history.length > chat.length)) chat = d.chat_history;
          lastFetchErr = "";
          break;
        } else {
          lastFetchErr = `HTTP ${r.status}`;
        }
      } catch (err) {
        lastFetchErr = err?.message || "网络传输中断";
      }
      if (attempt < 2) await new Promise(res => setTimeout(res, 600));
    }
  } else if (!paper) {
    const meta = state.catalog.find(x => x.id === paperId);
    if (meta && meta.data_url) {
      try {
        const url = window.scilitAuth ? window.scilitAuth.assetUrl(meta.data_url) : `./${meta.data_url}`;
        const r = await fetch(url);
        if (r.ok) paper = await r.json();
        else lastFetchErr = `HTTP ${r.status}`;
      } catch (err) {
        lastFetchErr = err?.message || "网络错误";
      }
    }
  }

  if (!paper) {
    alert(`无法加载该文献正文数据${lastFetchErr ? `（原因：${lastFetchErr}）` : ""}。\n请检查远程连接是否正常或刷新重试。`);
    return;
  }

  state.currentPaper = paper;
  state.annotations = anns || [];
  _annUndoStack.length = 0;
  _annRedoStack.length = 0;
  updateAnnotationUndoRedoUI();
  state.chatHistory = chat || [];
  state.selectedPaperId = paperId;
  state.readerLang = preferredLang || (isPaperTranslated(paper) ? "zh" : "en");

  document.getElementById("tab-btn-reader").disabled = false;
  switchWorkspaceView("reader");
  updateReaderLanguageUI();

  renderReaderArticle();
  renderReaderTOC();
  applyAllAnnotationsToDOM();
  if (window.injectInlineRecheckControls) window.injectInlineRecheckControls();
  renderAnnotationsList();
  renderCopilotHistory();
  document.getElementById("reader-scroll-container").scrollTop = 0;
}

function setReaderLanguage(lang) {
  if (!state.currentPaper) return;
  state.readerLang = (lang === "en" || lang === "pdf") ? lang : "zh";
  updateReaderLanguageUI();
  renderReaderArticle();
  renderReaderTOC();
  if (state.readerLang !== "pdf") {
    applyAllAnnotationsToDOM();
    if (window.injectInlineRecheckControls) window.injectInlineRecheckControls();
  }
}

function updateReaderLanguageUI() {
  document.querySelectorAll("#reader-lang-switch .lang-seg-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.lang === state.readerLang);
  });
  const translated = isPaperTranslated(state.currentPaper);
  const topTransBtn = document.getElementById("btn-reader-translate-now");
  if (topTransBtn) topTransBtn.classList.toggle("hidden", translated);
  const topMtBtn = document.getElementById("btn-reader-translate-mt");
  if (topMtBtn) topMtBtn.classList.toggle("hidden", translated);
}

function renderReaderArticle() {
  const article = document.getElementById("reader-article");
  const blankBox = document.getElementById("reader-untranslated-blank");
  const pdfView = document.getElementById("reader-pdf-view");
  const p = state.currentPaper;
  if (!p) return;

  if (state.readerLang === "pdf") {
    article.classList.add("hidden");
    blankBox?.classList.add("hidden");
    pdfView?.classList.remove("hidden");
    if (window.renderOriginalPdfInReader) window.renderOriginalPdfInReader(p);
    return;
  }
  pdfView?.classList.add("hidden");

  const translated = isPaperTranslated(p);

  // Requirement 3: When viewing Chinese ("zh") and user has NOT confirmed translation yet -> show blank state!
  if (state.readerLang === "zh" && !translated) {
    article.innerHTML = "";
    article.classList.add("hidden");
    blankBox?.classList.remove("hidden");
    return;
  }

  blankBox?.classList.add("hidden");
  article.classList.remove("hidden");

  let html = "";
  if (state.readerLang === "en") {
    if (p.rendered_html_en) {
      html = p.rendered_html_en;
    } else if (p.raw_chunks && p.raw_chunks.length > 0) {
      html = window.buildEnglishOriginalHtml({
        metadata: { title: p.title_en, authors: p.authors, journal: p.journal, year: p.year, doi: p.doi },
        graphical_abstract: p.graphical_abstract,
        main_figures: p.raw_main_figures || [],
        supp_figures: p.raw_supp_figures || [],
        supp_movies: p.supp_movies || [],
        chunks: p.raw_chunks
      });
    } else {
      html = window.buildMetadataOnlyEnglishHtml(p);
    }
  } else {
    html = p.rendered_html_zh || p.rendered_html || "";
  }

  // If the imported paper had supp_movies metadata not yet rendered at bottom, append them cleanly
  const movies = p.supp_movies || [];
  if (movies.length > 0 && !html.includes("video-S1") && !html.includes("Supplementary Multimedia")) {
    html += `<section id="sec-supp-movies" class="paper-section">
      <h2>Supplementary Videos / Movies（补充视频 · 保留原版英文图注）</h2>
      ${movies.map(mv => `
        <div id="${escapeHtml(mv.id)}" class="movie-card">
          <span class="supp-verbatim-tag">Supplementary Multimedia · Original Caption</span>
          <h4>🎬 ${escapeHtml(mv.label)}</h4>
          ${mv.file
            ? `<video controls preload="metadata" src="${mv.file}"></video>`
            : (p.doi
                ? `<p style="font-size:0.84rem;"><a href="https://doi.org/${encodeURIComponent(p.doi)}" target="_blank" rel="noopener">🔗 前往原刊在线播放 ${escapeHtml(mv.label)} ↗</a></p>`
                : "")}
          <p style="font-size:0.86rem;margin:6px 0 0;">${escapeHtml(mv.caption_en)}</p>
        </div>
      `).join("")}
    </section>`;
  }

  article.innerHTML = html;

  // In Chinese translated view, render an optional on-demand footer control for Summary / Critique / Defense!
  if (state.readerLang === "zh" && translated) {
    const hasCritique = !!article.querySelector("#sec-critical-summary");
    const ctaDiv = document.createElement("div");
    ctaDiv.id = "optional-critique-cta";
    ctaDiv.style.cssText = "margin-top:28px;padding:18px 20px;border:1px dashed var(--border, #cbd5e1);border-radius:12px;background:var(--bg-subtle, #f8fafc);display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;";
    if (!hasCritique) {
      ctaDiv.innerHTML = `
        <div>
          <strong style="font-size:0.95rem;">✨ 按需添加：组会汇报总结 · 实验设计批判与答辩话术</strong>
          <div class="text-muted" style="font-size:0.82rem;margin-top:4px;">当前仅包含忠于原文的逐字中文译文与插图；如需补充核心新颖点、背景词汇表、实验设计批判性审视与答辩话术，可按需一键生成并追加至文末。</div>
        </div>
        <button id="btn-generate-optional-critique" class="btn btn-primary btn-sm">✨ 生成并添加到文末</button>
      `;
      ctaDiv.querySelector("#btn-generate-optional-critique")?.addEventListener("click", () => {
        generateOptionalCritiqueForCurrentPaper(false);
      });
    } else {
      ctaDiv.innerHTML = `
        <span class="text-muted" style="font-size:0.82rem;">已于文末附加组会总结、实验设计批判与答辩话术章节</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="btn-regenerate-optional-critique" class="btn btn-outline btn-xs">🔄 重新生成</button>
          <button id="btn-remove-optional-critique" class="btn btn-ghost btn-xs" style="color:var(--danger);">🗑️ 移除该章节</button>
        </div>
      `;
      ctaDiv.querySelector("#btn-regenerate-optional-critique")?.addEventListener("click", () => {
        generateOptionalCritiqueForCurrentPaper(true);
      });
      ctaDiv.querySelector("#btn-remove-optional-critique")?.addEventListener("click", () => {
        removeOptionalCritiqueForCurrentPaper();
      });
    }
    article.appendChild(ctaDiv);
  }

  // Rewrite protected library asset URLs (`library/...`, `user-library/...`) for remote host & token auth
  if (window.scilitAuth) {
    article.querySelectorAll("img[src], video[src], source[src]").forEach(el => {
      const rawSrc = el.getAttribute("src") || "";
      if (rawSrc.startsWith("library/") || rawSrc.startsWith("user-library/")) {
        el.setAttribute("src", window.scilitAuth.assetUrl(rawSrc));
      }
    });
  }

  // Assign deterministic `data-block-id` to every annotatable text block
  const blocks = article.querySelectorAll("p, li, figcaption, h1, h2, h3, h4, td");
  blocks.forEach((el, idx) => {
    el.dataset.blockId = `blk-${idx}`;
  });

  // Wrap every figure image in `.fig-pin-stage` for coordinate pin annotations + zoom lightbox
  const imgs = article.querySelectorAll("figure img, .paper-figure img");
  imgs.forEach((img, idx) => {
    const figEl = img.closest("figure") || img.parentElement;
    const stageId = figEl?.id || `fig-stage-${idx}`;
    if (!img.parentElement.classList.contains("fig-pin-stage")) {
      const wrapper = document.createElement("div");
      wrapper.className = "fig-pin-stage";
      wrapper.dataset.figStageId = stageId;
      img.parentNode.insertBefore(wrapper, img);
      wrapper.appendChild(img);
    }
    img.addEventListener("click", e => {
      if (state.pinMode || e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        const rect = img.getBoundingClientRect();
        const xPct = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
        const yPct = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
        openNoteModalForFigurePin(stageId, img.alt || stageId, xPct, yPct);
      } else {
        document.getElementById("lightbox-img").src = img.src;
        document.getElementById("lightbox").classList.remove("hidden");
      }
    });
  });

  // Auto-index all figure containers (handles `<figure id="fig-1">`, `<figure id="fig1">`, `.figure-container`, `.fig-card`, etc.)
  article.querySelectorAll("figure, .paper-figure, .figure-container, .figure-block, .fig-card, .movie-card").forEach((figEl, fIdx) => {
    const idRaw = figEl.getAttribute("id") || "";
    const altRaw = figEl.querySelector("img")?.getAttribute("alt") || "";
    const capRaw = (figEl.querySelector("figcaption, .figure-img-caption, h4")?.textContent || "").slice(0, 120);
    const key = normalizeFigKeyFromText(idRaw) || normalizeFigKeyFromText(altRaw) || normalizeFigKeyFromText(capRaw);
    if (key) {
      figEl.dataset.figKey = key;
      if (!figEl.id) figEl.id = key.startsWith("fig-s") ? `fig-S${key.slice(5)}` : key;
    } else if (!figEl.id) {
      figEl.id = `fig-auto-${fIdx + 1}`;
    }
  });

  // Remove legacy broken inline `onclick="jumpToFig(...)"` attributes so delegated listener handles all jumps cleanly
  article.querySelectorAll("a[onclick]").forEach(a => {
    if ((a.getAttribute("onclick") || "").includes("jumpToFig")) {
      a.removeAttribute("onclick");
      a.classList.add("fig-ref");
    }
  });

  // Safely auto-linkify bare `Figure 1A` / `Figs. 2B–D` / `Extended Data Fig. 1` / `图 1A` / `补充图 S2` in text nodes!
  autoLinkifyFigureRefsInDOM(article);
}

function autoLinkifyFigureRefsInDOM(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const p = node.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest("a, button, figcaption, .figure-img-caption, h1, h2, h3, h4, code, pre, script, style")) {
        return NodeFilter.FILTER_REJECT;
      }
      return /(?:Extend(?:ed)?\s+Data\s+(?:Figures?|Figs?\.?)|(?:Supplemental|Supplementary)\s+(?:Figures?|Figs?\.?)|Figures?|Figs?\.?|Videos?|Movies?|扩展(?:数据)?图|补充图|附图|图)\s*S?\s*\d+/i.test(node.nodeValue || "")
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    }
  });

  const textNodes = [];
  let cur;
  while ((cur = walker.nextNode())) textNodes.push(cur);

  const refRe = /(\b(?:Extend(?:ed)?\s+Data\s+(?:Figures?|Figs?\.?)|(?:Supplemental|Supplementary)\s+(?:Figures?|Figs?\.?)|Figures?|Figs?\.?|Videos?|Movies?)\s*S?\s*\d+[A-Za-z]?(?:\s*(?:,|and|&|–|-|to)\s*S?\s*\d*[A-Za-z]?)*|(?:扩展(?:数据)?图|补充图|附图|图)\s*S?\s*\d+[A-Za-z]?)/gi;

  for (const tNode of textNodes) {
    const raw = tNode.nodeValue || "";
    refRe.lastIndex = 0;
    if (!refRe.test(raw)) continue;
    refRe.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = refRe.exec(raw)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(raw.slice(last, m.index)));
      const href = resolveFigHref(m[0]);
      if (href && href !== "#") {
        const a = document.createElement("a");
        a.className = "fig-ref";
        a.href = href;
        a.textContent = m[0];
        frag.appendChild(a);
      } else {
        frag.appendChild(document.createTextNode(m[0]));
      }
      last = m.index + m[0].length;
    }
    if (last < raw.length) frag.appendChild(document.createTextNode(raw.slice(last)));
    tNode.parentNode?.replaceChild(frag, tNode);
  }
}

function findSmartFigureTarget(article, rawHref, labelText = "") {
  if (!article) return null;
  if (/\btables?\b|附表|补充表|扩展(?:数据)?表/i.test(labelText)) return null;
  const cleanId = String(rawHref || "").replace(/^#+/, "").trim();
  const labelKey = normalizeFigKeyFromText(labelText);

  // 1. Prefer canonical labelKey if rawHref was mis-resolved (e.g. "Extend Data Fig. 1" had href="#fig-1")
  if (labelKey && cleanId && normalizeFigKeyFromText(cleanId) !== labelKey) {
    const byLabelKey = article.querySelector(`[data-fig-key="${CSS.escape(labelKey)}"]`) || article.querySelector(`[id="${CSS.escape(labelKey)}"]`);
    if (byLabelKey) return byLabelKey;
  }

  // 2. Direct ID match (exact or case-insensitive)
  if (cleanId) {
    const direct = article.querySelector(`[id="${CSS.escape(cleanId)}"]`) || document.getElementById(cleanId);
    if (direct && article.contains(direct)) return direct;
    const lower = cleanId.toLowerCase();
    const ci = Array.from(article.querySelectorAll("[id]")).find(el => el.id.toLowerCase() === lower);
    if (ci) return ci;
  }

  // 3. Canonical `data-fig-key` match (`fig-1` <-> `fig1`, `fig-s1` <-> `fig-S1`, `ed-fig-1`)
  const key = labelKey || normalizeFigKeyFromText(cleanId);
  if (key) {
    const byKey = article.querySelector(`[data-fig-key="${CSS.escape(key)}"]`);
    if (byKey) return byKey;

    // 4. Variant ID fallbacks (`fig-1` -> `fig1`, `ed-fig-1` <-> `fig-S1`)
    const numMatch = key.match(/^(?:ed-)?fig-(s?)(\d+)$/i);
    if (numMatch) {
      const isEd = key.startsWith("ed-");
      const sPart = numMatch[1] ? "s" : "";
      const n = numMatch[2];
      const candidates = isEd
        ? [`ed-fig-${n}`, `ed-fig${n}`, `fig-S${n}`, `fig-s${n}`, `supp-fig-${n}`]
        : [
            `fig-${sPart}${n}`, `fig-${sPart.toUpperCase()}${n}`,
            `fig${sPart}${n}`, `fig${sPart.toUpperCase()}${n}`,
            `figure-${sPart}${n}`, `figure${sPart}${n}`,
            ...(sPart ? [`ed-fig-${n}`, `supp-fig-${n}`] : []),
          ];
      for (const cid of candidates) {
        const hit = article.querySelector(`[id="${CSS.escape(cid)}"]`);
        if (hit) return hit;
      }
    }

    // 5. Fallback to Supplementary section if a specific supplementary figure wasn't cropped
    if (key.startsWith("fig-s") || key.startsWith("video-s") || key.startsWith("ed-fig") || key === "sec-supp") {
      const suppSec = article.querySelector("#sec-supp-materials, #sec-supp-figs, #sec-supp-movies");
      if (suppSec) return suppSec;
    }
  }
  return null;
}

function scrollReaderToElement(targetEl) {
  if (!targetEl) return false;
  const scroller = document.getElementById("reader-scroll-container");
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 20) {
    const cRect = scroller.getBoundingClientRect();
    const tRect = targetEl.getBoundingClientRect();
    const destTop = Math.max(0, scroller.scrollTop + (tRect.top - cRect.top) - 64);
    scroller.scrollTo({ top: destTop, behavior: "smooth" });
  } else {
    targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  targetEl.classList.remove("flash-locate");
  void targetEl.offsetWidth; // trigger reflow so repeated clicks re-flash!
  targetEl.classList.add("flash-locate");
  setTimeout(() => targetEl.classList.remove("flash-locate"), 2400);
  return true;
}

// Global legacy helper & event delegation on `#reader-article` (survives annotation / Recheck DOM updates!)
window.jumpToFig = function (figId) {
  const article = document.getElementById("reader-article");
  const target = findSmartFigureTarget(article, figId, figId);
  if (target) scrollReaderToElement(target);
  return false;
};

document.addEventListener("DOMContentLoaded", () => {
  const article = document.getElementById("reader-article");
  if (!article) return;
  article.addEventListener("click", e => {
    const link = e.target.closest('a[href^="#"], a.fig-ref, a.fig-ref-pill');
    if (!link || !article.contains(link)) return;
    e.preventDefault();
    e.stopPropagation();
    const href = link.getAttribute("href") || "";
    const target = findSmartFigureTarget(article, href, link.textContent || "");
    if (target) {
      scrollReaderToElement(target);
    } else {
      // Show subtle non-blocking toast instead of silently doing nothing!
      let toast = document.getElementById("fig-jump-toast");
      if (!toast) {
        toast = document.createElement("div");
        toast.id = "fig-jump-toast";
        toast.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#1e293b;color:#fff;padding:9px 18px;border-radius:999px;font-size:0.85rem;z-index:5000;box-shadow:0 8px 24px rgba(0,0,0,0.22);transition:opacity 0.25s;";
        document.body.appendChild(toast);
      }
      toast.textContent = `📌 当前正文未单独嵌入「${(link.textContent || href).trim()}」（若为补充图表请上传 Supplementary PDF 或使用 Recheck 补抓）`;
      toast.style.opacity = "1";
      clearTimeout(toast._t);
      toast._t = setTimeout(() => { toast.style.opacity = "0"; }, 2600);
    }
  });
});

function renderReaderTOC() {
  const toc = document.getElementById("reader-toc-list");
  toc.innerHTML = "";
  const article = document.getElementById("reader-article");
  const items = article.querySelectorAll("h2, h3, figure[id]");

  items.forEach((el, idx) => {
    if (!el.id) el.id = `auto-toc-${idx}`;
    const li = document.createElement("li");
    let title = "";
    if (el.tagName === "FIGURE") {
      li.className = "toc-fig";
      const capEl = el.querySelector("figcaption");
      let capText = "";
      if (capEl) {
        const clone = capEl.cloneNode(true);
        clone.querySelectorAll(".supp-verbatim-tag").forEach(tag => tag.remove());
        capText = (clone.textContent || "")
          .replace(/^(?:Original Caption Preserved|Supplementary Multimedia(?:\s*·\s*Original Caption)?)\s*/i, "")
          .replace(/\s+/g, " ")
          .trim();
      }
      if (!capText) {
        capText = el.querySelector("img")?.getAttribute("alt") || el.id;
      }
      title = "🖼️ " + capText.slice(0, 42) + (capText.length > 42 ? "..." : "");
    } else {
      if (el.tagName === "H3") li.className = "toc-h3";
      title = el.textContent.trim();
    }
    const a = document.createElement("a");
    a.href = `#${el.id}`;
    a.textContent = title;
    a.addEventListener("click", e => {
      e.preventDefault();
      scrollReaderToElement(el);
    });
    li.appendChild(a);
    toc.appendChild(li);
  });
}

/* ====================== Arbitrary Text & Figure Pin Annotations ====================== */
function bindReaderAndAnnotations() {
  const toolbar = document.getElementById("selection-toolbar");
  const article = document.getElementById("reader-article");

  // Language Switcher ([ 中文 | 英文 ]) & On-Demand Translate buttons in Reader
  document.querySelectorAll("#reader-lang-switch .lang-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => setReaderLanguage(btn.dataset.lang));
  });
  document.getElementById("btn-reader-translate-now")?.addEventListener("click", () => {
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id, "ai");
  });
  document.getElementById("btn-reader-translate-mt")?.addEventListener("click", () => {
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id, "mt");
  });
  document.getElementById("btn-blank-confirm-translate")?.addEventListener("click", () => {
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id, "ai");
  });
  document.getElementById("btn-blank-confirm-mt")?.addEventListener("click", () => {
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id, "mt");
  });

  // Pin mode toggle button
  const pinBtn = document.getElementById("btn-toggle-pin-mode");
  pinBtn.addEventListener("click", () => {
    state.pinMode = !state.pinMode;
    document.body.classList.toggle("pin-mode-active", state.pinMode);
    pinBtn.textContent = state.pinMode ? "📌 图上点击批注模式：开启中" : "📌 开启图上点击批注模式：关";
    pinBtn.classList.toggle("btn-primary", state.pinMode);
  });

  // Detect arbitrary text selection inside `#reader-article`
  document.addEventListener("mouseup", e => {
    if (toolbar.contains(e.target)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !article.contains(sel.anchorNode)) {
        toolbar.classList.add("hidden");
        return;
      }
      const quote = sel.toString().trim();
      if (quote.length < 2) {
        toolbar.classList.add("hidden");
        return;
      }

      const range = sel.getRangeAt(0);
      const blockEl = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)?.closest("[data-block-id]");
      let startOffset = 0;
      let endOffset = quote.length;
      if (blockEl && blockEl.contains(range.endContainer)) {
        const preRange = range.cloneRange();
        preRange.selectNodeContents(blockEl);
        preRange.setEnd(range.startContainer, range.startOffset);
        startOffset = preRange.toString().length;
        endOffset = startOffset + range.toString().length;
      }

      state.pendingSelection = {
        lang: state.readerLang,
        blockId: blockEl ? blockEl.dataset.blockId : null,
        startOffset,
        endOffset,
        quote
      };

      const rect = range.getBoundingClientRect();
      toolbar.classList.remove("hidden");
      const top = Math.max(62, rect.top - 46);
      const left = Math.min(window.innerWidth - 360, Math.max(12, rect.left + rect.width / 2 - 165));
      toolbar.style.top = `${top}px`;
      toolbar.style.left = `${left}px`;
    }, 15);
  });

  // 1-Click Color Highlight Swatches
  toolbar.querySelectorAll(".swatch").forEach(sw => {
    sw.addEventListener("click", async () => {
      if (!state.pendingSelection) return;
      await addOrUpdateAnnotation({
        id: `ann-${Date.now().toString(36)}`,
        type: "text",
        color: sw.dataset.color,
        ...state.pendingSelection,
        note: "",
        created_at: new Date().toISOString()
      });
      window.getSelection()?.removeAllRanges();
      toolbar.classList.add("hidden");
    });
  });

  // Add Note button on selection
  document.getElementById("sel-btn-note").addEventListener("click", () => {
    if (!state.pendingSelection) return;
    state.editingAnnId = null;
    state.pendingPin = null;
    document.getElementById("note-modal-title").textContent = "📝 为选中文字添加批注";
    document.getElementById("note-quote-preview").textContent = `“${state.pendingSelection.quote}”`;
    document.getElementById("note-textarea").value = "";
    document.getElementById("modal-note").classList.remove("hidden");
    document.getElementById("note-textarea").focus();
    toolbar.classList.add("hidden");
  });

  // ✨ 1-Click 3-Question Deep Analysis of Selected Passage!
  document.getElementById("sel-btn-three-q").addEventListener("click", () => {
    if (!state.pendingSelection) return;
    const snap = { ...state.pendingSelection };
    window.getSelection()?.removeAllRanges();
    toolbar.classList.add("hidden");
    switchAssistantTab("copilot");
    triggerThreeQuestionsAnalysis(snap);
  });

  // Quote selection into AI chat input
  document.getElementById("sel-btn-ask").addEventListener("click", () => {
    if (!state.pendingSelection) return;
    state.quotedForChat = { ...state.pendingSelection };
    document.getElementById("copilot-quote-text").textContent = state.quotedForChat.quote;
    document.getElementById("copilot-quote-bar").classList.remove("hidden");
    window.getSelection()?.removeAllRanges();
    toolbar.classList.add("hidden");
    switchAssistantTab("copilot");
    document.getElementById("copilot-input").focus();
  });

  // Save Note Modal button
  document.getElementById("btn-save-note").addEventListener("click", async () => {
    const noteText = document.getElementById("note-textarea").value.trim();
    if (state.editingAnnId) {
      pushAnnotationUndoSnapshot();
      const existing = state.annotations.find(a => a.id === state.editingAnnId);
      if (existing) existing.note = noteText;
      await persistAnnotations(true);
    } else if (state.pendingPin) {
      await addOrUpdateAnnotation({
        id: `pin-${Date.now().toString(36)}`,
        type: "pin",
        color: "pink",
        ...state.pendingPin,
        quote: `[图片标点: ${state.pendingPin.figLabel} (${state.pendingPin.xPct}%, ${state.pendingPin.yPct}%)]`,
        note: noteText || "图片细节批注",
        created_at: new Date().toISOString()
      });
    } else if (state.pendingSelection) {
      await addOrUpdateAnnotation({
        id: `ann-${Date.now().toString(36)}`,
        type: "text",
        color: "yellow",
        ...state.pendingSelection,
        note: noteText,
        created_at: new Date().toISOString()
      });
    }
    document.getElementById("modal-note").classList.add("hidden");
    window.getSelection()?.removeAllRanges();
  });

  // Explicit Save / Undo / Redo buttons for Annotations
  document.getElementById("btn-save-annotations")?.addEventListener("click", async () => {
    await persistAnnotations(true);
  });
  document.getElementById("btn-undo-ann")?.addEventListener("click", async () => {
    await undoAnnotations();
  });
  document.getElementById("btn-redo-ann")?.addEventListener("click", async () => {
    await redoAnnotations();
  });

  // Keyboard shortcuts Ctrl+Z (Undo) / Ctrl+Y or Ctrl+Shift+Z (Redo) in Reader view
  document.addEventListener("keydown", async e => {
    const readerView = document.getElementById("view-reader");
    if (!readerView || !readerView.classList.contains("active")) return;
    const tag = (e.target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === "z" && !e.shiftKey) {
      if (_annUndoStack.length > 0) {
        e.preventDefault();
        await undoAnnotations();
      }
    } else if (key === "y" || (key === "z" && e.shiftKey)) {
      if (_annRedoStack.length > 0) {
        e.preventDefault();
        await redoAnnotations();
      }
    }
  });

  // Export all annotations to Markdown
  document.getElementById("btn-export-notes-md").addEventListener("click", () => {
    if (!state.currentPaper || state.annotations.length === 0) {
      alert("当前文献暂无批注可导出。");
      return;
    }
    const lines = [
      `# 《${state.currentPaper.title_zh || state.currentPaper.title_en}》精读批注笔记`,
      `- 原题：${state.currentPaper.title_en}`,
      `- 导出时间：${new Date().toLocaleString()}`,
      ""
    ];
    state.annotations.forEach((a, i) => {
      lines.push(`### ${i + 1}. ${a.type === "pin" ? "📌 图片批注" : "🖍️ 原文批注"}`);
      if (a.quote) lines.push(`> ${a.quote}`);
      if (a.note) lines.push(`\n**笔记：** ${a.note}\n`);
      else lines.push("");
    });
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${state.currentPaper.id}-annotations.md`;
    link.click();
    URL.revokeObjectURL(url);
  });

  // Assistant Right Drawer Tabs
  document.querySelectorAll(".assistant-tab").forEach(btn => {
    btn.addEventListener("click", () => switchAssistantTab(btn.dataset.tab));
  });
}

function switchAssistantTab(tabName) {
  document.querySelectorAll(".assistant-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tabName));
  document.getElementById("pane-copilot").classList.toggle("active", tabName === "copilot");
  document.getElementById("pane-annotations").classList.toggle("active", tabName === "annotations");
}

function openNoteModalForFigurePin(figStageId, figLabel, xPct, yPct) {
  state.editingAnnId = null;
  state.pendingSelection = null;
  state.pendingPin = { figStageId, figLabel, xPct, yPct };
  document.getElementById("note-modal-title").textContent = "📌 在论文插图上添加标点批注";
  document.getElementById("note-quote-preview").textContent = `位置：${figLabel} 坐标 (${xPct}%, ${yPct}%)`;
  document.getElementById("note-textarea").value = "";
  document.getElementById("modal-note").classList.remove("hidden");
  document.getElementById("note-textarea").focus();
}

const _annUndoStack = [];
const _annRedoStack = [];
const MAX_ANN_HISTORY = 50;

function pushAnnotationUndoSnapshot() {
  _annUndoStack.push(JSON.parse(JSON.stringify(state.annotations || [])));
  if (_annUndoStack.length > MAX_ANN_HISTORY) _annUndoStack.shift();
  _annRedoStack.length = 0;
  updateAnnotationUndoRedoUI();
}

function updateAnnotationUndoRedoUI() {
  const undoBtn = document.getElementById("btn-undo-ann");
  const redoBtn = document.getElementById("btn-redo-ann");
  if (undoBtn) {
    undoBtn.disabled = _annUndoStack.length === 0;
    undoBtn.title = _annUndoStack.length > 0
      ? `撤销上一步批注操作（可撤销 ${_annUndoStack.length} 步，快捷键 Ctrl+Z）`
      : "暂无可撤销的批注操作";
  }
  if (redoBtn) {
    redoBtn.disabled = _annRedoStack.length === 0;
    redoBtn.title = _annRedoStack.length > 0
      ? `重做已撤销的批注操作（可重做 ${_annRedoStack.length} 步，快捷键 Ctrl+Y）`
      : "暂无可重做的批注操作";
  }
}

async function undoAnnotations() {
  if (_annUndoStack.length === 0) return;
  _annRedoStack.push(JSON.parse(JSON.stringify(state.annotations || [])));
  state.annotations = _annUndoStack.pop();
  updateAnnotationUndoRedoUI();
  await persistAnnotations(false);
  if (typeof window.showStudioToast === "function") {
    window.showStudioToast("↩ 已撤销上一步批注操作", "info", 2400);
  }
}

async function redoAnnotations() {
  if (_annRedoStack.length === 0) return;
  _annUndoStack.push(JSON.parse(JSON.stringify(state.annotations || [])));
  state.annotations = _annRedoStack.pop();
  updateAnnotationUndoRedoUI();
  await persistAnnotations(false);
  if (typeof window.showStudioToast === "function") {
    window.showStudioToast("↪ 已重做批注操作", "info", 2400);
  }
}

async function addOrUpdateAnnotation(ann) {
  pushAnnotationUndoSnapshot();
  state.annotations.push(ann);
  await persistAnnotations(false);
}

async function persistAnnotations(explicitSave = false) {
  if (!state.currentPaper) return;
  const pid = state.currentPaper.id;
  await idbPut("annotations", { paper_id: pid, annotations: state.annotations });
  if (isServerSessionActive()) {
    try {
      await apiFetch(`/api/library/${encodeURIComponent(pid)}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ annotations: state.annotations })
      });
    } catch (_) {}
  } else if (window.scilitStorage && state.currentPaper) {
    await window.scilitStorage.mirrorPaperToLocalDisk(state.currentPaper);
  }
  const catItem = state.catalog.find(x => x.id === pid);
  if (catItem) catItem.annotation_count = state.annotations.length;

  renderReaderArticle(); // Clean reset before re-applying highlights
  applyAllAnnotationsToDOM();
  if (window.injectInlineRecheckControls) window.injectInlineRecheckControls();
  renderAnnotationsList();
  renderLibraryTable();
  updateAnnotationUndoRedoUI();

  const statusEl = document.getElementById("ann-save-status");
  if (statusEl) {
    const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    statusEl.style.color = "#059669";
    statusEl.textContent = `✅ 批注已保存 (${nowStr})`;
  }
  if (explicitSave && typeof window.showStudioToast === "function") {
    window.showStudioToast(`💾 已保存全部 ${state.annotations.length} 条批注！`, "success", 2800);
  }
}

function applyAllAnnotationsToDOM() {
  const article = document.getElementById("reader-article");
  if (article.classList.contains("hidden")) return;
  let pinIdx = 1;
  for (const ann of state.annotations) {
    if (ann.type === "pin") {
      const stage = article.querySelector(`.fig-pin-stage[data-fig-stage-id="${CSS.escape(ann.figStageId)}"]`);
      if (stage) {
        const pin = document.createElement("div");
        pin.className = "fig-pin-marker";
        pin.dataset.annId = ann.id;
        pin.style.left = `${ann.xPct}%`;
        pin.style.top = `${ann.yPct}%`;
        pin.textContent = String(pinIdx++);
        pin.title = ann.note || "点击编辑图片批注";
        pin.addEventListener("click", e => {
          e.stopPropagation();
          openEditAnnotationModal(ann);
        });
        stage.appendChild(pin);
      }
      continue;
    }

    if ((ann.lang || "zh") !== state.readerLang) continue;

    // Text highlight wrapping by blockId + text offset (fallback to quote search)
    let block = ann.blockId ? article.querySelector(`[data-block-id="${CSS.escape(ann.blockId)}"]`) : null;
    if (!block && ann.quote) {
      block = Array.from(article.querySelectorAll("[data-block-id]")).find(b => b.textContent.includes(ann.quote.slice(0, 32)));
    }
    if (block) {
      wrapTextRangeInElement(block, ann);
    }
  }
}

function wrapTextRangeInElement(rootEl, ann) {
  const fullTxt = rootEl.textContent;
  let start = ann.startOffset;
  let end = ann.endOffset;

  // Verify quote alignment or fallback to indexOf
  if (ann.quote && fullTxt.slice(start, end) !== ann.quote) {
    const found = fullTxt.indexOf(ann.quote);
    if (found >= 0) {
      start = found;
      end = found + ann.quote.length;
    } else {
      return;
    }
  }
  if (end <= start) return;

  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);
  const textNodes = [];
  let pos = 0;
  let n;
  while ((n = walker.nextNode())) {
    const len = n.nodeValue.length;
    if (pos + len > start && pos < end) {
      textNodes.push({
        node: n,
        localStart: Math.max(0, start - pos),
        localEnd: Math.min(len, end - pos)
      });
    }
    pos += len;
  }

  // Wrap backwards so earlier offsets don't shift
  for (let i = textNodes.length - 1; i >= 0; i--) {
    const { node, localStart, localEnd } = textNodes[i];
    if (localEnd <= localStart) continue;
    const range = document.createRange();
    range.setStart(node, localStart);
    range.setEnd(node, localEnd);
    const mark = document.createElement("mark");
    mark.className = `user-hl hl-${ann.color || "yellow"}${ann.note && i === textNodes.length - 1 ? " has-note" : ""}`;
    mark.dataset.annId = ann.id;
    if (ann.note) mark.title = `批注：${ann.note}`;
    mark.addEventListener("click", e => {
      e.stopPropagation();
      openEditAnnotationModal(ann);
    });
    try {
      range.surroundContents(mark);
    } catch (_) {}
  }
}

function openEditAnnotationModal(ann) {
  state.editingAnnId = ann.id;
  document.getElementById("note-modal-title").textContent = "📝 查看 / 编辑批注";
  document.getElementById("note-quote-preview").textContent = `“${ann.quote || ""}”`;
  document.getElementById("note-textarea").value = ann.note || "";
  document.getElementById("modal-note").classList.remove("hidden");
}

function renderAnnotationsList() {
  document.getElementById("reader-ann-badge").textContent = state.annotations.length;
  const list = document.getElementById("annotations-list");
  list.innerHTML = "";

  if (state.annotations.length === 0) {
    list.innerHTML = `<div class="text-muted" style="text-align:center;padding:36px 14px;">
      暂无批注。<br/>在左侧正文中用鼠标划选任意词句，或按住 <code>Alt</code> 点击论文插图即可添加批注！
    </div>`;
    return;
  }

  state.annotations.forEach(ann => {
    const card = document.createElement("div");
    card.className = "ann-card";
    const borderColors = { yellow: "#eab308", green: "#10b981", blue: "#3b82f6", pink: "#ec4899" };
    card.style.borderLeftColor = borderColors[ann.color] || "var(--accent)";

    card.innerHTML = `
      <div class="ann-card-quote">${escapeHtml((ann.quote || "").slice(0, 140))}${(ann.quote || "").length > 140 ? "..." : ""}</div>
      <div class="ann-card-note">${ann.note ? escapeHtml(ann.note) : '<span class="text-muted">（仅高亮，点击“编辑”补充笔记）</span>'}</div>
      <div class="ann-card-actions">
        <button class="mini-btn ann-edit-btn">编辑</button>
        <button class="mini-btn ann-del-btn" style="color:var(--danger)">删除</button>
      </div>
    `;

    card.addEventListener("click", () => {
      const targetLang = ann.lang || "zh";
      if (ann.type !== "pin" && state.readerLang !== targetLang) {
        setReaderLanguage(targetLang);
      }
      const target = document.querySelector(`[data-ann-id="${CSS.escape(ann.id)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("flash-locate");
        setTimeout(() => target.classList.remove("flash-locate"), 2500);
      }
    });

    card.querySelector(".ann-edit-btn").addEventListener("click", e => {
      e.stopPropagation();
      openEditAnnotationModal(ann);
    });
    card.querySelector(".ann-del-btn").addEventListener("click", async e => {
      e.stopPropagation();
      pushAnnotationUndoSnapshot();
      state.annotations = state.annotations.filter(x => x.id !== ann.id);
      await persistAnnotations(false);
    });

    list.appendChild(card);
  });
}

/* ====================== AI Copilot & 3-Question Selection Explainer ====================== */
function bindCopilotChat() {
  document.getElementById("btn-clear-quote").addEventListener("click", () => {
    state.quotedForChat = null;
    document.getElementById("copilot-quote-bar").classList.add("hidden");
  });

  document.getElementById("btn-send-chat").addEventListener("click", sendUserChatMessage);
  document.getElementById("copilot-input").addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendUserChatMessage();
    }
  });

  document.querySelectorAll(".chip-btn").forEach(chip => {
    chip.addEventListener("click", () => {
      document.getElementById("copilot-input").value = chip.dataset.quick;
      sendUserChatMessage();
    });
  });
}

function renderCopilotHistory() {
  const box = document.getElementById("copilot-messages");
  // Keep welcome banner at top
  const welcome = box.querySelector(".chat-welcome");
  box.innerHTML = "";
  if (welcome) box.appendChild(welcome);

  for (const msg of state.chatHistory) {
    appendChatBubble(msg.role, msg.content, msg.selectionSnapshot || null);
  }
  box.scrollTop = box.scrollHeight;
}

function appendChatBubble(role, mdContent, selectionSnapshot = null) {
  const box = document.getElementById("copilot-messages");
  const div = document.createElement("div");
  div.className = `chat-msg ${role}`;

  if (role === "user") {
    div.textContent = mdContent;
  } else {
    const contentWrap = document.createElement("div");
    contentWrap.className = "assistant-md";
    contentWrap.innerHTML = renderMarkdownWithFigRefs(mdContent);
    div.appendChild(contentWrap);

    if (selectionSnapshot) {
      const footer = document.createElement("div");
      footer.className = "chat-msg-footer";
      const pinBtn = document.createElement("button");
      pinBtn.className = "mini-btn";
      pinBtn.textContent = "📌 将此 AI 解析保存为该段批注";
      pinBtn.onclick = async () => {
        await addOrUpdateAnnotation({
          id: `ann-${Date.now().toString(36)}`,
          type: "text",
          color: "blue",
          ...selectionSnapshot,
          note: mdContent,
          created_at: new Date().toISOString()
        });
        pinBtn.textContent = "✅ 已存入该段批注！";
        pinBtn.disabled = true;
      };
      footer.appendChild(pinBtn);
      div.appendChild(footer);
    }
  }
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

async function triggerThreeQuestionsAnalysis(selectionSnap) {
  if (!state.currentPaper) return;
  if (!window.scilitAI.isConfigured()) {
    document.getElementById("btn-open-settings").click();
    return;
  }

  const userDisplay = `【✨ 选中段落三连问精读】\n“${selectionSnap.quote}”\n\n请详细解释：\n1. 这段话具体做了什么实验/工作？\n2. 用了什么工具或技术？\n3. 去帮助作者论证了什么问题以及论证逻辑是什么？`;
  appendChatBubble("user", userDisplay);

  const assistantBubble = appendChatBubble("assistant", "⏳ 正在结合全文与图注上下文为您深度拆解该段实验、技术与论证逻辑...", selectionSnap);
  const mdNode = assistantBubble.querySelector(".assistant-md");

  const paperCtx = (state.currentPaper.ai_context || "").slice(0, 18000);
  const prompt = `当前阅读论文：《${state.currentPaper.title_zh}》（${state.currentPaper.title_en}）\n\n【论文全文与图注背景参考】：\n${paperCtx}\n\n================\n【用户当前选中的正文段落】：\n"""\n${selectionSnap.quote}\n"""\n\n请严格围绕上述选中段落，详细回答三个核心问题：① 这段话具体做了什么实验/工作？② 用了什么工具或技术？③ 去帮助作者论证了什么问题以及论证逻辑是什么？`;

  try {
    const fullReply = await window.scilitAI.stream({
      systemPrompt: window.SCILIT_PROMPTS.THREE_QUESTIONS_SYSTEM,
      userPrompt: prompt,
      onDelta: (_, full) => {
        mdNode.innerHTML = renderMarkdownWithFigRefs(full);
        document.getElementById("copilot-messages").scrollTop = document.getElementById("copilot-messages").scrollHeight;
      }
    });
    mdNode.innerHTML = renderMarkdownWithFigRefs(fullReply);
    state.chatHistory.push({ role: "user", content: userDisplay });
    state.chatHistory.push({ role: "assistant", content: fullReply, selectionSnapshot: selectionSnap });
    await persistChatHistory();
  } catch (err) {
    mdNode.innerHTML = `<span style="color:var(--danger)">❌ AI 请求失败：${escapeHtml(err.message)}</span>`;
  }
}

async function sendUserChatMessage() {
  if (!state.currentPaper) return;
  const input = document.getElementById("copilot-input");
  const text = input.value.trim();
  if (!text) return;

  if (!window.scilitAI.isConfigured()) {
    document.getElementById("btn-open-settings").click();
    return;
  }

  const quoteSnap = state.quotedForChat ? { ...state.quotedForChat } : null;
  const displayMsg = quoteSnap ? `针对段落：“${quoteSnap.quote.slice(0, 120)}...”\n提问：${text}` : text;

  input.value = "";
  state.quotedForChat = null;
  document.getElementById("copilot-quote-bar").classList.add("hidden");

  appendChatBubble("user", displayMsg);
  const assistantBubble = appendChatBubble("assistant", "⏳ 思考中...", quoteSnap);
  const mdNode = assistantBubble.querySelector(".assistant-md");

  const paperCtx = (state.currentPaper.ai_context || "").slice(0, 18000);
  const fullUserPrompt = `当前论文：《${state.currentPaper.title_zh}》（${state.currentPaper.title_en}）\n\n【论文核心内容与图注上下文】：\n${paperCtx}\n\n` +
    (quoteSnap ? `【用户引用段落】：“${quoteSnap.quote}”\n\n` : "") +
    `【用户问题】：${text}`;

  try {
    const fullReply = await window.scilitAI.stream({
      systemPrompt: window.SCILIT_PROMPTS.CHAT_SYSTEM,
      userPrompt: fullUserPrompt,
      history: state.chatHistory.slice(-6),
      onDelta: (_, full) => {
        mdNode.innerHTML = renderMarkdownWithFigRefs(full);
        document.getElementById("copilot-messages").scrollTop = document.getElementById("copilot-messages").scrollHeight;
      }
    });
    mdNode.innerHTML = renderMarkdownWithFigRefs(fullReply);
    state.chatHistory.push({ role: "user", content: displayMsg });
    state.chatHistory.push({ role: "assistant", content: fullReply, selectionSnapshot: quoteSnap });
    await persistChatHistory();
  } catch (err) {
    mdNode.innerHTML = `<span style="color:var(--danger)">❌ AI 请求失败：${escapeHtml(err.message)}</span>`;
  }
}

async function persistChatHistory() {
  if (!state.currentPaper) return;
  const pid = state.currentPaper.id;
  await idbPut("chats", { paper_id: pid, chat_history: state.chatHistory });
  if (isServerSessionActive()) {
    try {
      await apiFetch(`/api/library/${encodeURIComponent(pid)}/chat-history`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_history: state.chatHistory })
      });
    } catch (_) {}
  } else if (window.scilitStorage && state.currentPaper) {
    await window.scilitStorage.mirrorPaperToLocalDisk(state.currentPaper);
  }
}

/* ====================== Export Standalone Self-Contained HTML ====================== */
async function exportStandalonePaperHtml(paperId) {
  let paper = state.currentPaper?.id === paperId ? state.currentPaper : await idbGet("papers", paperId);
  if (!paper && isServerSessionActive()) {
    const r = await apiFetch(`/api/library/${encodeURIComponent(paperId)}`);
    if (r.ok) paper = (await r.json()).paper;
  }
  if (!paper) {
    const meta = state.catalog.find(x => x.id === paperId);
    if (meta?.data_url) {
      const r = await fetch(`./${meta.data_url}`);
      if (r.ok) paper = await r.json();
    }
  }
  if (!paper) return;

  // Convert relative image URLs into Base64 Data URLs so the exported HTML is 100% standalone!
  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = paper.rendered_html || "";
  const imgs = Array.from(tempDiv.querySelectorAll("img"));
  for (const img of imgs) {
    const src = img.getAttribute("src") || "";
    if (src && !src.startsWith("data:") && !src.startsWith("http")) {
      try {
        const resp = await fetch(src);
        if (resp.ok) {
          const blob = await resp.blob();
          const b64 = await new Promise(res => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.readAsDataURL(blob);
          });
          img.setAttribute("src", b64);
        }
      } catch (_) {}
    }
  }

  const standaloneDoc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(paper.title_zh || paper.title_en)} · 文献精译汇报版</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 920px; margin: 32px auto; padding: 0 24px 80px; line-height: 1.85; color: #1e293b; background: #f8fafc; }
  main { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 38px 46px; box-shadow: 0 4px 20px rgba(0,0,0,0.05); }
  h1 { font-size: 1.85rem; margin-bottom: 8px; }
  h2 { font-size: 1.38rem; border-bottom: 2px solid #0f766e; padding-bottom: 8px; margin-top: 32px; }
  h3 { color: #115e59; margin-top: 24px; }
  figure { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin: 24px 0; text-align: center; }
  figure img { max-width: 100%; height: auto; border-radius: 6px; }
  figcaption { text-align: left; font-size: 0.88rem; background: #fff; padding: 10px 14px; border-left: 3px solid #0f766e; margin-top: 10px; border-radius: 6px; }
  .fig-ref { background: #ccfbf1; color: #115e59; text-decoration: none; padding: 0 6px; border-radius: 4px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 0.88rem; }
  th, td { border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
  th { background: #f1f5f9; }
</style>
</head>
<body>
<main>${tempDiv.innerHTML}</main>
</body>
</html>`;

  const blob = new Blob([standaloneDoc], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${paper.id}-translated.html`;
  a.click();
  URL.revokeObjectURL(url);
}


/* ====================== Multi-User Auth & Host Remote Access Modal ====================== */
function openAuthModal() {
  const modal = document.getElementById("modal-auth");
  if (!modal) return;
  modal.classList.remove("hidden");
  refreshAuthModalUI();
}

function refreshAuthModalUI(forceForms = false) {
  const auth = window.scilitAuth;
  const ai = window.scilitAI;
  const formsPanel = document.getElementById("auth-forms-panel");
  const loggedPanel = document.getElementById("auth-logged-in-panel");
  const errLogin = document.getElementById("auth-login-err");
  const errReg = document.getElementById("auth-reg-err");
  if (errLogin) errLogin.classList.add("hidden");
  if (errReg) errReg.classList.add("hidden");

  const loggedIn = auth.isLoggedIn() && !forceForms;
  formsPanel.classList.toggle("hidden", loggedIn);
  loggedPanel.classList.toggle("hidden", !loggedIn);

  if (loggedIn && auth.user) {
    document.getElementById("auth-cur-display").textContent =
      `${auth.user.display_name || auth.user.username} (${auth.user.username})`;
    document.getElementById("auth-cur-meta").textContent = auth.isHost()
      ? "本机用户 · 默认云端私有库存储，可在「⚙️ AI 设置」中按需连接本机 Antigravity"
      : "独立个人文献空间 · 文件默认存储在本地设备";
    const badge = document.getElementById("auth-cur-role-badge");
    if (auth.isHost()) {
      badge.textContent = "⚡ 本机账号";
      badge.className = "auth-pill auth-pill-host";
    } else {
      badge.textContent = "👤 个人账号";
      badge.className = "auth-pill";
    }
    const pwdBox = document.getElementById("auth-change-pwd-box");
    if (pwdBox) pwdBox.classList.toggle("hidden", !(ai.serverOnline && auth.token));
  }
}

async function onAuthStateChanged() {
  window.scilitAI.settings = window.scilitAI.loadSettings();
  await window.scilitAI.probeEnvironment();
  state.customCollections = JSON.parse(
    localStorage.getItem(getCollectionsStorageKey()) ||
    '["皮肤与干细胞稳态","神经发育与环路","睡眠与昼夜节律","化学生物学与肿瘤","组会待汇报"]'
  );
  state.selectedPaperId = null;
  state.currentPaper = null;
  document.getElementById("tab-btn-reader").disabled = true;
  switchWorkspaceView("library");
  updateAIBadgeUI();
  await loadLibraryCatalog();
  refreshAuthModalUI();
}

function bindAuthModalEvents() {
  document.querySelectorAll(".auth-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".auth-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      const mode = tab.dataset.authTab;
      document.getElementById("auth-tab-login").classList.toggle("hidden", mode !== "login");
      document.getElementById("auth-tab-register").classList.toggle("hidden", mode !== "register");
    });
  });

  // Unified Login Submit (seamlessly checks local/connected server first; on remote machines,
  // auto-discovers the host's live remote URL when `host` logs in and host Antigravity is running!)
  const doLogin = async () => {
    const u = document.getElementById("auth-login-username").value.trim();
    const p = document.getElementById("auth-login-password").value;
    const errEl = document.getElementById("auth-login-err");
    const submitBtn = document.getElementById("btn-auth-submit-login");
    const origBtnText = submitBtn ? submitBtn.textContent : "登录";
    errEl.classList.add("hidden");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "⏳ 登录中...";
    }
    try {
      if (!window.scilitAI.serverOnline) {
        await window.scilitAI.probeEnvironment();
      }

      let autoConnectedMsg = "";
      // If logging in as `host` from another machine (no local server detected), auto-fetch remote URL!
      if (!window.scilitAI.serverOnline && u.toLowerCase() === "host" && p && window.scilitAuth.discoverHostRemoteUrl) {
        if (submitBtn) submitBtn.textContent = "🔍 检测本机 Antigravity 远程地址...";
        const disc = await window.scilitAuth.discoverHostRemoteUrl(p);
        if (disc.found && !disc.passwordValid) {
          throw new Error("host 账号密码错误");
        }
        if (disc.liveUrl) {
          window.scilitAuth.setServerBase(disc.liveUrl);
          await window.scilitAI.probeEnvironment();
          if (window.scilitAI.serverOnline) {
            autoConnectedMsg = `⚡ 已检测到本机 Antigravity 在线，自动连接远程地址成功！`;
          }
        } else if (disc.found && disc.passwordValid && !disc.liveUrl) {
          autoConnectedMsg = "ℹ️ 已验证 host 账号，但本机 Antigravity 当前未开启，已进入本地模式。";
        }
      }

      if (window.scilitAI.serverOnline) {
        await window.scilitAuth.loginServer(u, p);
      } else {
        await window.scilitAuth.loginOffline(u, p);
      }
      document.getElementById("auth-login-password").value = "";
      await onAuthStateChanged();
      document.getElementById("modal-auth").classList.add("hidden");
      if (autoConnectedMsg && typeof window.showStudioToast === "function") {
        window.showStudioToast(autoConnectedMsg, autoConnectedMsg.startsWith("⚡") ? "success" : "info", 5200);
      }
    } catch (e) {
      errEl.textContent = "❌ " + e.message;
      errEl.classList.remove("hidden");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origBtnText;
      }
    }
  };
  document.getElementById("btn-auth-submit-login")?.addEventListener("click", doLogin);
  document.getElementById("auth-login-password")?.addEventListener("keydown", e => {
    if (e.key === "Enter") doLogin();
  });

  // Submit Register
  const doRegister = async () => {
    const u = document.getElementById("auth-reg-username").value.trim();
    const d = document.getElementById("auth-reg-display").value.trim();
    const p = document.getElementById("auth-reg-password").value;
    const errEl = document.getElementById("auth-reg-err");
    errEl.classList.add("hidden");
    try {
      if (window.scilitAI.serverOnline) {
        await window.scilitAuth.registerServer(u, p, d);
      } else {
        await window.scilitAuth.registerOffline(u, p, d);
      }
      document.getElementById("auth-reg-password").value = "";
      await onAuthStateChanged();
      document.getElementById("modal-auth").classList.add("hidden");
    } catch (e) {
      errEl.textContent = "❌ " + e.message;
      errEl.classList.remove("hidden");
    }
  };
  document.getElementById("btn-auth-submit-reg")?.addEventListener("click", doRegister);
  document.getElementById("auth-reg-password")?.addEventListener("keydown", e => {
    if (e.key === "Enter") doRegister();
  });

  // Change Password
  document.getElementById("btn-auth-change-pwd")?.addEventListener("click", async () => {
    const oldP = document.getElementById("auth-old-pwd").value;
    const newP = document.getElementById("auth-new-pwd").value;
    const msgEl = document.getElementById("auth-pwd-msg");
    try {
      await window.scilitAuth.changePasswordServer(oldP, newP);
      document.getElementById("auth-old-pwd").value = "";
      document.getElementById("auth-new-pwd").value = "";
      msgEl.style.color = "#059669";
      msgEl.textContent = "✅ 密码已更新！";
    } catch (e) {
      msgEl.style.color = "#dc2626";
      msgEl.textContent = "❌ " + e.message;
    }
  });

  document.getElementById("btn-auth-switch-mode")?.addEventListener("click", () => {
    refreshAuthModalUI(true);
  });

  document.getElementById("btn-auth-logout")?.addEventListener("click", async () => {
    await window.scilitAuth.logoutServer();
    await onAuthStateChanged();
  });
}

/* ====================== Right-Click Bilingual Parallel Lookup ====================== */
const _bilingualCache = new Map();
let _activeBilingualCtx = null;

function _extractOrderedBlocksFromHtml(htmlStr) {
  if (!htmlStr) return [];
  const doc = new DOMParser().parseFromString(`<div>${htmlStr}</div>`, "text/html");
  const els = doc.querySelectorAll("p, li, figcaption, h1, h2, h3, h4, td");
  const out = [];
  els.forEach((el, idx) => {
    const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (txt.length < 3) return;
    const fig = el.closest("figure");
    const sec = el.closest("section");
    out.push({
      idx,
      tag: el.tagName,
      figId: fig?.id || "",
      secId: sec?.id || "",
      text: txt,
    });
  });
  return out;
}

function _extractAnchorTokens(text) {
  const tokens = new Set();
  // English words (length >= 3) — super effective when Chinese translations include `(English term)`!
  const enWords = text.match(/[A-Za-z][A-Za-z0-9\-]{2,}/g) || [];
  for (const w of enWords) tokens.add(w.toLowerCase());
  // Numbers & stats (e.g., 2018, 0.0049, 24)
  const nums = text.match(/\b\d+(?:\.\d+)?\b/g) || [];
  for (const n of nums) tokens.add(n);
  // Figure references normalized (e.g., fig1a)
  const figs = text.match(/(?:Figures?|Figs?\.?|S)\s*\d+[A-Za-z]?/gi) || [];
  for (const f of figs) tokens.add(f.toLowerCase().replace(/[^a-z0-9]/g, ""));
  return tokens;
}

function _highlightBestSentence(paragraphText, srcQuote) {
  const srcTokens = _extractAnchorTokens(srcQuote);
  const sentences = paragraphText.match(/[^.!?。！？]+[.!?。！？]?/g) || [paragraphText];
  if (sentences.length <= 1 || srcTokens.size === 0) return escapeHtml(paragraphText);

  let bestIdx = -1;
  let bestScore = 0;
  sentences.forEach((s, i) => {
    const sToks = _extractAnchorTokens(s);
    let score = 0;
    for (const t of srcTokens) {
      if (sToks.has(t)) score += t.length >= 5 ? 3 : 1.5;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  });

  if (bestIdx < 0 || bestScore < 2) return escapeHtml(paragraphText);
  return sentences
    .map((s, i) => (i === bestIdx ? `<mark class="bp-hit">${escapeHtml(s)}</mark>` : escapeHtml(s)))
    .join("");
}

function findLocalBilingualCounterpart(paper, srcLang, quote, blockEl) {
  if (!paper) return null;
  const targetLang = srcLang === "zh" ? "en" : "zh";

  // Build candidate target HTML / chunks
  let targetHtml = "";
  if (targetLang === "en") {
    targetHtml = paper.rendered_html_en || "";
    if (!targetHtml && paper.raw_chunks && paper.raw_chunks.length > 0 && window.buildEnglishOriginalHtml) {
      targetHtml = window.buildEnglishOriginalHtml({
        metadata: { title: paper.title_en, authors: paper.authors, journal: paper.journal, year: paper.year, doi: paper.doi },
        graphical_abstract: paper.graphical_abstract,
        main_figures: paper.raw_main_figures || [],
        supp_figures: paper.raw_supp_figures || [],
        supp_movies: paper.supp_movies || [],
        chunks: paper.raw_chunks,
      });
    }
  } else {
    targetHtml = paper.rendered_html_zh || paper.rendered_html || "";
  }

  // 1. Check chunk-level bilingual_pairs first (highest accuracy for newly translated papers!)
  const secEl = blockEl?.closest("section[id^='trans-chunk-']");
  if (secEl && Array.isArray(paper.bilingual_pairs)) {
    const m = secEl.id.match(/trans-chunk-(\d+)/);
    if (m) {
      const pair = paper.bilingual_pairs[Number(m[1])];
      if (pair && pair[targetLang]) {
        const paras = pair[targetLang].split(/\n{2,}/).map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean);
        if (paras.length > 0) {
          const qToks = _extractAnchorTokens(quote);
          let bestP = paras[0];
          let bestS = -1;
          for (const p of paras) {
            const pToks = _extractAnchorTokens(p);
            let sc = 0;
            for (const t of qToks) if (pToks.has(t)) sc += t.length >= 5 ? 3 : 1.5;
            if (sc > bestS) { bestS = sc; bestP = p; }
          }
          return { text: bestP, method: "分段精准对齐" };
        }
      }
    }
  }

  if (!targetHtml) return null;

  const targetBlocks = _extractOrderedBlocksFromHtml(targetHtml);
  if (targetBlocks.length === 0) return null;

  // 2. Exact figure caption match (e.g. #fig-1 figcaption <-> #fig-1 figcaption)
  const srcFig = blockEl?.closest("figure[id]");
  if (srcFig && blockEl?.tagName === "FIGCAPTION") {
    const figMatch = targetBlocks.find(b => b.figId === srcFig.id && b.tag === "FIGCAPTION");
    if (figMatch) return { text: figMatch.text, method: `图注精准匹配 (${srcFig.id})` };
  }

  // 3. Multi-signal scoring across target blocks (anchor tokens + relative position + tag type)
  const article = document.getElementById("reader-article");
  const allSrcBlocks = Array.from(article.querySelectorAll("[data-block-id]"));
  const srcIdx = blockEl ? allSrcBlocks.indexOf(blockEl) : -1;
  const relPos = srcIdx >= 0 && allSrcBlocks.length > 1 ? srcIdx / (allSrcBlocks.length - 1) : 0.5;
  const srcTokens = _extractAnchorTokens(blockEl ? (blockEl.textContent || quote) : quote);
  const quoteTokens = _extractAnchorTokens(quote);

  let best = null;
  let bestScore = -1;
  targetBlocks.forEach((tb, i) => {
    const tbRel = targetBlocks.length > 1 ? i / (targetBlocks.length - 1) : 0.5;
    const tbTokens = _extractAnchorTokens(tb.text);
    let score = 0;
    for (const t of quoteTokens) {
      if (tbTokens.has(t)) score += t.length >= 5 ? 4.5 : 2.0;
    }
    for (const t of srcTokens) {
      if (tbTokens.has(t)) score += t.length >= 5 ? 1.5 : 0.6;
    }
    if (blockEl && tb.tag === blockEl.tagName) score += 1.2;
    // Relative document position proximity bonus
    score += Math.max(0, 3.0 - Math.abs(relPos - tbRel) * 10);
    if (score > bestScore) {
      bestScore = score;
      best = tb;
    }
  });

  if (best) {
    return {
      text: best.text,
      method: bestScore >= 5 ? "原文精准匹配" : "段落位置近似匹配",
    };
  }
  return null;
}

function showBilingualPopover(quote, blockEl, anchorX, anchorY) {
  const paper = state.currentPaper;
  if (!paper) return;

  const srcLang = state.readerLang;
  const translated = isPaperTranslated(paper);
  if (srcLang === "en" && !translated) {
    if (confirm("当前文献尚未翻译为中文，是否现在开始全文翻译？")) {
      translateExistingPaperById(paper.id);
    }
    return;
  }

  // Minimum display unit is ALWAYS 1 complete paragraph (zero AI calls!)
  const blockText = blockEl ? (blockEl.textContent || "").replace(/\s+/g, " ").trim() : "";
  const cleanQuote = (quote || "").replace(/\s+/g, " ").trim();
  const srcParagraph = (blockText && blockText.length >= cleanQuote.length) ? blockText : (cleanQuote || blockText);
  if (!srcParagraph) return;

  const pop = document.getElementById("bilingual-popover");
  const titleEl = document.getElementById("bp-title");
  const srcLabel = document.getElementById("bp-src-label");
  const dstLabel = document.getElementById("bp-dst-label");
  const srcText = document.getElementById("bp-src-text");
  const dstText = document.getElementById("bp-dst-text");
  const badgeEl = document.getElementById("bp-match-badge");

  titleEl.textContent = srcLang === "zh" ? "🌐 段落中英对照 · 英文原段" : "🌐 段落英中对照 · 中文译段";
  srcLabel.textContent = srcLang === "zh" ? "当前中文段落" : "当前英文段落";
  dstLabel.textContent = srcLang === "zh" ? "对应英文段落" : "对应中文段落";

  // Display full source paragraph; softly highlight the user's selected phrase inside it if shorter
  if (cleanQuote && cleanQuote.length >= 2 && cleanQuote.length < srcParagraph.length) {
    const idx = srcParagraph.indexOf(cleanQuote);
    if (idx >= 0) {
      srcText.innerHTML =
        escapeHtml(srcParagraph.slice(0, idx)) +
        `<mark class="bp-hit-sent">${escapeHtml(srcParagraph.slice(idx, idx + cleanQuote.length))}</mark>` +
        escapeHtml(srcParagraph.slice(idx + cleanQuote.length));
    } else {
      srcText.textContent = srcParagraph;
    }
  } else {
    srcText.textContent = srcParagraph;
  }

  const localHit = findLocalBilingualCounterpart(paper, srcLang, srcParagraph, blockEl);
  _activeBilingualCtx = {
    paperId: paper.id,
    srcLang,
    quote: srcParagraph,
    srcParagraph,
    localMatchedText: localHit?.text || "",
  };

  // Position popover safely inside viewport
  pop.classList.remove("hidden");
  const popW = Math.min(600, window.innerWidth - 28);
  const left = Math.max(14, Math.min(window.innerWidth - popW - 14, anchorX - popW / 2));
  const top = Math.max(66, Math.min(window.innerHeight - 380, anchorY + 14));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  if (localHit) {
    badgeEl.textContent = `✅ ${localHit.method}（零 AI）`;
    dstText.innerHTML = _highlightBestSentence(localHit.text, cleanQuote || srcParagraph);
  } else {
    badgeEl.textContent = "⚠️ 暂无本地对照段落（不调用 AI）";
    dstText.textContent = srcLang === "zh"
      ? "该历史入库文献未保存本地英文原文段落。您可以点击右上角「🌐 零Token直译整段」（非 AI），或在详情栏挂载原论文 PDF 后重新解析。"
      : "未找到对应的本地中文译文段落，可点击右上角「🌐 零Token直译整段」（非 AI）即时翻译该整段。";
  }
}

function bindBilingualRightClick() {
  const article = document.getElementById("reader-article");
  const ctxMenu = document.getElementById("bilingual-context-menu");
  const ctxBtnBi = document.getElementById("ctx-btn-bilingual");
  const pop = document.getElementById("bilingual-popover");
  if (!article || !ctxMenu || !pop) return;

  let ctxSelectionSnap = null;
  let lastClickPos = { x: 200, y: 180 };

  const hideCtx = () => ctxMenu.classList.add("hidden");

  // Right-click on selected text OR anywhere inside a paragraph inside `#reader-article`
  article.addEventListener("contextmenu", e => {
    const sel = window.getSelection();
    const selQuote = (sel && !sel.isCollapsed && article.contains(sel.anchorNode)) ? sel.toString().trim() : "";
    let blockEl = null;
    if (selQuote.length >= 2) {
      const range = sel.getRangeAt(0);
      blockEl = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)?.closest("[data-block-id]");
    } else {
      blockEl = e.target?.closest?.("[data-block-id]");
    }
    const paraText = blockEl ? (blockEl.textContent || "").replace(/\s+/g, " ").trim() : "";
    const quote = selQuote.length >= 2 ? selQuote : paraText;
    if (!quote || quote.length < 2) {
      hideCtx();
      return;
    }
    e.preventDefault();
    document.getElementById("selection-toolbar")?.classList.add("hidden");

    ctxSelectionSnap = { quote, blockEl };
    lastClickPos = { x: e.clientX, y: e.clientY };

    const translated = isPaperTranslated(state.currentPaper);
    if (state.readerLang === "zh") {
      ctxBtnBi.textContent = "🌐 显示英文原段（段落中英对照）";
      ctxBtnBi.disabled = false;
    } else if (translated) {
      ctxBtnBi.textContent = "🌐 显示中文译段（段落英中对照）";
      ctxBtnBi.disabled = false;
    } else {
      ctxBtnBi.textContent = "🌐 尚未翻译（点击先全文翻译）";
      ctxBtnBi.disabled = false;
    }

    ctxMenu.classList.remove("hidden");
    const menuW = 250;
    const menuH = 160;
    ctxMenu.style.left = `${Math.min(window.innerWidth - menuW - 10, Math.max(8, e.clientX))}px`;
    ctxMenu.style.top = `${Math.min(window.innerHeight - menuH - 10, Math.max(58, e.clientY))}px`;
  });

  ctxBtnBi.addEventListener("click", () => {
    hideCtx();
    if (!ctxSelectionSnap) return;
    showBilingualPopover(ctxSelectionSnap.quote, ctxSelectionSnap.blockEl, lastClickPos.x, lastClickPos.y);
  });

  document.getElementById("ctx-btn-three-q")?.addEventListener("click", () => {
    hideCtx();
    if (!state.pendingSelection && ctxSelectionSnap) {
      state.pendingSelection = { lang: state.readerLang, blockId: ctxSelectionSnap.blockEl?.dataset?.blockId || null, startOffset: 0, endOffset: ctxSelectionSnap.quote.length, quote: ctxSelectionSnap.quote };
    }
    if (state.pendingSelection) {
      switchAssistantTab("copilot");
      triggerThreeQuestionsAnalysis({ ...state.pendingSelection });
    }
  });

  document.getElementById("ctx-btn-note")?.addEventListener("click", () => {
    hideCtx();
    document.getElementById("sel-btn-note")?.click();
  });

  document.getElementById("ctx-btn-copy")?.addEventListener("click", async () => {
    hideCtx();
    if (ctxSelectionSnap?.quote) {
      try { await navigator.clipboard.writeText(ctxSelectionSnap.quote); } catch (_) {}
    }
  });

  // Also wire the floating selection toolbar's quick "🌐 中英对照" button!
  document.getElementById("sel-btn-bilingual")?.addEventListener("click", e => {
    const sel = window.getSelection();
    const quote = state.pendingSelection?.quote || sel?.toString().trim() || "";
    if (!quote) return;
    const blockEl = state.pendingSelection?.blockId
      ? article.querySelector(`[data-block-id="${CSS.escape(state.pendingSelection.blockId)}"]`)
      : null;
    document.getElementById("selection-toolbar")?.classList.add("hidden");
    showBilingualPopover(quote, blockEl, e.clientX || window.innerWidth / 2, e.clientY || 180);
  });

  document.getElementById("bp-btn-copy")?.addEventListener("click", async () => {
    const txt = document.getElementById("bp-dst-text")?.textContent || "";
    if (txt) {
      try {
        await navigator.clipboard.writeText(txt);
        const b = document.getElementById("bp-btn-copy");
        b.textContent = "✅ 已复制";
        setTimeout(() => { b.textContent = "📋 复制"; }, 1200);
      } catch (_) {}
    }
  });

  document.getElementById("bp-btn-close")?.addEventListener("click", () => {
    pop.classList.add("hidden");
  });

  document.addEventListener("click", e => {
    if (!ctxMenu.contains(e.target)) hideCtx();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      hideCtx();
      pop.classList.add("hidden");
    }
  });
}


/* ====================== Hierarchical, Deletable & Draggable Collections ====================== */
const _collapsedCols = new Set();
let _folderCreateTargetInputId = null;
let _draggingColPath = null;

function normalizeColPath(raw) {
  return String(raw || "")
    .split("/")
    .map(s => s.trim())
    .filter(Boolean)
    .join("/");
}

function getColParent(path) {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

function getColLeaf(path) {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function getColDepth(path) {
  return path ? path.split("/").length - 1 : 0;
}

function normalizeAndSaveCollections(persist = true) {
  // Expand any missing ancestor paths while keeping user's custom ordering!
  const result = [];
  const seen = new Set();
  for (const raw of state.customCollections) {
    const clean = normalizeColPath(raw);
    if (!clean) continue;
    const parts = clean.split("/");
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!seen.has(cur)) {
        seen.add(cur);
        result.push(cur);
      }
    }
  }
  // Group children contiguously under their parent while preserving sibling relative order!
  const childrenMap = new Map();
  for (const p of result) {
    const par = getColParent(p);
    if (!childrenMap.has(par)) childrenMap.set(par, []);
    childrenMap.get(par).push(p);
  }
  const ordered = [];
  function walk(par) {
    for (const child of (childrenMap.get(par) || [])) {
      ordered.push(child);
      walk(child);
    }
  }
  walk("");
  state.customCollections = ordered;
  if (persist) {
    localStorage.setItem(getCollectionsStorageKey(), JSON.stringify(state.customCollections));
  }
}

function ensureCollectionPathExists(rawPath, persist = true) {
  const clean = normalizeColPath(rawPath);
  if (!clean) return "";
  if (!state.customCollections.includes(clean)) {
    state.customCollections.push(clean);
  }
  normalizeAndSaveCollections(persist);
  return clean;
}

function isColHiddenByCollapsedAncestor(path) {
  let par = getColParent(path);
  while (par) {
    if (_collapsedCols.has(par)) return true;
    par = getColParent(par);
  }
  return false;
}

async function renameOrMoveCollectionPrefix(oldPrefix, newPrefix) {
  if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return;
  state.customCollections = state.customCollections.map(c => {
    if (c === oldPrefix) return newPrefix;
    if (c.startsWith(oldPrefix + "/")) return newPrefix + c.slice(oldPrefix.length);
    return c;
  });
  normalizeAndSaveCollections(true);

  if (state.activeCollection === oldPrefix) state.activeCollection = newPrefix;
  else if (state.activeCollection.startsWith(oldPrefix + "/")) {
    state.activeCollection = newPrefix + state.activeCollection.slice(oldPrefix.length);
  }

  for (const p of state.catalog) {
    const c = p.collection || "";
    if (c === oldPrefix || c.startsWith(oldPrefix + "/")) {
      const updated = c === oldPrefix ? newPrefix : newPrefix + c.slice(oldPrefix.length);
      p.collection = updated;
      await persistMetaUpdate(p.id, { collection: updated });
    }
  }
}

async function handleCollectionDrop(srcPath, dstPath, zone) {
  if (!srcPath || !dstPath || srcPath === dstPath) return;
  if (dstPath.startsWith(srcPath + "/")) return; // Prevent dropping parent into its own child

  const srcLeaf = getColLeaf(srcPath);
  const newParent = zone === "inside" ? dstPath : getColParent(dstPath);
  const newSrcPath = newParent ? `${newParent}/${srcLeaf}` : srcLeaf;

  // Extract moving subtree (with updated paths if parent changed)
  const movingSubtree = [];
  const remaining = [];
  for (const c of state.customCollections) {
    if (c === srcPath) {
      movingSubtree.push(newSrcPath);
    } else if (c.startsWith(srcPath + "/")) {
      movingSubtree.push(newSrcPath + c.slice(srcPath.length));
    } else {
      remaining.push(c);
    }
  }

  // Deduplicate if target path already existed
  const movingSet = new Set(movingSubtree);
  const cleanRemaining = remaining.filter(c => !movingSet.has(c));

  let insertIdx = cleanRemaining.length;
  if (zone === "before") {
    const idx = cleanRemaining.indexOf(dstPath);
    insertIdx = idx >= 0 ? idx : cleanRemaining.length;
  } else {
    // "after" or "inside" -> insert right after dstPath's entire subtree
    let lastDescIdx = cleanRemaining.indexOf(dstPath);
    if (lastDescIdx >= 0) {
      while (
        lastDescIdx + 1 < cleanRemaining.length &&
        cleanRemaining[lastDescIdx + 1].startsWith(dstPath + "/")
      ) {
        lastDescIdx++;
      }
      insertIdx = lastDescIdx + 1;
    }
  }

  cleanRemaining.splice(insertIdx, 0, ...movingSubtree);
  state.customCollections = cleanRemaining;
  normalizeAndSaveCollections(true);

  if (newSrcPath !== srcPath) {
    for (const p of state.catalog) {
      const c = p.collection || "";
      if (c === srcPath || c.startsWith(srcPath + "/")) {
        const updated = c === srcPath ? newSrcPath : newSrcPath + c.slice(srcPath.length);
        p.collection = updated;
        await persistMetaUpdate(p.id, { collection: updated });
      }
    }
    if (state.activeCollection === srcPath) state.activeCollection = newSrcPath;
    else if (state.activeCollection.startsWith(srcPath + "/")) {
      state.activeCollection = newSrcPath + state.activeCollection.slice(srcPath.length);
    }
  }

  if (zone === "inside") _collapsedCols.delete(dstPath);
  renderCollectionsAndTags();
  renderLibraryTable();
  if (state.selectedPaperId) renderInspector(state.selectedPaperId);
}

async function deleteCollectionSubtree(colPath) {
  const affectedPapers = state.catalog.filter(p => {
    const c = p.collection || "";
    return c === colPath || c.startsWith(colPath + "/");
  });
  const fallbackCol = getColParent(colPath);
  const fallbackLabel = fallbackCol ? `上级目录「${fallbackCol}」` : "未分类";
  const msg = affectedPapers.length > 0
    ? `确定要删除文件夹「${colPath}」（及其子文件夹）吗？\n\n注：其中的 ${affectedPapers.length} 篇文献不会被删除，将自动移入${fallbackLabel}。`
    : `确定要删除空文件夹「${colPath}」（及其子文件夹）吗？`;
  if (!confirm(msg)) return;

  for (const p of affectedPapers) {
    p.collection = fallbackCol;
    await persistMetaUpdate(p.id, { collection: fallbackCol });
  }

  state.customCollections = state.customCollections.filter(
    c => c !== colPath && !c.startsWith(colPath + "/")
  );
  normalizeAndSaveCollections(true);

  if (state.activeCollection === colPath || state.activeCollection.startsWith(colPath + "/")) {
    state.activeCollection = fallbackCol || "__ALL__";
  }

  renderCollectionsAndTags();
  renderLibraryTable();
  if (state.selectedPaperId) renderInspector(state.selectedPaperId);
}

function renderHierarchicalCollectionsUI() {
  normalizeAndSaveCollections(false);
  const ul = document.getElementById("custom-collections");
  const datalist = document.getElementById("collection-datalist");
  if (!ul || !datalist) return;
  ul.innerHTML = "";
  datalist.innerHTML = "";

  const allCols = state.customCollections;
  for (const col of allCols) {
    const opt = document.createElement("option");
    opt.value = col;
    datalist.appendChild(opt);
  }

  for (const col of allCols) {
    if (isColHiddenByCollapsedAncestor(col)) continue;

    const depth = getColDepth(col);
    const leaf = getColLeaf(col);
    const hasChildren = allCols.some(x => x.startsWith(col + "/"));
    const isCollapsed = _collapsedCols.has(col);
    const cnt = state.catalog.filter(p => {
      const c = p.collection || "";
      return c === col || c.startsWith(col + "/");
    }).length;

    const li = document.createElement("li");
    li.className = "collection-item col-tree-node" + (state.activeCollection === col ? " active" : "");
    li.dataset.col = col;
    li.draggable = true;
    li.style.paddingLeft = `${10 + depth * 15}px`;

    li.innerHTML = `
      <div class="col-node-left" title="${escapeHtml(col)}（可上下拖动排序，或拖到其他文件夹中央实现嵌套）">
        <span class="col-drag-grip" title="拖动调整顺序或嵌套">⋮⋮</span>
        <span class="col-toggle-arrow">${hasChildren ? (isCollapsed ? "▸" : "▾") : ""}</span>
        <span>${hasChildren && !isCollapsed ? "📂" : "📁"}</span>
        <span class="col-node-name">${escapeHtml(leaf)}</span>
      </div>
      <div class="col-node-right">
        <span class="col-hover-actions">
          <button type="button" class="col-act-btn" data-act="sub" title="新建子文件夹">＋</button>
          <button type="button" class="col-act-btn" data-act="ren" title="重命名文件夹">✏️</button>
          <button type="button" class="col-act-btn col-act-del" data-act="del" title="删除文件夹（保留文献）">🗑️</button>
        </span>
        <span class="count-pill">${cnt}</span>
      </div>
    `;

    // Expand / collapse arrow
    li.querySelector(".col-toggle-arrow").addEventListener("click", e => {
      if (!hasChildren) return;
      e.stopPropagation();
      if (_collapsedCols.has(col)) _collapsedCols.delete(col);
      else _collapsedCols.add(col);
      renderCollectionsAndTags();
    });

    // Subfolder / Rename / Delete buttons
    li.querySelector('[data-act="sub"]').addEventListener("click", e => {
      e.stopPropagation();
      openCreateFolderModal(col, null);
    });
    li.querySelector('[data-act="ren"]').addEventListener("click", async e => {
      e.stopPropagation();
      const nextLeaf = prompt(`重命名文件夹「${leaf}」：`, leaf);
      if (!nextLeaf || !nextLeaf.trim()) return;
      const cleanLeaf = nextLeaf.trim().replace(/\//g, "-");
      const par = getColParent(col);
      const nextFull = par ? `${par}/${cleanLeaf}` : cleanLeaf;
      await renameOrMoveCollectionPrefix(col, nextFull);
      renderCollectionsAndTags();
      renderLibraryTable();
      if (state.selectedPaperId) renderInspector(state.selectedPaperId);
    });
    li.querySelector('[data-act="del"]').addEventListener("click", e => {
      e.stopPropagation();
      deleteCollectionSubtree(col);
    });

    // Select collection filter
    li.addEventListener("click", () => {
      state.activeCollection = col;
      renderCollectionsAndTags();
      renderLibraryTable();
    });

    // Drag & Drop Reorder + Nesting
    li.addEventListener("dragstart", e => {
      _draggingColPath = col;
      li.classList.add("col-dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/scilit-col", col);
    });
    li.addEventListener("dragend", () => {
      _draggingColPath = null;
      li.classList.remove("col-dragging");
      ul.querySelectorAll(".collection-item").forEach(el => {
        el.classList.remove("col-drop-before", "col-drop-after", "col-drop-inside");
      });
    });
    li.addEventListener("dragover", e => {
      if (!_draggingColPath || _draggingColPath === col || col.startsWith(_draggingColPath + "/")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = li.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
      li.classList.remove("col-drop-before", "col-drop-after", "col-drop-inside");
      if (ratio < 0.28) li.classList.add("col-drop-before");
      else if (ratio > 0.72) li.classList.add("col-drop-after");
      else li.classList.add("col-drop-inside");
    });
    li.addEventListener("dragleave", () => {
      li.classList.remove("col-drop-before", "col-drop-after", "col-drop-inside");
    });
    li.addEventListener("drop", async e => {
      if (!_draggingColPath || _draggingColPath === col) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = li.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
      const zone = ratio < 0.28 ? "before" : (ratio > 0.72 ? "after" : "inside");
      li.classList.remove("col-drop-before", "col-drop-after", "col-drop-inside");
      const src = _draggingColPath;
      _draggingColPath = null;
      await handleCollectionDrop(src, col, zone);
    });

    ul.appendChild(li);
  }
}

function openCreateFolderModal(defaultParent = "", targetInputId = null) {
  _folderCreateTargetInputId = targetInputId;
  const modal = document.getElementById("modal-folder-create");
  const parentSel = document.getElementById("folder-parent-select");
  const nameInput = document.getElementById("folder-new-name-input");
  if (!modal || !parentSel || !nameInput) return;

  normalizeAndSaveCollections(false);
  parentSel.innerHTML = "";
  const rootOpt = document.createElement("option");
  rootOpt.value = "";
  rootOpt.textContent = "🏠 顶层根目录（不嵌套）";
  parentSel.appendChild(rootOpt);

  for (const col of state.customCollections) {
    const opt = document.createElement("option");
    opt.value = col;
    opt.textContent = `${"　".repeat(getColDepth(col))}📁 ${col}`;
    parentSel.appendChild(opt);
  }

  parentSel.value = state.customCollections.includes(defaultParent) ? defaultParent : "";
  nameInput.value = "";
  modal.classList.remove("hidden");
  setTimeout(() => nameInput.focus(), 30);
}

// Bind quick-create folder buttons across Upload, DOI, Inspector & Folder Create Modal
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".btn-quick-new-folder").forEach(btn => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.targetInput;
      const curVal = normalizeColPath(document.getElementById(targetId)?.value || "");
      openCreateFolderModal(state.customCollections.includes(curVal) ? curVal : "", targetId);
    });
  });

  const confirmCreate = () => {
    const par = document.getElementById("folder-parent-select")?.value || "";
    const rawName = (document.getElementById("folder-new-name-input")?.value || "").trim().replace(/^\/+|\/+$/g, "");
    if (!rawName) {
      alert("请输入新文件夹名称");
      return;
    }
    const fullPath = ensureCollectionPathExists(par ? `${par}/${rawName}` : rawName, true);
    if (par) _collapsedCols.delete(par);
    state.activeCollection = fullPath;
    renderCollectionsAndTags();
    renderLibraryTable();

    if (_folderCreateTargetInputId) {
      const inp = document.getElementById(_folderCreateTargetInputId);
      if (inp) inp.value = fullPath;
    }
    document.getElementById("modal-folder-create")?.classList.add("hidden");
  };

  document.getElementById("btn-confirm-create-folder")?.addEventListener("click", confirmCreate);
  document.getElementById("folder-new-name-input")?.addEventListener("keydown", e => {
    if (e.key === "Enter") confirmCreate();
  });

  // Wire Non-AI MT settings UI & Popover 0-Token button
  const mtSel = document.getElementById("setting-mt-engine");
  if (mtSel) {
    mtSel.addEventListener("change", () => updateMTSettingsFields(mtSel.value));
  }
  document.getElementById("btn-test-mt")?.addEventListener("click", async () => {
    const resEl = document.getElementById("setting-mt-test-result");
    const mtEngine = document.getElementById("setting-mt-engine").value;
    const mtAppId = document.getElementById("setting-mt-appid").value.trim();
    const mtSecret = document.getElementById("setting-mt-secret").value.trim();
    const mtCredentials = { ...(window.scilitAI.settings.mtCredentials || {}) };
    mtCredentials[mtEngine] = { appId: mtAppId, secretKey: mtSecret };
    window.scilitAI.saveSettings({ mtEngine, mtCredentials });

    resEl.style.color = "var(--text-muted)";
    resEl.textContent = "⏳ 正在测试非 AI 翻译...";
    try {
      const [out] = await window.scilitAI.translateNonAI(["Skin fibroblasts maintain positional stability in vivo."]);
      resEl.style.color = "#10b981";
      resEl.textContent = `✅ 成功：${out}`;
    } catch (err) {
      resEl.style.color = "#dc2626";
      resEl.textContent = `❌ 失败：${err.message}`;
    }
  });

  document.getElementById("bp-btn-mt-align")?.addEventListener("click", async () => {
    if (!_activeBilingualCtx) return;
    const dstEl = document.getElementById("bp-dst-text");
    const badgeEl = document.getElementById("bp-match-badge");
    const btn = document.getElementById("bp-btn-mt-align");
    btn.disabled = true;
    badgeEl.textContent = "⏳ 零 Token 机器直译中...";
    try {
      const isZhSrc = _activeBilingualCtx.srcLang === "zh";
      const [out] = await window.scilitAI.translateNonAI([_activeBilingualCtx.srcParagraph || _activeBilingualCtx.quote], {
        source: isZhSrc ? "zh-CN" : "en",
        target: isZhSrc ? "en" : "zh-CN",
      });
      dstEl.textContent = out;
      badgeEl.textContent = `🌐 ${window.scilitAI.getActiveMTConfig().engineName.split("（")[0]}`;
    } catch (err) {
      dstEl.textContent = `❌ 非 AI 翻译失败：${err.message}`;
      badgeEl.textContent = "翻译失败";
    } finally {
      btn.disabled = false;
    }
  });
});

/* ====================== Non-AI Machine Translation Settings & Full Pipeline ====================== */
function populateMTSettingsSection() {
  const mtSel = document.getElementById("setting-mt-engine");
  if (!mtSel || !window.MT_ENGINES_CATALOG) return;
  mtSel.innerHTML = "";
  for (const [k, info] of Object.entries(window.MT_ENGINES_CATALOG)) {
    const opt = document.createElement("option");
    opt.value = k;
    opt.textContent = info.name;
    mtSel.appendChild(opt);
  }
  const cur = window.scilitAI.settings.mtEngine || "google_free";
  mtSel.value = window.MT_ENGINES_CATALOG[cur] ? cur : "google_free";
  updateMTSettingsFields(mtSel.value);
  const testEl = document.getElementById("setting-mt-test-result");
  if (testEl) testEl.textContent = "";
}

function updateMTSettingsFields(engine) {
  const cat = (window.MT_ENGINES_CATALOG && window.MT_ENGINES_CATALOG[engine]) || {};
  const hint = document.getElementById("setting-mt-hint");
  if (hint) hint.textContent = cat.hint || "";

  const credsBox = document.getElementById("setting-mt-creds-box");
  const appIdWrap = document.getElementById("setting-mt-appid-wrap");
  const secretWrap = document.getElementById("setting-mt-secret-wrap");
  if (!credsBox) return;

  const needsAny = !!(cat.needsAppId || cat.needsSecret);
  credsBox.classList.toggle("hidden", !needsAny);
  if (appIdWrap) {
    appIdWrap.classList.toggle("hidden", !cat.needsAppId);
    if (cat.appIdLabel) document.getElementById("setting-mt-appid-label").textContent = cat.appIdLabel;
  }
  if (secretWrap) {
    secretWrap.classList.toggle("hidden", !cat.needsSecret);
    if (cat.secretLabel) document.getElementById("setting-mt-secret-label").textContent = cat.secretLabel;
  }

  const savedCreds = (window.scilitAI.settings.mtCredentials && window.scilitAI.settings.mtCredentials[engine]) || {};
  document.getElementById("setting-mt-appid").value = savedCreds.appId || "";
  document.getElementById("setting-mt-secret").value = savedCreds.secretKey || "";
}

function _splitTextIntoSafeMTBlocks(chunkText, maxLen = 1500) {
  const rawParas = String(chunkText || "").split(/\n{2,}/);
  const blocks = [];
  for (const p of rawParas) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    const headingMatch = trimmed.match(/^(#{1,4}\s+)(.*)$/);
    if (headingMatch) {
      blocks.push({ prefix: headingMatch[1], text: headingMatch[2] });
      continue;
    }
    if (trimmed.length <= maxLen) {
      blocks.push({ prefix: "", text: trimmed });
    } else {
      // Split very long paragraphs on sentence boundaries
      const sents = trimmed.match(/[^.!?]+[.!?]+|\S+/g) || [trimmed];
      let buf = "";
      for (const s of sents) {
        if ((buf + " " + s).length > maxLen && buf) {
          blocks.push({ prefix: "", text: buf.trim() });
          buf = s;
        } else {
          buf = buf ? `${buf} ${s}` : s;
        }
      }
      if (buf.trim()) blocks.push({ prefix: "", text: buf.trim() });
    }
  }
  return blocks;
}

async function executeNonAITranslationForRecord(paperRecord, { setProg, logBox, signal }) {
  const mtInfo = window.scilitAI.getActiveMTConfig();
  const chunks = paperRecord.raw_chunks || [];
  const mainFigs = paperRecord.raw_main_figures || [];
  const suppFigs = paperRecord.raw_supp_figures || [];
  const suppMovies = paperRecord.supp_movies || [];

  setProg(8, `第一步：正在通过「${mtInfo.engineName.split("（")[0]}」零 Token 翻译标题与主图图注...`, `▶ 启动非 AI 机器翻译（不消耗大模型 Token）: ${paperRecord.title_en}`);
  const [titleZhRaw] = await window.scilitAI.translateNonAI([paperRecord.title_en], { signal });
  const titleZh = (titleZhRaw || paperRecord.title_en).trim();
  setProg(14, null, `✓ 中文标题: ${titleZh}`);

  if (mainFigs.length > 0) {
    for (let idx = 0; idx < mainFigs.length; idx++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const mf = mainFigs[idx];
      const capBlocks = _splitTextIntoSafeMTBlocks(mf.caption_en || "", 1400);
      if (capBlocks.length > 0) {
        const transArr = await window.scilitAI.translateNonAI(capBlocks.map(b => b.text), { signal });
        mf.caption_zh = transArr.join("\n\n");
      } else {
        mf.caption_zh = mf.caption_en;
      }
      setProg(14 + ((idx + 1) / mainFigs.length) * 14, null, `✓ 已完成图注翻译: ${mf.label || mf.id}`);
    }
  }

  const placedFigIds = new Set();
  const htmlSections = [];
  paperRecord.bilingual_pairs = [];

  htmlSections.push(`
    <header id="sec-paper-header" class="paper-top-header">
      <div class="journal-pill" style="margin-bottom:10px;">
        ${escapeHtml([paperRecord.journal, paperRecord.year, paperRecord.doi ? `DOI: ${paperRecord.doi}` : ""].filter(Boolean).join(" · ") || "Academic Article")}
      </div>
      <h1>${escapeHtml(titleZh)}</h1>
      <p style="color:var(--text-muted);font-style:italic;margin-bottom:12px;">${escapeHtml(paperRecord.title_en)}</p>
      ${paperRecord.authors ? `<p style="font-size:0.9rem;"><strong>作者：</strong>${escapeHtml(paperRecord.authors)}</p>` : ""}
      ${paperRecord.graphical_abstract?.image ? `
        <figure id="fig-ga" class="paper-figure">
          <img src="${paperRecord.graphical_abstract.image}" alt="Graphical Abstract" />
          <figcaption><strong>Graphical Abstract（图文摘要）</strong></figcaption>
        </figure>` : ""}
    </header>
  `);

  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const ck = chunks[i];
    const basePct = 28 + (i / Math.max(1, chunks.length)) * 66;
    setProg(basePct, `第二步：非 AI 翻译正文第 ${i + 1} / ${chunks.length} 节（${ck.section_heading}）...`, `\n--- [第 ${i + 1}/${chunks.length} 节] ${ck.section_heading} ---`);

    const blocks = _splitTextIntoSafeMTBlocks(ck.text, 1400);
    const transParts = [];
    // Translate in small batches of 4 paragraphs for fast visual feedback
    for (let b = 0; b < blocks.length; b += 4) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const slice = blocks.slice(b, b + 4);
      const res = await window.scilitAI.translateNonAI(slice.map(x => x.text), { signal });
      slice.forEach((item, k) => {
        transParts.push(`${item.prefix}${res[k] || item.text}`);
      });
    }
    const chunkZh = transParts.join("\n\n");
    logBox.textContent += `✓ 已完成第 ${i + 1} 节翻译（${chunkZh.length} 字 · 0 Token）\n`;
    logBox.scrollTop = logBox.scrollHeight;

    paperRecord.bilingual_pairs[i] = { idx: i, en: ck.text || "", zh: chunkZh };

    let chunkHtml = `<section id="trans-chunk-${i}" class="translated-section">${renderMarkdownWithFigRefs(chunkZh)}`;
    for (const mf of mainFigs) {
      if (placedFigIds.has(mf.id)) continue;
      const figRe = new RegExp(`\\b(?:Figure|Fig\\.?|Figures|Figs\\.?)\\s*${mf.num}[A-Za-z]?\\b`, "i");
      if (figRe.test(ck.text) || figRe.test(chunkZh)) {
        placedFigIds.add(mf.id);
        chunkHtml += renderMainFigureHtml(mf);
      }
    }
    chunkHtml += `</section>`;
    htmlSections.push(chunkHtml);
  }

  const remainingMain = mainFigs.filter(mf => !placedFigIds.has(mf.id));
  if (remainingMain.length > 0) {
    htmlSections.push(`<section id="sec-remaining-figs"><h2>主图汇总（Main Figures）</h2>${remainingMain.map(renderMainFigureHtml).join("\n")}</section>`);
  }

  if (suppFigs.length > 0 || suppMovies.length > 0) {
    let suppHtml = `<section id="sec-supp-materials">
      <h2>Supplementary Figures &amp; Movies（补充图表与视频 · 保留原版英文图注）</h2>`;
    for (const sf of suppFigs) {
      suppHtml += `
        <figure id="${escapeHtml(sf.id)}" class="paper-figure">
          ${sf.image ? `<img src="${sf.image}" alt="${escapeHtml(sf.label)}" />` : ""}
          <figcaption>
            <span class="supp-verbatim-tag">Original Caption Preserved</span><br/>
            ${escapeHtml(sf.caption_en).replace(/\n/g, "<br/>")}
          </figcaption>
        </figure>`;
    }
    for (const mv of suppMovies) {
      suppHtml += `
        <div id="${escapeHtml(mv.id)}" class="movie-card">
          <span class="supp-verbatim-tag">Supplementary Multimedia · Original Caption</span>
          <h4>🎬 ${escapeHtml(mv.label)}</h4>
          ${mv.file
            ? `<video controls preload="metadata" src="${mv.file}"></video>`
            : (paperRecord.doi
                ? `<p style="font-size:0.84rem;"><a href="https://doi.org/${encodeURIComponent(paperRecord.doi)}" target="_blank" rel="noopener">🔗 前往期刊官网查看原版在线视频 (${escapeHtml(mv.label)}) ↗</a></p>`
                : "")}
          <p style="font-size:0.86rem;margin:6px 0 0;">${escapeHtml(mv.caption_en)}</p>
        </div>`;
    }
    suppHtml += `</section>`;
    htmlSections.push(suppHtml);
  }

  htmlSections.push(`
    <section id="sec-mt-notice" class="paper-section" style="background:var(--bg-subtle,#f8fafc);padding:16px 20px;border-radius:10px;border:1px solid var(--border,#e2e8f0);margin-top:26px;font-size:0.9rem;">
      <strong>🌐 非 AI 零 Token 机器翻译说明：</strong>本文由「${escapeHtml(mtInfo.engineName)}」快速直译生成，未消耗任何大模型 Token；您在阅读时可随时<strong>选中任意句子右击对照英文原文</strong>，或使用右侧 AI 伴读栏按需针对重点段落提问。
    </section>
  `);

  const renderedHtmlZh = htmlSections.join("\n\n");
  const plainForAI = renderedHtmlZh.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  paperRecord.title_zh = titleZh;
  paperRecord.status = "completed";
  paperRecord.rendered_html = renderedHtmlZh;
  paperRecord.rendered_html_zh = renderedHtmlZh;
  paperRecord.summary_preview = plainForAI.slice(0, 360) + "...";
  paperRecord.ai_context = plainForAI.slice(0, 30000);

  setProg(100, "✅ 非 AI 全文翻译已完成！（消耗 0 Token）", "\n✅ 全部章节与主图图注翻译完成！");
  await saveFullPaperRecord(paperRecord);
  document.getElementById("modal-upload").classList.add("hidden");
  await loadLibraryCatalog();
  await openPaperInReader(paperRecord.id, "zh");
}
