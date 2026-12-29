<#
.SYNOPSIS
Installs or uninstalls Skimra on Windows without Rust or administrator rights.

.EXAMPLE
.\install\install.ps1 -From .\dist\skimra-0.1.0-windows-x64.zip

.EXAMPLE
.\install\install.ps1 -From https://example.com/releases/v0.1.0

.EXAMPLE
.\install\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$From = "",
  [string]$Checksums = "",
  [string]$Dir = "",
  [switch]$NoPath,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ManifestName = ".skimra-installed"
$AllowedFiles = @("skimra.exe", "geist-OFL.txt", "skimra-LICENSE.txt", "skimra-NOTICE.txt")
# The tests use a key of their own instead of the real one.
$EnvironmentKey = if ($env:SKIMRA_TEST_KEY) { $env:SKIMRA_TEST_KEY } else { "Environment" }

if ([string]::IsNullOrWhiteSpace($Dir)) {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw "LOCALAPPDATA is not set. Give an install folder with -Dir."
  }
  $Dir = Join-Path $env:LOCALAPPDATA "Programs\Skimra"
}

function Is-HttpUrl([string]$Value) {
  if ($Value -match '^http://' -and $Value -notmatch '^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
    throw "Use an address that begins with https. The list of checksums is only as safe as the way it comes."
  }
  return $Value -match '^https?://'
}

function Get-HostArch {
  $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
  switch ($arch) {
    "x64" { return "x64" }
    "arm64" { return "arm64" }
    default { throw "Unsupported Windows architecture: $arch" }
  }
}

function Get-Sha256Hex([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    $hash = $sha.ComputeHash($stream)
    return ([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

function Expand-ReleaseZip([string]$ZipPath, [string]$DestDir) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
  $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
  try {
    foreach ($entry in $zip.Entries) {
      $name = $entry.FullName
      if ($name -match '(^|[\\/])\.\.([\\/]|$)' -or [System.IO.Path]::IsPathRooted($name)) {
        throw "Refusing unsafe archive entry: $name"
      }
      if ($AllowedFiles -contains $name) {
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $DestDir $name), $true)
      }
    }
  } finally {
    $zip.Dispose()
  }
}

function Parse-Checksums([string]$Path) {
  $entries = @{}
  foreach ($raw in Get-Content -LiteralPath $Path) {
    $line = $raw.Trim()
    if ([string]::IsNullOrEmpty($line) -or $line.StartsWith("#")) { continue }
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?([^\s/\\]+)$') {
      $entries[$Matches[2]] = $Matches[1].ToLowerInvariant()
    } else {
      throw "Invalid line in SHA256SUMS.txt: $line"
    }
  }
  return $entries
}

# Through the registry, because GetEnvironmentVariable writes out things like %USERPROFILE% in what others have added.
function Read-UserPath {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($EnvironmentKey)
  if ($null -eq $key) { return "" }
  try {
    return [string]$key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  } finally {
    $key.Dispose()
  }
}

function Write-UserPath([string]$Value) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($EnvironmentKey)
  try {
    $kind = if ($Value.Contains("%")) { "ExpandString" } else { "String" }
    if ($key.GetValueNames() -contains "Path") { $kind = $key.GetValueKind("Path") }
    $key.SetValue("Path", $Value, $kind)
  } finally {
    $key.Dispose()
  }
  # Setting any variable this way tells open programs that they should read them again.
  [Environment]::SetEnvironmentVariable("SKIMRA_INSTALLER", $null, "User")
}

