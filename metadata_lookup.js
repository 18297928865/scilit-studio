/**
 * Scholarly Metadata Lookup & English Original HTML Builder (metadata_lookup.js)
 * - Supports searching by DOI or Article Title via OpenAlex & Crossref REST APIs (100% CORS-friendly, no API key needed!)
 * - Reconstructs full English abstracts from OpenAlex inverted index or Crossref JATS XML
 * - Builds structured English Original HTML (`rendered_html_en`) from parsed PDF chunks + figures + supplementary materials
 */

(function () {
  function cleanDoiInput(raw) {
    const s = (raw || "").trim();
    const m = s.match(/(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/);
    return m ? m[1].replace(/[.,;)]+$/, "") : "";
  }

  function reconstructOpenAlexAbstract(invIdx) {
    if (!invIdx || typeof invIdx !== "object") return "";
    const words = [];
    for (const [word, positions] of Object.entries(invIdx)) {
      if (Array.isArray(positions)) {
        for (const pos of positions) words[pos] = word;
      }
    }
    return words.filter(Boolean).join(" ").trim();
  }

  function stripXmlTags(str) {
    return (str || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  function normalizeOpenAlexWork(w) {
    const doi = cleanDoiInput(w.doi || "");
    const authors = (w.authorships || [])
      .map(a => a?.author?.display_name)
      .filter(Boolean)
      .slice(0, 12)
      .join(", ");
    const journal =
      w?.primary_location?.source?.display_name ||
      w?.host_venue?.display_name ||
      "";
    const year = w.publication_year ? String(w.publication_year) : "";
    const abstractEn = reconstructOpenAlexAbstract(w.abstract_inverted_index);
    const oaPdfUrl =
      w?.open_access?.oa_url ||
      w?.best_oa_location?.pdf_url ||
      w?.primary_location?.pdf_url ||
      "";
    const tags = (w.concepts || [])
      .filter(c => c.level >= 1 && c.score > 0.45)
      .slice(0, 4)
      .map(c => c.display_name);
    if (journal && !tags.includes(journal)) tags.unshift(journal);

    return {
      title_en: (w.display_name || w.title || "").trim(),
      authors,
      journal,
      year,
      doi,
      abstract_en: abstractEn,
      oa_pdf_url: oaPdfUrl,
      cited_by_count: w.cited_by_count || 0,
      tags
    };
  }

  function normalizeCrossrefWork(it) {
    const title = Array.isArray(it.title) ? it.title[0] : (it.title || "");
    const authors = (it.author || [])
      .map(a => [a.given, a.family].filter(Boolean).join(" "))
      .filter(Boolean)
      .slice(0, 12)
      .join(", ");
    const journal = Array.isArray(it["container-title"])
      ? it["container-title"][0]
      : (it["container-title"] || "");
    const dateParts =
      it?.published?.["date-parts"]?.[0] ||
      it?.["published-print"]?.["date-parts"]?.[0] ||
      it?.["published-online"]?.["date-parts"]?.[0] ||
      [];
    const year = dateParts[0] ? String(dateParts[0]) : "";
    const abstractEn = stripXmlTags(it.abstract || "");
    const doi = cleanDoiInput(it.DOI || "");
    const pdfLink = (it.link || []).find(l => /pdf/i.test(l["content-type"] || ""))?.URL || "";
    const tags = journal ? [journal] : [];

    return {
      title_en: title.trim(),
      authors,
      journal,
      year,
      doi,
      abstract_en: abstractEn,
      oa_pdf_url: pdfLink,
      cited_by_count: it["is-referenced-by-count"] || 0,
      tags
    };
  }

  /**
   * Search scholarly metadata by DOI or Article Title.
   * Returns an array of normalized candidate items.
   */
  window.searchScholarlyMetadata = async function (queryStr) {
    const q = (queryStr || "").trim();
    if (!q) return [];
    const doi = cleanDoiInput(q);

    // 1. Exact DOI Lookup
    if (doi) {
      let oaItem = null;
      let crItem = null;
      await Promise.allSettled([
        fetch(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`)
          .then(r => (r.ok ? r.json() : null))
          .then(d => { if (d) oaItem = normalizeOpenAlexWork(d); }),
        fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)
          .then(r => (r.ok ? r.json() : null))
          .then(d => { if (d?.message) crItem = normalizeCrossrefWork(d.message); })
      ]);

      if (oaItem || crItem) {
        return [{
          title_en: crItem?.title_en || oaItem?.title_en || doi,
          authors: crItem?.authors || oaItem?.authors || "",
          journal: crItem?.journal || oaItem?.journal || "",
          year: crItem?.year || oaItem?.year || "",
          doi,
          abstract_en: oaItem?.abstract_en || crItem?.abstract_en || "",
          oa_pdf_url: oaItem?.oa_pdf_url || crItem?.oa_pdf_url || "",
          cited_by_count: oaItem?.cited_by_count || crItem?.cited_by_count || 0,
          tags: oaItem?.tags?.length ? oaItem.tags : (crItem?.tags || [])
        }];
      }
      throw new Error(`未检索到 DOI "${doi}" 对应的文献元数据，请检查 DOI 是否拼写正确。`);
    }

    // 2. Title / Bibliographic Query Search
    const results = [];
    const seenDois = new Set();

    try {
      const oaRes = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=6`);
      if (oaRes.ok) {
        const oaJson = await oaRes.json();
        for (const w of (oaJson.results || [])) {
          const norm = normalizeOpenAlexWork(w);
          if (norm.title_en) {
            if (norm.doi) seenDois.add(norm.doi.toLowerCase());
            results.push(norm);
          }
        }
      }
    } catch (_) {}

    if (results.length < 3) {
      try {
        const crRes = await fetch(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}&rows=6`);
        if (crRes.ok) {
          const crJson = await crRes.json();
          for (const it of (crJson?.message?.items || [])) {
            const norm = normalizeCrossrefWork(it);
            if (norm.title_en && (!norm.doi || !seenDois.has(norm.doi.toLowerCase()))) {
              if (norm.doi) seenDois.add(norm.doi.toLowerCase());
              results.push(norm);
            }
          }
        }
      } catch (_) {}
    }

    return results.slice(0, 8);
  };

  /**
   * Build clean, readable English Original HTML (`rendered_html_en`) from parsed PDF structure
   * (interleaving Main Figures with original English captions + Supplementary Figures & Movies)
   */
  window.buildEnglishOriginalHtml = function (parsed) {
    const meta = parsed.metadata || {};
    const chunks = parsed.chunks || [];
    const mainFigs = parsed.main_figures || [];
    const suppFigs = parsed.supp_figures || [];
    const suppMovies = parsed.supp_movies || [];
    const placedIds = new Set();
    const parts = [];

    parts.push(`
      <header id="sec-paper-header-en" class="paper-top-header">
        <div class="journal-pill" style="margin-bottom:10px;">
          ${escapeHtml([meta.journal, meta.year, meta.doi ? `DOI: ${meta.doi}` : ""].filter(Boolean).join(" · ") || "Original English Article")}
        </div>
        <h1>${escapeHtml(meta.title || "Untitled Article")}</h1>
        ${meta.authors ? `<p style="font-size:0.9rem;"><strong>Authors:</strong> ${escapeHtml(meta.authors)}</p>` : ""}
        ${parsed.graphical_abstract?.image ? `
          <figure id="fig-ga" class="paper-figure">
            <img src="${parsed.graphical_abstract.image}" alt="Graphical Abstract" />
            <figcaption><strong>Graphical Abstract</strong></figcaption>
          </figure>
        ` : ""}
      </header>
    `);

    chunks.forEach((ck, i) => {
      let mdHtml = renderMarkdownWithFigRefs(ck.text || "");
      let secHtml = `<section id="en-chunk-${i}" class="original-en-section">${mdHtml}`;
      for (const mf of mainFigs) {
        if (placedIds.has(mf.id)) continue;
        const figRe = new RegExp(`\\b(?:Figure|Fig\\.?|Figures|Figs\\.?)\\s*${mf.num}[A-Za-z]?\\b`, "i");
        if (figRe.test(ck.text)) {
          placedIds.add(mf.id);
          secHtml += `
            <figure id="${escapeHtml(mf.id)}" class="paper-figure">
              ${mf.image ? `<img src="${mf.image}" alt="${escapeHtml(mf.label)}" />` : ""}
              <figcaption>${escapeHtml(mf.caption_en || mf.label).replace(/\n/g, "<br/>")}</figcaption>
            </figure>`;
        }
      }
      secHtml += `</section>`;
      parts.push(secHtml);
    });

    const unplaced = mainFigs.filter(mf => !placedIds.has(mf.id));
    if (unplaced.length > 0) {
      parts.push(`<section id="sec-en-remaining-figs"><h2>Main Figures</h2>${unplaced.map(mf => `
        <figure id="${escapeHtml(mf.id)}" class="paper-figure">
          ${mf.image ? `<img src="${mf.image}" alt="${escapeHtml(mf.label)}" />` : ""}
          <figcaption>${escapeHtml(mf.caption_en || mf.label).replace(/\n/g, "<br/>")}</figcaption>
        </figure>
      `).join("\n")}</section>`);
    }

    if (suppFigs.length > 0 || suppMovies.length > 0) {
      let suppHtml = `<section id="sec-supp-materials"><h2>Supplementary Figures &amp; Movies</h2>`;
      for (const sf of suppFigs) {
        suppHtml += `
          <figure id="${escapeHtml(sf.id)}" class="paper-figure">
            ${sf.image ? `<img src="${sf.image}" alt="${escapeHtml(sf.label)}" />` : ""}
            <figcaption>
              <span class="supp-verbatim-tag">Original Caption</span><br/>
              ${escapeHtml(sf.caption_en || sf.label).replace(/\n/g, "<br/>")}
            </figcaption>
          </figure>`;
      }
      for (const mv of suppMovies) {
        suppHtml += `
          <div id="${escapeHtml(mv.id)}" class="movie-card">
            <span class="supp-verbatim-tag">Supplementary Multimedia</span>
            <h4>🎬 ${escapeHtml(mv.label)}</h4>
            ${mv.file
              ? `<video controls preload="metadata" src="${mv.file}"></video>`
              : (meta.doi
                  ? `<p style="font-size:0.84rem;"><a href="https://doi.org/${encodeURIComponent(meta.doi)}" target="_blank" rel="noopener">🔗 View Online Video (${escapeHtml(mv.label)}) at Publisher ↗</a></p>`
                  : "")}
            <p style="font-size:0.86rem;margin:6px 0 0;">${escapeHtml(mv.caption_en)}</p>
          </div>`;
      }
      suppHtml += `</section>`;
      parts.push(suppHtml);
    }

    return parts.join("\n\n");
  };

  /**
   * Build English Metadata + Abstract HTML for papers added via DOI / Title search (before attaching a PDF)
   */
  window.buildMetadataOnlyEnglishHtml = function (item) {
    return `
      <header id="sec-paper-header-en" class="paper-top-header">
        <div class="journal-pill" style="margin-bottom:10px;">
          ${escapeHtml([item.journal, item.year, item.doi ? `DOI: ${item.doi}` : ""].filter(Boolean).join(" · ") || "Metadata Entry")}
        </div>
        <h1>${escapeHtml(item.title_en)}</h1>
        ${item.authors ? `<p style="font-size:0.92rem;"><strong>Authors:</strong> ${escapeHtml(item.authors)}</p>` : ""}
        ${item.doi ? `<p style="font-size:0.86rem;"><a href="https://doi.org/${encodeURIComponent(item.doi)}" target="_blank" rel="noopener">🔗 Publisher Page: https://doi.org/${escapeHtml(item.doi)} ↗</a></p>` : ""}
      </header>
      <section id="en-abstract-only" class="original-en-section">
        <h2>Abstract</h2>
        <p>${item.abstract_en ? escapeHtml(item.abstract_en) : "<em>No abstract available in public metadata. Attach full-text PDF to extract complete text and figures.</em>"}</p>
      </section>
    `;
  };
})();
