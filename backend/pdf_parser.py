"""
Smart PDF Parser & High-Resolution Figure/Supplementary/Movie Extractor using PyMuPDF.
- Separates Main Text vs. Skip Sections (References, Acknowledgments, Author Contributions, Funding, Competing Interests)
- Separates Main Figures vs. Supplementary / Extended Data Figures
- Crops crisp 200-DPI PNGs for all figures by merging image + vector bboxes above/near captions
- Extracts verbatim English captions for Supplementary Figures and Supplementary Videos/Movies
"""

import os
import re
import json
import pymupdf


SKIP_HEADING_PATTERNS = re.compile(
    r"^(?:acknowledg(?:e)?ments?|author\s+contributions?|contributions?|"
    r"declaration\s+of\s+interests?|competing\s+(?:financial\s+)?interests?|"
    r"conflicts?\s+of\s+interest|funding|grant\s+support|financial\s+support|"
    r"references|bibliography|literature\s+cited)\s*$",
    re.IGNORECASE,
)

SUPP_SECTION_HEADING_PATTERNS = re.compile(
    r"^(?:supplemental\s+figures?|supplementary\s+figures?|extended\s+data(?:\s+figures?)?|"
    r"supporting\s+information|supplemental\s+information)\s*$",
    re.IGNORECASE,
)

MAIN_SECTION_HEADING_PATTERNS = re.compile(
    r"^(?:summary|abstract|highlights|in\s+brief|introduction|background|"
    r"results?(?:\s+and\s+discussion)?|discussion|conclusions?|"
    r"star\s*[\+\★\*]?\s*methods?|methods?|experimental\s+procedures?|"
    r"materials?\s+and\s+methods?|online\s+methods?|key\s+resources?\s+table|"
    r"quantification\s+and\s+statistical\s+analysis|data\s+and\s+software\s+availability)\s*$",
    re.IGNORECASE,
)

MAIN_FIG_CAPTION_START = re.compile(
    r"^(?:Figure|Fig\.)\s*(\d+[A-Za-z]?)\s*[\.\:\|]\s*(.+)",
    re.DOTALL,
)

SUPP_FIG_CAPTION_START = re.compile(
    r"^((?:Figure|Fig\.?)\s*S\d+|(?:Supplemental|Supplementary)\s+Fig(?:ure|\.)?\s*S?\d+|"
    r"Extended\s+Data\s+Fig(?:ure|\.)?\s*\d+)(?:\s*[\.\:\|\-\u2013\u2014]|\s+[A-Z])\s*(.*)",
    re.IGNORECASE | re.DOTALL,
)

MOVIE_CAPTION_PATTERN = re.compile(
    r"(?:^|\n)((?:Supplementary\s+|Supplemental\s+)?(?:Video|Movie)\s*S?\d+\s*[\.\:\-]\s*[^\n]+(?:\n(?!(?:Supplementary\s+|Supplemental\s+)?(?:Video|Movie|Figure|Fig\.|Table)\s*S?\d+)[^\n]+){0,8})",
    re.IGNORECASE,
)

