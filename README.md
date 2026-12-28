# Branch Studio · 剧情分支编辑器

用节点和连线编排视觉小说、互动故事与多周目流程。当前源码版本：1.2.48。

## 检查更新

每次启动时自动查询一次 [GitHub 正式版](https://github.com/1485666132/branch-studio/releases/latest)，也可在「使用说明 → 检查更新」手动查询。只查询公开发布信息，不发送剧情数据，不自动下载安装。离线仍可编辑。

发布者：同步修改 `app.js`、`desktop/Host.cs` 和 `desktop/Setup.cs` 的版本号，再创建 `v主版本.次版本.补丁版本` 格式的正式 Release 并设为 Latest。仅推送代码、创建标签或发布预览版不会触发更新。

## 快速开始

在现代浏览器中打开 `index.html`，双击画布新建节点，从选项出口拖到目标节点建立连接。横向和竖向层间距最少 3 格（72 px），留空使用默认间距。选择布局后，点击「整理」排列分支。按 Ctrl+F 搜索，方向键切换结果。

- 智能层级和树形排序、固定节点、曲线和直角折线
- 条件判断、变量操作、结局奖励与剧情预览
- JSON 导入与备份、SVG 和 PNG 导出

浏览器版数据保存在本地，请定期导出 JSON，尤其是在更换浏览器或清理数据前。

## 构建 Windows x64 桌面版

需要 .NET Framework 4.x 编译器以及 Microsoft Edge WebView2 Runtime。在仓库根目录使用 Windows PowerShell 运行：

```powershell
.\desktop\build.ps1
```

首次构建会下载 WebView2 SDK。输出为未签名的 `dist/BranchStudio.exe`。`desktop/Setup.cs` 是安装器源码，不属于上述单文件构建步骤。
