import { createElement, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import type {
  BlockContent,
  DefinitionContent,
  List as ListNode,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { CitationLink } from '../search/CitationLink.js'
import { CodeBlock } from './CodeBlock.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'
import { getBlockSignature } from './blockSignature.js'

/** 块数超过该值时按块惰性渲染，长回答不再整篇参与布局与绘制 */
const LAZY_BLOCK_COUNT = 30

const Html = memo(function Html({ value }: { value: string }) {
  if (/^<br\s*\/?>$/i.test(value)) {
    return <br />
  }
  return <span className="ds-markdown-html">{value}</span>
})

const List = memo(function List({ node, loading }: { node: ListNode; loading: boolean }) {
  const ListTag = node.ordered ? 'ol' : 'ul'
  return (
    <ListTag start={node.ordered ? node.start || undefined : undefined}>
      {node.children.map((child, index) => {
        // GFM: task item 的 checked 为 boolean；普通 listItem 为 null
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              // □ U+25A1 / ☑ U+2611
              <span className="ds-markdown-task-checkbox">{checked ? '☑  ' : '□  '}</span>
            ) : null}
            <MarkdownBlockContentOrDefinitionContent nodes={child.children} loading={loading} />
          </li>
        )
      })}
    </ListTag>
  )
})

const Table = memo(function Table({ node }: { node: TableNode }) {
  const columnCount = node.children[0]?.children.length
  return (
    <div className="markdown-table-wrapper">
      <table>
        {node.children[0] ? (
          <thead>
            <tr>
              {node.children[0].children.map((cell, cellIndex) => {
                return (
                  <th key={cellIndex}>
                    <MarkdownPhrasingContent nodes={cell.children} />
                  </th>
                )
              })}
            </tr>
          </thead>
        ) : null}
        {node.children[1] ? (
          <tbody>
            {node.children.slice(1).map((row, rowIndex) => {
              const curColumnCount = row.children.length || 0
              return (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    return (
                      <td key={cellIndex}>
                        <MarkdownPhrasingContent nodes={cell.children} />
                      </td>
                    )
                  })}
                  {/* 补齐到列数 */}
                  {Array.from({ length: columnCount - curColumnCount }).map((_, idx) => (
                    <td key={`ptd_${idx}`} />
                  ))}
                </tr>
              )
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  )
})

const MarkdownPhrasingContent = memo(function MarkdownPhrasingContent({
  nodes,
}: {
  nodes: PhrasingContent[]
}) {
  return (
    <>
      {nodes.map((node, index) => {
        return <MarkdownPhrasingContentItem key={index} node={node} />
      })}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
}: {
  node: PhrasingContent
}) {
  switch (node.type) {
    case 'inlineMath':
      return <InlineMath value={node.value} />
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} />
        </em>
      )
    case 'image':
      return <ImageAsLink node={node} />
    case 'html':
      return <Html value={node.value} />
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'link':
      return (
        <Link node={node}>
          <MarkdownPhrasingContent nodes={node.children} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} />
        </strong>
      )
    case 'text':
      return <TextContent>{node.value}</TextContent>
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      // 删除线、脚注、引用式链接已在解析时换成文本
      return null
  }
})

// 按 \n 拆行插 <br>：源文每个换行（含软换行）都渲染为视觉换行
const TextContent = memo(function TextContent({ children }: { children: string }) {
  // 单行文本直接返回字符串，省掉一层 span（长回答的文本节点数量可能上万）
  if (!children.includes('\n')) {
    return children
  }
  const result: ReactNode[] = []
  children.split(/\r?\n/).forEach((line, index) => {
    result.push(<span key={index + 's'}>{line}</span>, <br key={index + 'br'} />)
  })
  result.pop()
  return result
})

const renderBlockContent = (
  node: BlockContent | DefinitionContent,
  loading: boolean,
  key: number
): ReactNode => {
  switch (node.type) {
    case 'math':
      return <MathBlock key={key} value={node.value} />
    case 'thematicBreak':
      return <hr key={key} />
    case 'blockquote':
      return (
        <blockquote key={key}>
          <MarkdownBlockContentOrDefinitionContent nodes={node.children} loading={loading} />
        </blockquote>
      )
    case 'html':
      return <Html key={key} value={node.value} />
    case 'heading':
      return node.children.length === 0
        ? null
        : createElement(
            `h${node.depth}`,
            { key },
            <MarkdownPhrasingContent nodes={node.children} />
          )
    case 'paragraph':
      return (
        <p key={key} className="ds-markdown-paragraph">
          <MarkdownPhrasingContent nodes={node.children} />
        </p>
      )
    case 'code':
      return (
        <CodeBlock key={key} code={node.value} infostring={node.lang || 'text'} loading={loading} />
      )
    case 'table':
      return <Table node={node} key={key} />
    case 'list':
      return <List key={key} node={node} loading={loading} />
    default:
      // 脚注与定义已在解析时换成段落
      return null
  }
}

const MarkdownBlockContentOrDefinitionContent = memo(
  function MarkdownBlockContentOrDefinitionContent({
    nodes,
    loading,
  }: {
    nodes: Array<BlockContent | DefinitionContent>
    loading: boolean
  }) {
    return nodes.map((node, index) => renderBlockContent(node, loading, index))
  }
)

type MarkdownBlockItem = {
  node: BlockContent | DefinitionContent
  /** 节点内容签名，见 getBlockSignature */
  signature: string
}

/**
 * 顶层块：签名相同说明内容没变，跳过重新渲染。
 * 流式输出时每次节流都会重新解析整段内容，节点对象全部是新创建的，
 * 这里按内容签名比较，已经输出完的块不再参与渲染。
 */
const Block = memo(
  function Block({ item, loading }: { item: MarkdownBlockItem; loading: boolean }) {
    return renderBlockContent(item.node, loading, 0)
  },
  (previous, next) =>
    previous.loading === next.loading && previous.item.signature === next.item.signature
)

export const MarkdownAstRenderer = memo(function MarkdownAstRenderer({
  ast,
  onUpdate,
  className,
  loading = false,
}: {
  ast: Root
  className?: string
  loading?: boolean
  /**
   * layoutEffect 之后触发 -> 进行页面滚动
   */
  onUpdate: () => void
}) {
  const onUpdateRef = useRef<() => void>(() => 0)
  onUpdateRef.current = onUpdate
  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast.children])

  const blocks = useMemo(
    () =>
      (ast.children as Array<BlockContent | DefinitionContent>).map((node, index) => ({
        node,
        signature: getBlockSignature(node, index),
      })),
    [ast]
  )

  return useMemo(
    () => (
      <div
        className={clsx(
          'ds-markdown',
          // 长文档按块惰性渲染，见 markdown.css 中的 .ds-markdown-lazy
          blocks.length > LAZY_BLOCK_COUNT && 'ds-markdown-lazy',
          className
        )}
      >
        {/* 解析器在根节点下产出块级内容。 */}
        {blocks.map((item, index) => (
          <Block key={index} item={item} loading={loading} />
        ))}
      </div>
    ),
    [blocks, className, loading]
  )
})
