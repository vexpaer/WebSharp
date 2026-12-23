$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA WebSharp
$exe="$root\bin\supervisor.exe"
if (!(Get-Process -Name supervisor -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)) {
 Start-Process -FilePath $exe -WorkingDirectory "$root\bin" -WindowStyle Hidden
}
for ($i=0;$i -lt 40;$i++) {
 Start-Sleep -Milliseconds 250
 $status=& "$root\bin\websharp.exe" doctor --json
 if (!$LASTEXITCODE) { Write-Output $status; return }
}
throw 'Runtime handshake failed. Run websharp.exe doctor --json for details.'
