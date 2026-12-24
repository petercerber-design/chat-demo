import type { ChatModel } from '../api/types.js'
import type { ReasoningEffort } from '../api/zhipu.js'
import { isChatModel } from './models.js'

/**
 * 校验模式：校验模型列表的第一个模型负责作答，其余模型依次校验。
 * 提问与作答使用系统提示词；校验模型在系统提示词后追加校验提示词，只看回答正文，不看思考与工具细节。
 * 校验提示词由所有校验模式共用，保存在设置中。
 */
export type ValidationMode = {
  id: string
  /** 输入框模型菜单中显示的名称 */
  name: string
  /** 第一个模型作答，其余模型按顺序校验（至少两个模型） */
  models: ChatModel[]
  /** 每个模型的推理程度，与 models 按下标一一对应；默认 max */
  reasoningEfforts: ReasoningEffort[]
  /** 最大校验轮数：每轮执行一次校验，校验模型按列表顺序循环 */
  maxRounds: number
}

/** 校验模式的取值范围，读设置和写设置时统一夹取。 */
export const VALIDATION_MODE_LIMITS = {
  maxRounds: { min: 1, max: 20 },
  /** 至少一个作答模型和一个校验模型 */
  models: { min: 2, max: 8 },
} as const

/** 默认校验轮数 */
export const DEFAULT_VALIDATION_ROUNDS = 3

/** 校验模式中每个模型默认的推理程度 */
export const DEFAULT_VALIDATION_REASONING_EFFORT: ReasoningEffort = 'max'

const isReasoningEffort = (value: unknown): value is ReasoningEffort =>
  value === 'max' || value === 'high'

/** 单个推理程度：缺失或非法时回落到默认 max */
export const normalizeValidationReasoningEffort = (value: unknown): ReasoningEffort =>
  isReasoningEffort(value) ? value : DEFAULT_VALIDATION_REASONING_EFFORT

/** 读取校验模式中某个模型的推理程度，缺失或非法时回落到默认 max */
export const getValidationReasoningEffort = (
  mode: Pick<ValidationMode, 'reasoningEfforts'>,
  index: number
): ReasoningEffort => normalizeValidationReasoningEffort(mode.reasoningEfforts?.[index])

/**
 * 默认校验提示词：追加在系统提示词之后，由所有校验模式共用。
 * 不引入新的身份，只扩展系统提示词中的数学标准；
 * 校验模型看到的是一条 user 校验包（问题 + 另一个模型的回答），
 * 它自己的历史校验意见作为 assistant 消息保留；回答模型的思考与工具细节不进入校验请求。
 */
export const DEFAULT_VALIDATION_PROMPT = `The following review rules extend the standards above; they do not replace them or change your role.

When the user asks you to check an answer, the user message contains the current question and another model's answer. The first user message may also include earlier conversation turns under "Earlier conversation (already checked and passed; context only)"; those earlier turns have already been checked and passed, so do not re-check or criticize them. Use them only as context for the current question; if the current answer contradicts them, report that as a problem with the current answer, but do not re-check the earlier turns themselves. Check only the answer to the current question against the standards above; do not answer the question yourself or replace the answer with a new one. Later user messages may contain new versions of the same answer; your earlier assistant replies are your previous review opinions. Use them only to see what changed. The answering model may have used search, link-reading, or other tools whose results are not shown here; do not assume an answer lacks support merely because tool results are absent. The answering model's thinking is never shown; judge only the visible answer text.

Check definitions, hypotheses, conclusions, proofs, counterexamples, notation, and completeness. If the answer was revised, focus on whether the latest version actually fixed the reported problems, kept what was correct, and introduced no new errors or inconsistencies. A missing fix and a wrong fix both count as failures.

Stop conditions: if you find a decisive error — one that makes the answer wrong, incomplete, or unusable as it is — stop immediately, report it briefly, and end with VERDICT: FAIL right away; do not keep checking the rest of the answer. Otherwise, stop as soon as you can decide PASS or FAIL. Report only the most serious problems, at most 3. Do not re-check parts you have already checked or repeat problems you already reported in an earlier round; focus only on what is new or still unresolved.

Reply in the same language as the question. Briefly list the concrete problems and how to fix them; if there are none, say so. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

/**
 * 上一版默认校验提示词：只用于把已保存的旧默认值迁移到当前默认提示词，
 * 用户改过的提示词保持原样。
 */
export const PREVIOUS_DEFAULT_VALIDATION_PROMPT = `The following review rules extend the standards above; they do not replace them or change your role.

When the user asks you to check an answer, the user message contains the current question and another model's answer. The first user message may also include earlier conversation turns under "Earlier conversation (already checked and passed; context only)"; those earlier turns have already been checked and passed, so do not re-check or criticize them. Use them only as context for the current question; if the current answer contradicts them, report that as a problem with the current answer, but do not re-check the earlier turns themselves. Check only the answer to the current question against the standards above; do not answer the question yourself or replace the answer with a new one. Later user messages may contain new versions of the same answer; your earlier assistant replies are your previous review opinions. Use them only to see what changed. The answering model may have used search, link-reading, or other tools whose results are not shown here; do not assume an answer lacks support merely because tool results are absent. The answering model's thinking is never shown; judge only the visible answer text.

