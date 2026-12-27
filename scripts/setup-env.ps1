# Generate a .env for a Windows Docker Desktop installation of KnowFlow AI.
#
# This wrapper runs the repository's own Node.js generator inside a small
# container, so Windows users do not need Node.js or OpenSSL installed.
# Docker Desktop must be running. The .env is written to the current directory.
#
# Usage (from the extracted release bundle or repository root):
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1 -Out .env.alt
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1 -NoToken
#
# If Node.js 24 is installed, `node scripts/setup-env.mjs` is equivalent and
# avoids pulling the helper image.
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $SetupArgs
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Error 'docker was not found. Install and start Docker Desktop, then rerun this script.'
  exit 1
}

$workDir = (Get-Location).Path
# Windows Docker Desktop accepts a drive-letter path before the colon; quoting the
# full -v argument avoids problems with spaces in the project path.
& docker run --rm -v "${workDir}:/work" -w /work node:24-bookworm-slim node scripts/setup-env.mjs @SetupArgs
exit $LASTEXITCODE
