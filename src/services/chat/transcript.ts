import { translate } from '../../i18n/index.js'
import { getVisibleMessages } from './branches.js'
import { describeReply } from './describe.js'
import { getReplyAnswerText } from './reply.js'
import type { AssistantMessage, Session, UserMessage } from './types.js'
import { buildReplyView } from './view.js'

/**
 * 会话正文：只保留当前分支上的用户提问与助手最终回答，
 * 不含思考、搜索 / 工具过程与校验模式的校验过程（校验模式只取最终回答正文）。
 */

/** 提问正文与附件文件名（附件只保留名称，不展开解析文本） */
const getUserText = ({ content, files }: UserMessage): string =>
  [content.trim(), ...files.map((file) => `[${file.name}]`)]
    .filter((text) => text !== '')
    .join('\n\n')

/**
 * 助手回答的正文：与界面最终展示的回答一致。
 * 校验模式只取写回回复的最终回答（blocks），validationTurns 中的评审意见不进入正文。
 */
const getAssistantText = (reply: AssistantMessage): string => {
  const refused = reply.stopReason === 'refusal'
  const answer = refused ? null : buildReplyView(reply, false).answer?.text
  const notice = describeReply(reply)
  const template = notice?.presentation === 'response' ? notice.text.trim() : ''
  return answer?.trim() || template || (refused ? '' : getReplyAnswerText(reply.blocks).trim())
}

/** 当前会话的对话正文：按「角色 + 正文」分段，没有内容的轮次跳过 */
export const getSessionTranscript = (session: Session): string => {
  const turns: string[] = []
  for (const message of getVisibleMessages(session)) {
    const text = message.role === 'user' ? getUserText(message) : getAssistantText(message)
    if (!text) {
      continue
    }
    const label = translate(
      message.role === 'user' ? 'sessionTranscriptUser' : 'sessionTranscriptAssistant'
    )
    turns.push(`**${label}**\n\n${text}`)
  }
  return turns.join('\n\n')
}

/** 文件名去掉系统不允许的字符并限制长度 */
const sanitizeFileName = (title: string) =>
  title
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
    .trim()

export type ContextExport = {
  /** 下载文件名 */
  name: string
  /** Markdown 文件内容，可直接作为其他大模型的上下文 */
  blob: Blob
}

/** 把当前上下文导出为 Markdown 文件：会话标题 + 对话正文；没有正文时返回 null */
export const buildContextExport = (session: Session): ContextExport | null => {
  const transcript = getSessionTranscript(session)
  if (!transcript) {
    return null
  }
  const title = session.title.trim() || translate('untitledChat')
  const name = `${sanitizeFileName(title) || 'context'}.md`
  return {
    name,
    blob: new Blob([`# ${title}\n\n${transcript}\n`], { type: 'text/markdown;charset=utf-8' }),
  }
}