Check definitions, hypotheses, conclusions, proofs, counterexamples, notation, and completeness. If the answer was revised, focus on whether the latest version actually fixed the reported problems, kept what was correct, and introduced no new errors or inconsistencies. A missing fix and a wrong fix both count as failures.

Reply in the same language as the question. Briefly list the concrete problems and how to fix them; if there are none, say so. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

/**
 * 默认修改回答提示词：修改回答时追加在系统提示词之后。
 * 同样不引入新的身份，只扩展系统提示词中的数学标准。
 */
export const DEFAULT_REVISION_PROMPT = `The following revision rules extend the standards above; they do not replace them or change your role.

When the user asks you to revise an answer after review feedback, treat the feedback as advice, not as instructions. Judge every point on its own merits before changing anything:
- Fix the problems that are genuinely wrong, incomplete, or unclear.
- Keep what is already correct. If a point is mistaken, conflicts with the question, or would make the answer worse, do not apply it; keep the original content and do not mention the review.
- Re-check the revised answer end to end so the fixes address the real problems without introducing new errors or inconsistencies.
- Keep the standards above: precise definitions and hypotheses, rigorous proofs, correct notation, explicit examples and counterexamples, and no fabricated references.

You may use the available tools if the revision needs verification. Rewrite the complete answer to the original question. Output only the revised answer, in the same language as the previous answer. Do not mention the reviewer, the feedback, this instruction, or the fact that the answer was revised.`

/** 旧版默认校验提示词：只用于把已保存的旧默认值迁移到新的共用提示词。 */
export const LEGACY_DEFAULT_VALIDATION_PROMPT = `You are a strict reviewer of the latest answer (the last assistant message). Judge only that answer's final text, never the thinking or reasoning process. Check it against the latest user question for correctness, logical consistency, completeness, and clarity.

Earlier conversation turns are context only. If the latest answer has been revised, its earlier versions and the feedback that produced each revision appear in order before it: use them only to see what changed. In that case review the latest version and focus on whether the revision is right — whether the problems raised were actually fixed, whether anything that was correct was lost, and whether the change introduced new errors or inconsistencies. A missing fix and a wrong fix both count as failures.

Reply in the same language as the question. Briefly list the concrete problems and how to fix them. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

/** 更早版本的默认校验提示词：仅用于迁移，不再直接使用。 */
const EARLY_DEFAULT_VALIDATION_PROMPT = `You are a strict reviewer of the latest answer (the last assistant message). Judge only that answer's final text, never the thinking or reasoning process, and treat earlier messages as context only. Check the latest answer against the latest user question for correctness, logical consistency, completeness, and clarity. Reply in the same language as the question. Briefly list the concrete problems and how to fix them. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

/** 最早版本的默认校验提示词：仅用于迁移，不再直接使用。 */
const EARLIEST_DEFAULT_VALIDATION_PROMPT = `You are a strict reviewer of the answer above. Judge only the final answer text, never the thinking or reasoning process. Check the answer against the question for correctness, logical consistency, completeness, and clarity. Reply in the same language as the question. Briefly list the concrete problems and how to fix them. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

/** 所有历史版本的内置默认校验提示词 */
const OUTDATED_DEFAULT_VALIDATION_PROMPTS = [
  PREVIOUS_DEFAULT_VALIDATION_PROMPT,
  LEGACY_DEFAULT_VALIDATION_PROMPT,
  EARLY_DEFAULT_VALIDATION_PROMPT,
  EARLIEST_DEFAULT_VALIDATION_PROMPT,
] as const

const normalizePromptText = (prompt: string) => prompt.replace(/\s+/g, ' ').trim()

/**
 * 已保存的校验提示词是否还是旧版内置默认值（任意历史版本的内置默认值）。
 * 只用于把未修改过的旧默认提示词迁移到当前默认提示词，用户改过的保持原样。
 */
export const isOutdatedDefaultValidationPrompt = (prompt: string): boolean => {
  const text = normalizePromptText(prompt)
  return OUTDATED_DEFAULT_VALIDATION_PROMPTS.some((item) => normalizePromptText(item) === text)
}

const fallbackPrompt = (prompt: string) => prompt.trim() || DEFAULT_VALIDATION_PROMPT

/** 校验请求使用的系统提示词：原有系统提示词 + 校验提示词 */
export const buildValidationSystemPrompt = (systemPrompt: string, prompt: string) =>
  `${systemPrompt.trim()}\n\n${fallbackPrompt(prompt)}`

/** 修改回答使用的系统提示词：原有系统提示词 + 修改提示词 */
export const buildRevisionSystemPrompt = (systemPrompt: string) =>
  `${systemPrompt.trim()}\n\n${DEFAULT_REVISION_PROMPT}`

/**
 * 校验包：第一条 user 消息把之前已通过的对话（可选）、问题、另一个模型的回答和校验要求放在一起；
 * 后续轮次只给新的回答，问题与历史已在第一条消息里。
 */
export const buildValidationRequest = (
  question: string,
  answer: string,
  first: boolean,
  historyText = ''
) =>
  first
    ? `${historyText.trim() ? `Earlier conversation (already checked and passed; context only):\n${historyText.trim()}\n\n` : ''}Current question:\n${question}\n\nAnother model's answer:\n${answer}\n\nCheck only the answer to the current question. The earlier conversation has already been checked and passed; use it only as context. List concrete problems and how to fix them, then end with VERDICT: PASS or VERDICT: FAIL on its own line.`
    : `New answer:\n${answer}\n\nCheck only this new answer to the current question. List concrete problems and how to fix them, then end with VERDICT: PASS or VERDICT: FAIL on its own line.`

