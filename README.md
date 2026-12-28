# Branch Studio · 剧情分支编辑器

用节点和连线编排视觉小说、互动故事与多周目流程。当前源码版本：1.2.50。

## 检查更新

每次启动时自动查询一次 [GitHub 正式版](https://github.com/1485666132/branch-studio/releases/latest)，也可在「使用说明 → 检查更新」手动查询。不发送剧情数据，离线仍可编辑。

从 1.2.50 起，官方独立版发现新版后会显示「更新」。点击后保存当前项目、下载安装包并校验 SHA-256 和发布者签名。确认 Windows 管理员授权后自动安装并重启，首次打开显示更新内容。检查或下载失败可以重试或打开发布页。浏览器版需要手动运行下载的安装包。旧版用户请先手动安装 1.2.50。
更高版本的安装包覆盖安装时，会先等待同一目录的编辑器保存项目并正常退出。保存失败时安装暂停，可解决问题后重试；1.2.49 及更早版本请先手动保存并退出。

发布者：同步修改 `app.js`、`desktop/Host.cs` 和 `desktop/Setup.cs` 的版本号，填写更新说明并创建 `v主版本.次版本.补丁版本` 格式的正式 Release，设为 Latest。上传 `BranchStudio-Setup-Auto.exe`、使用同一发布密钥对最终安装包生成的 RSA SHA-256 PKCS#1 v1.5 二进制签名（文件名追加 `.sig`）以及 `BranchStudio-Web-Setup.exe`。自行构建的未签名程序需手动升级。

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
