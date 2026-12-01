"""
Automatic Scholarly Full-Text PDF Resolver & Downloader (`backend/pdf_fetcher.py`)
- Resolves missing DOI from paper title via OpenAlex & Crossref (strict title similarity check)
- Aggregates candidate PDF URLs from:
  1. Unpaywall API (`oa_locations`, repository & publisher OA PDFs)
  2. OpenAlex Works API (`best_oa_location` & all `locations[].pdf_url`)
  3. Semantic Scholar Graph API (`openAccessPdf` & `externalIds.ArXiv` / `DOI`)
  4. Crossref Works API (`link` entries with `application/pdf`)
  5. Canonical Preprint & OA Publisher URLs (`export.arxiv.org`, `biorxiv.org`, `medrxiv.org`, `elifesciences.org`, `plos`, `nature`, `springer`)
- Strictly validates downloaded bytes (`%PDF-` magic header and size >= 8 KB) so HTML paywall/landing pages are never saved as corrupted PDFs.
- Never attempts to solve or bypass CAPTCHAs or access-control challenges; cleanly skips gated URLs and reports candidate links if no direct PDF is accessible.
"""

import re
import ssl
import time
import json
import urllib.parse
import urllib.request
import urllib.error
from typing import Optional

MAX_PDF_BYTES = 85 * 1024 * 1024  # 85 MB cap
MIN_PDF_BYTES = 8 * 1024          # 8 KB minimum for a valid academic PDF

API_HEADERS = {
    "User-Agent": "SciLitStudio/2.1 (Academic Literature Manager; mailto:scilit-studio@research.org)",
    "Accept": "application/json",
}

PDF_HEADERS = {
    "User-Agent": "SciLitStudio/2.1 (Academic Literature Manager; mailto:scilit-studio@research.org)",
    "Accept": "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5",
}


def _clean_doi(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", s, flags=re.I)
    s = re.sub(r"^doi:\s*", "", s, flags=re.I)
    return s.strip()


def _title_tokens(title: str) -> set[str]:
    words = re.findall(r"[a-z0-9]{3,}", (title or "").lower())
    stop = {"the", "and", "for", "with", "from", "that", "this", "into", "through", "between", "during", "using"}
    return {w for w in words if w not in stop}


def _titles_match(t1: str, t2: str) -> bool:
    s1, s2 = _title_tokens(t1), _title_tokens(t2)
    if not s1 or not s2:
        return False
    inter = len(s1 & s2)
    union = len(s1 | s2)
    overlap_min = inter / max(1, min(len(s1), len(s2)))
    jaccard = inter / max(1, union)
    return jaccard >= 0.58 or (len(s1) >= 4 and overlap_min >= 0.78)


def _http_get_json(url: str, timeout: float = 10.0) -> Optional[dict]:
    try:
        req = urllib.request.Request(url, headers=API_HEADERS)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode("utf-8", errors="replace"))
    except Exception:
        return None
    return None


def _normalize_candidate_pdf_url(url: str) -> str:
    u = (url or "").strip()
    if not u or not u.startswith(("http://", "https://")):
        return ""
    # Use arXiv's dedicated programmatic mirror export.arxiv.org to avoid TLS throttling
    u = re.sub(r"^https?://(?:www\.)?arxiv\.org/pdf/", "https://export.arxiv.org/pdf/", u, flags=re.I)
    if "export.arxiv.org/pdf/" in u and not u.lower().endswith(".pdf"):
        u = u + ".pdf"
    return u


def resolve_doi_from_title(title: str) -> tuple[str, list[dict]]:
    """Resolve missing DOI (and initial OA PDF candidates) from an English paper title."""
    t = (title or "").strip()
    if len(t) < 8:
        return "", []

    candidates: list[dict] = []

    # 1. OpenAlex title search
    oa_url = f"https://api.openalex.org/works?search={urllib.parse.quote(t)}&per-page=5"
    oa_data = _http_get_json(oa_url, timeout=10.0)
    if oa_data:
        for item in oa_data.get("results") or []:
            cand_title = item.get("display_name") or item.get("title") or ""
            if _titles_match(t, cand_title):
                found_doi = _clean_doi(item.get("doi") or "")
                best_oa = (item.get("best_oa_location") or {}).get("pdf_url")
                if best_oa:
                    candidates.append({"source": "OpenAlex", "url": best_oa})
                for loc in item.get("locations") or []:
                    if loc.get("pdf_url"):
                        candidates.append({"source": "OpenAlex Repository", "url": loc["pdf_url"]})
                if found_doi:
                    return found_doi, candidates

    # 2. Crossref bibliographic search fallback
    cr_url = f"https://api.crossref.org/works?query.bibliographic={urllib.parse.quote(t)}&rows=3"
    cr_data = _http_get_json(cr_url, timeout=10.0)
    if cr_data:
        for item in (cr_data.get("message") or {}).get("items") or []:
            titles = item.get("title") or []
            cand_title = titles[0] if titles else ""
            if _titles_match(t, cand_title):
                found_doi = _clean_doi(item.get("DOI") or "")
                if found_doi:
                    return found_doi, candidates

    return "", candidates


