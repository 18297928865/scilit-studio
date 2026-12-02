"""
FastAPI Backend for SciLit Studio (博士生文献精译与汇报工作台)
- Serves the Zotero-style web app & protected per-user library assets
- Multi-user username/password authentication + Special Host Account (`host`)
  * `host` accesses this machine's main `library/` AND can invoke this machine's
    Antigravity engine even from remote devices (LAN / tunnel / GitHub Pages remote mode)
  * Standard registered users get strictly isolated `users_data/<username>/library/`
- High-DPI PDF parsing + Figure/Supplementary/Movie extraction via PyMuPDF
- Direct Local Antigravity AI Bridge + Multi-provider proxy
"""

import os
import re
import sys
import json
import uuid
import shutil
import asyncio
import subprocess
import urllib.parse
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, UploadFile, File, HTTPException, Body, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse, FileResponse, JSONResponse, Response

from backend.auth import AuthStore, get_lan_urls
from backend.cloud_vault import CloudVaultManager
from backend.pdf_fetcher import auto_fetch_paper_pdf, discover_pdf_candidates
from backend.remote_beacon import RemoteBeaconManager
from backend.ai_providers import (
    PROVIDER_DEFAULTS,
    get_antigravity_connection_info,
    stream_via_local_antigravity,
    stream_via_external_provider,
)

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
LIBRARY_DIR = os.path.join(ROOT_DIR, "library")
CATALOG_PATH = os.path.join(LIBRARY_DIR, "catalog.json")
RUNTIME_FILE = os.path.join(ROOT_DIR, ".agy_runtime.json")

os.makedirs(LIBRARY_DIR, exist_ok=True)
auth_store = AuthStore(ROOT_DIR)
cloud_vault = CloudVaultManager(LIBRARY_DIR)


def _maybe_sync_host_cloud(user: Optional[dict]):
    if user and user.get("is_host"):
        cloud_vault.schedule_sync(delay_sec=2.5)


async def _run_pdf_worker(payload: dict, binary_stdout: bool = False):
    """Run heavy MuPDF/Pillow work in a short-lived subprocess so 100% of C++ RAM is freed upon exit."""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "backend.pdf_worker",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=ROOT_DIR,
    )
    out, err = await proc.communicate(json.dumps(payload).encode("utf-8"))
    if proc.returncode != 0:
        msg = err.decode("utf-8", errors="ignore").strip() or "PDF 处理失败"
        raise HTTPException(status_code=400 if proc.returncode == 2 else 500, detail=msg)
    return out if binary_stdout else json.loads(out.decode("utf-8"))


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
        from backend.seed_importer import build_seed_library
        build_seed_library(ROOT_DIR)
    except Exception as e:
        print("Seed import warning:", e)

app = FastAPI(title="SciLit Studio API", version="2.0.0")
app.add_middleware(GZipMiddleware, minimum_size=512)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Resolved-DOI", "X-PDF-Source", "X-PDF-Source-URL"],
)


@app.middleware("http")
async def _no_cache_frontend_assets(request: Request, call_next):
    response = await call_next(request)
    p = request.url.path.lower()
    if p == "/" or p.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response

remote_beacon = RemoteBeaconManager(
    root_dir=ROOT_DIR,
    get_host_crypto_fn=auth_store.get_host_crypto_material,
    is_agy_ready_fn=lambda: bool(get_antigravity_connection_info(RUNTIME_FILE).get("available", False)),
    get_lan_urls_fn=lambda: get_lan_urls(8765),
    port=8765,
)


@app.on_event("startup")
async def _on_startup_remote_beacon():
    remote_beacon.start()


@app.on_event("shutdown")
async def _on_shutdown_remote_beacon():
    remote_beacon.stop()


def _extract_token(request: Request) -> Optional[str]:
    auth_hdr = request.headers.get("Authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        tok = auth_hdr[7:].strip()
        if tok:
            return tok
    qtok = request.query_params.get("token")
    if qtok:
        return qtok.strip()
    ctok = request.cookies.get("scilit_token")
    if ctok:
        return ctok.strip()
    return None


def _get_current_user(request: Request) -> Optional[dict]:
    return auth_store.get_user_by_token(_extract_token(request))


def _require_user(request: Request) -> dict:
    user = _get_current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="请先登录账号")
    return user


