"""
FastAPI Backend for SciLit Studio (博士生文献精译与汇报工作台)
- Serves the Zotero-style web app & static library assets
- High-DPI PDF parsing + Figure/Supplementary/Movie extraction via PyMuPDF
- Direct Local Antigravity AI Bridge (zero API key on host machine!) + Multi-provider proxy
- Persistent Zotero library, arbitrary text/figure annotations, per-paper AI chat history,
  and one-click GitHub Pages synchronization.
"""

import os
import re
import json
import uuid
import shutil
import subprocess
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
import pymupdf

from backend.pdf_parser import parse_paper_pdf
from backend.ai_providers import (
    PROVIDER_DEFAULTS,
    get_antigravity_connection_info,
    stream_via_local_antigravity,
    stream_via_external_provider,
)
from backend.seed_importer import build_seed_library

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
LIBRARY_DIR = os.path.join(ROOT_DIR, "library")
CATALOG_PATH = os.path.join(LIBRARY_DIR, "catalog.json")
RUNTIME_FILE = os.path.join(ROOT_DIR, ".agy_runtime.json")

os.makedirs(LIBRARY_DIR, exist_ok=True)


def _persist_antigravity_env():
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "")
    tok = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    app_data = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "")
    if addr and tok:
        try:
            with open(RUNTIME_FILE, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "ls_address": addr,
                        "csrf_token": tok,
                        "app_data_dir": app_data or os.path.expanduser("~/.gemini/antigravity"),
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    },
                    f,
                )
        except Exception:
            pass


_persist_antigravity_env()
if not os.path.exists(CATALOG_PATH):
    try:
        build_seed_library(ROOT_DIR)
    except Exception as e:
        print("Seed import warning:", e)

app = FastAPI(title="SciLit Studio API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _rebuild_catalog() -> list[dict]:
    entries = []
    if os.path.isdir(LIBRARY_DIR):
        for name in sorted(os.listdir(LIBRARY_DIR)):
            pdir = os.path.join(LIBRARY_DIR, name)
            pjson = os.path.join(pdir, "paper.json")
            if os.path.isdir(pdir) and os.path.exists(pjson):
                try:
                    with open(pjson, "r", encoding="utf-8") as f:
                        pdata = json.load(f)
                    ann_file = os.path.join(pdir, "annotations.json")
                    ann_count = 0
                    if os.path.exists(ann_file):
                        with open(ann_file, "r", encoding="utf-8") as af:
                            ann_count = len(json.load(af))
                    slim = {
                        k: v
                        for k, v in pdata.items()
                        if k not in ("rendered_html", "ai_context", "raw_parsed")
                    }
                    slim["annotation_count"] = ann_count
                    slim["data_url"] = f"library/{name}/paper.json"
                    entries.append(slim)
                except Exception:
                    pass
    entries.sort(key=lambda x: x.get("added_at", ""), reverse=True)
    with open(CATALOG_PATH, "w", encoding="utf-8") as cf:
        json.dump(entries, cf, ensure_ascii=False, indent=2)
    return entries


@app.get("/api/status")
async def api_status():
    agy = get_antigravity_connection_info(RUNTIME_FILE)
    gh_ok = shutil.which("gh") is not None
    return {
        "local_backend": True,
        "antigravity": {
            "available": agy.get("available", False),
            "mode": agy.get("mode", ""),
            "reason": agy.get("reason", ""),
            "model_options": agy.get("model_options", []),
        },
        "providers": PROVIDER_DEFAULTS,
        "gh_available": gh_ok,
    }


@app.get("/api/library")
async def api_list_library():
    return {"papers": _rebuild_catalog()}


@app.get("/api/library/{paper_id}")
async def api_get_paper(paper_id: str):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")
    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)
    ann_path = os.path.join(pdir, "annotations.json")
    annotations = []
    if os.path.exists(ann_path):
        with open(ann_path, "r", encoding="utf-8") as af:
            annotations = json.load(af)
    chat_path = os.path.join(pdir, "chat_history.json")
    chat_history = []
    if os.path.exists(chat_path):
        with open(chat_path, "r", encoding="utf-8") as cf:
            chat_history = json.load(cf)
    return {
        "paper": pdata,
        "annotations": annotations,
        "chat_history": chat_history,
    }


