/**
 * Browser-Side PDF & Supplementary Figure/Movie Parser (via PDF.js CDN)
 * Used automatically when a non-local user opens the GitHub Pages site without
 * the local FastAPI PyMuPDF backend!
 */

const PDFJS_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFJS_WORKER_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

async function ensurePdfJsLoaded() {
  if (window.pdfjsLib) return window.pdfjsLib;
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = PDFJS_CDN;
    s.onload = resolve;
    s.onerror = () => reject(new Error("无法加载 PDF.js 解析库，请检查网络连接"));
    document.head.appendChild(s);
  });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
  return window.pdfjsLib;
}

const SKIP_HEADING_RE = /^(?:acknowledg(?:e)?ments?|author\s+contributions?|contributions?|declaration\s+of\s+interests?|competing\s+(?:financial\s+)?interests?|conflicts?\s+of\s+interest|funding|grant\s+support|financial\s+support|references|bibliography|literature\s+cited)\s*$/i;
const SUPP_HEADING_RE = /^(?:supplemental\s+figures?|supplementary\s+figures?|extended\s+data(?:\s+figures?)?|supporting\s+information|supplemental\s+information)\s*$/i;
const MAIN_HEADING_RE = /^(?:summary|abstract|highlights|in\s+brief|introduction|background|results?(?:\s+and\s+discussion)?|discussion|conclusions?|star\s*[\+\★\*]?\s*methods?|methods?|experimental\s+procedures?|materials?\s+and\s+methods?|online\s+methods?)\s*$/i;

const MAIN_FIG_RE = /^(?:Figure|Fig\.)\s*(\d+[A-Za-z]?)\s*[\.\:\|]\s*(.+)/s;
const SUPP_FIG_RE = /^(?:Figure\s*S\d+|Fig\.\s*S\d+|Supplemental\s+Figure\s*S?\d+|Supplementary\s+Figure\s*S?\d+|Extended\s+Data\s+Fig(?:ure|\.)?\s*\d+)\s*[\.\:\|]?\s*(.*)/is;

function cleanTextJS(s) {
  return (s || "")
    .replace(/\ufb00/g, "ff")
    .replace(/\ufb01/g, "fi")
    .replace(/\ufb02/g, "fl")
    .replace(/([a-z])-\s*\n\s*([a-z])/g, "$1$2")
    .trim();
}

async function renderPageCropDataUrl(page, cropNorm, scale = 1.9) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d");
  await page.render({ canvasContext: ctx, viewport }).promise;

  const sx = Math.max(0, Math.floor(cropNorm.x0 * canvas.width));
  const sy = Math.max(0, Math.floor(cropNorm.y0 * canvas.height));
  const sw = Math.min(canvas.width - sx, Math.floor((cropNorm.x1 - cropNorm.x0) * canvas.width));
  const sh = Math.min(canvas.height - sy, Math.floor((cropNorm.y1 - cropNorm.y0) * canvas.height));

  if (sw < 60 || sh < 60) return canvas.toDataURL("image/png");

  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  out.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out.toDataURL("image/png");
}

