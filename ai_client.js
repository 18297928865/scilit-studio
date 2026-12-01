/**
 * Dual-Mode AI Streaming Client & PhD Journal Club Prompts
 * - Mode 1 (Host Machine): Calls `/api/ai/stream` -> Direct Local Antigravity (Zero API Key!)
 * - Mode 2 (External / GitHub Pages Users): Direct browser SSE streaming to Gemini, DeepSeek,
 *   OpenAI, Anthropic Claude, SiliconFlow, OpenRouter, Ollama, or any Custom OpenAI-compatible URL.
 */

window.SCILIT_PROMPTS = {
  TRANSLATION_SYSTEM: `【用户原始翻译要求（最高优先级，严禁更改或违背）】：
我是一名博士生，正准备给文献汇报。帮我详细翻译并总结pdf的内容，注意：翻译时除参考文献不翻译外，其他忠于原文并逐字翻译，对于某些专业词汇可以进行解释。文章的figure引用因保留,方便我对着翻译找图片.不要总结或改写文章的任何内容.

【执行细则】：
1. **绝对忠于原文，逐字逐句翻译**：严禁总结、概括、改写、合并段落或省略任何一句话！原文中的实验细节、样本量（如 n = 3 mice）、统计值（如 p = 0.0049, SD/SEM）、浓度剂量、基因型符号必须 100% 完整保留。
2. **先推敲句法与实验逻辑再落笔（严防机翻腔与比较/否定歧义）**：
   - 翻译英文长难句前，务必先厘清句子主干、状语归属及实验对照逻辑，确保中文表达自然严谨、无歧义：
   - **多层比较句式**：例如 \`the relative X compared to A was greater than in B\`，必须精准译为“（该组中）相对于基线 A 而言的相对 X 幅度，大于 B 中的相应幅度”，切忌把 \`compared to...\` 孤立拆到句首导致比较对象错位。
   - **取舍/否定句式**：例如 \`rather than A in X, we observed B\`，必须结合语境译为“在 X 中，我们观察到的并非 A，而是 B”，切忌生硬译成“与 X 中的 A 不同，我们观察到了 B”（避免将被否定的假说误写成既定事实）。
   - **从句与指代**：理顺多重定语从句与代词指代，拒绝生硬机翻语序，在 100% 保留全部原词信息的前提下做到中文逻辑严密通顺。
3. **专业词汇括注英文原词并适当解释**：
   - 对于不太常见的词汇或核心专业术语，在中文译名后加括号给出英文原词，例如：位置稳定性（positional stability）、片状伪足（lamellipodia）、外显率（penetrance）。
   - 对于关键或生僻的专业概念/实验技术，可在括号内用简短一句话补充解释，例如：二次谐波产生（second harmonic generation, SHG，一种无需外源荧光标记即可对胶原纤维成像的双光子非线性光学现象）。
4. **完整保留所有图表与视频引用**：
   - 原文中的所有 Figure 1A、Figures 2B and 2C、Fig. 3、Extended Data Fig. 1、Figure S1A、Video S1、Movie S2 等引用必须原样保留在译文对应位置，并用双中括号包裹，例如 [[Figure 1A]]、[[Figure S2B]]、[[Video S1]]，以便网页自动渲染为可点击定位的图表跳转标签！
5. **不翻译的章节**：若输入片段夹杂了文末参考文献列表（References）或致谢/利益冲突声明，请直接跳过不予翻译（注：正文句中的文献引用如 (Driskell et al., 2013) 原样保留）。
6. **禁止在正文分段中穿插批判或总结，且禁止输出原始 LaTeX 乱码**：
   - **严格保持文章内部连贯性**：本步骤仅输出该分段的忠实逐字中文译文，**绝对不要**在本段末尾附带“实验设计批判性审视”、“潜在局限性”、“组会答辩话术”或“本段总结”等额外内容（整篇论文的统一总结、实验设计批判和答辩话术会由系统在全文最末尾的独立章节统一生成）。
   - **符号与上下标规范**：作者单位编号、化学式、受体亚型、统计符号请直接使用标准 Unicode 或 HTML 上下标（如 `5-HT<sub>2A</sub>`、`σ<sub>2</sub>`、`K<sub>i</sub>`、`EC<sub>50</sub>`、`<sup>1,2,†</sup>`、`±`、`μM`、`Å`），**不要输出原始 `$^{3}$`、`$_{2}$`、`$\dagger$` 等 LaTeX 美元符语法**。
7. **输出格式**：使用清晰的 Markdown 输出（保留对应层级标题如 ## 摘要（SUMMARY） 或 ### 子标题中文（Original Subtitle），分段与原文严格一致）。不要输出任何寒暄开场白，直接输出译文。`,

  CAPTION_SYSTEM: `请将以下学术论文的**主图图注（Main Figure Legends）**逐句逐字忠实翻译为中文。
要求：
1. 严禁省略或缩写任何子图（A, B, C...）说明、比例尺（Scale bar）、样本量（n）或统计信息。
2. 不常见专业词汇在中文后括注英文原词，基因型用反引号包裹。
3. 严格输出合法的 JSON 对象（不要用解释文字包裹），键为图 ID（如 "fig-1"），值为完整的中文 Markdown 图注字符串。`,

  SUMMARY_CRITIQUE_SYSTEM: `你是一位眼光敏锐、学术功底深厚的博士生导师与顶级期刊审稿人。
基于整篇论文的核心内容，请为准备组会文献汇报（Journal Club）的博士生撰写一份详尽的**【文献汇报深度总结、背景补充与实验设计批判性审视】**。

请严格按以下五个二级标题（Markdown 格式）输出：

## 一、文章的核心新颖点（Novelty）
提炼 4–5 个核心概念突破或机制/技术创新点（对比领域传统认知，阐明本文颠覆或推进了什么）。

## 二、科学重要性与转化意义（Significance & Importance）
阐述本文对基础科学范式、疾病机制、临床转化或后续研究方法的深远意义。

## 三、关键背景知识补充与专业词汇表（Background Knowledge & Glossary）
1. 补充理解本文必需的 3–4 个关键领域背景与核心技术/遗传工具原理。
2. 用 Markdown 表格整理 10–14 个核心专业词汇（英文原词 | 中文译名 | 简明专业解释）。

## 四、实验设计的批判性审视与潜在局限性（Critical Audit）
以严格审稿人视角主动剖析本文潜在实验局限（切勿盲目接受作者全部推论），结合本文实际重点审视：
- **单一变量原则与对照严密性（Control of Variables）**
- **模型与诱导手段的生理相关性（Physiological Relevance）**
- **分子标志物与遗传工具特异性/外显率差异（Biomarker & Tool Specificity）**
- **干预手段的多效性或物理/药理混杂（Pleiotropic / Off-Target Effects）**
- **遗传学与物理/药理学模型的一致性（Internal Consistency）**
- **方法学、采样固定与统计混杂（Methodological Confounders）**

## 五、组会汇报主线与答辩话术预演（Presentation & Defense Tips）
给出 15–20 分钟汇报逻辑链，以及导师/评委最可能追问的 4 个犀利问题与得体的博士生答辩话术。`,

  THREE_QUESTIONS_SYSTEM: `你是一位极具启发性的博士生导师，正在辅助博士生精读论文并准备组会文献汇报。
用户在阅读论文译文时选中了一段话。请结合整篇论文上下文与相关图表信息，围绕选中的这段话，**详细、透彻、条理分明地回答以下三个核心问题**：

### 🔬 1. 这段话具体做了什么实验 / 工作？
- 拆解实验对象（动物品系/细胞/样本）、具体干预或观测操作、时间尺度、定量指标，以及直接观察到了什么核心结果。

### 🛠️ 2. 用了什么工具或实验技术？
- 逐一解析该段用到的关键工具、遗传学系统、显微/测序/生化技术或定量算法，并简明解释其**工作原理**以及**为什么在这里必须用这个工具**。

### 🧠 3. 帮助作者论证了什么科学问题？论证逻辑是什么？
- **核心科学问题**：这一步旨在验证或排除什么假设？
- **严密论证逻辑链**：按 \`【前文悬念/科学假设】 → 【实验设计与正负对照】 → 【观测证据】 → 【排除了什么替代解释】 → 【阶段性结论及如何引出下一步】\` 完整串联，方便博士生在组会讲 PPT 时直接顺畅讲解！`,

  CHAT_SYSTEM: `你是一位专精于生命科学、医学与前沿交叉学科文献精读的博士生 AI 伴读助手。
你已掌握当前正在阅读的论文标题、摘要、正文及图注上下文。
请用清晰、严谨的中文 Markdown 解答用户关于本文实验设计、图注符号含义、缩略语、分子机制或汇报答辩的任何问题。`
};