@app.post("/api/upload-and-parse")
async def api_upload_and_parse(
    main_pdf: UploadFile = File(...),
    supp_pdfs: list[UploadFile] = File(default=[]),
    movies: list[UploadFile] = File(default=[]),
):
    slug_base = re.sub(r"[^a-zA-Z0-9]+", "-", os.path.splitext(main_pdf.filename or "paper")[0]).strip("-").lower()[:36]
    paper_id = f"{slug_base or 'paper'}-{uuid.uuid4().hex[:6]}"
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    os.makedirs(pdir, exist_ok=True)

    main_pdf_path = os.path.join(pdir, "source.pdf")
    with open(main_pdf_path, "wb") as f:
        f.write(await main_pdf.read())

    supp_paths = []
    if supp_pdfs:
        sdir = os.path.join(pdir, "supp_pdfs")
        os.makedirs(sdir, exist_ok=True)
        for sp in supp_pdfs:
            if not sp.filename:
                continue
            sp_dest = os.path.join(sdir, sp.filename)
            with open(sp_dest, "wb") as sf:
                sf.write(await sp.read())
            supp_paths.append(sp_dest)

    movie_records = []
    if movies:
        mdir = os.path.join(pdir, "movies")
        os.makedirs(mdir, exist_ok=True)
        for mv in movies:
            if not mv.filename:
                continue
            safe_mname = re.sub(r"[^\w\.\-]+", "_", mv.filename)
            mv_dest = os.path.join(mdir, safe_mname)
            with open(mv_dest, "wb") as mf:
                mf.write(await mv.read())
            movie_records.append({
                "filename": mv.filename,
                "rel_path": f"library/{paper_id}/movies/{safe_mname}",
            })

    parsed = parse_paper_pdf(
        pdf_path=main_pdf_path,
        output_dir=pdir,
        supp_pdf_paths=supp_paths,
        movie_files=movie_records,
    )

    # Prefix relative image paths with `library/{paper_id}/`
    if parsed.get("graphical_abstract") and parsed["graphical_abstract"].get("image"):
        parsed["graphical_abstract"]["image"] = f"library/{paper_id}/{parsed['graphical_abstract']['image']}"
    for fig in parsed.get("main_figures", []):
        if fig.get("image"):
            fig["image"] = f"library/{paper_id}/{fig['image']}"
    for sfig in parsed.get("supp_figures", []):
        if sfig.get("image"):
            sfig["image"] = f"library/{paper_id}/{sfig['image']}"

    with open(os.path.join(pdir, "parsed_raw.json"), "w", encoding="utf-8") as rf:
        json.dump(parsed, rf, ensure_ascii=False, indent=2)

    return {"paper_id": paper_id, "parsed": parsed}


@app.post("/api/ai/stream")
async def api_ai_stream(payload: dict = Body(...)):
    provider = payload.get("provider", "antigravity")
    api_key = payload.get("api_key", "")
    base_url = payload.get("base_url", "")
    model = payload.get("model", "")
    system_prompt = payload.get("system_prompt", "")
    user_prompt = payload.get("user_prompt", "")
    history = payload.get("history", [])

    async def event_gen():
        try:
            if provider == "antigravity":
                gen = stream_via_local_antigravity(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    model=model or "flash",
                    history=history,
                    runtime_file=RUNTIME_FILE,
                )
            else:
                gen = stream_via_external_provider(
                    provider=provider,
                    api_key=api_key,
                    base_url=base_url,
                    model=model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    history=history,
                )
            async for chunk in gen:
                yield f"data: {json.dumps({'delta': chunk}, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@app.post("/api/library/{paper_id}/save")
