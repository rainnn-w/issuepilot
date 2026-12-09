import type {
  IssueContext,
  RepoPlaybook,
  TriageReport,
  UILocale,
} from '../shared/types';

export type CodingPromptMode = 'fix_and_test' | 'investigate_only' | 'repro_test';

export interface BuildAiFixPromptParams {
  issue: IssueContext;
  report: TriageReport;
  playbook?: RepoPlaybook | null;
  locale: UILocale;
  mode?: CodingPromptMode;
}

function truncateBody(text: string, maxChars = 1500): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n... [truncated]`;
}

export function buildAiFixPrompt(params: BuildAiFixPromptParams): string {
  const { issue, report, playbook, locale, mode = 'fix_and_test' } = params;
  const repoFullName = `${issue.owner}/${issue.repo}`;
  const isZh = locale === 'zh-CN';

  const codePointersLines =
    report.codePointers.length > 0
      ? report.codePointers
          .map(
            (cp) =>
              `- \`${cp.path}${cp.lineRange ? `:${cp.lineRange}` : ''}\`: ${cp.hypothesis}`,
          )
          .join('\n')
      : isZh
        ? '- 暂未自动定位到具体文件，请先根据报错关键词全局检索仓库源码。'
        : '- No specific files pre-located yet; search the codebase using the error keywords below.';

  const similarLines =
    report.similarIssues.length > 0
      ? report.similarIssues
          .map(
            (s) =>
              `- #${s.number} (${s.isPullRequest ? 'PR' : 'Issue'}, ${s.state}): ${s.title} — ${s.reason}`,
          )
          .join('\n')
      : '';

  const regressionLine = report.regressionCheck
    ? isZh
      ? `- 状态：${report.regressionCheck.status}${report.regressionCheck.relatedRelease ? ` | 版本：${report.regressionCheck.relatedRelease}` : ''}${report.regressionCheck.relatedPrNumber ? ` | 关联 PR：#${report.regressionCheck.relatedPrNumber}` : ''}\n- 说明：${report.regressionCheck.summary}`
      : `- Status: ${report.regressionCheck.status}${report.regressionCheck.relatedRelease ? ` | Release: ${report.regressionCheck.relatedRelease}` : ''}${report.regressionCheck.relatedPrNumber ? ` | Related PR: #${report.regressionCheck.relatedPrNumber}` : ''}\n- Summary: ${report.regressionCheck.summary}`
    : '';

  const missingLines =
    report.completeness.missing.length > 0
      ? report.completeness.missing.map((m) => `- ${m}`).join('\n')
      : '';

  const bodySnippet = truncateBody(issue.body);
  const playbookRules = playbook?.rules.trim() ?? '';

  if (isZh) {
    const taskHeader =
      mode === 'investigate_only'
        ? `请你作为资深仓库工程师，先对 GitHub 仓库 \`${repoFullName}\` 的 Issue #${issue.issueNumber} 做只读源码排查与根因定位（**先不要修改代码**）。`
        : mode === 'repro_test'
          ? `请你作为资深仓库工程师，针对 GitHub 仓库 \`${repoFullName}\` 的 Issue #${issue.issueNumber} 编写可稳定复现该问题的自动化测试用例。`
          : `请你作为资深仓库工程师，帮我彻底解决 GitHub 仓库 \`${repoFullName}\` 的 Issue #${issue.issueNumber}，补充回归测试并完成验证。`;

    const steps =
      mode === 'investigate_only'
        ? [
            '1. 阅读上述线索涉及的文件及上下游调用链，核实真实根因与触发路径。',
            '2. 确认是否存在边界条件、并发/内存/兼容性隐患，以及是否与关联 Issue/PR 冲突。',
            '3. 输出清晰的根因分析、推荐的最小修复方案（含涉及文件与改动思路）以及建议补充的测试用例清单，等我确认后再动手修改。',
          ]
        : mode === 'repro_test'
          ? [
              '1. 检查项目现有测试框架与测试目录结构，阅读上述定位代码。',
              '2. 编写最小化的自动化复现测试（单元测试或集成测试），覆盖 Issue 描述的核心异常场景与边界输入。',
              '3. 运行新增测试确认当前代码确实会失败（复现成功），不要修改业务代码，最后汇报复现结果与根因判断。',
            ]
          : [
              '1. **核实根因**：先阅读上述定位源码及周边调用方，确认真实根因（不要仅凭猜测修改）。',
              '2. **最小化修复**：设计清晰、最小改动且向后兼容的修复方案，妥善处理边界条件与异常路径。',
              '3. **补充测试**：新增针对该 Issue 的单元测试 / 回归测试，覆盖主场景与关键边界情况。',
              '4. **全量验证**：运行项目的类型检查（typecheck）、全量单元测试（test）和构建（build），确保全部通过且无新增警告。',
              '5. **总结交付**：完成后输出：① 根因说明 ② 修改文件与关键改动点 ③ 测试与构建验证结果 ④ 一段可直接用于 PR / 回复 Issue 的简洁说明。',
            ];

    const sections: string[] = [
      taskHeader,
      '',
      '## 1. Issue 背景',
      `- **仓库**：\`${repoFullName}\``,
      `- **Issue**：#${issue.issueNumber} — ${issue.title}`,
      `- **链接**：${issue.url}`,
      `- **研判分类与优先级**：${report.verdict.category} / ${report.verdict.priority}（置信度：${report.verdict.confidence}）`,
      `- **研判摘要**：${report.verdict.summary}`,
    ];

    if (bodySnippet) {
      sections.push('', '### 原始描述', bodySnippet);
    }

    sections.push('', '## 2. 疑似相关源码与根因假设', codePointersLines);

    if (similarLines) {
      sections.push('', '## 3. 关联历史 Issue / PR', similarLines);
    }

    if (regressionLine) {
      sections.push('', '## 4. 版本回归 / 修复线索', regressionLine);
    }

    if (missingLines) {
      sections.push('', '## 5. 注意：Issue 尚未提供的信息（排查时请考虑这些边界）', missingLines);
    }

    if (playbookRules) {
      sections.push('', '## 6. 仓库维护规范（必须遵守）', playbookRules);
    }

    sections.push('', '## 执行与验收要求', ...steps);
    return sections.join('\n');
  }

  const taskHeader =
    mode === 'investigate_only'
      ? `Act as a senior maintainer of \`${repoFullName}\`. Perform a read-only root-cause investigation for Issue #${issue.issueNumber} (**do not edit files yet**).`
      : mode === 'repro_test'
        ? `Act as a senior maintainer of \`${repoFullName}\`. Write a minimal automated test that reliably reproduces Issue #${issue.issueNumber}.`
        : `Act as a senior maintainer of \`${repoFullName}\`. Fix Issue #${issue.issueNumber}, add regression tests, and verify everything passes cleanly.`;

  const steps =
    mode === 'investigate_only'
      ? [
          '1. Inspect the suspected files and surrounding call sites to verify the exact root cause.',
          '2. Check edge cases, error paths, and any overlap with related issues or PRs.',
          '3. Report the confirmed root cause, a minimal backward-compatible fix plan, and proposed test cases before making code edits.',
        ]
      : mode === 'repro_test'
        ? [
            '1. Check the existing test setup and inspect the suspected source files above.',
            '2. Add a focused unit/integration test reproducing the reported failure and key edge cases.',
            '3. Run the new test to confirm it reproduces the failure without modifying production code, and summarize your findings.',
          ]
        : [
            '1. **Verify root cause**: Read the suspected files and callers first to confirm the true root cause before editing.',
            '2. **Implement a minimal fix**: Keep changes focused, clean, and backward-compatible while handling edge cases properly.',
            '3. **Add regression tests**: Add unit/integration tests covering the reported issue and edge cases.',
            '4. **Run full verification**: Run typecheck, the full test suite, and the build; ensure everything passes with zero regressions.',
            '5. **Summarize results**: Provide (a) root cause, (b) changed files, (c) verification output, and (d) a concise PR/issue closing summary.',
          ];

  const sections: string[] = [
    taskHeader,
    '',
    '## 1. Issue Context',
    `- **Repository**: \`${repoFullName}\``,
    `- **Issue**: #${issue.issueNumber} — ${issue.title}`,
    `- **URL**: ${issue.url}`,
    `- **Triage Verdict**: ${report.verdict.category} / ${report.verdict.priority} (confidence: ${report.verdict.confidence})`,
    `- **Summary**: ${report.verdict.summary}`,
  ];

  if (bodySnippet) {
    sections.push('', '### Original Description', bodySnippet);
  }

  sections.push('', '## 2. Suspected Code Pointers & Hypotheses', codePointersLines);

  if (similarLines) {
    sections.push('', '## 3. Related Issues / PRs', similarLines);
  }

  if (regressionLine) {
    sections.push('', '## 4. Release & Regression Signals', regressionLine);
  }

  if (missingLines) {
    sections.push('', '## 5. Missing Details to Keep in Mind', missingLines);
  }

  if (playbookRules) {
    sections.push('', '## 6. Repository Playbook Constraints', playbookRules);
  }

  sections.push('', '## Execution & Verification Checklist', ...steps);
  return sections.join('\n');
}