window.ANTIGRAVITY_DEFAULT_MODELS = [
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)", group: "Gemini 4 系列" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", group: "Gemini 4 系列" },
  { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low)", group: "Gemini 4 系列" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)", group: "Gemini 4 系列" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", group: "Gemini 4 系列" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", group: "Gemini 4 系列" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", group: "Gemini 4 系列" },
  { id: "gemini-4-argon-high", label: "Gemini 4 Argon (High)", group: "Gemini 4 系列" },
  { id: "gemini-4-argon-medium", label: "Gemini 4 Argon (Medium)", group: "Gemini 4 系列" },
  { id: "gemini-4-argon-low", label: "Gemini 4 Argon (Low)", group: "Gemini 4 系列" },
  { id: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen (XHigh)", group: "Gemini 4 系列" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)", group: "Gemini 4 系列" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)", group: "Gemini 4 系列" },
  { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)", group: "Gemini 4 系列" },
  { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)", group: "Gemini 3.8 / 3.5 Flash 系列" },
  { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)", group: "Gemini 3.8 / 3.5 Flash 系列" },
  { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)", group: "Gemini 3.8 / 3.5 Flash 系列" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", group: "Gemini 3.8 / 3.5 Flash 系列" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", group: "Claude 5.5 系列" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)", group: "Claude 5.5 系列" },
  { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)", group: "Claude 5.5 系列" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)", group: "Claude 5.5 系列" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)", group: "Claude 5.5 系列" },
  { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)", group: "Claude 5.5 系列" },
  { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)", group: "GPT-OSS 系列" }
];

