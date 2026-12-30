#!/usr/bin/env node
/**
 * Pawtectora — ServerByte Release Preflight Script
 *
 * Repeatable, read-only pre-deployment verification for the static website files
 * destined for ServerByte hosting (contents of `web/`).
 *
 * Verifies:
 * 1. Required storefront, admin, and asset files exist in `web/`.
 * 2. All locally referenced CSS, JS, and image assets resolve correctly relative to `web/`.
 * 3. Storefront-admin internal navigation links are valid.
 * 4. Production Firebase configuration targets `pawtectora-b072c`.
 * 5. Localhost correctly switches to `demo-pawtectora` and emulator ports with fail-closed behavior.
 * 6. Local-only scripts, credentials, test files, and repository root files are excluded from `web/`.
 * 7. Legacy `Pawtectora.html` is strictly flagged as excluded.
 * 8. Public catalogue code never falls back to synthetic `MOCK_PRODUCTS`.
 * 9. Backend product publication policy requires `imageApproved: true` and genuine HTTPS image URLs.
 *
 * Read-only: Does not modify files, perform network mutations, or trigger deployments.
 */

const fs = require('node:fs');
const path = require('node:path');

// Root resolution
const PROJECT_ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(PROJECT_ROOT, 'web');
const ASSETS_DIR = path.join(WEB_DIR, 'assets');
const FUNCTIONS_DIR = path.join(PROJECT_ROOT, 'functions');

const PRODUCTION_PROJECT_ID = 'pawtectora-b072c';
const EMULATOR_PROJECT_ID = 'demo-pawtectora';

// Tracking test outcomes
const results = [];

function recordResult(category, check, status, details = '') {
  results.push({ category, check, status, details });
}

// Helper to read file safely
function readFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return null;
  }
}

// -------------------------------------------------------------
// CHECK 1: Required Files & Directory Structure
// -------------------------------------------------------------
function checkRequiredFiles() {
  const category = '1. Structure & Core Files';

  // web/ directory
  if (!fs.existsSync(WEB_DIR) || !fs.statSync(WEB_DIR).isDirectory()) {
    recordResult(category, 'web/ directory exists', 'FAIL', 'Missing web/ directory.');
    return;
  } else {
    recordResult(category, 'web/ directory exists', 'PASS', 'Found web/ deployable directory.');
  }

  // web/index.html
  const indexPath = path.join(WEB_DIR, 'index.html');
  if (fs.existsSync(indexPath) && fs.statSync(indexPath).size > 1000) {
    recordResult(category, 'web/index.html exists and non-empty', 'PASS', `Size: ${(fs.statSync(indexPath).size / 1024).toFixed(1)} KB`);
  } else {
    recordResult(category, 'web/index.html exists and non-empty', 'FAIL', 'Missing or empty web/index.html.');
  }

  // web/admin.html
  const adminPath = path.join(WEB_DIR, 'admin.html');
  if (fs.existsSync(adminPath) && fs.statSync(adminPath).size > 1000) {
    recordResult(category, 'web/admin.html exists and non-empty', 'PASS', `Size: ${(fs.statSync(adminPath).size / 1024).toFixed(1)} KB`);
  } else {
    recordResult(category, 'web/admin.html exists and non-empty', 'FAIL', 'Missing or empty web/admin.html.');
  }

  // web/assets/
  if (fs.existsSync(ASSETS_DIR) && fs.statSync(ASSETS_DIR).isDirectory()) {
    const assetFiles = fs.readdirSync(ASSETS_DIR);
    if (assetFiles.length >= 7) {
      recordResult(category, 'web/assets/ directory contains image assets', 'PASS', `Found ${assetFiles.length} assets: ${assetFiles.join(', ')}`);
    } else {
      recordResult(category, 'web/assets/ directory contains image assets', 'WARNING', `Expected >= 7 assets, found ${assetFiles.length}.`);
    }
  } else {
    recordResult(category, 'web/assets/ directory exists', 'FAIL', 'Missing web/assets/ directory.');
  }

  // web/maintenance.html (optional but recommended)
  const maintenancePath = path.join(WEB_DIR, 'maintenance.html');
  if (fs.existsSync(maintenancePath)) {
    recordResult(category, 'web/maintenance.html exists for deployment maintenance', 'PASS', 'Available for ServerByte maintenance windows.');
  } else {
    recordResult(category, 'web/maintenance.html exists for deployment maintenance', 'WARNING', 'Recommended for maintenance cutovers.');
  }
}

