param([Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA WebSharp
$reg='HKCU:\Software\Google\Chrome\NativeMessagingHosts\dev.websharp.runtime'
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $reg)) { throw 'Existing installation detected. Uninstall first to avoid overwriting jobs or configuration.' }
foreach ($exe in 'websharp','supervisor','websharp-host','websharp-backend') {
 if (!(Test-Path -LiteralPath "$PSScriptRoot\bin\$exe.exe")) { throw "Missing $exe.exe" }
}
New-Item -ItemType Directory -Path $root | Out-Null
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe $root /inheritance:r /grant:r "*$($sid):(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot secure runtime directory' }
foreach ($dir in 'bin','config','state','spool') { New-Item -ItemType Directory -Path "$root\$dir" | Out-Null }
foreach ($exe in 'websharp','supervisor','websharp-host','websharp-backend') { Copy-Item -LiteralPath "$PSScriptRoot\bin\$exe.exe" -Destination "$root\bin" }
Copy-Item -LiteralPath "$PSScriptRoot\Start.ps1","$PSScriptRoot\Uninstall.ps1" -Destination $root
$origin="chrome-extension://$($ExtensionId.ToLowerInvariant())/"
$utf8=New-Object System.Text.UTF8Encoding($false)
$install=@{autoStart=$true;browsers=@('Chrome');origins=@($origin);pipe="\\.\pipe\websharp-$sid-$([guid]::NewGuid())";secret="$([guid]::NewGuid())$([guid]::NewGuid())"}
[IO.File]::WriteAllText("$root\config\install.json",($install|ConvertTo-Json),$utf8)
$manifest=@{name='dev.websharp.runtime';description='WebSharp Native Host';path="$root\bin\websharp-host.exe";type='stdio';allowed_origins=@($origin)}
[IO.File]::WriteAllText("$root\config\chromium.json",($manifest|ConvertTo-Json),$utf8)
New-Item -Path $reg -Value "$root\config\chromium.json" -Force | Out-Null
$run='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (!(Test-Path -LiteralPath $run)) {New-Item -Path $run | Out-Null}
Set-ItemProperty -LiteralPath $run -Name 'WebSharp Supervisor' -Value ('"'+$root+'\bin\supervisor.exe"')
& "$root\Start.ps1"
