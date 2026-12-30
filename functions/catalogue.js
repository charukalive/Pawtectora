const SUPPORTED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const BRAND_LOGO_FALLBACK = './assets/logo.svg';

function isBrandLogoFallback(value) {
  const image = String(value || '').trim();
  return (
    image === BRAND_LOGO_FALLBACK || 
    image === 'assets/logo.svg' || 
    image === './assets/logo.png' || 
    image === 'assets/logo.png' || 
    image === ''
  );
}

function roundMoney(value) {
  return Number((Number(value) || 0).toFixed(2));
}

function hasValidPrice(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return false;
  }
  const price = Number(value);
  return Number.isFinite(price) && price > 0;
}

function isLocalPlaceholderImage(value) {
  const image = String(value || '').trim();
  if (!image) return false;
  if (isBrandLogoFallback(image)) return false;
  return image.startsWith('./assets/') || image.startsWith('assets/');
}

function hasValidImageReference(value) {
  const image = String(value || '').trim();
  if (!image || image.startsWith('data:') || image.includes('\\') || image.includes('..')) {
    return false;
  }

  try {
    const url = new URL(image);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return false;
    }
    return SUPPORTED_IMAGE_EXTENSIONS.has(new URL(url).pathname.toLowerCase().replace(/^.*(\.[^.]+)$/, '$1'));
  } catch (error) {
    if (!image.startsWith('./assets/') && !image.startsWith('assets/')) {
      return false;
    }
    const extension = image.toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
    return SUPPORTED_IMAGE_EXTENSIONS.has(extension);
  }
}

function isGenuineImageReference(value) {
  const image = String(value || '').trim();
  if (!hasValidImageReference(image) || isLocalPlaceholderImage(image)) {
    return false;
  }
  try {
    const url = new URL(image);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return false;
    }
    if (url.protocol === 'https:') {
      return true;
    }
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return true;
    }
    return false;
  } catch (error) {
    return false;
  }
}

function sanitizeImageReference(value) {
  const image = String(value || '').trim();
  if (!image) return '';
  try {
    const url = new URL(image);
    if (['http:', 'https:'].includes(url.protocol)) {
      return `${url.origin}${url.pathname}`;
    }
  } catch (error) {
    return image;
  }
  return '[redacted image reference]';
}

function getEligibility(productDoc) {
  const product = productDoc.data() || {};
  const reasons = [];
  const name = typeof product.name === 'string' ? product.name.trim() : '';
  const price = Number(product.price);
  const image = String(product.image || '').trim();
  const imageApproved = product.imageApproved === true;

  if (product.published !== true) reasons.push('unpublished');
  if (product.archived === true) reasons.push('archived');
  if (!name) reasons.push('missing-name');
  if (!hasValidPrice(product.price)) reasons.push('invalid-price');

  const usingLogoFallback = isBrandLogoFallback(image);

  if (usingLogoFallback) {
    // Brand logo fallback is recognized for products lacking genuine photos.
    // It is never falsely labeled as genuine or given imageApproved: true.
  } else {
    if (!image) {
      reasons.push('missing-image');
    } else if (!hasValidImageReference(image)) {
      reasons.push('invalid-image');
    } else if (isLocalPlaceholderImage(image)) {
      reasons.push('placeholder-image');
    } else if (!isGenuineImageReference(image)) {
      reasons.push('unapproved-image-host');
    }

    if (!imageApproved) {
      reasons.push('unapproved-image');
    }
  }

  const safeImage = usingLogoFallback ? BRAND_LOGO_FALLBACK : image;

  return {
    id: productDoc.id,
    product,
    eligible: reasons.length === 0,
    reasons,
    safeProduct: reasons.length === 0 ? {
      id: productDoc.id,
      name,
      price: roundMoney(price),
      category: String(product.category || 'Essentials'),
      image: safeImage,
      description: String(product.description || ''),
      published: true,
      stock: Number(product.stock || 0),
      archived: false,
      imageApproved: usingLogoFallback ? false : true,
      colours: Array.isArray(product.colours)
        ? [...new Set(product.colours.map((c) => String(c).trim()).filter(Boolean))]
        : (typeof product.colours === 'string' && product.colours.trim()
          ? [...new Set(product.colours.split(',').map((c) => c.trim()).filter(Boolean))]
          : (Array.isArray(product.colors)
            ? [...new Set(product.colors.map((c) => String(c).trim()).filter(Boolean))]
            : (typeof product.colors === 'string' && product.colors.trim()
              ? [...new Set(product.colors.split(',').map((c) => c.trim()).filter(Boolean))]
              : [])))
    } : null
  };
}

