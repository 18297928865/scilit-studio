"""
Encrypted Remote Endpoint Beacon & Auto-Tunnel Manager for SciLit Studio.
- Only active when the host machine's local Antigravity service is running (`host_ready == True`).
- Automatically establishes a lightweight HTTPS reverse tunnel (`ssh -R 80:127.0.0.1:8765 nokey@localhost.run`)
  so remote devices (including GitHub Pages HTTPS) can reach this host without manual URL copying.
- Encrypts `{ antigravity_ready, remote_urls, lan_urls, updated_at }` using AES-256-GCM keyed by
  `SHA256(host_pbkdf2_hash_bytes + b":scilit-host-beacon-v1")`, so ONLY someone who knows the exact
  `host` password can decrypt the remote address in their browser via Web Crypto API.
- Publishes the ciphertext-only beacon to a dedicated GitHub Gist via `gh api` (sub-second updates,
  zero git history noise in `scilit-studio`).
"""

import os
import re
import json
import time
import base64
import shutil
import hashlib
import secrets
import threading
import subprocess
from datetime import datetime, timezone
from typing import Callable, Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

BEACON_FILENAME = "scilit_host_beacon.json"
BEACON_KEY_DOMAIN = b":scilit-host-beacon-v1"
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")
TUNNEL_URL_RE = re.compile(r"https://[a-zA-Z0-9][a-zA-Z0-9.-]*\.(?:lhr\.life|localhost\.run|trycloudflare\.com)")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def encrypt_beacon_payload(payload: dict, salt_hex: str, pwd_hash_hex: str) -> dict:
    """Encrypt JSON payload with AES-256-GCM derived from the host PBKDF2-SHA256 password hash."""
    dk_bytes = bytes.fromhex(pwd_hash_hex)
    aes_key = hashlib.sha256(dk_bytes + BEACON_KEY_DOMAIN).digest()
    iv = secrets.token_bytes(12)
    plaintext = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    ct = AESGCM(aes_key).encrypt(iv, plaintext, None)
    return {
        "v": 1,
        "kdf": "PBKDF2-SHA256",
        "iterations": 120000,
        "salt": salt_hex,
        "iv": base64.b64encode(iv).decode("ascii"),
        "ct": base64.b64encode(ct).decode("ascii"),
        "updated_at": _now_iso(),
    }


