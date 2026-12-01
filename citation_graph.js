/**
 * SciLit Studio — Library Citation Relations, Red/Blue Heat Squares & Interactive Network Graph
 * Features:
 * 1. Blue & Red Color-Depth Heat Squares reflecting in-library References (Blue) & Cited-By (Red) counts
 * 2. Right-click any paper in the Zotero table to inspect who cites it & what it cites in the library
 * 3. Automatic Crossref + OpenAlex scholarly reference/citation graph synchronization + Manual link editor
 * 4. Interactive Pan/Zoom SVG Citation Network Graph (`#view-graph`) across all library papers
 */

(function () {
  let _ctxTargetPaperId = null;
  let _relModalPaperId = null;
  let _graphSelectedNodeId = null;
  let _graphTransform = { x: 0, y: 0, k: 1 };
  let _graphPositions = new Map();

  function normDoi(d) {
    return String(d || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")
      .replace(/^doi:\s*/, "")
      .trim();
  }

  function normTitleKey(t) {
    return String(t || "")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "")
      .slice(0, 80);
  }

  function extractFirstSurname(authors) {
    const s = String(authors || "").trim();
    if (!s) return "";
    const first = s.split(/[,;，；]|and\b/i)[0].trim();
    const parts = first.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "";
    // Handle both "Marsh E" (surname first) and "Elizabeth Marsh" (surname last if 2nd token > 2 chars)
    if (parts.length >= 2 && /^[A-Z]{1,3}\.?$/.test(parts[1])) return parts[0].toLowerCase();
    return parts[parts.length - 1].replace(/[^a-zA-Z\-]/g, "").toLowerCase();
  }

  /* ====================== Color-Depth Heat Square Calculators ====================== */
  function getBlueHeatStyle(count, maxCount) {
    if (!count || count <= 0) {
      return "background:rgba(59,130,246,0.08);color:#64748b;border:1px solid rgba(59,130,246,0.25);";
    }
    const ratio = Math.min(1, count / Math.max(3, maxCount));
    if (ratio <= 0.34) return "background:#93c5fd;color:#1e3a8a;border:1px solid #60a5fa;font-weight:700;";
    if (ratio <= 0.67) return "background:#2563eb;color:#ffffff;border:1px solid #1d4ed8;font-weight:700;";
    return "background:#1e3a8a;color:#ffffff;border:1px solid #172554;font-weight:800;";
  }

  function getRedHeatStyle(count, maxCount) {
    if (!count || count <= 0) {
      return "background:rgba(239,68,68,0.08);color:#64748b;border:1px solid rgba(239,68,68,0.25);";
    }
    const ratio = Math.min(1, count / Math.max(3, maxCount));
    if (ratio <= 0.34) return "background:#fca5a5;color:#7f1d1d;border:1px solid #f87171;font-weight:700;";
    if (ratio <= 0.67) return "background:#dc2626;color:#ffffff;border:1px solid #b91c1c;font-weight:700;";
    return "background:#7f1d1d;color:#ffffff;border:1px solid #450a0a;font-weight:800;";
  }

  /* ====================== In-Library Citation Graph Computation ====================== */
  window.computeLibraryCitationIndex = function () {
    const papers = state.catalog || [];
    const byId = new Map();
    const byDoi = new Map();
    const byTitle = new Map();

    for (const p of papers) {
      byId.set(p.id, p);
      const d = normDoi(p.doi);
      if (d) byDoi.set(d, p.id);
      const tk = normTitleKey(p.title_en);
      if (tk.length >= 16) byTitle.set(tk, p.id);
    }

    const citesSetMap = new Map();
    const citedBySetMap = new Map();
    for (const p of papers) {
      citesSetMap.set(p.id, new Set());
      citedBySetMap.set(p.id, new Set());
    }

    const addEdge = (srcId, dstId) => {
      if (!srcId || !dstId || srcId === dstId) return;
      if (!byId.has(srcId) || !byId.has(dstId)) return;
      citesSetMap.get(srcId).add(dstId);
      citedBySetMap.get(dstId).add(srcId);
    };

    for (const p of papers) {
      // 1. Explicit / manual citation IDs
      if (Array.isArray(p.manual_cites_ids)) {
        for (const tid of p.manual_cites_ids) addEdge(p.id, tid);
      }
      // 2. Synced reference DOIs (from Crossref / OpenAlex)
      if (Array.isArray(p.ref_dois)) {
        for (const rd of p.ref_dois) {
          const hitId = byDoi.get(normDoi(rd));
          if (hitId) addEdge(p.id, hitId);
        }
      }
      // 3. Local text / preview heuristic fallback (DOI mention or FirstAuthor + Year)
      const blob = `${p.summary_preview || ""} ${p.ai_context || ""}`.toLowerCase();
      if (blob.length > 20) {
        const pYear = parseInt(p.year, 10) || 9999;
        for (const other of papers) {
          if (other.id === p.id) continue;
          const oDoi = normDoi(other.doi);
          if (oDoi && blob.includes(oDoi)) {
            addEdge(p.id, other.id);
            continue;
          }
          const oYear = parseInt(other.year, 10) || 0;
          const surname = extractFirstSurname(other.authors);
          if (surname.length >= 4 && oYear > 1900 && pYear >= oYear) {
            const citePat = new RegExp(`\\b${surname}\\s+et\\s+al\\.?[,\\s]+${oYear}\\b`, "i");
            if (citePat.test(blob)) addEdge(p.id, other.id);
          }
        }
      }
    }

    const citesMap = new Map();
    const citedByMap = new Map();
    let maxCites = 1;
    let maxCitedBy = 1;

    for (const p of papers) {
      const cArr = Array.from(citesSetMap.get(p.id));
      const bArr = Array.from(citedBySetMap.get(p.id));
      citesMap.set(p.id, cArr);
      citedByMap.set(p.id, bArr);
      if (cArr.length > maxCites) maxCites = cArr.length;
      if (bArr.length > maxCitedBy) maxCitedBy = bArr.length;
    }

    return { citesMap, citedByMap, maxCites, maxCitedBy, byId };
  };

  window.renderCitationHeatSquaresHtml = function (paper, indexObj = null) {
    const idx = indexObj || window.computeLibraryCitationIndex();
    const citesCnt = (idx.citesMap.get(paper.id) || []).length;
    const citedByCnt = (idx.citedByMap.get(paper.id) || []).length;
    const blueStyle = getBlueHeatStyle(citesCnt, idx.maxCites);
    const redStyle = getRedHeatStyle(citedByCnt, idx.maxCitedBy);
    const globalNote = paper.global_cited_by_count !== undefined ? `（全球总被引：${paper.global_cited_by_count}）` : "";
    const tip = `引用库内文献：${citesCnt} 篇 ｜ 被库内文献引用：${citedByCnt} 篇${globalNote}\n点击或右击查看详细关联列表`;

    return `
      <div class="heat-pair" title="${escapeHtml(tip)}">
        <span class="heat-sq" style="${blueStyle}">引 ${citesCnt}</span>
        <span class="heat-sq" style="${redStyle}">被 ${citedByCnt}</span>
      </div>
    `;
  };

  /* ====================== Online Crossref + OpenAlex Citation Graph Sync ====================== */
  async function syncSinglePaperCitations(paper) {
    let doi = normDoi(paper.doi);

    // Try finding DOI by title via Crossref if missing
    if (!doi && paper.title_en && paper.title_en.length > 10) {
      try {
        const qUrl = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(paper.title_en)}&rows=1`;
        const qr = await fetch(qUrl);
        if (qr.ok) {
          const qd = await qr.json();
          const item = qd?.message?.items?.[0];
          const candTitle = (item?.title?.[0] || "").toLowerCase();
          if (item?.DOI && candTitle.slice(0, 20) === paper.title_en.toLowerCase().slice(0, 20)) {
            doi = normDoi(item.DOI);
          }
        }
      } catch (_) {}
    }

    if (!doi) return false;

    const refDois = new Set(Array.isArray(paper.ref_dois) ? paper.ref_dois.map(normDoi) : []);
    let globalCited = paper.global_cited_by_count;

    // 1. Crossref Work References & Global Cited-by Count
    try {
      const r = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
      if (r.ok) {
        const d = await r.json();
        const msg = d?.message || {};
        if (typeof msg["is-referenced-by-count"] === "number") {
          globalCited = msg["is-referenced-by-count"];
        }
        for (const ref of (msg.reference || [])) {
          if (ref.DOI) {
            refDois.add(normDoi(ref.DOI));
          } else if (ref["article-title"]) {
            // Match untagged reference title against library titles!
            const rtk = normTitleKey(ref["article-title"]);
            if (rtk.length >= 16) {
              const hit = (state.catalog || []).find(lp => normTitleKey(lp.title_en) === rtk && lp.doi);
              if (hit) refDois.add(normDoi(hit.doi));
            }
          }
        }
      }
    } catch (_) {}

    // 2. OpenAlex Fallback (catches open citation graph edges when publisher hides references in Crossref)
    if (refDois.size === 0) {
      try {
        const oar = await fetch(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`);
        if (oar.ok) {
          const oad = await oar.json();
          if (typeof oad.cited_by_count === "number" && globalCited === undefined) {
            globalCited = oad.cited_by_count;
          }
          const oaRefs = (oad.referenced_works || []).slice(0, 80);
          // Map any library paper DOIs via batch OpenAlex filter if library has >=2 papers
          const libDois = (state.catalog || []).map(x => normDoi(x.doi)).filter(Boolean);
          if (oaRefs.length > 0 && libDois.length > 0) {
            const filterStr = libDois.slice(0, 25).map(x => `https://doi.org/${x}`).join("|");
            const lr = await fetch(`https://api.openalex.org/works?filter=doi:${encodeURIComponent(filterStr)}&select=id,doi&per-page=25`);
            if (lr.ok) {
              const ld = await lr.json();
              const refSet = new Set(oaRefs);
              for (const w of (ld.results || [])) {
                if (refSet.has(w.id) && w.doi) refDois.add(normDoi(w.doi));
              }
            }
          }
        }
      } catch (_) {}
    }

    const updates = {
      doi: paper.doi || doi,
      ref_dois: Array.from(refDois).filter(Boolean),
    };
    if (globalCited !== undefined) updates.global_cited_by_count = globalCited;
    await persistMetaUpdate(paper.id, updates);
    return true;
  }

  window.syncAllLibraryCitationsOnline = async function (btnEl = null) {
    const papers = state.catalog || [];
    if (papers.length === 0) return;
    const statusEl = document.getElementById("graph-sync-status");
    const origTxt = btnEl ? btnEl.textContent : "";
    if (btnEl) btnEl.disabled = true;

    try {
      for (let i = 0; i < papers.length; i++) {
        const msg = `⏳ 正在同步 (${i + 1}/${papers.length})`;
        if (btnEl) btnEl.textContent = msg;
        if (statusEl) statusEl.textContent = `${msg}：${(papers[i].title_zh || papers[i].title_en || "").slice(0, 28)}...`;
        await syncSinglePaperCitations(papers[i]);
      }
      renderLibraryTable();
      if (_relModalPaperId && !document.getElementById("modal-paper-relations").classList.contains("hidden")) {
        window.openPaperRelationsModal(_relModalPaperId);
      }
      if (document.getElementById("view-graph")?.classList.contains("active")) {
        window.renderCitationNetworkView();
      }
      if (statusEl) statusEl.textContent = `✅ 已完成全库 ${papers.length} 篇文献的引文图谱同步！`;
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origTxt;
      }
    }
  };

  /* ====================== Right-Click Context Menu & Single-Paper Relations Modal ====================== */
  window.onLibraryRowRightClick = function (e, paperId) {
    e.preventDefault();
    e.stopPropagation();
    selectPaperRow(paperId);
    _ctxTargetPaperId = paperId;
    const menu = document.getElementById("library-row-ctx-menu");
    if (!menu) return;
    menu.classList.remove("hidden");
    const mw = 240, mh = 160;
    menu.style.left = `${Math.min(window.innerWidth - mw - 10, Math.max(8, e.clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - mh - 10, Math.max(54, e.clientY))}px`;
  };

  function renderMiniRelCard(p, idx, ownerId, relationType) {
    const isManual = relationType === "cites"
      ? (state.catalog.find(x => x.id === ownerId)?.manual_cites_ids || []).includes(p.id)
      : (p.manual_cites_ids || []).includes(ownerId);

    return `
      <div class="rel-paper-card" data-pid="${escapeHtml(p.id)}">
        <div class="rel-card-top">
          <div class="rel-card-title">${escapeHtml(p.title_zh || p.title_en)}</div>
          ${window.renderCitationHeatSquaresHtml(p, idx)}
        </div>
        <div class="rel-card-meta">
          ${escapeHtml([p.authors ? p.authors.slice(0, 42) : "", p.journal, p.year].filter(Boolean).join(" · "))}
        </div>
        <div class="rel-card-actions">
          <button class="btn btn-outline btn-xs rel-act-inspect" data-pid="${escapeHtml(p.id)}">🔗 查看它的关联</button>
          <button class="btn btn-primary btn-xs rel-act-read" data-pid="${escapeHtml(p.id)}">📖 打开阅读</button>
          ${isManual ? `<button class="btn btn-danger-ghost btn-xs rel-act-unlink" data-pid="${escapeHtml(p.id)}" data-rel="${relationType}">移除手动关联</button>` : ""}
        </div>
      </div>
    `;
  }

  window.openPaperRelationsModal = function (paperId) {
    const p = (state.catalog || []).find(x => x.id === paperId);
    if (!p) return;
    _relModalPaperId = paperId;
    const idx = window.computeLibraryCitationIndex();
    const citedByIds = idx.citedByMap.get(paperId) || [];
    const citesIds = idx.citesMap.get(paperId) || [];

    const headerEl = document.getElementById("rel-target-header");
    const globalBadge = p.global_cited_by_count !== undefined
      ? `<span class="journal-pill" style="background:rgba(220,38,38,0.1);color:#b91c1c;">🌍 全球总被引：${p.global_cited_by_count}</span>`
      : `<button id="btn-rel-sync-one" class="btn btn-outline btn-xs">🔄 联网同步精准引文数据</button>`;

    headerEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
        <div style="flex:1;min-width:240px;">
          <div style="font-weight:700;font-size:1.02rem;line-height:1.45;">${escapeHtml(p.title_zh || p.title_en)}</div>
          <div class="text-muted" style="font-size:0.82rem;margin-top:4px;">
            ${escapeHtml([p.authors, p.journal, p.year, p.doi ? `DOI: ${p.doi}` : ""].filter(Boolean).join(" · "))}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${window.renderCitationHeatSquaresHtml(p, idx)}
          ${globalBadge}
        </div>
      </div>
    `;

    document.getElementById("btn-rel-sync-one")?.addEventListener("click", e => {
      window.syncAllLibraryCitationsOnline(e.currentTarget);
    });

    document.getElementById("rel-citedby-count").textContent = String(citedByIds.length);
    document.getElementById("rel-cites-count").textContent = String(citesIds.length);

    const citedByListEl = document.getElementById("rel-citedby-list");
    const citesListEl = document.getElementById("rel-cites-list");

    citedByListEl.innerHTML = citedByIds.length > 0
      ? citedByIds.map(id => idx.byId.get(id)).filter(Boolean).map(op => renderMiniRelCard(op, idx, paperId, "cited_by")).join("")
      : `<div class="rel-empty-hint">暂无文库内文献引用本文。<br/><span>可点击右上角「🔄 联网同步」自动扫描，或在下方手动补充关联。</span></div>`;

    citesListEl.innerHTML = citesIds.length > 0
      ? citesIds.map(id => idx.byId.get(id)).filter(Boolean).map(op => renderMiniRelCard(op, idx, paperId, "cites")).join("")
      : `<div class="rel-empty-hint">本文暂未引用文库内的其他文献。<br/><span>当您把本文的参考文献也加入文献库并点击「🔄 联网同步」后会自动识别。</span></div>`;

    // Bind card buttons
    const modal = document.getElementById("modal-paper-relations");
    modal.querySelectorAll(".rel-act-inspect").forEach(b => {
      b.addEventListener("click", () => window.openPaperRelationsModal(b.dataset.pid));
    });
    modal.querySelectorAll(".rel-act-read").forEach(b => {
      b.addEventListener("click", () => {
        modal.classList.add("hidden");
        openPaperInReader(b.dataset.pid);
      });
    });
    modal.querySelectorAll(".rel-act-unlink").forEach(b => {
      b.addEventListener("click", async () => {
        const otherId = b.dataset.pid;
        const rel = b.dataset.rel;
        const srcPaper = rel === "cites" ? p : idx.byId.get(otherId);
        const dstId = rel === "cites" ? otherId : paperId;
        if (srcPaper) {
          const next = (srcPaper.manual_cites_ids || []).filter(x => x !== dstId);
          srcPaper.manual_cites_ids = next;
          await persistMetaUpdate(srcPaper.id, { manual_cites_ids: next });
          renderLibraryTable();
          window.openPaperRelationsModal(paperId);
        }
      });
    });

    // Populate manual other-paper selector
    const otherSel = document.getElementById("rel-manual-other-select");
    otherSel.innerHTML = "";
    for (const op of (state.catalog || [])) {
      if (op.id === paperId) continue;
      const o = document.createElement("option");
      o.value = op.id;
      o.textContent = `${op.year ? `[${op.year}] ` : ""}${(op.title_zh || op.title_en || "").slice(0, 56)}`;
      otherSel.appendChild(o);
    }

    modal.classList.remove("hidden");
  };

  /* ====================== Interactive Global Citation Network Graph (`#view-graph`) ====================== */
  function shortNodeLabel(p) {
    const surname = extractFirstSurname(p.authors);
    const cap = surname ? surname.charAt(0).toUpperCase() + surname.slice(1) : (p.journal || "Paper");
    return `${cap}${p.year ? ` (${p.year})` : ""}`;
  }

  function computeGraphLayout(nodes, edges, width, height) {
    const pos = new Map();
    if (nodes.length === 0) return pos;

    // Group chronologically by publication year (older papers higher up, newer follow-ups lower down!)
    const sorted = [...nodes].sort((a, b) => (parseInt(a.year, 10) || 2020) - (parseInt(b.year, 10) || 2020));
    const n = sorted.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.4)));
    const rows = Math.max(1, Math.ceil(n / cols));
    const padX = 150, padY = 110;
    const usableW = Math.max(360, width - padX * 2);
    const usableH = Math.max(260, height - padY * 2);

    sorted.forEach((p, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const rowCount = r === rows - 1 ? (n - r * cols) : cols;
      const x = padX + ((c + 0.5) / Math.max(1, rowCount)) * usableW + ((r % 2) * 28 - 14);
      const y = rows === 1 ? height / 2 : padY + (r / (rows - 1)) * usableH;
      pos.set(p.id, { x, y, vx: 0, vy: 0 });
    });

    // Light spring relaxation so connected papers pull closer while maintaining zero node overlap
    const NODE_W = 216, NODE_H = 76;
    for (let iter = 0; iter < 90; iter++) {
      // Repulsion between all node pairs
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = pos.get(sorted[i].id);
          const b = pos.get(sorted[j].id);
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) { dx = (i - j) * 5; dy = 3; }
          const minDx = NODE_W + 38;
          const minDy = NODE_H + 42;
          if (Math.abs(dx) < minDx && Math.abs(dy) < minDy) {
            const pushX = ((minDx - Math.abs(dx)) * 0.18) * (dx >= 0 ? 1 : -1);
            const pushY = ((minDy - Math.abs(dy)) * 0.18) * (dy >= 0 ? 1 : -1);
            a.x -= pushX; b.x += pushX;
            a.y -= pushY; b.y += pushY;
          }
        }
      }
      // Gentle horizontal attraction along citation edges
      for (const e of edges) {
        const s = pos.get(e.src);
        const t = pos.get(e.dst);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        s.x += dx * 0.03;
        t.x -= dx * 0.03;
      }
    }
    return pos;
  }

  function renderGraphSideInspector(paperId, idx) {
    const box = document.getElementById("graph-inspector-body");
    if (!box) return;
    const p = paperId ? idx.byId.get(paperId) : null;
    if (!p) {
      const totalEdges = Array.from(idx.citesMap.values()).reduce((acc, a) => acc + a.length, 0);
      box.innerHTML = `
        <div class="graph-stat-summary">
          <div>📚 当前图谱节点：<strong>${idx.byId.size}</strong> 篇</div>
          <div>🔗 库内引用连线：<strong>${totalEdges}</strong> 条</div>
        </div>
        <p class="text-muted" style="font-size:0.84rem;line-height:1.68;margin-top:12px;">
          • 单击任意文献卡片可高亮其<strong>🔴 被引链路</strong>与<strong>🔵 施引链路</strong>；<br/>
          • 双击节点直接进入沉浸阅读视图；<br/>
          • 若刚添加新文献，点击上方<strong>「🔄 联网同步精准引文关系」</strong>即可自动匹配全部引用关系。
        </p>
      `;
      return;
    }

    const citedBy = (idx.citedByMap.get(p.id) || []).map(id => idx.byId.get(id)).filter(Boolean);
    const cites = (idx.citesMap.get(p.id) || []).map(id => idx.byId.get(id)).filter(Boolean);

    box.innerHTML = `
      <div style="padding-bottom:10px;border-bottom:1px solid var(--border);">
        <div style="font-weight:700;font-size:0.95rem;line-height:1.45;">${escapeHtml(p.title_zh || p.title_en)}</div>
        <div class="text-muted" style="font-size:0.8rem;margin:5px 0 8px;">${escapeHtml([p.authors, p.journal, p.year].filter(Boolean).join(" · "))}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
          ${window.renderCitationHeatSquaresHtml(p, idx)}
          <div style="display:flex;gap:6px;">
            <button id="graph-insp-rel-btn" class="btn btn-outline btn-xs">管理关联</button>
            <button id="graph-insp-read-btn" class="btn btn-primary btn-xs">📖 精读</button>
          </div>
        </div>
      </div>

      <div style="margin-top:12px;">
        <div style="font-weight:700;font-size:0.83rem;color:#b91c1c;margin-bottom:6px;">🔴 被库内哪些文献引用 (${citedBy.length})</div>
        ${citedBy.length > 0
          ? citedBy.map(op => `<div class="graph-mini-item" data-gid="${escapeHtml(op.id)}"><strong>${escapeHtml(shortNodeLabel(op))}</strong> · ${escapeHtml((op.title_zh || op.title_en || "").slice(0, 42))}</div>`).join("")
          : `<div class="text-muted" style="font-size:0.8rem;">暂无库内施引文献</div>`}
      </div>

      <div style="margin-top:14px;">
        <div style="font-weight:700;font-size:0.83rem;color:#1d4ed8;margin-bottom:6px;">🔵 引用了库内哪些文献 (${cites.length})</div>
        ${cites.length > 0
          ? cites.map(op => `<div class="graph-mini-item" data-gid="${escapeHtml(op.id)}"><strong>${escapeHtml(shortNodeLabel(op))}</strong> · ${escapeHtml((op.title_zh || op.title_en || "").slice(0, 42))}</div>`).join("")
          : `<div class="text-muted" style="font-size:0.8rem;">暂无库内被引文献</div>`}
      </div>
    `;

    document.getElementById("graph-insp-read-btn")?.addEventListener("click", () => openPaperInReader(p.id));
    document.getElementById("graph-insp-rel-btn")?.addEventListener("click", () => window.openPaperRelationsModal(p.id));
    box.querySelectorAll(".graph-mini-item").forEach(el => {
      el.addEventListener("click", () => {
        _graphSelectedNodeId = el.dataset.gid;
        window.renderCitationNetworkView(false);
      });
    });
  }

  window.renderCitationNetworkView = function (recomputeLayout = true) {
    const svg = document.getElementById("citation-graph-svg");
    const stage = document.getElementById("graph-svg-stage");
    const filterSel = document.getElementById("graph-collection-filter");
    if (!svg || !stage) return;

    // Populate folder filter while preserving current choice
    const prevCol = filterSel?.value || "__ALL__";
    if (filterSel) {
      filterSel.innerHTML = `<option value="__ALL__">📚 全部文献库 (${(state.catalog || []).length})</option>`;
      for (const col of (state.customCollections || [])) {
        const o = document.createElement("option");
        o.value = col;
        o.textContent = `📁 ${col}`;
        filterSel.appendChild(o);
      }
      if (Array.from(filterSel.options).some(o => o.value === prevCol)) filterSel.value = prevCol;
    }

    const activeFilter = filterSel?.value || "__ALL__";
    const idx = window.computeLibraryCitationIndex();
    const nodes = (state.catalog || []).filter(p => {
      if (activeFilter === "__ALL__") return true;
      const c = p.collection || "";
      return c === activeFilter || c.startsWith(activeFilter + "/");
    });
    const nodeIdSet = new Set(nodes.map(n => n.id));

    const edges = [];
    for (const p of nodes) {
      for (const dstId of (idx.citesMap.get(p.id) || [])) {
        if (nodeIdSet.has(dstId)) edges.push({ src: p.id, dst: dstId });
      }
    }

    const rect = stage.getBoundingClientRect();
    const W = Math.max(760, rect.width || 920);
    const H = Math.max(500, rect.height || 580);

    if (recomputeLayout || _graphPositions.size === 0) {
      _graphPositions = computeGraphLayout(nodes, edges, W, H);
      _graphTransform = { x: 0, y: 0, k: 1 };
    }

    const selId = _graphSelectedNodeId && nodeIdSet.has(_graphSelectedNodeId) ? _graphSelectedNodeId : null;
    const connectedIds = new Set();
    if (selId) {
      connectedIds.add(selId);
      for (const e of edges) {
        if (e.src === selId) connectedIds.add(e.dst);
        if (e.dst === selId) connectedIds.add(e.src);
      }
    }

    const NODE_W = 212, NODE_H = 72;
    let edgesSvg = "";
    for (const e of edges) {
      const p1 = _graphPositions.get(e.src);
      const p2 = _graphPositions.get(e.dst);
      if (!p1 || !p2) continue;

      const isOut = selId && e.src === selId;
      const isIn = selId && e.dst === selId;
      const dimmed = selId && !isOut && !isIn;

      const stroke = isIn ? "#dc2626" : (isOut ? "#2563eb" : "#94a3b8");
      const strokeW = (isIn || isOut) ? 2.6 : 1.6;
      const marker = isIn ? "url(#arrow-red)" : (isOut ? "url(#arrow-blue)" : "url(#arrow-gray)");
      const opacity = dimmed ? 0.18 : 0.88;

      const dy = p2.y - p1.y;
      const sy = dy >= 0 ? p1.y + NODE_H / 2 : p1.y - NODE_H / 2;
      const ty = dy >= 0 ? p2.y - NODE_H / 2 - 4 : p2.y + NODE_H / 2 + 4;
      const midY = (sy + ty) / 2;
      const dPath = `M ${p1.x} ${sy} C ${p1.x} ${midY}, ${p2.x} ${midY}, ${p2.x} ${ty}`;

      edgesSvg += `<path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="${strokeW}" stroke-opacity="${opacity}" marker-end="${marker}" />`;
    }

    let nodesSvg = "";
    for (const p of nodes) {
      const pt = _graphPositions.get(p.id) || { x: W / 2, y: H / 2 };
      const citesCnt = (idx.citesMap.get(p.id) || []).length;
      const citedByCnt = (idx.citedByMap.get(p.id) || []).length;
      const isSel = selId === p.id;
      const dimmed = selId && !connectedIds.has(p.id);

      // Node border reflects dominant role: high Cited-By -> warm crimson accent; high Cites -> royal blue
      let borderCol = "#cbd5e1";
      if (isSel) borderCol = "#0f766e";
      else if (citedByCnt > 0 && citedByCnt >= citesCnt) borderCol = citedByCnt >= 2 ? "#dc2626" : "#f87171";
      else if (citesCnt > 0) borderCol = citesCnt >= 2 ? "#2563eb" : "#60a5fa";

      const titleShort = (p.title_zh || p.title_en || "").slice(0, 26) + ((p.title_zh || p.title_en || "").length > 26 ? "…" : "");
      const blueFill = citesCnt === 0 ? "#eff6ff" : (citesCnt >= 2 ? "#2563eb" : "#93c5fd");
      const blueTxt = citesCnt >= 2 ? "#ffffff" : "#1e3a8a";
      const redFill = citedByCnt === 0 ? "#fef2f2" : (citedByCnt >= 2 ? "#dc2626" : "#fca5a5");
      const redTxt = citedByCnt >= 2 ? "#ffffff" : "#7f1d1d";

      nodesSvg += `
        <g class="graph-node-g" data-nid="${escapeHtml(p.id)}" transform="translate(${pt.x - NODE_W / 2}, ${pt.y - NODE_H / 2})" style="cursor:pointer;opacity:${dimmed ? 0.3 : 1};">
          <rect width="${NODE_W}" height="${NODE_H}" rx="10" ry="10" fill="var(--bg-panel, #ffffff)" stroke="${borderCol}" stroke-width="${isSel ? 3 : 2}" />
          <text x="10" y="21" font-size="11.5" font-weight="700" fill="var(--text-main, #0f172a)">${escapeHtml(shortNodeLabel(p))}</text>
          <rect x="${NODE_W - 78}" y="7" width="33" height="18" rx="4" fill="${blueFill}" />
          <text x="${NODE_W - 61.5}" y="19.5" font-size="10" font-weight="700" text-anchor="middle" fill="${blueTxt}">引${citesCnt}</text>
          <rect x="${NODE_W - 41}" y="7" width="33" height="18" rx="4" fill="${redFill}" />
          <text x="${NODE_W - 24.5}" y="19.5" font-size="10" font-weight="700" text-anchor="middle" fill="${redTxt}">被${citedByCnt}</text>
          <text x="10" y="42" font-size="11.5" fill="var(--text-main, #334155)">${escapeHtml(titleShort)}</text>
          <text x="10" y="60" font-size="10.2" fill="var(--text-muted, #64748b)">${escapeHtml((p.journal || "Article").slice(0, 28))}</text>
        </g>
      `;
    }

    svg.innerHTML = `
      <defs>
        <marker id="arrow-gray" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
        </marker>
        <marker id="arrow-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626" />
        </marker>
        <marker id="arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
        </marker>
      </defs>
      <g id="graph-viewport" transform="translate(${_graphTransform.x}, ${_graphTransform.y}) scale(${_graphTransform.k})">
        ${edgesSvg}
        ${nodesSvg}
      </g>
    `;

    svg.querySelectorAll(".graph-node-g").forEach(g => {
      g.addEventListener("click", e => {
        e.stopPropagation();
        const nid = g.dataset.nid;
        _graphSelectedNodeId = _graphSelectedNodeId === nid ? null : nid;
        window.renderCitationNetworkView(false);
      });
      g.addEventListener("dblclick", e => {
        e.stopPropagation();
        openPaperInReader(g.dataset.nid);
      });
    });

    renderGraphSideInspector(selId, idx);
  };

  function applyGraphViewportTransform() {
    const vp = document.getElementById("graph-viewport");
    if (vp) {
      vp.setAttribute("transform", `translate(${_graphTransform.x}, ${_graphTransform.y}) scale(${_graphTransform.k})`);
    }
  }

  /* ====================== Wire Events on DOM Ready ====================== */
  document.addEventListener("DOMContentLoaded", () => {
    const ctxMenu = document.getElementById("library-row-ctx-menu");
    const hideLibCtx = () => ctxMenu?.classList.add("hidden");

    document.addEventListener("click", e => {
      if (ctxMenu && !ctxMenu.contains(e.target)) hideLibCtx();
    });

    document.getElementById("lib-ctx-relations")?.addEventListener("click", () => {
      hideLibCtx();
      if (_ctxTargetPaperId) window.openPaperRelationsModal(_ctxTargetPaperId);
    });
    document.getElementById("lib-ctx-graph")?.addEventListener("click", () => {
      hideLibCtx();
      if (_ctxTargetPaperId) {
        _graphSelectedNodeId = _ctxTargetPaperId;
        switchWorkspaceView("graph");
      }
    });
    document.getElementById("lib-ctx-autofetch-pdf")?.addEventListener("click", async () => {
      hideLibCtx();
      if (_ctxTargetPaperId && window.autoEnsurePaperPdf) {
        await window.autoEnsurePaperPdf(_ctxTargetPaperId, { interactive: true });
      }
    });
    document.getElementById("lib-ctx-read")?.addEventListener("click", () => {
      hideLibCtx();
      if (_ctxTargetPaperId) openPaperInReader(_ctxTargetPaperId);
    });
    document.getElementById("lib-ctx-delete")?.addEventListener("click", () => {
      hideLibCtx();
      if (_ctxTargetPaperId) {
        selectPaperRow(_ctxTargetPaperId);
        document.getElementById("insp-btn-delete")?.click();
      }
    });

    // Topbar & Toolbar Graph / Sync buttons
    document.getElementById("tab-btn-graph")?.addEventListener("click", () => switchWorkspaceView("graph"));
    document.getElementById("btn-toolbar-open-graph")?.addEventListener("click", () => switchWorkspaceView("graph"));
    document.getElementById("btn-graph-back-lib")?.addEventListener("click", () => switchWorkspaceView("library"));
    document.getElementById("btn-toolbar-sync-citations")?.addEventListener("click", e => {
      window.syncAllLibraryCitationsOnline(e.currentTarget);
    });
    document.getElementById("btn-graph-sync")?.addEventListener("click", e => {
      window.syncAllLibraryCitationsOnline(e.currentTarget);
    });
    document.getElementById("btn-graph-fit")?.addEventListener("click", () => {
      window.renderCitationNetworkView(true);
    });
    document.getElementById("graph-collection-filter")?.addEventListener("change", () => {
      window.renderCitationNetworkView(true);
    });

    // Manual relation add inside Modal 8
    document.getElementById("btn-rel-add-manual")?.addEventListener("click", async () => {
      if (!_relModalPaperId) return;
      const dir = document.getElementById("rel-manual-direction").value;
      const otherId = document.getElementById("rel-manual-other-select").value;
      if (!otherId) return;
      const srcId = dir === "cites" ? _relModalPaperId : otherId;
      const dstId = dir === "cites" ? otherId : _relModalPaperId;
      const srcPaper = (state.catalog || []).find(x => x.id === srcId);
      if (!srcPaper) return;
      const next = Array.from(new Set([...(srcPaper.manual_cites_ids || []), dstId]));
      srcPaper.manual_cites_ids = next;
      await persistMetaUpdate(srcPaper.id, { manual_cites_ids: next });
      renderLibraryTable();
      window.openPaperRelationsModal(_relModalPaperId);
    });

    document.getElementById("btn-rel-open-in-graph")?.addEventListener("click", () => {
      document.getElementById("modal-paper-relations")?.classList.add("hidden");
      _graphSelectedNodeId = _relModalPaperId;
      switchWorkspaceView("graph");
    });

    // Interactive SVG Pan & Wheel Zoom
    const stage = document.getElementById("graph-svg-stage");
    if (stage) {
      let panning = false;
      let startX = 0, startY = 0;
      stage.addEventListener("mousedown", e => {
        if (e.target.closest(".graph-node-g")) return;
        panning = true;
        startX = e.clientX - _graphTransform.x;
        startY = e.clientY - _graphTransform.y;
      });
      window.addEventListener("mousemove", e => {
        if (!panning) return;
        _graphTransform.x = e.clientX - startX;
        _graphTransform.y = e.clientY - startY;
        applyGraphViewportTransform();
      });
      window.addEventListener("mouseup", () => { panning = false; });
      stage.addEventListener("click", e => {
        if (!e.target.closest(".graph-node-g") && _graphSelectedNodeId) {
          _graphSelectedNodeId = null;
          window.renderCitationNetworkView(false);
        }
      });
      stage.addEventListener("wheel", e => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        _graphTransform.k = Math.min(2.6, Math.max(0.35, _graphTransform.k * factor));
        applyGraphViewportTransform();
      }, { passive: false });
    }
  });
})();
