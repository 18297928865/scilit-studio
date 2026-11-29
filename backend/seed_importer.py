"""
Imports the user's previously translated PhD Journal Club papers from scratch/
into `phd-lit-studio/library/` so the Zotero-style library is richly populated
right out of the box (both locally and on GitHub Pages!).
"""

import os
import re
import json
import shutil


SCRATCH_ROOT = r"C:\Users\20855\.gemini\antigravity\scratch"


SEED_SOURCES = [
    {
        "id": "marsh-2018-cell-skin-fibroblast",
        "src_dir": os.path.join(SCRATCH_ROOT, "skin-fibroblast-homeostasis"),
        "title_zh": "位置稳定性与膜占据定义体内皮肤成纤维细胞稳态",
        "title_en": "Positional Stability and Membrane Occupancy Define Skin Fibroblast Homeostasis In Vivo",
        "authors": "Edward Marsh, David G. Gonzalez, Elizabeth A. Lathrop, Jonathan Boucher, Valentina Greco*",
        "journal": "Cell",
        "year": "2018",
        "doi": "10.1016/j.cell.2018.10.013",
        "collection": "皮肤与干细胞稳态",
        "tags": ["双光子活体成像", "成纤维细胞", "Rac1", "衰老", "Cell"],
        "starred": True,
        "added_at": "2026-11-19T20:29:00+08:00",
        "github_url": "https://18297928865.github.io/skin-fibroblast-homeostasis-cell2018/",
    },
    {
        "id": "harwell-2015-neuron-interneuron",
        "src_dir": os.path.join(SCRATCH_ROOT, "harwell-2015-interneuron-clonal-dispersion"),
        "title_zh": "克隆相关抑制性中间神经元的广泛分散与多样性",
        "title_en": "Wide Dispersion and Diversity of Clonally Related Inhibitory Interneurons",
        "authors": "Corey C. Harwell*, Luis C. Fuentealba, Arturo Alvarez-Buylla, Constance L. Cepko, Arnold R. Kriegstein",
        "journal": "Neuron",
        "year": "2015",
        "doi": "10.1016/j.neuron.2015.07.030",
        "collection": "神经发育与环路",
        "tags": ["逆转录病毒条形码", "中间神经元", "克隆谱系", "Neuron"],
        "starred": True,
        "added_at": "2026-11-19T20:14:00+08:00",
        "github_url": "https://18297928865.github.io/harwell-2015-interneuron-clonal-dispersion/",
    },
    {
        "id": "scn-cck-circadian-clock",
        "src_dir": os.path.join(SCRATCH_ROOT, "scn-cck-circadian-clock-translation"),
        "title_zh": "视交叉上核（SCN）CCK 神经元与昼夜节律调控机制全文精译",
        "title_en": "SCN CCK Neurons in Mammalian Circadian Clock Regulation",
        "authors": "Circadian Neurobiology Research Group",
        "journal": "Neuron / Cell Press",
        "year": "2023",
        "doi": "",
        "collection": "睡眠与昼夜节律",
        "tags": ["昼夜节律", "SCN", "CCK神经元", "组会汇报"],
        "starred": False,
        "added_at": "2026-10-24T12:14:00+08:00",
        "github_url": "https://18297928865.github.io/scn-cck-circadian-clock-translation/",
    },
    {
        "id": "tcip-cancer-drivers-nature",
        "src_dir": os.path.join(SCRATCH_ROOT, "tcip-cancer-drivers-nature-report"),
        "title_zh": "转录/表观遗传诱导化学接近性（TCIPs）重编程癌症驱动因子",
        "title_en": "Transcriptional/Epigenetic Chemical Inducers of Proximity (TCIPs) Rewire Cancer Drivers",
        "authors": "Gerald R. Crabtree & Nathanael S. Gray Labs",
        "journal": "Nature",
        "year": "2023",
        "doi": "10.1038/s41586-023-06348-2",
        "collection": "化学生物学与肿瘤",
        "tags": ["TCIP", "双功能分子", "BCL6", "Nature"],
        "starred": True,
        "added_at": "2026-10-23T22:32:00+08:00",
        "github_url": "https://18297928865.github.io/tcip-cancer-drivers-nature-report/",
    },
]


def _extract_main_body_from_html(html_str: str, paper_id: str) -> str:
    """Extract `<main>` inner HTML and rewrite relative image paths to `library/<paper_id>/...`."""
    m = re.search(r"<main[^>]*>([\s\S]*?)</main>", html_str, re.IGNORECASE)
    if m:
        body = m.group(1)
    else:
        bm = re.search(r"<body[^>]*>([\s\S]*?)</body>", html_str, re.IGNORECASE)
        body = bm.group(1) if bm else html_str

    # Remove inline <script> tags inside extracted body
    body = re.sub(r"<script[\s\S]*?</script>", "", body, flags=re.IGNORECASE)

    # Rewrite relative image src="./figures/..." or src="images/..." -> src="library/<paper_id>/..."
    def _rewrite_src(match):
        prefix, quote, path = match.group(1), match.group(2), match.group(3)
        if path.startswith(("http://", "https://", "data:", "library/")):
            return match.group(0)
        clean_p = path.lstrip("./")
        return f"{prefix}{quote}library/{paper_id}/{clean_p}{quote}"

    body = re.sub(r'(\bsrc=)(["\'])([^"\']+)\2', _rewrite_src, body)
    return body.strip()