def _is_loopback(request: Request) -> bool:
    host = request.client.host if request.client else ""
    return host in ("127.0.0.1", "::1", "localhost")


def _safe_join(base_dir: str, *parts: str) -> str:
    base_abs = os.path.abspath(base_dir)
    target = os.path.abspath(os.path.join(base_abs, *parts))
    if target != base_abs and not target.startswith(base_abs + os.sep):
        raise HTTPException(status_code=400, detail="非法路径")
    return target


def _rebuild_catalog(lib_dir: str, url_prefix: str) -> list[dict]:
    os.makedirs(lib_dir, exist_ok=True)
    entries = []
    for name in sorted(os.listdir(lib_dir)):
        pdir = os.path.join(lib_dir, name)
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
                    if k not in ("rendered_html", "rendered_html_zh", "rendered_html_en", "ai_context", "raw_parsed", "raw_chunks", "bilingual_pairs")
                }
                slim["annotation_count"] = ann_count
                slim["has_pdf"] = os.path.exists(os.path.join(pdir, "source.pdf")) and os.path.getsize(os.path.join(pdir, "source.pdf")) >= 1024
                slim["data_url"] = f"{url_prefix}/{name}/paper.json"
                entries.append(slim)
            except Exception:
                pass
    entries.sort(key=lambda x: x.get("added_at", ""), reverse=True)
    with open(os.path.join(lib_dir, "catalog.json"), "w", encoding="utf-8") as cf:
        json.dump(entries, cf, ensure_ascii=False, indent=2)
    return entries


# ====================== Authentication Endpoints ======================

