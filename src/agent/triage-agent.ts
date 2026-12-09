import { executeGitHubTool, GITHUB_TOOL_DEFINITIONS, GitHubClient } from '../github';
import { extractJsonObject, normalizeTriageReport } from '../llm/json-extract';
import type { LLMMessage, LLMProvider } from '../llm/types';
import { MAX_AGENT_TOOL_ROUNDS } from '../shared/constants';
import type {
  AgentTraceStep,
  IssueContext,
  ReplyLanguage,
  RepoPlaybook,
  TokenUsage,
  TriageReport,
} from '../shared/types';
import {
  buildFinalSynthesisPrompt,
  buildInitialIssueUserPrompt,
  buildTriageSystemPrompt,
} from './prompts';

export interface RunTriageAgentParams {
  issue: IssueContext;
  provider: LLMProvider;
  modelName: string;
  githubClient: GitHubClient;
  hasPat: boolean;
  playbook: RepoPlaybook | null;
  replyLanguage: ReplyLanguage;
  signal?: AbortSignal;
  onStatus?: (status: {
    phase: 'preparing' | 'exploring' | 'synthesizing';
    round: number;
    maxRounds: number;
    message: string;
  }) => void;
  onTraceStep?: (step: AgentTraceStep) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Triage aborted by user');
    err.name = 'AbortError';
    throw err;
  }
}

function addUsage(acc: TokenUsage, delta: TokenUsage): void {
  acc.promptTokens += delta.promptTokens;
  acc.completionTokens += delta.completionTokens;
  acc.totalTokens += delta.totalTokens;
}

