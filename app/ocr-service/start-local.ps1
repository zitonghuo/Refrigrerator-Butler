param(
  [string]$BindHost = "127.0.0.1",
  [int]$Port = 8771,
  [string]$RecType = "mobile"
)

$ErrorActionPreference = "Stop"
$ServiceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $ServiceDir ".venv\python.exe"
if (-not (Test-Path $Python)) {
  $Python = Join-Path $ServiceDir ".venv\Scripts\python.exe"
}
if (-not (Test-Path $Python)) {
  throw "未找到 ocr-service 虚拟环境，请先安装依赖。"
}

if (-not $env:OCR_TOKEN -and $BindHost -ne "127.0.0.1") {
  throw "非本机回环地址启动时必须先设置至少 32 位的 OCR_TOKEN。"
}
if (-not $env:OCR_TOKEN) {
  $env:OCR_ALLOW_LOCAL = "1"
}
$env:OCR_REC_TYPE = $RecType

Push-Location $ServiceDir
try {
  & $Python -m uvicorn app:app --host $BindHost --port $Port --workers 1
} finally {
  Pop-Location
}
