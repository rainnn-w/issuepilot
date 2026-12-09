# IssuePilot — GitHub Issue Triage Copilot

[简体中文](./README.md) | **English**

> A pure-local Chrome Manifest V3 browser extension designed from a **repository maintainer's perspective** covering both GitHub **Issue detail pages** and **`/issues` list views**, delivering zero-context-switch, evidence-backed, human-in-the-loop AI triage, release regression checks, and reply drafting.

---

## Screenshots

### 1. Triage Report
Natively injected into GitHub Issue pages with a collapsible right-hand drawer (including a one-click `中/EN` language switcher in the header), delivering structured verdicts, completeness audits, duplicate detection, source code pointers, and verified repository label suggestions:

![IssuePilot Triage Report](./docs/screenshot-report.png)

### 2. Reply Studio
Supports 6 quick maintainer reply intents plus one-line custom AI rewrites, inserting drafts into GitHub's native comment box for human review (never auto-posting):

![IssuePilot Reply Studio](./docs/screenshot-reply.png)

### 3. Agent Trace
Streams each round of parallel repository tool calls (`search_issues_and_prs`, `search_code`, `read_repo_file`) with arguments, results, latency, and cumulative token usage:

![IssuePilot Agent Trace](./docs/screenshot-trace.png)

### 4. Issues List Batch Pre-Triage
Runs low-cost single-turn screening on `/issues` list pages with multi-select / unlabeled-only controls, injecting inline priority (`P0/P1`), duplicate (`#N`), and missing-repro badges directly onto GitHub list rows:

![IssuePilot Batch Pre-Triage](./docs/screenshot-batch.png)

---

## Why IssuePilot? (Maintainer Perspective)

Triaging issues is rarely about "summarizing a paragraph." The real bottlenecks for maintainers are:

1. **Context switching & duplicate hunting**: Checking whether an issue was already reported, partially fixed in a PR, or discussed earlier.
2. **Codebase verification**: Tracing error messages or symbols back to concrete source files before replying.
3. **Information completeness & long threads**: Quickly spotting missing reproduction details and knowing whether a thread is waiting on the author, maintainer, or community.
4. **Consistent labeling & tone**: Applying only real repository labels and keeping responses aligned across repositories with different triage conventions.
5. **Trust & safety boundaries**: Maintainers will not accept an extension that auto-posts comments or auto-closes issues on their behalf.

**IssuePilot** is built around three core principles:

- **Pure Local, Zero Backend, BYOK**: LLM API Keys and optional GitHub PATs stay in `chrome.storage.local` inside the extension's privileged background/options contexts, talking directly to your chosen LLM endpoint and the GitHub API.
- **Human-in-the-Loop Safety**: Never auto-posts comments or closes issues. Reply drafts are inserted into GitHub's native comment box (with append confirmation when existing text is present) for human review. Labels are applied incrementally via `POST /repos/{owner}/{repo}/issues/{number}/labels` only after explicit checkbox confirmation.
- **Evidence-Backed & Graceful Degradation**: Every similar issue and code pointer comes from live repository tool calls and is scoped to the current repository. When no GitHub PAT is configured or API rate limits hit, the extension degrades cleanly without breaking the triage flow.

---

## Core Features

### 1. Native GitHub Page Integration, Resizable Drawers, Batch Pre-Triage & SPA Support
- Activates cleanly on both **Issue detail pages** (`/{owner}/{repo}/issues/{number}`) and **Issues list pages** (`/{owner}/{repo}/issues`), never interfering with `/pull/*`; the toolbar Popup recognizes both page types.
- **Self-healing native header trigger**: Injects a native-styled **Triage Copilot** button into GitHub's issue header action bar (supporting both 2025+ GitHub React `PageHeader` `PH_Actions` and classic DOM, with a floating fallback) backed by a `MutationObserver` that automatically re-attaches the trigger if GitHub React hydration removes foreign child nodes. Supports `Alt+Shift+T`.
- **Drag-to-resize & one-click `中/EN` live translation**: Both drawers feature a left-edge resize handle (`320px–860px`, persisted width, double-click to reset to `420px`) and a top-right `中/EN` switcher that flips UI language and seamlessly translates loaded triage reports in place (caching both locales in memory for instant switch-back).
- **Batch Pre-Triage on `/issues`**: Supports Select All / Unlabeled Only / Clear and runs a single low-cost screening call to inject inline priority (`P0/P1`), duplicate (`#N`), and missing-repro badges onto GitHub list rows, sorted by priority.
- **Shadow DOM isolation & multi-layer SPA routing**: Syncs GitHub light/dark themes automatically and combines `turbo:load`, `popstate`, `Navigation` API, and `MutationObserver` URL checks across Chrome's Isolated World boundary.