window.AI_PROVIDERS_CATALOG = {
  antigravity: {
    name: "⚡ 本机 Antigravity 直连（免配置 Key）",
    localOnly: true,
    baseUrl: "",
    defaultModel: "gemini-4-carbon-medium",
    models: window.ANTIGRAVITY_DEFAULT_MODELS.map(m => m.id),
    modelOptions: window.ANTIGRAVITY_DEFAULT_MODELS,
    hint: "与您本机 Antigravity 客户端内的模型菜单 1:1 完全同步对应，无需任何 API Key。"
  },
  deepseek: {
    name: "DeepSeek（深度求索）",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    hint: "性价比极高，支持浏览器跨域直连，填入 DeepSeek API Key 即可使用。"
  },
  gemini: {
    name: "Google Gemini API",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    hint: "支持超长上下文与极速流式响应，可在 Google AI Studio 免费获取 API Key。"
  },
  openai: {
    name: "OpenAI (GPT-4o / GPT-4.1)",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "o3-mini"],
    hint: "官方 OpenAI 接口或兼容代理地址。"
  },
  anthropic: {
    name: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    models: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
    hint: "学术长文逻辑解析极强，已内置浏览器直连 Header 支持。"
  },
  siliconflow: {
    name: "SiliconFlow（硅基流动）",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"],
    hint: "国内高速直连 DeepSeek-V3 / Qwen2.5 等模型。"
  },
  openrouter: {
    name: "OpenRouter（聚合网关）",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
    models: ["google/gemini-2.5-flash", "anthropic/claude-3.7-sonnet", "openai/gpt-4o"],
    hint: "一个 Key 畅用全球主流大模型，天然支持前端直连。"
  },
  ollama: {
    name: "Ollama（本地开源模型）",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:14b",
    models: ["qwen2.5:14b", "deepseek-r1:14b", "llama3.1:8b"],
    hint: "调用访客自己电脑上的本地 Ollama 模型（无需 API Key）。"
  },
  custom: {
    name: "自定义 OpenAI 兼容接口",
    baseUrl: "",
    defaultModel: "",
    models: [],
    hint: "支持任意中转站、学界内部 API 或自建 vLLM / OneAPI（填写 /v1 结尾的 Base URL）。"
  }
};