DOI_PATTERN = re.compile(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+")


def clean_pdf_text(text: str) -> str:
    """Fix common PDF ligatures and hyphenated line wraps while preserving paragraph structure."""
    if not text:
        return ""
    replacements = {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00ad": "",
        "\x01": "−",
    }
    for k, v in replacements.items():
        text = text.replace(k, v)
    # Rejoin hyphenated line breaks like "homeo-\nstasis" -> "homeostasis"
    text = re.sub(r"([a-z])-\s*\n\s*([a-z])", r"\1\2", text)
    return text.strip()


def normalize_supp_id(raw_label: str) -> str:
    m = re.search(r"(S?\d+)", raw_label, re.IGNORECASE)
    num = re.sub(r"[^0-9]", "", m.group(1)) if m else "1"
    if "extended" in raw_label.lower():
        return f"ed-fig-{num}", f"Extended Data Fig. {num}"
    return f"fig-S{num}", f"Figure S{num}"


def _collect_page_graphic_rects(page: pymupdf.Page) -> tuple[list[tuple], int, int]:
    """Return `(graphic_rects, bitmap_count, drawing_count)` for meaningful figure graphics on `page`."""
    pw, ph = page.rect.width, page.rect.height
    graphic_rects = []
    bitmap_count = 0
    drawing_count = 0
    try:
        for info in page.get_image_info(xrefs=True):
            bx0, by0, bx1, by1 = info["bbox"]
            if (bx1 - bx0) > 24 and (by1 - by0) > 24 and by0 < ph - 38:
                graphic_rects.append((bx0, by0, bx1, by1))
                bitmap_count += 1
    except Exception:
        pass

    try:
        for d in page.get_drawings():
            r = d.get("rect")
            if r and (r.width > 14 or r.height > 14) and r.y0 > 32 and r.y1 < ph - 36:
                if not (r.width > pw * 0.90 and r.height < 5):  # skip thin running header/footer rules
                    graphic_rects.append((r.x0, r.y0, r.x1, r.y1))
                    drawing_count += 1
    except Exception:
        pass

    return graphic_rects, bitmap_count, drawing_count


def _page_has_graphics(page: pymupdf.Page) -> bool:
    rects, bm_cnt, dr_cnt = _collect_page_graphic_rects(page)
    if bm_cnt >= 1:
        return True
    if dr_cnt >= 4:
        return True
    # Also accept 1+ large drawing box (e.g. Venn diagram / schematic)
    for x0, y0, x1, y1 in rects:
        if (x1 - x0) >= 80 and (y1 - y0) >= 60:
            return True
    return False


def _crop_figure_on_page(
    page: pymupdf.Page,
    caption_bbox: tuple | None,
    out_path: str,
    dpi: int = 200,
) -> bool:
    """
    Intelligently determine the graphic region on `page` associated with `caption_bbox`
    and save a clean 200-DPI PNG to `out_path`. Returns False if no real figure graphics exist.
    """
    pw, ph = page.rect.width, page.rect.height
    top_margin = 48.0 if ph > 650 else 24.0
    bottom_limit = ph - 36.0
    left_margin = max(28.0, pw * 0.055)
    right_limit = min(pw - 28.0, pw * 0.945)

    graphic_rects, _, _ = _collect_page_graphic_rects(page)
    if not graphic_rects:
        return False

    if caption_bbox:
        cx0, cy0, cx1, cy1 = caption_bbox
        above_rects = [r for r in graphic_rects if r[1] < cy0 - 2]
        below_rects = [r for r in graphic_rects if r[3] > cy1 + 2]
        # Prefer whichever side of the caption actually contains the graphics
        if above_rects and (cy0 > ph * 0.25 or not below_rects):
            y0 = max(top_margin, min(r[1] for r in above_rects) - 24)
            x0, x1 = max(20.0, left_margin - 8), min(pw - 20.0, right_limit + 8)
            y1 = max(y0 + 90, cy0 - 4)
        elif below_rects:
            y0 = max(top_margin, cy1 + 4)
            y1 = min(bottom_limit, max(r[3] for r in below_rects) + 22)
            x0, x1 = max(20.0, left_margin - 8), min(pw - 20.0, right_limit + 8)
        else:
            return False
    else:
        x0 = max(20.0, left_margin - 8)
        y0 = max(top_margin, min(r[1] for r in graphic_rects) - 22)
        x1 = min(pw - 20.0, right_limit + 8)
        y1 = min(bottom_limit, max(r[3] for r in graphic_rects) + 22)

    if (y1 - y0) < 60 or (x1 - x0) < 80:
        return False

    clip = pymupdf.Rect(x0, y0, x1, y1)
    pix = page.get_pixmap(clip=clip, dpi=dpi)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    pix.save(out_path)
    return True


def parse_paper_pdf(
    pdf_path: str,
    output_dir: str,
    supp_pdf_paths: list[str] | None = None,
    movie_files: list[dict] | None = None,
) -> dict:
    """
    Parse a scientific PDF (plus optional supplementary PDFs and movie files).
    Returns a structured dict ready for faithful section-by-section translation:
    {
      "metadata": { "title", "authors", "journal", "year", "doi", "page_count" },
      "graphical_abstract": { "image": "images/graphical_abstract.png" } | None,
      "main_figures": [ { "id": "fig-1", "num": "1", "label": "Figure 1", "image": "images/fig1.png", "caption_en": "...", "page": 3 }, ... ],
      "supp_figures": [ { "id": "fig-S1", "label": "Figure S1", "image": "images/figS1.png", "caption_en": "...", "page": 19 }, ... ],
      "supp_movies":  [ { "id": "movie-S1", "label": "Video S1", "file": "movies/..." | None, "caption_en": "..." }, ... ],
      "sections":     [ { "id": "sec-0", "heading": "...", "paragraphs": [...] }, ... ],
      "chunks":       [ { "chunk_id": 0, "title": "...", "text": "...", "fig_ids": [...] }, ... ]
    }
    """
    os.makedirs(output_dir, exist_ok=True)
    images_dir = os.path.join(output_dir, "images")
    os.makedirs(images_dir, exist_ok=True)

    doc = pymupdf.open(pdf_path)
    page_count = len(doc)

    # 1. Extract Metadata (Title, DOI, Year, Authors)
    meta_title = (doc.metadata.get("title") or "").strip()
    full_first_two_pages = "\n".join(doc[i].get_text("text") for i in range(min(2, page_count)))
    doi_match = DOI_PATTERN.search(full_first_two_pages)
    doi = doi_match.group(0).rstrip(".,;)") if doi_match else ""

    year_match = re.search(r"\b(199\d|20[0-3]\d)\b", full_first_two_pages)
    year = year_match.group(1) if year_match else ""

    journal = ""
    for j_cand in [
        "Cell Stem Cell", "Molecular Cell", "Developmental Cell", "Cancer Cell",
        "Nature Biotechnology", "Nature Neuroscience", "Nature Medicine",
        "Nature Genetics", "Nature Methods", "Nature Communications", "Nature Cell Biology",
        "Science Translational Medicine", "Science Immunology", "Science Advances",
        "Cell", "Nature", "Science", "Neuron", "Immunity", "PNAS", "eLife",
    ]:
        if re.search(rf"\b{re.escape(j_cand)}\b", full_first_two_pages):
            journal = j_cand
            break

    # Find largest font text on page 1 or 2 for Title if metadata title is missing/junk
    best_title = meta_title if (len(meta_title) > 12 and not meta_title.lower().endswith(".pdf")) else ""
    authors_guess = (doc.metadata.get("author") or "").strip()
    if not best_title:
        title_spans = []
        max_size = 0.0
        for p_idx in range(min(2, page_count)):
            d = doc[p_idx].get_text("dict")
            for b in d.get("blocks", []):
                if b.get("type") != 0:
                    continue
                for line in b.get("lines", []):
                    for s in line.get("spans", []):
                        txt = s.get("text", "").strip()
                        sz = s.get("size", 0)
                        if len(txt) > 4 and txt.lower() not in ("article", "letter", "research article", "report"):
                            if sz > max_size:
                                max_size = sz
            if max_size >= 14:
                for b in d.get("blocks", []):
                    if b.get("type") != 0:
                        continue
                    for line in b.get("lines", []):
                        for s in line.get("spans", []):
                            if abs(s.get("size", 0) - max_size) < 1.2:
                                title_spans.append(s.get("text", "").strip())
                if title_spans:
                    best_title = clean_pdf_text(" ".join(title_spans))
                    break
    if not best_title:
        best_title = os.path.splitext(os.path.basename(pdf_path))[0]

    # 2. Check for Graphical Abstract on Page 1
    graphical_abstract = None
    p0 = doc[0]
    p0_blocks = p0.get_text("blocks")
    for b in p0_blocks:
        if b[6] == 0 and "graphical abstract" in b[4].lower():
            p0_imgs = p0.get_image_info(xrefs=True)
            big_imgs = [im for im in p0_imgs if (im["bbox"][2] - im["bbox"][0]) > 120 and (im["bbox"][3] - im["bbox"][1]) > 120]
            if big_imgs:
                im_box = big_imgs[0]["bbox"]
                ga_path = os.path.join(images_dir, "graphical_abstract.png")
                pix = p0.get_pixmap(clip=pymupdf.Rect(im_box[0] - 4, im_box[1] - 4, im_box[2] + 4, im_box[3] + 4), dpi=200)
                pix.save(ga_path)
                graphical_abstract = {"image": "images/graphical_abstract.png"}
            break

    # 3. Walk all pages and blocks: extract Main Figures, Supp Figures, Body Sections, and Skip unwanted sections
    main_figures: list[dict] = []
    supp_figures: list[dict] = []
    seen_main_figs: dict[str, dict] = {}
    seen_supp_figs: dict[str, dict] = {}

    sections: list[dict] = []
    current_section = {"id": "sec-front", "heading": "Front Matter & Overview", "paragraphs": []}
    sections.append(current_section)

    in_skip_section = False
    in_supp_section = False
    pending_caption_target = None  # reference to last figure dict if "(legend continued on next page)"

    all_raw_text_for_movies = []

    for pno in range(page_count):
        page = doc[pno]
        pw, ph = page.rect.width, page.rect.height
        raw_page_txt = page.get_text("text")
        all_raw_text_for_movies.append(raw_page_txt)

        blocks = page.get_text("blocks")
        # Sort top-to-bottom, respecting two-column reading order on text pages!
        # Detect if page has 2 columns of body text:
        mid_x = pw / 2.0
        left_blocks = []
        right_blocks = []
        spanning_blocks = []

        for b in blocks:
            if b[6] != 0:
                continue
            x0, y0, x1, y1, raw_txt, bno, btype = b
            # Skip running headers & footers (page numbers, journal citation lines at very top/bottom)
            if y0 < 26 or y0 > ph - 32:
                continue
            txt = clean_pdf_text(raw_txt)
            if not txt:
                continue
            if x0 < mid_x - 20 and x1 > mid_x + 40:
                spanning_blocks.append((x0, y0, x1, y1, txt))
            elif x1 <= mid_x + 25:
                left_blocks.append((x0, y0, x1, y1, txt))
            else:
                right_blocks.append((x0, y0, x1, y1, txt))

        # Order: spanning blocks at top -> left column -> right column -> spanning blocks at bottom (like full-width figure legends!)
        top_span = sorted([b for b in spanning_blocks if b[1] < ph * 0.45], key=lambda item: item[1])
        bot_span = sorted([b for b in spanning_blocks if b[1] >= ph * 0.45], key=lambda item: item[1])
        left_col = sorted(left_blocks, key=lambda item: item[1])
        right_col = sorted(right_blocks, key=lambda item: item[1])
        ordered_blocks = top_span + left_col + right_col + bot_span

        # Check if this is predominantly a Figure plate page (lots of tiny axis labels + a figure caption)
        has_fig_caption_on_page = any(
            SUPP_FIG_CAPTION_START.match(b[4]) or MAIN_FIG_CAPTION_START.match(b[4])
            for b in ordered_blocks
        )
        short_label_count = sum(1 for b in ordered_blocks if len(b[4]) < 32)
        is_figure_plate_page = has_fig_caption_on_page or (
            short_label_count >= 10 and sum(len(b[4]) for b in ordered_blocks if len(b[4]) >= 80) < 900
        )

        page_has_gfx = _page_has_graphics(page)
        long_text_chars = sum(len(b[4]) for b in ordered_blocks if len(b[4]) >= 80)

        # Handle standalone Figure plate pages (either explicit "legend on next page" OR graphic-heavy page with little text and no caption!)
        if not has_fig_caption_on_page and page_has_gfx:
            joined_lower = raw_page_txt.lower()
            if "legend on next page" in joined_lower or long_text_chars < 350:
                plate_tmp = os.path.join(images_dir, f"_plate_p{pno+1}.png")
                if _crop_figure_on_page(page, None, plate_tmp):
                    pending_caption_target = {
                        "pending_plate_image": f"images/_plate_p{pno+1}.png",
                        "plate_file": plate_tmp,
                        "page": pno + 1,
                    }
                if is_figure_plate_page or long_text_chars < 350:
                    continue

        if is_figure_plate_page and not has_fig_caption_on_page:
            continue

        for x0, y0, x1, y1, txt in ordered_blocks:
            first_line = txt.split("\n", 1)[0].strip()

            # A) Check if this block starts a Supplementary / Extended Data Figure Caption
            supp_m = SUPP_FIG_CAPTION_START.match(txt)
            has_pending_plate = isinstance(pending_caption_target, dict) and "pending_plate_image" in pending_caption_target
            if supp_m and len(txt) > 35 and (page_has_gfx or has_pending_plate):
                label_part = supp_m.group(1).strip()
                s_id, s_label = normalize_supp_id(label_part)
                img_rel = f"images/{s_id.replace('-', '')}.png"
                img_abs = os.path.join(output_dir, img_rel)
                cropped_ok = False
                if has_pending_plate and not page_has_gfx:
                    os.replace(pending_caption_target["plate_file"], img_abs)
                    fig_page = pending_caption_target["page"]
                    cropped_ok = True
                    pending_caption_target = None
                else:
                    cropped_ok = _crop_figure_on_page(page, (x0, y0, x1, y1), img_abs)
                    fig_page = pno + 1
                    if not cropped_ok and has_pending_plate:
                        os.replace(pending_caption_target["plate_file"], img_abs)
                        fig_page = pending_caption_target["page"]
                        cropped_ok = True
                        pending_caption_target = None

                clean_cap = re.sub(r"\(legend continued on next page\)", "", txt, flags=re.IGNORECASE).strip()
                if s_id not in seen_supp_figs:
                    fig_entry = {
                        "id": s_id,
                        "label": s_label,
                        "image": img_rel if (cropped_ok and os.path.exists(img_abs)) else None,
                        "caption_en": clean_cap,
                        "page": fig_page,
                    }
                    seen_supp_figs[s_id] = fig_entry
                    supp_figures.append(fig_entry)
                else:
                    if not seen_supp_figs[s_id].get("image") and cropped_ok and os.path.exists(img_abs):
                        seen_supp_figs[s_id]["image"] = img_rel
                        seen_supp_figs[s_id]["page"] = fig_page
                    seen_supp_figs[s_id]["caption_en"] += "\n" + clean_cap
                pending_caption_target = seen_supp_figs[s_id] if "continued on next page" in txt.lower() else None
                continue

            # B) Check if this block starts a Main Figure Caption (must have graphics on this page or pending plate!)
            main_m = MAIN_FIG_CAPTION_START.match(txt)
            if main_m and not in_supp_section and len(txt) > 35 and (page_has_gfx or has_pending_plate):
                f_num = main_m.group(1)
                f_id = f"fig-{f_num}"
                img_rel = f"images/fig{f_num}.png"
                img_abs = os.path.join(output_dir, img_rel)
                already_has_img = f_id in seen_main_figs and bool(seen_main_figs[f_id].get("image"))
                cropped_ok = already_has_img
                fig_page = seen_main_figs[f_id]["page"] if already_has_img else (pno + 1)
                if not already_has_img:
                    if has_pending_plate and not page_has_gfx:
                        os.replace(pending_caption_target["plate_file"], img_abs)
                        fig_page = pending_caption_target["page"]
                        cropped_ok = True
                        pending_caption_target = None
                    else:
                        cropped_ok = _crop_figure_on_page(page, (x0, y0, x1, y1), img_abs)
                        if not cropped_ok and has_pending_plate:
                            os.replace(pending_caption_target["plate_file"], img_abs)
                            fig_page = pending_caption_target["page"]
                            cropped_ok = True
                            pending_caption_target = None

                clean_cap = re.sub(r"\(legend continued on next page\)", "", txt, flags=re.IGNORECASE).strip()
                if f_id not in seen_main_figs:
                    fig_entry = {
                        "id": f_id,
                        "num": f_num,
                        "label": f"Figure {f_num}",
                        "image": img_rel if (cropped_ok and os.path.exists(img_abs)) else None,
                        "caption_en": clean_cap,
                        "caption_zh": "",
                        "page": fig_page,
                    }
                    seen_main_figs[f_id] = fig_entry
                    main_figures.append(fig_entry)
                else:
                    seen_main_figs[f_id]["caption_en"] += "\n" + clean_cap
                pending_caption_target = seen_main_figs[f_id] if "continued on next page" in txt.lower() else None
                continue

            # C) Check if this block is a continuation of a multi-page Figure Legend (e.g. starting with "(B) ..." or "(D) ...")
            if pending_caption_target and isinstance(pending_caption_target, dict) and "caption_en" in pending_caption_target:
                if re.match(r"^\([A-Z]\)\s+", txt) or y0 > ph * 0.72:
                    clean_cont = re.sub(r"\(legend continued on next page\)", "", txt, flags=re.IGNORECASE).strip()
                    pending_caption_target["caption_en"] += "\n" + clean_cont
                    if "continued on next page" not in txt.lower() and y0 > ph * 0.75:
                        pass
                    continue
                else:
                    pending_caption_target = None

            # If this whole page is a figure plate, ignore tiny axis labels ("0.0", "20um", "ns", "*")
            if is_figure_plate_page and len(txt) < 95:
                continue

            # D) Check Section Headings (Skip vs Supp vs Main)
            if len(txt) < 110 and "\n" not in txt:
                if SUPP_SECTION_HEADING_PATTERNS.match(txt):
                    in_supp_section = True
                    in_skip_section = False
                    continue
                if SKIP_HEADING_PATTERNS.match(txt):
                    in_skip_section = True
                    continue
                if MAIN_SECTION_HEADING_PATTERNS.match(txt):
                    in_skip_section = False
                    in_supp_section = False
                    current_section = {
                        "id": f"sec-{len(sections)}",
                        "heading": txt,
                        "paragraphs": [],
                    }
                    sections.append(current_section)
                    continue

            # Also handle blocks where heading is on line 1 and paragraph starts on line 2
            if "\n" in txt:
                line1, rest = txt.split("\n", 1)
                line1_s = line1.strip()
                if len(line1_s) < 90:
                    if SKIP_HEADING_PATTERNS.match(line1_s):
                        in_skip_section = True
                        continue
                    if SUPP_SECTION_HEADING_PATTERNS.match(line1_s):
                        in_supp_section = True
                        in_skip_section = False
                        continue
                    if MAIN_SECTION_HEADING_PATTERNS.match(line1_s):
                        in_skip_section = False
                        in_supp_section = False
                        current_section = {
                            "id": f"sec-{len(sections)}",
                            "heading": line1_s,
                            "paragraphs": [rest.strip()] if rest.strip() else [],
                        }
                        sections.append(current_section)
                        continue

            if in_skip_section or in_supp_section:
                continue

            # Filter out tiny stray margin artifacts or copyright lines
            if len(txt) < 18 and not re.match(r"^[A-Z][A-Za-z0-9\s\-]{3,}$", txt):
                continue
            if re.search(r"Elsevier Inc\.|All rights reserved|https?://doi\.org/", txt) and len(txt) < 140:
                continue

            current_section["paragraphs"].append(txt)

    doc.close()

    # 4. Parse any additional uploaded Supplementary PDF files (e.g. mmc1.pdf)
    if supp_pdf_paths:
        for spath in supp_pdf_paths:
            if not os.path.exists(spath):
                continue
            sdoc = pymupdf.open(spath)
            for spno in range(len(sdoc)):
                spage = sdoc[spno]
                raw_stxt = spage.get_text("text")
                all_raw_text_for_movies.append(raw_stxt)
                for b in spage.get_text("blocks"):
                    if b[6] != 0:
                        continue
                    btxt = clean_pdf_text(b[4])
                    sm = SUPP_FIG_CAPTION_START.match(btxt)
                    if sm and len(btxt) > 25:
                        label_part = btxt.split(".", 1)[0] if "." in btxt[:35] else btxt[:25]
                        s_id, s_label = normalize_supp_id(label_part)
                        if s_id in seen_supp_figs:
                            continue
                        img_rel = f"images/{s_id.replace('-', '')}_supp.png"
                        img_abs = os.path.join(output_dir, img_rel)
                        _crop_figure_on_page(spage, (b[0], b[1], b[2], b[3]), img_abs)
                        entry = {
                            "id": s_id,
                            "label": s_label,
                            "image": img_rel if os.path.exists(img_abs) else None,
                            "caption_en": btxt,
                            "page": spno + 1,
                        }
                        seen_supp_figs[s_id] = entry
                        supp_figures.append(entry)
            sdoc.close()

    # 5. Extract Supplementary Movie / Video Captions & pair with uploaded movie files (if any)
    combined_raw = clean_pdf_text("\n".join(all_raw_text_for_movies))
    supp_movies_map: dict[str, dict] = {}
    for m in MOVIE_CAPTION_PATTERN.finditer(combined_raw):
        cap = m.group(1).strip()
        head_m = re.match(r"((?:Supplementary\s+|Supplemental\s+)?(?:Video|Movie)\s*S?(\d+))", cap, re.IGNORECASE)
        if head_m:
            num = head_m.group(2)
            vid_key = f"video-S{num}"
            supp_movies_map[vid_key] = {
                "id": vid_key,
                "num": num,
                "label": head_m.group(1),
                "file": None,
                "caption_en": cap,
            }

    # Also detect inline Video S1 / Movie S1 mentions if standalone video legends were hosted online-only
    for inline_m in re.finditer(r"\b(Video|Movie)\s*(S?\d+)\b", combined_raw, re.IGNORECASE):
        vtype, vnum = inline_m.group(1).capitalize(), inline_m.group(2).upper()
        num_digits = re.sub(r"[^0-9]", "", vnum)
        vid_key = f"video-S{num_digits}"
        if vid_key not in supp_movies_map:
            # Grab surrounding sentence as context caption
            start_i = max(0, inline_m.start() - 120)
            end_i = min(len(combined_raw), inline_m.end() + 160)
            snippet = combined_raw[start_i:end_i].replace("\n", " ").strip()
            supp_movies_map[vid_key] = {
                "id": vid_key,
                "num": num_digits,
                "label": f"{vtype} {vnum}",
                "file": None,
                "caption_en": f"Referenced in paper: \"...{snippet}...\""
                + (f" (Online multimedia at https://doi.org/{doi})" if doi else ""),
            }

    # Pair uploaded movie files (e.g. mmc2.mp4, Video_S1.mp4)
    if movie_files:
        unmatched_movies = []
        for mf in movie_files:
            fname = mf["filename"]
            rel_path = mf["rel_path"]
            num_m = re.search(r"(\d+)", fname)
            matched = False
            if num_m:
                cand_key = f"video-S{num_m.group(1)}"
                if cand_key in supp_movies_map and not supp_movies_map[cand_key]["file"]:
                    supp_movies_map[cand_key]["file"] = rel_path
                    matched = True
            if not matched:
                unmatched_movies.append(mf)
        for idx, mf in enumerate(unmatched_movies, start=1):
            vid_key = f"uploaded-movie-{idx}"
            supp_movies_map[vid_key] = {
                "id": vid_key,
                "num": str(idx),
                "label": mf["filename"],
                "file": mf["rel_path"],
                "caption_en": f"Uploaded supplementary movie file: {mf['filename']}",
            }

    supp_movies = sorted(supp_movies_map.values(), key=lambda x: int(x["num"]) if str(x["num"]).isdigit() else 999)

    # 6. Clean empty sections & build optimal ~4,200-char chunks for faithful word-for-word translation
    non_empty_sections = [s for s in sections if s["paragraphs"]]
    chunks = []
    MAX_CHARS = 4200

    for sec in non_empty_sections:
        buf = []
        buf_len = 0
        part_idx = 1
        for p in sec["paragraphs"]:
            if buf_len + len(p) > MAX_CHARS and buf:
                chunk_txt = "\n\n".join(buf)
                chunks.append({
                    "chunk_id": len(chunks),
                    "section_heading": sec["heading"],
                    "part": part_idx,
                    "text": f"## {sec['heading']}" + (f" (Part {part_idx})" if part_idx > 1 else "") + "\n\n" + chunk_txt
                    if part_idx == 1
                    else chunk_txt,
                })
                buf = [p]
                buf_len = len(p)
                part_idx += 1
            else:
                buf.append(p)
                buf_len += len(p)
        if buf:
            chunk_txt = "\n\n".join(buf)
            chunks.append({
                "chunk_id": len(chunks),
                "section_heading": sec["heading"],
                "part": part_idx,
                "text": (f"## {sec['heading']}\n\n" + chunk_txt) if part_idx == 1 else chunk_txt,
            })

    return {
        "metadata": {
            "title": best_title,
            "authors": authors_guess,
            "journal": journal,
            "year": year,
            "doi": doi,
            "page_count": page_count,
        },
        "graphical_abstract": graphical_abstract,
        "main_figures": main_figures,
        "supp_figures": supp_figures,
        "supp_movies": supp_movies,
        "sections": non_empty_sections,
        "chunks": chunks,
    }
