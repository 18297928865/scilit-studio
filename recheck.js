/**
 * SciLit Studio — Recheck Diagnostic & Visual Repair Engine (recheck.js)
 * Solves two core pain points:
 * 1. AI translation omissions, mid-sentence truncations, or residual untranslated English blocks
 * 2. Incomplete/clipped figure crops, broken images, or missed figures from the PDF
 */

(function () {
  const rcState = {
    textIssues: [],
    allSections: [],
    figItems: [],
    missingFigRefs: [],
    // Cropper state
    serverHasPdf: false,
    browserPdfDoc: null,
    pageCount: 0,
    currentPage: 1,
    cropRect: { x0: 0.04, y0: 0.05, x1: 0.96, y1: 0.88 }, // normalized [0..1]
    isDragging: false,
    dragStart: { x: 0, y: 0 }
  };

  const REPAIR_SECTION_PROMPT = `你是一位严谨的生命科学与交叉学科学术精译审校专家。
用户发现以下学术论文译文段落存在【漏译残留英文、句子半截截断、格式损坏或翻译不全】的问题。
请结合提供的原文（如有）或上下文，输出**完整修复后的逐字忠实中文译文**：
1. 若提供了英文原文（SOURCE_ENGLISH），请严格对照英文原文从头到尾逐句逐字完整精译，绝不遗漏任何一句话、数据、样本量（n）或统计值（p）！
2. 若仅有当前受损译文，请将其中的残留英文完整译为中文（专有名词/基因名除外），补全明显半截中断的句子或损坏的 Markdown 表格。
3. 专业词汇保持“中文（English term）”格式，完整保留 [[Figure X]] 等图表引用。
4. 直接输出修复后的干净 Markdown 正文（保留原有标题层级如 ## 或 ###），不要输出任何解释性寒暄。`;

  /* ====================== Utility: Strip temporary UI controls before saving ====================== */
  window.getCleanArticleHtmlForSave = function () {
    const article = document.getElementById("reader-article");
    if (!article) return "";
    const clone = article.cloneNode(true);
    // Remove inline recheck hover bars, figure pin wrappers/markers, and temporary user highlight marks
    clone.querySelectorAll(".inline-recheck-bar, .fig-recheck-bar, .fig-pin-marker").forEach(el => el.remove());
    clone.querySelectorAll(".fig-pin-stage").forEach(stage => {
      const img = stage.querySelector("img");
      if (img && stage.parentNode) stage.parentNode.insertBefore(img, stage);
      stage.remove();
    });
    clone.querySelectorAll("mark.user-hl").forEach(m => {
      const parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    });
    clone.querySelectorAll("[data-block-id]").forEach(el => el.removeAttribute("data-block-id"));
    return clone.innerHTML.trim();
  };

  window.persistRepairedArticle = async function () {
    if (!state.currentPaper) return;
    const cleanHtml = window.getCleanArticleHtmlForSave();
    if (state.readerLang === "en") {
      state.currentPaper.rendered_html_en = cleanHtml;
    } else {
      state.currentPaper.rendered_html = cleanHtml;
      state.currentPaper.rendered_html_zh = cleanHtml;
    }
    const plain = cleanHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    state.currentPaper.ai_context = plain.slice(0, 30000);
    state.currentPaper.summary_preview = plain.slice(0, 360) + "...";

    await idbPut("papers", state.currentPaper);
    if (window.scilitAI.serverOnline) {
      try {
        await (window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch)(`/api/library/${encodeURIComponent(state.currentPaper.id)}/save`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state.currentPaper)
        });
      } catch (_) {}
    }
    // Re-render reader cleanly with annotations preserved
    renderReaderArticle();
    renderReaderTOC();
    applyAllAnnotationsToDOM();
    window.injectInlineRecheckControls();
  };

  /* ====================== Inline Hover Quick-Fix Controls in Reader ====================== */
  window.injectInlineRecheckControls = function () {
    const article = document.getElementById("reader-article");
    if (!article || !state.currentPaper) return;

    // 1. Per-section quick re-translate button
    const sections = article.querySelectorAll("section, .card");
    sections.forEach((sec, idx) => {
      if (sec.id === "sec-supp-materials" || sec.id === "sec-supp-movies" || sec.id === "sec-supp-figs") return;
      if (sec.querySelector(":scope > .inline-recheck-bar")) return;
      sec.style.position = "relative";
      const bar = document.createElement("div");
      bar.className = "inline-recheck-bar";
      const btn = document.createElement("button");
      btn.className = "inline-rc-btn";
      btn.textContent = "🔄 Recheck 重译/修复本节";
      btn.title = "若本节存在漏译、截断或格式错乱，点击即可由 AI 重新完整精译修复";
      btn.addEventListener("click", async e => {
        e.stopPropagation();
        await repairSingleSectionElement(sec, idx, btn);
      });
      bar.appendChild(btn);
      sec.insertBefore(bar, sec.firstChild);
    });

    // 2. Per-figure quick re-crop / replace button inside every <figcaption>
    const figs = article.querySelectorAll("figure");
    figs.forEach((fig, idx) => {
      const figId = fig.id || `fig-auto-${idx + 1}`;
      if (!fig.id) fig.id = figId;
      let cap = fig.querySelector("figcaption");
      if (!cap) {
        cap = document.createElement("figcaption");
        fig.appendChild(cap);
      }
      if (cap.querySelector(".fig-recheck-bar")) return;

      const fbar = document.createElement("div");
      fbar.className = "fig-recheck-bar";
      fbar.innerHTML = `
        <button class="inline-rc-btn fig-fix-img-btn" title="从 PDF 重新框选完整插图或粘贴截图替换">✂️ 修复图片显示不全 / 重抓此图</button>
        <button class="inline-rc-btn fig-fix-cap-btn" title="AI 重新翻译或修复此图图注">📝 修复图注</button>
      `;
      fbar.querySelector(".fig-fix-img-btn").addEventListener("click", e => {
        e.stopPropagation();
        openRecheckModal("cropper", figId);
      });
      fbar.querySelector(".fig-fix-cap-btn").addEventListener("click", async e => {
        e.stopPropagation();
        await repairSingleFigureCaption(fig, e.currentTarget);
      });
      cap.appendChild(fbar);
    });
  };

  /* ====================== Diagnostics Engine ====================== */
  function analyzeSectionHealth(secEl, secIdx) {
    const id = secEl.id || `sec-${secIdx}`;
    const isSupp = /supp/i.test(id) || secEl.textContent.includes("Original Caption Preserved");
    if (isSupp) return null;

    // Clone without figures & inline buttons to inspect pure translated prose
    const clone = secEl.cloneNode(true);
    clone.querySelectorAll("figure, .paper-figure, .inline-recheck-bar, .fig-recheck-bar, table").forEach(x => x.remove());
    const text = clone.textContent.replace(/\s+/g, " ").trim();
    const heading = secEl.querySelector("h1, h2, h3")?.textContent?.trim() || `正文第 ${secIdx + 1} 节`;

    const reasons = [];
    // Match against raw_chunks if stored
    let rawChunk = null;
    const chunkMatch = id.match(/^trans-chunk-(\d+)$/);
    if (chunkMatch && state.currentPaper?.raw_chunks) {
      rawChunk = state.currentPaper.raw_chunks[ parseInt(chunkMatch[1], 10) ] || null;
    }

    if (rawChunk && rawChunk.text) {
      const ratio = text.length / Math.max(1, rawChunk.text.length);
      if (rawChunk.text.length > 300 && ratio < 0.23) {
        reasons.push(`译文字数偏少（仅为英文原段 ${(ratio * 100).toFixed(0)}%），疑似漏译或截断`);
      }
    }

    if (text.length > 0 && text.length < 45 && !/header/i.test(id)) {
      reasons.push("章节内容过短，疑似生成中断");
    }

    // Check residual long untranslated English sentences (>22 consecutive English words)
    const engMatch = text.match(/\b[A-Za-z]{3,}(?:\s+[A-Za-z0-9,.;:()'\-]+){22,}/);
    if (engMatch && !/header/i.test(id)) {
      reasons.push(`检测到未翻译的英文长句（"${engMatch[0].slice(0, 48)}..."）`);
    }

    // Check abrupt mid-sentence cutoff at the end of a paragraph
    const paras = Array.from(clone.querySelectorAll("p")).map(p => p.textContent.trim()).filter(p => p.length > 25);
    if (paras.length > 0) {
      const lastP = paras[paras.length - 1];
      if (!/[。！？.!?”"'\)\]）…:：]$/.test(lastP)) {
        reasons.push(`段落末尾疑似未完结（"...${lastP.slice(-22)}"）`);
      }
    }

    // Check AI error residue
    if (/AI 接口错误|API 错误|Error:|Request failed/i.test(text)) {
      reasons.push("包含 AI 报错提示信息，需重新翻译");
    }

    return {
      el: secEl,
      idx: secIdx,
      id,
      heading,
      charCount: text.length,
      preview: text.slice(0, 140) + (text.length > 140 ? "..." : ""),
      rawChunk,
      ok: reasons.length === 0,
      reasons
    };
  }

  function analyzeFiguresHealth() {
    const article = document.getElementById("reader-article");
    const figs = Array.from(article.querySelectorAll("figure"));
    const existingIds = new Set();
    const items = [];

    figs.forEach((fig, idx) => {
      const fid = fig.id || `fig-auto-${idx + 1}`;
      existingIds.add(fid.toLowerCase());
      const img = fig.querySelector("img");
      const capText = (fig.querySelector("figcaption")?.textContent || "").replace(/✂️.*$/, "").trim();
      const reasons = [];
      let w = 0, h = 0;

      if (!img || !img.getAttribute("src")) {
        reasons.push("缺少图片源（未抓取到图像）");
      } else if (img.complete && img.naturalWidth === 0) {
        reasons.push("图片加载失败或文件损坏");
      } else if (img.naturalWidth > 0) {
        w = img.naturalWidth;
        h = img.naturalHeight;
        const aspect = w / Math.max(1, h);
        if (h < 150) reasons.push(`图片高度过小 (${w}×${h}px)，极可能只截到了局部窄条`);
        else if (aspect > 4.6) reasons.push(`宽高比异常扁长 (${w}×${h}px)，疑似漏截上/下子图`);
        else if (w < 340) reasons.push(`分辨率偏低 (${w}×${h}px)，建议高清重抓`);
      }

      if (capText.length < 12 && fid !== "fig-ga") {
        reasons.push("图注缺失或过短");
      }

      items.push({
        id: fid,
        label: capText.split(/[\.\n。：:]/)[0]?.slice(0, 36) || fid,
        imgSrc: img ? img.getAttribute("src") : "",
        width: w,
        height: h,
        captionPreview: capText.slice(0, 120),
        ok: reasons.length === 0,
        reasons
      });
    });

    // Detect missing figures referenced in body text (e.g. "Figure 3" cited, but `#fig-3` missing!)
    const fullText = article.textContent || "";
    const missing = [];
    const seenMissing = new Set();
    const refRegex = /\b(?:Figure|Fig\.)\s*(S?\d+)\b/gi;
    let m;
    while ((m = refRegex.exec(fullText)) !== null) {
      const token = m[1].toUpperCase();
      const expectedId = token.startsWith("S") ? `fig-${token}` : `fig-${token}`;
      const altId = token.startsWith("S") ? `figs${token.slice(1)}` : `fig${token}`;
      const found = existingIds.has(expectedId.toLowerCase()) ||
        existingIds.has(altId.toLowerCase()) ||
        Array.from(existingIds).some(eid => eid.replace(/[^a-z0-9]/g, "") === expectedId.toLowerCase().replace(/[^a-z0-9]/g, ""));
      if (!found && !seenMissing.has(expectedId)) {
        seenMissing.add(expectedId);
        missing.push({
          id: expectedId,
          label: token.startsWith("S") ? `Figure ${token}` : `Figure ${token}`,
          reasons: [`正文中引用了 ${token.startsWith("S") ? "Figure " + token : "Figure " + token}，但页面中未找到该插图`]
        });
      }
    }

    return { items, missing };
  }

  /* ====================== Repair Actions ====================== */
  async function repairSingleSectionElement(secEl, secIdx, triggerBtn) {
    if (!window.scilitAI.isConfigured()) {
      alert("请先在右上角「⚙️ AI 设置」中配置可用的 AI 模型（或使用本机 Antigravity 直连）。");
      document.getElementById("btn-open-settings").click();
      return;
    }

    const origBtnTxt = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "⏳ 正在重译修复...";
    }

    try {
      // Preserve all <figure> elements currently inside this section!
      const preservedFigs = Array.from(secEl.querySelectorAll("figure")).map(f => {
        const c = f.cloneNode(true);
        c.querySelectorAll(".fig-recheck-bar, .fig-pin-marker").forEach(x => x.remove());
        c.querySelectorAll(".fig-pin-stage").forEach(st => {
          const im = st.querySelector("img");
          if (im && st.parentNode) st.parentNode.insertBefore(im, st);
          st.remove();
        });
        return c.outerHTML;
      });

      // Check if we have the original English chunk
      let rawChunk = null;
      const cm = (secEl.id || "").match(/^trans-chunk-(\d+)$/);
      if (cm && state.currentPaper?.raw_chunks) {
        rawChunk = state.currentPaper.raw_chunks[parseInt(cm[1], 10)] || null;
      }

      let repairedMd = "";
      if (rawChunk && rawChunk.text) {
        // Split into smaller ~2200-char sub-batches if large so LLM NEVER truncates!
        const paras = rawChunk.text.split(/\n{2,}/);
        const batches = [];
        let buf = [];
        let bLen = 0;
        for (const p of paras) {
          if (bLen + p.length > 2200 && buf.length > 0) {
            batches.push(buf.join("\n\n"));
            buf = [p];
            bLen = p.length;
          } else {
            buf.push(p);
            bLen += p.length;
          }
        }
        if (buf.length > 0) batches.push(buf.join("\n\n"));

        const partsOut = [];
        for (let b = 0; b < batches.length; b++) {
          if (triggerBtn && batches.length > 1) {
            triggerBtn.textContent = `⏳ 分段精译中 (${b + 1}/${batches.length})...`;
          }
          const partZh = await window.scilitAI.stream({
            systemPrompt: window.SCILIT_PROMPTS.TRANSLATION_SYSTEM,
            userPrompt: `请严格逐字逐句完整翻译以下英文段落（严禁省略任何句子或实验数据，保留 [[Figure X]] 引用）：\n\n${batches[b]}`
          });
          partsOut.push(partZh);
        }
        repairedMd = partsOut.join("\n\n");
      } else {
        // Repair existing text using AI context
        const clone = secEl.cloneNode(true);
        clone.querySelectorAll("figure, .inline-recheck-bar, .fig-recheck-bar").forEach(x => x.remove());
        const currentBrokenText = clone.textContent.trim();
        repairedMd = await window.scilitAI.stream({
          systemPrompt: REPAIR_SECTION_PROMPT,
          userPrompt: `论文标题：《${state.currentPaper.title_zh}》（${state.currentPaper.title_en}）\n\n【待修复的章节当前内容】：\n${currentBrokenText}`
        });
      }

      secEl.innerHTML = renderMarkdownWithFigRefs(repairedMd) + preservedFigs.join("\n");
      await window.persistRepairedArticle();
      if (triggerBtn) triggerBtn.textContent = "✅ 已修复！";
    } catch (err) {
      alert("章节重译修复失败：" + err.message);
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origBtnTxt;
      }
    }
  }

  async function repairSingleFigureCaption(figEl, btn) {
    if (!window.scilitAI.isConfigured()) {
      document.getElementById("btn-open-settings").click();
      return;
    }
    const cap = figEl.querySelector("figcaption");
    if (!cap) return;
    const origTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 修复图注中...";

    try {
      const isSupp = /^fig-s|^ed-fig/i.test(figEl.id || "");
      // Check if raw_main_figures has original English caption
      const rawFig = (state.currentPaper?.raw_main_figures || []).find(f => f.id === figEl.id);
      const cloneCap = cap.cloneNode(true);
      cloneCap.querySelectorAll(".fig-recheck-bar").forEach(x => x.remove());
      const sourceCap = rawFig?.caption_en || cloneCap.textContent.trim();

      if (isSupp) {
        alert("提示：按您的设定，Supplementary Figure 保持原版英文图注不翻译。如需手工编辑，可直接告诉我或重新抓图。");
      } else {
        const zhCap = await window.scilitAI.stream({
          systemPrompt: "请将以下学术论文主图图注（Figure Legend）完整、逐句逐字忠实翻译为中文（保留子图 (A)(B) 编号、比例尺、n 值与 p 值，专业术语后括注英文，直接输出 Markdown 图注文本，不要 JSON 包裹）：",
          userPrompt: sourceCap
        });
        cap.innerHTML = renderMarkdownWithFigRefs(zhCap);
        await window.persistRepairedArticle();
      }
    } catch (err) {
      alert("图注修复失败：" + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = origTxt;
    }
  }

  /* ====================== Recheck Modal Rendering & Visual Cropper ====================== */
  async function openRecheckModal(initialTab = "text", targetFigId = null) {
    if (!state.currentPaper) {
      if (state.selectedPaperId) {
        await openPaperInReader(state.selectedPaperId);
      } else {
        return;
      }
    }

    // Check if local server has source.pdf & parsed_raw.json
    rcState.serverHasPdf = false;
    if (window.scilitAI.serverOnline) {
      try {
        const r = await (window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch)(`/api/library/${encodeURIComponent(state.currentPaper.id)}/recheck-sources`);
        if (r.ok) {
          const d = await r.json();
          rcState.serverHasPdf = !!d.has_pdf;
          if (d.has_pdf) rcState.pageCount = d.page_count || 0;
          if (d.parsed_raw?.chunks && !state.currentPaper.raw_chunks) {
            state.currentPaper.raw_chunks = d.parsed_raw.chunks;
          }
          if (d.parsed_raw?.main_figures && !state.currentPaper.raw_main_figures) {
            state.currentPaper.raw_main_figures = d.parsed_raw.main_figures;
          }
        }
      } catch (_) {}
    }

    refreshRecheckAuditUI();
    populateCropperTargetSelect(targetFigId);

    if (rcState.serverHasPdf && rcState.pageCount > 0) {
      document.getElementById("cropper-pdf-status").textContent = `🟢 已挂载服务端原 PDF（共 ${rcState.pageCount} 页）`;
      await loadCropperPage(rcState.currentPage || 1);
    } else if (rcState.browserPdfDoc) {
      document.getElementById("cropper-pdf-status").textContent = `🟢 已加载本地 PDF（共 ${rcState.pageCount} 页）`;
      await loadCropperPage(rcState.currentPage || 1);
    } else {
      document.getElementById("cropper-pdf-status").textContent = "⚪ 未加载 PDF（可点击右侧选择原 PDF，或直接按 Ctrl+V 粘贴截图）";
    }

    switchRecheckTab(initialTab);
    document.getElementById("modal-recheck").classList.remove("hidden");
  }
  window.openRecheckModal = openRecheckModal;

  function refreshRecheckAuditUI() {
    const article = document.getElementById("reader-article");
    const secEls = Array.from(article.querySelectorAll("section, .card"));
    rcState.allSections = secEls.map((el, i) => analyzeSectionHealth(el, i)).filter(Boolean);
    rcState.textIssues = rcState.allSections.filter(s => !s.ok);

    const figDiag = analyzeFiguresHealth();
    rcState.figItems = figDiag.items;
    rcState.missingFigRefs = figDiag.missing;
    const figIssueCount = rcState.figItems.filter(f => !f.ok).length + rcState.missingFigRefs.length;

    document.getElementById("rc-text-badge").textContent = rcState.textIssues.length;
    document.getElementById("rc-fig-badge").textContent = figIssueCount;

    const banner = document.getElementById("recheck-summary-banner");
    const allGood = rcState.textIssues.length === 0 && figIssueCount === 0;
    banner.className = "recheck-summary-banner " + (allGood ? "rc-ok" : "rc-warn");
    banner.innerHTML = allGood
      ? `✅ <strong>自动体检结果：全文 ${rcState.allSections.length} 个章节与 ${rcState.figItems.length} 张插图均未发现明显截断或破损！</strong>（如您肉眼发现某处翻译需润色或某张图漏截了子图，仍可在下方任意指定章节重译或框选重抓图片）`
      : `⚠️ <strong>自动体检发现待关注项：</strong> 译文疑似异常 <strong>${rcState.textIssues.length}</strong> 处 · 插图疑似异常/缺失 <strong>${figIssueCount}</strong> 处。可一键自动重译或使用可视化框选精准补抓！`;

    // Render Text List
    const tList = document.getElementById("rc-text-list");
    tList.innerHTML = "";
    document.getElementById("btn-fix-all-flagged-text").disabled = rcState.textIssues.length === 0;

    // Show flagged sections first, then healthy sections
    const sortedSecs = [...rcState.allSections].sort((a, b) => Number(a.ok) - Number(b.ok));
    for (const s of sortedSecs) {
      const row = document.createElement("div");
      row.className = "rc-item-card " + (s.ok ? "" : "rc-flagged");
      row.innerHTML = `
        <div class="rc-item-main">
          <div class="rc-item-title">
            <span class="rc-status-pill ${s.ok ? "ok" : "warn"}">${s.ok ? "✅ 正常" : "⚠️ 疑似不全"}</span>
            <strong>${escapeHtml(s.heading)}</strong>
            <span class="text-muted" style="font-size:0.76rem;">(${s.charCount} 字)</span>
          </div>
          ${!s.ok ? `<div class="rc-reasons">${s.reasons.map(r => `• ${escapeHtml(r)}`).join("<br/>")}</div>` : ""}
          <div class="rc-preview">${escapeHtml(s.preview)}</div>
        </div>
        <div class="rc-item-actions">
          <button class="btn btn-outline btn-xs rc-locate-sec">定位查看</button>
          <button class="btn btn-primary btn-xs rc-retrans-sec">🔄 重译/修复本节</button>
        </div>
      `;
      row.querySelector(".rc-locate-sec").onclick = () => {
        document.getElementById("modal-recheck").classList.add("hidden");
        s.el.scrollIntoView({ behavior: "smooth", block: "start" });
        s.el.classList.add("flash-locate");
        setTimeout(() => s.el.classList.remove("flash-locate"), 2400);
      };
      row.querySelector(".rc-retrans-sec").onclick = async e => {
        await repairSingleSectionElement(s.el, s.idx, e.currentTarget);
        refreshRecheckAuditUI();
      };
      tList.appendChild(row);
    }

    // Render Figures List (Missing first, then flagged, then normal)
    const fList = document.getElementById("rc-fig-list");
    fList.innerHTML = "";

    for (const mf of rcState.missingFigRefs) {
      const row = document.createElement("div");
      row.className = "rc-item-card rc-flagged";
      row.innerHTML = `
        <div class="rc-item-main">
          <div class="rc-item-title">
            <span class="rc-status-pill err">❌ 未抓取缺失</span>
            <strong>${escapeHtml(mf.label)} (${escapeHtml(mf.id)})</strong>
          </div>
          <div class="rc-reasons">${escapeHtml(mf.reasons[0])}</div>
        </div>
        <div class="rc-item-actions">
          <button class="btn btn-primary btn-xs">✂️ 从 PDF 补抓插入</button>
        </div>
      `;
      row.querySelector("button").onclick = () => {
        populateCropperTargetSelect("__NEW__", mf.id);
        switchRecheckTab("cropper");
      };
      fList.appendChild(row);
    }

    const sortedFigs = [...rcState.figItems].sort((a, b) => Number(a.ok) - Number(b.ok));
    for (const f of sortedFigs) {
      const row = document.createElement("div");
      row.className = "rc-item-card " + (f.ok ? "" : "rc-flagged");
      row.innerHTML = `
        <div style="display:flex;gap:12px;align-items:center;flex:1;min-width:0;">
          ${f.imgSrc ? `<img src="${f.imgSrc}" class="rc-fig-thumb" alt="${escapeHtml(f.id)}" />` : `<div class="rc-fig-thumb rc-no-img">无图</div>`}
          <div class="rc-item-main">
            <div class="rc-item-title">
              <span class="rc-status-pill ${f.ok ? "ok" : "warn"}">${f.ok ? "✅ 尺寸正常" : "⚠️ 疑似显示不全"}</span>
              <strong>${escapeHtml(f.label)}</strong>
              ${f.width ? `<span class="text-muted" style="font-size:0.75rem;">(${f.width} × ${f.height} px)</span>` : ""}
            </div>
            ${!f.ok ? `<div class="rc-reasons">${f.reasons.map(r => `• ${escapeHtml(r)}`).join("<br/>")}</div>` : ""}
            <div class="rc-preview">${escapeHtml(f.captionPreview)}</div>
          </div>
        </div>
        <div class="rc-item-actions">
          <button class="btn btn-primary btn-xs rc-recrop-btn">✂️ 重新框选 / 换图</button>
        </div>
      `;
      row.querySelector(".rc-recrop-btn").onclick = () => {
        populateCropperTargetSelect(f.id);
        // Jump to figure's original PDF page if known!
        const rawF = (state.currentPaper?.raw_main_figures || []).find(x => x.id === f.id);
        if (rawF?.page && rcState.pageCount >= rawF.page) {
          loadCropperPage(rawF.page);
        }
        switchRecheckTab("cropper");
      };
      fList.appendChild(row);
    }
  }

  function populateCropperTargetSelect(selectedId = null, prefillNewId = "") {
    const sel = document.getElementById("cropper-fig-select");
    const newInput = document.getElementById("cropper-new-fig-id");
    sel.innerHTML = "";

    for (const f of rcState.figItems) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = `替换现有图表：${f.id} (${f.label.slice(0, 24)})`;
      sel.appendChild(opt);
    }
    const newOpt = document.createElement("option");
    newOpt.value = "__NEW__";
    newOpt.textContent = "➕ 新增插入缺失图表（自定义编号如 fig-3 / fig-S2）";
    sel.appendChild(newOpt);

    if (selectedId && sel.querySelector(`option[value="${CSS.escape(selectedId)}"]`)) {
      sel.value = selectedId;
    } else if (selectedId === "__NEW__" || rcState.figItems.length === 0) {
      sel.value = "__NEW__";
    }
    newInput.classList.toggle("hidden", sel.value !== "__NEW__");
    if (prefillNewId) newInput.value = prefillNewId;
  }

  function switchRecheckTab(tabName) {
    document.querySelectorAll(".recheck-tab").forEach(b => b.classList.toggle("active", b.dataset.rtab === tabName));
    document.getElementById("rc-pane-text").classList.toggle("active", tabName === "text");
    document.getElementById("rc-pane-figures").classList.toggle("active", tabName === "figures");
    document.getElementById("rc-pane-cropper").classList.toggle("active", tabName === "cropper");
  }

  /* ====================== Interactive PDF Page Viewer & Rubber-Band Cropper ====================== */
  async function loadCropperPage(pageNum) {
    if (rcState.pageCount < 1) return;
    const p = Math.min(rcState.pageCount, Math.max(1, pageNum));
    rcState.currentPage = p;

    const imgEl = document.getElementById("cropper-page-img");
    const hintEl = document.getElementById("cropper-empty-hint");
    document.getElementById("cropper-page-indicator").textContent = `第 ${p} / ${rcState.pageCount} 页`;
    document.getElementById("cropper-page-jump").value = p;
    document.getElementById("btn-cropper-prev").disabled = p <= 1;
    document.getElementById("btn-cropper-next").disabled = p >= rcState.pageCount;
    document.getElementById("btn-cropper-select-full").disabled = false;
    document.getElementById("btn-cropper-apply").disabled = false;

    if (rcState.browserPdfDoc) {
      const dataUrl = await window.cropFromBrowserPdfDoc(rcState.browserPdfDoc, p, { x0: 0, y0: 0, x1: 1, y1: 1 }, 1.65);
      imgEl.src = dataUrl;
    } else if (rcState.serverHasPdf) {
      const _rawPdfPage = `/api/library/${encodeURIComponent(state.currentPaper.id)}/pdf-page/${p}?dpi=150&t=${Date.now()}`; imgEl.src = window.scilitAuth ? window.scilitAuth.apiUrl(_rawPdfPage + (window.scilitAuth.token ? "&token=" + encodeURIComponent(window.scilitAuth.token) : "")) : _rawPdfPage; //`;
    }

    imgEl.onload = () => {
      hintEl.classList.add("hidden");
      imgEl.classList.remove("hidden");
      setCropperBoxNormalized({ x0: 0.04, y0: 0.05, x1: 0.96, y1: 0.86 });
    };
  }

  function setCropperBoxNormalized(norm) {
    rcState.cropRect = norm;
    const box = document.getElementById("cropper-box");
    box.classList.remove("hidden");
    box.style.left = `${norm.x0 * 100}%`;
    box.style.top = `${norm.y0 * 100}%`;
    box.style.width = `${(norm.x1 - norm.x0) * 100}%`;
    box.style.height = `${(norm.y1 - norm.y0) * 100}%`;
  }

  async function applyNewImageToPaper(newImgSrc) {
    const selVal = document.getElementById("cropper-fig-select").value;
    const article = document.getElementById("reader-article");

    if (selVal !== "__NEW__") {
      const targetFig = article.querySelector(`figure[id="${CSS.escape(selVal)}"]`) || document.getElementById(selVal);
      if (targetFig) {
        let img = targetFig.querySelector("img");
        if (!img) {
          img = document.createElement("img");
          targetFig.insertBefore(img, targetFig.firstChild);
        }
        img.src = newImgSrc;
        await window.persistRepairedArticle();
        refreshRecheckAuditUI();
        alert(`✅ 已成功更新图表 ${selVal}！`);
        return;
      }
    }

    // Insert a brand-new `<figure>` into the article!
    const rawNewId = (document.getElementById("cropper-new-fig-id").value || "").trim() || `fig-added-${Date.now().toString(36)}`;
    const cleanId = rawNewId.replace(/[^a-zA-Z0-9\-_]/g, "-");
    const labelTxt = prompt("请输入该插图的图注或标题（可留空稍后补）：", cleanId.replace("-", " ").toUpperCase()) || cleanId;

    const newFigHtml = `
      <figure id="${escapeHtml(cleanId)}" class="paper-figure">
        <img src="${newImgSrc}" alt="${escapeHtml(cleanId)}" />
        <figcaption><strong>${escapeHtml(labelTxt)}</strong></figcaption>
      </figure>`;

    // Try to insert right after the first paragraph referencing this figure number!
    const numMatch = cleanId.match(/(S?\d+)/i);
    let inserted = false;
    if (numMatch) {
      const token = numMatch[1];
      const searchRe = new RegExp(`\\b(?:Figure|Fig\\.?)\\s*${token}\\b`, "i");
      const paras = Array.from(article.querySelectorAll("p"));
      const hitP = paras.find(p => searchRe.test(p.textContent));
      if (hitP && hitP.parentNode) {
        hitP.insertAdjacentHTML("afterend", newFigHtml);
        inserted = true;
      }
    }
    if (!inserted) {
      const targetSec = /^fig-s/i.test(cleanId)
        ? (article.querySelector("#sec-supp-materials") || article)
        : (article.querySelector("section") || article);
      targetSec.insertAdjacentHTML("beforeend", newFigHtml);
    }

    await window.persistRepairedArticle();
    refreshRecheckAuditUI();
    populateCropperTargetSelect(cleanId);
    alert(`✅ 已将新插图 ${cleanId} 插入正文对应位置！`);
  }

  /* ====================== Bind Recheck Events ====================== */
  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("btn-open-recheck")?.addEventListener("click", () => openRecheckModal("text"));
    document.getElementById("insp-btn-recheck")?.addEventListener("click", () => openRecheckModal("text"));

    document.querySelectorAll(".recheck-tab").forEach(btn => {
      btn.addEventListener("click", () => switchRecheckTab(btn.dataset.rtab));
    });

    document.getElementById("btn-fix-all-flagged-text")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const targets = [...rcState.textIssues];
      for (let i = 0; i < targets.length; i++) {
        btn.textContent = `⏳ 正在自动修复 (${i + 1}/${targets.length})...`;
        await repairSingleSectionElement(targets[i].el, targets[i].idx, null);
      }
      btn.textContent = "⚡ 一键自动重译全部异常章节";
      refreshRecheckAuditUI();
      alert(`✅ 已完成全部 ${targets.length} 个异常章节的重译与补全！`);
    });

    document.getElementById("btn-open-add-missing-fig")?.addEventListener("click", () => {
      populateCropperTargetSelect("__NEW__", "fig-");
      switchRecheckTab("cropper");
    });

    document.getElementById("cropper-fig-select")?.addEventListener("change", e => {
      document.getElementById("cropper-new-fig-id").classList.toggle("hidden", e.target.value !== "__NEW__");
    });

    // Load PDF into Cropper (both server upload + browser PDF.js!)
    document.getElementById("btn-cropper-load-pdf")?.addEventListener("click", () => {
      document.getElementById("cropper-pdf-input").click();
    });
    document.getElementById("cropper-pdf-input")?.addEventListener("change", async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      document.getElementById("cropper-pdf-status").textContent = "⏳ 正在解析 PDF 页面...";
      try {
        if (window.scilitAI.serverOnline && state.currentPaper) {
          const fd = new FormData();
          fd.append("pdf_file", file);
          const r = await (window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch)(`/api/library/${encodeURIComponent(state.currentPaper.id)}/attach-pdf`, {
            method: "POST",
            body: fd
          });
          if (r.ok) {
            const d = await r.json();
            rcState.serverHasPdf = true;
            rcState.browserPdfDoc = null;
            rcState.pageCount = d.page_count;
          }
        } else {
          rcState.browserPdfDoc = await window.loadBrowserPdfDocument(file);
          rcState.pageCount = rcState.browserPdfDoc.numPages;
        }
        document.getElementById("cropper-pdf-status").textContent = `🟢 已加载 ${file.name}（共 ${rcState.pageCount} 页）`;
        await loadCropperPage(1);
      } catch (err) {
        alert("加载 PDF 失败：" + err.message);
      }
    });

    // Direct Image Upload Replacement
    document.getElementById("btn-cropper-upload-img")?.addEventListener("click", () => {
      document.getElementById("cropper-img-upload").click();
    });
    document.getElementById("cropper-img-upload")?.addEventListener("change", e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const fr = new FileReader();
      fr.onload = () => applyNewImageToPaper(fr.result);
      fr.readAsDataURL(file);
    });

    // Ctrl+V Clipboard Screenshot Paste inside Recheck Modal!
    window.addEventListener("paste", e => {
      const modal = document.getElementById("modal-recheck");
      if (!modal || modal.classList.contains("hidden")) return;
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find(it => it.type && it.type.startsWith("image/"));
      if (imgItem) {
        e.preventDefault();
        const file = imgItem.getAsFile();
        const fr = new FileReader();
        fr.onload = () => applyNewImageToPaper(fr.result);
        fr.readAsDataURL(file);
      }
    });

    // Page navigation
    document.getElementById("btn-cropper-prev")?.addEventListener("click", () => loadCropperPage(rcState.currentPage - 1));
    document.getElementById("btn-cropper-next")?.addEventListener("click", () => loadCropperPage(rcState.currentPage + 1));
    document.getElementById("cropper-page-jump")?.addEventListener("change", e => {
      const v = parseInt(e.target.value, 10);
      if (v >= 1) loadCropperPage(v);
    });
    document.getElementById("btn-cropper-select-full")?.addEventListener("click", () => {
      setCropperBoxNormalized({ x0: 0.03, y0: 0.04, x1: 0.97, y1: 0.92 });
    });

    // Drag Rubber-Band Selection on `#cropper-stage`
    const stage = document.getElementById("cropper-stage");
    stage?.addEventListener("mousedown", e => {
      const img = document.getElementById("cropper-page-img");
      if (img.classList.contains("hidden")) return;
      const rect = img.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
      rcState.isDragging = true;
      rcState.dragStart = {
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height
      };
      e.preventDefault();
    });

    window.addEventListener("mousemove", e => {
      if (!rcState.isDragging) return;
      const img = document.getElementById("cropper-page-img");
      const rect = img.getBoundingClientRect();
      const cx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const cy = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      const x0 = Math.min(rcState.dragStart.x, cx);
      const y0 = Math.min(rcState.dragStart.y, cy);
      const x1 = Math.max(rcState.dragStart.x, cx);
      const y1 = Math.max(rcState.dragStart.y, cy);
      if (x1 - x0 > 0.02 && y1 - y0 > 0.02) {
        setCropperBoxNormalized({ x0, y0, x1, y1 });
      }
    });

    window.addEventListener("mouseup", () => {
      rcState.isDragging = false;
    });

    // Apply High-DPI Crop button
    document.getElementById("btn-cropper-apply")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = "⏳ 正在高清重绘...";
      try {
        const norm = rcState.cropRect;
        let newUrl = "";
        if (rcState.browserPdfDoc) {
          newUrl = await window.cropFromBrowserPdfDoc(rcState.browserPdfDoc, rcState.currentPage, norm, 2.5);
        } else if (rcState.serverHasPdf) {
          const selVal = document.getElementById("cropper-fig-select").value;
          const fid = selVal === "__NEW__" ? (document.getElementById("cropper-new-fig-id").value || "fig_added") : selVal;
          const r = await (window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch)(`/api/library/${encodeURIComponent(state.currentPaper.id)}/recrop-figure`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              page_num: rcState.currentPage,
              norm_rect: [norm.x0, norm.y0, norm.x1, norm.y1],
              fig_id: fid,
              dpi: 240
            })
          });
          if (!r.ok) throw new Error(await r.text());
          const d = await r.json();
          newUrl = d.image_url;
        }
        if (newUrl) await applyNewImageToPaper(newUrl);
      } catch (err) {
        alert("高清裁切失败：" + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });
  });
})();
