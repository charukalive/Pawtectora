Add-Type -AssemblyName System.IO.Compression.FileSystem

$SourceDir = "c:\Users\charu\OneDrive\Lap\Applications\Pawtectora\web"
$DesktopZip = "C:\Users\charu\OneDrive\Desktop\staging-preview-20261010.zip"
$BackupZip = "C:\Users\charu\OneDrive\Desktop\staging-preview-20261010-backup-pre-ux-update.zip"

Write-Host "========================================================================"
Write-Host "       PAWTECTORA — PACKAGING AND VERIFYING STAGING DESKTOP ZIP"
Write-Host "========================================================================`n"

# 1. Verify backup ZIP exists
if (-not (Test-Path $BackupZip)) {
  Write-Error "Preserved backup ZIP does not exist at $BackupZip"
  exit 1
}

$backupItem = Get-Item $BackupZip
$backupSizeMB = [math]::Round($backupItem.Length / 1MB, 2)
$backupSizeBytes = $backupItem.Length
Write-Host "[VERIFIED] Prior staging ZIP backup is preserved:"
Write-Host "  Path: $($backupItem.FullName)"
Write-Host "  Size: $backupSizeMB MB ($backupSizeBytes total bytes)`n"

# 2. Build fresh ZIP into temporary path
$tempZip = "c:\Users\charu\OneDrive\Lap\Applications\Pawtectora\backups\staging-preview-temp.zip"
if (Test-Path $tempZip) {
  Remove-Item $tempZip -Force
}

[System.IO.Compression.ZipFile]::CreateFromDirectory($SourceDir, $tempZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Write-Host "[SUCCESS] Created fresh archive from $SourceDir"

# 3. Verify entries
$zipArchive = [System.IO.Compression.ZipFile]::OpenRead($tempZip)
$entries = $zipArchive.Entries
$count = $entries.Count
Write-Host "`nArchive Entries ($count total):"

foreach ($entry in $entries) {
  $entryName = $entry.FullName
  $entryLength = $entry.Length
  Write-Host "  - $entryName ($entryLength total bytes)"
}

$indexEntry = $entries | Where-Object { $_.FullName -eq 'index.html' }
$adminEntry = $entries | Where-Object { $_.FullName -eq 'admin.html' }
$editorEntry = $entries | Where-Object { $_.FullName -eq 'product-editor.html' }
$maintenanceEntry = $entries | Where-Object { $_.FullName -eq 'maintenance.html' }

if (-not $indexEntry -or $indexEntry.Length -lt 50000) {
  $zipArchive.Dispose()
  throw "Verification error: index.html missing or truncated!"
}
if (-not $adminEntry -or $adminEntry.Length -lt 50000) {
  $zipArchive.Dispose()
  throw "Verification error: admin.html missing or truncated!"
}
if (-not $editorEntry -or $editorEntry.Length -lt 10000) {
  $zipArchive.Dispose()
  throw "Verification error: product-editor.html missing or truncated!"
}
if (-not $maintenanceEntry) {
  $zipArchive.Dispose()
  throw "Verification error: maintenance.html missing!"
}

$zipArchive.Dispose()
Write-Host "`n[PASS] All required files verified at archive root!"

# 4. Copy to Desktop target
Copy-Item -Path $tempZip -Destination $DesktopZip -Force
Remove-Item $tempZip -Force

# 5. Report final status
$finalItem = Get-Item $DesktopZip
$finalSizeMB = [math]::Round($finalItem.Length / 1MB, 2)
$finalSizeBytes = $finalItem.Length
$hashResult = Get-FileHash -Path $DesktopZip -Algorithm SHA256
$hash = $hashResult.Hash

Write-Host "`n========================================================================"
Write-Host "                     FINAL PACKAGE REPORT"
Write-Host "========================================================================"
Write-Host "Target Path: $($finalItem.FullName)"
Write-Host "File Size:   $finalSizeMB MB ($finalSizeBytes total bytes)"
Write-Host "Algorithm:   SHA256"
Write-Host "SHA-256:     $hash"
Write-Host "========================================================================`n"
