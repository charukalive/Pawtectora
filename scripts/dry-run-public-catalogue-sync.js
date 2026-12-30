let admin;
try {
  admin = require('firebase-admin');
} catch (error) {
  admin = require('../functions/node_modules/firebase-admin');
}

const APP_ID = 'pawtectora-app';
const PRODUCTION_PROJECT_ID = 'pawtectora-b072c';
const PRIVATE_COLLECTION = `artifacts/${APP_ID}/public/data/products`;
const PUBLIC_COLLECTION = `artifacts/${APP_ID}/public/data/publicProducts`;
const { buildCatalogueEligibility, getEligibility, hasValidImageReference, sanitizeImageReference } = require('../functions/catalogue');

function comparableProduct(product) {
  return JSON.stringify({
    id: product.id,
    name: product.name,
    price: product.price,
    category: product.category,
    image: product.image,
    description: product.description,
    published: product.published,
    stock: product.stock,
    archived: Boolean(product.archived)
  });
}

async function compareCatalogue(db) {
  const root = db.collection('artifacts').doc(APP_ID).collection('public').doc('data');
  const [privateSnapshot, publicSnapshot] = await Promise.all([
    root.collection('products').get(),
    root.collection('publicProducts').get()
  ]);

  const eligibility = buildCatalogueEligibility(privateSnapshot.docs);
  const desired = new Map(eligibility.eligible.map((record) => [record.id, record.safeProduct]));
  const eligibilityRecords = privateSnapshot.docs.map(getEligibility);
  const productReview = privateSnapshot.docs.map((productDoc) => {
    const record = eligibilityRecords.find((eligibilityRecord) => eligibilityRecord.id === productDoc.id);
    const product = record.product;
    const image = String(product.image || '').trim();
    const imageStatus = !image ? 'missing' : hasValidImageReference(image) ? 'valid' : 'invalid';
    const nonImageReasons = record.reasons.filter((reason) => !['missing-image', 'invalid-image'].includes(reason));
    const reviewGroup = imageStatus !== 'valid'
      ? 'needs-images'
      : nonImageReasons.length === 1 && nonImageReasons[0] === 'unpublished'
        ? 'could-publish-after-approval'
        : 'needs-other-corrections';
    return {
      productId: productDoc.id,
      name: typeof product.name === 'string' ? product.name : '',
      priceLkr: Number.isFinite(Number(product.price)) ? Number(product.price) : null,
      category: String(product.category || 'Essentials'),
      stock: Number(product.stock || 0),
      published: product.published === true,
      archived: product.archived === true,
      imageStatus,
      imageReference: sanitizeImageReference(image),
      validImageReference: imageStatus === 'valid',
      eligibilityReasons: record.reasons,
      reviewGroup
    };
  }).sort((left, right) => left.productId.localeCompare(right.productId));

  const existing = new Map(publicSnapshot.docs.map((doc) => [doc.id, { id: doc.id, ...doc.data() }]));
  const result = {
    projectId: process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID,
    privateProductCount: eligibility.totalPrivateProducts,
    publishedProducts: eligibility.publishedProducts,
    unpublishedProducts: eligibility.unpublishedProducts,
    archivedProducts: eligibility.archivedProducts,
    eligibleProducts: eligibility.eligibleProducts,
    ineligibleProducts: eligibility.ineligibleProducts,
    eligibleProductIds: eligibility.eligibleIds,
    ineligibleProductsByReason: eligibility.reasonGroups,
    ineligibleProductDetails: eligibility.ineligible,
    productReview,
    reviewGroups: {
      couldPublishAfterApproval: productReview.filter((product) => product.reviewGroup === 'could-publish-after-approval').map((product) => product.productId),
      needsImages: productReview.filter((product) => product.reviewGroup === 'needs-images').map((product) => product.productId),
      needsOtherCorrections: productReview.filter((product) => product.reviewGroup === 'needs-other-corrections').map((product) => product.productId)
    },
    publicProductCount: publicSnapshot.size,
    create: [],
    update: [],
    skip: [],
    remove: []
  };

  for (const [productId, product] of desired) {
    const current = existing.get(productId);
    if (!current) {
      result.create.push(productId);
    } else if (comparableProduct(current) === comparableProduct(product)) {
      result.skip.push(productId);
    } else {
      result.update.push(productId);
    }
  }

  for (const productId of existing.keys()) {
    if (!desired.has(productId)) {
      result.remove.push(productId);
    }
  }

  return {
    ...result,
    counts: {
      create: result.create.length,
      update: result.update.length,
      skip: result.skip.length,
      remove: result.remove.length
    },
    writesPerformed: 0
  };
}

async function main() {
  const args = process.argv.slice(2);
  const projectIndex = args.indexOf('--project');
  const projectId = projectIndex >= 0 ? args[projectIndex + 1] : process.env.FIREBASE_PROJECT_ID;
  const allowProductionReadOnly = args.includes('--allow-production-read-only');
  const emulatorMode = args.includes('--emulator');

  if (!projectId || projectId.startsWith('<') || (projectId === 'demo-pawtectora' && !emulatorMode)) {
    throw new Error('An explicit non-placeholder Firebase project ID is required. Use --project <project-id>.');
  }
  if (projectId === PRODUCTION_PROJECT_ID && !allowProductionReadOnly) {
    throw new Error('Production project refused by default. Add --allow-production-read-only only after explicit approval.');
  }

  process.env.FIREBASE_PROJECT_ID = projectId;
  if (!admin.apps.length) {
    admin.initializeApp({ projectId });
  }

  const result = await compareCatalogue(admin.firestore());
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  compareCatalogue,
  PRIVATE_COLLECTION,
  PUBLIC_COLLECTION
};
