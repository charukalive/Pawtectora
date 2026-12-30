const admin = require('../functions/node_modules/firebase-admin');

admin.initializeApp({ projectId: 'pawtectora-b072c' });

admin.auth().getUser('m7CvbOY0w0M9MyKJgLnYXaP8jxG3')
  .then(user => {
    console.log(JSON.stringify({
      email: user.email,
      emailVerified: user.emailVerified,
      customClaims: user.customClaims || {}
    }, null, 2));
  })
  .catch(error => {
    console.error(`${error.code}: ${error.message}`);
    process.exitCode = 1;
  });
