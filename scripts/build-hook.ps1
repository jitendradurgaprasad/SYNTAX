$ErrorActionPreference = "Stop"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "csc.exe not found at $csc"
}

$outDir = Join-Path $PSScriptRoot "..\build"
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir | Out-Null
}

$outExe = Join-Path $outDir "syntax-hook.exe"
$srcFile = Join-Path $PSScriptRoot "..\src\native\SyntaxHook.cs"

$uiaClient   = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\UIAutomationClient.dll"
$uiaTypes    = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\UIAutomationTypes.dll"
$windowsBase = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF\WindowsBase.dll"

& $csc /nologo /target:exe /optimize+ /out:$outExe `
    /r:System.Windows.Forms.dll `
    /r:$windowsBase `
    /r:$uiaClient `
    /r:$uiaTypes `
    $srcFile

if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile SyntaxHook.cs"
}

Write-Host "Built $outExe successfully."