@app.post("/api/auth/register")
async def api_auth_register(payload: dict = Body(...)):
    try:
        user, token = auth_store.register(
            username=payload.get("username", ""),
            password=payload.get("password", ""),
            display_name=payload.get("display_name", ""),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    resp = JSONResponse({"ok": True, "token": token, "user": user})
    resp.set_cookie("scilit_token", token, max_age=30 * 86400, samesite="lax", path="/")
    return resp


@app.post("/api/auth/login")
async def api_auth_login(payload: dict = Body(...)):
    try:
        user, token = auth_store.login(
            username=payload.get("username", ""),
            password=payload.get("password", ""),
        )
    except ValueError as e:
        raise HTTPException(status_code=401, detail=str(e))
    resp = JSONResponse({"ok": True, "token": token, "user": user})
    resp.set_cookie("scilit_token", token, max_age=30 * 86400, samesite="lax", path="/")
    return resp


@app.post("/api/auth/logout")
async def api_auth_logout(request: Request):
    auth_store.revoke_token(_extract_token(request))
    resp = JSONResponse({"ok": True})
    resp.delete_cookie("scilit_token", path="/")
    return resp


@app.get("/api/auth/me")
async def api_auth_me(request: Request):
    user = _get_current_user(request)
    return {
        "authenticated": bool(user),
        "user": user,
        "is_loopback": _is_loopback(request),
    }


@app.post("/api/auth/change-password")
async def api_auth_change_password(request: Request, payload: dict = Body(...)):
    user = _require_user(request)
    try:
        auth_store.change_password(
            username=user["username"],
            old_password=payload.get("old_password", ""),
            new_password=payload.get("new_password", ""),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if user.get("is_host"):
        asyncio.create_task(asyncio.to_thread(remote_beacon.publish_now))
    return {"ok": True}


# ====================== Status & AI Endpoints ======================

@app.get("/api/status")
async def api_status(request: Request):
    user = _get_current_user(request)
    is_host = bool(user and user.get("is_host"))
    agy = get_antigravity_connection_info(RUNTIME_FILE)
    agy_ready_on_host = bool(agy.get("available", False))
    gh_ok = shutil.which("gh") is not None
    lan_urls = get_lan_urls(8765) if (is_host or _is_loopback(request)) else []
    return {
        "local_backend": True,
        "auth_required": True,
        "authenticated": bool(user),
        "user": user,
        "lan_urls": lan_urls,
        "antigravity": {
            "available": agy_ready_on_host and is_host,
            "host_ready": agy_ready_on_host,
            "requires_host_login": agy_ready_on_host and not is_host,
            "mode": agy.get("mode", "") if is_host else "",
            "reason": agy.get("reason", "") if is_host else ("请使用本机特权账号 (host) 登录以解锁本机 Antigravity 直连" if agy_ready_on_host else ""),
            "model_options": agy.get("model_options", []) if is_host else [],
        },
        "providers": PROVIDER_DEFAULTS,
        "gh_available": gh_ok and is_host,
        "cloud_vault": cloud_vault.get_status() if is_host else None,
        "remote_beacon": remote_beacon.get_status() if is_host else None,
    }


@app.post("/api/antigravity/config")
async def api_configure_antigravity_port(request: Request, payload: dict = Body(...)):
    """Allow authenticated `host` user to manually update local Antigravity port (`ls_address`) & `csrf_token` on demand."""
    user = _require_user(request)
    if not user.get("is_host"):
        raise HTTPException(status_code=403, detail="仅本机特权账号可配置本机 Antigravity 端口信息")

    raw_addr = (payload.get("ls_address") or "").strip()
    raw_token = (payload.get("csrf_token") or "").strip()

    existing = {}
    if os.path.exists(RUNTIME_FILE):
        try:
            with open(RUNTIME_FILE, "r", encoding="utf-8") as f:
                existing = json.load(f)
        except Exception:
            existing = {}

    if raw_addr:
        raw_addr = re.sub(r"^https?://", "", raw_addr).strip("/")
        if raw_addr.isdigit():
            raw_addr = f"127.0.0.1:{raw_addr}"
        elif raw_addr.startswith(":"):
            raw_addr = f"127.0.0.1{raw_addr}"
        existing["ls_address"] = raw_addr

    if raw_token:
        existing["csrf_token"] = raw_token

    if "app_data_dir" not in existing:
        existing["app_data_dir"] = os.path.expanduser("~/.gemini/antigravity")
    existing["updated_at"] = datetime.now(timezone.utc).isoformat()

    with open(RUNTIME_FILE, "w", encoding="utf-8") as f:
        json.dump(existing, f, ensure_ascii=False, indent=2)

    # Clear process env override if user explicitly provided new runtime port/token
    if raw_addr:
        os.environ["ANTIGRAVITY_LS_ADDRESS"] = existing["ls_address"]
    if raw_token:
        os.environ["ANTIGRAVITY_CSRF_TOKEN"] = existing["csrf_token"]

    agy = get_antigravity_connection_info(RUNTIME_FILE)
    return {
        "ok": bool(agy.get("available", False)),
        "antigravity": agy,
    }


@app.get("/api/cloud/status")
async def api_cloud_status(request: Request):
    user = _require_user(request)
    if not user.get("is_host"):
        raise HTTPException(status_code=403, detail="仅本机特权账号支持私有云端库同步")
    return cloud_vault.get_status()


@app.post("/api/cloud/sync")
async def api_cloud_sync_now(request: Request, payload: dict = Body(default={})):
    user = _require_user(request)
    if not user.get("is_host"):
        raise HTTPException(status_code=403, detail="仅本机特权账号支持私有云端库同步")
    st = await cloud_vault.sync_now(pull_first=bool(payload.get("pull_first", True)))
    if st.get("last_error"):
        raise HTTPException(status_code=500, detail=st["last_error"])
    return st


@app.post("/api/ai/stream")
async def api_ai_stream(request: Request, payload: dict = Body(...)):
    provider = payload.get("provider", "antigravity")
    user = _get_current_user(request)

    if provider == "antigravity":
        if not (user and user.get("is_host")):
            raise HTTPException(
                status_code=403,
                detail="仅本机特权账号 (host) 登录用户可调用本机 Antigravity。请先使用 host 账号登录，或在 AI 设置中配置您自己的外部 API Key。",
            )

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
                    model=model or "gemini-4-carbon-medium",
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


@app.post("/api/mt/translate")
async def api_mt_translate(payload: dict = Body(...)):
    """Non-AI traditional machine translation proxy (Google Free / Baidu / Youdao / DeepL — zero LLM tokens)."""
    engine = payload.get("engine", "google_free")
    texts = payload.get("texts") or []
    if not isinstance(texts, list) or len(texts) == 0:
        return {"translations": []}
    app_id = payload.get("app_id", "")
    secret_key = payload.get("secret_key", "")
    source = payload.get("source", "en")
    target = payload.get("target", "zh-CN")
    try:
        from backend.mt_providers import translate_texts_non_ai
        res = await asyncio.to_thread(
            translate_texts_non_ai,
            engine=engine,
            texts=[str(x) for x in texts],
            app_id=app_id,
            secret_key=secret_key,
            source=source,
            target=target,
        )
        return {"ok": True, "translations": res}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


# ====================== Protected Per-User Library Endpoints ======================

@app.get("/api/library")
async def api_list_library(request: Request):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    return {"papers": _rebuild_catalog(lib_dir, prefix), "user": user}


@app.get("/api/library/{paper_id}")
async def api_get_paper(paper_id: str, request: Request):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    pdir = _safe_join(lib_dir, paper_id)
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
    pdf_file = os.path.join(pdir, "source.pdf")
    pdata["has_pdf"] = os.path.exists(pdf_file) and os.path.getsize(pdf_file) >= 1024
    # Avoid duplicating rendered_html when identical to rendered_html_zh (halves transfer size over remote tunnels!)
    resp_paper = dict(pdata)
    if resp_paper.get("rendered_html_zh") and resp_paper.get("rendered_html") == resp_paper.get("rendered_html_zh"):
        resp_paper["rendered_html"] = ""
    return {
        "paper": resp_paper,
        "annotations": annotations,
        "chat_history": chat_history,
    }


@app.post("/api/upload-and-parse")
async def api_upload_and_parse(
    request: Request,
    main_pdf: UploadFile = File(...),
    supp_pdfs: list[UploadFile] = File(default=[]),
    movies: list[UploadFile] = File(default=[]),
):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)

    slug_base = re.sub(r"[^a-zA-Z0-9]+", "-", os.path.splitext(main_pdf.filename or "paper")[0]).strip("-").lower()[:36]
    paper_id = f"{slug_base or 'paper'}-{uuid.uuid4().hex[:6]}"
    pdir = _safe_join(lib_dir, paper_id)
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
            sp_dest = os.path.join(sdir, os.path.basename(sp.filename))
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
                "rel_path": f"{prefix}/{paper_id}/movies/{safe_mname}",
            })

    raw_json_path = os.path.join(pdir, "parsed_raw.json")
    await _run_pdf_worker({
        "cmd": "parse",
        "pdf_path": main_pdf_path,
        "output_dir": pdir,
        "supp_pdf_paths": supp_paths,
        "movie_files": movie_records,
        "out_json": raw_json_path,
    })
    with open(raw_json_path, "r", encoding="utf-8") as rf:
        parsed = json.load(rf)

    if parsed.get("graphical_abstract") and parsed["graphical_abstract"].get("image"):
        parsed["graphical_abstract"]["image"] = f"{prefix}/{paper_id}/{parsed['graphical_abstract']['image']}"
    for fig in parsed.get("main_figures", []):
        if fig.get("image"):
            fig["image"] = f"{prefix}/{paper_id}/{fig['image']}"
    for sfig in parsed.get("supp_figures", []):
        if sfig.get("image"):
            sfig["image"] = f"{prefix}/{paper_id}/{sfig['image']}"

    with open(raw_json_path, "w", encoding="utf-8") as rf:
        json.dump(parsed, rf, ensure_ascii=False, indent=2)

    _maybe_sync_host_cloud(user)
    return {"paper_id": paper_id, "parsed": parsed}


