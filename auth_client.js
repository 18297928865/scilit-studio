/**
 * SciLit Studio — Unified Authentication & Remote Host Bridge Client
 * Supports:
 * 1. Server Account Login/Register (Host `host` privilege account + isolated standard accounts)
 * 2. Remote Host Connection (access this machine's library & Antigravity from LAN / tunnel / GitHub Pages)
 * 3. Offline Browser-Only Password Accounts (when visiting static GitHub Pages without a server)
 */

(function () {
  const KEY_SERVER_BASE = "scilit_remote_server_base";
  const KEY_TOKEN = "scilit_auth_token";
  const KEY_USER = "scilit_auth_user";
  const KEY_LOCAL_USERS = "scilit_offline_users_v1";

  async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    // Simple deterministic fallback for insecure non-HTTPS LAN if subtle unavailable
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  class SciLitAuthClient {
    constructor() {
      this.serverBase = (localStorage.getItem(KEY_SERVER_BASE) || "").replace(/\/+$/, "");
      this.token = localStorage.getItem(KEY_TOKEN) || "";
      this.user = this._loadStoredUser();
      this.lanUrls = [];
      this.hostAntigravityReady = false;
    }

    _loadStoredUser() {
      try {
        const raw = localStorage.getItem(KEY_USER);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    setServerBase(url) {
      this.serverBase = (url || "").trim().replace(/\/+$/, "");
      if (this.serverBase) {
        localStorage.setItem(KEY_SERVER_BASE, this.serverBase);
      } else {
        localStorage.removeItem(KEY_SERVER_BASE);
      }
    }

    getServerBase() {
      return this.serverBase;
    }

    apiUrl(path) {
      const clean = path.startsWith("/") ? path : `/${path}`;
      return this.serverBase ? `${this.serverBase}${clean}` : clean;
    }

    assetUrl(relPath) {
      if (!relPath) return "";
      if (/^(https?:|data:|blob:)/i.test(relPath)) return relPath;
      const clean = relPath.replace(/^\/+/, "");
      const full = this.serverBase ? `${this.serverBase}/${clean}` : clean;
      if (this.token && (clean.startsWith("library/") || clean.startsWith("user-library/"))) {
        const sep = full.includes("?") ? "&" : "?";
        return `${full}${sep}token=${encodeURIComponent(this.token)}`;
      }
      return full;
    }

    async apiFetch(path, options = {}) {
      const headers = new Headers(options.headers || {});
      if (this.token && !headers.has("Authorization")) {
        headers.set("Authorization", `Bearer ${this.token}`);
      }
      return fetch(this.apiUrl(path), { ...options, headers });
    }

    setSession(user, token) {
      this.user = user || null;
      this.token = token || "";
      if (this.user) {
        localStorage.setItem(KEY_USER, JSON.stringify(this.user));
        localStorage.setItem("scilit_active_profile", this.user.is_host ? "host" : this.user.username);
      } else {
        localStorage.removeItem(KEY_USER);
      }
      if (this.token) {
        localStorage.setItem(KEY_TOKEN, this.token);
      } else {
        localStorage.removeItem(KEY_TOKEN);
      }
    }

    clearSession() {
      this.setSession(null, "");
    }

    isLoggedIn() {
      return !!this.user;
    }

    isHost() {
      return !!(this.user && this.user.is_host);
    }

    getActiveProfileKey() {
      if (this.user) return this.user.is_host ? "host" : `user_${this.user.username}`;
      return localStorage.getItem("scilit_active_profile") || "guest";
    }

    async loginServer(username, password) {
      const r = await this.apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || `登录失败 (${r.status})`);
      this.setSession(data.user, data.token);
      return data.user;
    }

    async registerServer(username, password, displayName = "") {
      const r = await this.apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, display_name: displayName }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || `注册失败 (${r.status})`);
      this.setSession(data.user, data.token);
      return data.user;
    }

    async logoutServer() {
      try {
        if (window.scilitAI?.serverOnline) {
          await this.apiFetch("/api/auth/logout", { method: "POST" });
        }
      } catch (_) {}
      this.clearSession();
    }

    async changePasswordServer(oldPassword, newPassword) {
      const r = await this.apiFetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || `修改密码失败 (${r.status})`);
      return true;
    }

    /* -------- Offline Browser-Only Password Accounts (Static GitHub Pages Mode) -------- */
    _getOfflineUsers() {
      try {
        return JSON.parse(localStorage.getItem(KEY_LOCAL_USERS) || "{}");
      } catch (_) {
        return {};
      }
    }

    async registerOffline(username, password, displayName = "") {
      const uname = (username || "").trim().toLowerCase();
      if (!/^[a-z0-9_\-]{3,32}$/.test(uname)) throw new Error("用户名需为 3–32 位字母、数字、下划线或短横线");
      if (!password || password.length < 4) throw new Error("密码至少 4 位");
      const users = this._getOfflineUsers();
      if (users[uname]) throw new Error("该离线用户名已存在，请直接登录");
      const salt = Math.random().toString(36).slice(2, 12);
      const hash = await sha256Hex(`${salt}:${password}`);
      users[uname] = {
        username: uname,
        display_name: (displayName || "").trim() || uname,
        salt,
        hash,
        role: "offline",
      };
      localStorage.setItem(KEY_LOCAL_USERS, JSON.stringify(users));
      const pub = { username: uname, display_name: users[uname].display_name, role: "offline", is_host: false, can_use_antigravity: false };
      this.setSession(pub, "");
      return pub;
    }

    async loginOffline(username, password) {
      const uname = (username || "").trim().toLowerCase();
      const users = this._getOfflineUsers();
      const rec = users[uname];
      if (!rec) throw new Error("离线账号不存在，请先注册或连接本机服务器");
      const hash = await sha256Hex(`${rec.salt}:${password || ""}`);
      if (hash !== rec.hash) throw new Error("密码错误");
      const pub = { username: uname, display_name: rec.display_name, role: "offline", is_host: false, can_use_antigravity: false };
      this.setSession(pub, "");
      return pub;
    }
  }

  window.scilitAuth = new SciLitAuthClient();
})();