def discover_pdf_candidates(doi: str = "", title: str = "") -> tuple[str, list[dict]]:
    """
    Discover ordered candidate PDF URLs for a paper by DOI and/or Title.
    Returns (resolved_doi, [{"source": str, "url": str}, ...]).
    """
    clean_doi = _clean_doi(doi)
    raw_candidates: list[dict] = []

    if not clean_doi and title:
        clean_doi, title_cands = resolve_doi_from_title(title)
        raw_candidates.extend(title_cands)

    if clean_doi:
        q_doi = urllib.parse.quote(clean_doi, safe="")

        # 1. Unpaywall (prioritize open repositories first as they rarely block programmatic HTTP)
        up = _http_get_json(f"https://api.unpaywall.org/v2/{q_doi}?email=scilit-studio@research.org", timeout=10.0)
        if up:
            oa_locs = up.get("oa_locations") or []
            # Repositories first (arXiv, bioRxiv, institutional repos, EuropePMC, Zenodo), then publishers
            repo_locs = [l for l in oa_locs if l.get("host_type") == "repository" and l.get("url_for_pdf")]
            pub_locs = [l for l in oa_locs if l.get("host_type") != "repository" and l.get("url_for_pdf")]
            for loc in repo_locs:
                raw_candidates.append({"source": "Unpaywall (Repository OA)", "url": loc["url_for_pdf"]})
            best = (up.get("best_oa_location") or {}).get("url_for_pdf")
            if best:
                raw_candidates.append({"source": "Unpaywall (Best OA)", "url": best})
            for loc in pub_locs:
                raw_candidates.append({"source": "Unpaywall (Publisher OA)", "url": loc["url_for_pdf"]})

        # 2. OpenAlex
        oa = _http_get_json(f"https://api.openalex.org/works/https://doi.org/{q_doi}", timeout=10.0)
        if oa:
            for loc in oa.get("locations") or []:
                src_type = ((loc.get("source") or {}).get("type") or "").lower()
                if loc.get("pdf_url") and src_type == "repository":
                    raw_candidates.append({"source": "OpenAlex (Repository)", "url": loc["pdf_url"]})
            best_oa = (oa.get("best_oa_location") or {}).get("pdf_url")
            if best_oa:
                raw_candidates.append({"source": "OpenAlex (Best OA)", "url": best_oa})
            for loc in oa.get("locations") or []:
                if loc.get("pdf_url"):
                    raw_candidates.append({"source": "OpenAlex", "url": loc["pdf_url"]})

        # 3. Semantic Scholar Graph API (great for openAccessPdf + ArXiv counterpart of published papers!)
        s2 = _http_get_json(
            f"https://api.semanticscholar.org/graph/v1/paper/DOI:{q_doi}?fields=openAccessPdf,externalIds,title",
            timeout=9.0,
        )
        if s2:
            ext = s2.get("externalIds") or {}
            arxiv_id = ext.get("ArXiv")
            if arxiv_id:
                raw_candidates.append({"source": "arXiv Mirror", "url": f"https://export.arxiv.org/pdf/{arxiv_id}.pdf"})
            oa_pdf = (s2.get("openAccessPdf") or {}).get("url")
            if oa_pdf:
                raw_candidates.append({"source": "Semantic Scholar OA", "url": oa_pdf})

        # 4. Crossref direct PDF links
        cr = _http_get_json(f"https://api.crossref.org/works/{q_doi}", timeout=9.0)
        if cr:
            msg = cr.get("message") or {}
            for lk in msg.get("link") or []:
                ct = (lk.get("content-type") or "").lower()
                u = lk.get("URL") or ""
                if u and ("pdf" in ct or u.lower().endswith(".pdf")):
                    raw_candidates.append({"source": "Crossref Direct Link", "url": u})

        # 5. Canonical Preprint & OA Publisher patterns
        low_doi = clean_doi.lower()
        m_arxiv = re.search(r"10\.48550/arxiv\.([0-9]+\.[0-9]+)", low_doi)
        if m_arxiv:
            raw_candidates.insert(0, {"source": "arXiv Direct", "url": f"https://export.arxiv.org/pdf/{m_arxiv.group(1)}.pdf"})
        if low_doi.startswith("10.1101/"):
            raw_candidates.insert(0, {"source": "bioRxiv Direct", "url": f"https://www.biorxiv.org/content/{clean_doi}.full.pdf"})
            raw_candidates.append({"source": "medRxiv Direct", "url": f"https://www.medrxiv.org/content/{clean_doi}.full.pdf"})
        m_elife = re.match(r"^10\.7554/elife\.(\d+)", low_doi)
        if m_elife:
            eid = m_elife.group(1)
            for ver in ("v2", "v1", "v3"):
                raw_candidates.append({"source": "eLife CDN", "url": f"https://cdn.elifesciences.org/articles/{eid}/elife-{eid}-{ver}.pdf"})
        if low_doi.startswith("10.1371/journal."):
            raw_candidates.append({"source": "PLOS Direct", "url": f"https://journals.plos.org/plosone/article/file?id={clean_doi}&type=printable"})
        if low_doi.startswith("10.1038/"):
            suf = clean_doi.split("/", 1)[1]
            raw_candidates.append({"source": "Nature Direct", "url": f"https://www.nature.com/articles/{suf}.pdf"})
        if low_doi.startswith(("10.1007/", "10.1186/")):
            raw_candidates.append({"source": "Springer/BMC Direct", "url": f"https://link.springer.com/content/pdf/{urllib.parse.quote(clean_doi, safe='/')}.pdf"})

    # Deduplicate while preserving priority order
    deduped: list[dict] = []
    seen = set()
    for item in raw_candidates:
        norm = _normalize_candidate_pdf_url(item.get("url", ""))
        if norm and norm not in seen:
            seen.add(norm)
            deduped.append({"source": item["source"], "url": norm})

    return clean_doi, deduped


