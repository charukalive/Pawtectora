const fs = require('fs');
const path = require('path');
const parser = require('../functions/node_modules/@babel/parser');

const files = [
  path.resolve(__dirname, '..', 'web', 'admin.html'),
  path.resolve(__dirname, '..', 'web', 'index.html'),
  path.resolve(__dirname, '..', 'web', 'product-editor.html'),
  path.resolve(__dirname, '..', 'web', 'maintenance.html')
];

let allPassed = true;

for (const file of files) {
  if (!fs.existsSync(file)) continue;
  const content = fs.readFileSync(file, 'utf8');
  const relPath = path.relative(path.resolve(__dirname, '..'), file);
  
  const regex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let scriptIndex = 0;
  let scriptErrors = 0;

  while ((match = regex.exec(content)) !== null) {
    const fullTag = match[0];
    const scriptBody = match[1].trim();

    // Skip external script tags with src
    if (/<script\b[^>]*\bsrc\s*=/i.test(fullTag)) continue;
    // Skip importmap
    if (/type\s*=\s*["']importmap["']/i.test(fullTag)) continue;
    // Skip empty inline scripts
    if (!scriptBody) continue;

    scriptIndex++;
    try {
      parser.parse(scriptBody, {
        sourceType: 'module',
        plugins: ['jsx']
      });
      console.log(`[PASS] ${relPath} (script #${scriptIndex}) parsed with 0 syntax errors.`);
    } catch (err) {
      console.error(`[FAIL] ${relPath} (script #${scriptIndex}) SYNTAX ERROR at line ${err.loc?.line}, col ${err.loc?.column}: ${err.message}`);
      scriptErrors++;
      allPassed = false;
    }
  }

  if (scriptIndex === 0) {
    console.log(`[INFO] ${relPath}: No inline JS/Babel scripts to validate.`);
  }
}

if (!allPassed) {
  console.error('\nBabel parsing validation FAILED on one or more files.');
  process.exit(1);
} else {
  console.log('\nAll web inline scripts parsed and validated successfully with 0 errors!');
}