### 2. Bounded 3-Tool Agentic Triage Engine
Instead of maintaining heavy offline vector indices, the background Service Worker runs a lightweight tool-use loop (capped at **4 tool rounds** + a forced tool-free final synthesis turn), with `Promise.all` parallel same-round tool execution, `AbortController` cancellation, and immediate early stop on GitHub API rate limits:

| Tool | Purpose | Safeguards |
| --- | --- | --- |
| `search_issues_and_prs` | Find duplicates, related issues, and prior fix PRs | Strictly scoped to `repo:{owner}/{repo}`; strips injected `repo:/org:/user:` qualifiers |
| `search_code` | Locate symbols, error strings, and relevant modules | Gracefully degrades with a structured `degraded` notice when no GitHub PAT is set |
| `read_repo_file` | Read up to 200 lines / 8,000 chars of repository source | Rejects path traversal (`..`, `%2e%2e`, `\`, `\0`, leading `/`); UTF-8 Base64 decoding |

### 3. Four-Tab Maintainer Drawer (Report / Reply / AI Prompt / Trace)
- **Triage Report**:
  - Verdict card (`category`, `priority` P0–P3, `confidence`, `recommendedAction`, `summary`).
  - Long-thread TL;DR (`progress`, `consensus`, `blockers`, `waitingOn`) for multi-comment discussions.
  - Completeness audit (`provided` vs `missing` reproduction/environment details).
  - **Release & Regression Check**: Cross-references recent repository Releases and recently merged PRs to flag bugs likely already fixed in a newer release or regressions introduced by a recent PR.
  - Similar Issues / PRs and Code Pointers with clickable, repo-scoped GitHub links.
  - Label suggestions strictly filtered against real repository labels (zero hallucinated labels, excluding already-applied labels) with one-click incremental apply or PAT-free fallback (copy label names + focus native Labels picker).
- **Reply Studio**:
  - Auto-expanding editable Markdown textarea (`clamp(280px, 46vh, 520px)` baseline, grows with content up to `600px` with manual vertical resize) with one-click intent switching (`ask_repro`, `mark_duplicate`, `confirm_bug`, `redirect_discussion`, `decline_politely`, `investigate_hint`) and custom one-line rewrite instructions.
  - Inserts into GitHub's native comment box using the native `HTMLTextAreaElement.prototype.value` setter + `input`/`change` event dispatch (compatible with React controlled textareas).
- **AI Prompt**:
  - Deterministically assembles (zero extra tokens/latency) a structured coding-agent prompt ready to paste into Claude Code, Cursor, Codex, or Antigravity — complete with issue context, code pointers, related issues/PRs, regression clues, Repo Playbook rules, and a fix + regression-test verification checklist.
  - Supports 3 one-click modes (`Fix + Tests & Verify`, `Investigate Only`, `Repro Test Only`), follows the top-right `中/EN` toggle, and includes a 1-click **"Copy AI Fix Prompt"** shortcut directly in the Triage Verdict card.
- **Agent Trace**:
  - Real-time execution timeline streamed over `chrome.runtime.Port`, showing every tool call, status (`running` / `success` / `degraded` / `error`), latency, and cumulative token usage.

### 4. Auto-Bootstrapped Repo Playbook, Local LRU Cache & Multi-Provider BYOK
- **Repo Playbook & Auto-Bootstrap**: Per-repository (`owner/repo`) triage rules and optional auto-analyze toggle, plus a one-click **"Auto-Generate from Repo"** button that reads `.github/ISSUE_TEMPLATE/*`, `CONTRIBUTING.md`, `SECURITY.md`, and repo labels to synthesize starter rules.
- **Caching**: Local LRU cache (up to 100 issues) with freshness checks (`updatedAt`, `commentCount`, `playbookHash`) + 6-hour per-repo caches for labels and recent releases/merged PRs.
- **Providers**: OpenAI-compatible (OpenAI, DeepSeek, OpenRouter, local Ollama, etc., with reasoning model compatibility for `o1`/`o3`/`o4`), Anthropic Claude, and Google Gemini, with dynamic `optional_host_permissions` requests for custom endpoints.
- **Bilingual UI**: Simplified Chinese (`zh-CN`) and English (`en-US`), plus auto/locked reply language.

---

## Architecture

```text
GitHub Issue Detail & List Pages (Content Script · Isolated World)
 ├── DOM Context Extractor (Issue metadata + 5+10 comment truncation / list row parser & inline badges)
 ├── Shadow DOM UI (Resizable DrawerApp: Report / Reply / Trace / Playbook; BatchTriageBar on /issues)
 └── Native DOM Bridges (Self-healing trigger mount, controlled comment box setter, native Labels picker)
        │
        │  chrome.runtime.Port (streaming status, Agent Trace, live report translation)
        │  chrome.runtime.sendMessage (minimal-privilege config, batch triage, playbook bootstrap, labels, open options)
        ▼
Background Service Worker (MV3)
 ├── Agent Engine (<=4 parallel tool rounds, early rate-limit exit, batch pre-triage, playbook bootstrap, translator)
 ├── LLM Adapters (OpenAI-compatible / Anthropic / Gemini + balanced-brace JSON extractor)
 ├── GitHub Client (host-locked to api.github.com, PAT redaction, releases/PRs & governance docs fetcher)
 └── Storage Layer (chrome.storage.local: settings, Repo Playbooks, LRU cache, 6h label & release/PR caches)
```

### Security & Privacy Design
- **Privilege Separation**: Only `storage` in `permissions`; custom LLM endpoints request host access on demand via `optional_host_permissions`. Content scripts only receive `uiLocale` and `playbooks` via `GET_CONTENT_CONFIG`; `SAVE_PLAYBOOK` never returns API keys or PATs; `GET_SETTINGS` / `SAVE_SETTINGS` / connection tests are restricted to extension pages (`options.html` / `popup.html`). Opening settings from the drawer delegates to the background Service Worker (`OPEN_OPTIONS`) to avoid MV3 `ERR_BLOCKED_BY_CLIENT`.
- **Prompt Injection Hardening**: Untrusted issue titles, bodies, and comments are wrapped in `<untrusted_issue_content>` delimiters with explicit system-level anti-injection constraints. Output links are validated against `https://github.com/{owner}/{repo}/...` both during normalization and at UI render time.

---

## Quick Start

### Prerequisites
- Node.js 20+ and npm
- Google Chrome / Chromium (Manifest V3)

### Install, Verify & Build
```bash
npm install
npm run typecheck
npm test
npm run build
```

### Load in Chrome
1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` directory.
3. Click the **IssuePilot** extension icon → **Open Settings** to configure your LLM provider (or local Ollama endpoint) and optional GitHub Fine-grained PAT (`Contents: Read-only`, `Issues: Read and write`).
4. Navigate to any GitHub Issue detail page (`/{owner}/{repo}/issues/{number}`) and click **Triage Copilot** (or press `Alt+Shift+T`) for deep analysis, or open a repository's `/issues` list page and click **Batch Pre-Triage** in the bottom-right corner for quick screening.

---

## Project Structure

```text
├── .github/workflows/      # GitHub Actions CI (typecheck / test / build)
├── docs/                   # Live GitHub screenshots
├── public/                 # MV3 manifest.json & extension icons
├── scripts/                # Multi-entry Vite MV3 build & PNG icon generator
├── src/
│   ├── shared/             # Frozen types, message contracts, constants, i18n, hash
│   ├── storage/            # Settings, Repo Playbooks, LRU cache, label & release/PR caches
│   ├── github/             # GitHub API client, 3 agent tools, releases/PRs & docs fetchers
│   ├── llm/                # OpenAI/Anthropic/Gemini providers & JSON normalizer
│   ├── agent/              # Deep triage loop, batch pre-triage, playbook bootstrap, rewriter & translator
│   ├── background/         # MV3 Service Worker, Port stream & message router
│   ├── content/            # GitHub DOM integration, self-healing mount, resizable drawers & batch UI
│   ├── options/            # Extension settings (floating toast notifications) & Playbook management
│   └── popup/              # Toolbar quick-status popup (recognizes issue detail & list views)
├── tests/                  # Vitest + jsdom + React Testing Library test suite (77 tests)
├── PRD.md                  # Product Requirements Document (Chinese)
└── LICENSE                 # MIT License
```
