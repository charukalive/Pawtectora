let admin;
try {
  admin = require('firebase-admin');
} catch (error) {
  admin = require('../functions/node_modules/firebase-admin');
}

const PRODUCTION_PROJECT_ID = 'pawtectora-b072c';
const LOCAL_PROJECT_ID = 'demo-pawtectora';
const AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';

// 1. Strict safety guard: NEVER run against production!
const requestedProject = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
if (requestedProject === PRODUCTION_PROJECT_ID) {
  console.error('FATAL: Refusing to run setup-local-admin.js against production project!');
  process.exit(1);
}

// 2. Strict safety guard: MUST connect to localhost / 127.0.0.1 Auth emulator!
if (!AUTH_EMULATOR_HOST.includes('127.0.0.1') && !AUTH_EMULATOR_HOST.includes('localhost')) {
  console.error(`FATAL: setup-local-admin.js requires local Auth emulator host (got: ${AUTH_EMULATOR_HOST}).`);
  process.exit(1);
}

process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
process.env.FIREBASE_PROJECT_ID = LOCAL_PROJECT_ID;

if (!admin.apps.length) {
  admin.initializeApp({ projectId: LOCAL_PROJECT_ID });
}

const auth = admin.auth();

const DEFAULT_ADMIN_EMAIL = 'admin@pawtectora.local';
const DEFAULT_ADMIN_PASSWORD = 'LocalAdmin123!';

async function setupLocalAdmin() {
  console.log(`Targeting Auth Emulator at http://${AUTH_EMULATOR_HOST} (project: ${LOCAL_PROJECT_ID})...`);

  // Verify emulator is actually responding
  let user;
  try {
    user = await auth.getUserByEmail(DEFAULT_ADMIN_EMAIL);
    console.log(`Found existing local emulator user: ${user.email} (${user.uid})`);
    await auth.updateUser(user.uid, {
      password: DEFAULT_ADMIN_PASSWORD
    });
  } catch (err) {
    if (err.code === 'auth/user-not-found') {
      console.log(`Creating new local emulator user: ${DEFAULT_ADMIN_EMAIL}...`);
      user = await auth.createUser({
        email: DEFAULT_ADMIN_EMAIL,
        password: DEFAULT_ADMIN_PASSWORD,
        displayName: 'Local Pawtectora Admin'
      });
    } else {
      console.error(`Failed to connect to Auth Emulator at ${AUTH_EMULATOR_HOST}. Is it running?`);
      console.error(`Start the emulators with: npm run emulators`);
      throw err;
    }
  }

  // Assign admin claim
  await auth.setCustomUserClaims(user.uid, { admin: true });
  const verifiedUser = await auth.getUser(user.uid);

  console.log('\n=============================================================');
  console.log('   PAWTECTORA LOCAL EMULATOR ADMINISTRATOR READY');
  console.log('=============================================================');
  console.log(`Environment:      LOCAL AUTH EMULATOR (127.0.0.1:9099)`);
  console.log(`Firebase Project: ${LOCAL_PROJECT_ID}`);
  console.log(`UID:              ${verifiedUser.uid}`);
  console.log(`Email:            ${verifiedUser.email}`);
  console.log(`Password:         ${DEFAULT_ADMIN_PASSWORD}`);
  console.log(`Claims:           ${JSON.stringify(verifiedUser.customClaims)}`);
  console.log('-------------------------------------------------------------');
  console.log(`Use these credentials to sign in at:`);
  console.log(`  http://localhost:8000/web/admin.html`);
  console.log('=============================================================\n');
}

setupLocalAdmin()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Local admin setup failed:', err.message || err);
    process.exit(1);
  });
