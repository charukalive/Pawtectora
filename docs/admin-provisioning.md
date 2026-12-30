# First administrator provisioning

This project uses Firebase custom claims as the trusted admin authorization mechanism. Do not grant admin roles in browser code.

## Recommended process

1. Create a real Firebase Auth user for the first administrator in the Firebase Console or through a secure backend script.
2. Sign in once with that user to confirm the account exists.
3. Use a local server-side script with a Firebase Admin SDK service account to grant the custom claim. The script requires an explicit project and refuses production unless the confirmation flag is present:

```bash
export GOOGLE_APPLICATION_CREDENTIALS="./service-account.json"
node scripts/provision-admin.js --project <firebase-project-id> --uid <firebase-user-uid>
```

For the production project, the reviewed command must be explicitly approved before adding `--confirm-production`:

```bash
node scripts/provision-admin.js \
  --project pawtectora-b072c \
  --uid <firebase-user-uid> \
  --confirm-production
```

4. Confirm the claim in the backend by checking `request.auth.token.admin === true`.
5. Never allow a client or a normal user to add `admin: true` to their own token.

## Required production safeguards

- Keep service-account credentials outside the browser.
- Never rely on the Admin SDK default project; always pass `--project`.
- Restrict the Firebase service account to the minimum project permissions required.
- Only provision the first admin through a secure server or administrative workflow.
- Audit claims removal or rotation when staff roles change.
