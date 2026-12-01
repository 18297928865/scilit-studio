"""
Unified AI Provider Layer:
1. Local Antigravity Direct Mode (Zero API Key! Uses documented ConversationService + transcript_full.jsonl,
   or google.antigravity SDK if GEMINI_API_KEY is configured).
2. External / Cloud Providers: Google Gemini, DeepSeek, OpenAI, Anthropic Claude,
   SiliconFlow, OpenRouter, Moonshot Kimi, Ollama, and Custom OpenAI-compatible endpoints.
"""

import os
import json
import time
import asyncio
import urllib.request
import urllib.error
from typing import AsyncGenerator



ANTIGRAVITY_MODEL_OPTIONS = [
    {"id": "gemini-4-carbon-high", "label": "Gemini 4 Carbon (High)"},
    {"id": "gemini-4-carbon-medium", "label": "Gemini 4 Carbon (Medium)"},
    {"id": "gemini-4-carbon-low", "label": "Gemini 4 Carbon (Low)"},
    {"id": "gemini-4-neon-xhigh", "label": "Gemini 4 Neon (XHigh)"},
    {"id": "gemini-4-neon-high", "label": "Gemini 4 Neon (High)"},
    {"id": "gemini-4-neon-medium", "label": "Gemini 4 Neon (Medium)"},
    {"id": "gemini-4-neon-low", "label": "Gemini 4 Neon (Low)"},
    {"id": "gemini-4-argon-high", "label": "Gemini 4 Argon (High)"},
    {"id": "gemini-4-argon-medium", "label": "Gemini 4 Argon (Medium)"},
    {"id": "gemini-4-argon-low", "label": "Gemini 4 Argon (Low)"},
    {"id": "gemini-4-hydrogen-xhigh", "label": "Gemini 4 Hydrogen (XHigh)"},
    {"id": "gemini-4-hydrogen-high", "label": "Gemini 4 Hydrogen (High)"},
    {"id": "gemini-4-hydrogen-medium", "label": "Gemini 4 Hydrogen (Medium)"},
    {"id": "gemini-4-hydrogen-low", "label": "Gemini 4 Hydrogen (Low)"},
    {"id": "gemini-3.8-flash-high", "label": "Gemini 3.8 Flash (High)"},
    {"id": "gemini-3.8-flash-medium", "label": "Gemini 3.8 Flash (Medium)"},
    {"id": "gemini-3.8-flash-low", "label": "Gemini 3.8 Flash (Low)"},
    {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash Lite"},
    {"id": "claude-opus-5-5-high", "label": "Claude Opus 5.5 (High)"},
    {"id": "claude-opus-5-5-medium", "label": "Claude Opus 5.5 (Medium)"},
    {"id": "claude-opus-5-5-low", "label": "Claude Opus 5.5 (Low)"},
    {"id": "claude-sonnet-5-5-high", "label": "Claude Sonnet 5.5 (High)"},
    {"id": "claude-sonnet-5-5-medium", "label": "Claude Sonnet 5.5 (Medium)"},
    {"id": "claude-sonnet-5-5-low", "label": "Claude Sonnet 5.5 (Low)"},
    {"id": "gpt-oss-120b-medium", "label": "GPT-OSS 120B (Medium)"},
]

ANTIGRAVITY_LABEL_TO_ID = {m["label"].lower(): m["id"] for m in ANTIGRAVITY_MODEL_OPTIONS}


def format_antigravity_model_label(model_id: str) -> str:
    for m in ANTIGRAVITY_MODEL_OPTIONS:
        if m["id"] == model_id:
            return m["label"]
    # Auto-prettify any future model ID released by Antigravity (e.g. "gemini-4-xenon-high" -> "Gemini 4 Xenon (High)")
    parts = model_id.split("-")
    if len(parts) >= 3 and parts[-1] in ("low", "medium", "high", "xhigh"):
        effort = "XHigh" if parts[-1] == "xhigh" else parts[-1].capitalize()
        base = " ".join(p.upper() if p in ("gpt", "oss") else p.capitalize() for p in parts[:-1])
        base = base.replace("Claude Opus 5 5", "Claude Opus 5.5").replace("Claude Sonnet 5 5", "Claude Sonnet 5.5")
        return f"{base} ({effort})"
    return model_id


PROVIDER_DEFAULTS = {
    "antigravity": {
        "name": "本机 Antigravity 直连 (免 Key)",
        "default_model": "gemini-4-carbon-medium",
        "models": [m["id"] for m in ANTIGRAVITY_MODEL_OPTIONS],
        "model_options": ANTIGRAVITY_MODEL_OPTIONS,
    },
    "deepseek": {
        "name": "DeepSeek (深度求索)",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "models": ["deepseek-chat", "deepseek-reasoner"],
    },
    "gemini": {
        "name": "Google Gemini API",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "default_model": "gemini-2.5-flash",
        "models": ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    },
    "openai": {
        "name": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o",
        "models": ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "o3-mini"],
    },
    "anthropic": {
        "name": "Anthropic Claude",
        "base_url": "https://api.anthropic.com/v1",
        "default_model": "claude-sonnet-4-20250514",
        "models": ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
    },
    "siliconflow": {
        "name": "SiliconFlow (硅基流动)",
        "base_url": "https://api.siliconflow.cn/v1",
        "default_model": "deepseek-ai/DeepSeek-V3",
        "models": ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"],
    },
    "openrouter": {
        "name": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "google/gemini-2.5-flash",
        "models": ["google/gemini-2.5-flash", "anthropic/claude-3.7-sonnet", "openai/gpt-4o"],
    },
    "ollama": {
        "name": "Ollama (本地开源大模型)",
        "base_url": "http://localhost:11434/v1",
        "default_model": "qwen2.5:14b",
        "models": ["qwen2.5:14b", "llama3.1:8b", "deepseek-r1:14b"],
    },
    "custom": {
        "name": "自定义 OpenAI 兼容接口",
        "base_url": "",
        "default_model": "",
        "models": [],
    },
}