@app.post("/api/library/{paper_id}/save")
async def api_save_paper(paper_id: str, request: Request, payload: dict = Body(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    os.makedirs(pdir, exist_ok=True)
    payload["id"] = paper_id
    if not payload.get("added_at"):
        payload["added_at"] = datetime.now(timezone.utc).isoformat()
    with open(os.path.join(pdir, "paper.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    catalog = _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True, "paper_id": paper_id, "catalog_count": len(catalog)}


@app.put("/api/library/{paper_id}/meta")
async def api_update_meta(paper_id: str, request: Request, updates: dict = Body(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")
    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)
    for k in ("title_zh", "title_en", "authors", "journal", "year", "doi", "collection", "tags", "starred", "ref_dois", "manual_cites_ids", "global_cited_by_count"):
        if k in updates:
            pdata[k] = updates[k]
    with open(pjson, "w", encoding="utf-8") as f:
        json.dump(pdata, f, ensure_ascii=False, indent=2)
    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True, "paper": pdata}


@app.delete("/api/library/{paper_id}")
async def api_delete_paper(paper_id: str, request: Request):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    if os.path.isdir(pdir):
        shutil.rmtree(pdir, ignore_errors=True)
    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True}


@app.post("/api/library/{paper_id}/annotations")
async def api_save_annotations(paper_id: str, request: Request, payload: dict = Body(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    os.makedirs(pdir, exist_ok=True)
    anns = payload.get("annotations", [])
    with open(os.path.join(pdir, "annotations.json"), "w", encoding="utf-8") as f:
        json.dump(anns, f, ensure_ascii=False, indent=2)
    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True, "count": len(anns)}


@app.post("/api/library/{paper_id}/chat-history")
async def api_save_chat_history(paper_id: str, request: Request, payload: dict = Body(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    pdir = _safe_join(lib_dir, paper_id)
    os.makedirs(pdir, exist_ok=True)
    hist = payload.get("chat_history", [])
    with open(os.path.join(pdir, "chat_history.json"), "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=2)
    _maybe_sync_host_cloud(user)
    return {"ok": True}


@app.get("/api/library/{paper_id}/recheck-sources")
async def api_get_recheck_sources(paper_id: str, request: Request):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    pdir = _safe_join(lib_dir, paper_id)
    pdf_path = os.path.join(pdir, "source.pdf")
    raw_path = os.path.join(pdir, "parsed_raw.json")
    has_pdf = os.path.exists(pdf_path)
    page_count = 0
    if has_pdf:
        try:
            res = await _run_pdf_worker({"cmd": "page_count", "pdf_path": pdf_path})
            page_count = res.get("page_count", 0)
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


@app.get("/api/library/{paper_id}/pdf")
async def api_serve_original_pdf(paper_id: str, request: Request):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    pdf_path = os.path.join(_safe_join(lib_dir, paper_id), "source.pdf")
    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=404, detail="尚未挂载原始 PDF")
    return FileResponse(pdf_path, media_type="application/pdf", content_disposition_type="inline")


@app.post("/api/library/{paper_id}/attach-pdf")
async def api_attach_pdf_for_recheck(paper_id: str, request: Request, pdf_file: UploadFile = File(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    os.makedirs(pdir, exist_ok=True)
    pdf_path = os.path.join(pdir, "source.pdf")
    with open(pdf_path, "wb") as f:
        f.write(await pdf_file.read())
    res = await _run_pdf_worker({"cmd": "page_count", "pdf_path": pdf_path})
    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True, "page_count": res.get("page_count", 0)}


@app.post("/api/library/{paper_id}/auto-fetch-pdf")
async def api_auto_fetch_library_pdf(paper_id: str, request: Request, payload: dict = Body(default={})):
    """Automatically detect whether a library paper has `source.pdf`; if missing, discover & download it."""
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")

    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)

    pdf_path = os.path.join(pdir, "source.pdf")
    force = bool(payload.get("force", False))
    if not force and os.path.exists(pdf_path) and os.path.getsize(pdf_path) >= 8192:
        return {
            "ok": True,
            "already_had_pdf": True,
            "has_pdf": True,
            "size_bytes": os.path.getsize(pdf_path),
            "source_name": "本地/云端已存在",
            "source_url": "",
        }

    doi = (payload.get("doi") or pdata.get("doi") or "").strip()
    title = (payload.get("title") or pdata.get("title_en") or pdata.get("title_zh") or "").strip()
    direct_url = (payload.get("direct_url") or "").strip()

    result = await asyncio.to_thread(auto_fetch_paper_pdf, doi, title, direct_url)

    # Backfill resolved DOI if paper previously lacked a DOI
    paper_modified = False
    if result.get("resolved_doi") and not pdata.get("doi"):
        pdata["doi"] = result["resolved_doi"]
        paper_modified = True

    if not result.get("ok") or not result.get("pdf_bytes"):
        if paper_modified:
            with open(pjson, "w", encoding="utf-8") as f:
                json.dump(pdata, f, ensure_ascii=False, indent=2)
            _rebuild_catalog(lib_dir, prefix)
        return {
            "ok": False,
            "has_pdf": False,
            "resolved_doi": result.get("resolved_doi", ""),
            "candidates": result.get("candidates", []),
            "reason": result.get("reason", "未找到可直接下载的公开 PDF"),
        }

    os.makedirs(pdir, exist_ok=True)
    with open(pdf_path, "wb") as f:
        f.write(result["pdf_bytes"])

    # Verify PDF page count via isolated worker
    page_count = 0
    try:
        pc_res = await _run_pdf_worker({"cmd": "page_count", "pdf_path": pdf_path})
        page_count = pc_res.get("page_count", 0)
    except Exception:
        if os.path.exists(pdf_path):
            os.remove(pdf_path)
        return {
            "ok": False,
            "has_pdf": False,
            "resolved_doi": result.get("resolved_doi", ""),
            "candidates": result.get("candidates", []),
            "reason": "下载到的文件未能通过 PDF 解析校验",
        }

    # If the paper was added via DOI/Title metadata only (<=1 chunk), auto-parse full text & figures!
    parsed_enriched = None
    existing_chunks = pdata.get("raw_chunks") or []
    is_metadata_only = (len(existing_chunks) <= 1 and int(pdata.get("fig_count") or 0) == 0)
    if is_metadata_only:
        try:
            raw_json_path = os.path.join(pdir, "parsed_raw.json")
            await _run_pdf_worker({
                "cmd": "parse",
                "pdf_path": pdf_path,
                "output_dir": pdir,
                "supp_pdf_paths": [],
                "movie_files": [],
                "out_json": raw_json_path,
            })
            with open(raw_json_path, "r", encoding="utf-8") as rf:
                parsed = json.load(rf)
            if parsed.get("graphical_abstract") and parsed["graphical_abstract"].get("image"):
                parsed["graphical_abstract"]["image"] = f"{prefix}/{paper_id}/{parsed['graphical_abstract']['image']}"
            for fig in parsed.get("main_figures", []):
                if fig.get("image"):
                    fig["image"] = f"{prefix}/{paper_id}/{fig['image']}"
            with open(raw_json_path, "w", encoding="utf-8") as rf:
                json.dump(parsed, rf, ensure_ascii=False, indent=2)

            pdata["raw_chunks"] = parsed.get("chunks") or pdata.get("raw_chunks") or []
            pdata["raw_main_figures"] = parsed.get("main_figures") or []
            pdata["graphical_abstract"] = parsed.get("graphical_abstract")
            pdata["fig_count"] = len(pdata["raw_main_figures"])
            parsed_enriched = parsed
            paper_modified = True
        except Exception:
            pass

    pdata["has_pdf"] = True
    with open(pjson, "w", encoding="utf-8") as f:
        json.dump(pdata, f, ensure_ascii=False, indent=2)

    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)

    return {
        "ok": True,
        "has_pdf": True,
        "already_had_pdf": False,
        "page_count": page_count,
        "size_bytes": len(result["pdf_bytes"]),
        "resolved_doi": pdata.get("doi", ""),
        "source_name": result.get("source_name", ""),
        "source_url": result.get("source_url", ""),
        "parsed": parsed_enriched,
    }


@app.post("/api/library/{paper_id}/reparse-pdf")
async def api_reparse_library_pdf(paper_id: str, request: Request):
    """Parse (or reload parsed_raw.json from) an existing `source.pdf` to populate full-text `raw_chunks` & figures."""
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    pjson = os.path.join(pdir, "paper.json")
    pdf_path = os.path.join(pdir, "source.pdf")
    if not os.path.exists(pjson):
        raise HTTPException(status_code=404, detail="文献不存在")
    if not os.path.exists(pdf_path) or os.path.getsize(pdf_path) < 1024:
        raise HTTPException(status_code=404, detail="该文献尚未保存原始 PDF")

    with open(pjson, "r", encoding="utf-8") as f:
        pdata = json.load(f)

    raw_json_path = os.path.join(pdir, "parsed_raw.json")
    parsed = None
    if os.path.exists(raw_json_path):
        try:
            with open(raw_json_path, "r", encoding="utf-8") as rf:
                cand = json.load(rf)
            if len(cand.get("chunks") or []) > 1:
                parsed = cand
        except Exception:
            parsed = None

    if not parsed:
        await _run_pdf_worker({
            "cmd": "parse",
            "pdf_path": pdf_path,
            "output_dir": pdir,
            "supp_pdf_paths": [],
            "movie_files": [],
            "out_json": raw_json_path,
        })
        with open(raw_json_path, "r", encoding="utf-8") as rf:
            parsed = json.load(rf)
        if parsed.get("graphical_abstract") and parsed["graphical_abstract"].get("image"):
            img = parsed["graphical_abstract"]["image"]
            if not img.startswith((prefix + "/", "http", "data:")):
                parsed["graphical_abstract"]["image"] = f"{prefix}/{paper_id}/{img}"
        for fig in parsed.get("main_figures", []):
            if fig.get("image") and not fig["image"].startswith((prefix + "/", "http", "data:")):
                fig["image"] = f"{prefix}/{paper_id}/{fig['image']}"
        for sfig in parsed.get("supp_figures", []):
            if sfig.get("image") and not sfig["image"].startswith((prefix + "/", "http", "data:")):
                sfig["image"] = f"{prefix}/{paper_id}/{sfig['image']}"
        with open(raw_json_path, "w", encoding="utf-8") as rf:
            json.dump(parsed, rf, ensure_ascii=False, indent=2)

    pdata["raw_chunks"] = parsed.get("chunks") or pdata.get("raw_chunks") or []
    pdata["raw_main_figures"] = parsed.get("main_figures") or pdata.get("raw_main_figures") or []
    pdata["raw_supp_figures"] = parsed.get("supp_figures") or pdata.get("raw_supp_figures") or []
    pdata["graphical_abstract"] = parsed.get("graphical_abstract") or pdata.get("graphical_abstract")
    pdata["fig_count"] = len(pdata["raw_main_figures"])
    pdata["has_pdf"] = True

    with open(pjson, "w", encoding="utf-8") as f:
        json.dump(pdata, f, ensure_ascii=False, indent=2)

    _rebuild_catalog(lib_dir, prefix)
    _maybe_sync_host_cloud(user)
    return {"ok": True, "chunk_count": len(pdata["raw_chunks"]), "fig_count": pdata["fig_count"], "paper": pdata}


@app.post("/api/pdf/resolve-and-fetch")
async def api_stateless_resolve_and_fetch_pdf(payload: dict = Body(...)):
    """
    Stateless PDF resolver & CORS-free binary fetcher for Non-Host local-storage users.
    Never writes anything to the host server disk; streams the verified PDF directly to the user's browser
    so the browser saves it into the user's own IndexedDB & specified local directory.
    """
    doi = (payload.get("doi") or "").strip()
    title = (payload.get("title") or "").strip()
    direct_url = (payload.get("direct_url") or "").strip()
    if not doi and not title and not direct_url:
        raise HTTPException(status_code=400, detail="请提供 DOI 或英文标题")

    result = await asyncio.to_thread(auto_fetch_paper_pdf, doi, title, direct_url)
    if not result.get("ok") or not result.get("pdf_bytes"):
        return JSONResponse(
            status_code=404,
            content={
                "ok": False,
                "resolved_doi": result.get("resolved_doi", ""),
                "candidates": result.get("candidates", []),
                "reason": result.get("reason", "未找到可直接下载的公开 PDF"),
            },
        )

    return Response(
        content=result["pdf_bytes"],
        media_type="application/pdf",
        headers={
            "X-Resolved-DOI": result.get("resolved_doi", ""),
            "X-PDF-Source": urllib.parse.quote(result.get("source_name", "")),
            "X-PDF-Source-URL": result.get("source_url", ""),
        },
    )


@app.get("/api/library/{paper_id}/pdf-page/{page_num}")
async def api_render_pdf_page(paper_id: str, page_num: int, request: Request, dpi: int = 160):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    pdf_path = os.path.join(_safe_join(lib_dir, paper_id), "source.pdf")
    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=404, detail="服务端未找到原始 source.pdf，请在弹窗中选择本地原 PDF 文件。")
    png_bytes = await _run_pdf_worker(
        {"cmd": "render_page", "pdf_path": pdf_path, "page_num": page_num, "dpi": dpi},
        binary_stdout=True,
    )
    return Response(content=png_bytes, media_type="image/png")


@app.post("/api/library/{paper_id}/recrop-figure")
async def api_recrop_figure(paper_id: str, request: Request, payload: dict = Body(...)):
    user = _require_user(request)
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
    pdf_path = os.path.join(pdir, "source.pdf")
    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=404, detail="服务端无原始 PDF")
    page_num = int(payload.get("page_num", 1))
    norm = payload.get("norm_rect", [0.04, 0.05, 0.96, 0.92])
    fig_id = re.sub(r"[^a-zA-Z0-9_\-]+", "_", str(payload.get("fig_id", "fig")))
    dpi = int(payload.get("dpi", 240))

    images_dir = os.path.join(pdir, "images")
    os.makedirs(images_dir, exist_ok=True)
    fname = f"{fig_id}_recheck_{uuid.uuid4().hex[:5]}.png"
    out_path = os.path.join(images_dir, fname)
    await _run_pdf_worker({
        "cmd": "recrop",
        "pdf_path": pdf_path,
        "page_num": page_num,
        "norm_rect": norm,
        "dpi": dpi,
        "out_path": out_path,
    })
    return {"ok": True, "image_url": f"{prefix}/{paper_id}/images/{fname}"}


@app.post("/api/library/{paper_id}/publish-single")
async def api_publish_single_paper(paper_id: str, request: Request, payload: dict = Body(default={})):
    user = _require_user(request)
    if not user.get("is_host"):
        raise HTTPException(status_code=403, detail="仅本机特权账号 (host) 可推送单篇报告到 GitHub Pages")
    lib_dir = auth_store.get_user_library_dir(user)
    prefix = auth_store.get_user_url_prefix(user)
    pdir = _safe_join(lib_dir, paper_id)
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

    html_body = pdata.get("rendered_html", "")
    for sub in ("images", "figures", "downloaded_figures", "movies"):
        s_sub = os.path.join(pdir, sub)
        if os.path.isdir(s_sub):
            shutil.copytree(s_sub, os.path.join(tmp_pub, sub), dirs_exist_ok=True)
    html_body = html_body.replace(f"{prefix}/{paper_id}/", "")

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
        _rebuild_catalog(lib_dir, prefix)
        shutil.rmtree(tmp_pub, ignore_errors=True)
        return {"ok": True, "pages_url": pages_url, "repo_url": f"https://github.com/{user_login}/{repo_name}"}
    except subprocess.CalledProcessError as e:
        shutil.rmtree(tmp_pub, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"发布单篇仓库失败: {e.stderr or e.stdout}")


# ====================== Protected Library Asset Routes ======================

@app.get("/library/{file_path:path}")
async def serve_host_library_file(file_path: str, request: Request):
    user = _require_user(request)
    if not user.get("is_host"):
        raise HTTPException(status_code=403, detail="无权访问本机特权文献库资源")
    target = _safe_join(LIBRARY_DIR, file_path)
    if not os.path.isfile(target):
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(target)


@app.get("/user-library/{username}/{file_path:path}")
async def serve_user_library_file(username: str, file_path: str, request: Request):
    user = _require_user(request)
    if user["username"] != username:
        raise HTTPException(status_code=403, detail="无权访问其他用户的私人文献库")
    lib_dir = auth_store.get_user_library_dir(user)
    target = _safe_join(lib_dir, file_path)
    if not os.path.isfile(target):
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(target)


# Block hidden dotfiles from being served statically
@app.get("/{dotfile:path}")
async def serve_static_or_block_dots(dotfile: str):
    parts = [p for p in dotfile.split("/") if p]
    if any(p.startswith(".") or p in ("users_data", "backend", "__pycache__") for p in parts):
        raise HTTPException(status_code=404, detail="Not Found")
    target = _safe_join(ROOT_DIR, dotfile or "index.html")
    if os.path.isdir(target):
        target = os.path.join(target, "index.html")
    if not os.path.isfile(target):
        raise HTTPException(status_code=404, detail="Not Found")
    return FileResponse(target)


if __name__ == "__main__":
    import uvicorn
    # Bind 0.0.0.0 so remote devices on LAN / tunnel can log in with the `host` account
    uvicorn.run("server:app", host="0.0.0.0", port=8765, reload=False)
