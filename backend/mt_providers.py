"""
Non-AI Traditional Machine Translation Providers (Zero LLM Token Consumption).
Uses pure Python standard library only (zero resident RAM overhead).
Supported engines:
1. `google_free` — Keyless public Google GTX machine translation (0 config, 0 tokens)
2. `baidu`       — Official Baidu Translate Open Platform API (`appid` + `secret_key`, MD5 sign)
3. `youdao`      — Official Youdao Zhiyun API v3 (`app_id` + `secret_key`, SHA256 sign)
4. `deepl`       — Official DeepL Free / Pro REST API (`secret_key` = Auth Key)
"""

import json
import time
import uuid
import hashlib
import urllib.parse
import urllib.request
import urllib.error


def _translate_one_google_free(text: str, sl: str = "en", tl: str = "zh-CN") -> str:
    if not text.strip():
        return text
    q = urllib.parse.quote(text)
    url = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl={sl}&tl={tl}&dt=t&q={q}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if isinstance(data, list) and data and isinstance(data[0], list):
        return "".join(seg[0] for seg in data[0] if seg and seg[0])
    return text


def _translate_one_baidu(text: str, app_id: str, secret_key: str, sl: str = "en", tl: str = "zh") -> str:
    if not text.strip():
        return text
    if not app_id or not secret_key:
        raise ValueError("请先在设置中填写百度翻译开放平台的 AppID 和密钥 (Secret Key)")
    salt = str(int(time.time() * 1000))
    sign_raw = f"{app_id}{text}{salt}{secret_key}"
    sign = hashlib.md5(sign_raw.encode("utf-8")).hexdigest()
    form = urllib.parse.urlencode({
        "q": text,
        "from": sl,
        "to": "zh" if tl.startswith("zh") else tl,
        "appid": app_id.strip(),
        "salt": salt,
        "sign": sign,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://fanyi-api.baidu.com/api/trans/vip/translate",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if data.get("error_code"):
        raise ValueError(f"百度翻译接口报错 ({data['error_code']}): {data.get('error_msg', '')}")
    res = data.get("trans_result") or []
    return "\n".join(item.get("dst", "") for item in res) if res else text


def _truncate_youdao(q: str) -> str:
    size = len(q)
    return q if size <= 20 else f"{q[:10]}{size}{q[size - 10:]}"


def _translate_one_youdao(text: str, app_key: str, app_secret: str, sl: str = "en", tl: str = "zh-CHS") -> str:
    if not text.strip():
        return text
    if not app_key or not app_secret:
        raise ValueError("请先在设置中填写有道智云翻译的应用 ID (AppKey) 和应用密钥 (AppSecret)")
    curtime = str(int(time.time()))
    salt = str(uuid.uuid4())
    sign_str = f"{app_key.strip()}{_truncate_youdao(text)}{salt}{curtime}{app_secret.strip()}"
    sign = hashlib.sha256(sign_str.encode("utf-8")).hexdigest()
    form = urllib.parse.urlencode({
        "q": text,
        "from": sl,
        "to": "zh-CHS" if tl.startswith("zh") else tl,
        "appKey": app_key.strip(),
        "salt": salt,
        "sign": sign,
        "signType": "v3",
        "curtime": curtime,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://openapi.youdao.com/api",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    err = str(data.get("errorCode", "0"))
    if err != "0":
        raise ValueError(f"有道智云翻译接口报错 (errorCode={err})")
    trans = data.get("translation") or []
    return "\n".join(trans) if trans else text


def _translate_one_deepl(text: str, auth_key: str, sl: str = "EN", tl: str = "ZH") -> str:
    if not text.strip():
        return text
    if not auth_key:
        raise ValueError("请先在设置中填写 DeepL API Auth Key")
    key = auth_key.strip()
    host = "https://api-free.deepl.com" if key.endswith(":fx") else "https://api.deepl.com"
    body = json.dumps({
        "text": [text],
        "source_lang": sl.upper()[:2],
        "target_lang": "ZH" if tl.lower().startswith("zh") else tl.upper()[:2],
    }).encode("utf-8")
    req = urllib.request.Request(
        f"{host}/v2/translate",
        data=body,
        headers={
            "Authorization": f"DeepL-Auth-Key {key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    arr = data.get("translations") or []
    return arr[0].get("text", text) if arr else text


def translate_texts_non_ai(
    engine: str,
    texts: list[str],
    app_id: str = "",
    secret_key: str = "",
    source: str = "en",
    target: str = "zh-CN",
) -> list[str]:
    out = []
    for idx, t in enumerate(texts):
        if idx > 0 and engine in ("baidu", "youdao"):
            # Respect standard free-tier QPS rate limits (1–5 QPS)
            time.sleep(0.22)
        if engine == "google_free":
            out.append(_translate_one_google_free(t, sl=source, tl=target))
        elif engine == "baidu":
            out.append(_translate_one_baidu(t, app_id=app_id, secret_key=secret_key, sl=source, tl=target))
        elif engine == "youdao":
            out.append(_translate_one_youdao(t, app_key=app_id, app_secret=secret_key, sl=source, tl=target))
        elif engine == "deepl":
            out.append(_translate_one_deepl(t, auth_key=secret_key or app_id, sl=source, tl=target))
        else:
            raise ValueError(f"不支持的非 AI 翻译引擎: {engine}")
    return out
