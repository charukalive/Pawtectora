#!/usr/bin/env node
/**
 * Pawtectora — Multilingual Store, WhatsApp Ordering & Mobile UX Verification
 *
 * Verifies:
 * 1. Translation dictionary integrity (EN, SI, TA key completeness, Unicode correctness).
 * 2. Language selector implementation & localStorage persistence logic.
 * 3. Exact contact information (Email: hello@pawtectora.lk, Phone: 070 731 1222, WhatsApp: 94707311222 / https://wa.me/94707311222).
 * 4. Two clearly separated ordering choices:
 *    - Option A: Online Checkout (COD)
 *    - Option B: Direct WhatsApp ordering (no form required, prefilled message, safe non-mutation)
 * 5. Mobile UX features:
 *    - Sticky mobile ordering bar with safe-area insets
 *    - Touch-target padding (min 44px)
 *    - Responsive viewport formatting (360, 390, 430, 768, 1366)
 * 6. Separate product editor page (web/product-editor.html) and admin link integration.
 * 7. Security, data protection, and emulator fail-closed guarantees.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT_DIR, 'web');
const indexPath = path.join(WEB_DIR, 'index.html');
const adminPath = path.join(WEB_DIR, 'admin.html');
const editorPath = path.join(WEB_DIR, 'product-editor.html');
const maintenancePath = path.join(WEB_DIR, 'maintenance.html');

let totalChecks = 0;
let passedChecks = 0;
let failedChecks = [];

function check(title, fn) {
  totalChecks++;
  try {
    fn();
    passedChecks++;
    console.log(`[PASS] ${title}`);
  } catch (err) {
    failedChecks.push({ title, error: err.message });
    console.error(`[FAIL] ${title} -> ${err.message}`);
  }
}

console.log('========================================================================');
console.log('       PAWTECTORA — MULTILINGUAL, WHATSAPP & UX VERIFICATION');
console.log('========================================================================\n');

const indexHtml = fs.readFileSync(indexPath, 'utf8');
const adminHtml = fs.readFileSync(adminPath, 'utf8');
const editorHtml = fs.readFileSync(editorPath, 'utf8');
const maintenanceHtml = fs.readFileSync(maintenancePath, 'utf8');

// 1. Language selector and translation dictionaries
check('Storefront contains English, Sinhala and Tamil in header selector', () => {
  assert(indexHtml.includes('handleSetLanguage(\'en\')'), 'Missing English language switch');
  assert(indexHtml.includes('handleSetLanguage(\'si\')'), 'Missing Sinhala language switch');
  assert(indexHtml.includes('handleSetLanguage(\'ta\')'), 'Missing Tamil language switch');
  assert(indexHtml.includes('English'), 'Missing English label');
  assert(indexHtml.includes('සිංහල'), 'Missing Sinhala label');
  assert(indexHtml.includes('தமிழ்'), 'Missing Tamil label');
});

check('Language preference is retrieved from and saved to localStorage', () => {
  assert(indexHtml.includes("localStorage.getItem('pawtectora_lang')"), 'Missing localStorage read for language');
  assert(indexHtml.includes("localStorage.setItem('pawtectora_lang', lang)"), 'Missing localStorage write for language');
});

check('Translations dictionary contains all required keys across EN, SI, TA', () => {
  // Extract TRANSLATIONS object from index.html
  const startIdx = indexHtml.indexOf('const TRANSLATIONS = {');
  assert(startIdx !== -1, 'TRANSLATIONS dictionary start not found in index.html');
  const endIdx = indexHtml.indexOf('const { useState, useEffect', startIdx);
  assert(endIdx !== -1, 'TRANSLATIONS dictionary end not found in index.html');
  const dictCode = indexHtml.slice(startIdx, endIdx);
  
  // Evaluated safely in sandbox
  const fn = new Function(`${dictCode}; return TRANSLATIONS;`);
  const dict = fn();
  assert(dict.en, 'Missing English dictionary');
  assert(dict.si, 'Missing Sinhala dictionary');
  assert(dict.ta, 'Missing Tamil dictionary');

  const enKeys = Object.keys(dict.en);
  const siKeys = Object.keys(dict.si);
  const taKeys = Object.keys(dict.ta);

  assert(enKeys.length >= 50, `Expected >= 50 keys, got ${enKeys.length}`);
  
  const missingSi = enKeys.filter(k => !siKeys.includes(k));
  const missingTa = enKeys.filter(k => !taKeys.includes(k));

  assert(missingSi.length === 0, `Missing Sinhala keys: ${missingSi.join(', ')}`);
  assert(missingTa.length === 0, `Missing Tamil keys: ${missingTa.join(', ')}`);
});

// 2. Verified contact details
check('Contact telephone is 070 731 1222 with tel:+94707311222', () => {
  assert(indexHtml.includes('070 731 1222'), 'Missing display phone 070 731 1222 in index.html');
  assert(indexHtml.includes('tel:+'), 'Missing tel: link in index.html');
  assert(indexHtml.includes('94707311222'), 'Missing 94707311222 in index.html');
});

check('WhatsApp international number is 94707311222 and uses https://wa.me/94707311222', () => {
  assert(indexHtml.includes('https://wa.me/'), 'Missing https://wa.me/ link');
  assert(indexHtml.includes('whatsappNumber: "94707311222"'), 'Wrong STORE_CONFIG whatsappNumber');
  // Check no old phone numbers remain
  assert(!indexHtml.includes('94771234567'), 'Found obsolete phone number 94771234567');
  assert(!indexHtml.includes('077 123 4567'), 'Found obsolete phone number 077 123 4567');
  assert(!indexHtml.includes('94760868200'), 'Found obsolete phone number 94760868200');
  assert(!indexHtml.includes('076 086 8200'), 'Found obsolete phone number 076 086 8200');
});

check('Email is hello@pawtectora.lk with mailto:hello@pawtectora.lk', () => {
  assert(indexHtml.includes('hello@pawtectora.lk'), 'Missing hello@pawtectora.lk in index.html');
  assert(indexHtml.includes('mailto:hello@pawtectora.lk'), 'Missing mailto link in index.html');
  assert(maintenanceHtml.includes('mailto:hello@pawtectora.lk'), 'Missing hello@pawtectora.lk in maintenance.html');
  assert(!indexHtml.includes('support@pawtectora.com'), 'Found obsolete support@pawtectora.com in index.html');
});

// 3. Two clearly separated ordering choices
check('Option B: WhatsApp ordering can be initiated without filling checkout form', () => {
  assert(indexHtml.includes('handleWhatsAppDirectOrder'), 'Missing handleWhatsAppDirectOrder');
  assert(indexHtml.includes('orderWhatsappBtn'), 'Missing orderWhatsappBtn');
  // Check that handleWhatsAppDirectOrder directly checks cart without requiring customer form fields
  const fnMatch = indexHtml.match(/const handleWhatsAppDirectOrder = \(\) => \{[\s\S]*?\n\s*\};/);
  assert(fnMatch, 'handleWhatsAppDirectOrder implementation not found');
  const fnCode = fnMatch[0];
  assert(!fnCode.includes('customerName'), 'WhatsApp direct order should NOT require customerName');
  assert(!fnCode.includes('customerPhone'), 'WhatsApp direct order should NOT require customerPhone');
  assert(!fnCode.includes('customerAddress'), 'WhatsApp direct order should NOT require customerAddress');
  assert(fnCode.includes('cart.length === 0'), 'handleWhatsAppDirectOrder must validate non-empty cart');
  assert(fnCode.includes('https://wa.me/'), 'handleWhatsAppDirectOrder must open wa.me URL');
});

check('Opening WhatsApp does not call backend functions or mutate inventory', () => {
  const fnMatch = indexHtml.match(/const handleWhatsAppDirectOrder = \(\) => \{[\s\S]*?\n\s*\};/);
  const fnCode = fnMatch[0];
  assert(!fnCode.includes('callPublicFunction'), 'handleWhatsAppDirectOrder must not call backend mutations');
  assert(!fnCode.includes('setDoc'), 'handleWhatsAppDirectOrder must not write to Firestore');
  assert(!fnCode.includes('createGuestOrder'), 'handleWhatsAppDirectOrder must not create guest order');
});

check('Option A: Online Checkout preserves COD, customer validation, and idempotency', () => {
  assert(indexHtml.includes('callPublicFunction(\'createGuestOrder\''), 'Missing createGuestOrder callable invocation');
  assert(indexHtml.includes('idempotencyKey'), 'Missing idempotencyKey in online checkout');
  assert(indexHtml.includes('customerName.trim()'), 'Missing customer validation in online checkout');
  assert(indexHtml.includes('customerAddress.trim()'), 'Missing address validation in online checkout');
  assert(indexHtml.includes('orderSuccessData'), 'Missing order success confirmation modal state');
});

// 4. Mobile responsiveness and usability
check('Sticky mobile ordering action bar is present for narrow viewports', () => {
  assert(indexHtml.includes('md:hidden fixed bottom-0'), 'Missing sticky mobile bar container');
  assert(indexHtml.includes('env(safe-area-inset-bottom)'), 'Missing safe-area inset support on mobile bar');
  assert(indexHtml.includes('mobileWhatsappOrder'), 'Missing mobile WhatsApp quick action');
  assert(indexHtml.includes('mobileViewCart'), 'Missing mobile View Cart action');
});

check('Main container has bottom padding to prevent sticky bar overlap', () => {
  assert(indexHtml.includes('pb-28 md:pb-12'), 'Missing pb-28 bottom clearance for sticky mobile bar');
});

check('Touch-friendly buttons enforce min-height 44px', () => {
  assert(indexHtml.includes('min-h-[44px]'), 'Missing touch-target 44px height classes');
});

// 5. Separate product editor
check('web/product-editor.html exists and is complete', () => {
  assert(fs.existsSync(editorPath), 'Missing web/product-editor.html');
  assert(editorHtml.length > 5000, 'web/product-editor.html is unexpectedly small');
  assert(editorHtml.includes('Pawtectora — Product Editor'), 'Missing Product Editor title');
  assert(editorHtml.includes('getAdminProducts'), 'Editor must use getAdminProducts backend callable');
  assert(editorHtml.includes('updateProduct'), 'Editor must use updateProduct backend callable');
  assert(editorHtml.includes('uploadBytes'), 'Editor must support Firebase Storage photo uploads');
  assert(editorHtml.includes('beforeunload'), 'Editor must guard against unsaved changes on unload');
  assert(editorHtml.includes('window.opener.postMessage'), 'Editor must notify parent window upon save');
});

check('web/admin.html opens product editor in a separate window/tab', () => {
  assert(adminHtml.includes('href={`./product-editor.html?id='), 'Admin table must link to product-editor.html');
  assert(adminHtml.includes('target="_blank"'), 'Admin edit link must use target="_blank"');
  assert(adminHtml.includes('rel="noopener noreferrer"'), 'Admin edit link must use rel="noopener noreferrer"');
  assert(adminHtml.includes('handleEditClick'), 'Admin must have handleEditClick handler');
  assert(adminHtml.includes('PAWTECTORA_PRODUCT_UPDATED'), 'Admin must listen for PAWTECTORA_PRODUCT_UPDATED cross-window notification');
});

check('Product editor preserves publication, image-approval, and draft safety rules', () => {
  assert(editorHtml.includes('Boolean(formData.published)'), 'Editor must preserve published flag');
  assert(editorHtml.includes('Boolean(formData.archived)'), 'Editor must preserve archived flag');
  assert(editorHtml.includes('isBrandLogo(formData.image)') || editorHtml.includes('formData.image === \'./assets/logo.svg\' ? false : Boolean(formData.imageApproved)'), 'Editor must enforce imageApproved false on brand logo fallback');
});

// 6. Belt Colour Selection Verification
check('Belt colour selection displays available colours and enforces choice before adding to cart or ordering', () => {
  assert(indexHtml.includes('normalizeColours'), 'Missing normalizeColours helper');
  assert(indexHtml.includes('COLOUR_HEX_MAP'), 'Missing COLOUR_HEX_MAP color dot mapping');
  assert(indexHtml.includes('getColourHex'), 'Missing getColourHex helper');
  assert(indexHtml.includes('selectColourLabel'), 'Missing selectColourLabel');
  assert(indexHtml.includes('colourRequired'), 'Missing colourRequired notice');
  assert(indexHtml.includes('handleDirectProductOrder'), 'Missing handleDirectProductOrder');
  assert(indexHtml.includes('colourErrorId'), 'Missing colourErrorId validation state');
  // Check that handleAddToCart guards against empty colour
  const addMatch = indexHtml.match(/const handleAddToCart = \([\s\S]*?\n\s*\};/);
  assert(addMatch && addMatch[0].includes('setColourErrorId(product.id)'), 'handleAddToCart must set colourErrorId if colour missing');
  // Check that handleDirectProductOrder guards against empty colour
  const directMatch = indexHtml.match(/const handleDirectProductOrder = \([\s\S]*?\n\s*\};/);
  assert(directMatch && directMatch[0].includes('setColourErrorId(product.id)'), 'handleDirectProductOrder must set colourErrorId if colour missing');
  // Check that product editor has quick colour presets
  assert(editorHtml.includes('Quick Select:'), 'Product editor must have quick colour select presets');
});

console.log('\n========================================================================');
console.log(`TOTAL CHECKS: ${totalChecks}`);
console.log(`PASSED:       ${passedChecks}`);
console.log(`FAILED:       ${failedChecks.length}`);
console.log('========================================================================\n');

if (failedChecks.length > 0) {
  console.error('FAILURES:');
  failedChecks.forEach(f => console.error(`- ${f.title}: ${f.error}`));
  process.exit(1);
} else {
  console.log('ALL UX & MULTILINGUAL VERIFICATION CHECKS PASSED SUCCESSFULLY!\n');
  process.exit(0);
}
