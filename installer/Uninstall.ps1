[CmdletBinding(SupportsShouldProcess,ConfirmImpact='High')]
param()
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA Positron
$reg='HKCU:\Software\Google\Chrome\NativeMessagingHosts\dev.positron.runtime'
if (!(Test-Path -LiteralPath "$root\config\install.json")) { throw 'No installation found' }
foreach ($folder in $root,"$root\bin","$root\config","$root\state","$root\spool") {
 if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $folder" }
}
if (!$PSCmdlet.ShouldProcess($root,'Uninstall Positron including its grants, job history and spool')) { return }
$running=Get-Process -Name supervisor -ErrorAction SilentlyContinue | Where-Object Path -eq "$root\bin\supervisor.exe"
if ($running) {
 & "$root\bin\positron.exe" shutdown --json
 if ($LASTEXITCODE) { throw 'Close all sessions and stop or finish managed jobs first.' }
 $running.WaitForExit(5000) | Out-Null
 if (!$running.HasExited) { throw 'Supervisor is still running' }
}
if ((Test-Path $reg) -and ((Get-Item $reg).GetValue('') -eq "$root\config\host.json")) { Remove-Item -LiteralPath $reg -Confirm:$false }
foreach ($file in 'bin\positron.exe','bin\positron-host.exe','bin\supervisor.exe','bin\positron-backend.exe','config\install.json','config\host.json','state\db.sqlite','state\db.sqlite-wal','state\db.sqlite-shm','state\lock','Start.ps1','Uninstall.ps1') {
 $path=Join-Path $root $file
 if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Confirm:$false }
}
Get-ChildItem -LiteralPath "$root\spool" -File | Where-Object Name -Match '^[a-f0-9-]{36}\.(stdout|stderr|pty)\.[0-9]+$' | Remove-Item -Confirm:$false
foreach ($folder in "$root\bin","$root\config","$root\state","$root\spool",$root) {
 if (!(Get-ChildItem -LiteralPath $folder -Force)) { [IO.Directory]::Delete($folder) }
}
