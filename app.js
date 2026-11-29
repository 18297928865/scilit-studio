/**
 * SciLit Studio — Main Frontend Application
 * Features:
 * 1. Zotero-style Literature Library (Collections, Tags, Search, Sort, Inspector)
 * 2. Drag-and-Drop PDF (+ Supplementary PDFs & Movies) Auto-Translation Pipeline
 * 3. Arbitrary-Position Text Highlighting, Notes & Figure Coordinate Pin Annotations
 * 4. Full-Context AI Copilot + 1-Click 3-Question Passage Deep Analysis
 * 5. Dual-Mode Storage (Local FastAPI Disk + Browser IndexedDB) & Standalone HTML Export
 */

/* ====================== Per-User Isolated IndexedDB & Profile Helper ====================== */
function getActiveProfile() {
  return localStorage.getItem("scilit_active_profile") || "default";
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
    const req = indexedDB.open(getProfileDBName(), 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("papers")) db.createObjectStore("papers", { keyPath: "id" });
      if (!db.objectStoreNames.contains("annotations")) db.createObjectStore("annotations", { keyPath: "paper_id" });
      if (!db.objectStoreNames.contains("chats")) db.createObjectStore("chats", { keyPath: "paper_id" });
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

/* ====================== Markdown & Figure Ref Helpers ====================== */
function renderMarkdownWithFigRefs(mdText) {
  if (!mdText) return "";
  // Convert [[Figure 1A]], [[Fig. S2B]], [[Video S1]] or standalone Figure 1A / Figure S2 / Video S1 into clickable jumps
  let processed = mdText.replace(/\[\[\s*([^\]]+?)\s*\]\]/g, (_, label) => {
    const href = resolveFigHref(label);
    return `<a href="${href}" class="fig-ref">${escapeHtml(label)}</a>`;
  });

  // Also link bare `(Figure 1A)` / `(Figures 2B and 2C)` if not already inside <a>
  let html = window.marked ? window.marked.parse(processed) : `<p>${escapeHtml(processed)}</p>`;
  html = html.replace(/\b((?:Figures?|Figs?\.|Extended Data Figs?\.?|Videos?|Movies?)\s*(?:S?\d+[A-Za-z]?(?:\s*(?:,|and|–|-)\s*S?\d*[A-Za-z]?)*))/g, (m) => {
    const href = resolveFigHref(m);
    return `<a href="${href}" class="fig-ref">${m}</a>`;
  });
  return html;
}

function resolveFigHref(label) {
  const s = label.trim();
  if (/video|movie/i.test(s)) {
    const nm = s.match(/(\d+)/);
    return nm ? `#video-S${nm[1]}` : "#sec-supp-materials";
  }
  if (/extended\s+data/i.test(s)) {
    const nm = s.match(/(\d+)/);
    return nm ? `#ed-fig-${nm[1]}` : "#sec-supp-materials";
  }
  if (/(?:Figure|Fig\.?)\s*S(\d+)/i.test(s) || /\bS(\d+)[A-Za-z]?\b/.test(s)) {
    const nm = s.match(/S(\d+)/i);
    return nm ? `#fig-S${nm[1]}` : "#sec-supp-materials";
  }
  const m = s.match(/(\d+)/);
  return m ? `#fig-${m[1]}` : "#";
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
  bindLibraryEvents();
  bindUploadAndDragDrop();
  bindReaderAndAnnotations();
  bindCopilotChat();
  await loadLibraryCatalog();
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
  const cfg = ai.getActiveConfig();
  const dot = document.getElementById("ai-status-dot");
  const label = document.getElementById("ai-status-label");
  const profEl = document.getElementById("active-profile-name");
  if (profEl) {
    const prof = getActiveProfile();
    profEl.textContent = prof === "default" ? "默认个人空间" : prof;
  }
  const pubSingleBtn = document.getElementById("insp-btn-publish-single");
  if (pubSingleBtn) {
    pubSingleBtn.classList.toggle("hidden", !(ai.serverOnline && ai.ghAvailable && getActiveProfile() === "default"));
  }

  if (cfg.provider === "antigravity" && ai.antigravityReady) {
    dot.classList.add("online");
    label.textContent = `Antigravity · ${cfg.modelLabel || cfg.model}`;
  } else if (ai.isConfigured()) {
    dot.classList.add("online");
    label.textContent = `AI 已就绪: ${cfg.provider} (${cfg.model})`;
  } else {
    dot.classList.remove("online");
    label.textContent = `未配置 API Key（点击设置 AI）`;
  }
}