function buildCatalogueEligibility(productDocs) {
  const records = productDocs.map(getEligibility);
  const eligible = records.filter((record) => record.eligible);
  const ineligible = records.filter((record) => !record.eligible);
  const reasonGroups = {};

  for (const record of ineligible) {
    for (const reason of record.reasons) {
      if (!reasonGroups[reason]) reasonGroups[reason] = [];
      reasonGroups[reason].push(record.id);
    }
  }

  return {
    totalPrivateProducts: records.length,
    publishedProducts: records.filter((record) => record.product.published === true).length,
    unpublishedProducts: records.filter((record) => record.product.published !== true).length,
    archivedProducts: records.filter((record) => record.product.archived === true).length,
    eligibleProducts: eligible.length,
    ineligibleProducts: ineligible.length,
    eligibleIds: eligible.map((record) => record.id),
    ineligible: ineligible.map((record) => ({ id: record.id, reasons: record.reasons })),
    reasonGroups,
    eligible
  };
}

const FIRESTORE_BATCH_LIMIT = 400;

async function commitBatchedWrites(db, operations, batchSize = FIRESTORE_BATCH_LIMIT) {
  if (!Array.isArray(operations) || operations.length === 0) {
    return 0;
  }
  const effectiveLimit = Math.max(1, Math.min(Number(batchSize) || FIRESTORE_BATCH_LIMIT, 450));
  let committed = 0;
  for (let i = 0; i < operations.length; i += effectiveLimit) {
    const chunk = operations.slice(i, i + effectiveLimit);
    const batch = db.batch();
    for (const op of chunk) {
      if (op.type === 'set') {
        batch.set(op.ref, op.data);
      } else if (op.type === 'delete') {
        batch.delete(op.ref);
      } else {
        throw new Error(`Unsupported batch operation type: ${op.type}`);
      }
    }
    await batch.commit();
    committed += chunk.length;
  }
  return committed;
}

async function rebuildPublicProductCatalogue(db, appIdOrOptions = 'pawtectora-app', maybeOptions = {}) {
  if (!db || typeof db.collection !== 'function') {
    throw new Error('A valid Firestore database instance is required to rebuild the public catalogue.');
  }

  let appId = 'pawtectora-app';
  let options = maybeOptions;
  if (typeof appIdOrOptions === 'string') {
    appId = appIdOrOptions;
  } else if (appIdOrOptions && typeof appIdOrOptions === 'object') {
    options = appIdOrOptions;
  }

  const batchSize = options.batchSize;
  const root = db.collection('artifacts').doc(appId).collection('public').doc('data');
  const privateCollection = root.collection('products');
  const publicCollection = root.collection('publicProducts');

  // 1. Read source-of-truth private products and validate / project eligible records first in memory.
  // This fails safe: if any read or validation error occurs, NO writes or deletes have been performed.
  const privateSnapshot = await privateCollection.get();
  const eligibility = buildCatalogueEligibility(privateSnapshot.docs);
  const safeProducts = eligibility.eligible.map((record) => record.safeProduct);

  // Pre-mutation validation hook: allows callers or tests to enforce invariants before any modifications.
  if (typeof options.validate === 'function') {
    await options.validate({
      eligibility,
      safeProducts,
      privateSnapshot
    });
  }

  const desiredEligibleMap = new Map(safeProducts.map((p) => [p.id, p]));

  // 2. Read existing derived public records to identify stale documents.
  const publicSnapshot = await publicCollection.get();

  // 3. Upsert eligible records FIRST (batched to respect Firestore limits).
  // Products that are still eligible are updated, NEVER deleted.
  if (safeProducts.length > 0) {
    const upsertOps = safeProducts.map((product) => ({
      type: 'set',
      ref: publicCollection.doc(product.id),
      data: product
    }));
    await commitBatchedWrites(db, upsertOps, batchSize);
  }

  // 4. Delete stale derived records that are no longer eligible.
  // Records corresponding to products that are still eligible are preserved and never deleted.
  const staleDocs = publicSnapshot.docs.filter((doc) => !desiredEligibleMap.has(doc.id));
  if (staleDocs.length > 0) {
    const deleteOps = staleDocs.map((doc) => ({
      type: 'delete',
      ref: doc.ref
    }));
    await commitBatchedWrites(db, deleteOps, batchSize);
  }

  return safeProducts;
}

module.exports = {
  BRAND_LOGO_FALLBACK,
  buildCatalogueEligibility,
  commitBatchedWrites,
  getEligibility,
  hasValidImageReference,
  hasValidPrice,
  isBrandLogoFallback,
  isGenuineImageReference,
  isLocalPlaceholderImage,
  rebuildPublicProductCatalogue,
  sanitizeImageReference
};