def _try_download_pdf_bytes(url: str, timeout: float = 22.0) -> Optional[bytes]:
    """Download from `url` and verify it is a genuine `%PDF-` document."""
    ctx = ssl.create_default_context()
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=PDF_HEADERS)
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                if resp.status != 200:
                    return None
                # Read first 1 KB to immediately reject HTML pages without wasting bandwidth!
                head = resp.read(1024)
                if not head:
                    return None
                stripped = head.lstrip()
                if not stripped.startswith(b"%PDF-"):
                    return None
                chunks = [head]
                total = len(head)
                while True:
                    buf = resp.read(65536)
                    if not buf:
                        break
                    total += len(buf)
                    if total > MAX_PDF_BYTES:
                        return None
                    chunks.append(buf)
                data = b"".join(chunks)
                if not data.lstrip().startswith(b"%PDF-") or len(data) < MIN_PDF_BYTES:
                    return None
                idx = data.find(b"%PDF-")
                return data[idx:] if idx > 0 else data
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt == 0:
                time.sleep(2.5)
                continue
            return None
        except Exception:
            return None
    return None


def auto_fetch_paper_pdf(doi: str = "", title: str = "", direct_url: str = "") -> dict:
    """
    High-level entry point: resolves candidate URLs and downloads the first valid PDF binary.
    Returns:
      {
        "ok": bool,
        "pdf_bytes": bytes | None,
        "resolved_doi": str,
        "source_name": str,
        "source_url": str,
        "candidates": list[dict],
        "reason": str
      }
    """
    resolved_doi, candidates = discover_pdf_candidates(doi=doi, title=title)
    if direct_url:
        norm_direct = _normalize_candidate_pdf_url(direct_url)
        if norm_direct:
            candidates.insert(0, {"source": "Direct OA URL", "url": norm_direct})

    if not candidates:
        return {
            "ok": False,
            "pdf_bytes": None,
            "resolved_doi": resolved_doi,
            "source_name": "",
            "source_url": "",
            "candidates": [],
            "reason": "未在开放获取数据库（Unpaywall / OpenAlex / Semantic Scholar / Crossref）中检索到公开 PDF 链接",
        }

    for cand in candidates[:8]:
        pdf_bytes = _try_download_pdf_bytes(cand["url"])
        if pdf_bytes:
            return {
                "ok": True,
                "pdf_bytes": pdf_bytes,
                "resolved_doi": resolved_doi,
                "source_name": cand["source"],
                "source_url": cand["url"],
                "candidates": candidates,
                "reason": "",
            }

    return {
        "ok": False,
        "pdf_bytes": None,
        "resolved_doi": resolved_doi,
        "source_name": "",
        "source_url": "",
        "candidates": candidates,
        "reason": "该文献处于出版商订阅墙/防爬验证保护下，无法免验证直链拉取二进制流（已为您列出原文链接，可点击跳转下载后拖入）",
    }
