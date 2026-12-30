const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const archiver = require('archiver');
const AdmZip = require('adm-zip');

const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT_DIR, 'web');
const DESKTOP_DIR = 'C:\\Users\\charu\\OneDrive\\Desktop';
const TARGET_ZIP = path.join(DESKTOP_DIR, 'staging-preview-20261010.zip');
const BACKUP_ZIP = path.join(DESKTOP_DIR, 'staging-preview-20261010-backup-pre-ux-update.zip');

async function createPackage() {
  console.log('========================================================================');
  console.log('       PAWTECTORA — CREATING UPDATED STAGING DESKTOP PACKAGE');
  console.log('========================================================================\n');

  // Verify backup exists
  if (!fs.existsSync(BACKUP_ZIP)) {
    throw new Error(`Backup ZIP does not exist at ${BACKUP_ZIP}!`);
  }
  const backupStats = fs.statSync(BACKUP_ZIP);
  console.log(`[VERIFIED] Existing package backup preserved:`);
  console.log(`  Path: ${BACKUP_ZIP}`);
  console.log(`  Size: ${(backupStats.size / 1024 / 1024).toFixed(2)} MB (${backupStats.size} bytes)\n`);

  // Target temp file first
  const tempZip = path.join(ROOT_DIR, 'backups', 'staging-preview-temp.zip');
  if (fs.existsSync(tempZip)) {
    fs.unlinkSync(tempZip);
  }

  const output = fs.createWriteStream(tempZip);
  const archive = archiver('zip', {
    zlib: { level: 9 } // Maximum compression
  });

  await new Promise((resolve, reject) => {
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);

    // Add root web files directly at archive root
    archive.file(path.join(WEB_DIR, 'index.html'), { name: 'index.html' });
    archive.file(path.join(WEB_DIR, 'admin.html'), { name: 'admin.html' });
    archive.file(path.join(WEB_DIR, 'product-editor.html'), { name: 'product-editor.html' });
    archive.file(path.join(WEB_DIR, 'maintenance.html'), { name: 'maintenance.html' });

    // Add assets directory
    archive.directory(path.join(WEB_DIR, 'assets'), 'assets');

    archive.finalize();
  });

  console.log('[SUCCESS] Archive created in temporary staging path.');

  // Verify archive using AdmZip
  const zip = new AdmZip(tempZip);
  const entries = zip.getEntries();
  console.log(`\nArchive entries (${entries.length} total):`);
  const expectedFiles = [
    'index.html',
    'admin.html',
    'product-editor.html',
    'maintenance.html',
    'assets/cat_litter.png',
    'assets/chew_toy.png',
    'assets/dog_food.png',
    'assets/dog_harness.png',
    'assets/herbal_shampoo.png',
    'assets/hero_pets.png',
    'assets/logo.svg',
    'assets/paw_balm.png'
  ];

  const foundEntryNames = entries.map(e => e.entryName.replace(/\\/g, '/')).filter(n => !n.endsWith('/'));
  console.log(foundEntryNames.map(n => `  - ${n}`).join('\n'));

  for (const expected of expectedFiles) {
    if (!foundEntryNames.includes(expected)) {
      throw new Error(`Archive verification failed: missing expected file "${expected}"`);
    }
  }

  // Ensure index.html is at root and non-empty
  const indexEntry = zip.getEntry('index.html');
  if (!indexEntry || indexEntry.getData().length < 50000) {
    throw new Error('Archive verification failed: index.html is missing or truncated');
  }

  // Copy to Desktop target
  fs.copyFileSync(tempZip, TARGET_ZIP);
  fs.unlinkSync(tempZip);

  // Compute SHA-256 of final Desktop ZIP
  const targetBuffer = fs.readFileSync(TARGET_ZIP);
  const hash = crypto.createHash('sha256').update(targetBuffer).digest('hex');
  const targetStats = fs.statSync(TARGET_ZIP);

  console.log('\n========================================================================');
  console.log('                 PACKAGE VERIFICATION REPORT');
  console.log('========================================================================');
  console.log(`Destination: ${TARGET_ZIP}`);
  console.log(`File Size:   ${(targetStats.size / 1024 / 1024).toFixed(2)} MB (${targetStats.size} bytes)`);
  console.log(`SHA-256:     ${hash}`);
  console.log('========================================================================\n');
}

createPackage().catch(err => {
  console.error('Packaging failed:', err);
  process.exit(1);
});
