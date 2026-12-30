const fs = require('fs');

function checkFile(filePath) {
  const html = fs.readFileSync(filePath, 'utf8');
  const scripts = [];
  const scriptRegex = /<script(?:\s+type="text\/babel")?[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    if (match[1].trim()) scripts.push(match[1]);
  }

  for (let idx = 0; idx < scripts.length; idx++) {
    const code = scripts[idx];
    const jsxTags = new Set();
    const tagRegex = /<([A-Z][a-zA-Z0-9_]*)/g;
    let m;
    while ((m = tagRegex.exec(code)) !== null) {
      jsxTags.add(m[1]);
    }

    const missing = [];
    for (const tag of jsxTags) {
      if (['React', 'ReactDOM'].includes(tag)) continue;
      const defRegex = new RegExp('(const|function|var|let)\\s+' + tag + '\\b');
      if (!defRegex.test(code)) {
        missing.push(tag);
      }
    }

    console.log(`[${filePath} script #${idx + 1}] JSX tags (${jsxTags.size}):`, Array.from(jsxTags).join(', '));
    if (missing.length > 0) {
      console.error(`ERROR: Missing JSX component definitions in ${filePath}:`, missing);
      return false;
    }
  }
  return true;
}

const okIndex = checkFile('web/index.html');
const okAdmin = checkFile('web/admin.html');
const okEditor = checkFile('web/product-editor.html');

if (okIndex && okAdmin && okEditor) {
  console.log('\n[PASS] All JSX components are fully defined across all web templates!');
  process.exit(0);
} else {
  process.exit(1);
}
