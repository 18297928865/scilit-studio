"""
Multi-User Password Authentication & Special Host Account Management for SciLit Studio.
- Salted PBKDF2-HMAC-SHA256 password hashing (stdlib only)
- Persistent 30-day session tokens (.scilit_sessions.json)
- Special Host Account (`host`):
  * Bound to the host machine's main `library/`
  * Authorized to invoke this machine's local Antigravity engine even from remote devices
- Standard Registered Accounts (`user`):
  * Isolated per-user disk library under `users_data/<username>/library/`
  * Cannot access host library or host Antigravity engine
"""

import os
import re
import json
import hmac
import socket
import hashlib
import secrets
from datetime import datetime, timezone, timedelta
from typing import Optional

HOST_USERNAME = "host"
DEFAULT_HOST_PASSWORD = os.environ.get("SCILIT_HOST_PASSWORD", "SciLit@2026")
SESSION_TTL_DAYS = 30
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_\-]{3,32}$")


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _hash_password(password: str, salt_hex: Optional[str] = None) -> tuple[str, str]:
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return salt.hex(), dk.hex()


def _verify_password(password: str, salt_hex: str, expected_hash: str) -> bool:
    _, actual_hash = _hash_password(password, salt_hex)
    return hmac.compare_digest(actual_hash, expected_hash)


def get_lan_urls(port: int = 8765) -> list[str]:
    ips = []
    # Preferred outbound LAN IP
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith(("127.", "169.254.", "198.18.", "198.19.")):
            ips.append(ip)
    except Exception:
        pass
    # Fallback all non-loopback IPv4 interfaces
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.", "198.18.", "198.19.")) and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return [f"http://{ip}:{port}" for ip in ips]


class AuthStore:
    def __init__(self, root_dir: str):
        self.root_dir = root_dir
        self.users_path = os.path.join(root_dir, ".scilit_users.json")
        self.sessions_path = os.path.join(root_dir, ".scilit_sessions.json")
        self._ensure_host_account()

    def _load_users(self) -> dict:
        if not os.path.exists(self.users_path):
            return {}
        try:
            with open(self.users_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}

    def _save_users(self, users: dict) -> None:
        with open(self.users_path, "w", encoding="utf-8") as f:
            json.dump(users, f, ensure_ascii=False, indent=2)

    def _load_sessions(self) -> dict:
        if not os.path.exists(self.sessions_path):
            return {}
        try:
            with open(self.sessions_path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            now = _now_utc().isoformat()
            cleaned = {k: v for k, v in raw.items() if v.get("expires_at", "") > now}
            if len(cleaned) != len(raw):
                self._save_sessions(cleaned)
            return cleaned
        except Exception:
            return {}

    def _save_sessions(self, sessions: dict) -> None:
        with open(self.sessions_path, "w", encoding="utf-8") as f:
            json.dump(sessions, f, ensure_ascii=False, indent=2)

    def _ensure_host_account(self) -> None:
        users = self._load_users()
        if HOST_USERNAME not in users:
            salt, pwd_hash = _hash_password(DEFAULT_HOST_PASSWORD)
            users[HOST_USERNAME] = {
                "username": HOST_USERNAME,
                "display_name": "本机特权账号 (Host)",
                "role": "host",
                "salt": salt,
                "password_hash": pwd_hash,
                "created_at": _now_utc().isoformat(),
            }
            self._save_users(users)

    def public_user(self, rec: dict) -> dict:
        is_host = rec.get("role") == "host"
        return {
            "username": rec["username"],
            "display_name": rec.get("display_name") or rec["username"],
            "role": rec.get("role", "user"),
            "is_host": is_host,
            "can_use_antigravity": is_host,
        }

    def register(self, username: str, password: str, display_name: str = "") -> tuple[dict, str]:
        uname = (username or "").strip().lower()
        if not USERNAME_RE.match(uname):
            raise ValueError("用户名需为 3–32 位字母、数字、下划线或短横线")
        if uname == HOST_USERNAME:
            raise ValueError("host 为本机保留特权账号名，请更换其他用户名")
        if not password or len(password) < 4:
            raise ValueError("密码长度至少为 4 位")

        users = self._load_users()
        if uname in users:
            raise ValueError("该用户名已存在，请直接登录或更换用户名")

        salt, pwd_hash = _hash_password(password)
        rec = {
            "username": uname,
            "display_name": (display_name or "").strip() or uname,
            "role": "user",
            "salt": salt,
            "password_hash": pwd_hash,
            "created_at": _now_utc().isoformat(),
        }
        users[uname] = rec
        self._save_users(users)

        # Ensure isolated user library folder exists
        os.makedirs(self.get_user_library_dir(rec), exist_ok=True)
        token = self._create_session(uname)
        return self.public_user(rec), token

    def login(self, username: str, password: str) -> tuple[dict, str]:
        uname = (username or "").strip().lower()
        users = self._load_users()
        rec = users.get(uname)
        if not rec or not _verify_password(password or "", rec["salt"], rec["password_hash"]):
            raise ValueError("用户名或密码错误")
        os.makedirs(self.get_user_library_dir(rec), exist_ok=True)
        token = self._create_session(uname)
        return self.public_user(rec), token

    def change_password(self, username: str, old_password: str, new_password: str) -> None:
        if not new_password or len(new_password) < 4:
            raise ValueError("新密码长度至少为 4 位")
        users = self._load_users()
        rec = users.get(username)
        if not rec or not _verify_password(old_password or "", rec["salt"], rec["password_hash"]):
            raise ValueError("原密码不正确")
        salt, pwd_hash = _hash_password(new_password)
        rec["salt"] = salt
        rec["password_hash"] = pwd_hash
        rec["updated_at"] = _now_utc().isoformat()
        users[username] = rec
        self._save_users(users)

    def _create_session(self, username: str) -> str:
        sessions = self._load_sessions()
        token = secrets.token_urlsafe(32)
        sessions[token] = {
            "username": username,
            "created_at": _now_utc().isoformat(),
            "expires_at": (_now_utc() + timedelta(days=SESSION_TTL_DAYS)).isoformat(),
        }
        self._save_sessions(sessions)
        return token

    def get_user_by_token(self, token: Optional[str]) -> Optional[dict]:
        if not token:
            return None
        sessions = self._load_sessions()
        sess = sessions.get(token)
        if not sess:
            return None
        users = self._load_users()
        rec = users.get(sess["username"])
        if not rec:
            return None
        return self.public_user(rec)

    def revoke_token(self, token: Optional[str]) -> None:
        if not token:
            return
        sessions = self._load_sessions()
        if token in sessions:
            del sessions[token]
            self._save_sessions(sessions)

    def get_user_library_dir(self, user: dict) -> str:
        if user.get("role") == "host" or user.get("is_host"):
            return os.path.join(self.root_dir, "library")
        uname = user["username"]
        return os.path.join(self.root_dir, "users_data", uname, "library")

    def get_user_url_prefix(self, user: dict) -> str:
        if user.get("role") == "host" or user.get("is_host"):
            return "library"
        return f"user-library/{user['username']}"

    def get_host_crypto_material(self) -> Optional[tuple[str, str]]:
        """Return `(salt_hex, password_hash_hex)` for the host account to derive encrypted beacon keys."""
        users = self._load_users()
        rec = users.get(HOST_USERNAME)
        if not rec or not rec.get("salt") or not rec.get("password_hash"):
            return None
        return rec["salt"], rec["password_hash"]