export async function runTriageAgent(params: RunTriageAgentParams): Promise<TriageReport> {
  const {
    issue,
    provider,
    modelName,
    githubClient,
    hasPat,
    playbook,
    replyLanguage,
    signal,
    onStatus,
    onTraceStep,
  } = params;

  throwIfAborted(signal);

  onStatus?.({
    phase: 'preparing',
    round: 0,
    maxRounds: MAX_AGENT_TOOL_ROUNDS,
    message: 'Preparing issue context and repository labels...',
  });

  const systemPrompt = buildTriageSystemPrompt(issue, playbook, replyLanguage);
  const messages: LLMMessage[] = [
    { role: 'user', content: buildInitialIssueUserPrompt(issue) },
  ];

  const trace: AgentTraceStep[] = [];
  const tokenUsage: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };

  let lastAssistantContent = '';
  let exitedWithoutTools = false;

  for (let round = 1; round <= MAX_AGENT_TOOL_ROUNDS; round++) {
    throwIfAborted(signal);

    onStatus?.({
      phase: 'exploring',
      round,
      maxRounds: MAX_AGENT_TOOL_ROUNDS,
      message: `Agent exploring repo (round ${round}/${MAX_AGENT_TOOL_ROUNDS})...`,
    });

    const response = await provider.chat({
      systemPrompt,
      messages,
      tools: GITHUB_TOOL_DEFINITIONS,
      signal,
    });

    throwIfAborted(signal);

    addUsage(tokenUsage, response.usage);

    if (response.toolCalls.length === 0) {
      lastAssistantContent = response.content;
      exitedWithoutTools = true;
      break;
    }

    messages.push({
      role: 'assistant',
      content: response.content,
      toolCalls: response.toolCalls,
    });

    const toolExecutions = await Promise.all(
      response.toolCalls.map(async (tc, i) => {
        throwIfAborted(signal);

        const stepId = `round_${round}_tool_${i}_${tc.id}`;
        const toolName = tc.name as AgentTraceStep['toolName'];

        const runningStep: AgentTraceStep = {
          id: stepId,
          round,
          toolName,
          argsSummary: JSON.stringify(tc.arguments),
          status: 'running',
          resultSummary: 'Running...',
          durationMs: 0,
        };
        onTraceStep?.(runningStep);

        const startedAt = Date.now();
        let stepStatus: AgentTraceStep['status'] = 'success';
        let resultSummary = 'Completed';
        let toolContent = '';

        let isRateLimited = false;
        try {
          const rawResult = await executeGitHubTool(tc.name, tc.arguments, {
            client: githubClient,
            owner: issue.owner,
            repo: issue.repo,
            hasPat,
            signal,
          });
          toolContent = JSON.stringify(rawResult);

          if (
            rawResult &&
            typeof rawResult === 'object' &&
            'degraded' in rawResult &&
            (rawResult as { degraded?: boolean }).degraded === true
          ) {
            stepStatus = 'degraded';
            resultSummary =
              (rawResult as { message?: string }).message ?? 'Degraded (no GitHub PAT)';
            if ((rawResult as { reason?: string }).reason === 'RATE_LIMITED') {
              isRateLimited = true;
            }
          } else if (
            rawResult &&
            typeof rawResult === 'object' &&
            'items' in rawResult &&
            Array.isArray((rawResult as { items?: unknown[] }).items)
          ) {
            const count = (rawResult as { items: unknown[] }).items.length;
            resultSummary = `Found ${count} result(s)`;
          } else if (
            rawResult &&
            typeof rawResult === 'object' &&
            'path' in rawResult
          ) {
            const fileRes = rawResult as {
              path?: string;
              startLine?: number;
              endLine?: number;
            };
            resultSummary = `Read ${fileRes.path ?? ''} (L${fileRes.startLine ?? 1}-L${fileRes.endLine ?? 1})`;
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw err;
          }
          stepStatus = 'error';
          resultSummary = err instanceof Error ? err.message : String(err);
          toolContent = JSON.stringify({ error: resultSummary });
        }

        const durationMs = Date.now() - startedAt;

        const completedStep: AgentTraceStep = {
          id: stepId,
          round,
          toolName,
          argsSummary: runningStep.argsSummary,
          status: stepStatus,
          resultSummary,
          durationMs,
        };
        onTraceStep?.(completedStep);

        return {
          completedStep,
          isRateLimited,
          toolMessage: {
            role: 'tool' as const,
            content: toolContent,
            toolCallId: tc.id,
            toolName: tc.name,
          },
        };
      }),
    );

    throwIfAborted(signal);

    let hitRateLimit = false;
    for (const { completedStep, isRateLimited, toolMessage } of toolExecutions) {
      trace.push(completedStep);
      messages.push(toolMessage);
      if (isRateLimited) {
        hitRateLimit = true;
      }
    }

    // Stop further GitHub exploration rounds immediately on API rate limit
    if (hitRateLimit) {
      break;
    }
  }

  // Try parsing directly if the model finished without tool calls
  let parsedJson: unknown | undefined;
  if (exitedWithoutTools && lastAssistantContent.trim()) {
    try {
      parsedJson = extractJsonObject(lastAssistantContent);
    } catch {
      // Fall through to dedicated synthesis turn
      messages.push({ role: 'assistant', content: lastAssistantContent });
    }
  }

  if (parsedJson === undefined) {
    throwIfAborted(signal);

    onStatus?.({
      phase: 'synthesizing',
      round: MAX_AGENT_TOOL_ROUNDS,
      maxRounds: MAX_AGENT_TOOL_ROUNDS,
      message: 'Synthesizing evidence into structured report...',
    });

    const synthStepId = 'final_synthesis';
    const runningSynth: AgentTraceStep = {
      id: synthStepId,
      round: MAX_AGENT_TOOL_ROUNDS,
      toolName: 'final_synthesis',
      argsSummary: 'Structured JSON report synthesis',
      status: 'running',
      resultSummary: 'Synthesizing...',
      durationMs: 0,
    };
    onTraceStep?.(runningSynth);

    const synthStart = Date.now();
    messages.push({
      role: 'user',
      content: buildFinalSynthesisPrompt(issue, replyLanguage),
    });

    try {
      const synthResponse = await provider.chat({
        systemPrompt,
        messages,
        tools: undefined,
        signal,
      });
      addUsage(tokenUsage, synthResponse.usage);

      parsedJson = extractJsonObject(synthResponse.content);

      const completedSynth: AgentTraceStep = {
        ...runningSynth,
        status: 'success',
        resultSummary: 'Structured triage report generated',
        durationMs: Date.now() - synthStart,
      };
      trace.push(completedSynth);
      onTraceStep?.(completedSynth);
    } catch (err) {
      const errorSynth: AgentTraceStep = {
        ...runningSynth,
        status: 'error',
        resultSummary: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - synthStart,
      };
      trace.push(errorSynth);
      onTraceStep?.(errorSynth);
      throw err;
    }
  }

  throwIfAborted(signal);
  return normalizeTriageReport(parsedJson, issue, trace, tokenUsage, modelName);
}
