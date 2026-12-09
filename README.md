# IssuePilot — GitHub Issue Triage Copilot

**简体中文** | [English](./README.en.md)

> 一款站在**仓库维护者（Maintainer）视角**设计的纯本地 Chrome Manifest V3 浏览器插件：同时覆盖 GitHub **Issue 详情页**与 **`/issues` 列表页**，提供**零跳转、证据驱动、人机安全协同**的 AI 分诊、版本回归检测与回复副驾。

---

## 界面预览

### 1. 研判报告（Triage Report）
在 GitHub Issue 页面原生嵌入入口按钮与右侧抽屉（支持右上角一键 `中/EN` 切换显示与分析语言），给出研判结论、信息完整度审计、相似 Issue/PR 查重、源码定位假设与真实仓库标签建议：

![IssuePilot 研判报告](./docs/screenshot-report.png)

### 2. 回复工坊（Reply Studio）
支持 6 种维护者快捷意图切换与一句话自定义改写，仅一键填入原生评论框由人审阅提交（绝不自动发评）：

![IssuePilot 回复工坊](./docs/screenshot-reply.png)

### 3. 实时检索轨迹（Agent Trace）
流式展示 Agent 每轮并发工具调用（`search_issues_and_prs`、`search_code`、`read_repo_file`）的执行参数、结果、耗时与 Token 消耗：

![IssuePilot 检索轨迹](./docs/screenshot-trace.png)

### 4. `/issues` 列表页批量预分诊（Batch Pre-Triage）
在仓库 Issue 列表页提供低成本单轮初筛，支持「全选 / 仅选无标签 / 清空」，直接在 GitHub 列表行内标注 `P0/P1 高优`、`疑似重复 #N`、`缺复现信息` 徽章并按优先级排序：

![IssuePilot 列表页批量预分诊](./docs/screenshot-batch.png)

---

## 为什么做 IssuePilot？（仓库维护者视角）

维护者处理 Issue 时的真正痛点并不是“把正文总结一遍”，而是频繁的上下文切换、重复查证和误操作风险：

1. **查重与历史检索**：这个问题是否已有历史 Issue、讨论或修复 PR？
2. **源码验证**：报错信息或符号对应哪段源码？是不是已知限制或真实 Bug？
3. **信息完整度与长讨论消化**：提问者缺少哪些复现条件？几十条评论目前卡在作者、维护者还是社区？
4. **规范化标签与回复**：如何只推荐仓库真实存在的 Label，并跨多个仓库保持一致的维护规则与礼貌语气？
5. **人机安全边界**：绝不能让 AI 替维护者自动发评论或自动关单。

**IssuePilot** 围绕以下 3 条核心原则设计：

- **纯本地、零后端、BYOK**：API Key 与可选 GitHub PAT 仅保存在 `chrome.storage.local`，严格隔离在扩展后台与设置页中，直连用户指定的模型接口与 GitHub API。
- **人机安全协同（Human-in-the-Loop）**：绝不自动发评、绝不自动关单。回复草稿仅一键填入原生评论框（检测到已有草稿时弹窗确认追加）交由人审阅发送；标签仅在勾选确认后通过 `POST /repos/{owner}/{repo}/issues/{number}/labels` 增量添加。
- **证据驱动与优雅降级**：每个重复单与源码定位都来自实时工具检索，且严格限定在当前仓库范围；无 PAT 或触发限流时自动降级并给出指引，不中断主流程。

---

## 核心功能

### 1. 原生页面嵌入、拖拽交互与 GitHub SPA 适配
- 同时适配 **Issue 详情页**（`/{owner}/{repo}/issues/{number}`）与 **Issue 列表页**（`/{owner}/{repo}/issues`），不误触 `/pull/*`；工具栏 Popup 弹窗同步识别详情页与列表页状态。
- **详情页原生入口与自愈挂载**：在顶部操作区原生嵌入 **Triage 建议** 按钮（兼容新版 GitHub React `PageHeader` `PH_Actions` 与旧版 DOM，失败自动回退悬浮按钮），内置 `MutationObserver` 自愈监听防止 GitHub React Hydration 重渲染摘除入口按钮；支持快捷键 `Alt+Shift+T`。
- **可拖拽调整宽度 + 一键中英切换**：详情页与列表页抽屉左边缘均支持平滑拖拽调整宽度（`320px–860px`，记住偏好，双击恢复默认 `420px`）；右上角一键 `中/EN` 切换界面语言，并自动将当前已生成的分析报告无损实时翻译切换（内存缓存双语结果，再次切回秒开）。
- **列表页批量预分诊（Batch Pre-Triage）**：支持全选 / 仅选无标签 Issue，用低成本单轮模型快速初筛，自动在 GitHub 列表行内插入 `P0/P1 高优`、`疑似重复 #N`、`缺复现信息` 徽章并按优先级排序。
- **Shadow DOM 样式隔离 + SPA 路由监听**：自动同步 GitHub 亮/暗主题；组合监听 `turbo:load`、`popstate`、`Navigation` API 与 `MutationObserver` URL 变化，跨 Chrome Isolated World 稳定感知 SPA 切换。

