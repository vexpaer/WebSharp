$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
if ($env:WEBSHARP_SKIP_WEB_BUILD -ne '1') {
    node build.mjs
    if ($LASTEXITCODE) {throw 'Web build failed'}
}
cargo build --workspace --release --locked
if ($LASTEXITCODE) {throw 'Rust build failed'}
# Stage only the files selected by this build, even after a previous release.
$release = (New-Item -ItemType Directory -Path 'release' -Force).FullName
$name = 'WebSharp-Windows-x64'
$archive = Join-Path $release "$name.zip"
$stage = New-Item -ItemType Directory -Path (Join-Path $release ([Guid]::NewGuid().ToString('N')))
try {
    $out = Join-Path $stage.FullName $name
    New-Item -ItemType Directory -Path "$out\bin" -Force | Out-Null
    foreach ($exe in 'websharp','supervisor','websharp-host') {Copy-Item -LiteralPath "target\release\$exe.exe" -Destination "$out\bin" -Force}
    Copy-Item -LiteralPath installer\Install.ps1,installer\Start.ps1,installer\Uninstall.ps1,README.md -Destination $out -Force
    Copy-Item -LiteralPath dist\extension -Destination $out -Recurse -Force
    New-Item -ItemType Directory -Path "$out\docs" -Force | Out-Null
    Copy-Item -LiteralPath docs\API.md -Destination "$out\docs" -Force
    New-Item -ItemType Directory -Path "$out\sdk" -Force | Out-Null
    Copy-Item -LiteralPath packages\web-sdk\dist,packages\web-sdk\package.json -Destination "$out\sdk" -Recurse -Force
    Compress-Archive -LiteralPath $out -DestinationPath $archive -Force
} finally {
    $path = (Resolve-Path -LiteralPath $stage.FullName).Path
    if ((Split-Path -Parent $path) -eq $release -and $path -eq $stage.FullName) {
        Remove-Item -LiteralPath $path -Recurse -Force
    }
}
Compress-Archive -Path 'dist\extension\*' -DestinationPath 'release\extension.zip' -Force
Get-FileHash -LiteralPath $archive,'release\extension.zip'
& "$PSScriptRoot\build-setup.ps1"