function extractPageParagraphs(textContent, pageWidth, pageHeight) {
  // PDF.js coordinates have (0,0) at bottom-left -> convert y to top-down!
  const items = (textContent.items || [])
    .filter(it => it.str && it.str.trim())
    .map(it => {
      const tx = it.transform[4];
      const tyTop = pageHeight - it.transform[5];
      const fSize = Math.hypot(it.transform[0], it.transform[1]) || 10;
      return {
        str: it.str,
        x0: tx,
        x1: tx + (it.width || it.str.length * fSize * 0.5),
        y: tyTop,
        fSize
      };
    })
    .filter(it => it.y > 26 && it.y < pageHeight - 28);

  // Group into lines by close y & column
  const midX = pageWidth / 2;
  items.sort((a, b) => a.y - b.y || a.x0 - b.x0);

  const lines = [];
  for (const it of items) {
    let placed = false;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const ln = lines[i];
      const sameCol = (it.x0 < midX && ln.x1 < midX + 30) || (it.x0 >= midX - 20 && ln.x0 >= midX - 25) || Math.abs(it.x0 - ln.x1) < 28;
      if (Math.abs(it.y - ln.y) < Math.max(4.5, it.fSize * 0.45) && sameCol) {
        ln.items.push(it);
        ln.x0 = Math.min(ln.x0, it.x0);
        ln.x1 = Math.max(ln.x1, it.x1);
        ln.fSize = Math.max(ln.fSize, it.fSize);
        placed = true;
        break;
      }
    }
    if (!placed) {
      lines.push({ y: it.y, x0: it.x0, x1: it.x1, fSize: it.fSize, items: [it] });
    }
  }

  for (const ln of lines) {
    ln.items.sort((a, b) => a.x0 - b.x0);
    ln.text = ln.items.map(x => x.str).join(" ").replace(/\s+/g, " ").trim();
  }

  // Separate spanning top, left col, right col, spanning bottom
  const spanLines = lines.filter(l => l.x0 < midX - 20 && l.x1 > midX + 40);
  const leftLines = lines.filter(l => !spanLines.includes(l) && l.x1 <= midX + 25);
  const rightLines = lines.filter(l => !spanLines.includes(l) && l.x1 > midX + 25);

  const groupCol = colLines => {
    colLines.sort((a, b) => a.y - b.y);
    const paras = [];
    let cur = null;
    for (const ln of colLines) {
      if (!cur) {
        cur = { x0: ln.x0, x1: ln.x1, y0: ln.y - ln.fSize, y1: ln.y, fSize: ln.fSize, lines: [ln.text] };
        continue;
      }
      const gap = ln.y - cur.y1;
      const isNewHeading = SKIP_HEADING_RE.test(ln.text) || MAIN_HEADING_RE.test(ln.text) || SUPP_HEADING_RE.test(ln.text) || MAIN_FIG_RE.test(ln.text) || SUPP_FIG_RE.test(ln.text);
      if (gap > cur.fSize * 1.65 || isNewHeading || Math.abs(ln.fSize - cur.fSize) > 1.8) {
        paras.push({ ...cur, text: cleanTextJS(cur.lines.join("\n")) });
        cur = { x0: ln.x0, x1: ln.x1, y0: ln.y - ln.fSize, y1: ln.y, fSize: ln.fSize, lines: [ln.text] };
      } else {
        cur.lines.push(ln.text);
        cur.y1 = ln.y;
        cur.x0 = Math.min(cur.x0, ln.x0);
        cur.x1 = Math.max(cur.x1, ln.x1);
      }
    }
    if (cur) paras.push({ ...cur, text: cleanTextJS(cur.lines.join("\n")) });
    return paras;
  };

  const topSpan = groupCol(spanLines.filter(l => l.y < pageHeight * 0.45));
  const botSpan = groupCol(spanLines.filter(l => l.y >= pageHeight * 0.45));
  return [...topSpan, ...groupCol(leftLines), ...groupCol(rightLines), ...botSpan];
}

