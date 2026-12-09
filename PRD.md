# PRD: GitHub Issue Triage Copilot (IssuePilot)

## 1. 产品定位与核心价值
- **产品名称**：GitHub Issue Triage Copilot（简称 **IssuePilot**）
- **目标用户**：开源项目与企业私有库的 GitHub 仓库维护者（Maintainers / Triagers）
- **核心价值**：在 GitHub Issue 详情页提供**零跳转、可验证证据、人机安全协同**的 Agentic 研判副驾——自动检索历史相似 Issue/PR、搜索定位相关源码并读取关键片段，结合仓库真实 Labels 与维护者自定义规则（Repo Playbook），输出结构化处理建议与多意图回复草稿。
- **核心原则**：
  1. **纯本地、零后端、隐私优先**：Chrome MV3 本地扩展，API Key 与 GitHub PAT 仅存于 `chrome.storage.local`，直连用户指定的 LLM 接口与 GitHub API。
  2. **人机安全边界（Human-in-the-loop）**：绝不自动发评、绝不自动关单；回复仅一键填入原生评论框由人审阅提交；标签仅在用户勾选确认后通过官方 REST API 增量应用。
  3. **证据驱动与优雅降级**：每个重复单推荐、代码定位都附带可点击证据；无 PAT 或触发限流时自动降级并给出清晰指引，绝不中断主流程。

## 2. 功能需求（Functional Requirements）

### FR-1 · GitHub Issue 页面挂载与 SPA 导航
- 仅在 `https://github.com/{owner}/{repo}/issues/{number}` 生效（严禁在 `/pull/{number}` 或列表页误触发）。
- 完整适配 GitHub SPA/Turbo/React 路由切换（`turbo:load`、`popstate`、History API、URL 变化监听）。
- **触发入口**：Issue 标题操作区注入原生风格的「Triage Copilot」触发按钮，支持快捷键 `Alt+Shift+T`。
- **右侧可折叠抽屉**：基于 Shadow DOM 样式隔离（约 420px 宽），自动同步 GitHub 亮/暗主题。

### FR-2 · 上下文采集（Pre-load）
- 当前 Issue 编号、标题、正文、状态、作者关联度、已有 Labels、创建时间与 `updated_at`。
- 评论串智能截断：OP 正文 + 前 5 条关键评论 + 最新 10 条评论，单条安全截断。
- 当前仓库真实 Labels 列表（按仓库缓存 6h）与当前仓库 `Repo Playbook`。

### FR-3 · 精简 3 工具 Agentic 研判引擎（上限 4 轮）
- `search_issues_and_prs({ query, state?, type?, limit? })`
- `search_code({ query, path?, limit? })`（无 PAT 时返回结构化降级提示）
- `read_repo_file({ path, start_line?, end_line? })`（防路径穿越、UTF-8 base64 解码、行号/字符截断）
- 固定最多 4 轮工具调用 + 第 5 步强制禁用工具进入最终结构化研判输出；支持 `AbortController` 随时中止。

### FR-4 · 三标签页抽屉与结构化研判报告
1. **研判报告（Triage Report）**：研判结论卡、长讨论摘要（评论 >= 3）、信息完整度审计、相似/重复单候选、代码定位与根因假设、标签建议（严格过滤为仓库真实存在且未贴的 Labels）。
2. **回复工坊（Reply Studio）**：可编辑回复草稿、快捷意图切换（追问复现 / 标记重复 / 确认 Bug / 转 Discussions / 礼貌拒绝 / 排查建议）、一句话自定义改写、自动/锁定语言、填入评论框（保留已有草稿可选追加/替换）与复制 Markdown。
3. **检索轨迹（Agent Trace）**：实时时间轴展示工具调用与累计 Token 消耗。

### FR-5 · 安全标签应用与无 PAT 降级
- 有 PAT：调用 `POST /repos/{owner}/{repo}/issues/{number}/labels` 增量添加。
- 无 PAT 或权限不足：自动降级为「复制标签名」+「聚焦页面原生 Labels 面板」，附最小权限（`Issues: Read and write`）指引。

### FR-6 · 本地缓存与 Repo Playbook
- LRU 缓存上限 100 条（`repo#number`），检测 `updated_at`、评论数与 `playbookHash` 变化并提示重新分析。
- 按 `owner/repo` 保存自定义维护规则与「自动分析」白名单开关。

### FR-7 · 多模型 BYOK 与设置中心
- 支持 OpenAI 兼容协议（OpenAI / DeepSeek / OpenRouter / Ollama 等）、Anthropic Claude、Google Gemini。
- Options 页与 Popup 页提供连接测试、Playbook 管理、缓存清理与中英双语切换。
