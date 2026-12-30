# 把 Branch Studio 打包成一个独立的 exe（单文件，双击即开）
# 用法：在 PowerShell 里执行  .\build.ps1
# 依赖：Windows 自带的 .NET Framework 编译器和 Microsoft Edge WebView2 运行时（Win10/11 一般都有）

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$proj = Split-Path -Parent $here
$dist = Join-Path $proj 'dist'
$sdk  = Join-Path $here 'sdk'
$ver  = '1.0.4370.26'

function Info($msg) { Write-Host "[build] $msg" -ForegroundColor Cyan }

# 1) 找编译器
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path $csc)) {
    throw "找不到 .NET Framework 编译器 csc.exe，请先安装 .NET Framework 4.x"
}
Info "编译器：$csc"

# 2) 准备 WebView2 SDK（第一次运行会联网下载约 10MB）
$core = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$wins = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$load = Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'

if (-not ((Test-Path $core) -and (Test-Path $wins) -and (Test-Path $load))) {
    Info "下载 WebView2 SDK $ver ..."
    New-Item -ItemType Directory -Force -Path $sdk | Out-Null
    $nupkg = Join-Path $sdk 'sdk.zip'
    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$ver/microsoft.web.webview2.$ver.nupkg"
    try {
        Invoke-WebRequest -Uri $url -OutFile $nupkg -UseBasicParsing -TimeoutSec 180
    } catch {
        Info "官方源失败，换用国内镜像 nuget.azure.cn ..."
        $url = "https://nuget.azure.cn/v3-flatcontainer/microsoft.web.webview2/$ver/microsoft.web.webview2.$ver.nupkg"
        Invoke-WebRequest -Uri $url -OutFile $nupkg -UseBasicParsing -TimeoutSec 180
    }
    Info "解压 SDK ..."
    if (Test-Path (Join-Path $sdk 'lib')) { Remove-Item (Join-Path $sdk 'lib') -Recurse -Force }
    if (Test-Path (Join-Path $sdk 'runtimes')) { Remove-Item (Join-Path $sdk 'runtimes') -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkg, $sdk)
    Remove-Item $nupkg -Force
}

foreach ($f in @($core, $wins, $load)) {
    if (-not (Test-Path $f)) { throw "SDK 文件缺失：$f" }
}

# 3) 图标（没有就跳过，用系统默认）
$icon = Join-Path $here 'app.ico'
$iconArg = @()
if (Test-Path $icon) { $iconArg = @("/win32icon:$icon") }
else { Info "没有 app.ico，用默认图标" }

# 4) 编译
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$exe = Join-Path $dist 'BranchStudio.exe'

$args = @(
    '/nologo'
    '/target:winexe'
    '/platform:x64'
    '/optimize+'
    '/codepage:65001'
    "/out:$exe"
    '/r:System.dll'
    '/r:System.Drawing.dll'
    '/r:System.Windows.Forms.dll'
    '/r:System.Web.Extensions.dll'
    "/r:$core"
    "/r:$wins"
    "/resource:$proj\index.html,app.index.html"
    "/resource:$proj\style.css,app.style.css"
    "/resource:$proj\app.js,app.app.js"
    "/resource:$core,lib.Core.dll"
    "/resource:$wins,lib.WinForms.dll"
    "/resource:$load,native.WebView2Loader.dll"
    "/win32manifest:$here\app.manifest"
    "$here\Host.cs"
) + $iconArg

Info "编译 ..."
$outText = & $csc $args 2>&1
$outText | ForEach-Object { Write-Host $_ }

if ($LASTEXITCODE -ne 0) {
    throw "编译失败（退出码 $LASTEXITCODE）"
}
if (-not (Test-Path $exe)) { throw "没有生成 $exe" }

# 用本机的开发证书签名（证书由 desktop/sign.ps1 第一次生成，放在 CurrentUser\My）
# 不签的话 Windows SmartScreen 每次启动都会拦一下「发布者：未知」
$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq 'CN=XDL' } | Select-Object -First 1
if ($cert) {
    $sig = Set-AuthenticodeSignature -FilePath $exe -Certificate $cert -HashAlgorithm SHA256
    if ($sig.Status -eq 'Valid') {
        Info "已签名（$($cert.Subject)）"
    } else {
        Write-Host "[build] 签名状态 $($sig.Status)：$($sig.StatusMessage)" -ForegroundColor Yellow
    }
} else {
    Write-Host "[build] 没找到本地开发证书，跳过签名（先跑一次 desktop/sign.ps1）" -ForegroundColor Yellow
}

$size = [math]::Round((Get-Item $exe).Length / 1MB, 2)
Info "完成：$exe （$size MB）"
Info "直接双击就能用；要发给别人，只发这一个 exe 即可。"