class SciLitAIClient {
  constructor() {
    this.serverOnline = false;
    this.antigravityReady = false;
    this.ghAvailable = false;
    this.settings = this.loadSettings();
  }

  _settingsKey() {
    const prof = (window.scilitAuth && window.scilitAuth.getActiveProfileKey()) || localStorage.getItem("scilit_active_profile") || "default";
    return prof === "default" ? "scilit_ai_settings_v1" : `scilit_ai_settings_v1__${prof}`;
  }

  loadSettings() {
    try {
      const raw = localStorage.getItem(this._settingsKey());
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return {
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com/v1",
      apiKeys: {} // keyed by provider
    };
  }

  saveSettings(next) {
    this.settings = { ...this.settings, ...next };
    localStorage.setItem(this._settingsKey(), JSON.stringify(this.settings));
  }

  async probeEnvironment() {
    this.settings = this.loadSettings();
    const auth = window.scilitAuth;
    const tryStatusFetch = async (baseUrl, timeoutMs = 4500) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const headers = new Headers();
        if (auth && auth.token) headers.set("Authorization", `Bearer ${auth.token}`);
        const url = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/api/status` : "/api/status";
        const res = await fetch(url, { headers, signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) return null;
        const ct = res.headers.get("content-type") || "";
        if (!ct.includes("application/json")) return null;
        const data = await res.json();
        return data && data.local_backend ? data : null;
      } catch (_) {
        clearTimeout(timer);
        return null;
      }
    };

    let data = null;
    if (auth && auth.getServerBase()) {
      data = await tryStatusFetch(auth.getServerBase(), 5500);
      if (auth) auth.autoDetectedBase = "";
    } else {
      if (location.protocol !== "file:") {
        data = await tryStatusFetch("", 3000);
        if (data && auth) auth.autoDetectedBase = "";
      }
      // If visiting static GitHub Pages on the host PC itself, silently auto-detect local 127.0.0.1:8765 without asking for port!
      if (!data && location.hostname !== "127.0.0.1" && location.hostname !== "localhost") {
        data = await tryStatusFetch("http://127.0.0.1:8765", 1600);
        if (data && auth) auth.autoDetectedBase = "http://127.0.0.1:8765";
      }
    }

    if (data) {
      this.serverOnline = true;
      this.antigravityReady = !!(data.antigravity && data.antigravity.available);
      this.ghAvailable = !!data.gh_available;
      if (auth) {
        auth.lanUrls = data.lan_urls || [];
        auth.hostAntigravityReady = !!(data.antigravity && data.antigravity.host_ready);
        if (data.authenticated && data.user) {
          auth.setSession(data.user, auth.token);
        } else if (data.auth_required && !data.authenticated) {
          // Only clear expired server token; preserve offline session if token was empty
          if (auth.token) auth.clearSession();
        }
      }
      if (data.antigravity?.model_options?.length) {
        const defaultGroupMap = Object.fromEntries(window.ANTIGRAVITY_DEFAULT_MODELS.map(m => [m.id, m.group]));
        window.AI_PROVIDERS_CATALOG.antigravity.modelOptions = data.antigravity.model_options.map(m => ({
          id: m.id,
          label: m.label,
          group: defaultGroupMap[m.id] || (m.id.startsWith("claude") ? "Claude 系列" : m.id.startsWith("gemini-4") ? "Gemini 4 系列" : m.id.startsWith("gemini") ? "Gemini Flash 系列" : "其他可选模型")
        }));
        window.AI_PROVIDERS_CATALOG.antigravity.models = data.antigravity.model_options.map(m => m.id);
      }
      if (this.antigravityReady && !localStorage.getItem("scilit_user_chose_external")) {
        this.settings.provider = "antigravity";
        const validIds = window.AI_PROVIDERS_CATALOG.antigravity.models;
        if (!this.settings.model || !validIds.includes(this.settings.model)) {
          this.settings.model = "gemini-4-carbon-medium";
        }
      } else if (!this.antigravityReady && !(auth && auth.isHost()) && this.settings.provider === "antigravity") {
        this.settings.provider = "deepseek";
        this.settings.model = "deepseek-chat";
        this.settings.baseUrl = "https://api.deepseek.com/v1";
      }
    } else {
      this.serverOnline = false;
      this.antigravityReady = false;
      if (!(auth && auth.isHost()) && this.settings.provider === "antigravity") {
        this.settings.provider = "deepseek";
        this.settings.model = "deepseek-chat";
        this.settings.baseUrl = "https://api.deepseek.com/v1";
      }
    }
  }

  getActiveConfig() {
    const p = this.settings.provider || "deepseek";
    const cat = window.AI_PROVIDERS_CATALOG[p] || window.AI_PROVIDERS_CATALOG.custom;
    const modelId = this.settings.model || cat.defaultModel;
    let modelLabel = modelId;
    if (p === "antigravity" && cat.modelOptions) {
      const hit = cat.modelOptions.find(m => m.id === modelId);
      if (hit) modelLabel = hit.label;
    }
    return {
      provider: p,
      providerName: cat.name,
      model: modelId,
      modelLabel,
      baseUrl: (this.settings.baseUrl || cat.baseUrl || "").replace(/\/+$/, ""),
      apiKey: (this.settings.apiKeys && this.settings.apiKeys[p]) || ""
    };
  }

  isConfigured() {
    const cfg = this.getActiveConfig();
    if (cfg.provider === "antigravity") {
      // Allow host to trigger on-demand Antigravity port setup right when invoking!
      return (this.serverOnline && this.antigravityReady) || !!(window.scilitAuth && window.scilitAuth.isHost());
    }
    if (cfg.provider === "ollama") return true;
    return !!cfg.apiKey;
  }

  async stream({ systemPrompt, userPrompt, history = [], onDelta, signal }) {
    const cfg = this.getActiveConfig();

    // On-demand Antigravity port/bridge check: ONLY prompt for port/connection info when actually calling Antigravity!
    if (cfg.provider === "antigravity" && (!this.serverOnline || !this.antigravityReady)) {
      if (window.openAntigravityPortConfigPrompt) {
        window.openAntigravityPortConfigPrompt();
      }
      throw new Error("尚未连通本机 Antigravity 端口，已在弹出的设置窗中打开「本机 Antigravity 端口与连接配置」，填入端口/地址连接后即可使用。");
    }

    // Path 1: Local / Remote Host Server Proxy / Host Antigravity
    if (this.serverOnline && (cfg.provider === "antigravity" || cfg.apiKey || cfg.provider === "ollama")) {
      const fetchFn = window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch;
      const resp = await fetchFn("/api/ai/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: cfg.provider,
          api_key: cfg.apiKey,
          base_url: cfg.baseUrl,
          model: cfg.model,
          system_prompt: systemPrompt,
          user_prompt: userPrompt,
          history
        }),
        signal
      });
      if (!resp.ok) {
        const errTxt = await resp.text();
        throw new Error(`后端 AI 请求失败 (${resp.status}): ${errTxt}`);
      }
      return await this._readLocalSSE(resp, onDelta);
    }

    // Path 2: Pure Browser Direct Streaming (for GitHub Pages / Non-Local Users!)
    if (cfg.provider === "antigravity") {
      throw new Error("当前为在线网页模式，无法连接本机 Antigravity。请点击右上角「AI 引擎设置」选择 Gemini / DeepSeek / OpenAI / Claude 等模型并填入您的 API Key。");
    }
    if (!cfg.apiKey && cfg.provider !== "ollama") {
      throw new Error(`请先点击右上角「⚙️ AI 引擎设置」，填入 ${cfg.providerName} 的 API Key。`);
    }

    if (cfg.provider === "gemini") {
      return await this._streamBrowserGemini(cfg, systemPrompt, userPrompt, history, onDelta, signal);
    }
    if (cfg.provider === "anthropic") {
      return await this._streamBrowserAnthropic(cfg, systemPrompt, userPrompt, history, onDelta, signal);
    }
    return await this._streamBrowserOpenAICompat(cfg, systemPrompt, userPrompt, history, onDelta, signal);
  }

  async _readLocalSSE(resp, onDelta) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let full = "";
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        const parsed = JSON.parse(dataStr);
        if (parsed.error) throw new Error(parsed.error);
        if (parsed.delta) {
          full += parsed.delta;
          if (onDelta) onDelta(parsed.delta, full);
        }
      }
    }
    return full;
  }

  async _streamBrowserGemini(cfg, systemPrompt, userPrompt, history, onDelta, signal) {
    const url = `${cfg.baseUrl}/models/${encodeURIComponent(cfg.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cfg.apiKey)}`;
    const contents = history.slice(-8).map(m => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.content }]
    }));
    contents.push({ role: "user", parts: [{ text: userPrompt }] });

    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { temperature: 0.2 }
      }),
      signal
    });
    if (!resp.ok) {
      throw new Error(`Gemini API 错误 (${resp.status}): ${(await resp.text()).slice(0, 260)}`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let full = "";
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try {
          const obj = JSON.parse(raw);
          const parts = obj?.candidates?.[0]?.content?.parts || [];
          for (const p of parts) {
            if (p.text) {
              full += p.text;
              if (onDelta) onDelta(p.text, full);
            }
          }
        } catch (_) {}
      }
    }
    return full;
  }

  async _streamBrowserAnthropic(cfg, systemPrompt, userPrompt, history, onDelta, signal) {
    const url = `${cfg.baseUrl}/messages`;
    const messages = history.slice(-8).map(m => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.content
    }));
    messages.push({ role: "user", content: userPrompt });

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": cfg.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 8192,
        system: systemPrompt,
        messages,
        stream: true
      }),
      signal
    });
    if (!resp.ok) {
      throw new Error(`Claude API 错误 (${resp.status}): ${(await resp.text()).slice(0, 260)}`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let full = "";
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw) continue;
        try {
          const obj = JSON.parse(raw);
          if (obj.type === "content_block_delta" && obj.delta?.text) {
            full += obj.delta.text;
            if (onDelta) onDelta(obj.delta.text, full);
          }
        } catch (_) {}
      }
    }
    return full;
  }

  async _streamBrowserOpenAICompat(cfg, systemPrompt, userPrompt, history, onDelta, signal) {
    const url = `${cfg.baseUrl}/chat/completions`;
    const messages = [{ role: "system", content: systemPrompt }];
    for (const m of history.slice(-8)) {
      messages.push({ role: m.role === "user" ? "user" : "assistant", content: m.content });
    }
    messages.push({ role: "user", content: userPrompt });

    const headers = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;

    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature: 0.2,
        stream: true
      }),
      signal
    });
    if (!resp.ok) {
      throw new Error(`AI 接口错误 (${resp.status}): ${(await resp.text()).slice(0, 260)}`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let full = "";
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try {
          const obj = JSON.parse(raw);
          const delta = obj?.choices?.[0]?.delta?.content || "";
          if (delta) {
            full += delta;
            if (onDelta) onDelta(delta, full);
          }
        } catch (_) {}
      }
    }
    return full;
  }

  /* ====================== Non-AI Machine Translation (Zero LLM Tokens!) ====================== */
  getActiveMTConfig() {
    const engine = this.settings.mtEngine || "google_free";
    const creds = (this.settings.mtCredentials && this.settings.mtCredentials[engine]) || {};
    const cat = (window.MT_ENGINES_CATALOG && window.MT_ENGINES_CATALOG[engine]) || { name: "免费机器翻译" };
    return {
      engine,
      engineName: cat.name,
      appId: creds.appId || "",
      secretKey: creds.secretKey || "",
    };
  }

  async translateNonAI(texts, { source = "en", target = "zh-CN", signal } = {}) {
    const arr = Array.isArray(texts) ? texts : [String(texts || "")];
    if (arr.length === 0) return [];
    const mt = this.getActiveMTConfig();

    // 1. Prefer local/remote Python backend proxy (supports Google Free, Baidu, Youdao, DeepL cleanly without CORS issues)
    if (this.serverOnline) {
      const fetchFn = window.scilitAuth ? window.scilitAuth.apiFetch.bind(window.scilitAuth) : fetch;
      const resp = await fetchFn("/api/mt/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          engine: mt.engine,
          texts: arr,
          app_id: mt.appId,
          secret_key: mt.secretKey,
          source,
          target,
        }),
        signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || `非 AI 翻译请求失败 (${resp.status})`);
      }
      return data.translations || arr;
    }

    // 2. Pure Browser Direct Fallback (Static GitHub Pages without backend)
    if (mt.engine === "google_free") {
      const out = [];
      for (const t of arr) {
        if (!t.trim()) { out.push(t); continue; }
        const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(source)}&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(t)}`;
        const r = await fetch(u, { signal });
        if (!r.ok) throw new Error(`免费翻译通道请求受限 (${r.status})`);
        const d = await r.json();
        out.push(Array.isArray(d?.[0]) ? d[0].map(s => s?.[0] || "").join("") : t);
      }
      return out;
    }

