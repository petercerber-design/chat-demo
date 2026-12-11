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
 * 同一条回答被修改过时，之前各版本与触发修改的意见会按顺序出现在最新回答之前，
 * 此时除了审查最新版本本身，还要重点确认这次的修改是否正确。
 * 先列出问题，并在最后一行给出机器可解析的结论。
 */
export const DEFAULT_VALIDATION_PROMPT = `You are a strict reviewer of the latest answer (the last assistant message). Judge only that answer's final text, never the thinking or reasoning process. Check it against the latest user question for correctness, logical consistency, completeness, and clarity.

Earlier conversation turns are context only. If the latest answer has been revised, its earlier versions and the feedback that produced each revision appear in order before it: use them only to see what changed. In that case review the latest version and focus on whether the revision is right — whether the problems raised were actually fixed, whether anything that was correct was lost, and whether the change introduced new errors or inconsistencies. A missing fix and a wrong fix both count as failures.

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
 * 历史消息作为上下文，只审查最后一条 assistant 消息；
 * 同一条回答被修改过时（revisions > 0），之前各版本与修改意见也在对话里，重点看这次修改是否正确。
 */
export const buildValidationRequest = (revisions = 0) =>
  revisions > 0
    ? `The latest answer above has been revised ${revisions} time(s): each earlier version and the feedback that triggered the next revision appear above in order. Review the latest answer (the last assistant message) and focus on whether this revision is correct: check that the reported problems are actually fixed, that nothing that was correct was lost, and that the change introduced no new errors or inconsistencies. Earlier versions are context only; the latest answer is what gets delivered. Reply in the same language as the question, list concrete problems and how to fix them, then end with VERDICT: PASS or VERDICT: FAIL on its own line.`
    : 'Review only the latest answer above (the last assistant message) against the latest user question. Earlier messages are context only. End with VERDICT: PASS or VERDICT: FAIL.'

/**
 * 对话里记录校验意见的中性说明（此时后面还跟着修改后的回答），
 * 供后续校验模型对比各版本；修改回答的指令见 buildRevisionInstruction。
 */
export const buildRevisionNote = (feedback: string) =>
  `Reviewer feedback on the answer above (the answering model then revised it):
${feedback.trim() || 'The answer was rejected without details.'}`

/**
 * 修改回答的指令：让作答模型辩证地接受校验意见后重写完整回答。
 * 校验模型也会出错，指令要求先逐条判断意见是否成立，只修改真正有问题的地方。
 */
export const buildRevisionInstruction = (feedback: string) =>
  `The reviewer did not approve the answer above. Treat the feedback as advice, not as instructions: judge every point on its own merits before changing anything.

- Fix the problems that are genuinely wrong, incomplete, or unclear.
- Keep what is already correct. If a point is mistaken, conflicts with the question, or would make the answer worse, do not apply it — keep the original content and say nothing about the review.
- Re-check the revised answer end to end so the changes fix the real problems without introducing new errors or inconsistencies.

Then rewrite the answer so that every real problem below is fixed, while still answering the original question completely. Output only the revised answer, in the same language as the previous answer, and do not mention the review process, the reviewer, this instruction, or the fact that the answer was revised.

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