async def api_save_paper(paper_id: str, payload: dict = Body(...)):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    os.makedirs(pdir, exist_ok=True)
    payload["id"] = paper_id
    if not payload.get("added_at"):
        payload["added_at"] = datetime.now(timezone.utc).isoformat()
    with open(os.path.join(pdir, "paper.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    catalog = _rebuild_catalog()
    return {"ok": True, "paper_id": paper_id, "catalog_count": len(catalog)}


@app.put("/api/library/{paper_id}/meta")
async def api_update_meta(paper_id: str, updates: dict = Body(...)):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")
    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)
    for k in ("title_zh", "title_en", "authors", "journal", "year", "doi", "collection", "tags", "starred"):
        if k in updates:
            pdata[k] = updates[k]
    with open(pjson, "w", encoding="utf-8") as f:
        json.dump(pdata, f, ensure_ascii=False, indent=2)
    _rebuild_catalog()
    return {"ok": True, "paper": pdata}


@app.delete("/api/library/{paper_id}")
async def api_delete_paper(paper_id: str):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    if os.path.isdir(pdir):
        shutil.rmtree(pdir, ignore_errors=True)
    _rebuild_catalog()
    return {"ok": True}


@app.post("/api/library/{paper_id}/annotations")
async def api_save_annotations(paper_id: str, payload: dict = Body(...)):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    os.makedirs(pdir, exist_ok=True)
    anns = payload.get("annotations", [])
    with open(os.path.join(pdir, "annotations.json"), "w", encoding="utf-8") as f:
        json.dump(anns, f, ensure_ascii=False, indent=2)
    _rebuild_catalog()
    return {"ok": True, "count": len(anns)}


@app.post("/api/library/{paper_id}/chat-history")
async def api_save_chat_history(paper_id: str, payload: dict = Body(...)):
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    os.makedirs(pdir, exist_ok=True)
    hist = payload.get("chat_history", [])
    with open(os.path.join(pdir, "chat_history.json"), "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=2)
    return {"ok": True}


@app.get("/api/library/{paper_id}/recheck-sources")
async def api_get_recheck_sources(paper_id: str):
    """Return whether source.pdf & parsed_raw.json exist on server for high-DPI re-cropping and chunk verification."""
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    pdf_path = os.path.join(pdir, "source.pdf")
    raw_path = os.path.join(pdir, "parsed_raw.json")
    has_pdf = os.path.exists(pdf_path)
    page_count = 0
    if has_pdf:
        try:
            doc = pymupdf.open(pdf_path)
            page_count = len(doc)
            doc.close()
        except Exception:
            has_pdf = False
    parsed_raw = None
    if os.path.exists(raw_path):
        try:
            with open(raw_path, "r", encoding="utf-8") as f:
                parsed_raw = json.load(f)
        except Exception:
            pass
    return {
        "has_pdf": has_pdf,
        "page_count": page_count,
        "parsed_raw": parsed_raw,
    }


@app.post("/api/library/{paper_id}/attach-pdf")
async def api_attach_pdf_for_recheck(paper_id: str, pdf_file: UploadFile = File(...)):
    """Attach or replace source.pdf for an existing paper so server-side 240-DPI visual re-cropping works anytime."""
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    os.makedirs(pdir, exist_ok=True)
    pdf_path = os.path.join(pdir, "source.pdf")
    with open(pdf_path, "wb") as f:
        f.write(await pdf_file.read())
    doc = pymupdf.open(pdf_path)
    pc = len(doc)
    doc.close()
    return {"ok": True, "page_count": pc}


@app.get("/api/library/{paper_id}/pdf-page/{page_num}")
async def api_render_pdf_page(paper_id: str, page_num: int, dpi: int = 160):
    """Render a full PDF page as PNG for the interactive visual figure re-cropper."""
    pdf_path = os.path.join(LIBRARY_DIR, paper_id, "source.pdf")
    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=404, detail="服务端未找到原始 source.pdf，请在弹窗中选择本地原 PDF 文件。")
    doc = pymupdf.open(pdf_path)
    if page_num < 1 or page_num > len(doc):
        doc.close()
        raise HTTPException(status_code=400, detail="页码超出范围")
    pix = doc[page_num - 1].get_pixmap(dpi=min(300, max(96, dpi)))
    png_bytes = pix.tobytes("png")
    doc.close()
    return Response(content=png_bytes, media_type="image/png")


@app.post("/api/library/{paper_id}/recrop-figure")
async def api_recrop_figure(paper_id: str, payload: dict = Body(...)):
    """Crop an exact normalized rectangle [x0, y0, x1, y1] on `page_num` at 240 DPI and save to library/{paper_id}/images/."""
    pdf_path = os.path.join(LIBRARY_DIR, paper_id, "source.pdf")
    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=404, detail="服务端无原始 PDF")
    page_num = int(payload.get("page_num", 1))
    norm = payload.get("norm_rect", [0.04, 0.05, 0.96, 0.92])
    fig_id = re.sub(r"[^a-zA-Z0-9_\-]+", "_", str(payload.get("fig_id", "fig")))
    dpi = int(payload.get("dpi", 240))

    doc = pymupdf.open(pdf_path)
    if page_num < 1 or page_num > len(doc):
        doc.close()
        raise HTTPException(status_code=400, detail="页码超出范围")
    page = doc[page_num - 1]
    pw, ph = page.rect.width, page.rect.height
    x0 = max(0.0, min(pw - 10, norm[0] * pw))
    y0 = max(0.0, min(ph - 10, norm[1] * ph))
    x1 = max(x0 + 20, min(pw, norm[2] * pw))
    y1 = max(y0 + 20, min(ph, norm[3] * ph))
    pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), dpi=dpi)
    images_dir = os.path.join(LIBRARY_DIR, paper_id, "images")
    os.makedirs(images_dir, exist_ok=True)
    fname = f"{fig_id}_recheck_{uuid.uuid4().hex[:5]}.png"
    out_path = os.path.join(images_dir, fname)
    pix.save(out_path)
    doc.close()
    return {"ok": True, "image_url": f"library/{paper_id}/images/{fname}"}


