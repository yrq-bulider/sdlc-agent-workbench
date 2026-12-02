import { useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import { api } from './api'
import type { Health } from './types'
import { ToastProvider } from './components/ui'
import ProjectListPage from './pages/ProjectListPage'
import NewProjectPage from './pages/NewProjectPage'
import WorkbenchPage from './pages/WorkbenchPage'

/* ---------- 深浅双主题：auto 跟随系统，手动选择记在本地 ---------- */

type ThemeMode = 'auto' | 'light' | 'dark'

const THEME_ORDER: ThemeMode[] = ['auto', 'light', 'dark']

const THEME_META: Record<ThemeMode, { icon: string; label: string }> = {
  auto: { icon: '🌗', label: '跟随系统' },
  light: { icon: '☀️', label: '浅色' },
  dark: { icon: '🌙', label: '深色' },
}

function readTheme(): ThemeMode {
  // 分享链接可带 ?theme=dark 直接指定主题
  const fromUrl = new URLSearchParams(window.location.search).get('theme')
  if (fromUrl === 'light' || fromUrl === 'dark' || fromUrl === 'auto') return fromUrl
  const stored = localStorage.getItem('sdlc-theme')
  return stored === 'light' || stored === 'dark' || stored === 'auto' ? stored : 'auto'
}

function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readTheme)

  useEffect(() => {
    const root = document.documentElement
    if (mode === 'auto') root.removeAttribute('data-theme')
    else root.dataset.theme = mode
    localStorage.setItem('sdlc-theme', mode)
  }, [mode])

  return {
    mode,
    cycle: () => setMode(THEME_ORDER[(THEME_ORDER.indexOf(mode) + 1) % THEME_ORDER.length]),
  }
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null)
  const [backendDown, setBackendDown] = useState(false)
  const theme = useTheme()

  useEffect(() => {
    api.health()
      .then(setHealth)
      .catch(() => setBackendDown(true))
  }, [])

  return (
    <ToastProvider>
      <div className="app-shell">
        <header className="topbar">
          <Link to="/" className="topbar-brand">
            <span className="logo">SE</span>
            SDLC 智能体工作台
            <span className="brand-sub">上传材料 · 智能体补齐 · 产出代码</span>
          </Link>
          <nav className="topbar-nav">
            <NavLink to="/" end>项目</NavLink>
            <NavLink to="/projects/new">新建项目</NavLink>
          </nav>
          <button
            className="theme-toggle"
            onClick={theme.cycle}
            title={`当前：${THEME_META[theme.mode].label}（点击切换）`}
          >
            <span className="ico">{THEME_META[theme.mode].icon}</span>
            <span className="label">{THEME_META[theme.mode].label}</span>
          </button>
          <div className="topbar-status">
            <span className={backendDown ? 'dot off' : 'dot'} />
            <span className="label">
              {backendDown
                ? '后端未连接（启动 backend：npm run dev）'
                : health
                  ? `后端在线 · ${health.mode} 模式`
                  : '连接中…'}
            </span>
          </div>
        </header>
        {health?.mode === 'mock' && (
          <div className="mock-banner">
            <span>演示模式</span>
            <span>产物由规则生成（mock Agent），非真实模型输出。配置 LLM Key 后启动后端可切换到真实模式。</span>
          </div>
        )}
        <div className="app-body">
          <Routes>
            <Route path="/" element={<ProjectListPage />} />
            <Route path="/projects/new" element={<NewProjectPage />} />
            <Route path="/projects/:id" element={<WorkbenchPage />} />
          </Routes>
        </div>
      </div>
    </ToastProvider>
  )
}
