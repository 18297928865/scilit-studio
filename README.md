# 📚 SciLit Studio · 博士生文献逐字精译、批注与 AI 组会汇报工作台

专为生命科学、医学与交叉学科博士生打造的 **Zotero 级文献精译与组会汇报（Journal Club）自动化平台**。

## ✨ 核心特性

1. **拖拽 PDF 即刻全自动逐字精译**
   - 严格遵循学术精读铁律：除参考文献（References）、致谢（Acknowledgments）、作者贡献（Author Contributions）、经费与利益冲突（Funding / Declaration of Interests）自动剥除外，**正文与主图图注 100% 忠于原文逐句逐字翻译，绝不总结或删改**。
   - 不常见/核心专业词汇自动采用 `中文（English term，简明释义）` 格式。
   - 完整保留所有 `Figure` / `Video` 引用并转化为可点击跳转标签，自动裁切 200-DPI 高清原图嵌入对应段落。
   - 翻译结束后自动生成：**核心新颖点、科学重要性、领域背景补充、六大维度实验设计批判性审视与博士生组会答辩话术**。

2. **Supplementary Figures & Movies 原版嵌入**
   - 支持单 PDF 自动拆分文末补充图，或同时拖入独立的 `Supplementary PDF` 与 `.mp4/.webm/.mov` 视频文件。
   - 补充图表与视频统一汇总于专属章节，**不翻译，完整保留原版英文图注（Original Caption Preserved）**。

3. **任意位置批注（文字多色高亮 + 插图坐标打点）**
   - 在正文任意字词、跨句段落划选即可一键四色高亮并撰写批注笔记。
   - 按住 `Alt` 点击任意论文插图（或开启图上批注模式），即可在 Western blot 条带、双光子显微视野或统计柱状图的**精确坐标处打点批注**。
   - 支持点击批注平滑回跳闪烁定位，并可一键导出 Markdown 读书笔记。

4. **随时与 AI 对话 + 选中段落一键「三连问」深度精读**
   - 划选任意段落点击 **「✨ AI 精读三连问」**，AI 自动结合全文与图注拆解：
     1. **这段话具体做了什么实验/工作？**
     2. **用了什么工具或实验技术？**
     3. **帮助作者论证了什么科学问题？背后的论证逻辑链是什么？**
   - 支持一键将 AI 解答直接钉存为该段批注！

5. **类 Zotero 简洁三栏文献库管理**
   - 左侧专题分类文件夹与标签云、中间多维检索排序列表、右侧元数据详情编辑与一键导出独立 HTML / 同步 GitHub Pages。

6. **本机 Antigravity 免配置直连 + 外部访客自选 AI 模型**
   - **本机模式**：在 Antigravity 内启动本地服务（`http://127.0.0.1:8765`），自动直连本机 Antigravity（支持 `flash` / `pro` / `flash_lite`，无需填写任何 API Key）。
   - **[在线 GitHub Pages / 外部机器模式](https://18297928865.github.io/scilit-studio/)**：浏览器端内置 `PDF.js` 智能切图引擎，访客可在「⚙️ AI 设置」中自由接入 **DeepSeek、Google Gemini、OpenAI、Anthropic Claude、硅基流动、OpenRouter、本地 Ollama 或任意自定义 OpenAI 兼容接口**（API Key 仅保存在访客本地浏览器）。

## 🚀 快速启动

- **在 Antigravity 中启动（推荐，自动激活本机免 Key 直连）**：对 Antigravity 说 `启动 SciLit Studio 文献网站`。
- **双击脚本启动**：运行目录下的 `start_studio.bat`，浏览器将自动打开 `http://127.0.0.1:8765`。
- **欢迎反馈，随时更新~**
