import type { Nodes } from 'mdast'

/**
 * 顶层块的渲染签名：只由节点内容算出。
 * 流式输出时每次节流都会重新解析出全新的节点对象，内容未变的块签名保持一致，
 * 块级 memo 据此跳过重新渲染，避免整篇内容随每个增量重渲染。
 */

/** 节点上参与渲染的标量字段 */
const SCALAR_KEYS = [
  'value',
  'url',
  'title',
  'lang',
  'meta',
  'identifier',
  'checked',
  'depth',
  'ordered',
  'start',
] as const

const mixString = (hash: number, text: string) => {
  let next = hash
  for (let index = 0; index < text.length; index += 1) {
    next = Math.imul(next, 33) ^ text.charCodeAt(index)
  }
  return next
}

const hashNode = (node: Nodes, hash: number): number => {
  let next = mixString(hash, node.type)
  const record = node as unknown as Record<string, unknown>
  for (const key of SCALAR_KEYS) {
    const value = record[key]
    if (typeof value === 'string') {
      next = mixString(next, value)
    } else if (typeof value === 'number') {
      next = mixString(next, String(value))
    } else if (typeof value === 'boolean') {
      next = Math.imul(next, 33) ^ (value ? 1 : 2)
    }
  }
  // 引用角标节点内嵌来源对象，来源元数据变化时也要重新渲染
  const source = record.source as { index?: unknown; url?: unknown; title?: unknown } | undefined
  if (source) {
    next = mixString(next, `${source.index ?? ''}${source.url ?? ''}${source.title ?? ''}`)
  }
  const children = record.children
  if (Array.isArray(children)) {
    for (const child of children) {
      next = hashNode(child as Nodes, next)
    }
  }
  return next
}

/** 块签名：索引（React key）+ 节点类型 + 内容哈希 */
export const getBlockSignature = (node: Nodes, index: number) =>
  `${index}-${node.type}-${(hashNode(node, 5381) >>> 0).toString(36)}`
