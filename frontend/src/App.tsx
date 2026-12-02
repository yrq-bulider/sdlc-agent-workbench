import { useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import { api } from './api'
import type { Health } from './types'
import { ToastProvider } from './components/ui'
import ProjectListPage from './pages/ProjectListPage'
import NewProjectPage from './pages/NewProjectPage'
import WorkbenchPage from './pages/WorkbenchPage'

export default function App() {
  const [health, setHealth] = useState<Health | null>(null)
  const [backendDown, setBackendDown] = useState(false)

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
          </Link>
          <nav className="topbar-nav">
            <NavLink to="/" end>项目</NavLink>
            <NavLink to="/projects/new">新建项目</NavLink>
          </nav>
          <div className="topbar-status">
            <span className={backendDown ? 'dot off' : 'dot'} />
            {backendDown
              ? '后端未连接（启动 backend：npm run dev）'
              : health
                ? `后端在线 · ${health.mode} 模式`
                : '连接中…'}
          </div>
        </header>
        {health?.mode === 'mock' && (
          <div className="mock-banner">
            演示模式：产物由规则生成（mock Agent），非真实模型输出。配置 LLM Key 后启动后端可切换到真实模式。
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