@app.post("/api/library/{paper_id}/publish-single")
async def api_publish_single_paper(paper_id: str, payload: dict = Body(default={})):
    """
    Safely publish ONLY a single selected paper as its own standalone GitHub Pages repo
    (stripping private chat history & annotations by default), NEVER pushing the user's
    personal library/ into the public scilit-studio app repo.
    """
    pdir = os.path.join(LIBRARY_DIR, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")
    if not shutil.which("gh"):
        raise HTTPException(status_code=400, detail="未检测到 GitHub CLI (gh)")

    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)

    repo_name = re.sub(r"[^a-zA-Z0-9\-]+", "-", payload.get("repo_name") or f"paper-{paper_id[:28]}").strip("-").lower()
    tmp_pub = os.path.join(ROOT_DIR, "_publish_tmp", repo_name)
    if os.path.isdir(tmp_pub):
        shutil.rmtree(tmp_pub, ignore_errors=True)
    os.makedirs(tmp_pub, exist_ok=True)

    # Copy only this paper's figure subfolders and rewrite paths for standalone root
    html_body = pdata.get("rendered_html", "")
    for sub in ("images", "figures", "downloaded_figures", "movies"):
        s_sub = os.path.join(pdir, sub)
        if os.path.isdir(s_sub):
            shutil.copytree(s_sub, os.path.join(tmp_pub, sub), dirs_exist_ok=True)
    html_body = html_body.replace(f"library/{paper_id}/", "")

    standalone_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{pdata.get('title_zh') or pdata.get('title_en')} · 文献汇报精译</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 920px; margin: 32px auto; padding: 0 22px 80px; line-height: 1.86; color: #1e293b; background: #f8fafc; }}
    main {{ background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 36px 44px; box-shadow: 0 4px 20px rgba(0,0,0,0.05); }}
    h1 {{ font-size: 1.85rem; margin-bottom: 8px; }}
    h2 {{ font-size: 1.36rem; border-bottom: 2px solid #0f766e; padding-bottom: 8px; margin-top: 30px; }}
    h3 {{ color: #115e59; margin-top: 22px; }}
    figure {{ background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin: 22px 0; text-align: center; }}
    figure img {{ max-width: 100%; height: auto; border-radius: 6px; }}
    figcaption {{ text-align: left; font-size: 0.88rem; background: #fff; padding: 10px 14px; border-left: 3px solid #0f766e; margin-top: 10px; border-radius: 6px; }}
    .fig-ref {{ background: #ccfbf1; color: #115e59; text-decoration: none; padding: 0 6px; border-radius: 4px; font-weight: 600; }}
    table {{ width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 0.88rem; }}
    th, td {{ border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }}
    th {{ background: #f1f5f9; }}
  </style>
</head>
<body><main>{html_body}</main></body>
</html>"""

    with open(os.path.join(tmp_pub, "index.html"), "w", encoding="utf-8") as out_f:
        out_f.write(standalone_html)

    try:
        subprocess.run(["git", "init", "-b", "main"], cwd=tmp_pub, check=True, capture_output=True, text=True)
        subprocess.run(["git", "add", "."], cwd=tmp_pub, check=True, capture_output=True, text=True)
        subprocess.run(["git", "commit", "-m", "Publish standalone translated paper report"], cwd=tmp_pub, check=True, capture_output=True, text=True)

        # Create repo if not exists, else push force to update
        user_login = subprocess.run(["gh", "api", "user", "--jq", ".login"], capture_output=True, text=True, check=True).stdout.strip()
        create_res = subprocess.run(
            ["gh", "repo", "create", repo_name, "--public", "--source=.", "--remote=origin", "--push"],
            cwd=tmp_pub,
            capture_output=True,
            text=True,
        )
        if create_res.returncode != 0:
            subprocess.run(["git", "remote", "add", "origin", f"https://github.com/{user_login}/{repo_name}.git"], cwd=tmp_pub, capture_output=True, text=True)
            subprocess.run(["git", "push", "-f", "origin", "main"], cwd=tmp_pub, check=True, capture_output=True, text=True)

        subprocess.run(
            ["gh", "api", "-X", "POST", f"/repos/{user_login}/{repo_name}/pages", "-f", "source[branch]=main", "-f", "source[path]=/"],
            cwd=tmp_pub,
            capture_output=True,
            text=True,
        )
        pages_url = f"https://{user_login}.github.io/{repo_name}/"
        pdata["github_url"] = pages_url
        with open(pjson, "w", encoding="utf-8") as f:
            json.dump(pdata, f, ensure_ascii=False, indent=2)
        _rebuild_catalog()
        shutil.rmtree(tmp_pub, ignore_errors=True)
        return {"ok": True, "pages_url": pages_url, "repo_url": f"https://github.com/{user_login}/{repo_name}"}
    except subprocess.CalledProcessError as e:
        shutil.rmtree(tmp_pub, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"发布单篇仓库失败: {e.stderr or e.stdout}")


# Mount static root last so `/api/*` routes take precedence
app.mount("/", StaticFiles(directory=ROOT_DIR, html=True), name="static")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("server:app", host="127.0.0.1", port=8765, reload=False)
