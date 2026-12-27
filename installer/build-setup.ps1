$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$payload='dist\setup.zip'
$icon='dist\setup.ico'
$compiler="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload }
$zip=[IO.Compression.ZipFile]::Open((Join-Path $PWD $payload),[IO.Compression.ZipArchiveMode]::Create)
try {
    function Add-PayloadFile($source,$entry) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Resolve-Path $source).Path,$entry) | Out-Null
    }
    foreach ($file in 'browser-keys.json','Uninstall.ps1','Start.ps1') { Add-PayloadFile "installer\$file" $file }
    if (Test-Path -LiteralPath 'release\WebSharp-Firefox.xpi') { Add-PayloadFile 'release\WebSharp-Firefox.xpi' 'WebSharp-Firefox.xpi' }
    foreach ($file in 'websharp','websharp-host','supervisor') { Add-PayloadFile "target\release\$file.exe" "bin/$file.exe" }
    foreach ($folder in 'extension','firefox') {
        foreach ($file in Get-ChildItem "dist\$folder" -File) { Add-PayloadFile $file.FullName "$folder/$($file.Name)" }
    }
} finally { $zip.Dispose() }
$png=[IO.File]::ReadAllBytes((Resolve-Path 'dist\extension\icon128.png'))
$writer=[IO.BinaryWriter]::new([IO.File]::Create((Join-Path $PWD $icon)))
try {
    $writer.Write([byte[]](0,0,1,0,1,0,128,128,0,0,1,0,32,0))
    $writer.Write([int]$png.Length)
    $writer.Write([int]22)
    $writer.Write($png)
} finally { $writer.Dispose() }
$flags=@('/nologo','/platform:x64','/codepage:65001','/optimize+',"/win32icon:$icon","/resource:$payload,payload",'/resource:installer\manager-ui.html,manager_ui','/r:System.IO.Compression.dll','/r:System.Web.Extensions.dll','installer\Setup.cs','installer\Runtime.cs','installer\WebView2Host.cs')
Write-Host 'Compiling WebSharp.exe'
& $compiler /target:winexe /out:release\WebSharp.exe @flags
if ($LASTEXITCODE) {throw 'WebSharp manager compile failed'}
& $compiler /target:exe /main:Check /out:dist\CheckSetup.exe @flags tests\CheckSetup.cs
if ($LASTEXITCODE) {throw 'Setup test compile failed'}
Write-Host 'Validating installer in a temporary profile'
$check = [Diagnostics.ProcessStartInfo]::new((Resolve-Path 'dist\CheckSetup.exe').Path)
$check.UseShellExecute = $false
$check.CreateNoWindow = $true
$check.RedirectStandardOutput = $true
$check.RedirectStandardError = $true
$check.WorkingDirectory = $PWD.Path
$child = [Diagnostics.Process]::Start($check)
try {
    $output = $child.StandardOutput.ReadToEndAsync()
    $errors = $child.StandardError.ReadToEndAsync()
    if (!$child.WaitForExit(120000)) {
        $child.Kill($true)
        throw 'Setup validation timed out after 120 seconds.'
    }
    if ($output.Wait(3000)) { Write-Host $output.Result }
    if ($errors.Wait(3000) -and $errors.Result) { Write-Host $errors.Result }
    if ($child.ExitCode -ne 0) {throw "Setup validation failed ($($child.ExitCode))"}
} finally { $child.Dispose() }
Get-FileHash release\WebSharp.exe