/* ====================== View Switching ====================== */
function switchWorkspaceView(viewName) {
  const isLib = viewName === "library";
  document.getElementById("view-library").classList.toggle("active", isLib);
  document.getElementById("view-reader").classList.toggle("active", !isLib);
  document.getElementById("tab-btn-library").classList.toggle("active", isLib);
  document.getElementById("tab-btn-reader").classList.toggle("active", !isLib);
  document.getElementById("selection-toolbar").classList.add("hidden");
}

/* ====================== Library Catalog Loading & Zotero UI ====================== */
async function loadLibraryCatalog() {
  // Strict per-user isolation:
  // - Online GitHub Pages visitors NEVER load any shared server/repo catalog — each browser only sees its own IndexedDB!
  // - Even on localhost, only the owner's "default" profile reads the local disk library/!
  let serverPapers = [];
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      const r = await fetch("/api/library");
      if (r.ok) {
        const d = await r.json();
        serverPapers = d.papers || [];
      }
    } catch (_) {}
  }

  // Merge browser IndexedDB papers & local metadata/annotation overrides
  const localPapers = await idbGetAll("papers");
  const localAnns = await idbGetAll("annotations");
  const annCountMap = {};
  for (const a of localAnns) {
    annCountMap[a.paper_id] = (a.annotations || []).length;
  }

  const mergedMap = new Map();
  for (const p of serverPapers) {
    mergedMap.set(p.id, {
      ...p,
      annotation_count: annCountMap[p.id] !== undefined ? Math.max(p.annotation_count || 0, annCountMap[p.id]) : (p.annotation_count || 0)
    });
  }
  for (const lp of localPapers) {
    const slim = { ...lp };
    delete slim.rendered_html;
    delete slim.ai_context;
    slim.annotation_count = annCountMap[lp.id] || 0;
    mergedMap.set(lp.id, { ...(mergedMap.get(lp.id) || {}), ...slim });
  }

  // Apply deleted IDs in browser mode
  const deletedIds = new Set(JSON.parse(localStorage.getItem("scilit_deleted_ids__" + getActiveProfile()) || "[]"));
  state.catalog = Array.from(mergedMap.values()).filter(p => !deletedIds.has(p.id));

  // Ensure collections include all paper collections
  for (const p of state.catalog) {
    if (p.collection && !state.customCollections.includes(p.collection)) {
      state.customCollections.push(p.collection);
    }
  }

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

  const ul = document.getElementById("custom-collections");
  const datalist = document.getElementById("collection-datalist");
  ul.innerHTML = "";
  datalist.innerHTML = "";

  for (const col of state.customCollections) {
    const cnt = state.catalog.filter(p => p.collection === col).length;
    const li = document.createElement("li");
    li.className = "collection-item" + (state.activeCollection === col ? " active" : "");
    li.dataset.col = col;
    li.innerHTML = `<span>📁 ${escapeHtml(col)}</span><span class="count-pill">${cnt}</span>`;
    li.addEventListener("click", () => {
      state.activeCollection = col;
      renderCollectionsAndTags();
      renderLibraryTable();
    });
    ul.appendChild(li);

    const opt = document.createElement("option");
    opt.value = col;
    datalist.appendChild(opt);
  }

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
    list = list.filter(p => p.collection === state.activeCollection);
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

  list.sort((a, b) => {
    if (state.sortBy === "year_desc") return (b.year || "").localeCompare(a.year || "");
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

    tr.innerHTML = `
      <td class="star-cell ${p.starred ? "starred" : ""}" title="切换星标">${p.starred ? "★" : "☆"}</td>
      <td>
        <div class="row-title-zh">${escapeHtml(p.title_zh || p.title_en)}${statusBadge}</div>
        <div class="row-title-en">${escapeHtml(p.title_zh ? (p.title_en || "") : "")}</div>
      </td>
      <td><div class="row-title-en" style="-webkit-line-clamp:2">${escapeHtml(p.authors || "—")}</div></td>
      <td>${p.journal ? `<span class="journal-pill">${escapeHtml(p.journal)}</span>` : "—"}</td>
      <td>${escapeHtml(p.year || "—")}</td>
      <td style="font-size:0.78rem;color:var(--text-muted)">${escapeHtml(figSummary)}</td>
      <td><span class="count-pill">${p.annotation_count || 0}</span></td>
      <td>
        <div style="display:flex;gap:4px;">
          <button class="btn btn-primary btn-xs row-open-btn">📖 阅读</button>
          ${!translated ? `<button class="btn btn-outline btn-xs row-trans-btn" title="开始全文逐字精译">🌐 翻译</button>` : ""}
        </div>
      </td>
    `;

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

  const transBtn = document.getElementById("insp-btn-translate-now");
  if (transBtn) {
    transBtn.classList.toggle("hidden", isPaperTranslated(p));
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
}

async function persistMetaUpdate(paperId, updates) {
  const idx = state.catalog.findIndex(x => x.id === paperId);
  if (idx >= 0) Object.assign(state.catalog[idx], updates);

  const localPaper = await idbGet("papers", paperId);
  if (localPaper) {
    Object.assign(localPaper, updates);
    await idbPut("papers", localPaper);
  }
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      await fetch(`/api/library/${encodeURIComponent(paperId)}/meta`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates)
      });
    } catch (_) {}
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
    const name = prompt("请输入新建专题分类文件夹名称：");
    if (name && name.trim()) {
      const clean = name.trim();
      if (!state.customCollections.includes(clean)) {
        state.customCollections.push(clean);
        localStorage.setItem(getCollectionsStorageKey(), JSON.stringify(state.customCollections));
      }
      state.activeCollection = clean;
      renderCollectionsAndTags();
      renderLibraryTable();
    }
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
    if (state.selectedPaperId) translateExistingPaperById(state.selectedPaperId);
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
      if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
        const fd = new FormData();
        fd.append("main_pdf", file);
        const r = await fetch("/api/upload-and-parse", { method: "POST", body: fd });
        if (!r.ok) throw new Error(await r.text());
        parsed = (await r.json()).parsed;
      } else {
        parsed = await window.parsePaperPdfInBrowser({ mainFile: file });
      }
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
    if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
      try { await fetch(`/api/library/${encodeURIComponent(delId)}`, { method: "DELETE" }); } catch (_) {}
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

  // Profile isolation switcher (for shared lab PCs) & Safe single-paper GitHub publisher
  document.getElementById("btn-profile-switch")?.addEventListener("click", async () => {
    const cur = getActiveProfile();
    const next = prompt(
      `🔒 个人隐私空间切换（适用于多人共用同一台电脑时完全隔离各自的文献库、批注和 API Key）\n\n当前空间：${cur === "default" ? "default (默认个人空间)" : cur}\n请输入要切换或新建的个人空间名称（输入 default 回到默认空间）：`,
      cur
    );
    if (!next || !next.trim()) return;
    const clean = next.trim();
    localStorage.setItem("scilit_active_profile", clean);
    window.scilitAI.settings = window.scilitAI.loadSettings();
    state.customCollections = JSON.parse(localStorage.getItem(getCollectionsStorageKey()) || '["组会待汇报"]');
    state.selectedPaperId = null;
    state.currentPaper = null;
    document.getElementById("tab-btn-reader").disabled = true;
    switchWorkspaceView("library");
    updateAIBadgeUI();
    await loadLibraryCatalog();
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
      const r = await fetch(`/api/library/${encodeURIComponent(state.selectedPaperId)}/publish-single`, {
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

    window.scilitAI.saveSettings({ provider, model, baseUrl, apiKeys });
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
  const banner = document.getElementById("local-agy-banner");
  if (ai.antigravityReady) {
    banner.classList.remove("hidden");
    banner.innerHTML = "🟢 <strong>已检测到本机 Antigravity 服务在线！</strong> 选择「⚡ 本机 Antigravity 直连」即可免 API Key 直接翻译和对话。";
  } else {
    banner.classList.remove("hidden");
    banner.innerHTML = "🌐 <strong>当前为独立/在线网页模式：</strong> 请在下方任选您偏好的 AI 服务商（DeepSeek / Gemini / OpenAI / Claude / 硅基流动 / Ollama 等）并填入 API Key。";
  }

  const isLocalHost = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const sel = document.getElementById("setting-provider");
  sel.innerHTML = "";
  for (const [key, info] of Object.entries(window.AI_PROVIDERS_CATALOG)) {
    if (info.localOnly && !ai.antigravityReady && !isLocalHost) continue;
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = info.name;
    sel.appendChild(opt);
  }
  const active = ai.getActiveConfig();
  sel.value = sel.querySelector(`option[value="${active.provider}"]`) ? active.provider : "deepseek";
  updateSettingsFieldsForProvider(sel.value);
  document.getElementById("setting-test-result").textContent = "";
}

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
  window.addEventListener("drop", e => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.add("hidden");
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) {
      openUploadModal();
      stageIncomingFiles(files);
    }
  });

  document.getElementById("btn-ingest-only")?.addEventListener("click", () => ingestStagedFiles(false));
  document.getElementById("btn-start-translation").addEventListener("click", () => ingestStagedFiles(true));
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
  document.getElementById("btn-start-translation").disabled = !state.stagedMainPdf;
}

