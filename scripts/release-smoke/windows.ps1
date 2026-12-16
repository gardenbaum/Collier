# Smoke test of the packaged Windows installers, the way a user installs them.
#
#   windows.ps1 -Kind nsis -File Collier_x.y.z_x64-setup.exe
#   windows.ps1 -Kind msi  -File Collier_x.y.z_x64_en-US.msi
#
# Installs silently (NSIS /S, msiexec /qn), starts the installed app,
# expects a window titled "Collier" within 60 s that is still there 10 s
# later, then uninstalls silently and checks the app is gone. Logs and a
# screenshot land in $env:SMOKE_OUT for the workflow artifact.
param(
  [Parameter(Mandatory)] [ValidateSet('nsis', 'msi')] [string] $Kind,
  [Parameter(Mandatory)] [string] $File
)
$ErrorActionPreference = 'Stop'
$File = (Resolve-Path $File).Path
$out = if ($env:SMOKE_OUT) { $env:SMOKE_OUT } else { Join-Path $env:RUNNER_TEMP 'collier-smoke' }
New-Item -ItemType Directory -Force -Path $out | Out-Null

function Save-Screenshot([string] $Name) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save((Join-Path $out "$Name.png"))
  } catch {
    Write-Host "Screenshot failed: $_"
  }
}

function Fail([string] $Message) {
  Save-Screenshot "screen-$Kind"
  Write-Host "::error::$Kind smoke test: $Message"
  exit 1
}

function Invoke-Installer([string] $Path, [string[]] $Arguments) {
  $process = Start-Process -FilePath $Path -ArgumentList $Arguments -Wait -PassThru
  if ($process.ExitCode -ne 0) { Fail "$Path $Arguments exited with $($process.ExitCode)." }
}

$msiLog = Join-Path $out 'msi-install.log'
if ($Kind -eq 'nsis') {
  Invoke-Installer $File @('/S')
} else {
  Invoke-Installer 'msiexec.exe' @('/i', "`"$File`"", '/qn', '/norestart', '/l*v', "`"$msiLog`"")
}

$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Collier'),
  (Join-Path $env:ProgramFiles 'Collier')
)
$installDir = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $installDir) { Fail "no install directory found (looked in $($candidates -join ', '))." }
$exe = Get-ChildItem -Path $installDir -Filter '*.exe' |
  Where-Object { $_.Name -notmatch 'uninstall' } | Select-Object -First 1
if (-not $exe) { Fail "no app executable in $installDir." }
Write-Host "Installed $($exe.FullName)"

$app = Start-Process -FilePath $exe.FullName -PassThru
$found = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 1
  if ($app.HasExited) { Fail "the app exited during start-up (exit code $($app.ExitCode))." }
  $app.Refresh()
  if ($app.MainWindowTitle -eq 'Collier') { $found = $true; break }
}
if (-not $found) { Fail 'no window titled "Collier" appeared within 60 s.' }
Write-Host 'Window is open; checking that the app stays up.'
Start-Sleep -Seconds 10
if ($app.HasExited) { Fail 'the app exited after opening its window.' }
Save-Screenshot "screen-$Kind"
Stop-Process -Id $app.Id -Force
Start-Sleep -Seconds 2

if ($Kind -eq 'nsis') {
  $uninstaller = Join-Path $installDir 'uninstall.exe'
  if (-not (Test-Path $uninstaller)) { Fail "no uninstall.exe in $installDir." }
  Invoke-Installer $uninstaller @('/S')
} else {
  Invoke-Installer 'msiexec.exe' @('/x', "`"$File`"", '/qn', '/norestart')
}
# The NSIS uninstaller copies itself and returns before it has finished.
for ($i = 0; $i -lt 30 -and (Test-Path $exe.FullName); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path $exe.FullName) { Fail "$($exe.FullName) is still there after uninstalling." }
Write-Host "$Kind smoke test passed."
