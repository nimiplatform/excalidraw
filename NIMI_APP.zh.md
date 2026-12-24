# Excalidraw 手绘白板

Excalidraw 是面向 Nimi 桌面端与 Hosted Web 的手绘风格虚拟白板，适合绘制架构图、流程图、界面线框图与视觉笔记。应用冷启动即进入可完整使用的手绘工作台，无需先登录即可使用全部画板工具、素材库、撤销/重做、深浅色主题及 `.excalidraw` / PNG / SVG 本地导入导出；AI 能力与 Nimi PC 云端画布存储均按需连接你的 Nimi PC 执行。

## 快速上手

1. 打开 Excalidraw 即可在访客预览模式下直接开始绘画，或随时导入/导出本地 `.excalidraw`、PNG、SVG 文件。
2. 如需通过自然语言生成流程图与架构图，从工具栏「更多工具」或命令面板打开 **Text to Diagram**，输入描述并按提示连接 Nimi PC。
3. 如需将手绘界面线框转换为可交互 HTML，框选线框内容并使用 **Wireframe to Code**（`Magic Frame`）。
4. 打开右侧边栏 **Nimi AI** 标签页，可使用 **解读画布（Explain Canvas）** 生成当前画布或选区说明（支持一键添加说明卡片到画布），或使用 **生成插画（Generate Illustration）** 直接将 AI 插画放到画布中。
5. 打开右侧边栏 **Nimi PC** 标签页，可将当前画布显式保存至 Nimi PC 托管存储，或随时加载、管理已保存的画布。

## 模型配置

所有模型路由与服务凭据均由 Nimi PC 上的 Nimi Center 统一管理，Excalidraw 不会索取或保存任何外部 API Key：

- **图表与线框 AI（`main`，AI 必选）：** 用于 Text-to-Diagram（Mermaid 流程图生成）、Wireframe-to-Code（手绘线框转 HTML）以及画布解读。
- **画布插画生成（`illustration`，可选）：** 用于直接生成插画/手绘配图并插入白板画布。未配置该槽位时，其余文本图表与线框 AI 功能仍可正常使用。

## 数据处理与存储

- **访客预览模式（未连接 Nimi）：** 当前画布草稿、画布图片、素材库与 Text-to-Diagram 历史均保存在本地浏览器（`localStorage` 与 IndexedDB）中，**不会**静默上传到 Nimi PC。
- **Nimi PC 托管画布（按需保存）：** 在 **Nimi PC** 侧边栏显式保存画布时，完整的 `.excalidraw` 快照（含内嵌图片文件）会写入 Nimi PC Runtime 托管资源存储（`assets`），并维护轻量级画布索引。
- **草稿隔离与退出清理：** 连接 Nimi PC 绝不会静默合并或覆盖本地访客草稿，你可以明确决定是否将当前草稿保存到 Nimi PC。退出登录、切换账号或撤销授权时，应用会立即中止在途 AI 流与生图任务，并清空内存中的 Nimi PC 画布列表缓存。

## 已知限制

- **前台会话执行：** AI 流式生成与插画任务在当前页面打开期间推进，关闭或刷新页面将中止在途请求。
- **桌面端与网页端分区独立：** Nimi Desktop（`managed-web`）与 Hosted Web（`web`）在 Runtime 中拥有独立存储分区，跨端移交画布请通过 `.excalidraw` 文件显式导出与导入。
- **线框转代码视觉模型回退：** Wireframe-to-Code 会同时提供线框渲染图与结构化元素布局；若当前 `main` 模型为纯文本模型，应用会自动回退为基于结构化元素布局与文本标签生成 HTML。

## 帮助与源码

- 适配仓库：https://github.com/nimiplatform/excalidraw
- 问题反馈与支持：[Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- 上游 Excalidraw 项目（MIT）：https://github.com/excalidraw/excalidraw