/* ====================== Helper: Load & Save Full Paper Record ====================== */
async function loadFullPaperData(paperId) {
  let paper = await idbGet("papers", paperId);
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      const r = await fetch(`/api/library/${encodeURIComponent(paperId)}`);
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
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      await fetch(`/api/library/${encodeURIComponent(paperRecord.id)}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(paperRecord)
      });
    } catch (_) {}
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
        if (!state.customCollections.includes(colVal)) {
          state.customCollections.push(colVal);
          localStorage.setItem(getCollectionsStorageKey(), JSON.stringify(state.customCollections));
        }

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
async function ingestStagedFiles(translateImmediately = false) {
  if (!state.stagedMainPdf) return;
  if (translateImmediately && !window.scilitAI.isConfigured()) {
    alert("请先在「⚙️ AI 设置」中选择可用的 AI 引擎并配置 API Key。");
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

    if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
      const fd = new FormData();
      fd.append("main_pdf", state.stagedMainPdf);
      for (const sf of state.stagedSuppPdfs) fd.append("supp_pdfs", sf);
      for (const mv of state.stagedMovies) fd.append("movies", mv);
      const r = await fetch("/api/upload-and-parse", { method: "POST", body: fd, signal });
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
    const colVal = document.getElementById("upload-collection-input").value.trim() || "组会待汇报";
    const userTags = document.getElementById("upload-tags-input").value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const mergedTags = Array.from(new Set([...(parsed.metadata.auto_tags || []), ...userTags]));
    if (parsed.metadata.journal && !mergedTags.includes(parsed.metadata.journal)) mergedTags.unshift(parsed.metadata.journal);
    if (!state.customCollections.includes(colVal)) {
      state.customCollections.push(colVal);
      localStorage.setItem(getCollectionsStorageKey(), JSON.stringify(state.customCollections));
    }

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

    await saveFullPaperRecord(paperRecord);

    state.stagedMainPdf = null;
    state.stagedSuppPdfs = [];
    state.stagedMovies = [];
    renderStagedFilesUI();

    await loadLibraryCatalog();
    selectPaperRow(paperId);

    if (translateImmediately) {
      await executeTranslationForRecord(paperRecord, { setProg, logBox, signal });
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
async function translateExistingPaperById(paperId) {
  if (!window.scilitAI.isConfigured()) {
    alert("请先在右上角「⚙️ AI 设置」中选择可用的 AI 引擎并配置 API Key（或在本机开启 Antigravity 直连）。");
    document.getElementById("btn-open-settings").click();
    return;
  }
  const paper = await loadFullPaperData(paperId);
  if (!paper) {
    alert("未找到该文献数据。");
    return;
  }
  if (!paper.raw_chunks || paper.raw_chunks.length === 0) {
    alert("该文献目前仅有标题元数据，尚无正文或摘要可翻译。请先在右侧栏点击「📎 挂载 PDF」上传原文 PDF！");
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
    await executeTranslationForRecord(paper, { setProg, logBox, signal: state.abortCtrl.signal });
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

  setProg(86, "第三步：生成核心新颖点、科学意义、背景知识补充与实验设计批判性审视...", "\n▶ 正在撰写组会汇报深度总结与实验设计批判性审视...");
  const fullContextSample = chunks.map(c => c.text).join("\n\n").slice(0, 26000);
  const critiqueMd = await window.scilitAI.stream({
    systemPrompt: window.SCILIT_PROMPTS.SUMMARY_CRITIQUE_SYSTEM,
    userPrompt: `论文标题：${paperRecord.title_en}\n中文译题：${titleZh}\n\n论文核心全文摘录：\n${fullContextSample}`,
    signal
  });
  htmlSections.push(`<section id="sec-critical-summary" class="critical-summary-section">${renderMarkdownWithFigRefs(critiqueMd)}</section>`);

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

  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      const r = await fetch(`/api/library/${encodeURIComponent(paperId)}`);
      if (r.ok) {
        const d = await r.json();
        paper = d.paper || paper;
        if (!anns || (d.annotations && d.annotations.length > anns.length)) anns = d.annotations;
        if (!chat || (d.chat_history && d.chat_history.length > chat.length)) chat = d.chat_history;
      }
    } catch (_) {}
  } else if (!paper) {
    const meta = state.catalog.find(x => x.id === paperId);
    if (meta && meta.data_url) {
      const r = await fetch(`./${meta.data_url}`);
      if (r.ok) paper = await r.json();
    }
  }

  if (!paper) {
    alert("无法加载该文献正文数据。");
    return;
  }

  state.currentPaper = paper;
  state.annotations = anns || [];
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
  state.readerLang = lang === "en" ? "en" : "zh";
  updateReaderLanguageUI();
  renderReaderArticle();
  renderReaderTOC();
  applyAllAnnotationsToDOM();
  if (window.injectInlineRecheckControls) window.injectInlineRecheckControls();
}

function updateReaderLanguageUI() {
  document.querySelectorAll("#reader-lang-switch .lang-seg-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.lang === state.readerLang);
  });
  const translated = isPaperTranslated(state.currentPaper);
  const topTransBtn = document.getElementById("btn-reader-translate-now");
  if (topTransBtn) {
    topTransBtn.classList.toggle("hidden", translated);
  }
}

function renderReaderArticle() {
  const article = document.getElementById("reader-article");
  const blankBox = document.getElementById("reader-untranslated-blank");
  const p = state.currentPaper;
  if (!p) return;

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

  // Smooth inline figure ref jumps inside `#reader-scroll-container`
  article.querySelectorAll('a[href^="#"]').forEach(a => {
    a.addEventListener("click", e => {
      const targetId = a.getAttribute("href").slice(1);
      const targetEl = document.getElementById(targetId) || article.querySelector(`[id="${CSS.escape(targetId)}"]`);
      if (targetEl) {
        e.preventDefault();
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
        targetEl.classList.add("flash-locate");
        setTimeout(() => targetEl.classList.remove("flash-locate"), 2400);
      }
    });
  });
}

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
      const capText = el.querySelector("figcaption")?.textContent?.trim() || el.id;
      title = "🖼️ " + capText.slice(0, 38) + (capText.length > 38 ? "..." : "");
    } else {
      if (el.tagName === "H3") li.className = "toc-h3";
      title = el.textContent.trim();
    }
    const a = document.createElement("a");
    a.href = `#${el.id}`;
    a.textContent = title;
    a.addEventListener("click", e => {
      e.preventDefault();
      el.scrollIntoView({ behavior: "smooth", block: "start" });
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
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id);
  });
  document.getElementById("btn-blank-confirm-translate")?.addEventListener("click", () => {
    if (state.currentPaper) translateExistingPaperById(state.currentPaper.id);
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
      const existing = state.annotations.find(a => a.id === state.editingAnnId);
      if (existing) existing.note = noteText;
      await persistAnnotations();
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

async function addOrUpdateAnnotation(ann) {
  state.annotations.push(ann);
  await persistAnnotations();
}

async function persistAnnotations() {
  if (!state.currentPaper) return;
  const pid = state.currentPaper.id;
  await idbPut("annotations", { paper_id: pid, annotations: state.annotations });
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      await fetch(`/api/library/${encodeURIComponent(pid)}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ annotations: state.annotations })
      });
    } catch (_) {}
  }
  const catItem = state.catalog.find(x => x.id === pid);
  if (catItem) catItem.annotation_count = state.annotations.length;

  renderReaderArticle(); // Clean reset before re-applying highlights
  applyAllAnnotationsToDOM();
  if (window.injectInlineRecheckControls) window.injectInlineRecheckControls();
  renderAnnotationsList();
  renderLibraryTable();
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
      state.annotations = state.annotations.filter(x => x.id !== ann.id);
      await persistAnnotations();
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
  if (window.scilitAI.serverOnline && getActiveProfile() === "default") {
    try {
      await fetch(`/api/library/${encodeURIComponent(pid)}/chat-history`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_history: state.chatHistory })
      });
    } catch (_) {}
  }
}

/* ====================== Export Standalone Self-Contained HTML ====================== */
async function exportStandalonePaperHtml(paperId) {
  let paper = state.currentPaper?.id === paperId ? state.currentPaper : await idbGet("papers", paperId);
  if (!paper && window.scilitAI.serverOnline) {
    const r = await fetch(`/api/library/${encodeURIComponent(paperId)}`);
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
