import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Block, DiagramDraft } from '../types'

/* ---------- 图表（进入视口才加载 mermaid，失败降级源码） ---------- */

function DiagramBlock({ diagram }: { diagram: DiagramDraft }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)

  // mermaid 及其布局引擎体积很大：不在视口内就不加载
  useEffect(() => {
    const el = ref.current
    if (!el || visible) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    if (diagram.type !== 'mermaid') {
      setFailed(true)
      return
    }
    let cancelled = false
    const el = ref.current
    import('mermaid')
      .then((mod) => {
        const mermaid = mod.default
        mermaid.initialize({ startOnLoad: false, securityLevel: 'loose', theme: 'default' })
        return mermaid.render(`mmd-${diagram.key}-${Math.random().toString(36).slice(2)}`, diagram.source)
      })
      .then(({ svg }) => {
        if (!cancelled && el) el.innerHTML = svg
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [diagram, visible])

  return (
    <div className="mermaid-box">
      <div className="mermaid-title">
        图表 · {diagram.title}（{diagram.type}）
        {diagram.sourceRefs.length > 0 && (
          <span style={{ fontWeight: 400, color: 'var(--text-3)' }}> · 依据 {diagram.sourceRefs.join('、')}</span>
        )}
      </div>
      {failed ? (
        <CodeBlock language={diagram.type} source={diagram.source} />
      ) : (
        <div ref={ref} style={{ minHeight: 40 }}>
          {!visible && <div className="diagram-placeholder">滚动到此处加载图表…</div>}
        </div>
      )}
    </div>
  )
}

/* ---------- 最小行内渲染：**粗体** 与 `code` ---------- */

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  let key = 0
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>)
    } else {
      parts.push(<code key={key++} className="inline">{token.slice(1, -1)}</code>)
    }
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/* ---------- 代码块（含复制） ---------- */

export function CodeBlock({ language, source, head }: {
  language: string
  source: string
  head?: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板不可用时静默
    }
  }
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{head ?? language}</span>
        <button className="copy-btn" onClick={() => void copy()}>{copied ? '已复制' : '复制'}</button>
      </div>
      <pre>{source}</pre>
    </div>
  )
}

/* ---------- 文件卡片 ---------- */

function FileCard({ block }: { block: Extract<Block, { type: 'file' }> }) {
  const [open, setOpen] = useState(true)
  const lineCount = block.content.split('\n').length
  return (
    <div className="file-card">
      <div className="file-head">
        <span className="file-path">{block.path}</span>
        <span className="badge grey">{block.language}</span>
        <span className="badge grey">{lineCount} 行</span>
        <button className="btn sm ghost" onClick={() => setOpen(!open)}>{open ? '折叠' : '展开'}</button>
      </div>
      {open && <CodeBlock language={block.language} source={block.content} />}
    </div>
  )
}

/* ---------- 单块分发 ---------- */

function SingleBlock({ block, diagrams }: { block: Block; diagrams: DiagramDraft[] }) {
  switch (block.type) {
    case 'heading': {
      if (block.level === 1) return <h1>{block.text}</h1>
      if (block.level === 3) return <h3>{renderInline(block.text)}</h3>
      return <h2>{renderInline(block.text)}</h2>
    }
    case 'paragraph':
      return <p>{renderInline(block.text)}</p>
    case 'list':
      return (
        <ul>
          {block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>)}
        </ul>
      )
    case 'table':
      return (
        <div className="table-scroll">
          <table className="block-table">
            <thead>
              <tr>{block.headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td key={j}>{renderInline(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'diagram': {
      const diagram = diagrams.find((d) => d.key === block.diagramKey)
      if (!diagram) {
        return <div className="error-box">图表 {block.diagramKey} 未找到（产物数据不完整）</div>
      }
      return <DiagramBlock diagram={diagram} />
    }
    case 'requirement':
      return (
        <div className={`req-card ${block.priority.toLowerCase()}`}>
          <span className="req-id">{block.reqId}</span>
          <span className={`badge ${block.priority === 'P0' ? 'red' : block.priority === 'P1' ? 'orange' : 'grey'}`}>
            {block.priority}
          </span>
          <span style={{ flex: 1 }}>{renderInline(block.text)}</span>
        </div>
      )
    case 'testcase':
      return (
        <div className="tc-card">
          <div className="tc-head">
            <span className="tc-id">{block.caseId}</span>
            <strong>{block.title}</strong>
          </div>
          <ol>
            {block.steps.map((step, i) => <li key={i}>{step}</li>)}
          </ol>
          <div className="tc-expected">预期：{block.expected}</div>
        </div>
      )
    case 'code':
      return <CodeBlock language={block.language} source={block.source} />
    case 'file':
      return <FileCard block={block} />
    default:
      return <div className="error-box">未知块类型：{(block as { type: string }).type}</div>
  }
}

/* ---------- 整篇渲染 ---------- */

export default function BlockRenderer({ blocks, diagrams }: {
  blocks: Block[]
  diagrams: DiagramDraft[]
}) {
  return (
    <div className="block-renderer">
      {blocks.map((block) => (
        <SingleBlock key={block.id} block={block} diagrams={diagrams} />
      ))}
    </div>
  )
}
