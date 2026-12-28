# Branch Studio · 剧情分支编辑器

用节点和连线编排视觉小说、互动故事与多周目流程。当前源码版本：1.2.46。

## 快速开始

在现代浏览器中打开 `index.html`，双击画布新建节点，从选项出口拖到目标节点建立连接。选择横向或竖向布局后，点击「整理」排列分支。按 Ctrl+F 搜索，方向键切换结果。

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