function Remove-UserPathEntry([string]$TargetDir) {
  $current = Read-UserPath
  if ([string]::IsNullOrEmpty($current)) { return }
  $norm = $TargetDir.TrimEnd('\')
  $kept = @()
  foreach ($part in ($current -split ';')) {
    if ([string]::IsNullOrWhiteSpace($part)) { continue }
    if ($part.TrimEnd('\').Equals($norm, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
    $kept += $part
  }
  Write-UserPath ($kept -join ';')
}

function Add-UserPathEntry([string]$TargetDir) {
  $current = Read-UserPath
  $norm = $TargetDir.TrimEnd('\')
  $parts = @()
  if (-not [string]::IsNullOrEmpty($current)) {
    foreach ($part in ($current -split ';')) {
      if ([string]::IsNullOrWhiteSpace($part)) { continue }
      if ($part.TrimEnd('\').Equals($norm, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $false
      }
      $parts += $part
    }
  }
  $parts += $TargetDir
  Write-UserPath ($parts -join ';')
  return $true
}

function Check-Node24 {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) {
    Write-Host ""
    Write-Host "Node 24 is not installed."
    Write-Host "Skimra needs Node 24 to run apps (skimra dev and skimra run)."
    Write-Host "Download Node 24 from https://nodejs.org/ or run:"
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    return
  }
  $rawVer = & $cmd.Source -v 2>$null
  $ver = if ($null -ne $rawVer) { "$rawVer".Trim() } else { "" }
  if ($ver -match '^v(\d+)\.') {
    $major = [int]$Matches[1]
    if ($major -lt 24) {
      Write-Host ""
      Write-Host "Found Node $ver, but Skimra needs Node 24 or newer to run apps."
      Write-Host "Download Node 24 from https://nodejs.org/ or run:"
      Write-Host "  winget install OpenJS.NodeJS.LTS"
    }
  } else {
    Write-Host ""
    Write-Host "Could not read Node version. Skimra needs Node 24 to run apps."
    Write-Host "Download Node 24 from https://nodejs.org/"
  }
}

function Invoke-Uninstall([string]$InstallDir) {
  $manifestPath = Join-Path $InstallDir $ManifestName
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "No Skimra install manifest found in $InstallDir. Nothing was removed."
  }

  $files = @()
  $pathAdded = $false
  foreach ($raw in Get-Content -LiteralPath $manifestPath) {
    $line = $raw.Trim()
    if ($line -match '^file=(.+)$') {
      $name = $Matches[1]
      if ($AllowedFiles -notcontains $name) {
        throw "Refusing to remove unexpected manifest entry: $name"
      }
      $files += $name
    } elseif ($line -eq "path_added=1") {
      $pathAdded = $true
    }
  }

  foreach ($name in $files) {
    $target = Join-Path $InstallDir $name
    if (Test-Path -LiteralPath $target -PathType Leaf) {
      Remove-Item -LiteralPath $target -Force
    }
  }
  Remove-Item -LiteralPath $manifestPath -Force

  if ($pathAdded) {
    Remove-UserPathEntry $InstallDir
  }

  $remaining = @(Get-ChildItem -LiteralPath $InstallDir -Force)
  if ($remaining.Count -eq 0) {
    Remove-Item -LiteralPath $InstallDir -Force
  }
  Write-Host "Removed Skimra from $InstallDir."
}

if ($Uninstall) {
  Invoke-Uninstall $Dir
  exit 0
}

if ([string]::IsNullOrWhiteSpace($From)) {
  throw "Give a local file, a folder, or an address with -From, or pass -Uninstall."
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("skimra-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $temp -Force | Out-Null

try {
  $arch = Get-HostArch
  $sumsLocal = Join-Path $temp "SHA256SUMS.txt"
  $archiveLocal = ""
  $archiveName = ""

  if (Is-HttpUrl $From) {
    if ($From -match '\.zip$') {
      $archiveName = [System.IO.Path]::GetFileName(($From -split '\?')[0])
      $baseUrl = $From.Substring(0, $From.LastIndexOf('/'))
      $sumsSource = if ($Checksums) { $Checksums } else { "$baseUrl/SHA256SUMS.txt" }
      if (Is-HttpUrl $sumsSource) {
        Invoke-WebRequest -Uri $sumsSource -OutFile $sumsLocal -UseBasicParsing
      } else {
        Copy-Item -LiteralPath $sumsSource -Destination $sumsLocal
      }
      $archiveLocal = Join-Path $temp $archiveName
      Invoke-WebRequest -Uri $From -OutFile $archiveLocal -UseBasicParsing
    } else {
      $baseUrl = $From.TrimEnd('/')
      $sumsSource = if ($Checksums) { $Checksums } else { "$baseUrl/SHA256SUMS.txt" }
      if (Is-HttpUrl $sumsSource) {
        Invoke-WebRequest -Uri $sumsSource -OutFile $sumsLocal -UseBasicParsing
      } else {
        Copy-Item -LiteralPath $sumsSource -Destination $sumsLocal
      }
      $entries = Parse-Checksums $sumsLocal
      $matches = @($entries.Keys | Where-Object { $_ -match "^skimra-.*-windows-$arch\.zip$" })
      if ($matches.Count -ne 1) {
        throw "Could not find a unique windows-$arch archive in SHA256SUMS.txt."
      }
      $archiveName = $matches[0]
      $archiveLocal = Join-Path $temp $archiveName
      Invoke-WebRequest -Uri "$baseUrl/$archiveName" -OutFile $archiveLocal -UseBasicParsing
    }
  } else {
    if (-not (Test-Path -LiteralPath $From)) {
      throw "Cannot find $From."
    }
    $resolved = (Resolve-Path -LiteralPath $From).Path
    if (Test-Path -LiteralPath $resolved -PathType Container) {
      $sumsSource = if ($Checksums) { $Checksums } else { Join-Path $resolved "SHA256SUMS.txt" }
      if (-not (Test-Path -LiteralPath $sumsSource -PathType Leaf)) {
        throw "Cannot find checksum list at $sumsSource."
      }
      Copy-Item -LiteralPath $sumsSource -Destination $sumsLocal
      $entries = Parse-Checksums $sumsLocal
      $matches = @($entries.Keys | Where-Object { $_ -match "^skimra-.*-windows-$arch\.zip$" })
      if ($matches.Count -ne 1) {
        throw "Could not find a unique windows-$arch archive in $sumsSource."
      }
      $archiveName = $matches[0]
      $archiveLocal = Join-Path $resolved $archiveName
    } else {
      $archiveLocal = $resolved
      $archiveName = Split-Path -Leaf $resolved
      $sumsSource = if ($Checksums) { $Checksums } else { Join-Path (Split-Path -Parent $resolved) "SHA256SUMS.txt" }
      if (-not (Test-Path -LiteralPath $sumsSource -PathType Leaf)) {
        throw "Cannot find checksum list at $sumsSource."
      }
      Copy-Item -LiteralPath $sumsSource -Destination $sumsLocal
    }
  }

  $checksumTable = Parse-Checksums $sumsLocal
  if (-not $checksumTable.ContainsKey($archiveName)) {
    throw "No SHA-256 entry for $archiveName in SHA256SUMS.txt. Nothing was installed."
  }

  $expected = $checksumTable[$archiveName]
  $actual = Get-Sha256Hex $archiveLocal
  if ($actual -ne $expected) {
    throw "SHA-256 mismatch for $archiveName.`n  expected: $expected`n  actual:   $actual`nNothing was installed."
  }

  $extractDir = Join-Path $temp "extract"
  Expand-ReleaseZip $archiveLocal $extractDir

  $extractedExe = Join-Path $extractDir "skimra.exe"
  if (-not (Test-Path -LiteralPath $extractedExe -PathType Leaf)) {
    throw "Archive does not contain skimra.exe. Nothing was installed."
  }

  New-Item -ItemType Directory -Path $Dir -Force | Out-Null
  $installed = @()
  foreach ($name in $AllowedFiles) {
    $src = Join-Path $extractDir $name
    if (Test-Path -LiteralPath $src -PathType Leaf) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $Dir $name) -Force
      $installed += $name
    }
  }

  # An earlier install can have added it, and then uninstalling should still take it away.
  $manifestPath = Join-Path $Dir $ManifestName
  $pathAdded = (Test-Path -LiteralPath $manifestPath) -and ((Get-Content -LiteralPath $manifestPath) -contains "path_added=1")
  $pathNew = $false
  if (-not $NoPath) {
    $pathNew = Add-UserPathEntry $Dir
    $pathAdded = $pathAdded -or $pathNew
  }

  $manifestLines = @("version=1")
  foreach ($name in $installed) {
    $manifestLines += "file=$name"
  }
  $manifestLines += ("path_added=" + $(if ($pathAdded) { "1" } else { "0" }))
  Set-Content -LiteralPath $manifestPath -Value $manifestLines -Encoding UTF8

  Write-Host "Installed Skimra to $Dir."
  if ($pathNew) {
    Write-Host "Added $Dir to your user PATH. Open a new terminal to run skimra."
  }
  Check-Node24
} finally {
  if (Test-Path -LiteralPath $temp) {
    Remove-Item -LiteralPath $temp -Recurse -Force
  }
}