class RemoteBeaconManager:
    def __init__(
        self,
        root_dir: str,
        get_host_crypto_fn: Callable[[], Optional[tuple[str, str]]],
        is_agy_ready_fn: Callable[[], bool],
        get_lan_urls_fn: Callable[[], list[str]],
        port: int = 8765,
    ):
        self.root_dir = root_dir
        self.state_file = os.path.join(root_dir, ".scilit_beacon_state.json")
        self.config_file = os.path.join(root_dir, "beacon_config.json")
        self.get_host_crypto_fn = get_host_crypto_fn
        self.is_agy_ready_fn = is_agy_ready_fn
        self.get_lan_urls_fn = get_lan_urls_fn
        self.port = port

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._tunnel_proc: Optional[subprocess.Popen] = None
        self._tunnel_url: str = ""
        self._gist_id: str = ""
        self._gist_owner: str = ""
        self._last_published_at: str = ""
        self._last_error: str = ""
        self._worker_thread: Optional[threading.Thread] = None

        self._load_state()

    def _load_state(self) -> None:
        for path in (self.state_file, self.config_file):
            if os.path.exists(path):
                try:
                    with open(path, "r", encoding="utf-8") as f:
                        d = json.load(f)
                    if d.get("gist_id"):
                        self._gist_id = d["gist_id"]
                    if d.get("gist_owner"):
                        self._gist_owner = d["gist_owner"]
                except Exception:
                    pass

    def _save_state(self) -> None:
        data = {
            "gist_id": self._gist_id,
            "gist_owner": self._gist_owner,
            "raw_url": (
                f"https://gist.githubusercontent.com/{self._gist_owner}/{self._gist_id}/raw/{BEACON_FILENAME}"
                if (self._gist_owner and self._gist_id)
                else ""
            ),
            "api_url": f"https://api.github.com/gists/{self._gist_id}" if self._gist_id else "",
            "updated_at": _now_iso(),
        }
        try:
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            # Public non-secret pointer (only Gist ID; Gist contents are AES-256-GCM encrypted)
            with open(self.config_file, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "gist_id": data["gist_id"],
                        "gist_owner": data["gist_owner"],
                        "raw_url": data["raw_url"],
                        "api_url": data["api_url"],
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )
        except Exception:
            pass

    def _ensure_gist(self, initial_content_str: str) -> bool:
        if not shutil.which("gh"):
            self._last_error = "未检测到 gh CLI"
            return False

        if self._gist_id:
            return True

        try:
            payload = {
                "description": "SciLit Studio Encrypted Host Beacon (AES-256-GCM ciphertext only)",
                "public": False,
                "files": {BEACON_FILENAME: {"content": initial_content_str}},
            }
            p = subprocess.run(
                ["gh", "api", "gists", "-X", "POST", "--input", "-"],
                input=json.dumps(payload),
                text=True,
                capture_output=True,
                timeout=20,
            )
            if p.returncode != 0:
                self._last_error = (p.stderr or p.stdout or "创建 Gist 失败").strip()[:300]
                return False
            resp = json.loads(p.stdout)
            self._gist_id = resp.get("id", "")
            self._gist_owner = (resp.get("owner") or {}).get("login", "")
            self._save_state()
            self._last_published_at = _now_iso()
            self._last_error = ""
            return bool(self._gist_id)
        except Exception as e:
            self._last_error = str(e)
            return False

    def publish_now(self, force_offline: bool = False) -> bool:
        """Encrypt current host remote status & URLs and push to GitHub Gist."""
        crypto = self.get_host_crypto_fn()
        if not crypto:
            return False
        salt_hex, pwd_hash_hex = crypto

        agy_ready = False if force_offline else bool(self.is_agy_ready_fn())
        with self._lock:
            tunnel_url = "" if (force_offline or not agy_ready) else self._tunnel_url

        remote_urls = [tunnel_url] if tunnel_url else []
        lan_urls = [] if (force_offline or not agy_ready) else (self.get_lan_urls_fn() or [])

        inner_payload = {
            "antigravity_ready": agy_ready,
            "remote_urls": remote_urls,
            "lan_urls": lan_urls,
            "updated_at": _now_iso(),
        }
        envelope = encrypt_beacon_payload(inner_payload, salt_hex, pwd_hash_hex)
        content_str = json.dumps(envelope, ensure_ascii=False, indent=2)

        if not self._gist_id:
            return self._ensure_gist(content_str)

        if not shutil.which("gh"):
            self._last_error = "未检测到 gh CLI"
            return False

        try:
            patch_body = {"files": {BEACON_FILENAME: {"content": content_str}}}
            p = subprocess.run(
                ["gh", "api", f"gists/{self._gist_id}", "-X", "PATCH", "--input", "-"],
                input=json.dumps(patch_body),
                text=True,
                capture_output=True,
                timeout=20,
            )
            if p.returncode != 0:
                self._last_error = (p.stderr or p.stdout or "更新 Gist 失败").strip()[:300]
                return False
            self._last_published_at = _now_iso()
            self._last_error = ""
            return True
        except Exception as e:
            self._last_error = str(e)
            return False

    def _run_tunnel_loop(self) -> None:
        if os.environ.get("SCILIT_DISABLE_AUTO_TUNNEL", "").strip() in ("1", "true", "yes"):
            self.publish_now()
            return

        ssh_bin = shutil.which("ssh")
        if not ssh_bin:
            self._last_error = "未找到 ssh，无法自动建立远程 HTTPS 隧道"
            self.publish_now()
            return

        backoff = 5
        while not self._stop_event.is_set():
            # Only maintain public HTTPS tunnel when local Antigravity is actually active!
            if not self.is_agy_ready_fn():
                with self._lock:
                    if self._tunnel_url:
                        self._tunnel_url = ""
                self.publish_now(force_offline=True)
                self._stop_event.wait(15)
                continue

            cmd = [
                ssh_bin,
                "-o", "StrictHostKeyChecking=no",
                "-o", "UserKnownHostsFile=NUL" if os.name == "nt" else "/dev/null",
                "-o", "ServerAliveInterval=30",
                "-o", "ServerAliveCountMax=3",
                "-o", "ExitOnForwardFailure=yes",
                "-o", "BatchMode=yes",
                "-T",
                "-R", f"80:127.0.0.1:{self.port}",
                "nokey@localhost.run",
            ]
            try:
                creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=creationflags,
                )
                with self._lock:
                    self._tunnel_proc = proc

                got_url = False
                if proc.stdout:
                    for raw_line in proc.stdout:
                        if self._stop_event.is_set():
                            break
                        clean = ANSI_RE.sub("", raw_line).strip()
                        if not clean:
                            continue
                        m = TUNNEL_URL_RE.search(clean)
                        if m:
                            url = m.group(0).rstrip("/")
                            # Ignore localhost.run docs/admin URLs
                            if any(bad in url for bad in ("admin.localhost.run", "docs.localhost.run")):
                                continue
                            with self._lock:
                                changed = url != self._tunnel_url
                                self._tunnel_url = url
                            if changed or not got_url:
                                got_url = True
                                backoff = 5
                                self.publish_now()
                proc.wait(timeout=5)
            except Exception as e:
                self._last_error = f"远程隧道异常: {e}"
            finally:
                with self._lock:
                    self._tunnel_proc = None

            if not self._stop_event.is_set():
                self._stop_event.wait(backoff)
                backoff = min(backoff * 2, 30)

    def start(self) -> None:
        if self._worker_thread and self._worker_thread.is_alive():
            return
        self._stop_event.clear()
        self._worker_thread = threading.Thread(target=self._run_tunnel_loop, name="scilit-remote-beacon", daemon=True)
        self._worker_thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            proc = self._tunnel_proc
            self._tunnel_proc = None
            self._tunnel_url = ""
        if proc:
            try:
                proc.terminate()
            except Exception:
                pass
        try:
            self.publish_now(force_offline=True)
        except Exception:
            pass

    def get_status(self) -> dict:
        with self._lock:
            t_url = self._tunnel_url
        return {
            "active": bool(t_url and self.is_agy_ready_fn()),
            "remote_url": t_url,
            "gist_id": self._gist_id,
            "last_published_at": self._last_published_at,
            "last_error": self._last_error,
        }
