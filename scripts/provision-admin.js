let admin;
try {
  admin = require('firebase-admin');
} catch (error) {
  admin = require('../functions/node_modules/firebase-admin');
}

const PRODUCTION_PROJECT_ID = 'pawtectora-b072c';
const args = process.argv.slice(2);
const projectIndex = args.indexOf('--project');
const uidIndex = args.indexOf('--uid');
const projectId = projectIndex >= 0 ? args[projectIndex + 1] : '';
const uid = uidIndex >= 0 ? args[uidIndex + 1] : '';
const confirmProduction = args.includes('--confirm-production');

if (!projectId || projectId.startsWith('<')) {
  throw new Error('Explicit --project <firebase-project-id> is required.');
}
if (!uid) {
  throw new Error('Explicit --uid <firebase-auth-uid> is required.');
}
if (projectId === PRODUCTION_PROJECT_ID && !confirmProduction) {
  throw new Error('Production claim assignment refused. Add --confirm-production only after explicit approval.');
}

admin.initializeApp({ projectId });

admin.auth().setCustomUserClaims(uid, { admin: true })
  .then(() => console.log(`Admin claim assigned in ${projectId} for UID ${uid}.`))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
