# 需求分析文档

本目录存放《软件工程全流程智能体工作台 需求分析说明书》的源文件、图表和导出文件。

## 文件

| 文件 | 说明 |
|---|---|
| `软件工程全流程智能体工作台-需求分析说明书.docx` | 可编辑源文档（Word） |
| `软件工程全流程智能体工作台-需求分析说明书.pdf` | 最终交付 PDF（29 页） |
| `build_requirements_docx.py` | 生成 DOCX 的 Python 脚本 |
| `make_diagrams.py` | 生成系统上下文图、阶段流程图 |
| `assets/system_context.png` | 系统上下文图 |
| `assets/process_flow.png` | 阶段流程与回退机制图 |

## 重新生成

在项目根目录运行：

```powershell
# 1. 生成图表
& "C:\Users\yan\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" "docs\make_diagrams.py"

# 2. 生成 DOCX
& "C:\Users\yan\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" "docs\build_requirements_docx.py"

# 3. 导出 PDF（先删除旧 PDF，避免 output exists）
$node = "C:\Users\yan\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
$cli = "C:\Users\yan\AppData\Local\Programs\DeepSeek Harness\resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\libreoffice-kit\lib\cli.js"
& $node $cli convert --input "docs\软件工程全流程智能体工作台-需求分析说明书.docx" --output "docs\软件工程全流程智能体工作台-需求分析说明书.pdf"
```

## 内容范围

- 系统级需求：五阶段流程、智能体协作、文档与图表、问答补充、评审、追溯变更、导出；
- 58 条功能需求（FR）、12 条非功能需求（NFR）、10 个用例（其中 5 个详细描述）；
- 数据模型、REST API、错误码、验收标准与需求追踪矩阵；
- 当前后端 MVP 已实现范围，以及前端/导出/编码部署的后续优先级。
