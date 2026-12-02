import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { StageKey, StageMaterial } from '../types'
import { Badge, Modal, errorText, formatTime, useToast } from './ui'

/**
 * 阶段材料：软件工程每个阶段都有"输入"，这里就是输入的载体。
 * 上传的时序图/需求草稿会进入下一轮生成上下文，智能体据此补齐其余产物。
 */

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'text', 'rst', 'puml', 'plantuml', 'mmd', 'mermaid', 'drawio',
  'json', 'yaml', 'yml', 'csv', 'sql', 'xml', 'html', 'htm',
  'ts', 'tsx', 'js', 'jsx', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'css', 'sh',
  'ini', 'toml',
])

const KIND_LABELS: Record<string, string> = {
  diagram: '图表',
  image: '图片',
  document: '文档',
  code: '代码',
  data: '数据',
}

const KIND_ICONS: Record<string, string> = {
  diagram: '🔀',
  image: '🖼️',
  document: '📄',
  code: '⌨️',
  data: '🗄️',
}

/** 单文件上限与后端保持一致（4MB） */
const SIZE_LIMIT = 4 * 1024 * 1024

function extOf(filename: string): string {
  const index = filename.lastIndexOf('.')
  return index >= 0 ? filename.slice(index + 1).toLowerCase() : ''
}

function isTextFile(file: File): boolean {
  return file.type.startsWith('text/') || TEXT_EXTENSIONS.has(extOf(file.name))
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function MaterialPreview({ material, onClose }: { material: StageMaterial; onClose: () => void }) {
  const isImage = material.kind === 'image'
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    if (isImage) return
    let alive = true
    api
      .getMaterial(material.id)
      .then((detail) => {
        if (alive) setText(detail.text || '（该材料没有可提取的文本）')
      })
      .catch((e) => {
        if (alive) setError(e)
      })
    return () => {
      alive = false
    }
  }, [material.id, isImage])

  return (
    <Modal title={material.filename} onClose={onClose}>
      {isImage ? (
        <img
          src={api.materialContentUrl(material.id)}
          alt={material.filename}
          style={{ maxWidth: '100%', borderRadius: 8, background: 'var(--surface-2)' }}
        />
      ) : error ? (
        <div className="notice-box warn">{errorText(error)}</div>
      ) : (
        <pre className="material-preview">{text ?? '加载中…'}</pre>
      )}
      <div className="material-meta" style={{ marginTop: 10 }}>
        {KIND_LABELS[material.kind] ?? material.kind} · {formatBytes(material.size)} ·{' '}
        {formatTime(material.createdAt)}
      </div>
    </Modal>
  )
}

export default function MaterialPanel({
  projectId,
  stageKey,
  materials,
  onChanged,
}: {
  projectId: string
  stageKey: StageKey
  materials: StageMaterial[]
  onChanged: () => void
}) {
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState<StageMaterial | null>(null)
  const [open, setOpen] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)
  const toast = useToast()

  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files)
    if (list.length === 0) return
    setUploading(true)
    let uploaded = 0
    const failed: string[] = []
    try {
      for (const file of list) {
        if (file.size > SIZE_LIMIT) {
          failed.push(`${file.name}（超过 4MB）`)
          continue
        }
        try {
          const body = isTextFile(file)
            ? { filename: file.name, mimeType: file.type || 'text/plain', text: await file.text() }
            : {
                filename: file.name,
                mimeType: file.type || 'application/octet-stream',
                contentBase64: toBase64(await file.arrayBuffer()),
              }
          await api.uploadMaterial(projectId, stageKey, body)
          uploaded += 1
        } catch (e) {
          // 单个文件失败不能中断整批：多选上传时用户最需要知道"哪些没成功"
          failed.push(`${file.name}（${errorText(e)}）`)
        }
      }
      if (uploaded > 0) {
        toast(`已上传 ${uploaded} 份材料，运行本阶段时会作为依据`)
        onChanged()
      }
      if (failed.length > 0) {
        toast(`${failed.length} 份未上传：${failed.join('；')}`, true)
      }
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const remove = async (material: StageMaterial) => {
    if (!window.confirm(`删除材料「${material.filename}」？`)) return
    try {
      await api.deleteMaterial(material.id)
      toast('材料已删除')
      onChanged()
    } catch (e) {
      toast(errorText(e), true)
    }
  }

  return (
    <div className="panel material-panel">
      <div className="panel-head">
        <h3 className="section-title" style={{ margin: 0 }}>
          阶段材料（{materials.length}）
          {materials.length > 0 && <Badge color="cyan">会进入生成上下文</Badge>}
        </h3>
        <button className="btn sm ghost" onClick={() => setOpen(!open)}>
          {open ? '收起' : '展开'}
        </button>
      </div>

      {open && (
        <>
          <div
            className={`dropzone ${dragging ? 'dragging' : ''} ${uploading ? 'busy' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              void upload(e.dataTransfer.files)
            }}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click()
            }}
          >
            <input
              ref={inputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) void upload(e.target.files)
              }}
            />
            <div className="dropzone-icon">{uploading ? '⏳' : '📎'}</div>
            <div className="dropzone-title">
              {uploading ? '上传中…' : '拖拽文件到这里，或点击选择'}
            </div>
            <div className="dropzone-hint">
              时序图（.mmd / .puml / 图片）、需求草稿、接口文档、建表脚本、样例代码，单个不超过 4MB
            </div>
          </div>

          {materials.length > 0 && (
            <div className="material-list">
              {materials.map((material) => (
                <div key={material.id} className="material-row">
                  <span className="material-icon">{KIND_ICONS[material.kind] ?? '📎'}</span>
                  <div className="material-main">
                    <div className="material-name">
                      <span>{material.filename}</span>
                      <Badge color="grey">{KIND_LABELS[material.kind] ?? material.kind}</Badge>
                      {!material.hasText && <Badge color="orange">无文本</Badge>}
                    </div>
                    <div className="material-meta">
                      {formatBytes(material.size)} · {formatTime(material.createdAt)}
                      {material.excerpt ? ` · ${material.excerpt}` : ''}
                    </div>
                  </div>
                  <div className="material-actions">
                    <button className="btn sm ghost" onClick={() => setPreview(material)}>
                      预览
                    </button>
                    <a
                      className="btn sm ghost"
                      href={api.materialContentUrl(material.id)}
                      download={material.filename}
                    >
                      下载
                    </a>
                    <button className="btn sm danger" onClick={() => void remove(material)}>
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {materials.length > 0 && (
            <div className="notice-box" style={{ marginBottom: 0 }}>
              运行本阶段时，以上材料的文本内容会作为输入依据；材料没覆盖的部分由智能体补齐，并在产物中标注需人工确认。
            </div>
          )}
        </>
      )}

      {preview && <MaterialPreview material={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}