def get_antigravity_connection_info(runtime_file: str | None = None) -> dict:
    """Check if local Antigravity Language Server ConversationService is reachable."""
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "")
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    app_data = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", os.path.expanduser("~/.gemini/antigravity"))

    if (not addr or not token) and runtime_file and os.path.exists(runtime_file):
        try:
            with open(runtime_file, "r", encoding="utf-8") as f:
                saved = json.load(f)
            addr = addr or saved.get("ls_address", "")
            token = token or saved.get("csrf_token", "")
            app_data = saved.get("app_data_dir", app_data)
        except Exception:
            pass

    if not addr or not token:
        return {"available": False, "reason": "未检测到 ANTIGRAVITY_LS_ADDRESS 环境变量（请从 Antigravity 内启动服务或配置 API Key）"}

    # Normalize localhost -> 127.0.0.1 on Windows to avoid 2000ms IPv6 ::1 fallback delay!
    fast_addr = addr.replace("localhost:", "127.0.0.1:")

    # Quick ping to ListConversations(pageSize=1)
    try:
        req = urllib.request.Request(
            f"http://{fast_addr}/product.v1.ConversationService/ListConversations",
            data=json.dumps({"pageSize": 1}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Connect-Protocol-Version": "1",
                "x-antigravity-csrf-token": token,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as r:
            if r.status == 200:
                # Dynamically discover live available models from ConversationService so new Antigravity releases auto-appear!
                live_options = list(ANTIGRAVITY_MODEL_OPTIONS)
                known_ids = {m["id"] for m in live_options}
                try:
                    probe_req = urllib.request.Request(
                        f"http://{fast_addr}/product.v1.ConversationService/CreateConversation",
                        data=json.dumps({"model": "__scilit_list_models__"}).encode("utf-8"),
                        headers={
                            "Content-Type": "application/json",
                            "Connect-Protocol-Version": "1",
                            "x-antigravity-csrf-token": token,
                        },
                        method="POST",
                    )
                    urllib.request.urlopen(probe_req, timeout=2)
                except urllib.error.HTTPError as he:
                    err_body = he.read().decode("utf-8", errors="ignore")
                    if "available models:" in err_body:
                        raw_list = err_body.split("available models:", 1)[1].split("(error ID:", 1)[0]
                        for mid in [x.strip().rstrip('"}') for x in raw_list.split(",")]:
                            if mid and "tiered" not in mid and mid not in known_ids:
                                known_ids.add(mid)
                                live_options.append({"id": mid, "label": format_antigravity_model_label(mid)})
                except Exception:
                    pass

                return {
                    "available": True,
                    "mode": "ConversationService",
                    "ls_address": fast_addr,
                    "csrf_token": token,
                    "app_data_dir": app_data,
                    "model_options": live_options,
                }
    except Exception as e:
        return {"available": False, "reason": f"Antigravity 本地服务未响应: {e}"}

    return {"available": False, "reason": "未知状态"}


def _call_cs_sync(addr: str, token: str, method: str, payload: dict, timeout: int = 15) -> dict:
    req = urllib.request.Request(
        f"http://{addr}/product.v1.ConversationService/{method}",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": token,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


async def stream_via_local_antigravity(
    system_prompt: str,
    user_prompt: str,
    model: str = "flash",
    history: list[dict] | None = None,
    runtime_file: str | None = None,
) -> AsyncGenerator[str, None]:
    """
    Execute an LLM generation via the documented local Antigravity ConversationService,
    reading incremental/final MODEL_RESPONSE from transcript_full.jsonl, then cleaning up
    the temporary conversation so the user's sidebar remains spotless.
    """
    info = get_antigravity_connection_info(runtime_file)
    if not info.get("available"):
        raise RuntimeError(info.get("reason", "本机 Antigravity 未连接"))

    addr = info["ls_address"]
    token = info["csrf_token"]
    brain_dir = os.path.join(info["app_data_dir"], "brain")

    # Assemble conversation history + strict instruction not to invoke shell/file tools
    parts = [
        "<SYSTEM_INSTRUCTIONS>\n"
        + system_prompt.strip()
        + "\n【重要执行约束】：请直接以纯文本/Markdown 回答以下内容，不要调用任何外部工具（无需读写文件或运行命令）。\n"
        + "</SYSTEM_INSTRUCTIONS>"
    ]
    if history:
        parts.append("<CONVERSATION_HISTORY>")
        for msg in history[-8:]:
            role = "用户" if msg.get("role") == "user" else "AI助手"
            parts.append(f"[{role}]: {msg.get('content', '')}")
        parts.append("</CONVERSATION_HISTORY>")
    parts.append(user_prompt.strip())
    combined_prompt = "\n\n".join(parts)

    raw_model = (model or "gemini-4-carbon-medium").strip()
    resolved_model = ANTIGRAVITY_LABEL_TO_ID.get(raw_model.lower(), raw_model)
    created = await asyncio.to_thread(
        _call_cs_sync,
        addr,
        token,
        "CreateConversation",
        {
            "title": "[SciLit Temp Worker]",
            "model": resolved_model,
            "tags": ["scilit-worker"],
            "prompt": [{"text": combined_prompt}],
        },
    )
    cid = created["conversation"]["id"]

    emitted_len = 0
    try:
        max_wait_secs = 240
        elapsed = 0.0
        interval = 0.8
        while elapsed < max_wait_secs:
            await asyncio.sleep(interval)
            elapsed += interval

            # Check transcript for any partial or completed MODEL_RESPONSE
            t_full = os.path.join(brain_dir, cid, ".system_generated", "logs", "transcript_full.jsonl")
            t_comp = os.path.join(brain_dir, cid, ".system_generated", "logs", "transcript.jsonl")
            t_path = t_full if os.path.exists(t_full) else t_comp

            latest_response = ""
            if os.path.exists(t_path):
                try:
                    with open(t_path, "r", encoding="utf-8", errors="ignore") as f:
                        for line in f:
                            line = line.strip()
                            if not line:
                                continue
                            obj = json.loads(line)
                            if obj.get("type") in ("PLANNER_RESPONSE", "MODEL_RESPONSE") and obj.get("content"):
                                latest_response = obj["content"]
                except Exception:
                    pass

            if len(latest_response) > emitted_len:
                delta = latest_response[emitted_len:]
                emitted_len = len(latest_response)
                yield delta

            st = await asyncio.to_thread(_call_cs_sync, addr, token, "GetConversation", {"conversationId": cid})
            run_state = st.get("state", {}).get("runState", "")
            if run_state == "RUN_STATE_IDLE":
                # Final read once idle
                if os.path.exists(t_path):
                    try:
                        with open(t_path, "r", encoding="utf-8", errors="ignore") as f:
                            for line in f:
                                line = line.strip()
                                if not line:
                                    continue
                                obj = json.loads(line)
                                if obj.get("type") in ("PLANNER_RESPONSE", "MODEL_RESPONSE") and obj.get("content"):
                                    latest_response = obj["content"]
                    except Exception:
                        pass
                if len(latest_response) > emitted_len:
                    yield latest_response[emitted_len:]
                break
    finally:
        # Cleanly delete temporary worker conversation so sidebar stays clean
        try:
            await asyncio.to_thread(_call_cs_sync, addr, token, "DeleteConversation", {"conversationId": cid})
        except Exception:
            pass


async def stream_via_external_provider(
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    system_prompt: str,
    user_prompt: str,
    history: list[dict] | None = None,
) -> AsyncGenerator[str, None]:
    """Stream tokens from Gemini, Anthropic, or any OpenAI-compatible API."""
    p_info = PROVIDER_DEFAULTS.get(provider, PROVIDER_DEFAULTS["custom"])
    base_url = (base_url or p_info.get("base_url", "")).rstrip("/")
    model = model or p_info.get("default_model", "gpt-4o")

    if provider == "gemini":
        url = f"{base_url}/models/{model}:streamGenerateContent?alt=sse&key={api_key}"
        contents = []
        if history:
            for m in history[-8:]:
                role = "user" if m.get("role") == "user" else "model"
                contents.append({"role": role, "parts": [{"text": m.get("content", "")}]})
        contents.append({"role": "user", "parts": [{"text": user_prompt}]})
        payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {"temperature": 0.2},
        }
        resp = await asyncio.to_thread(
            lambda: __import__("requests").post(url, json=payload, stream=True, timeout=180)
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Gemini API 错误 ({resp.status_code}): {resp.text[:300]}")
        for raw_line in resp.iter_lines(decode_unicode=True):
            if raw_line and raw_line.startswith("data:"):
                data_str = raw_line[5:].strip()
                if not data_str or data_str == "[DONE]":
                    continue
                obj = json.loads(data_str)
                for cand in obj.get("candidates", []):
                    for part in cand.get("content", {}).get("parts", []):
                        if "text" in part:
                            yield part["text"]
        return

    if provider == "anthropic":
        url = f"{base_url}/messages"
        msgs = []
        if history:
            for m in history[-8:]:
                msgs.append({"role": "user" if m.get("role") == "user" else "assistant", "content": m.get("content", "")})
        msgs.append({"role": "user", "content": user_prompt})
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        payload = {
            "model": model,
            "max_tokens": 8192,
            "system": system_prompt,
            "messages": msgs,
            "stream": True,
        }
        resp = await asyncio.to_thread(
            lambda: __import__("requests").post(url, headers=headers, json=payload, stream=True, timeout=180)
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Claude API 错误 ({resp.status_code}): {resp.text[:300]}")
        for raw_line in resp.iter_lines(decode_unicode=True):
            if raw_line and raw_line.startswith("data:"):
                data_str = raw_line[5:].strip()
                if not data_str:
                    continue
                obj = json.loads(data_str)
                if obj.get("type") == "content_block_delta":
                    txt = obj.get("delta", {}).get("text", "")
                    if txt:
                        yield txt
        return

    # Standard OpenAI-compatible Chat Completions (OpenAI, DeepSeek, SiliconFlow, OpenRouter, Ollama, Custom)
    url = f"{base_url}/chat/completions"
    msgs = [{"role": "system", "content": system_prompt}]
    if history:
        for m in history[-8:]:
            msgs.append({"role": m.get("role", "user"), "content": m.get("content", "")})
    msgs.append({"role": "user", "content": user_prompt})
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = {
        "model": model,
        "messages": msgs,
        "temperature": 0.2,
        "stream": True,
    }
    resp = await asyncio.to_thread(
        lambda: __import__("requests").post(url, headers=headers, json=payload, stream=True, timeout=180)
    )
    if resp.status_code != 200:
        raise RuntimeError(f"AI 接口错误 ({resp.status_code}): {resp.text[:300]}")
    for raw_line in resp.iter_lines(decode_unicode=True):
        if raw_line and raw_line.startswith("data:"):
            data_str = raw_line[5:].strip()
            if data_str == "[DONE]":
                break
            try:
                obj = json.loads(data_str)
                choices = obj.get("choices", [])
                if choices:
                    delta = choices[0].get("delta", {}).get("content", "")
                    if delta:
                        yield delta
            except Exception:
                pass
