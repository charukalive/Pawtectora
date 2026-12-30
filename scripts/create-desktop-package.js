const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT_DIR, 'web');
const DESKTOP_DIR = 'C:\\Users\\charu\\OneDrive\\Desktop';
const TARGET_ZIP = path.join(DESKTOP_DIR, 'staging-preview-20261010.zip');
const BACKUP_CANDIDATES = [
  path.join(DESKTOP_DIR, 'staging-preview-20261010-backup-pre-enhancements.zip'),
  path.join(DESKTOP_DIR, 'staging-preview-20261010-backup-pre-syntax-fix.zip'),
  path.join(DESKTOP_DIR, 'staging-preview-20261010-backup-pre-ux-update.zip'),
  path.join(ROOT_DIR, 'backups', 'web-pre-enhancements-20261028.zip')
];
const TEMP_ZIP = path.join(ROOT_DIR, 'backups', 'staging-preview-temp.zip');

console.log('========================================================================');
console.log('       PAWTECTORA — PACKAGING AND VERIFYING STAGING DESKTOP ZIP');
console.log('========================================================================\n');

// 1. Verify backup
const backupToUse = BACKUP_CANDIDATES.find(p => fs.existsSync(p));
if (!backupToUse) {
  console.error(`ERROR: No backup zip found among candidates.`);
  process.exit(1);
}
const backupStat = fs.statSync(backupToUse);
console.log(`[VERIFIED] Backup zip preserved:`);
console.log(`  Path: ${backupToUse}`);
console.log(`  Size: ${(backupStat.size / 1024 / 1024).toFixed(2)} MB (${backupStat.size} bytes)\n`);

// 2. Remove old temp zip if exists
if (fs.existsSync(TEMP_ZIP)) {
  fs.unlinkSync(TEMP_ZIP);
}

// 3. Compress web/ into TEMP_ZIP using .NET ZipFile
console.log('[1/4] Compressing web/ directory directly to archive root...');
const src = WEB_DIR.replace(/\\/g, '/');
const dest = TEMP_ZIP.replace(/\\/g, '/');
const psCommand = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${src}', '${dest}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`;
execSync(`powershell -NoProfile -Command "${psCommand}"`, { stdio: 'inherit' });

// 4. Verify archive entries
console.log('\n[2/4] Verifying archive contents and entry structure...');
const listScript = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [System.IO.Compression.ZipFile]::OpenRead('${dest}'); $zip.Entries | ForEach-Object { $_.FullName + '|' + $_.Length }; $zip.Dispose()`;
const entriesOutput = execSync(`powershell -NoProfile -Command "${listScript}"`, { encoding: 'utf8' });
const entries = entriesOutput.trim().split('\r\n').map(line => {
  const [name, size] = line.split('|');
  return { name: name.replace(/\\/g, '/'), size: parseInt(size, 10) };
});

console.log(`Found ${entries.length} archive entries:`);
entries.forEach(e => console.log(`  - ${e.name} (${e.size} bytes)`));

const requiredFiles = [
  'index.html',
  'admin.html',
  'product-editor.html',
  'maintenance.html',
  'manifest.json',
  'sw.js',
  'assets/cat_litter.png',
  'assets/chew_toy.png',
  'assets/dog_food.png',
  'assets/dog_harness.png',
  'assets/herbal_shampoo.png',
  'assets/hero_pets.png',
  'assets/logo.png',
  'assets/logo.svg',
  'assets/paw_balm.png'
];

for (const req of requiredFiles) {
  const found = entries.find(e => e.name === req);
  if (!found) {
    console.error(`Verification FAILED: Missing ${req}`);
    process.exit(1);
  }
}

// Check index.html is at root and > 50KB
const indexEntry = entries.find(e => e.name === 'index.html');
if (!indexEntry || indexEntry.size < 50000) {
  console.error(`Verification FAILED: index.html missing or too small (${indexEntry?.size})`);
  process.exit(1);
}
console.log('[PASS] All required files present and verified at archive root.');

// 5. Copy to Desktop target
console.log('\n[3/4] Copying verified archive to Desktop...');
fs.copyFileSync(TEMP_ZIP, TARGET_ZIP);
fs.unlinkSync(TEMP_ZIP);

// 6. Compute SHA-256
console.log('[4/4] Calculating SHA-256 checksum...');
const finalBuffer = fs.readFileSync(TARGET_ZIP);
const sha256 = crypto.createHash('sha256').update(finalBuffer).digest('hex');
const finalStat = fs.statSync(TARGET_ZIP);

console.log('\n========================================================================');
console.log('                 FINAL PACKAGE REPORT');
console.log('========================================================================');
console.log(`Package:     ${TARGET_ZIP}`);
console.log(`File Size:   ${(finalStat.size / 1024 / 1024).toFixed(2)} MB (${finalStat.size} bytes)`);
console.log(`Algorithm:   SHA-256`);
console.log(`SHA-256:     ${sha256}`);
console.log('========================================================================\n');
