import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { findAndReplace } from 'mdast-util-find-and-replace'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'

/** 正文里的 [citation:N]，已换成对应来源 */
export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
  }
}

const text = (value: string): Text => ({ type: 'text', value })

/** Markdown 嵌套深度上限：超过后按原文显示，避免渲染递归爆栈 */
const MAX_NESTING_DEPTH = 100

/**
 * 解析正文，并把渲染器不单独处理的节点提前换掉，渲染时无需再读原文：
 * - 传入 sources 时，[citation:N] 换成角标节点，找不到来源的直接去掉
 * - disableLink 时链接只保留文字
 * - 删除线保留原样的 ~ 定界符，脚注、引用式链接与定义显示原文
 *
 * 解析失败时退回整段纯文本：超长或嵌套极深的输入可能让解析器抛错，
 * 不能让一次解析异常把整个页面渲染带崩。
 */
export function toMdAst(
  input: string,
  options: { sources: Source[] | undefined; disableLink: boolean }
): Root {
  try {
    return parse(input, options)
  } catch {
    return { type: 'root', children: [{ type: 'paragraph', children: [text(input)] }] }
  }
}

const parse = (
  input: string,
  { sources, disableLink }: { sources: Source[] | undefined; disableLink: boolean }
): Root => {
  const ast = fromMarkdown(input, {
    extensions: [
      // codeIndented 语法导致有前导空格的列表无法正常渲染
      { ...gfm(), disable: { null: ['codeIndented'] } },
      math({ singleDollarTextMath: true }),
    ],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  if (sources) {
    const sourcesByIndex = new Map(sources.map((source) => [source.index, source]))
    findAndReplace(
      ast,
      [
        /\[citation:(\d+)\]/g,
        (_: string, index: string): CitationNode | '' => {
          const source = sourcesByIndex.get(Number(index))
          return source ? { type: 'citation', source } : ''
        },
      ],
      { ignore: ['linkReference'] }
    )
  }
  const raw = (node: Nodes) => {
    const position = node.position
    // 没有位置信息时不能回退到整篇原文，否则超深节点会把全文塞进一个文本节点
    return position ? input.slice(position.start.offset, position.end.offset) : ''
  }
  // 先处理子节点，再按需把当前节点换成若干节点
  const simplify = (node: Nodes, depth: number): Nodes[] => {
    // 嵌套过深时直接保留原文：渲染同样按层递归，深度过大可能爆栈
    if (depth > MAX_NESTING_DEPTH) {
      return [text(raw(node))]
    }
    if ('children' in node) {
      ;(node as Parent).children = node.children.flatMap((child) =>
        simplify(child, depth + 1)
      ) as RootContent[]
    }
    switch (node.type) {
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete': {
        // 解析器保证首尾定界符等长
        const delimiter = raw(node).match(/^~+/)?.[0] ?? ''
        return [text(delimiter), ...node.children, text(delimiter)]
      }
      case 'footnoteReference':
      case 'imageReference':
      case 'linkReference':
        return [text(raw(node))]
      case 'footnoteDefinition':
      case 'definition':
        return [{ type: 'paragraph', children: [text(raw(node))] }]
      default:
        return [node]
    }
  }
  simplify(ast, 0)
  return ast
}
