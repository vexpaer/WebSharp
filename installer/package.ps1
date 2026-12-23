$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
if ($env:WEBSHARP_SKIP_WEB_BUILD -ne '1') {
    node build.mjs
    if ($LASTEXITCODE) {throw 'Web build failed'}
}
cargo build --workspace --release --locked
if ($LASTEXITCODE) {throw 'Rust build failed'}
$out='release\WebSharp-Windows-x64'
New-Item -ItemType Directory -Path "$out\bin" -Force | Out-Null
foreach ($exe in 'websharp','supervisor','websharp-host','websharp-backend') {Copy-Item -LiteralPath "target\release\$exe.exe" -Destination "$out\bin" -Force}
Copy-Item -LiteralPath installer\Install.ps1,installer\Start.ps1,installer\Uninstall.ps1,README.md -Destination $out -Force
Copy-Item -LiteralPath dist\extension,dist\examples -Destination $out -Recurse -Force
New-Item -ItemType Directory -Path "$out\docs" -Force | Out-Null
Copy-Item -LiteralPath docs\studio.md,docs\API.md -Destination "$out\docs" -Force
New-Item -ItemType Directory -Path "$out\sdk" -Force | Out-Null
Copy-Item -LiteralPath packages\web-sdk\dist,packages\web-sdk\package.json -Destination "$out\sdk" -Recurse -Force
Compress-Archive -LiteralPath $out -DestinationPath "$out.zip" -Force
Compress-Archive -Path 'dist\extension\*' -DestinationPath 'release\extension.zip' -Force
Get-FileHash -LiteralPath "$out.zip",'release\extension.zip'
& "$PSScriptRoot\build-setup.ps1"
