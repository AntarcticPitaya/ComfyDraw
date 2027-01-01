[CmdletBinding()]
param(
    [string] $Python = 'python',
    [string] $OutputDirectory = (Join-Path $PSScriptRoot 'dist'),
    [string] $BuildDirectory = (Join-Path $PSScriptRoot 'build\desktop')
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'InkDesk'
& $Python (Join-Path $PSScriptRoot 'tools/shared_assets.py')
if ($LASTEXITCODE -ne 0) { throw 'Shared resource check failed.' }
$separator = [System.IO.Path]::PathSeparator
$icon = Join-Path $root 'studio.ico'
$arguments = @(
    '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--windowed', '--log-level', 'WARN',
    '--name', 'HuiHuaStudio', '--icon', $icon,
    '--version-file', (Join-Path $PSScriptRoot 'file_version.txt'),
    '--distpath', $OutputDirectory,
    '--workpath', (Join-Path $BuildDirectory 'work'),
    '--specpath', (Join-Path $BuildDirectory 'spec'),
    '--paths', $root, '--hidden-import', 'telemetry',
    '--add-data', ($icon + $separator + '.'),
    '--collect-all', 'webview', '--collect-all', 'aiohttp', '--collect-all', 'psutil',
    '--collect-all', 'clr_loader', '--hidden-import', 'pythonnet', '--hidden-import', 'clr_loader',
    '--hidden-import', 'webview.platforms.edgechromium'
)
# Package only project assets, not backups, test files, settings or user-generated JSON.
$resources = @{
    'ui' = @('index.html', 'desk.css', 'desk.js', 'mark.png')
    'tools' = @(
        'index.html', 'motion.css', 'motion.js', 'studio.css', 'nai-studio.css', 'desk-host.css', 'desk-creative.css', 'desk-chat.css',
        'desk-dialogs.css', 'dialog.js', 'cselect.js', 'tags.js', 'nai-tags.js', 'nai-studio.js', 'drafts.js', 'creative-backup.js', 'wf.js', 'local_workflows.js',
        'desk-media.js', 'api.js', 'artist-data.js', 'artist-nsfw-data.js', 'artist-pixiv-uid-data.js',
        'artist-alias-data.js', 'artist-search.js', 'artist-lab.js', 'skill-library.js', 'llm-panel.js', 'worldbooks.js',
        'app.js', 'desk-host.js', 'desk-chat.js', 'ARTIST-DATA-NOTICE.txt', 'NAI5-SKILLS-LICENSE.txt',
        'NAI5-SKILLS-NOTICE.txt', 'NAI-STYLE-CRAFT-LICENSE.txt', 'NAI-STYLE-CRAFT-NOTICE.txt'
    )
}
foreach ($module in @('server.py','engine.py','workflows.py','telemetry.py')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $module) -PathType Leaf)) {
        throw "Missing application module: $module"
    }
}
foreach ($dir in $resources.Keys) {
    foreach ($file in $resources[$dir]) {
        $source = Join-Path (Join-Path $root $dir) $file
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw "Missing application asset: $source"
        }
        $arguments += @('--add-data', ($source + $separator + $dir))
    }
}
$arguments += Join-Path $root 'server.py'
& $Python @arguments
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }
Get-Item -LiteralPath (Join-Path $OutputDirectory 'HuiHuaStudio.exe') | Select-Object FullName,Length
