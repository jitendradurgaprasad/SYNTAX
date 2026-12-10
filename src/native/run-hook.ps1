param(
    [Parameter(Mandatory = $true)]
    [string]$CsPath,

    [Parameter(Mandatory = $true)]
    [string]$IgnorePid
)

$ErrorActionPreference = 'Stop'

$netRoot = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
if (-not (Test-Path $netRoot)) {
    $netRoot = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319'
}
$wpfDir = Join-Path $netRoot 'WPF'
$source = [System.IO.File]::ReadAllText($CsPath)

Add-Type -TypeDefinition $source -ReferencedAssemblies @(
    'System.Windows.Forms',
    (Join-Path $wpfDir 'WindowsBase.dll'),
    (Join-Path $wpfDir 'UIAutomationClient.dll'),
    (Join-Path $wpfDir 'UIAutomationTypes.dll')
)

[SyntaxHook.Program]::Main(@("--ignore-pid=$IgnorePid"))
