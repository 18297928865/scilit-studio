# ⚡ SciLit Studio · 本机用户专有功能指南（Host Exclusive Guide）

本文档专门汇总 **在您自己的电脑上运行 `server.py` 本地后台时独享的本机专有特权功能**（普通外部网页访客或普通注册用户无法使用这些能力）。

> 返回主说明文档 👉 [**`README.md`（全量通用功能说明）**](./README.md)

---

## 1. 免 API Key 直连本机 Antigravity（1:1 同步客户端模型菜单）

- **工作原理**：当您通过 Antigravity 启动本地服务（在对话中发送 `启动 SciLit Studio` 或在目录下由 Antigravity 执行 `python server.py`）时，后端会自动捕获并持久化本机 Antigravity 运行时连接凭证至本地 `.agy_runtime.json`（已在 `.gitignore` 中严格排除，绝不上传 GitHub）。
- **专有体验**：
  - 无需申请或配置任何第三方 API Key；
  - 在网页「⚙️ AI 设置」中选择 **`⚡ 本机 Antigravity 直连`**，下拉列表与您本机 Antigravity 客户端内的模型菜单（如 `Gemini 4 Carbon / Neon / Argon / Hydrogen`、`Gemini 3.8 Flash`、`Claude Opus / Sonnet 5.5` 等）**1:1 实时同步**；
  - 可直接用于全文逐字精译、组会批判总结、选中段落三连问、右键 AI 精准双语对齐以及伴读对话。

---

## 2. 本机特权账号（`host`）与跨设备远程调用

系统内置了一个专门绑定本机环境的保留特权账号 **`host`**：

- **账号信息与改密**：
  - **用户名**：`host`
  - **初始密码**：首次启动默认初始化为 `SciLit@2026`（也可通过环境变量 `SCILIT_HOST_PASSWORD` 指定初始值）。
  - **强烈建议**：首次登录后点击页面右上角 **`🔐 账号`**，在弹窗下方「🔑 修改当前账号密码」处立即修改为您自己的专属强密码（密码经 120,000 次 PBKDF2-HMAC-SHA256 加盐哈希保存在本地 `.scilit_users.json` 中）。
- **`host` 账号独享的两大特权**：
  1. **直通本机主文献库（`library/`）**：登录后直接读写本机 `library/` 目录下的全部精译文献、高清原图、视频与批注；而其他普通注册用户（`role = user`）只能访问各自隔离在 `users_data/<用户名>/library/` 下的私人空间，访问 `/library/*` 会被后端直接拦截（`403 Forbidden`）。
  2. **唯一授权调用本机 Antigravity**：后端 `/api/ai/stream` 强制校验会话身份——**唯有登录 `host` 特权账号的请求才能调用 `provider = "antigravity"`**，未登录或普通注册账号请求一律返回 `403 Forbidden`，防止他人盗用您的本机算力额度。

### 📱 如何在手机 / iPad / 另一台电脑上查看本机文献并调用本机 Antigravity？

后端已默认监听 `0.0.0.0:8765`，支持以下两种跨设备方式：

1. **同一局域网 / 实验室 Wi-Fi 下直接访问**：
   - 在本机登录 `host` 后打开右上角 **`🔐 账号`** 弹窗，顶部会自动检测并列出您电脑当前的局域网访问地址（形如 `http://192.168.x.x:8765`）；
   - 在手机、iPad 或另一台笔记本浏览器直接输入该地址，使用 **`host` + 您的密码** 登录，即可查看本机全部文献并直接调用本机 Antigravity！
2. **跨外网 / 通过 GitHub Pages 前端远程桥接**：
   - 使用 Tailscale 组网或 Cloudflare Tunnel（如 `cloudflared tunnel --url http://127.0.0.1:8765`）将本机 `8765` 端口映射为可访问地址；
   - 在外网任意设备上打开 `https://18297928865.github.io/scilit-studio/`，点击右上角 **`🔐 账号`**，在顶部「🌐 连接服务器地址」填入该映射地址并点击「连接测试」，随后登录 **`host`** 账号即可无缝接管本机文献库与本机 Antigravity。

---

## 3. 子进程隔离低内存架构与服务端 240-DPI 精准裁图

- **常驻极低内存（进程级垃圾回收）**：
  - 主进程 `server.py` 剥离了 `PyMuPDF`、`Pillow`、`requests` 等重型库的常驻内存占用，私有提交内存仅约 **`46 MB`**（系统冷页回收后物理内存稳定在 **`~20 MB`** 左右），空闲 CPU 占用 **`0%`**；
  - 当上传大体积 PDF、渲染整页预览或执行 Recheck 框选重裁切时，后端异步拉起短命子进程 `backend/pdf_worker.py`，任务完成后毫秒级退出，由操作系统 **100% 回收全部 C++ 图像与 PDF 缓存**，长期挂机绝不膨胀内存。
- **服务端持久化高清重裁图**：
  - 本机库中的论文在 `library/<paper_id>/source.pdf` 保存了原始 PDF，随时打开「🔍 Recheck 修复 → ✂️ PDF 可视化框选重裁切」即可由服务端直接输出 240–300 DPI 无损 PNG 插图并写回硬盘。

---

## 4. 单篇文献一键安全发布至独立 GitHub Pages

- 当以 `host` 身份在本机登录且本机已安装登录 GitHub CLI（`gh`）时，文献右侧详情栏会解锁专属按钮 **`🚀 单篇发 GitHub`**：
  - 点击后仅将**当前选中的单篇论文干净译文与配图**打包发布为一个独立的 GitHub Pages 仓库（方便在组会群或合作者之间分享单篇精译网页）；
  - **安全承诺**：自动剔除您的私人聊天记录、账号文件与其余文献，**绝不会**把您本机的私人 `library/` 目录推送到公共 `scilit-studio` 仓库。

---

## 5. 本机隐私文件清单（均已加入 `.gitignore` 本地保护）

以下文件仅存在于您本机硬盘，Git 提交时自动忽略：
- `.agy_runtime.json`：本机 Antigravity 本地语言服务端口与动态令牌缓存
- `.scilit_users.json`：加盐哈希后的账号密码库
- `.scilit_sessions.json`：登录会话令牌表
- `library/`：本机 `host` 特权主文献库
- `users_data/`：其他注册用户的隔离文献目录