window.parsePaperPdfInBrowser = async function ({ mainFile, suppFiles = [], movieFiles = [], onProgress }) {
  const pdfjsLib = await ensurePdfJsLoaded();
  const mainBuf = await mainFile.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: mainBuf }).promise;
  const pageCount = pdf.numPages;

  let titleGuess = mainFile.name.replace(/\.pdf$/i, "");
  let doi = "";
  let year = "";
  let journal = "";

  const mainFigures = [];
  const suppFigures = [];
  const seenMain = {};
  const seenSupp = {};
  const sections = [{ id: "sec-front", heading: "Front Matter & Overview", paragraphs: [] }];
  let currentSec = sections[0];
  let inSkip = false;
  let inSupp = false;
  let pendingPlatePage = null;
  const allRawText = [];

  for (let pno = 1; pno <= pageCount; pno++) {
    if (onProgress) onProgress(`正在解析 PDF 页面 (${pno}/${pageCount})...`);
    const page = await pdf.getPage(pno);
    const vp = page.getViewport({ scale: 1.0 });
    const pw = vp.width;
    const ph = vp.height;
    const tc = await page.getTextContent();
    const paras = extractPageParagraphs(tc, pw, ph);
    const pagePlain = paras.map(p => p.text).join("\n");
    allRawText.push(pagePlain);

    if (pno <= 2) {
      const dm = pagePlain.match(/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/);
      if (dm && !doi) doi = dm[0].replace(/[.,;)]+$/, "");
      const ym = pagePlain.match(/\b(199\d|20[0-3]\d)\b/);
      if (ym && !year) year = ym[1];
      const bigPara = [...paras].sort((a, b) => b.fSize - a.fSize).find(p => p.text.length > 15 && !/^(article|letter|report)$/i.test(p.text));
      if (bigPara && pno === 1 && bigPara.fSize >= 13) titleGuess = bigPara.text.replace(/\n/g, " ");
      for (const jc of ["Cell Stem Cell", "Molecular Cell", "Nature Biotechnology", "Nature Neuroscience", "Nature Communications", "Cell", "Nature", "Science", "Neuron", "Immunity", "PNAS"]) {
        if (new RegExp(`\\b${jc}\\b`).test(pagePlain) && !journal) {
          journal = jc;
          break;
        }
      }
    }

    const hasCaption = paras.some(p => SUPP_FIG_RE.test(p.text) || MAIN_FIG_RE.test(p.text));
    if (!hasCaption && /legend on next page/i.test(pagePlain)) {
      pendingPlatePage = page;
      continue;
    }

    for (const p of paras) {
      const txt = p.text;
      if (!txt) continue;

      if (SUPP_FIG_RE.test(txt) && txt.length > 35) {
        inSupp = true;
        inSkip = false;
        const numM = txt.match(/(\d+)/);
        const num = numM ? numM[1] : String(suppFigures.length + 1);
        const isED = /extended/i.test(txt);
        const sId = isED ? `ed-fig-${num}` : `fig-S${num}`;
        const sLabel = isED ? `Extended Data Fig. ${num}` : `Figure S${num}`;
        if (!seenSupp[sId]) {
          const targetPage = pendingPlatePage || page;
          const cropNorm = pendingPlatePage
            ? { x0: 0.06, y0: 0.07, x1: 0.94, y1: 0.92 }
            : (p.y0 > ph * 0.3 ? { x0: 0.06, y0: 0.07, x1: 0.94, y1: Math.max(0.25, (p.y0 - 6) / ph) } : { x0: 0.06, y0: Math.min(0.8, (p.y1 + 8) / ph), x1: 0.94, y1: 0.93 });
          pendingPlatePage = null;
          const dataUrl = await renderPageCropDataUrl(targetPage, cropNorm);
          const entry = { id: sId, label: sLabel, image: dataUrl, caption_en: txt, page: pno };
          seenSupp[sId] = entry;
          suppFigures.push(entry);
        }
        continue;
      }

      const mm = txt.match(MAIN_FIG_RE);
      if (mm && !inSupp && txt.length > 35) {
        const fNum = mm[1];
        const fId = `fig-${fNum}`;
        if (!seenMain[fId]) {
          const targetPage = pendingPlatePage || page;
          const cropNorm = pendingPlatePage
            ? { x0: 0.06, y0: 0.07, x1: 0.94, y1: 0.92 }
            : (p.y0 > ph * 0.3 ? { x0: 0.06, y0: 0.07, x1: 0.94, y1: Math.max(0.25, (p.y0 - 6) / ph) } : { x0: 0.06, y0: Math.min(0.8, (p.y1 + 8) / ph), x1: 0.94, y1: 0.93 });
          pendingPlatePage = null;
          const dataUrl = await renderPageCropDataUrl(targetPage, cropNorm);
          const entry = { id: fId, num: fNum, label: `Figure ${fNum}`, image: dataUrl, caption_en: txt, caption_zh: "", page: pno };
          seenMain[fId] = entry;
          mainFigures.push(entry);
        } else {
          seenMain[fId].caption_en += "\n" + txt;
        }
        continue;
      }

      const singleLine = txt.replace(/\n/g, " ").trim();
      if (singleLine.length < 95) {
        if (SUPP_HEADING_RE.test(singleLine)) { inSupp = true; inSkip = false; continue; }
        if (SKIP_HEADING_RE.test(singleLine)) { inSkip = true; continue; }
        if (MAIN_HEADING_RE.test(singleLine)) {
          inSkip = false;
          inSupp = false;
          currentSec = { id: `sec-${sections.length}`, heading: singleLine, paragraphs: [] };
          sections.push(currentSec);
          continue;
        }
      }

      if (inSkip || inSupp) continue;
      if (hasCaption && txt.length < 85) continue;
      if (txt.length < 20) continue;
      currentSec.paragraphs.push(txt);
    }
  }

  // Parse additional uploaded Supplementary PDFs if provided
  for (const sf of suppFiles) {
    const sBuf = await sf.arrayBuffer();
    const sPdf = await pdfjsLib.getDocument({ data: sBuf }).promise;
    for (let sp = 1; sp <= sPdf.numPages; sp++) {
      const page = await sPdf.getPage(sp);
      const vp = page.getViewport({ scale: 1.0 });
      const tc = await page.getTextContent();
      const paras = extractPageParagraphs(tc, vp.width, vp.height);
      allRawText.push(paras.map(x => x.text).join("\n"));
      for (const p of paras) {
        if (SUPP_FIG_RE.test(p.text) && p.text.length > 25) {
          const numM = p.text.match(/(\d+)/);
          const num = numM ? numM[1] : String(suppFigures.length + 1);
          const sId = `fig-S${num}`;
          if (!seenSupp[sId]) {
            const cropNorm = p.y0 > vp.height * 0.3
              ? { x0: 0.06, y0: 0.06, x1: 0.94, y1: Math.max(0.25, (p.y0 - 6) / vp.height) }
              : { x0: 0.06, y0: Math.min(0.8, (p.y1 + 8) / vp.height), x1: 0.94, y1: 0.93 };
            const dataUrl = await renderPageCropDataUrl(page, cropNorm);
            const entry = { id: sId, label: `Figure S${num}`, image: dataUrl, caption_en: p.text, page: sp };
            seenSupp[sId] = entry;
            suppFigures.push(entry);
          }
        }
      }
    }
  }

  // Extract Movie captions + pair local uploaded movie files as Object/Data URLs
  const fullTxt = allRawText.join("\n");
  const movieMap = {};
  const inlineVidRe = /\b(Video|Movie)\s*(S?\d+)\b/gi;
  let vm;
  while ((vm = inlineVidRe.exec(fullTxt)) !== null) {
    const num = vm[2].replace(/\D/g, "");
    const key = `video-S${num}`;
    if (!movieMap[key]) {
      const snippet = fullTxt.slice(Math.max(0, vm.index - 100), Math.min(fullTxt.length, vm.index + 160)).replace(/\s+/g, " ");
      movieMap[key] = {
        id: key,
        num,
        label: `${vm[1]} ${vm[2].toUpperCase()}`,
        file: null,
        caption_en: `Referenced in paper: "...${snippet}..."${doi ? ` (Online multimedia: https://doi.org/${doi})` : ""}`
      };
    }
  }

  for (const mf of movieFiles) {
    const dataUrl = await new Promise(res => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(mf);
    });
    const nm = mf.name.match(/(\d+)/);
    if (nm && movieMap[`video-S${nm[1]}`] && !movieMap[`video-S${nm[1]}`].file) {
      movieMap[`video-S${nm[1]}`].file = dataUrl;
    } else {
      const k = `uploaded-movie-${Object.keys(movieMap).length + 1}`;
      movieMap[k] = { id: k, num: "99", label: mf.name, file: dataUrl, caption_en: `Supplementary Movie File: ${mf.name}` };
    }
  }

  const nonEmpty = sections.filter(s => s.paragraphs.length > 0);
  const chunks = [];
  const MAX_CHARS = 4200;
  for (const sec of nonEmpty) {
    let buf = [];
    let len = 0;
    let part = 1;
    for (const p of sec.paragraphs) {
      if (len + p.length > MAX_CHARS && buf.length > 0) {
        chunks.push({
          chunk_id: chunks.length,
          section_heading: sec.heading,
          part,
          text: (part === 1 ? `## ${sec.heading}\n\n` : "") + buf.join("\n\n")
        });
        buf = [p];
        len = p.length;
        part++;
      } else {
        buf.push(p);
        len += p.length;
      }
    }
    if (buf.length > 0) {
      chunks.push({
        chunk_id: chunks.length,
        section_heading: sec.heading,
        part,
        text: (part === 1 ? `## ${sec.heading}\n\n` : "") + buf.join("\n\n")
      });
    }
  }

  return {
    metadata: { title: titleGuess, authors: "", journal, year, doi, page_count: pageCount },
    graphical_abstract: null,
    main_figures: mainFigures,
    supp_figures: suppFigures,
    supp_movies: Object.values(movieMap),
    sections: nonEmpty,
    chunks
  };
};

/**
 * Helper for Interactive Recheck Visual PDF Re-Cropper (works 100% client-side on GitHub Pages!)
 */
window.loadBrowserPdfDocument = async function (pdfFile) {
  const pdfjsLib = await ensurePdfJsLoaded();
  const buf = await pdfFile.arrayBuffer();
  return await pdfjsLib.getDocument({ data: buf }).promise;
};

window.cropFromBrowserPdfDoc = async function (pdfDoc, pageNum, cropNorm = { x0: 0.04, y0: 0.05, x1: 0.96, y1: 0.92 }, scale = 2.4) {
  const p = Math.min(pdfDoc.numPages, Math.max(1, pageNum));
  const page = await pdfDoc.getPage(p);
  return await renderPageCropDataUrl(page, cropNorm, scale);
};

