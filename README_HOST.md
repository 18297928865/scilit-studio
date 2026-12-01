# ⚡ SciLit Studio · 本机用户专有功能指南（Host Exclusive Guide）

本文档专门汇总 **以本机特权账号（`host`）运行并使用 SciLit Studio 时独享的专有功能**（普通外部网页访客或非本机普通注册用户无法使用这些能力）。

> 返回主说明文档 👉 [**`README.md`（全量通用功能说明）**](./README.md)

---

## 1. 本机用户文件默认云端存储（GitHub Private Cloud Vault 自动同步 · 新增）

对于本机特权用户（`host`），系统中**所有文献记录（`paper.json`）、原始全文 PDF（`source.pdf`）、高清裁切插图、补充视频、高亮批注（`annotations.json`）与 AI 伴读记录（`chat_history.json`）均默认保存在云端**：

- **100% 私有加密隔离仓库**：
  - 后端模块 `backend/cloud_vault.py` 会自动在您的 GitHub 账号下创建并绑定专属**私有（`--private`）**云端仓库 **`18297928865/scilit-cloud-vault`**（外部任何人完全不可见，且与公开的前端代码仓库 `scilit-studio` 彻底物理分离）。
- **全自动无感云端同步**：
  - 每当您通过单篇上传、**文件夹嵌套批量入库**、挂载原始 PDF、完成全文翻译、修改分类元数据、添加高亮批注或进行伴读对话时，后台 `CloudVaultManager` 会在静默防抖后**自动提交并推送到私有云端仓库**；
  - 点击页面顶部导航栏的 **`☁️ 云端已同步`** 按钮，可随时查看云端保险库连接状态、最近同步时间，或点击 **`🔄 立即双向同步云端（Pull & Push）`** 在多台授权设备间拉取/推送最新文献库。
- **超大 PDF / 视频自动分片保护**：
  - 若单份高分辨率原始 PDF 或补充视频超过 GitHub 单文件限制（`> 90 MB`），云端引擎在推送前会自动将其无损切分为 `45 MB` 的 `.scilit_parts/*.partNNN` 分片上传，拉取回本地时自动无缝还原，彻底避免大体积文献同步失败。

---

## 2. 免 API Key 直连本机 Antigravity（1:1 同步客户端模型菜单）

- **工作原理**：当您通过 Antigravity 启动本地服务（在对话中发送 `启动 SciLit Studio` 或在目录下由 Antigravity 执行 `python server.py`）时，后端会自动捕获并持久化本机 Antigravity 运行时连接凭证至本地 `.agy_runtime.json`（已在 `.gitignore` 中严格排除，绝不上传 GitHub）。
- **专有体验**：
  - 无需申请或配置任何第三方 API Key；
  - 在网页「⚙️ AI 设置」中选择 **`⚡ 本机 Antigravity 直连`**，下拉列表与您本机 Antigravity 客户端内的模型菜单（如 `Gemini 4 Carbon / Neon / Argon / Hydrogen`、`Gemini 3.8 Flash`、`Claude Opus / Sonnet 5.5` 等）**1:1 实时同步**；
  - 可直接用于全文逐字精译、组会批判总结、选中段落三连问、右键 AI 精准双语对齐以及伴读对话。

---

## 3. 本机特权账号（`host`）与跨设备远程调用

系统内置了一个专门绑定本机环境的保留特权账号 **`host`**：

- **账号信息与改密**：
  - **用户名**：`host`
  - **初始密码**：首次启动默认初始化为 `SciLit@2026`（也可通过环境变量 `SCILIT_HOST_PASSWORD` 指定初始值）。
  - **强烈建议**：首次登录后点击页面右上角 **`🔐 账号`**，在弹窗下方「🔑 修改当前账号密码」处立即修改为您自己的专属强密码（密码经 120,000 次 PBKDF2-HMAC-SHA256 加盐哈希保存在本地 `.scilit_users.json` 中）。
- **`host` 账号独享的三大特权**：
  1. **默认云端保险库同步 + 直通本机主文献库（`library/`）**：登录后直接读写云端同步的 `library/` 主库（含内嵌 `📄 原始 PDF` 直读）；而任何非本机用户默认使用其本地设备存储（IndexedDB + 用户自选本地硬盘文件夹），绝不污染您的云端文献库。
  2. **唯一授权访问云端同步接口（`/api/cloud/*`）**：非 `host` 账号调用云端状态或同步接口一律返回 `403 Forbidden`。
  3. **唯一授权调用本机 Antigravity**：后端 `/api/ai/stream` 强制校验会话身份——**唯有登录 `host` 特权账号的请求才能调用 `provider = "antigravity"`**，未登录或普通注册账号请求一律返回 `403 Forbidden`，防止他人盗用您的本机算力额度。

### 📱 如何在手机 / iPad / 另一台电脑上查看云端文献（含原始 PDF）并调用本机 Antigravity？

后端已默认监听 `0.0.0.0:8765`，支持以下三种跨设备方式：

