Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead('C:\Users\charu\OneDrive\Desktop\staging-preview-20261010-backup-pre-enhancements.zip')
$entry = $zip.Entries | Where-Object { $_.FullName -like "*logo.svg" }
Write-Output "Found: $($entry.FullName)"
[System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, 'c:\Users\charu\OneDrive\Lap\Applications\Pawtectora\backups\backup_logo.svg', $true)
$zip.Dispose()
Write-Output "Extracted backup_logo.svg successfully"
