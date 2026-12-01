/**
 * SciLit Studio — Original PDF Viewer, Role-Based Cloud/Local Storage & Nested Folder Batch Importer
 * 1. Reader 3rd Mode: `📄 原始 PDF` (renders original PDF from Local Disk / IDB Blob / Host Cloud Server)
 * 2. Role-Aware Default Storage:
 *    - Host (`host`): Defaults to Private Cloud Vault (`scilit-cloud-vault` auto-sync via backend)
 *    - Non-Host users: Defaults to Local Device Storage + User-Specified Local Directory Path (`showDirectoryPicker`)
 * 3. Batch Nested Folder Import (for ALL users):
 *    - Select or drag-and-drop any local folder; imports all PDFs inside while preserving nested subfolder hierarchy!
 */

(function () {
  let _activePdfObjectUrl = null;
  let _cachedDirHandle = null;
  const _pdfFetchInFlight = new Set();
  const _autoTriedReaderPdf = new Set();
  let _batchAutoFetchRunning = false;

  function showStudioToast(message, type = "info", durationMs = 4200) {
    let host = document.getElementById("scilit-toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "scilit-toast-host";
      host.className = "scilit-toast-host";
      document.body.appendChild(host);
    }
    const el = document.createElement("div");
    el.className = `scilit-toast scilit-toast-${type}`;
    el.textContent = message;
    host.appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));
    setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => el.remove(), 260);
    }, durationMs);
  }
  window.showStudioToast = showStudioToast;

  function revokeActivePdfUrl() {
    if (_activePdfObjectUrl) {
      try { URL.revokeObjectURL(_activePdfObjectUrl); } catch (_) {}
      _activePdfObjectUrl = null;
    }
  }

  function safeDirSegment(name) {
    return String(name || "未分类").replace(/[<>:"\\|?*\x00-\x1f]/g, "_").trim() || "未分类";
  }

  async function ensureDirPermission(dirHandle, write = true) {
    if (!dirHandle) return false;
    const opts = { mode: write ? "readwrite" : "read" };
    try {
      if ((await dirHandle.queryPermission(opts)) === "granted") return true;
      if ((await dirHandle.requestPermission(opts)) === "granted") return true;
    } catch (_) {}
    return false;
  }

  async function getNestedSubdirHandle(rootHandle, colPath, paperId, create = true) {
    let cur = rootHandle;
    const segs = normalizeColPath(colPath || "未分类").split("/").filter(Boolean);
    for (const seg of segs) {
      cur = await cur.getDirectoryHandle(safeDirSegment(seg), { create });
    }
    if (paperId) {
      cur = await cur.getDirectoryHandle(safeDirSegment(paperId), { create });
    }
    return cur;
  }

  async function writeFileToHandle(dirHandle, filename, content) {
    const fh = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(content);
    await writable.close();
  }

  /* ====================== Storage Manager (`window.scilitStorage`) ====================== */
  const storageMgr = {
    async init() {
      try {
        const rec = await idbGet("fs_handles", "local_library_dir");
        _cachedDirHandle = rec?.handle || null;
      } catch (_) {
        _cachedDirHandle = null;
      }
      window.updateStorageBadgeUI();
    },

    getDirHandle() {
      return _cachedDirHandle;
    },

    async pickLocalDirectory() {
      if (!window.showDirectoryPicker) {
        alert("当前浏览器不支持直接挂载本地磁盘目录（建议使用桌面版 Chrome 或 Edge 浏览器以指定本地磁盘文件夹路径）。");
        return null;
      }
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      _cachedDirHandle = handle;
      await idbPut("fs_handles", { key: "local_library_dir", handle, name: handle.name });
      window.updateStorageBadgeUI();
      return handle;
    },

    async savePdfBlob(paperId, fileOrBlob, paperRecord = null) {
      if (!paperId || !fileOrBlob) return;
      await idbPut("pdf_blobs", {
        paper_id: paperId,
        blob: fileOrBlob,
        filename: fileOrBlob.name || "source.pdf",
        updated_at: new Date().toISOString(),
      });
      if (!isServerSessionActive() && _cachedDirHandle) {
        const rec = paperRecord || (await idbGet("papers", paperId)) || state.catalog.find(x => x.id === paperId);
        if (rec) await this.mirrorPaperToLocalDisk(rec, fileOrBlob);
      }
    },

    async getLocalPdfBlob(paperId, paperRecord = null) {
      try {
        const rec = await idbGet("pdf_blobs", paperId);
        if (rec?.blob) return rec.blob;
      } catch (_) {}

      // Fallback: check user-specified local disk directory if permission is active
      if (_cachedDirHandle) {
        try {
          if (await ensureDirPermission(_cachedDirHandle, false)) {
            const p = paperRecord || state.catalog.find(x => x.id === paperId);
            const pDir = await getNestedSubdirHandle(_cachedDirHandle, p?.collection || "未分类", paperId, false);
            const fh = await pDir.getFileHandle("source.pdf", { create: false });
            return await fh.getFile();
          }
        } catch (_) {}
      }
      return null;
    },

    async mirrorPaperToLocalDisk(paperRecord, explicitPdfBlob = null) {
      if (!_cachedDirHandle || !paperRecord?.id) return false;
      try {
        const ok = await ensureDirPermission(_cachedDirHandle, true);
        if (!ok) return false;
        const pDir = await getNestedSubdirHandle(_cachedDirHandle, paperRecord.collection || "未分类", paperRecord.id, true);
        await writeFileToHandle(pDir, "paper.json", JSON.stringify(paperRecord, null, 2));

        const annRec = await idbGet("annotations", paperRecord.id);
        if (annRec?.annotations) {
          await writeFileToHandle(pDir, "annotations.json", JSON.stringify(annRec.annotations, null, 2));
        }
        const chatRec = await idbGet("chats", paperRecord.id);
        if (chatRec?.chat_history) {
          await writeFileToHandle(pDir, "chat_history.json", JSON.stringify(chatRec.chat_history, null, 2));
        }

        const pdfBlob = explicitPdfBlob || (await idbGet("pdf_blobs", paperRecord.id))?.blob;
        if (pdfBlob) {
          await writeFileToHandle(pDir, "source.pdf", pdfBlob);
        }
        return true;
      } catch (_) {
        return false;
      }
    },

    async flushAllToLocalDisk() {
      if (!_cachedDirHandle) throw new Error("请先选择本地存放文件夹");
      const ok = await ensureDirPermission(_cachedDirHandle, true);
      if (!ok) throw new Error("未获得该本地文件夹的写入权限");
      const allPapers = await idbGetAll("papers");
      let count = 0;
      for (const p of allPapers) {
        if (await this.mirrorPaperToLocalDisk(p)) count++;
      }
      await writeFileToHandle(_cachedDirHandle, "collections.json", JSON.stringify(state.customCollections, null, 2));
      return count;
    },

    async loadAllFromLocalDisk() {
      if (!_cachedDirHandle) throw new Error("请先选择本地存放文件夹");
      const ok = await ensureDirPermission(_cachedDirHandle, false);
      if (!ok) throw new Error("未获得该本地文件夹的读取权限");

      let imported = 0;
      async function scanDir(dirHandle, relPrefix = "") {
        let hasPaperJson = false;
        try {
          const pjHandle = await dirHandle.getFileHandle("paper.json", { create: false });
          const pjFile = await pjHandle.getFile();
          const pdata = JSON.parse(await pjFile.text());
          if (pdata && pdata.id) {
            hasPaperJson = true;
            await idbPut("papers", pdata);
            if (pdata.collection) ensureCollectionPathExists(pdata.collection, false);

            try {
              const af = await (await dirHandle.getFileHandle("annotations.json", { create: false })).getFile();
              await idbPut("annotations", { paper_id: pdata.id, annotations: JSON.parse(await af.text()) });
            } catch (_) {}
            try {
              const cf = await (await dirHandle.getFileHandle("chat_history.json", { create: false })).getFile();
              await idbPut("chats", { paper_id: pdata.id, chat_history: JSON.parse(await cf.text()) });
            } catch (_) {}
            try {
              const sf = await (await dirHandle.getFileHandle("source.pdf", { create: false })).getFile();
              await idbPut("pdf_blobs", { paper_id: pdata.id, blob: sf, filename: "source.pdf" });
            } catch (_) {}
            imported++;
          }
        } catch (_) {}

        if (hasPaperJson) return;
        for await (const [entryName, entryHandle] of dirHandle.entries()) {
          if (entryHandle.kind === "directory" && !entryName.startsWith(".")) {
            await scanDir(entryHandle, relPrefix ? `${relPrefix}/${entryName}` : entryName);
          }
        }
      }

      try {
        const colFile = await (await _cachedDirHandle.getFileHandle("collections.json", { create: false })).getFile();
        const cols = JSON.parse(await colFile.text());
        if (Array.isArray(cols)) {
          for (const c of cols) ensureCollectionPathExists(c, false);
        }
      } catch (_) {}

      await scanDir(_cachedDirHandle, "");
      normalizeAndSaveCollections(true);
      await loadLibraryCatalog();
      return imported;
    }
  };

  window.scilitStorage = storageMgr;

  window.updateStorageBadgeUI = function () {
    const el = document.getElementById("storage-mode-label");
    if (!el) return;
    if (isServerSessionActive()) {
      el.textContent = "☁️ 云端存储 (Host)";
    } else if (_cachedDirHandle) {
      el.textContent = `📂 本地: ${_cachedDirHandle.name}`;
    } else {
      el.textContent = "💻 本地存储（点击设路径）";
    }
  };

  /* ====================== Reader 3rd Mode: Original PDF Viewer (`📄 原始 PDF`) ====================== */
  window.renderOriginalPdfInReader = async function (paper) {
    const container = document.getElementById("reader-pdf-view");
    if (!container || !paper) return;
    revokeActivePdfUrl();
    container.innerHTML = `<div style="padding:36px;text-align:center;color:var(--text-muted);">⏳ 正在加载原始 PDF 文档...</div>`;

    let pdfUrl = "";
    let downloadName = `${(paper.title_en || paper.id).replace(/[^\w\u4e00-\u9fa5\-]+/g, "_").slice(0, 60)}.pdf`;

    // 1. Check local IndexedDB / user-specified local directory first
    const localBlob = await storageMgr.getLocalPdfBlob(paper.id, paper);
    if (localBlob) {
      _activePdfObjectUrl = URL.createObjectURL(localBlob);
      pdfUrl = _activePdfObjectUrl;
    } else if (isServerSessionActive()) {
      // 2. Check Host Cloud/Server `source.pdf`
      try {
        const r = await apiFetch(`/api/library/${encodeURIComponent(paper.id)}/recheck-sources`);
        if (r.ok) {
          const d = await r.json();
          if (d.has_pdf) {
            const rawPath = `/api/library/${encodeURIComponent(paper.id)}/pdf`;
            pdfUrl = window.scilitAuth
              ? window.scilitAuth.apiUrl(rawPath + (window.scilitAuth.token ? `?token=${encodeURIComponent(window.scilitAuth.token)}` : ""))
              : rawPath;
          }
        }
      } catch (_) {}
    }

    if (pdfUrl) {
      container.innerHTML = `
        <div class="pdf-viewer-bar">
          <span>📄 <strong>原始 PDF 视图</strong> · ${escapeHtml((paper.title_en || paper.title_zh || "").slice(0, 68))}</span>
          <div style="display:flex;gap:8px;align-items:center;">
            <a href="${pdfUrl}" target="_blank" rel="noopener" class="btn btn-outline btn-xs">↗ 新标签页全屏打开</a>
            <a href="${pdfUrl}" download="${escapeHtml(downloadName)}" class="btn btn-outline btn-xs">📥 下载 PDF</a>
            <button id="btn-pdf-view-replace" class="btn btn-ghost btn-xs">🔄 更换原 PDF</button>
            <input type="file" id="pdf-view-replace-input" accept=".pdf" class="hidden" />
          </div>
        </div>
        <iframe class="reader-pdf-iframe" src="${pdfUrl}#view=FitH" title="Original PDF Viewer"></iframe>
      `;
      container.querySelector("#btn-pdf-view-replace")?.addEventListener("click", () => {
        container.querySelector("#pdf-view-replace-input")?.click();
      });
      container.querySelector("#pdf-view-replace-input")?.addEventListener("change", async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        await attachPdfFileToCurrentPaper(paper, f);
      });
    } else {
      // Automatically detect & try fetching missing PDF once when user opens Original PDF mode!
      let autoResult = null;
      if (!_autoTriedReaderPdf.has(paper.id)) {
        _autoTriedReaderPdf.add(paper.id);
        container.innerHTML = `
          <div class="reader-blank-canvas">
            <div class="blank-canvas-inner">
              <div style="font-size:2.2rem;margin-bottom:8px;">🔍</div>
              <h3 style="margin:0 0 8px;">检测到该文献尚未保存原始 PDF，正在自动联网获取...</h3>
              <p class="text-muted" style="margin:0;">
                正在依次检索 Unpaywall / OpenAlex / Europe PMC / Semantic Scholar / 预印本库开放全文，请稍候...
              </p>
            </div>
          </div>
        `;
        autoResult = await window.autoEnsurePaperPdf(paper.id, { interactive: false, toast: false });
        if (autoResult && autoResult.ok) {
          return window.renderOriginalPdfInReader(paper);
        }
      }

      const doiUrl = paper.doi ? (paper.doi.startsWith("http") ? paper.doi : `https://doi.org/${paper.doi}`) : "";
      const cands = (autoResult && Array.isArray(autoResult.candidates) ? autoResult.candidates : []).slice(0, 4);
      const candHtml = cands.length
        ? `<div class="pdf-cand-list">${cands.map(c => `<a href="${escapeHtml(c.url)}" target="_blank" rel="noopener" class="btn btn-outline btn-xs">🔗 ${escapeHtml(c.source || "候选链接")} ↗</a>`).join("")}</div>`
        : "";
      const reasonLine = autoResult?.reason
        ? `<p style="margin:0 0 12px;color:#b45309;font-size:0.84rem;">ℹ️ 自动检索结果：${escapeHtml(autoResult.reason)}</p>`
        : "";

      container.innerHTML = `
        <div class="reader-blank-canvas">
          <div class="blank-canvas-inner">
            <div style="font-size:2.2rem;margin-bottom:8px;">📄</div>
            <h3 style="margin:0 0 8px;">该条目尚未挂载原始 PDF 文件</h3>
            ${reasonLine}
            <p class="text-muted" style="margin:0 0 16px;">
              可尝试再次自动联网检索，或手动选择本地原论文 PDF 挂载（${isServerSessionActive() ? "将自动同步至您的私有云端库" : "将自动保存在您的本地路径中"}）：
            </p>
            <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
              <button id="btn-pdf-empty-autofetch" class="btn btn-primary">🌐 自动检索获取 PDF</button>
              <input type="file" id="pdf-empty-attach-input" accept=".pdf" class="hidden" />
              <button id="btn-pdf-empty-attach" class="btn btn-outline">📂 手动选择并挂载 PDF</button>
              ${doiUrl ? `<a href="${escapeHtml(doiUrl)}" target="_blank" rel="noopener" class="btn btn-outline">🔗 前往原刊 DOI 页面 ↗</a>` : ""}
            </div>
            ${candHtml}
          </div>
        </div>
      `;
      container.querySelector("#btn-pdf-empty-autofetch")?.addEventListener("click", async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "⏳ 正在检索下载...";
        const r = await window.autoEnsurePaperPdf(paper.id, { interactive: true, force: true, toast: true });
        if (r && r.ok) {
          await window.renderOriginalPdfInReader(paper);
        } else {
          btn.disabled = false;
          btn.textContent = "🌐 重试自动获取 PDF";
        }
      });
      container.querySelector("#btn-pdf-empty-attach")?.addEventListener("click", () => {
        container.querySelector("#pdf-empty-attach-input")?.click();
      });
      container.querySelector("#pdf-empty-attach-input")?.addEventListener("change", async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        await attachPdfFileToCurrentPaper(paper, f);
      });
    }
  };

  async function attachPdfFileToCurrentPaper(paper, file) {
    if (isServerSessionActive()) {
      const fd = new FormData();
      fd.append("pdf_file", file);
      const r = await apiFetch(`/api/library/${encodeURIComponent(paper.id)}/attach-pdf`, { method: "POST", body: fd });
      if (!r.ok) {
        alert("挂载 PDF 失败：" + (await r.text()));
        return;
      }
    }
    await storageMgr.savePdfBlob(paper.id, file, paper);
    const catItem = state.catalog.find(x => x.id === paper.id);
    if (catItem) catItem.has_pdf = true;
    paper.has_pdf = true;
    window.updateAutoFetchPdfToolbarBtn?.();
    if (typeof renderLibraryTable === "function") renderLibraryTable();
    if (state.selectedPaperId === paper.id && typeof renderInspector === "function") renderInspector(paper.id);
    await window.renderOriginalPdfInReader(paper);
  }

  /* ====================== Batch Nested Folder Import (All Users!) ====================== */
  window.hasDroppedDirectory = function (dataTransfer) {
    if (!dataTransfer?.items) return false;
    for (const item of Array.from(dataTransfer.items)) {
      if (item.webkitGetAsEntry) {
        const entry = item.webkitGetAsEntry();
        if (entry && entry.isDirectory) return true;
      }
    }
    return false;
  };

  async function readEntryRecursively(entry, parentRelPath = "") {
    const out = [];
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, relDir: parentRelPath });
    } else if (entry.isDirectory) {
      const nextRel = parentRelPath ? `${parentRelPath}/${entry.name}` : entry.name;
      const reader = entry.createReader();
      let batch = [];
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const child of batch) {
          const sub = await readEntryRecursively(child, nextRel);
          out.push(...sub);
        }
      } while (batch.length > 0);
    }
    return out;
  }

  window.importDroppedFoldersBatch = async function (dataTransfer) {
    const entries = Array.from(dataTransfer.items || [])
      .map(it => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean);
    const collected = [];
    for (const ent of entries) {
      const items = await readEntryRecursively(ent, "");
      collected.push(...items);
    }
    await executeBatchFolderImport(collected);
  };

  async function handleWebkitDirectoryInputFiles(fileList) {
    const collected = [];
    for (const file of Array.from(fileList || [])) {
      const rel = String(file.webkitRelativePath || file.name).replace(/\\/g, "/");
      const parts = rel.split("/").filter(Boolean);
      parts.pop(); // remove filename -> remaining segments are exact nested folders!
      collected.push({ file, relDir: parts.join("/") });
    }
    await executeBatchFolderImport(collected);
  }

  async function executeBatchFolderImport(fileItems) {
    const pdfItems = fileItems.filter(it => /\.pdf$/i.test(it.file.name) && !it.file.name.startsWith("._"));
    if (pdfItems.length === 0) {
      alert("所选文件夹（含子文件夹）中未检测到任何 PDF 文献文件。");
      return;
    }

    // Group companion supplementary PDFs (`*_supp.pdf`, `*supplementary*.pdf`) in the same subfolder if matching a main PDF
    const byFolder = new Map();
    for (const it of pdfItems) {
      const dir = normalizeColPath(it.relDir) || "批量导入文献";
      if (!byFolder.has(dir)) byFolder.set(dir, []);
      byFolder.get(dir).push(it.file);
    }

    const tasks = [];
    for (const [colPath, files] of byFolder.entries()) {
      ensureCollectionPathExists(colPath, false);
      const suppFiles = [];
      const mainFiles = [];
      if (files.length > 1) {
        for (const f of files) {
          if (/(?:^|[_\-\s])(supp|supplementary|extended_data|si)(?:[_\-\s\d\.]|$)/i.test(f.name)) {
            suppFiles.push(f);
          } else {
            mainFiles.push(f);
          }
        }
      }
      if (mainFiles.length === 0) {
        // Every PDF in this subfolder looks standalone
        for (const f of files) tasks.push({ colPath, mainFile: f, suppFiles: [] });
      } else if (mainFiles.length === 1 && suppFiles.length > 0) {
        tasks.push({ colPath, mainFile: mainFiles[0], suppFiles });
      } else {
        for (const f of mainFiles) tasks.push({ colPath, mainFile: f, suppFiles: [] });
        for (const sf of suppFiles) tasks.push({ colPath, mainFile: sf, suppFiles: [] });
      }
    }
    normalizeAndSaveCollections(true);
    renderCollectionsAndTags();

    // Open live progress modal
    document.getElementById("upload-stage-form").classList.add("hidden");
    document.getElementById("upload-progress-view").classList.remove("hidden");
    document.getElementById("modal-upload").classList.remove("hidden");

    const stepTitle = document.getElementById("trans-step-title");
    const stepPct = document.getElementById("trans-step-pct");
    const fill = document.getElementById("trans-progress-fill");
    const logBox = document.getElementById("trans-log-stream");
    logBox.textContent = `▶ 扫描完成：共发现 ${tasks.length} 篇文献（跨越 ${byFolder.size} 个层级目录），开始自动保留嵌套结构批量入库...\n`;

    state.abortCtrl = new AbortController();
    const signal = state.abortCtrl.signal;
    let successCount = 0;

    try {
      for (let i = 0; i < tasks.length; i++) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        const { colPath, mainFile, suppFiles } = tasks[i];
        const pct = Math.round(((i + 0.2) / tasks.length) * 100);
        stepPct.textContent = `${pct}%`;
        fill.style.width = `${Math.max(4, pct)}%`;
        stepTitle.textContent = `正在批量导入 (${i + 1}/${tasks.length})：[${colPath}] ${mainFile.name}`;
        logBox.textContent += `\n[${i + 1}/${tasks.length}] 📁 ${colPath} / ${mainFile.name} ...\n`;
        logBox.scrollTop = logBox.scrollHeight;

        let paperId = `paper-${Date.now().toString(36)}-${i}`;
        let parsed = null;

        try {
          if (isServerSessionActive()) {
            const fd = new FormData();
            fd.append("main_pdf", mainFile);
            for (const sf of suppFiles) fd.append("supp_pdfs", sf);
            const r = await apiFetch("/api/upload-and-parse", { method: "POST", body: fd, signal });
            if (!r.ok) throw new Error(await r.text());
            const resJson = await r.json();
            paperId = resJson.paper_id;
            parsed = resJson.parsed;
          } else {
            parsed = await window.parsePaperPdfInBrowser({ mainFile, suppFiles });
          }

          // Quick metadata enrichment via Crossref / OpenAlex
          try {
            const lookupKey = parsed.metadata?.doi || parsed.metadata?.title;
            if (lookupKey && lookupKey.length > 6) {
              const cands = await window.searchScholarlyMetadata(lookupKey);
              if (cands && cands.length > 0) {
                const hit = cands[0];
                if (parsed.metadata.doi || hit.title_en.toLowerCase().slice(0, 20) === (parsed.metadata.title || "").toLowerCase().slice(0, 20)) {
                  parsed.metadata.title = hit.title_en || parsed.metadata.title;
                  parsed.metadata.authors = hit.authors || parsed.metadata.authors;
                  parsed.metadata.journal = hit.journal || parsed.metadata.journal;
                  parsed.metadata.year = hit.year || parsed.metadata.year;
                  parsed.metadata.doi = hit.doi || parsed.metadata.doi;
                  parsed.metadata.auto_tags = hit.tags || [];
                }
              }
            }
          } catch (_) {}

          const htmlEn = window.buildEnglishOriginalHtml(parsed);
          const plainEn = htmlEn.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          const mergedTags = Array.from(new Set([...(parsed.metadata.auto_tags || [])]));
          if (parsed.metadata.journal && !mergedTags.includes(parsed.metadata.journal)) {
            mergedTags.unshift(parsed.metadata.journal);
          }

          const paperRecord = {
            id: paperId,
            title_zh: "",
            title_en: parsed.metadata.title || mainFile.name.replace(/\.pdf$/i, ""),
            authors: parsed.metadata.authors || "",
            journal: parsed.metadata.journal || "",
            year: parsed.metadata.year || "",
            doi: parsed.metadata.doi || "",
            collection: colPath,
            tags: mergedTags,
            starred: false,
            status: "untranslated",
            added_at: new Date().toISOString(),
            fig_count: (parsed.main_figures || []).length,
            supp_count: (parsed.supp_figures || []).length,
            movie_count: 0,
            summary_preview: plainEn.slice(0, 360) + "...",
            rendered_html: "",
            rendered_html_zh: "",
            rendered_html_en: htmlEn,
            graphical_abstract: parsed.graphical_abstract || null,
            supp_movies: [],
            raw_chunks: parsed.chunks || [],
            raw_main_figures: parsed.main_figures || [],
            raw_supp_figures: parsed.supp_figures || [],
            ai_context: plainEn.slice(0, 30000),
          };

          await saveFullPaperRecord(paperRecord);
          await storageMgr.savePdfBlob(paperId, mainFile, paperRecord);
          successCount++;
          logBox.textContent += `  ✓ 入库成功：${paperRecord.title_en.slice(0, 72)}\n`;
          logBox.scrollTop = logBox.scrollHeight;
        } catch (itemErr) {
          if (itemErr.name === "AbortError") throw itemErr;
          logBox.textContent += `  ⚠ 跳过 (${mainFile.name})：${itemErr.message}\n`;
        }
      }

      stepPct.textContent = "100%";
      fill.style.width = "100%";
      stepTitle.textContent = `✅ 批量文件夹导入完成！成功入库 ${successCount} / ${tasks.length} 篇文献`;
      await loadLibraryCatalog();
      setTimeout(() => {
        document.getElementById("modal-upload").classList.add("hidden");
      }, 900);
    } catch (err) {
      if (err.name === "AbortError") {
        stepTitle.textContent = `⏹ 已中止批量导入（已成功保存前 ${successCount} 篇）`;
        await loadLibraryCatalog();
      } else {
        alert("批量导入出错：" + err.message);
      }
    }
  }

  /* ====================== Storage Modal UI & Event Bindings ====================== */
  async function openStorageModal() {
    const modal = document.getElementById("modal-storage");
    if (!modal) return;
    modal.classList.remove("hidden");
    const isHostMode = isServerSessionActive();
    document.getElementById("storage-host-cloud-panel")?.classList.toggle("hidden", !isHostMode);
    document.getElementById("storage-nonhost-local-panel")?.classList.toggle("hidden", isHostMode);

    if (isHostMode) {
      const box = document.getElementById("storage-cloud-status-box");
      box.innerHTML = "⏳ 正在查询云端私有仓库状态...";
      try {
        const r = await apiFetch("/api/cloud/status");
        const st = await r.json();
        box.innerHTML = `
          <div>🔒 云端私有仓库：<strong>${st.repo_url ? `<a href="${escapeHtml(st.repo_url)}" target="_blank" rel="noopener">${escapeHtml(st.repo_url)} ↗</a>` : "待首次同步自动创建 (scilit-cloud-vault)"}</strong></div>
          <div>🕒 最近云端同步：<strong>${escapeHtml(st.last_synced_at || "尚未同步（点击下方按钮立即初始化同步）")}</strong></div>
          ${st.last_error ? `<div style="color:#dc2626;margin-top:4px;">⚠️ 提示：${escapeHtml(st.last_error)}</div>` : ""}
        `;
      } catch (e) {
        box.textContent = "无法获取云端状态：" + e.message;
      }
    } else {
      const dirNameEl = document.getElementById("storage-local-dir-name");
      const flushBtn = document.getElementById("btn-flush-to-local-dir");
      const reloadBtn = document.getElementById("btn-reload-from-local-dir");
      if (_cachedDirHandle) {
        dirNameEl.textContent = `📂 ${_cachedDirHandle.name}（已绑定本地磁盘文件夹）`;
        flushBtn.disabled = false;
        reloadBtn.disabled = false;
      } else {
        dirNameEl.textContent = "未指定磁盘目录（默认保存在当前浏览器本地库）";
        flushBtn.disabled = true;
        reloadBtn.disabled = true;
      }
      document.getElementById("storage-local-msg").textContent = "";
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    storageMgr.init();

    const triggerFolderPicker = () => {
      const inp = document.getElementById("folder-batch-input");
      if (inp) {
        inp.value = "";
        inp.click();
      }
    };

    document.getElementById("btn-open-folder-import")?.addEventListener("click", triggerFolderPicker);
    document.getElementById("btn-quick-folder-import")?.addEventListener("click", e => {
      e.stopPropagation();
      triggerFolderPicker();
    });
    document.getElementById("trigger-folder-select")?.addEventListener("click", e => {
      e.stopPropagation();
      triggerFolderPicker();
    });
    document.getElementById("folder-batch-input")?.addEventListener("change", async e => {
      if (e.target.files && e.target.files.length > 0) {
        await handleWebkitDirectoryInputFiles(e.target.files);
      }
    });

    document.getElementById("btn-open-storage-modal")?.addEventListener("click", openStorageModal);

    document.getElementById("btn-storage-sync-cloud")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = "⏳ 正在同步至私有云端...";
      try {
        const r = await apiFetch("/api/cloud/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pull_first: true }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.detail || "云端同步失败");
        await loadLibraryCatalog();
        await openStorageModal();
      } catch (err) {
        alert("云端同步提示：" + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

    document.getElementById("btn-pick-local-storage-dir")?.addEventListener("click", async () => {
      const msgEl = document.getElementById("storage-local-msg");
      try {
        const h = await storageMgr.pickLocalDirectory();
        if (!h) return;
        await openStorageModal();
        msgEl.style.color = "#059669";
        msgEl.textContent = `✅ 已指定本地存放文件夹「${h.name}」！后续入库文献与原 PDF 将自动按分类层级写入该目录。`;
      } catch (err) {
        if (err.name !== "AbortError") {
          msgEl.style.color = "#dc2626";
          msgEl.textContent = "❌ 选择目录失败：" + err.message;
        }
      }
    });

    document.getElementById("btn-flush-to-local-dir")?.addEventListener("click", async () => {
      const msgEl = document.getElementById("storage-local-msg");
      msgEl.style.color = "var(--text-muted)";
      msgEl.textContent = "⏳ 正在将文献、批注与原始 PDF 写入您指定的本地目录...";
      try {
        const n = await storageMgr.flushAllToLocalDisk();
        msgEl.style.color = "#059669";
        msgEl.textContent = `✅ 已成功将 ${n} 篇文献及嵌套文件夹同步写入本地目录「${_cachedDirHandle.name}」！`;
      } catch (err) {
        msgEl.style.color = "#dc2626";
        msgEl.textContent = "❌ 写入失败：" + err.message;
      }
    });

    document.getElementById("btn-reload-from-local-dir")?.addEventListener("click", async () => {
      const msgEl = document.getElementById("storage-local-msg");
      msgEl.style.color = "var(--text-muted)";
      msgEl.textContent = "⏳ 正在扫描本地目录并恢复文献库...";
      try {
        const n = await storageMgr.loadAllFromLocalDisk();
        msgEl.style.color = "#059669";
        msgEl.textContent = `✅ 已从本地目录恢复 ${n} 篇文献！`;
      } catch (err) {
        msgEl.style.color = "#dc2626";
        msgEl.textContent = "❌ 读取失败：" + err.message;
      }
    });

    /* ====================== Auto-PDF Toolbar & Inspector Buttons ====================== */
    document.getElementById("btn-toolbar-autofetch-pdfs")?.addEventListener("click", async () => {
      if (_batchAutoFetchRunning) return;
      const missing = (state.catalog || []).filter(p => !p.has_pdf);
      if (missing.length === 0) {
        showStudioToast("✅ 当前文献库中的所有论文均已保存原始 PDF！", "success");
        return;
      }
      _batchAutoFetchRunning = true;
      const btn = document.getElementById("btn-toolbar-autofetch-pdfs");
      if (btn) btn.disabled = true;
      let okCount = 0;
      let failCount = 0;
      try {
        for (let i = 0; i < missing.length; i++) {
          const item = missing[i];
          if (btn) btn.textContent = `⏳ 自动补全 PDF (${i + 1}/${missing.length})...`;
          const res = await window.autoEnsurePaperPdf(item.id, { interactive: false, toast: false });
          if (res && res.ok) okCount++;
          else failCount++;
        }
        await loadLibraryCatalog();
        if (okCount > 0 && failCount === 0) {
          showStudioToast(`✅ 已成功自动补全全部 ${okCount} 篇缺失 PDF！`, "success", 5200);
        } else if (okCount > 0) {
          showStudioToast(`✅ 已补全 ${okCount} 篇 PDF；另有 ${failCount} 篇为闭源/付费文献，可点击条目手动挂载。`, "info", 6000);
        } else {
          showStudioToast(`⚠️ 扫描了 ${missing.length} 篇缺失 PDF 的文献，均未找到可直接下载的开放获取全文（可能为付费期刊）。`, "warn", 6000);
        }
      } finally {
        _batchAutoFetchRunning = false;
        if (btn) btn.disabled = false;
        window.updateAutoFetchPdfToolbarBtn();
      }
    });

    document.getElementById("insp-btn-autofetch-pdf")?.addEventListener("click", async () => {
      if (!state.selectedPaperId) return;
      const p = state.catalog.find(x => x.id === state.selectedPaperId);
      const btn = document.getElementById("insp-btn-autofetch-pdf");
      const orig = btn ? btn.textContent : "";
      if (btn) {
        btn.disabled = true;
        btn.textContent = "⏳ 检索中...";
      }
      try {
        await window.autoEnsurePaperPdf(state.selectedPaperId, {
          interactive: true,
          force: Boolean(p?.has_pdf),
          toast: true
        });
      } finally {
        if (btn) {
          btn.disabled = false;
          const updated = state.catalog.find(x => x.id === state.selectedPaperId);
          btn.textContent = updated?.has_pdf ? "✅ 已存 PDF (重抓)" : (orig || "🌐 自动获取 PDF");
        }
      }
    });

    /* ====================== On-Demand Antigravity Port & Bridge Handlers ====================== */
    document.getElementById("btn-toggle-agy-port-fields")?.addEventListener("click", () => {
      const fields = document.getElementById("agy-port-config-fields");
      fields?.classList.toggle("hidden");
    });

    const connectAgyPort = async () => {
      const btn = document.getElementById("btn-connect-agy-port");
      const msgEl = document.getElementById("agy-port-connect-msg");
      const urlVal = (document.getElementById("agy-server-url-input")?.value || "").trim();
      const pwdVal = document.getElementById("agy-host-pwd-input")?.value || "";
      const lsPortVal = (document.getElementById("agy-ls-port-input")?.value || "").trim();
      const lsTokenVal = (document.getElementById("agy-ls-token-input")?.value || "").trim();

      if (btn) {
        btn.disabled = true;
        btn.textContent = "⏳ 连接中...";
      }
      if (msgEl) {
        msgEl.style.color = "var(--text-muted)";
        msgEl.textContent = "正在检测端口并验证本机 Antigravity 连接...";
      }

      try {
        window.scilitAuth.setServerBase(urlVal);
        await window.scilitAI.probeEnvironment();

        if (!window.scilitAI.serverOnline) {
          if (msgEl) {
            msgEl.style.color = "#dc2626";
            msgEl.textContent = "❌ 无法连接到该服务端口/地址，请确认本机 SciLit Studio 已启动（默认 8765 端口）。";
          }
          if (typeof refreshAntigravityPortBoxUI === "function") refreshAntigravityPortBoxUI(true);
          return;
        }

        // If connected to server, ensure `host` session token is established
        if (!window.scilitAuth.isHost() || !window.scilitAuth.token) {
          if (!pwdVal) {
            document.getElementById("agy-host-pwd-wrap")?.classList.remove("hidden");
            document.getElementById("agy-host-pwd-input")?.focus();
            if (msgEl) {
              msgEl.style.color = "#b45309";
              msgEl.textContent = "🔑 已连通本机服务，请输入本机账号 (host) 密码以同步鉴权会话。";
            }
            return;
          }
          await window.scilitAuth.loginServer("host", pwdVal);
          const pwdInput = document.getElementById("agy-host-pwd-input");
          if (pwdInput) pwdInput.value = "";
          await window.scilitAI.probeEnvironment();
        }

        // If user provided manual Antigravity internal LS port or CSRF token, apply it on backend
        if (lsPortVal || lsTokenVal) {
          const cfgResp = await window.scilitAuth.apiFetch("/api/antigravity/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ls_address: lsPortVal, csrf_token: lsTokenVal }),
          });
          if (!cfgResp.ok) {
            const errData = await cfgResp.json().catch(() => ({}));
            throw new Error(errData.detail || `更新 Antigravity 端口失败 (${cfgResp.status})`);
          }
          await window.scilitAI.probeEnvironment();
        }

        if (typeof updateAIBadgeUI === "function") updateAIBadgeUI();
        if (typeof populateSettingsModal === "function") populateSettingsModal();
        if (typeof refreshAntigravityPortBoxUI === "function") refreshAntigravityPortBoxUI(!window.scilitAI.antigravityReady);
        window.updateStorageBadgeUI?.();

        if (window.scilitAI.antigravityReady) {
          window.scilitAI.saveSettings({
            provider: "antigravity",
            model: document.getElementById("setting-agy-model-select")?.value || "gemini-4-carbon-medium",
          });
          localStorage.removeItem("scilit_user_chose_external");
          if (typeof updateAIBadgeUI === "function") updateAIBadgeUI();
          if (typeof onAuthStateChanged === "function") await onAuthStateChanged();
          if (msgEl) {
            msgEl.style.color = "#059669";
            msgEl.textContent = "✅ 已成功连通本机 Antigravity！现在可直接免 Key 使用翻译与对话。";
          }
          showStudioToast("⚡ 已连通本机 Antigravity 服务！", "success");
        } else {
          if (msgEl) {
            msgEl.style.color = "#b45309";
            msgEl.textContent = "⚠️ 已连通本机服务与 host 账号，但未检测到运行中的 Antigravity 语言服务；请从 Antigravity 内启动服务，或在上方展开填写内部端口与令牌。";
          }
        }
      } catch (err) {
        if (msgEl) {
          msgEl.style.color = "#dc2626";
          msgEl.textContent = "❌ 连接失败：" + (err?.message || String(err));
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "🔌 连接并启用本机 Antigravity";
        }
      }
    };

    document.getElementById("btn-connect-agy-port")?.addEventListener("click", connectAgyPort);
    document.getElementById("agy-server-url-input")?.addEventListener("keydown", e => {
      if (e.key === "Enter") connectAgyPort();
    });
    document.getElementById("agy-host-pwd-input")?.addEventListener("keydown", e => {
      if (e.key === "Enter") connectAgyPort();
    });
  });

  /* ====================== Auto-PDF Detection & Multi-Source Fetch Engine ====================== */
  window.updateAutoFetchPdfToolbarBtn = function () {
    const btn = document.getElementById("btn-toolbar-autofetch-pdfs");
    if (!btn) return;
    if (_batchAutoFetchRunning) return;
    const missing = (state.catalog || []).filter(p => !p.has_pdf).length;
    if (missing > 0) {
      btn.textContent = `📥 补全缺失 PDF (${missing})`;
      btn.classList.add("btn-pdf-missing-alert");
    } else {
      btn.textContent = "✅ PDF 全库齐备";
      btn.classList.remove("btn-pdf-missing-alert");
    }
  };

  async function discoverOaPdfCandidatesInBrowser(doi, title, directUrl = "") {
    const cleanDoi = String(doi || "").replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").trim();
    const candidates = [];
    const seen = new Set();
    const addCand = (source, url) => {
      const u = String(url || "").trim();
      if (!u || seen.has(u)) return;
      seen.add(u);
      candidates.push({ source, url: u });
    };

    if (directUrl) addCand("元数据直链", directUrl);

    if (cleanDoi) {
      // 1. Unpaywall (CORS-enabled public API)
      try {
        const r = await fetch(`https://api.unpaywall.org/v2/${encodeURIComponent(cleanDoi)}?email=scilit-studio@users.noreply.github.com`);
        if (r.ok) {
          const d = await r.json();
          if (d?.best_oa_location?.url_for_pdf) addCand("Unpaywall OA", d.best_oa_location.url_for_pdf);
          for (const loc of d?.oa_locations || []) {
            if (loc?.url_for_pdf) addCand(`Unpaywall (${loc.host_type || "OA"})`, loc.url_for_pdf);
          }
        }
      } catch (_) {}

      // 2. OpenAlex (CORS-enabled)
      try {
        const r = await fetch(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}`);
        if (r.ok) {
          const d = await r.json();
          if (d?.best_oa_location?.pdf_url) addCand("OpenAlex OA", d.best_oa_location.pdf_url);
          if (d?.open_access?.oa_url) addCand("OpenAlex", d.open_access.oa_url);
          for (const loc of d?.locations || []) {
            if (loc?.pdf_url) addCand("OpenAlex Location", loc.pdf_url);
          }
        }
      } catch (_) {}

      // 3. Semantic Scholar
      try {
        const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(cleanDoi)}?fields=openAccessPdf`);
        if (r.ok) {
          const d = await r.json();
          if (d?.openAccessPdf?.url) addCand("Semantic Scholar OA", d.openAccessPdf.url);
        }
      } catch (_) {}

      // 4. arXiv shortcut
      const arxivMatch = cleanDoi.match(/10\.48550\/arXiv\.([^\s]+)/i);
      if (arxivMatch) addCand("arXiv PDF", `https://arxiv.org/pdf/${arxivMatch[1]}.pdf`);
    } else if (title) {
      try {
        const r = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=3`);
        if (r.ok) {
          const d = await r.json();
          const first = d?.results?.[0];
          if (first?.best_oa_location?.pdf_url) addCand("OpenAlex 标题检索", first.best_oa_location.pdf_url);
          if (first?.open_access?.oa_url) addCand("OpenAlex OA", first.open_access.oa_url);
        }
      } catch (_) {}
    }

    return candidates;
  }

  async function tryFetchPdfBlobInBrowser(candidates) {
    for (const c of candidates) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 14000);
        const r = await fetch(c.url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) continue;
        const buf = await r.arrayBuffer();
        if (buf.byteLength < 8192) continue;
        const head = new TextDecoder("ascii").decode(new Uint8Array(buf.slice(0, 8)));
        if (head.includes("%PDF-")) {
          return {
            ok: true,
            blob: new Blob([buf], { type: "application/pdf" }),
            source_name: c.source,
            source_url: c.url,
          };
        }
      } catch (_) {}
    }
    return { ok: false };
  }

  window.autoEnsurePaperPdf = async function (paperId, opts = {}) {
    const { interactive = false, force = false, toast = false, directUrl = "" } = opts;
    if (!paperId) return { ok: false, reason: "缺少文献 ID" };
    if (_pdfFetchInFlight.has(paperId)) return { ok: false, reason: "正在获取中，请稍候" };

    _pdfFetchInFlight.add(paperId);
    try {
      const catItem = (state.catalog || []).find(x => x.id === paperId);
      const idbPaper = await idbGet("papers", paperId).catch(() => null);
      const paperMeta = { ...(catItem || {}), ...(idbPaper || {}) };
      const doi = (paperMeta.doi || "").trim();
      const title = (paperMeta.title_en || paperMeta.title_zh || "").trim();

      // 1. Detection: check whether PDF already exists locally or on server
      if (!force) {
        const existingLocal = await storageMgr.getLocalPdfBlob(paperId, paperMeta);
        if (existingLocal) {
          if (catItem) catItem.has_pdf = true;
          window.updateAutoFetchPdfToolbarBtn();
          return { ok: true, already_had_pdf: true, source_name: "本地已存在" };
        }
        if (isServerSessionActive() && paperMeta.has_pdf) {
          return { ok: true, already_had_pdf: true, source_name: "云端/服务已存在" };
        }
      }

      let finalRes = { ok: false, reason: "未找到可直接下载的公开 PDF", candidates: [] };

      // 2A. Server-backed authenticated session -> backend discovers, downloads, verifies & saves to user library
      if (isServerSessionActive()) {
        const resp = await apiFetch(`/api/library/${encodeURIComponent(paperId)}/auto-fetch-pdf`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force, doi, title, direct_url: directUrl }),
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.ok) {
          finalRes = data;
          if (catItem) {
            catItem.has_pdf = true;
            if (data.resolved_doi && !catItem.doi) catItem.doi = data.resolved_doi;
          }
          if (state.currentPaper?.id === paperId) {
            state.currentPaper.has_pdf = true;
          }
          await loadLibraryCatalog();
          if (state.selectedPaperId === paperId && typeof renderInspector === "function") renderInspector(paperId);
          if (state.currentPaper?.id === paperId && state.readerLang === "pdf") {
            await window.renderOriginalPdfInReader(state.currentPaper);
          }
        } else {
          finalRes = {
            ok: false,
            reason: data.reason || data.detail || "未找到可直接下载的公开 PDF",
            candidates: data.candidates || [],
            resolved_doi: data.resolved_doi || "",
          };
        }
      } else {
        // 2B. Non-Host Local Storage / Offline GitHub Pages mode
        let downloadedBlob = null;
        let sourceName = "";
        let sourceUrl = "";
        let candidates = [];

        // Try stateless CORS-free backend proxy first if a server happens to be reachable
        if (window.scilitAI?.serverOnline) {
          try {
            const resp = await fetch(window.scilitAuth.apiUrl("/api/pdf/resolve-and-fetch"), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ doi, title, direct_url: directUrl }),
            });
            if (resp.ok && (resp.headers.get("content-type") || "").includes("application/pdf")) {
              downloadedBlob = await resp.blob();
              sourceName = decodeURIComponent(resp.headers.get("X-PDF-Source") || "开放获取源");
              sourceUrl = resp.headers.get("X-PDF-Source-URL") || "";
            } else {
              const errJson = await resp.json().catch(() => ({}));
              candidates = errJson.candidates || [];
              finalRes.reason = errJson.reason || finalRes.reason;
            }
          } catch (_) {}
        }

        // Pure browser-side OA discovery fallback (works on static GitHub Pages with zero backend!)
        if (!downloadedBlob) {
          const browserCands = await discoverOaPdfCandidatesInBrowser(doi, title, directUrl);
          if (browserCands.length > 0) {
            candidates = browserCands;
            const fetched = await tryFetchPdfBlobInBrowser(browserCands);
            if (fetched.ok) {
              downloadedBlob = fetched.blob;
              sourceName = fetched.source_name;
              sourceUrl = fetched.source_url;
            } else {
              finalRes.reason = "已发现公开 PDF 链接，但受浏览器跨域 (CORS) 限制无法直接静默拉取；可点击下方链接下载后手动挂载。";
            }
          }
        }

        if (downloadedBlob) {
          await storageMgr.savePdfBlob(paperId, downloadedBlob, paperMeta);
          if (idbPaper) {
            idbPaper.has_pdf = true;
            await idbPut("papers", idbPaper);
          }
          if (catItem) catItem.has_pdf = true;
          if (state.currentPaper?.id === paperId) state.currentPaper.has_pdf = true;
          await loadLibraryCatalog();
          if (state.selectedPaperId === paperId && typeof renderInspector === "function") renderInspector(paperId);
          if (state.currentPaper?.id === paperId && state.readerLang === "pdf") {
            await window.renderOriginalPdfInReader(state.currentPaper);
          }
          finalRes = {
            ok: true,
            has_pdf: true,
            already_had_pdf: false,
            size_bytes: downloadedBlob.size,
            source_name: sourceName,
            source_url: sourceUrl,
          };
        } else {
          finalRes.candidates = candidates;
        }
      }

      if (finalRes.ok) {
        const kb = finalRes.size_bytes ? ` (${Math.round(finalRes.size_bytes / 1024)} KB)` : "";
        const src = finalRes.source_name ? ` · 来源：${finalRes.source_name}` : "";
        if (toast || interactive) {
          showStudioToast(`✅ 已自动获取并保存原始 PDF${kb}${src}`, "success", 4800);
        }
      } else {
        if (toast && !interactive) {
          showStudioToast(`ℹ️ 暂未自动获取到开放 PDF：${finalRes.reason}`, "warn", 4600);
        } else if (interactive) {
          const candLinks = (finalRes.candidates || []).slice(0, 3).map(c => `- ${c.source}: ${c.url}`).join("\n");
          const tip = candLinks
            ? `\n\n可手动打开以下候选链接下载后，点击「📎 手动挂载 PDF」：\n${candLinks}`
            : "\n\n该论文可能属于闭源订阅期刊，请通过校园网/图书馆下载后点击「📎 手动挂载 PDF」。";
          alert(`⚠️ 自动获取 PDF 未成功\n原因：${finalRes.reason}${tip}`);
        }
        // Re-render table so clicked missing chip recovers from "⏳ 获取中..."
        if (typeof renderLibraryTable === "function") renderLibraryTable();
      }

      window.updateAutoFetchPdfToolbarBtn();
      return finalRes;
    } finally {
      _pdfFetchInFlight.delete(paperId);
    }
  };
})();