### 2. 受控 3 工具 Agentic 研判引擎
采用轻量化在线 Tool-use 循环（零本地向量索引冷启动），硬上限 **4 轮工具调用** + 第 5 步禁用工具强制综合输出；同轮多个工具调用使用 `Promise.all` 并发执行，支持 `AbortController` 随时取消，命中限流时提前止损直达综合输出：

| 工具 | 作用 | 安全与边界保障 |
| --- | --- | --- |
| `search_issues_and_prs` | 检索相似 Issue、重复单与历史修复 PR | 强制限定 `repo:{owner}/{repo}`，清洗注入的 `repo:/org:/user:` 限定符 |
| `search_code` | 搜索报错字符串、符号与关键模块 | 无 PAT 时返回结构化 `degraded` 提示而非报错 |
| `read_repo_file` | 读取仓库源码片段（最多 200 行 / 8,000 字符） | 防路径穿越（拦截 `..`、`%2e%2e`、`\`、`\0`、前导 `/`），UTF-8 Base64 解码 |

### 3. 四标签页抽屉（研判报告 / 回复工坊 / AI 提示词 / 检索轨迹）
- **研判报告（Triage Report）**：
  - 研判结论卡：`category`、`priority`（P0–P3）、`confidence`、`recommendedAction`、`summary`。
  - 长讨论摘要（Thread TL;DR）：进展、共识、阻塞点与 `waitingOn` 状态。
  - 信息完整度审计：对比「已提供」与「缺失」的复现条件。
  - **版本回归与修复检测**：自动结合仓库近期 Releases 与近期合并 PR，识别“疑似已在新版本修复（可引导升级验证）”或“疑似近期 PR 引入的版本回归”。
  - 相似 Issue/PR 与代码定位假设：链接经过当前仓库域名+路径双层校验。
  - 标签建议：严格过滤为仓库真实存在且未贴的 Labels（零幻觉标签）；支持一键增量应用，无 PAT 或权限不足时降级为「复制标签名 + 聚焦原生 Labels 选择器」。
- **回复工坊（Reply Studio）**：
  - 自适应高度 Markdown 编辑器（默认更高且随内容自动撑高，支持手动拖拽缩放），支持 6 种常用意图一键改写（追问复现、标记重复、确认 Bug、转 Discussions、礼貌拒绝、排查建议）及一句话自定义改写。
  - 通过 `HTMLTextAreaElement.prototype.value` 原生 setter + `input`/`change` 事件写入 GitHub 评论框（兼容 React 受控输入），并保留已有草稿防误覆盖。
- **AI 提示词（AI Prompt）**：
  - 基于本次研判结论、源码定位假设、关联 Issue/PR、版本回归线索与 Repo Playbook，**零额外 Token 即时拼装**可直接复制给 Claude Code / Cursor / Codex / Antigravity 的结构化解决提示词。
  - 支持 3 种工作模式一键切换（`修复 + 补测验证` / `仅排查根因` / `仅写复现测试`），随右上角 `中/EN` 实时切换语言，并在研判结论卡提供「复制 AI 修复提示词」快捷入口。
- **检索轨迹（Agent Trace）**：
  - 通过 `chrome.runtime.Port` 实时流式展示每步工具调用、状态（`running` / `success` / `degraded` / `error`）、耗时与累计 Token 消耗。

### 4. Repo Playbook 一键冷启动、本地缓存与多模型 BYOK
- **Repo Playbook 与自动冷启动**：按 `owner/repo` 独立配置维护规则与自动分析白名单；支持点击「从仓库自动生成」，自动读取 `.github/ISSUE_TEMPLATE/*`、`CONTRIBUTING.md`、`SECURITY.md` 与仓库 Labels 一键提炼初始 Playbook 规则。
- **本地缓存**：LRU 缓存上限 100 条（`owner/repo#number`），检测 `updatedAt`、评论数与 `playbookHash` 变化并提示过期；仓库 Labels 与近期 Releases/PR 上下文按仓库缓存 6 小时。
- **多模型支持**：OpenAI 兼容协议（OpenAI / DeepSeek / OpenRouter / 本地 Ollama 等，自动兼容 `o1/o3/o4` 推理模型）、Anthropic Claude、Google Gemini，自定义网关按需通过 `optional_host_permissions` 动态申请权限。
- **双语体验**：支持简体中文与 English 界面切换，以及自动跟随 Issue 语言或锁定回复语言。

---

## 系统架构

```text
GitHub Issue 详情页 & 列表页 (Content Script · Isolated World)
 ├── DOM 上下文采集（Issue 详情 + 评论前 5 后 10 截断 / 列表项解析与行内徽章注入）
 ├── Shadow DOM UI（可拖拽 DrawerApp：Report / Reply / Trace / Playbook；列表页 BatchTriageBar）
 └── 原生 DOM 桥接（React 自愈入口挂载、受控评论框写入、原生 Labels 面板聚焦）
        │
        │  chrome.runtime.Port（流式状态、Agent Trace、实时报告双语翻译）
        │  chrome.runtime.sendMessage（最小权限配置、批量预分诊、Playbook 自动生成、贴标签、打开设置）
        ▼
Background Service Worker (MV3)
 ├── Agent 引擎（<=4 轮并发工具调用、限流提前收敛、批量单轮预分诊、Playbook 冷启动、双语翻译）
 ├── LLM 适配层（OpenAI 兼容 / Anthropic / Gemini + 括号配对 JSON 提取）
 ├── GitHub 客户端（锁死 api.github.com、PAT 脱敏、Releases/PR 与治理文档抓取）
 └── 本地存储层（chrome.storage.local：设置、Playbook、LRU 缓存、Labels 与 Releases/PR 6h 缓存）
```

### 安全与隐私设计
- **权限最小化与上下文隔离**：`permissions` 仅声明 `storage`；Content Script 仅通过 `GET_CONTENT_CONFIG` 获取界面语言与 Playbook，`SAVE_PLAYBOOK` 不回传任何密钥；`GET_SETTINGS` / `SAVE_SETTINGS` / 连接测试严格校验调用方仅限扩展自身页面；抽屉打开设置页通过 `OPEN_OPTIONS` 交由 Background Service Worker 执行，避免 MV3 `ERR_BLOCKED_BY_CLIENT`。
- **Prompt Injection 防护**：Issue 标题、正文、评论使用 `<untrusted_issue_content>` 定界符包裹并附带系统级防注入约束；所有外部链接在报告归一化与 UI 渲染两层强制校验必须指向 `https://github.com/{owner}/{repo}/...`。

---

## 快速开始

### 环境要求
- Node.js 20+ 与 npm
- Google Chrome / Chromium（支持 Manifest V3）

### 安装、校验与构建
```bash
npm install
npm run typecheck
npm test
npm run build
```

### 在 Chrome 中加载
1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式（Developer mode）**。
2. 点击 **加载已解压的扩展程序（Load unpacked）**，选择构建生成的 `dist/` 目录。
3. 点击工具栏的 **IssuePilot** 图标 → **打开设置**，配置 LLM 接口（或本地 Ollama）以及可选的 GitHub Fine-grained PAT（最小权限：`Contents: Read-only`、`Issues: Read and write`）。
4. 打开任意 GitHub Issue 详情页（`/{owner}/{repo}/issues/{number}`）点击顶部 **Triage 建议**（或按 `Alt+Shift+T`）进行深度研判；或打开仓库 Issue 列表页（`/{owner}/{repo}/issues`）点击右下角 **批量预分诊** 进行快速初筛。

---

## 目录结构

```text
├── .github/workflows/      # GitHub Actions CI（typecheck / test / build）
├── docs/                   # 真实 GitHub 页面实测截图
├── public/                 # MV3 manifest.json 与扩展图标
├── scripts/                # Vite MV3 多入口构建脚本与图标生成脚本
├── src/
│   ├── shared/             # 共享类型、消息协议、常量、i18n、hash
│   ├── storage/            # 设置持久化、Repo Playbook、LRU 缓存与仓库元数据缓存
│   ├── github/             # GitHub API 客户端、3 个 Agent 工具、Releases/PR 与文档抓取
│   ├── llm/                # OpenAI / Anthropic / Gemini 适配器与 JSON 归一化
│   ├── agent/              # 深度研判循环、批量预分诊、Playbook 冷启动、回复改写与报告翻译
│   ├── background/         # MV3 Service Worker、Port 长连接与消息路由
│   ├── content/            # GitHub DOM 适配、自愈挂载、可拖拽抽屉与列表批量预分诊 UI
│   ├── options/            # 扩展设置页（悬浮 Toast 提醒）与 Playbook 管理
│   └── popup/              # 工具栏状态弹窗（支持详情页与列表页识别）
├── tests/                  # Vitest + jsdom + React Testing Library 单元测试（77 条用例）
├── PRD.md                  # 产品需求文档
└── LICENSE                 # MIT 许可证
```