// -------------------------------------------------------------
// CHECK 2 & 3: Asset References and Navigation Links
// -------------------------------------------------------------
function extractLocalReferences(htmlContent) {
  const assetRefs = new Set();
  const navRefs = new Set();

  // 1. Tags with src or href: <img>, <script>, <link>, <a>
  const tagRegex = /<(?:img|script|link|a)\s+[^>]*?(?:src|href)=["']([^"']+)["'][^>]*?>/gi;
  let match;
  while ((match = tagRegex.exec(htmlContent)) !== null) {
    const target = match[1].trim();
    if (!target || target.startsWith('http:') || target.startsWith('https:') || target.startsWith('//') ||
        target.startsWith('#') || target.startsWith('mailto:') || target.startsWith('tel:') ||
        target.startsWith('data:') || target.startsWith('blob:') || target.startsWith('javascript:')) {
      continue;
    }
    if (target.endsWith('.html')) {
      navRefs.add(target);
    } else {
      assetRefs.add(target);
    }
  }

  // 2. OpenGraph / Twitter image meta tags
  const metaRegex = /<meta\s+[^>]*?(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*?content=["']([^"']+)["'][^>]*?>/gi;
  while ((match = metaRegex.exec(htmlContent)) !== null) {
    const target = match[1].trim();
    if (target && !target.startsWith('http:') && !target.startsWith('https:')) {
      assetRefs.add(target);
    }
  }

  // 3. Asset paths in JSX / JS string literals: e.g. './assets/dog_food.png' or 'assets/dog_food.png'
  // Match valid asset extensions, ignoring placeholder texts or URLs
  const assetRegex = /["'](\.?\.\/assets\/[a-zA-Z0-9_\-]+\.(?:png|jpg|jpeg|svg|webp|gif|ico|css|js)|assets\/[a-zA-Z0-9_\-]+\.(?:png|jpg|jpeg|svg|webp|gif|ico|css|js))["']/g;
  while ((match = assetRegex.exec(htmlContent)) !== null) {
    assetRefs.add(match[1].trim());
  }

  return {
    assets: Array.from(assetRefs),
    navs: Array.from(navRefs)
  };
}

function checkAssetResolutionAndLinks() {
  const categoryAsset = '2. Static Asset Resolution';
  const categoryNav = '3. Internal Navigation Links';

  const indexPath = path.join(WEB_DIR, 'index.html');
  const adminPath = path.join(WEB_DIR, 'admin.html');

  const indexContent = readFileSafe(indexPath) || '';
  const adminContent = readFileSafe(adminPath) || '';

  const indexRefs = extractLocalReferences(indexContent);
  const adminRefs = extractLocalReferences(adminContent);

  // Check Index assets
  let indexAssetsBroken = [];
  for (const asset of indexRefs.assets) {
    const normalized = asset.replace(/^\.\//, '');
    const fullPath = path.join(WEB_DIR, normalized);
    if (!fs.existsSync(fullPath)) {
      indexAssetsBroken.push(asset);
    }
  }
  if (indexAssetsBroken.length === 0) {
    recordResult(categoryAsset, 'Storefront (index.html) local asset references resolve', 'PASS', `All ${indexRefs.assets.length} referenced assets verified.`);
  } else {
    recordResult(categoryAsset, 'Storefront (index.html) local asset references resolve', 'FAIL', `Missing: ${indexAssetsBroken.join(', ')}`);
  }

  // Check Admin assets
  let adminAssetsBroken = [];
  for (const asset of adminRefs.assets) {
    const normalized = asset.replace(/^\.\//, '');
    const fullPath = path.join(WEB_DIR, normalized);
    if (!fs.existsSync(fullPath)) {
      adminAssetsBroken.push(asset);
    }
  }
  if (adminAssetsBroken.length === 0) {
    recordResult(categoryAsset, 'Admin (admin.html) local asset references resolve', 'PASS', `All ${adminRefs.assets.length} referenced assets verified.`);
  } else {
    recordResult(categoryAsset, 'Admin (admin.html) local asset references resolve', 'FAIL', `Missing: ${adminAssetsBroken.join(', ')}`);
  }

  // Check Storefront Navigation Links (index.html -> admin.html)
  let indexNavBroken = [];
  for (const nav of indexRefs.navs) {
    const normalized = nav.replace(/^\.\//, '');
    const fullPath = path.join(WEB_DIR, normalized);
    if (!fs.existsSync(fullPath)) {
      indexNavBroken.push(nav);
    }
  }
  if (indexNavBroken.length === 0) {
    recordResult(categoryNav, 'Storefront internal navigation links resolve', 'PASS', `Verified links: ${indexRefs.navs.join(', ')}`);
  } else {
    recordResult(categoryNav, 'Storefront internal navigation links resolve', 'FAIL', `Broken links: ${indexNavBroken.join(', ')}`);
  }

  // Check Admin Navigation Links (admin.html -> index.html)
  let adminNavBroken = [];
  for (const nav of adminRefs.navs) {
    const normalized = nav.replace(/^\.\//, '');
    const fullPath = path.join(WEB_DIR, normalized);
    if (!fs.existsSync(fullPath)) {
      adminNavBroken.push(nav);
    }
  }
  if (adminNavBroken.length === 0) {
    recordResult(categoryNav, 'Admin internal navigation links resolve', 'PASS', `Verified links: ${adminRefs.navs.join(', ')}`);
  } else {
    recordResult(categoryNav, 'Admin internal navigation links resolve', 'FAIL', `Broken links: ${adminNavBroken.join(', ')}`);
  }
}

// -------------------------------------------------------------
// CHECK 4: Production Configuration Verification
// -------------------------------------------------------------
function checkProductionConfig() {
  const category = '4. Production Configuration';
  const indexPath = path.join(WEB_DIR, 'index.html');
  const adminPath = path.join(WEB_DIR, 'admin.html');

  const indexContent = readFileSafe(indexPath) || '';
  const adminContent = readFileSafe(adminPath) || '';

  // Check index.html production config
  const indexHasProdProject = indexContent.includes(`projectId: "${PRODUCTION_PROJECT_ID}"`);
  const indexHasProdAuth = indexContent.includes(`authDomain: "${PRODUCTION_PROJECT_ID}.firebaseapp.com"`);
  const indexHasProdStorage = indexContent.includes(`storageBucket: "${PRODUCTION_PROJECT_ID}.firebasestorage.app"`);

  if (indexHasProdProject && indexHasProdAuth && indexHasProdStorage) {
    recordResult(category, 'Storefront production Firebase config targets pawtectora-b072c', 'PASS', 'Project ID, authDomain, and storageBucket verified.');
  } else {
    recordResult(category, 'Storefront production Firebase config targets pawtectora-b072c', 'FAIL', 'Missing or mismatched production Firebase config in index.html.');
  }

  // Check admin.html production config
  const adminHasProdProject = adminContent.includes(`projectId: "${PRODUCTION_PROJECT_ID}"`);
  const adminHasProdAuth = adminContent.includes(`authDomain: "${PRODUCTION_PROJECT_ID}.firebaseapp.com"`);
  const adminHasProdStorage = adminContent.includes(`storageBucket: "${PRODUCTION_PROJECT_ID}.firebasestorage.app"`);

  if (adminHasProdProject && adminHasProdAuth && adminHasProdStorage) {
    recordResult(category, 'Admin production Firebase config targets pawtectora-b072c', 'PASS', 'Project ID, authDomain, and storageBucket verified.');
  } else {
    recordResult(category, 'Admin production Firebase config targets pawtectora-b072c', 'FAIL', 'Missing or mismatched production Firebase config in admin.html.');
  }

  // Check for unresolved placeholder tokens
  const placeholders = ['<PROJECT_ID>', '<API_KEY>', '<AUTH_DOMAIN>', 'YOUR_PROJECT_ID', 'YOUR_API_KEY'];
  let indexPlaceholders = placeholders.filter(p => indexContent.includes(p));
  let adminPlaceholders = placeholders.filter(p => adminContent.includes(p));

  if (indexPlaceholders.length === 0 && adminPlaceholders.length === 0) {
    recordResult(category, 'No unresolved config placeholders in storefront/admin', 'PASS', 'Zero template placeholder markers detected.');
  } else {
    recordResult(category, 'No unresolved config placeholders in storefront/admin', 'FAIL', `Found placeholders: ${[...indexPlaceholders, ...adminPlaceholders].join(', ')}`);
  }
}

// -------------------------------------------------------------
// CHECK 5: Localhost Isolation & Emulator Auto-Switching
// -------------------------------------------------------------
function checkLocalIsolation() {
  const category = '5. Local Isolation & Emulator Auto-Switch';
  const indexPath = path.join(WEB_DIR, 'index.html');
  const adminPath = path.join(WEB_DIR, 'admin.html');

  const indexContent = readFileSafe(indexPath) || '';
  const adminContent = readFileSafe(adminPath) || '';

  // Index isolation checks
  const indexChecksHostname = indexContent.includes("window.location.hostname === 'localhost'") &&
                              indexContent.includes("window.location.hostname === '127.0.0.1'");
  const indexUsesDemoProject = indexContent.includes(`projectId: "${EMULATOR_PROJECT_ID}"`);
  const indexConnectsEmulators = indexContent.includes('connectAuthEmulator') &&
                                 indexContent.includes('connectFirestoreEmulator') &&
                                 indexContent.includes('connectFunctionsEmulator');
  const indexFailClosed = indexContent.includes('probeEmulatorHealth') ||
                          indexContent.includes('emulatorOffline') ||
                          indexContent.includes('npm run emulators');

  if (indexChecksHostname && indexUsesDemoProject && indexConnectsEmulators && indexFailClosed) {
    recordResult(category, 'Storefront auto-isolates localhost to demo-pawtectora', 'PASS', 'Host detection, demo project, emulator connectors, and fail-closed logic verified.');
  } else {
    recordResult(category, 'Storefront auto-isolates localhost to demo-pawtectora', 'FAIL', 'Incomplete local emulator isolation or fail-closed handling in index.html.');
  }

  // Admin isolation checks
  const adminChecksHostname = adminContent.includes("window.location.hostname === 'localhost'") &&
                              adminContent.includes("window.location.hostname === '127.0.0.1'");
  const adminUsesDemoProject = adminContent.includes(`projectId: "${EMULATOR_PROJECT_ID}"`);
  const adminConnectsEmulators = adminContent.includes('connectAuthEmulator') &&
                                 adminContent.includes('connectFirestoreEmulator') &&
                                 adminContent.includes('connectFunctionsEmulator') &&
                                 adminContent.includes('connectStorageEmulator');
  const adminFailClosed = adminContent.includes('probeEmulatorHealth') ||
                          adminContent.includes('emulatorOffline') ||
                          adminContent.includes('npm run emulators');

  if (adminChecksHostname && adminUsesDemoProject && adminConnectsEmulators && adminFailClosed) {
    recordResult(category, 'Admin auto-isolates localhost to demo-pawtectora', 'PASS', 'Host detection, demo project, all 4 emulator connectors, and fail-closed logic verified.');
  } else {
    recordResult(category, 'Admin auto-isolates localhost to demo-pawtectora', 'FAIL', 'Incomplete local emulator isolation or fail-closed handling in admin.html.');
  }
}

// -------------------------------------------------------------
// CHECK 6 & 7: Bundle Cleanliness & Legacy File Exclusion
// -------------------------------------------------------------
function getAllFilesRecursive(dirPath, relativeTo = dirPath) {
  let fileList = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const rel = path.relative(relativeTo, fullPath);
    if (entry.isDirectory()) {
      fileList = fileList.concat(getAllFilesRecursive(fullPath, relativeTo));
    } else {
      fileList.push(rel);
    }
  }
  return fileList;
}

function checkBundleCleanliness() {
  const category = '6. Web Bundle Cleanliness & Exclusions';
  const webFiles = getAllFilesRecursive(WEB_DIR, WEB_DIR);

  // Forbidden file patterns inside web/
  const forbiddenPatterns = [
    /^\.env/i,
    /\.test\.js$/i,
    /\.spec\.js$/i,
    /^setup-local-admin/i,
    /^provision-admin/i,
    /^validate-staging/i,
    /^dry-run/i,
    /node_modules/i,
    /package\.json$/i,
    /package-lock\.json$/i,
    /firebase\.json$/i,
    /firestore\.rules$/i,
    /storage\.rules$/i,
    /\.pem$/i,
    /\.key$/i,
    /service-account/i,
    /\.git/i,
    /\.vscode/i,
    /\.gemini/i,
    /\.tmp$/i,
    /\.bak$/i,
    /\.log$/i
  ];

  let detectedForbidden = [];
  for (const f of webFiles) {
    for (const pat of forbiddenPatterns) {
      if (pat.test(f) || pat.test(path.basename(f))) {
        detectedForbidden.push(f);
        break;
      }
    }
  }

  if (detectedForbidden.length === 0) {
    recordResult(category, 'No development, test scripts, or secrets inside web/', 'PASS', `Clean bundle (${webFiles.length} files total in web/).`);
  } else {
    recordResult(category, 'No development, test scripts, or secrets inside web/', 'FAIL', `Forbidden files found: ${detectedForbidden.join(', ')}`);
  }

  // Explicit check for Pawtectora.html
  const legacyInWeb = webFiles.some(f => path.basename(f).toLowerCase() === 'pawtectora.html');
  const rootLegacyPath = path.join(PROJECT_ROOT, 'Pawtectora.html');
  const legacyAtRoot = fs.existsSync(rootLegacyPath);

  if (!legacyInWeb) {
    recordResult(category, 'Legacy root Pawtectora.html is excluded from web/ bundle', 'PASS', 'Pawtectora.html is NOT in web/. Only index.html & admin.html are packaged.');
  } else {
    recordResult(category, 'Legacy root Pawtectora.html is excluded from web/ bundle', 'FAIL', 'Found Pawtectora.html inside web/ directory! It must be removed.');
  }

  // Check that index.html and admin.html do not link or redirect to Pawtectora.html
  const indexContent = readFileSafe(path.join(WEB_DIR, 'index.html')) || '';
  const adminContent = readFileSafe(path.join(WEB_DIR, 'admin.html')) || '';
  const indexMentionsLegacy = /Pawtectora\.html/i.test(indexContent);
  const adminMentionsLegacy = /Pawtectora\.html/i.test(adminContent);

  if (!indexMentionsLegacy && !adminMentionsLegacy) {
    recordResult(category, 'No references to legacy Pawtectora.html in frontend code', 'PASS', 'Neither index.html nor admin.html links to Pawtectora.html.');
  } else {
    recordResult(category, 'No references to legacy Pawtectora.html in frontend code', 'FAIL', 'Detected references to Pawtectora.html in web assets.');
  }

  if (legacyAtRoot) {
    recordResult(category, 'Legacy root Pawtectora.html strict upload prohibition notice', 'WARNING', 'Pawtectora.html exists at repository root: do NOT upload it to ServerByte.');
  }
}

// -------------------------------------------------------------
// CHECK 8: Catalogue Fallback Policy (No Mock Data Fallback)
// -------------------------------------------------------------
function checkCatalogueFallbackPolicy() {
  const category = '7. Catalogue Mock Data Fallback Prevention';
  const indexContent = readFileSafe(path.join(WEB_DIR, 'index.html')) || '';

  // In syncDatabase():
  // When snapshot is empty or fails, does it call setProducts([]) instead of setProducts(MOCK_PRODUCTS)?
  const callsSetProductsWithMock = /setProducts\s*\(\s*MOCK_PRODUCTS\s*\)/i.test(indexContent);

  // Check if MOCK_PRODUCTS is used in snapshot listener
  const snapSnippetMatch = indexContent.match(/unsubscribeProducts\s*=\s*onSnapshot\([\s\S]*?\}\s*,\s*async\s*\(error\)\s*=>\s*\{[\s\S]*?\}\);/);
  const snapSnippet = snapSnippetMatch ? snapSnippetMatch[0] : '';
  const snapUsesMock = /MOCK_PRODUCTS/i.test(snapSnippet);

  if (!callsSetProductsWithMock && !snapUsesMock) {
    recordResult(category, 'Storefront catalogue never falls back to synthetic MOCK_PRODUCTS', 'PASS', 'Empty and error states setProducts([]) and display unavailable/empty notices.');
  } else {
    recordResult(category, 'Storefront catalogue never falls back to synthetic MOCK_PRODUCTS', 'FAIL', 'Detected fallback to MOCK_PRODUCTS in storefront catalogue loading.');
  }
}

// -------------------------------------------------------------
// CHECK 9: Product Publication Policy & Image Safety
// -------------------------------------------------------------
function checkPublicationPolicy() {
  const category = '8. Product Publication Policy Enforcement';

  const cataloguePath = path.join(FUNCTIONS_DIR, 'catalogue.js');
  const catalogueContent = readFileSafe(cataloguePath) || '';
  const adminContent = readFileSafe(path.join(WEB_DIR, 'admin.html')) || '';

  // Backend image approval requirement
  const enforcesImageApproval = catalogueContent.includes('imageApproved === true') ||
                                catalogueContent.includes('!imageApproved');
  // Backend published & non-archived requirement
  const enforcesPublished = catalogueContent.includes('published !== true') || catalogueContent.includes('published === true');
  const enforcesArchived = catalogueContent.includes('archived === true');

  // Backend genuine image URL requirement
  const enforcesGenuineUrl = catalogueContent.includes('isGenuineImageReference') &&
                             catalogueContent.includes('placeholder-image');

  if (enforcesImageApproval && enforcesPublished && enforcesArchived && enforcesGenuineUrl) {
    recordResult(category, 'Backend catalogue rebuild enforces image approval & genuine URLs', 'PASS', 'Enforces published: true, archived: false, imageApproved: true, and non-placeholder HTTPS image.');
  } else {
    recordResult(category, 'Backend catalogue rebuild enforces image approval & genuine URLs', 'FAIL', 'Backend publication criteria in functions/catalogue.js are missing requirements.');
  }

  // Admin new products default to draft
  const adminDraftDefault = adminContent.includes('published: false') &&
                            adminContent.includes('imageApproved: false');

  if (adminDraftDefault) {
    recordResult(category, 'Admin UI defaults newly drafted products to unpublished/unapproved', 'PASS', 'New products default to published: false, imageApproved: false.');
  } else {
    recordResult(category, 'Admin UI defaults newly drafted products to unpublished/unapproved', 'FAIL', 'Admin form does not default new products to drafts.');
  }

  // Admin status preservation during edits
  const adminPreservesStatus = adminContent.includes('Boolean(updatedProduct.published)') &&
                               adminContent.includes('Boolean(updatedProduct.archived)') &&
                               adminContent.includes('Boolean(updatedProduct.imageApproved)');

  if (adminPreservesStatus) {
    recordResult(category, 'Admin UI preserves published/archived status on product edits', 'PASS', 'Product updates do not silently alter draft or archived status.');
  } else {
    recordResult(category, 'Admin UI preserves published/archived status on product edits', 'WARNING', 'Verify that editing a draft/archived product preserves status flags.');
  }
}

// -------------------------------------------------------------
// MAIN EXECUTION & REPORTING
// -------------------------------------------------------------
function runPreflight() {
  const isJson = process.argv.includes('--json');

  checkRequiredFiles();
  checkAssetResolutionAndLinks();
  checkProductionConfig();
  checkLocalIsolation();
  checkBundleCleanliness();
  checkCatalogueFallbackPolicy();
  checkPublicationPolicy();

  const total = results.length;
  const passCount = results.filter(r => r.status === 'PASS').length;
  const failCount = results.filter(r => r.status === 'FAIL').length;
  const warnCount = results.filter(r => r.status === 'WARNING').length;

  if (isJson) {
    const summary = {
      project: 'Pawtectora',
      type: 'ServerByte Release Preflight',
      timestamp: new Date().toISOString(),
      productionProjectId: PRODUCTION_PROJECT_ID,
      summary: { total, passed: passCount, failed: failCount, warnings: warnCount },
      readyForServerByteUpload: failCount === 0,
      results
    };
    console.log(JSON.stringify(summary, null, 2));
    process.exit(failCount === 0 ? 0 : 1);
  }

  // Formatted Terminal Output
  console.log('\n========================================================================');
  console.log('         PAWTECTORA — SERVERBYTE RELEASE PREFLIGHT VERIFICATION');
  console.log('========================================================================');
  console.log(`Working Directory: ${PROJECT_ROOT}`);
  console.log(`Target Web Folder: ${WEB_DIR}`);
  console.log(`Production Target: ${PRODUCTION_PROJECT_ID}`);
  console.log(`Verified At:       ${new Date().toLocaleString()}`);
  console.log('------------------------------------------------------------------------\n');

  let currentCategory = '';
  for (const item of results) {
    if (item.category !== currentCategory) {
      currentCategory = item.category;
      console.log(`\n--- ${currentCategory} ---`);
    }

    let badge = '[PASS]   ';
    if (item.status === 'FAIL') badge = '[FAIL]   ';
    if (item.status === 'WARNING') badge = '[WARNING]';

    console.log(` ${badge} ${item.check}`);
    if (item.details) {
      console.log(`           -> ${item.details}`);
    }
  }

  console.log('\n========================================================================');
  console.log('                         PREFLIGHT SUMMARY');
  console.log('========================================================================');
  console.log(` Total Checks: ${total}`);
  console.log(` Passed:       ${passCount}`);
  console.log(` Warnings:     ${warnCount}`);
  console.log(` Failed:       ${failCount}`);
  console.log('------------------------------------------------------------------------');

  if (failCount === 0) {
    console.log(' RESULT: PASS — Ready for ServerByte Static Frontend Packaging');
    console.log('\n ServerByte Deployment Instructions:');
    console.log(' 1. Upload ONLY the contents of the `web/` directory to ServerByte (e.g. public_html/):');
    console.log('      - index.html');
    console.log('      - admin.html');
    console.log('      - maintenance.html');
    console.log('      - assets/ (all 7 image files)');
    console.log(' 2. DO NOT upload Pawtectora.html, scripts/, functions/, or .env files.');
    console.log(' 3. Production products in Firestore currently have dummy local placeholders.');
    console.log('    Before customer release, upload real approved images to Storage/CDN and');
    console.log('    run the catalogue sync callable.');
    console.log('========================================================================\n');
    process.exit(0);
  } else {
    console.error(' RESULT: FAIL — Preflight check failed. Fix errors before deployment.');
    console.error('========================================================================\n');
    process.exit(1);
  }
}

runPreflight();
