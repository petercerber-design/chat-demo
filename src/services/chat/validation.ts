import type { ChatModel } from '../api/types.js'
import { isChatModel } from './models.js'

/**
 * 校验模式：校验模型列表的第一个模型负责作答，其余模型依次校验。
 * 提问与作答使用系统提示词；校验模型在系统提示词后追加校验提示词，只看最终回答正文（不含思考过程）。
 */
export type ValidationMode = {
  id: string
  /** 输入框模型菜单中显示的名称 */
  name: string
  /** 第一个模型作答，其余模型按顺序校验（至少两个模型） */
  models: ChatModel[]
  /** 校验提示词：追加在系统提示词之后 */
  prompt: string
  /** 最大校验轮数：一轮包含全部校验模型的依次校验 */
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

/**
 * 默认校验提示词：追加在系统提示词之后。
 * 多轮对话时只审查最后一条 assistant 消息（最新回答），历史消息仅作上下文；
 * 先列出问题，并在最后一行给出机器可解析的结论。
 */
export const DEFAULT_VALIDATION_PROMPT = `You are a strict reviewer of the latest answer (the last assistant message). Judge only that answer's final text, never the thinking or reasoning process, and treat earlier messages as context only. Check the latest answer against the latest user question for correctness, logical consistency, completeness, and clarity.

Reply in the same language as the question. Briefly list the concrete problems and how to fix them. Then end with exactly one of these lines, on its own line:

VERDICT: PASS
VERDICT: FAIL

Use VERDICT: PASS only when the answer is correct, complete, and can be delivered as it is.`

const fallbackPrompt = (prompt: string) => prompt.trim() || DEFAULT_VALIDATION_PROMPT

/** 校验请求使用的系统提示词：原有系统提示词 + 校验提示词 */
export const buildValidationSystemPrompt = (systemPrompt: string, prompt: string) =>
  `${systemPrompt.trim()}\n\n${fallbackPrompt(prompt)}`

/**
 * 校验请求的最后一条用户消息：提问与回答已在对话中，只需指定审查目标与结论格式。
 * 历史消息作为上下文，只审查最后一条 assistant 消息。
 */
export const buildValidationRequest = () =>
  'Review only the latest answer above (the last assistant message) against the latest user question. Earlier messages are context only. End with VERDICT: PASS or VERDICT: FAIL.'

/** 修改回答的指令：让作答模型按校验意见重写完整回答 */
export const buildRevisionInstruction = (feedback: string) =>
  `The reviewer did not approve the answer above. Rewrite the answer so that every problem below is fixed, while still answering the original question completely. Output only the revised answer, in the same language as the previous answer, and do not mention the review process, the reviewer, or this instruction.

Reviewer feedback:
${feedback.trim() || 'The answer was rejected without details. Rework it carefully.'}`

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
    modes.push({
      id,
      name:
        typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : `校验模式 ${modes.length + 1}`,
      models,
      prompt: typeof item.prompt === 'string' ? item.prompt : DEFAULT_VALIDATION_PROMPT,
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
