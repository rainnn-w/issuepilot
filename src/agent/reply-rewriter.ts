import type { LLMProvider } from '../llm/types';
import type { IssueContext, ReplyIntent, ReplyLanguage, RepoPlaybook, TriageReport } from '../shared/types';
import { buildReplyRewritePrompt } from './prompts';

export interface RewriteReplyParams {
  issue: IssueContext;
  report: TriageReport;
  intent: ReplyIntent;
  customInstruction?: string;
  playbook: RepoPlaybook | null;
  replyLanguage: ReplyLanguage;
  provider: LLMProvider;
  signal?: AbortSignal;
}

export async function rewriteReply(params: RewriteReplyParams): Promise<string> {
  const { systemPrompt, userPrompt } = buildReplyRewritePrompt({
    issue: params.issue,
    report: params.report,
    intent: params.intent,
    customInstruction: params.customInstruction,
    playbook: params.playbook,
    replyLanguage: params.replyLanguage,
  });

  const response = await params.provider.chat({
    systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
    tools: undefined,
    signal: params.signal,
  });

  return response.content.trim();
}
