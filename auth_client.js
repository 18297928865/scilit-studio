/**
 * SciLit Studio — Unified Authentication & On-Demand Antigravity Bridge Client
 * - Unified single login entry for both `host` and standard users (no port clutter in login!)
 * - Automatic localhost (`127.0.0.1:8765`) detection when running on the host PC
 * - Remote/port bridge configuration is deferred strictly to when calling Local Antigravity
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
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  function hexToBytes(hex) {
    const clean = String(hex || "").trim();
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function base64ToBytes(b64) {
    const bin = atob(String(b64 || ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function decryptHostBeaconEnvelope(envelope, password) {
    if (!envelope || !envelope.salt || !envelope.iv || !envelope.ct) return null;
    if (!(window.crypto && window.crypto.subtle)) return null;
    const enc = new TextEncoder();
    const saltBytes = hexToBytes(envelope.salt);
    const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const dkBits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: saltBytes, iterations: envelope.iterations || 120000, hash: "SHA-256" },
      baseKey,
      256
    );
    const dkBytes = new Uint8Array(dkBits);
    const domainBytes = enc.encode(":scilit-host-beacon-v1");
    const combined = new Uint8Array(dkBytes.length + domainBytes.length);
    combined.set(dkBytes, 0);
    combined.set(domainBytes, dkBytes.length);
    const aesKeyBytes = await crypto.subtle.digest("SHA-256", combined);
    const aesKey = await crypto.subtle.importKey("raw", aesKeyBytes, "AES-GCM", false, ["decrypt"]);
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
      aesKey,
      base64ToBytes(envelope.ct)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  class SciLitAuthClient {
    constructor() {
      this.serverBase = (localStorage.getItem(KEY_SERVER_BASE) || "").replace(/\/+$/, "");
      this.autoDetectedBase = ""; // e.g. "http://127.0.0.1:8765" when visiting GitHub Pages on the host PC itself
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
      let val = (url || "").trim().replace(/\/+$/, "");
      if (val && /^\d{2,5}$/.test(val)) {
        val = `http://127.0.0.1:${val}`;
      } else if (val && !/^https?:\/\//i.test(val)) {
        val = `http://${val}`;
      }
      this.serverBase = val;
      if (this.serverBase) {
        localStorage.setItem(KEY_SERVER_BASE, this.serverBase);
      } else {
        localStorage.removeItem(KEY_SERVER_BASE);
      }
    }

    getServerBase() {
      return this.serverBase;
    }

    getEffectiveBase() {
      return this.serverBase || this.autoDetectedBase || "";
    }

    apiUrl(path) {
      const clean = path.startsWith("/") ? path : `/${path}`;
      const base = this.getEffectiveBase();
      return base ? `${base}${clean}` : clean;
    }

    assetUrl(relPath) {
      if (!relPath) return "";
      if (/^(https?:|data:|blob:)/i.test(relPath)) return relPath;
      const clean = relPath.replace(/^\/+/, "");
      const base = this.getEffectiveBase();
      const full = base ? `${base}/${clean}` : clean;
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
        if (window.scilitAI?.serverOnline && this.token) {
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

    /**
     * Automatically discover & verify the host machine's live remote URL when logging in as `host`
     * from another machine (e.g., via GitHub Pages). Decrypts the AES-256-GCM beacon using the user's
     * password; succeeds ONLY if the password is correct AND the host's Antigravity is currently running.
     */
    async discoverHostRemoteUrl(password) {
      try {
        const cfgResp = await fetch(`./beacon_config.json?t=${Date.now()}`, { cache: "no-store" });
        if (!cfgResp.ok) return { found: false };
        const cfg = await cfgResp.json();
        if (!cfg || !cfg.gist_id) return { found: false };

        let envelope = null;
        // Prefer GitHub Gist API first (zero CDN staleness -> sub-second updates)
        if (cfg.api_url) {
          try {
            const gResp = await fetch(`${cfg.api_url}?t=${Date.now()}`, {
              headers: { Accept: "application/vnd.github+json" },
              cache: "no-store",
            });
            if (gResp.ok) {
              const gJson = await gResp.json();
              const content = gJson?.files?.["scilit_host_beacon.json"]?.content;
              if (content) envelope = JSON.parse(content);
            }
          } catch (_) {}
        }
        // Fallback to raw gist URL
        if (!envelope && cfg.raw_url) {
          try {
            const rResp = await fetch(`${cfg.raw_url}?t=${Date.now()}`, { cache: "no-store" });
            if (rResp.ok) envelope = await rResp.json();
          } catch (_) {}
        }
        if (!envelope) return { found: false };

        let payload = null;
        try {
          payload = await decryptHostBeaconEnvelope(envelope, password);
        } catch (_) {
          // AES-GCM tag mismatch => password does not match host's current password
          return { found: true, passwordValid: false };
        }
        if (!payload) return { found: true, passwordValid: false };

        if (!payload.antigravity_ready) {
          return { found: true, passwordValid: true, antigravityReady: false, liveUrl: "" };
        }

        const candidates = [];
        for (const u of payload.remote_urls || []) {
          if (u && !candidates.includes(u)) candidates.push(u.replace(/\/+$/, ""));
        }
        if (location.protocol !== "https:") {
          for (const u of payload.lan_urls || []) {
            if (u && !candidates.includes(u)) candidates.push(u.replace(/\/+$/, ""));
          }
        }

        for (const base of candidates) {
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 6500);
            const stResp = await fetch(`${base}/api/status`, { signal: ctrl.signal });
            clearTimeout(timer);
            if (!stResp.ok) continue;
            const st = await stResp.json().catch(() => null);
            if (st && st.local_backend && st.antigravity?.host_ready) {
              return { found: true, passwordValid: true, antigravityReady: true, liveUrl: base };
            }
          } catch (_) {}
        }

        return { found: true, passwordValid: true, antigravityReady: false, liveUrl: "", stale: true };
      } catch (_) {
        return { found: false };
      }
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
      if (uname === "host") throw new Error("host 为系统保留账号，请直接切换至「登录」页使用");
      const users = this._getOfflineUsers();
      if (users[uname]) throw new Error("该用户名已存在，请直接登录");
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
      // Unified `host` login even before a remote server/port is configured:
      // initializes/verifies local host profile, and seamlessly upgrades to full server token once port is connected in Antigravity settings!
      if (uname === "host" && !users["host"]) {
        if (!password || password.length < 4) throw new Error("请输入密码");
        const salt = "scilit_host_init";
        const hash = await sha256Hex(`${salt}:${password}`);
        users["host"] = { username: "host", display_name: "本机用户 (host)", salt, hash, role: "host" };
        localStorage.setItem(KEY_LOCAL_USERS, JSON.stringify(users));
      }
      const rec = users[uname];
      if (!rec) throw new Error("账号不存在，请先注册新用户");
      const hash = await sha256Hex(`${rec.salt}:${password || ""}`);
      if (hash !== rec.hash) throw new Error("密码错误");
      const isHost = uname === "host";
      const pub = {
        username: uname,
        display_name: rec.display_name || uname,
        role: isHost ? "host" : "offline",
        is_host: isHost,
        can_use_antigravity: isHost,
      };
      this.setSession(pub, "");
      return pub;
    }
  }

  window.scilitAuth = new SciLitAuthClient();
})();
