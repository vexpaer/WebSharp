[CmdletBinding(SupportsShouldProcess,ConfirmImpact='High')]
param()
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA WebSharp
if (!(Test-Path -LiteralPath "$root\config\install.json")) { throw 'No installation found' }
foreach ($folder in $root,"$root\bin","$root\config","$root\state","$root\spool") {
 if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $folder" }
}
if (!$PSCmdlet.ShouldProcess($root,'Uninstall WebSharp including its grants, job history and spool')) { return }
$running=Get-Process -Name supervisor -ErrorAction SilentlyContinue | Where-Object Path -eq "$root\bin\supervisor.exe"
if ($running) {
 & "$root\bin\websharp.exe" shutdown --json
 if ($LASTEXITCODE) { throw 'Close all sessions and stop or finish managed jobs first.' }
 $running.WaitForExit(5000) | Out-Null
 if (!$running.HasExited) { throw 'Supervisor is still running' }
}
$run='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ((Get-ItemPropertyValue -LiteralPath $run -Name 'WebSharp Supervisor' -ErrorAction SilentlyContinue) -eq ('"'+$root+'\bin\supervisor.exe"')) {
 Remove-ItemProperty -LiteralPath $run -Name 'WebSharp Supervisor' -Confirm:$false
}
$manifests=foreach ($name in 'edge','chromium','dev.websharp.runtime') { "$root\config\$name.json" }
foreach ($vendor in 'Google\Chrome','Microsoft\Edge','Mozilla') {
 $reg="HKCU:\Software\$vendor\NativeMessagingHosts\dev.websharp.runtime"
 if ((Test-Path -LiteralPath $reg) -and ((Get-Item -LiteralPath $reg).GetValue('') -in $manifests)) {
  Remove-Item -LiteralPath $reg -Confirm:$false
 }
}
foreach ($path in $manifests) {
 if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Confirm:$false }
}
$extensions="$root\extensions"
if (Test-Path -LiteralPath $extensions) {
 if ((Get-Item -LiteralPath $extensions -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected extension link' }
 foreach ($browser in 'Edge','Chrome','Opera','Firefox') {
  $folder=Join-Path $extensions $browser
  if (!(Test-Path -LiteralPath $folder)) { continue }
  if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected browser link' }
  foreach ($name in 'WebSharp-Firefox.xpi','manifest.json','ui.js','ui.css','popup.html','dashboard.html','trust.html','worker.js','bridge.js','icon16.png','icon32.png','icon48.png','icon128.png','healthy16.png','healthy32.png','healthy48.png','active16.png','active32.png','active48.png','error16.png','error32.png','error48.png') {
   $path=Join-Path $folder $name
   if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Confirm:$false }
  }
  if (!(Get-ChildItem -LiteralPath $folder -Force)) { [IO.Directory]::Delete($folder) }
 }
 if (!(Get-ChildItem -LiteralPath $extensions -Force)) { [IO.Directory]::Delete($extensions) }
}
$lnk=Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Web#.lnk'
if (Test-Path -LiteralPath $lnk -PathType Leaf) { Remove-Item -LiteralPath $lnk -Confirm:$false }
foreach ($file in 'WebSharp.exe','bin\websharp.exe','bin\websharp-host.exe','bin\supervisor.exe','bin\websharp-backend.exe','config\install.json','state\websharp.sqlite','state\websharp.sqlite-wal','state\websharp.sqlite-shm','state\lock','Start.ps1','Uninstall.ps1') {
 $path=Join-Path $root $file
 if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Confirm:$false }
}
Get-ChildItem -LiteralPath "$root\spool" -File | Where-Object Name -Match '^[a-f0-9-]{36}\.(stdout|stderr|pty)\.[0-9]+$' | Remove-Item -Confirm:$false
foreach ($folder in "$root\bin","$root\config","$root\state","$root\spool",$root) {
 if (!(Get-ChildItem -LiteralPath $folder -Force)) { [IO.Directory]::Delete($folder) }
}
