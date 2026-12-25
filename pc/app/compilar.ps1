# Crea cameraIA.exe en la raíz del proyecto con el compilador que ya trae Windows. No instala nada.
$ErrorActionPreference = 'Stop'
$raiz = Split-Path (Split-Path $PSScriptRoot)
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe /optimize+ /codepage:65001 /warnaserror+ "/out:$raiz\cameraIA.exe" "/win32icon:$PSScriptRoot\cameraIA.ico" `
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "$PSScriptRoot\Programa.cs"
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host "Listo: $raiz\cameraIA.exe"