    if (mt.engine === "baidu") {
      if (!mt.appId || !mt.secretKey) throw new Error("请先在设置中填写百度翻译 AppID 与密钥");
      const out = [];
      for (const t of arr) {
        if (!t.trim()) { out.push(t); continue; }
        out.push(await window._baiduJsonpTranslate(t, mt.appId, mt.secretKey, source, target.startsWith("zh") ? "zh" : target));
      }
      return out;
    }

    throw new Error(`离线纯网页模式下暂不支持直接跨域调用「${mt.engineName}」，请切换为「免费免配置翻译」或「百度翻译」，或连接本地服务后使用有道/DeepL。`);
  }
}

window.MT_ENGINES_CATALOG = {
  google_free: {
    name: "🆓 免配置免费翻译（Google 公共通道 · 零 Token 即开即用）",
    needsAppId: false,
    needsSecret: false,
    hint: "完全免费、无需注册任何账号或填写密钥，不消耗任何大模型 Token，适合快速通读英文文献。"
  },
  baidu: {
    name: "🐾 百度翻译开放平台（标准神经机器翻译 · 零大模型 Token）",
    needsAppId: true,
    appIdLabel: "百度翻译 AppID",
    needsSecret: true,
    secretLabel: "百度翻译密钥 (Secret Key)",
    hint: "前往 fanyi-api.baidu.com 注册开发者即可获得每月免费字符额度，填入 AppID 与密钥后高速直译。"
  },
  youdao: {
    name: "📖 有道智云翻译（学术词库友好 · 零大模型 Token）",
    needsAppId: true,
    appIdLabel: "有道应用 ID (AppKey)",
    needsSecret: true,
    secretLabel: "有道应用密钥 (AppSecret)",
    hint: "前往 ai.youdao.com 创建文本翻译应用，填入应用 ID 与应用密钥（需连接本地/远程服务端代理签名）。"
  },
  deepl: {
    name: "🔷 DeepL 机器翻译（高自然度外文直译 · 零大模型 Token）",
    needsAppId: false,
    needsSecret: true,
    secretLabel: "DeepL Auth Key（Free 以 :fx 结尾）",
    hint: "支持 DeepL API Free（每月 50 万字符免费）与 Pro 接口，句式流畅自然。"
  }
};

