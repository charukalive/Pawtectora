const fs = require('node:fs');
const path = require('node:path');

const configPath = process.argv[2] || process.env.PAWTECTORA_STAGING_CONFIG;
const productionProjectId = 'pawtectora-b072c';

if (!configPath) {
  console.error('Usage: node scripts/validate-staging-config.js <path-to-staging-config.json>');
  process.exit(1);
}

const resolvedPath = path.resolve(configPath);
if (!fs.existsSync(resolvedPath)) {
  console.error(`Staging config not found: ${resolvedPath}`);
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
const required = ['projectId', 'authDomain', 'storageBucket', 'messagingSenderId', 'appId', 'functionsRegion'];
const missing = required.filter((key) => !String(config[key] || '').trim() || String(config[key]).includes('<'));

if (missing.length > 0) {
  console.error(`Incomplete staging config. Missing or placeholder fields: ${missing.join(', ')}`);
  process.exit(1);
}
if (config.projectId === productionProjectId) {
  console.error('Refusing to use the production Firebase project as staging.');
  process.exit(1);
}

console.log(`Validated non-production staging project: ${config.projectId}`);
console.log(`Functions region: ${config.functionsRegion}`);