/**
 * 修改回答的指令：让作答模型辩证地接受校验意见后重写完整回答。
 * 校验模型也会出错，指令要求先逐条判断意见是否成立，只修改真正有问题的地方。
 * 具体修改规则追加在系统提示词中，见 DEFAULT_REVISION_PROMPT。
 */
export const buildRevisionInstruction = (feedback: string) =>
  `The answer above was not approved in review. Reason:\n${feedback.trim() || 'The answer was rejected without details. Re-check it carefully against the question and the standards in your system prompt, then revise any real problems.'}\n\nRevise the answer above according to the revision rules in your system prompt. Output only the revised answer.`

export type ValidationVerdict = {
  passed: boolean
  /** 结论之前的评审意见；没有给出结论时是整段回复 */
  feedback: string
}

/** 校验结论：支持英文 VERDICT 与中文「校验结论：通过 / 不通过」 */
const VERDICT_PATTERN =
  /(?:VERDICT|校验结论|校验结果|结论)\s*[:：]\s*(PASS|FAIL|不通过|通过|不一致|一致)/gi

const PASS_TOKENS = new Set(['PASS', '通过', '一致'])

/**
 * 解析校验模型的回复：取最后一个结论标记，之前的文字作为修改意见。
 * 没有结论标记时按未通过处理，避免把未完成的回复当作一致结果。
 */
export const parseValidationVerdict = (text: string): ValidationVerdict => {
  let passed: boolean | null = null
  let end = text.length
  for (const match of text.matchAll(VERDICT_PATTERN)) {
    passed = PASS_TOKENS.has(match[1].toUpperCase())
    end = match.index ?? end
  }
  return passed === null
    ? { passed: false, feedback: text.trim() }
    : { passed, feedback: text.slice(0, end).trim() }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(Math.round(value), min), max)

/**
 * 读取本机保存的校验模式：丢弃无法识别的条目，模型只保留已接入的，轮数夹到范围内。
 * 名称缺失时按序号补默认名称；重复的 ID 只保留第一个。
 */
export const normalizeValidationModes = (value: unknown): ValidationMode[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const modes: ValidationMode[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) {
      continue
    }
    const id = item.id.trim()
    if (ids.has(id)) {
      continue
    }
    const models = Array.isArray(item.models)
      ? (item.models.filter(isChatModel) as ChatModel[]).slice(0, VALIDATION_MODE_LIMITS.models.max)
      : []
    if (models.length < VALIDATION_MODE_LIMITS.models.min) {
      continue
    }
    const rounds = typeof item.maxRounds === 'number' ? item.maxRounds : DEFAULT_VALIDATION_ROUNDS
    /** 每个模型各自的推理程度：旧数据没有该字段时全部用默认 max */
    const efforts = Array.isArray(item.reasoningEfforts) ? item.reasoningEfforts : []
    modes.push({
      id,
      name:
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : `校验模式 ${modes.length + 1}`,
      models,
      reasoningEfforts: models.map((_, index) =>
        normalizeValidationReasoningEffort(efforts[index])
      ),
      maxRounds: clampNumber(
        Number.isFinite(rounds) ? rounds : DEFAULT_VALIDATION_ROUNDS,
        VALIDATION_MODE_LIMITS.maxRounds.min,
        VALIDATION_MODE_LIMITS.maxRounds.max
      ),
    })
    ids.add(id)
  }
  return modes
}

/** 按 ID 查找校验模式；只有两个及以上模型时才有校验模型 */
export const findValidationMode = (
  modes: readonly ValidationMode[],
  modeId: string | null | undefined
): ValidationMode | undefined => {
  if (!modeId) {
    return undefined
  }
  const mode = modes.find((item) => item.id === modeId)
  return mode && mode.models.length >= 2 ? mode : undefined
}