def build_seed_library(studio_root: str) -> list[dict]:
    lib_root = os.path.join(studio_root, "library")
    os.makedirs(lib_root, exist_ok=True)
    catalog = []

    for item in SEED_SOURCES:
        src_dir = item["src_dir"]
        index_html = os.path.join(src_dir, "index.html")
        if not os.path.exists(index_html):
            continue

        pid = item["id"]
        dest_dir = os.path.join(lib_root, pid)
        os.makedirs(dest_dir, exist_ok=True)

        # Copy image folders (images/ or figures/ or downloaded_figures/ or root .png/.svg)
        fig_count = 0
        supp_count = 0
        for sub in ("images", "figures", "downloaded_figures"):
            s_sub = os.path.join(src_dir, sub)
            if os.path.isdir(s_sub):
                d_sub = os.path.join(dest_dir, sub)
                shutil.copytree(s_sub, d_sub, dirs_exist_ok=True)
                for fn in os.listdir(d_sub):
                    if fn.lower().endswith((".png", ".jpg", ".jpeg", ".svg", ".webp")):
                        if re.search(r"(figS|ed_|supp)", fn, re.IGNORECASE):
                            supp_count += 1
                        else:
                            fig_count += 1

        for fn in os.listdir(src_dir):
            if fn.lower().endswith((".png", ".svg")) and os.path.isfile(os.path.join(src_dir, fn)):
                shutil.copy2(os.path.join(src_dir, fn), os.path.join(dest_dir, fn))
                fig_count += 1

        with open(index_html, "r", encoding="utf-8", errors="ignore") as f:
            raw_html = f.read()

        body_html = _extract_main_body_from_html(raw_html, pid)

        # Special enhancement for Marsh 2018 Cell: also attach verbatim English captions for Supp Figs S1-S6 & Videos S1-S5!
        supp_movies = []
        if pid == "marsh-2018-cell-skin-fibroblast":
            supp_movies = [
                {
                    "id": "video-S1",
                    "label": "Video S1",
                    "file": None,
                    "caption_en": "Video S1. Live Imaged Z Stack of Mouse Paw Dermis, Related to Figure 1. Live imaged Z stack of live mouse paw dermis of PDGFRα-H2BGFP; mTmG spanning epidermis, upper dermis, lower dermis, down to skeletal muscle.",
                },
                {
                    "id": "video-S2",
                    "label": "Video S2",
                    "file": None,
                    "caption_en": "Video S2. Time-Lapse Movie of Membrane-GFP Upper Dermal Fibroblast, Related to Figure 2. Rapidly growing and shrinking secondary membrane protrusions emerging from a positionally stable fibroblast cell body.",
                },
                {
                    "id": "video-S3",
                    "label": "Video S3",
                    "file": None,
                    "caption_en": "Video S3. Time-Lapse Movie of Dermal Fibroblast Membrane Dynamics, Related to Figure 2. Widespread dynamic membrane activity around the periphery of native dermal fibroblasts in vivo.",
                },
                {
                    "id": "video-S4",
                    "label": "Video S4",
                    "file": None,
                    "caption_en": "Video S4. Full Z Stack of Non-remodeling Hairy Ear Tip Skin, Related to Figure 5.",
                },
                {
                    "id": "video-S5",
                    "label": "Video S5",
                    "file": None,
                    "caption_en": "Video S5. Full Z Stack of Actively Remodeling Hairy Skin during Anagen Hair Growth, Related to Figure 5.",
                },
            ]

        # Extract plain text snippet for search & AI context
        plain_text = re.sub(r"<[^>]+>", " ", body_html)
        plain_text = re.sub(r"\s+", " ", plain_text).strip()
        summary_preview = plain_text[:360] + "..." if len(plain_text) > 360 else plain_text

        paper_data = {
            "id": pid,
            "title_zh": item["title_zh"],
            "title_en": item["title_en"],
            "authors": item["authors"],
            "journal": item["journal"],
            "year": item["year"],
            "doi": item["doi"],
            "collection": item["collection"],
            "tags": item["tags"],
            "starred": item["starred"],
            "status": "completed",
            "added_at": item["added_at"],
            "github_url": item["github_url"],
            "fig_count": fig_count,
            "supp_count": supp_count,
            "movie_count": len(supp_movies),
            "summary_preview": summary_preview,
            "rendered_html": body_html,
            "supp_movies": supp_movies,
            "ai_context": plain_text[:28000],
        }

        with open(os.path.join(dest_dir, "paper.json"), "w", encoding="utf-8") as pf:
            json.dump(paper_data, pf, ensure_ascii=False, indent=2)

        # Lightweight metadata entry for catalog.json
        cat_entry = {k: v for k, v in paper_data.items() if k not in ("rendered_html", "ai_context")}
        cat_entry["data_url"] = f"library/{pid}/paper.json"
        catalog.append(cat_entry)

    with open(os.path.join(lib_root, "catalog.json"), "w", encoding="utf-8") as cf:
        json.dump(catalog, cf, ensure_ascii=False, indent=2)

    return catalog


if __name__ == "__main__":
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cat = build_seed_library(here)
    print(f"Imported {len(cat)} seed papers:", [c["id"] for c in cat])