1. **同一局域网 / 校园网 Wi-Fi 下直接访问（最快、零延迟）**：
   - **电脑关机重启后如何启动内网服务？**
     - **方式 ①（需要同时免 Key 调用本机 Antigravity · 最推荐）**：开机打开 Antigravity 客户端，直接发送一句话 **`启动 SciLit Studio`**，系统会自动刷新当次开机的动态令牌、后台拉起服务并直接返回您当天的最新内网地址；
     - **方式 ②（无需打开 Antigravity，直接一键启动内网服务）**：双击项目目录下的 [**`start_lan_server.bat`**](./start_lan_server.bat)（也可右键发送到桌面快捷方式，或放入 `Win+R` → `shell:startup` 实现开机自启），黑框会直接打印出本机当前所有真实内网地址；
   - 在同一网络下的手机、iPad 或另一台笔记本浏览器**直接打开该 `http://...` 地址**（注意不要填到 `https://` 的 GitHub Pages 里，以免触发浏览器 HTTPS 混合内容拦截），使用 **`host` + 您的密码** 登录，即可直接查看全部文献并调用本机 Antigravity！
2. **跨外网一键启动免费 HTTPS 隧道（免安装任何软件 · 推荐临时外网使用）**：
   - 双击项目根目录下的 [**`start_remote_tunnel.bat`**](./start_remote_tunnel.bat)（或在本机终端运行 `ssh -R 80:127.0.0.1:8765 nokey@localhost.run`）；
   - 终端会立即生成一个专属加密公网地址（形如 `https://xxxxxxxx.app.lhr.life`）：
     - **用法 A（直接打开）**：在手机流量或外网任意电脑浏览器直接打开该 `https://...` 地址，用 `host` 登录即可；
     - **用法 B（GitHub Pages 远程自动连接 · 推荐）**：只要本机 Antigravity 与 SciLit Studio 服务处于开启状态，后台会自动建立加密 HTTPS 隧道并将**经 `host` 密码 AES-256-GCM 加密的远程地址信标**实时同步到专属 Gist。您在任意其他电脑或手机上打开 `https://18297928865.github.io/scilit-studio/` → 点击右上角 **`🔐 账号`** 直接输入 **`host` + 密码** 登录，网页会自动解密获取本机当前远程地址、校验在线状态并无缝直连本机云端库与 Antigravity（全程无需手动复制链接或填端口！若需手动覆盖，也可在「⚙️ AI 设置 → ⚡ 本机 Antigravity 直连」中展开修改）。
3. **长期固定外网地址（Tailscale 组网 / Cloudflare 命名隧道）**：
   - 若希望拥有永不轮换的专属固定地址，可在电脑和手机同时安装登录免费版 **Tailscale**（开启 `tailscale serve --bg 8765` 获得固定 `https://<设备名>.<tailnet>.ts.net`），或登录自有 Cloudflare 域名账号绑定固定 Tunnel。

---

## 4. 子进程隔离低内存架构与服务端 240-DPI 精准裁图

- **常驻极低内存（进程级垃圾回收）**：
  - 主进程 `server.py` 剥离了 `PyMuPDF`、`Pillow`、`requests` 等重型库的常驻内存占用，私有提交内存仅约 **`46 MB`**（系统冷页回收后物理内存稳定在 **`~20 MB`** 左右），空闲 CPU 占用 **`0%`**；
  - 当上传大体积 PDF、批量导入嵌套文件夹、渲染整页预览或执行 Recheck 框选重裁切时，后端异步拉起短命子进程 `backend/pdf_worker.py`，任务完成后毫秒级退出，由操作系统 **100% 回收全部 C++ 图像与 PDF 缓存**，长期挂机绝不膨胀内存。
- **服务端持久化高清重裁图与原始 PDF 在线直读**：
  - 本机库中的论文在 `library/<paper_id>/source.pdf` 保存并云端同步原始 PDF，不仅支持在阅读器 **`📄 原始 PDF`** 模式下免下载内嵌阅读，还可随时打开「🔍 Recheck 修复 → ✂️ PDF 可视化框选重裁切」输出 240–300 DPI 无损 PNG 插图写回硬盘与云端。

---

## 5. 单篇文献一键安全发布至独立 GitHub Pages

- 当以 `host` 身份在本机登录且本机已安装登录 GitHub CLI（`gh`）时，文献右侧详情栏会解锁专属按钮 **`🚀 单篇发 GitHub`**：
  - 点击后仅将**当前选中的单篇论文干净译文与配图**打包发布为一个独立的 GitHub Pages 仓库（方便在组会群或合作者之间分享单篇精译网页）；
  - **安全承诺**：自动剔除您的私人聊天记录、账号文件与其余文献，**绝不会**把您的私人 `library/` 目录推送到公共 `scilit-studio` 仓库。

---

## 6. 本机隐私文件清单（均已加入公共仓库 `.gitignore` 本地保护）

以下文件在公共前端仓库 `scilit-studio` 提交时自动忽略：
- `.agy_runtime.json`：本机 Antigravity 本地语言服务端口与动态令牌缓存
- `.scilit_users.json`：加盐哈希后的账号密码库
- `.scilit_sessions.json`：登录会话令牌表
- `.scilit_cloud_state.json`：私有云端保险库同步状态缓存
- `library/`：本机 `host` 特权主文献库（仅独立同步至私有仓库 `18297928865/scilit-cloud-vault`）
- `users_data/`：其他注册用户的隔离目录