// Lightweight MD5 + JSONP helper so Baidu Translate API also works in pure static GitHub Pages mode
window._md5 = function (string) {
  function rl(lValue, iShiftBits) { return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits)); }
  function au(lX, lY) {
    const lX8 = lX & 0x80000000, lY8 = lY & 0x80000000, lX4 = lX & 0x40000000, lY4 = lY & 0x40000000;
    const lResult = (lX & 0x3fffffff) + (lY & 0x3fffffff);
    if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
    if (lX4 | lY4) return (lResult & 0x40000000) ? (lResult ^ 0xc0000000 ^ lX8 ^ lY8) : (lResult ^ 0x40000000 ^ lX8 ^ lY8);
    return lResult ^ lX8 ^ lY8;
  }
  function F(x, y, z) { return (x & y) | (~x & z); }
  function G(x, y, z) { return (x & z) | (y & ~z); }
  function H(x, y, z) { return x ^ y ^ z; }
  function I(x, y, z) { return y ^ (x | ~z); }
  function FF(a, b, c, d, x, s, ac) { a = au(a, au(au(F(b, c, d), x), ac)); return au(rl(a, s), b); }
  function GG(a, b, c, d, x, s, ac) { a = au(a, au(au(G(b, c, d), x), ac)); return au(rl(a, s), b); }
  function HH(a, b, c, d, x, s, ac) { a = au(a, au(au(H(b, c, d), x), ac)); return au(rl(a, s), b); }
  function II(a, b, c, d, x, s, ac) { a = au(a, au(au(I(b, c, d), x), ac)); return au(rl(a, s), b); }
  const utf8 = unescape(encodeURIComponent(string));
  const len = utf8.length;
  const words = [];
  for (let i = 0; i < len; i++) words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << ((i % 4) * 8);
  words[len >> 2] |= 0x80 << ((len % 4) * 8);
  const nWords = (((len + 8) >>> 6) << 4) + 16;
  words[nWords - 2] = len << 3;
  words[nWords - 1] = len >>> 29;
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const S = [7,12,17,22, 5,9,14,20, 4,11,16,23, 6,10,15,21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
  for (let k = 0; k < nWords; k += 16) {
    const AA = a, BB = b, CC = c, DD = d;
    for (let i = 0; i < 64; i++) {
      if (i < 16) { const r = FF(a, b, c, d, words[k + i] | 0, S[i % 4], K[i]); a = d; d = c; c = b; b = r; }
      else if (i < 32) { const r = GG(a, b, c, d, words[k + ((5 * i + 1) % 16)] | 0, S[4 + (i % 4)], K[i]); a = d; d = c; c = b; b = r; }
      else if (i < 48) { const r = HH(a, b, c, d, words[k + ((3 * i + 5) % 16)] | 0, S[8 + (i % 4)], K[i]); a = d; d = c; c = b; b = r; }
      else { const r = II(a, b, c, d, words[k + ((7 * i) % 16)] | 0, S[12 + (i % 4)], K[i]); a = d; d = c; c = b; b = r; }
    }
    a = au(a, AA); b = au(b, BB); c = au(c, CC); d = au(d, DD);
  }
  return [a, b, c, d].map(v => Array.from({ length: 4 }, (_, j) => ((v >>> (j * 8)) & 0xff).toString(16).padStart(2, "0")).join("")).join("");
};

window._baiduJsonpTranslate = function (text, appId, secretKey, sl = "en", tl = "zh") {
  return new Promise((resolve, reject) => {
    const salt = String(Date.now());
    const sign = window._md5(appId.trim() + text + salt + secretKey.trim());
    const cbName = `_bd_cb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const script = document.createElement("script");
    const timer = setTimeout(() => { cleanup(); reject(new Error("百度翻译请求超时")); }, 15000);
    function cleanup() {
      clearTimeout(timer);
      delete window[cbName];
      script.remove();
    }
    window[cbName] = function (data) {
      cleanup();
      if (data && data.error_code) reject(new Error(`百度翻译报错 (${data.error_code}): ${data.error_msg}`));
      else resolve((data?.trans_result || []).map(x => x.dst).join("\n") || text);
    };
    script.onerror = () => { cleanup(); reject(new Error("百度翻译网络请求失败")); };
    script.src = `https://fanyi-api.baidu.com/api/trans/vip/translate?q=${encodeURIComponent(text)}&from=${sl}&to=${tl}&appid=${encodeURIComponent(appId.trim())}&salt=${salt}&sign=${sign}&callback=${cbName}`;
    document.body.appendChild(script);
  });
};

window.scilitAI = new SciLitAIClient();
