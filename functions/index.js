const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const crypto = require('node:crypto');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const {
  BRAND_LOGO_FALLBACK,
  buildCatalogueEligibility,
  isBrandLogoFallback,
  isGenuineImageReference,
  isLocalPlaceholderImage,
  rebuildPublicProductCatalogue
} = require('./catalogue');

const PRODUCTION_PROJECT_ID = 'pawtectora-b072c';
const runtimeProjectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID;
if (!runtimeProjectId) {
  throw new Error('FIREBASE_PROJECT_ID or GCLOUD_PROJECT must be set; refusing to use an implicit project.');
}

if (runtimeProjectId === PRODUCTION_PROJECT_ID) {
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  }
} else if ((process.env.FUNCTIONS_EMULATOR === 'true' || runtimeProjectId.startsWith('demo-')) && !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
}

if (!admin.apps.length) {
  admin.initializeApp({
    projectId: runtimeProjectId
  });
}

const APP_ID = 'pawtectora-app';
const PRODUCTS_PATH = `artifacts/${APP_ID}/public/data/products`;
const PUBLIC_PRODUCTS_PATH = `artifacts/${APP_ID}/public/data/publicProducts`;
const CUSTOMERS_PATH = `artifacts/${APP_ID}/public/data/customers`;
const ORDERS_PATH = `artifacts/${APP_ID}/public/data/orders`;
const ORDER_ATTEMPTS_PATH = `artifacts/${APP_ID}/public/data/orderAttempts`;
const DELIVERY_FEE = 350;
const FREE_DELIVERY_THRESHOLD = 5000;
const SALE_STATUSES = ['confirmed', 'packing', 'prepared', 'packed', 'dispatched', 'delivered', 'completed'];

function normalizePhone(value) {
  return String(value || '').replace(/\D+/g, '');
}

function roundMoney(value) {
  return Number((Number(value) || 0).toFixed(2));
}

function isSameMoney(a, b) {
  return Math.abs(roundMoney(a) - roundMoney(b)) < 0.01;
}

function idempotencyKeyFromRequest(data) {
  return String(data?.idempotencyKey || '').trim() || `guest-order-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createOrderId() {
  return `ORD-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

function createCustomerId() {
  return `CUST-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

function createAccessToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashAccessToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function getStatusRateLimitKey(request, orderId) {
  const source = request?.rawRequest?.ip || request?.auth?.uid || 'anonymous';
  return crypto.createHash('sha256').update(`${source}:${orderId}`).digest('hex');
}

async function enforceStatusRateLimit(db, request, orderId) {
  const ref = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orderStatusRateLimits').doc(getStatusRateLimitKey(request, orderId));
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const current = snapshot.exists ? snapshot.data() : {};
    const windowStartedAt = Number(current.windowStartedAt || now);
    const count = now - windowStartedAt >= windowMs ? 0 : Number(current.count || 0);
    if (count >= 10) {
      throw new HttpsError('resource-exhausted', 'Too many order-status attempts. Please try again later.');
    }
    tx.set(ref, { windowStartedAt: count === 0 ? now : windowStartedAt, count: count + 1, updatedAt: FieldValue.serverTimestamp() });
  });
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validateCustomerDetails(raw) {
  const email = normalizeEmail(raw.email || raw.customerEmail);
  const city = String(raw.city || '').trim();
  const deliveryInstructions = String(raw.deliveryInstructions || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpsError('invalid-argument', 'A valid email address is required.');
  }
  if (!city) {
    throw new HttpsError('invalid-argument', 'City or town is required.');
  }
  return { email, city, deliveryInstructions };
}

function normalizeOrderStatus(value, fallback = 'pending') {
  const status = String(value || fallback).trim().toLowerCase();
  const allowed = ['pending', 'awaiting_confirmation', 'confirmed', 'packing', 'prepared', 'packed', 'dispatched', 'delivered', 'completed', 'returned', 'cancelled'];
  if (!allowed.includes(status)) {
    throw new HttpsError('invalid-argument', `Unsupported order status: ${status}.`);
  }
  return status;
}

function normalizePaymentStatus(value, fallback = 'unpaid') {
  const status = String(value || fallback).trim().toLowerCase();
  const allowed = ['unpaid', 'paid', 'cancelled'];
  if (!allowed.includes(status)) {
    throw new HttpsError('invalid-argument', `Unsupported payment status: ${status}.`);
  }
  return status;
}

function normalizeOrderType(value, fallback = 'online') {
  const type = String(value || fallback).trim().toLowerCase();
  if (!['online', 'whatsapp'].includes(type)) {
    throw new HttpsError('invalid-argument', `Unsupported order type: ${type}.`);
  }
  return type;
}

function aggregateItems(items) {
  const aggregated = new Map();
  for (const item of items) {
    const productId = String(item.productId || '').trim();
    const qty = Number(item.qty || 0);
    const selectedColour = String(item.selectedColour || item.colour || '').trim();
    if (!productId || !Number.isInteger(qty) || qty <= 0) {
      throw new HttpsError('invalid-argument', 'Each order item requires a product ID and positive integer quantity.');
    }
    const key = selectedColour ? `${productId}___${selectedColour}` : productId;
    const existing = aggregated.get(key);
    if (existing) {
      existing.qty += qty;
    } else {
      aggregated.set(key, {
        productId,
        name: String(item.name || ''),
        price: roundMoney(item.unitPrice ?? item.price ?? 0),
        qty,
        ...(selectedColour ? { selectedColour } : {})
      });
    }
  }
  return [...aggregated.values()];
}

function orderItemsMatch(leftItems, rightItems) {
  const normalize = (items) => (Array.isArray(items) ? items : []).map((item) => ({
    productId: String(item.productId || '').trim(),
    name: String(item.name || ''),
    price: roundMoney(item.price || item.unitPrice || 0),
    qty: Number(item.qty || 0),
    selectedColour: String(item.selectedColour || item.colour || '').trim()
  }));
  return JSON.stringify(normalize(leftItems)) === JSON.stringify(normalize(rightItems));
}

function canonicalPhone(value) {
  const digits = normalizePhone(value);
  if (digits.startsWith('94') && digits.length === 11) return `0${digits.slice(2)}`;
  return digits;
}

function isPickupOrder(raw, address) {
  const method = String(raw?.deliveryMethod || '').trim().toLowerCase();
  if (method === 'pickup' || method === 'store_pickup' || method === 'store pickup') return true;
  return /store pickup/i.test(String(address || ''));
}

function calculateDeliveryCharge(subtotal, raw, address) {
  if (isPickupOrder(raw, address)) return 0;
  return roundMoney(subtotal) >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
}

function formatOrderNumberLabel(orderNumber) {
  return String(orderNumber).padStart(4, '0');
}

function orderCounterRef(db) {
  return db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('counters').doc('orderNumber');
}

// One-time base for the counter: if the counter doc does not exist yet, the
// first new number continues after the current order count (or highest
// existing order number, whichever is larger). After that the counter doc
// inside each creation transaction is the single source of truth.
async function prepareOrderNumberBase(db) {
  const counterSnap = await orderCounterRef(db).get();
  if (counterSnap.exists) return null;
  const ordersSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').select('orderNumber').get();
  let highest = 0;
  ordersSnap.forEach((doc) => { highest = Math.max(highest, Number(doc.data()?.orderNumber || 0)); });
  return Math.max(ordersSnap.size, highest);
}

function parseRequestedOrderNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new HttpsError('invalid-argument', 'Order number must contain digits only, for example 0001.');
  }
  const orderNumber = Number(text);
  if (!Number.isInteger(orderNumber) || orderNumber < 1 || orderNumber > 999999) {
    throw new HttpsError('invalid-argument', 'Order number must be between 1 and 999999.');
  }
  return orderNumber;
}

// Call inside a transaction after all other reads; writes the counter.
// A requested number is used as-is and the counter advances to at least it,
// so later auto numbers never collide with it.
async function assignOrderNumber(tx, db, baseIfCounterMissing, requestedOrderNumber = null) {
  const counterRef = orderCounterRef(db);
  const counterSnap = await tx.get(counterRef);
  const last = counterSnap.exists
    ? Number(counterSnap.data()?.lastOrderNumber || 0)
    : Number(baseIfCounterMissing || 0);
  const orderNumber = requestedOrderNumber || (last + 1);
  tx.set(counterRef, { lastOrderNumber: Math.max(last, orderNumber), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { orderNumber, orderNumberLabel: formatOrderNumberLabel(orderNumber) };
}

function itemsSignature(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => [
      String(item.productId || '').trim(),
      String(item.selectedColour || item.colour || '').trim().toLowerCase(),
      Number(item.qty || 0),
      roundMoney(item.price ?? item.unitPrice ?? 0)
    ].join('|'))
    .sort()
    .join(';');
}

function orderCreatedAtMs(order) {
  const value = order?.createdAt;
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

// Same phone, same items, same total within 24 hours, ignoring cancelled orders.
async function findDuplicateOrder(db, { phone, items, total }) {
  const canonical = canonicalPhone(phone);
  if (!canonical) return null;
  const variants = [...new Set([normalizePhone(phone), canonical, canonical.startsWith('0') ? `94${canonical.slice(1)}` : canonical])];
  const snapshot = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders')
    .where('phone', 'in', variants.slice(0, 10))
    .get();
  const signature = itemsSignature(items);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const doc of snapshot.docs) {
    const order = doc.data() || {};
    if (String(order.status || '').toLowerCase() === 'cancelled') continue;
    if (canonicalPhone(order.phone) !== canonical) continue;
    if (!isSameMoney(order.total || 0, total)) continue;
    if (itemsSignature(order.items) !== signature) continue;
    const createdMs = orderCreatedAtMs(order);
    if (createdMs && createdMs < cutoff) continue;
    return { orderId: order.orderId || doc.id, orderNumber: order.orderNumber || null, orderNumberLabel: order.orderNumberLabel || null };
  }
  return null;
}

async function assertAdmin(request) {
  if (!request || !request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  if (request.auth.token?.admin === true) {
    return;
  }

  throw new HttpsError('permission-denied', 'Admin authorization is required.');
}

function getDb() {
  return admin.firestore();
}

// rebuildPublicProductCatalogue is imported from ./catalogue and safely computes eligible products,
// upserts them before deleting stale entries, and handles batches within Firestore limits.

exports.getPublicProductCatalogue = onCall(async () => {
  const db = getDb();
  const snapshot = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').get();
  return {
    products: snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
  };
});

exports.syncPublicProductCatalogue = onCall(async (request) => {
  await assertAdmin(request);
  const db = getDb();
  const products = await rebuildPublicProductCatalogue(db);
  return {
    count: products.length,
    products
  };
});

exports.createProduct = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const payload = request?.data || {};
  const productId = String(payload.productId || payload.id || '').trim() || `PRD-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const name = String(payload.name || '').trim();
  const price = roundMoney(payload.price ?? 0);
  const cost = roundMoney(payload.cost ?? 0);
  const stock = Number(payload.stock ?? 0);
  const rawImage = String(payload.image || '').trim();
  const image = rawImage || BRAND_LOGO_FALLBACK;
  const isLogoFallback = isBrandLogoFallback(image);
  const published = Boolean(payload.published);
  const archived = Boolean(payload.archived);
  const imageApproved = isLogoFallback ? false : Boolean(payload.imageApproved);

  if (!name) {
    throw new HttpsError('invalid-argument', 'Product name is required.');
  }

  if (published) {
    if (archived) {
      throw new HttpsError('failed-precondition', 'Cannot publish an archived product.');
    }
    if (!isLogoFallback) {
      if (!imageApproved) {
        throw new HttpsError('failed-precondition', 'Cannot publish product without an approved genuine image.');
      }
      if (isLocalPlaceholderImage(image)) {
        throw new HttpsError('failed-precondition', 'Cannot publish product with local placeholder images.');
      }
      if (!isGenuineImageReference(image)) {
        throw new HttpsError('failed-precondition', 'Cannot publish product with an unverified or invalid image host.');
      }
    }
  }

  try {
    const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
    const existing = await productRef.get();
    const rawColours = Array.isArray(payload.colours)
      ? payload.colours
      : (Array.isArray(payload.colors) ? payload.colors : []);
    const colours = rawColours.map((c) => String(c || '').trim()).filter(Boolean);

    const nextProduct = {
      id: productId,
      name,
      price,
      cost,
      stock: Number.isFinite(stock) ? stock : 0,
      category: String(payload.category || 'Essentials'),
      image,
      description: String(payload.description || ''),
      colours,
      published,
      archived,
      imageApproved,
      updatedAt: FieldValue.serverTimestamp()
    };

    if (!existing.exists) {
      nextProduct.createdAt = FieldValue.serverTimestamp();
    }

    await productRef.set(nextProduct, { merge: true });
    const products = await rebuildPublicProductCatalogue(db);

    return {
      productId,
      product: { ...nextProduct, stock: Number(nextProduct.stock || 0) },
      products
    };
  } catch (err) {
    throw new HttpsError('internal', `CREATE_ERR: ${err.message}`);
  }
});

exports.updateProduct = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const payload = request?.data || {};
  const productId = String(payload.productId || payload.id || '').trim();
  if (!productId) {
    throw new HttpsError('invalid-argument', 'Product ID is required.');
  }

  const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
  const productSnap = await productRef.get();
  if (!productSnap.exists) {
    throw new HttpsError('not-found', 'Product not found.');
  }

  const existingProduct = productSnap.data() || {};
  const nextArchived = payload.archived !== undefined ? Boolean(payload.archived) : Boolean(existingProduct.archived);

  let nextPublished;
  if (nextArchived) {
    nextPublished = false;
  } else if (payload.published !== undefined) {
    nextPublished = Boolean(payload.published);
  } else {
    nextPublished = Boolean(existingProduct.published);
  }

  const rawImage = payload.image !== undefined ? String(payload.image || '').trim() : String(existingProduct.image || '').trim();
  const nextImage = rawImage || BRAND_LOGO_FALLBACK;
  const isLogoFallback = isBrandLogoFallback(nextImage);
  const nextImageApproved = isLogoFallback
    ? false
    : (payload.imageApproved !== undefined 
      ? Boolean(payload.imageApproved) 
      : Boolean(existingProduct.imageApproved));

  if (nextPublished) {
    if (nextArchived) {
      throw new HttpsError('failed-precondition', 'Cannot publish an archived product.');
    }
    if (!isLogoFallback) {
      if (!nextImageApproved) {
        throw new HttpsError('failed-precondition', 'Cannot publish product without an approved genuine image.');
      }
      if (isLocalPlaceholderImage(nextImage)) {
        throw new HttpsError('failed-precondition', 'Cannot publish product with local placeholder images.');
      }
      if (!isGenuineImageReference(nextImage)) {
        throw new HttpsError('failed-precondition', 'Cannot publish product with an unverified or invalid image host.');
      }
    }
  }

  const rawColours = payload.colours !== undefined
    ? (Array.isArray(payload.colours) ? payload.colours : [])
    : (payload.colors !== undefined
      ? (Array.isArray(payload.colors) ? payload.colors : [])
      : (existingProduct.colours || existingProduct.colors || []));
  const colours = Array.isArray(rawColours) ? rawColours.map((c) => String(c || '').trim()).filter(Boolean) : [];

  const patch = {
    name: String(payload.name || existingProduct.name || '').trim(),
    price: roundMoney(payload.price ?? existingProduct.price ?? 0),
    cost: roundMoney(payload.cost ?? existingProduct.cost ?? 0),
    stock: Number(payload.stock ?? existingProduct.stock ?? 0),
    category: String(payload.category || existingProduct.category || 'Essentials'),
    image: nextImage,
    description: String(payload.description ?? existingProduct.description ?? ''),
    colours,
    published: nextPublished,
    archived: nextArchived,
    imageApproved: nextImageApproved,
    updatedAt: FieldValue.serverTimestamp()
  };

  await productRef.update(patch);
  const products = await rebuildPublicProductCatalogue(db);

  return {
    productId,
    product: patch,
    products
  };
});

exports.archiveProduct = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const productId = String(request?.data?.productId || request?.data?.id || '').trim();
  if (!productId) {
    throw new HttpsError('invalid-argument', 'Product ID is required.');
  }

  const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
  const productSnap = await productRef.get();
  if (!productSnap.exists) {
    throw new HttpsError('not-found', 'Product not found.');
  }

  await productRef.update({
    archived: true,
    published: false,
    updatedAt: FieldValue.serverTimestamp()
  });

  const products = await rebuildPublicProductCatalogue(db);
  return {
    productId,
    archived: true,
    products
  };
});

exports.adjustProductStock = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const productId = String(request?.data?.productId || request?.data?.id || '').trim();
  const delta = Number(request?.data?.delta ?? 0);
  const reason = String(request?.data?.reason || 'manual-adjustment').trim() || 'manual-adjustment';

  if (!productId) {
    throw new HttpsError('invalid-argument', 'Product ID is required.');
  }
  if (!Number.isInteger(delta)) {
    throw new HttpsError('invalid-argument', 'Stock delta must be an integer.');
  }

  const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
  const productSnap = await productRef.get();
  if (!productSnap.exists) {
    throw new HttpsError('not-found', 'Product not found.');
  }

  const product = productSnap.data() || {};
  const previousStock = Number(product.stock || 0);
  const nextStock = previousStock + delta;
  if (nextStock < 0) {
    throw new HttpsError('failed-precondition', 'Stock cannot go below zero.');
  }

  await productRef.update({
    stock: nextStock,
    updatedAt: FieldValue.serverTimestamp()
  });

  const historyRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('stockHistory').doc(`${productId}-${Date.now()}`);
  await historyRef.set({
    productId,
    previousStock,
    delta,
    newStock: nextStock,
    reason,
    changedBy: request.auth.uid,
    changedAt: FieldValue.serverTimestamp()
  });

  const products = await rebuildPublicProductCatalogue(db);
  return {
    productId,
    previousStock,
    newStock: nextStock,
    delta,
    products
  };
});

exports.updateCustomerSatisfaction = onCall(async (request) => {
  await assertAdmin(request);

  const customerId = String(request?.data?.customerId || '').trim();
  const rating = String(request?.data?.rating || '').trim();
  if (!customerId || !rating) {
    throw new HttpsError('invalid-argument', 'Customer ID and rating are required.');
  }

  const db = getDb();
  const customerRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').doc(customerId);
  const customerSnap = await customerRef.get();
  if (!customerSnap.exists) {
    throw new HttpsError('not-found', 'Customer not found.');
  }

  await customerRef.update({
    satisfaction: rating,
    updatedAt: FieldValue.serverTimestamp()
  });

  return { customerId, satisfaction: rating };
});

exports.getAdminDashboardStats = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const [productsSnap, ordersSnap, customersSnap] = await Promise.all([
    db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').get(),
    db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').get(),
    db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').get()
  ]);

  const products = productsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const orders = ordersSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const today = new Date();
  const todayString = today.toISOString().slice(0, 10);

  const completedSales = orders.filter((order) => SALE_STATUSES.includes(String(order.status || '').toLowerCase()));
  const revenue = completedSales.reduce((sum, order) => sum + Number(order.total || 0), 0);
  const revenueToday = completedSales.filter((order) => {
    const dateValue = order.date || order.createdAt?.toDate?.() || order.createdAt;
    if (!dateValue) {
      return false;
    }
    return new Date(dateValue).toISOString().slice(0, 10) === todayString;
  }).reduce((sum, order) => sum + Number(order.total || 0), 0);

  return {
    totalProducts: products.length,
    totalOrders: orders.length,
    totalCustomers: customersSnap.size,
    totalRevenue: revenue,
    revenueToday,
    pendingOrders: orders.filter((order) => ['pending', 'awaiting_confirmation'].includes(String(order.status || '').toLowerCase())).length,
    whatsappRequests: orders.filter((order) => order.orderType === 'whatsapp' && order.status === 'awaiting_confirmation').length,
    completedSales: completedSales.length,
    cancelledOrders: orders.filter((order) => order.status === 'cancelled').length,
    lowStockCount: products.filter((product) => Number(product.stock || 0) <= 5).length,
    orders,
    products
  };
});

exports.createAdminOrder = onCall(async (request) => {
  await assertAdmin(request);

  const raw = request?.data || {};
  const db = getDb();
  const customerName = String(raw.customerName || '').trim();
  const customerPhone = normalizePhone(raw.phone);
  const customerAddress = String(raw.address || '').trim();
  const customerDetails = validateCustomerDetails(raw);
  const items = Array.isArray(raw.items) ? raw.items : [];

  if (!customerName || !customerPhone || !customerAddress || items.length === 0) {
    throw new HttpsError('invalid-argument', 'Customer details and at least one item are required.');
  }

  const requestedOrderNumber = parseRequestedOrderNumber(raw.requestedOrderNumber);
  const normalizedItems = aggregateItems(items);
  const subtotal = roundMoney(normalizedItems.reduce((sum, item) => sum + roundMoney(item.price * item.qty), 0));
  const discount = roundMoney(raw.discount || 0);
  const deliveryCharge = calculateDeliveryCharge(subtotal, raw, customerAddress);
  const total = roundMoney(subtotal + deliveryCharge - discount);

  if (raw.overrideDuplicate !== true) {
    const duplicate = await findDuplicateOrder(db, { phone: customerPhone, items: normalizedItems, total });
    if (duplicate) {
      throw new HttpsError('already-exists', `DUPLICATE_ORDER: A similar order (${duplicate.orderNumberLabel || duplicate.orderId}) for this phone, items and total was created in the last 24 hours. Save again with override to create it anyway.`);
    }
  }
  const orderNumberBase = await prepareOrderNumberBase(db);

  const customerQuery = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers')
    .where('phone', '==', customerPhone)
    .limit(1)
    .get();
  const existingCustomer = customerQuery.docs[0];
  const customerId = existingCustomer ? existingCustomer.id : createCustomerId();
  const customerRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').doc(customerId);
  const orderId = String(raw.orderId || createOrderId()).trim();
  const accessToken = createAccessToken();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);

  const productQuantities = new Map();
  for (const item of normalizedItems) {
    productQuantities.set(item.productId, (productQuantities.get(item.productId) || 0) + item.qty);
  }

  const result = await db.runTransaction(async (tx) => {
    // Firestore requires every transaction read before any write.
    const productReads = [];
    for (const [productId, qty] of productQuantities.entries()) {
      const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
      const productSnap = await tx.get(productRef);
      const currentStock = Number(productSnap.data()?.stock || 0);
      if (!productSnap.exists || currentStock < qty) {
        throw new HttpsError('failed-precondition', `Insufficient stock for product ${productId}.`);
      }
      productReads.push({ productRef, currentStock, qty });
    }
    if (requestedOrderNumber) {
      const takenSnap = await tx.get(
        db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders')
          .where('orderNumber', '==', requestedOrderNumber)
          .limit(1)
      );
      if (!takenSnap.empty) {
        throw new HttpsError('already-exists', `ORDER_NUMBER_TAKEN: Order number ${formatOrderNumberLabel(requestedOrderNumber)} is already used by another order. Choose a different number or leave it blank for auto.`);
      }
    }
    const { orderNumber, orderNumberLabel } = await assignOrderNumber(tx, db, orderNumberBase, requestedOrderNumber);
    for (const { productRef, currentStock, qty } of productReads) {
      tx.update(productRef, { stock: currentStock - qty, updatedAt: FieldValue.serverTimestamp() });
    }

    if (!existingCustomer) {
      tx.set(customerRef, {
        id: customerId,
        name: customerName,
        phone: customerPhone,
        email: customerDetails.email,
        city: customerDetails.city,
        address: customerAddress,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    } else {
      tx.update(customerRef, {
        name: customerName,
        email: customerDetails.email,
        city: customerDetails.city,
        address: customerAddress,
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    const payload = {
      orderId,
      orderNumber,
      orderNumberLabel,
      customerId,
      customerName,
      customerEmail: customerDetails.email,
      phone: customerPhone,
      city: customerDetails.city,
      address: customerAddress,
      deliveryInstructions: String(raw.deliveryInstructions || '').trim(),
      orderType: 'online',
      accessTokenHash: hashAccessToken(accessToken),
      items: normalizedItems.map((item) => ({
        productId: item.productId,
        name: item.name,
        price: roundMoney(item.price),
        qty: item.qty,
        ...(item.selectedColour ? { selectedColour: item.selectedColour } : {})
      })),
      subtotal,
      discount,
      deliveryCharge,
      deliveryMethod: isPickupOrder(raw, customerAddress) ? 'pickup' : 'delivery',
      total,
      status: normalizeOrderStatus(raw.status || 'pending'),
      paymentStatus: normalizePaymentStatus(raw.paymentStatus || 'unpaid'),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(orderRef, payload);
    const { accessTokenHash, createdAt, updatedAt, ...order } = payload;
    return order;
  });

  return { order: result, orderId, accessToken };
});

// Assigns order numbers to existing orders that do not have one yet,
// oldest first, continuing after the highest number already in use.
// Idempotent: a second run assigns 0.
exports.backfillOrderNumbers = onCall(async (request) => {
  await assertAdmin(request);
  const db = getDb();
  const ordersRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders');
  const [ordersSnap, counterSnap] = await Promise.all([
    ordersRef.select('orderNumber', 'orderNumberLabel', 'createdAt').get(),
    orderCounterRef(db).get()
  ]);

  let highest = counterSnap.exists ? Number(counterSnap.data()?.lastOrderNumber || 0) : 0;
  const missing = [];
  ordersSnap.forEach((doc) => {
    const order = doc.data() || {};
    const existing = Number(order.orderNumber || 0);
    if (existing > 0) {
      highest = Math.max(highest, existing);
    } else {
      missing.push({ ref: doc.ref, id: doc.id, createdMs: orderCreatedAtMs(order) });
    }
  });
  missing.sort((a, b) => (a.createdMs - b.createdMs) || a.id.localeCompare(b.id));

  if (missing.length === 0) {
    return { assignedCount: 0, firstOrderNumber: null, firstOrderNumberLabel: null, lastOrderNumber: null, lastOrderNumberLabel: null, totalOrders: ordersSnap.size };
  }

  let next = highest;
  const assignments = missing.map((entry) => {
    next += 1;
    return { ref: entry.ref, orderNumber: next, orderNumberLabel: formatOrderNumberLabel(next) };
  });

  for (let i = 0; i < assignments.length; i += 400) {
    const batch = db.batch();
    for (const assignment of assignments.slice(i, i + 400)) {
      batch.update(assignment.ref, {
        orderNumber: assignment.orderNumber,
        orderNumberLabel: assignment.orderNumberLabel,
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    await batch.commit();
  }
  await orderCounterRef(db).set(
    { lastOrderNumber: next, updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );

  const first = assignments[0];
  const lastAssignment = assignments[assignments.length - 1];
  return {
    assignedCount: assignments.length,
    firstOrderNumber: first.orderNumber,
    firstOrderNumberLabel: first.orderNumberLabel,
    lastOrderNumber: lastAssignment.orderNumber,
    lastOrderNumberLabel: lastAssignment.orderNumberLabel,
    totalOrders: ordersSnap.size
  };
});

exports.updateAdminOrder = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const orderId = String(request?.data?.orderId || '').trim();
  if (!orderId) {
    throw new HttpsError('invalid-argument', 'Order ID is required.');
  }

  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    throw new HttpsError('not-found', 'Order not found.');
  }

  const existingOrder = orderSnap.data() || {};
  if (request?.data?.items !== undefined && !orderItemsMatch(request.data.items, existingOrder.items)) {
    throw new HttpsError('failed-precondition', 'Order items cannot be edited after creation. Cancel this order and create a new order instead.');
  }
  const nextPayload = {
    ...existingOrder,
    customerName: String(request?.data?.customerName || existingOrder.customerName || '').trim(),
    customerEmail: normalizeEmail(request?.data?.customerEmail || existingOrder.customerEmail || ''),
    phone: normalizePhone(request?.data?.phone || existingOrder.phone || ''),
    city: String(request?.data?.city || existingOrder.city || '').trim(),
    address: String(request?.data?.address || existingOrder.address || '').trim(),
    deliveryInstructions: String(request?.data?.deliveryInstructions || existingOrder.deliveryInstructions || '').trim(),
    status: normalizeOrderStatus(request?.data?.status || existingOrder.status || 'pending'),
    paymentStatus: normalizePaymentStatus(request?.data?.paymentStatus || existingOrder.paymentStatus || 'unpaid'),
    orderType: normalizeOrderType(existingOrder.orderType || 'online'),
    items: Array.isArray(existingOrder.items) ? existingOrder.items : [],
    subtotal: roundMoney((Array.isArray(existingOrder.items) ? existingOrder.items : []).reduce((sum, item) => sum + roundMoney((item.price ?? item.unitPrice ?? 0) * Number(item.qty || 0)), 0) || existingOrder.subtotal || 0),
    discount: roundMoney(request?.data?.discount ?? existingOrder.discount ?? 0),
    updatedAt: FieldValue.serverTimestamp()
  };
  nextPayload.deliveryCharge = calculateDeliveryCharge(nextPayload.subtotal, { deliveryMethod: request?.data?.deliveryMethod || existingOrder.deliveryMethod }, nextPayload.address);
  nextPayload.deliveryMethod = isPickupOrder({ deliveryMethod: request?.data?.deliveryMethod || existingOrder.deliveryMethod }, nextPayload.address) ? 'pickup' : 'delivery';
  nextPayload.total = roundMoney(nextPayload.subtotal + nextPayload.deliveryCharge - nextPayload.discount);
  await orderRef.update(nextPayload);
  return { orderId, ...nextPayload };
});

exports.getAdminOrders = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const snapshot = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').get();
  return {
    orders: snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
  };
});

exports.getAdminCustomers = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const snapshot = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').get();
  return {
    customers: snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
  };
});

exports.getAdminProducts = onCall(async (request) => {
  await assertAdmin(request);

  const db = getDb();
  const snapshot = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').get();
  return {
    products: snapshot.docs.map((doc) => {
      const data = doc.data() || {};
      return {
        id: doc.id,
        ...data,
        price: Number(data.price || 0),
        cost: Number(data.cost || 0),
        stock: Number(data.stock || 0)
      };
    })
  };
});

exports.createGuestOrder = onCall(async (request) => {
  const raw = request?.data || {};
  const db = getDb();

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new HttpsError('invalid-argument', 'At least one order item is required.');
  }

  const customerName = String(raw.customerName || '').trim();
  const customerPhone = normalizePhone(raw.phone);
  const customerAddress = String(raw.address || '').trim();
  const customerDetails = validateCustomerDetails(raw);
  const orderTotal = roundMoney(raw.total || 0);
  const idempotencyKey = idempotencyKeyFromRequest(raw);
  const accessToken = createAccessToken();
  const accessTokenHash = hashAccessToken(accessToken);

  if (!customerName || !customerPhone || !customerAddress) {
    throw new HttpsError('invalid-argument', 'Customer name, phone number and full delivery address are required.');
  }

  const orderAttemptsRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orderAttempts').doc(idempotencyKey);
  const existingAttempt = await orderAttemptsRef.get();
  if (existingAttempt.exists) {
    return existingAttempt.data().result;
  }

  const normalizedItems = aggregateItems(raw.items);
  const privateProductsRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products');
  let subtotal = 0;

  // Aggregate required quantities per product ID for stock check
  const requiredQuantities = new Map();
  for (const item of normalizedItems) {
    requiredQuantities.set(item.productId, (requiredQuantities.get(item.productId) || 0) + item.qty);
  }

  const productDocsMap = new Map();
  for (const [productId, totalRequiredQty] of requiredQuantities.entries()) {
    const productDoc = await privateProductsRef.doc(productId).get();
    if (!productDoc.exists) {
      throw new HttpsError('not-found', `Product ${productId} does not exist.`);
    }

    const product = productDoc.data() || {};
    if (product.published !== true || product.archived === true) {
      throw new HttpsError('failed-precondition', `Product ${productId} is not available.`);
    }

    const currentStock = Number(product.stock || 0);
    if (totalRequiredQty > currentStock) {
      throw new HttpsError('failed-precondition', `Insufficient stock for product ${productId}.`);
    }

    productDocsMap.set(productId, {
      ref: productDoc.ref,
      productId,
      totalRequiredQty,
      currentStock,
      productData: product
    });
  }

  // Validate price and colour selection for each line item
  for (const item of normalizedItems) {
    const productInfo = productDocsMap.get(item.productId);
    const product = productInfo.productData;

    const serverPrice = roundMoney(product.price || 0);
    const submittedPrice = roundMoney(item.price || product.price || 0);
    if (!isSameMoney(serverPrice, submittedPrice)) {
      throw new HttpsError('invalid-argument', `Price mismatch for product ${item.productId}.`);
    }

    const availableColours = Array.isArray(product.colours)
      ? product.colours
      : (Array.isArray(product.colors) ? product.colors : []);
    const selectedColour = String(item.selectedColour || item.colour || '').trim();
    if (availableColours.length > 0) {
      if (!selectedColour) {
        throw new HttpsError('invalid-argument', `Please select an available colour for ${product.name || item.productId}.`);
      }
      const matchesColour = availableColours.some((c) => String(c).trim().toLowerCase() === selectedColour.toLowerCase());
      if (!matchesColour) {
        throw new HttpsError('invalid-argument', `Selected colour "${selectedColour}" is not available for ${product.name || item.productId}.`);
      }
    }

    subtotal += serverPrice * item.qty;
  }

  subtotal = roundMoney(subtotal);
  const deliveryCharge = calculateDeliveryCharge(subtotal, raw, customerAddress);
  const expectedTotal = roundMoney(subtotal + deliveryCharge);
  if (raw.total !== undefined && !isSameMoney(expectedTotal, orderTotal)) {
    throw new HttpsError('invalid-argument', 'Order total does not match the submitted items and delivery charge.');
  }
  const duplicate = await findDuplicateOrder(db, { phone: customerPhone, items: normalizedItems, total: expectedTotal });
  const orderNumberBase = await prepareOrderNumberBase(db);

  const customerQuery = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers')
    .where('phone', '==', customerPhone)
    .limit(1)
    .get();

  const customerDoc = customerQuery.docs[0];
  const customerId = customerDoc ? customerDoc.id : createCustomerId();
  const customerRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').doc(customerId);
  const orderId = createOrderId();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);

  const result = await db.runTransaction(async (tx) => {
    const attemptSnapshot = await tx.get(orderAttemptsRef);
    if (attemptSnapshot.exists) {
      return attemptSnapshot.data().result;
    }

    const productReads = [];
    for (const [productId, productInfo] of productDocsMap.entries()) {
      const productSnap = await tx.get(productInfo.ref);
      const productData = productSnap.data() || {};
      const nextStock = Number(productData.stock || 0) - productInfo.totalRequiredQty;
      if (nextStock < 0) {
        throw new HttpsError('failed-precondition', `Stock changed before checkout for product ${productId}.`);
      }
      productReads.push({ ref: productInfo.ref, nextStock });
    }
    const { orderNumber, orderNumberLabel } = await assignOrderNumber(tx, db, orderNumberBase);
    for (const { ref, nextStock } of productReads) {
      tx.update(ref, { stock: nextStock, updatedAt: FieldValue.serverTimestamp() });
    }

    if (!customerDoc) {
      tx.set(customerRef, {
        id: customerId,
        name: customerName,
        email: customerDetails.email,
        phone: customerPhone,
        city: customerDetails.city,
        address: customerAddress,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    } else {
      tx.update(customerRef, {
        name: customerName,
        email: customerDetails.email,
        city: customerDetails.city,
        address: customerAddress,
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    const orderPayload = {
      orderId,
      orderNumber,
      orderNumberLabel,
      customerId,
      customerName,
      phone: customerPhone,
      address: customerAddress,
      orderType: 'online',
      accessTokenHash,
      customerEmail: customerDetails.email,
      city: customerDetails.city,
      deliveryInstructions: customerDetails.deliveryInstructions,
      items: normalizedItems.map((item) => ({
        productId: item.productId,
        name: item.name,
        price: roundMoney(item.price),
        qty: item.qty,
        ...(item.selectedColour ? { selectedColour: item.selectedColour } : {})
      })),
      subtotal,
      discount: 0,
      deliveryCharge,
      deliveryMethod: isPickupOrder(raw, customerAddress) ? 'pickup' : 'delivery',
      total: expectedTotal,
      status: 'pending',
      paymentStatus: 'unpaid',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    tx.set(orderRef, orderPayload);
    const response = {
      orderId,
      orderNumber,
      orderNumberLabel,
      duplicateWarning: Boolean(duplicate),
      customerId,
      status: 'pending',
      paymentStatus: 'unpaid',
      total: expectedTotal,
      subtotal,
      deliveryCharge,
      accessToken,
      message: 'Order submitted successfully.'
    };

    tx.set(orderAttemptsRef, {
      idempotencyKey,
      orderId,
      result: response,
      createdAt: FieldValue.serverTimestamp()
    });

    return response;
  });

  return result;
});

exports.createWhatsAppOrderRequest = onCall(async (request) => {
  const raw = request?.data || {};
  const db = getDb();
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new HttpsError('invalid-argument', 'At least one order item is required.');
  }

  const customerName = String(raw.customerName || '').trim();
  const customerPhone = normalizePhone(raw.phone);
  const customerAddress = String(raw.address || '').trim();
  const customerDetails = validateCustomerDetails(raw);
  if (!customerName || !customerPhone || !customerAddress) {
    throw new HttpsError('invalid-argument', 'Customer name, phone number and full delivery address are required.');
  }

  const normalizedItems = aggregateItems(raw.items);
  const privateProductsRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products');
  let subtotal = 0;
  for (const item of normalizedItems) {
    const productSnap = await privateProductsRef.doc(item.productId).get();
    if (!productSnap.exists || productSnap.data()?.published === false || productSnap.data()?.archived === true) {
      throw new HttpsError('failed-precondition', `Product ${item.productId} is not available.`);
    }
    const product = productSnap.data() || {};
    const serverPrice = roundMoney(product.price || 0);
    if (!isSameMoney(serverPrice, item.price)) {
      throw new HttpsError('invalid-argument', `Price mismatch for product ${item.productId}.`);
    }

    const availableColours = Array.isArray(product.colours)
      ? product.colours
      : (Array.isArray(product.colors) ? product.colors : []);
    const selectedColour = String(item.selectedColour || item.colour || '').trim();
    if (availableColours.length > 0) {
      if (!selectedColour) {
        throw new HttpsError('invalid-argument', `Please select an available colour for ${product.name || item.productId}.`);
      }
      const matchesColour = availableColours.some((c) => String(c).trim().toLowerCase() === selectedColour.toLowerCase());
      if (!matchesColour) {
        throw new HttpsError('invalid-argument', `Selected colour "${selectedColour}" is not available for ${product.name || item.productId}.`);
      }
    }

    subtotal += serverPrice * item.qty;
  }

  subtotal = roundMoney(subtotal);
  const deliveryCharge = calculateDeliveryCharge(subtotal, raw, customerAddress);
  const total = roundMoney(subtotal + deliveryCharge);
  const orderNumberBase = await prepareOrderNumberBase(db);
  if (raw.total !== undefined && !isSameMoney(total, raw.total)) {
    throw new HttpsError('invalid-argument', 'Order total does not match the submitted items and delivery charge.');
  }

  const customerQuery = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers')
    .where('phone', '==', customerPhone).limit(1).get();
  const existingCustomer = customerQuery.docs[0];
  const customerId = existingCustomer ? existingCustomer.id : createCustomerId();
  const customerRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').doc(customerId);
  const orderId = createOrderId();
  const accessToken = createAccessToken();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);
  const orderPayload = {
    orderId,
    orderType: 'whatsapp',
    accessTokenHash: hashAccessToken(accessToken),
    customerId,
    customerName,
    customerEmail: customerDetails.email,
    phone: customerPhone,
    city: customerDetails.city,
    address: customerAddress,
    deliveryInstructions: customerDetails.deliveryInstructions,
    items: normalizedItems.map((item) => ({
      ...item,
      price: roundMoney(item.price),
      ...(item.selectedColour ? { selectedColour: item.selectedColour } : {})
    })),
    subtotal,
    discount: 0,
    deliveryCharge,
    deliveryMethod: isPickupOrder(raw, customerAddress) ? 'pickup' : 'delivery',
    total,
    status: 'awaiting_confirmation',
    paymentStatus: 'unpaid',
    stockReserved: false,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  };

  const assigned = await db.runTransaction(async (tx) => {
    const { orderNumber, orderNumberLabel } = await assignOrderNumber(tx, db, orderNumberBase);
    orderPayload.orderNumber = orderNumber;
    orderPayload.orderNumberLabel = orderNumberLabel;
    if (existingCustomer) {
      tx.update(customerRef, { name: customerName, email: customerDetails.email, city: customerDetails.city, address: customerAddress, updatedAt: FieldValue.serverTimestamp() });
    } else {
      tx.set(customerRef, { id: customerId, name: customerName, email: customerDetails.email, phone: customerPhone, city: customerDetails.city, address: customerAddress, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
    tx.set(orderRef, orderPayload);
    return { orderNumber, orderNumberLabel };
  });

  return { orderId, orderNumber: assigned.orderNumber, orderNumberLabel: assigned.orderNumberLabel, status: orderPayload.status, paymentStatus: orderPayload.paymentStatus, total, accessToken, message: 'WhatsApp request recorded and awaits confirmation.' };
});

exports.confirmWhatsAppOrder = onCall(async (request) => {
  await assertAdmin(request);
  const orderId = String(request?.data?.orderId || '').trim();
  if (!orderId) throw new HttpsError('invalid-argument', 'Order ID is required.');

  const db = getDb();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);
  const result = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
    const order = orderSnap.data() || {};
    if (order.orderType !== 'whatsapp') throw new HttpsError('failed-precondition', 'Only WhatsApp requests can be confirmed here.');
    if (order.status === 'confirmed' || order.stockReserved === true) return { ...order, orderId };
    if (order.status !== 'awaiting_confirmation') throw new HttpsError('failed-precondition', 'This WhatsApp request is no longer awaiting confirmation.');

    const items = aggregateItems(order.items || []);
    const productQuantities = new Map();
    for (const item of items) {
      productQuantities.set(item.productId, (productQuantities.get(item.productId) || 0) + item.qty);
    }
    const productReads = [];
    for (const [productId, requiredQty] of productQuantities.entries()) {
      const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
      const productSnap = await tx.get(productRef);
      const stock = Number(productSnap.data()?.stock || 0);
      if (!productSnap.exists || productSnap.data()?.published !== true || productSnap.data()?.archived === true || stock < requiredQty) {
        throw new HttpsError('failed-precondition', `Product ${productId} is not available or has insufficient stock.`);
      }
      productReads.push({ productRef, stock, requiredQty });
    }
    for (const { productRef, stock, requiredQty } of productReads) {
      tx.update(productRef, { stock: stock - requiredQty, updatedAt: FieldValue.serverTimestamp() });
    }
    tx.update(orderRef, { status: 'confirmed', stockReserved: true, updatedAt: FieldValue.serverTimestamp() });
    return { ...order, orderId, status: 'confirmed', stockReserved: true };
  });
  await rebuildPublicProductCatalogue(db);
  return result;
});

exports.getOrderStatus = onCall(async (request) => {
  const data = request?.data || {};
  const orderId = String(data.orderId || '').trim();
  const accessToken = String(data.accessToken || '').trim();

  if (!orderId || !accessToken) {
    throw new HttpsError('invalid-argument', 'Order ID and access token are required.');
  }

  const db = getDb();
  await enforceStatusRateLimit(db, request, orderId);

  const orderDoc = await db
    .collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders')
    .doc(orderId)
    .get();

  if (!orderDoc.exists) {
    throw new HttpsError('not-found', 'Order not found.');
  }

  const order = orderDoc.data() || {};
  const expectedHash = String(order.accessTokenHash || '');
  const receivedHash = hashAccessToken(accessToken);
  const hashesMatch = expectedHash.length === receivedHash.length
    && crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(receivedHash));
  if (!hashesMatch) {
    throw new HttpsError('permission-denied', 'Order access could not be verified.');
  }

  return {
    orderId: order.orderId || orderId,
    orderNumber: order.orderNumber || null,
    orderNumberLabel: order.orderNumberLabel || null,
    status: order.status || 'pending',
    paymentStatus: order.paymentStatus || 'unpaid',
    total: order.total || 0
  };
});

exports.cancelOrder = onCall(async (request) => {
  await assertAdmin(request);

  const orderId = String(request?.data?.orderId || '').trim();
  if (!orderId) {
    throw new HttpsError('invalid-argument', 'Order ID is required.');
  }

  const db = getDb();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);
  const cancellationReason = String(request?.data?.reason || '').trim();
  if (!cancellationReason) throw new HttpsError('invalid-argument', 'Cancellation reason is required.');

  const result = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError('not-found', 'Order not found.');
    const order = orderSnap.data() || {};
    if (order.status === 'cancelled') return { orderId, status: 'cancelled', paymentStatus: order.paymentStatus || 'cancelled', cancellationReason: order.cancellationReason || cancellationReason };

    const stockWasReserved = order.stockReserved === true || order.orderType !== 'whatsapp';
    if (stockWasReserved && order.stockRestored !== true) {
      const productQuantities = new Map();
      for (const item of aggregateItems(order.items || [])) {
        productQuantities.set(item.productId, (productQuantities.get(item.productId) || 0) + item.qty);
      }
      const productReads = [];
      for (const [productId, restoredQty] of productQuantities.entries()) {
        const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
        const productSnap = await tx.get(productRef);
        if (productSnap.exists) {
          productReads.push({ productRef, stock: Number(productSnap.data().stock || 0), restoredQty });
        }
      }
      for (const { productRef, stock, restoredQty } of productReads) {
        tx.update(productRef, { stock: stock + restoredQty, updatedAt: FieldValue.serverTimestamp() });
      }
    }
    tx.update(orderRef, { status: 'cancelled', paymentStatus: 'cancelled', cancellationReason, stockRestored: stockWasReserved, updatedAt: FieldValue.serverTimestamp() });
    return { orderId, status: 'cancelled', paymentStatus: 'cancelled', cancellationReason };
  });
  await rebuildPublicProductCatalogue(db);
  return result;
});

exports.adminUpdateOrderState = onCall(async (request) => {
  await assertAdmin(request);

  const { orderId, status, paymentStatus } = request?.data || {};
  if (!orderId) {
    throw new HttpsError('invalid-argument', 'Order ID is required.');
  }

  const db = getDb();
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    throw new HttpsError('not-found', 'Order not found.');
  }

  const order = orderSnap.data() || {};
  const update = {};
  if (status) {
    update.status = normalizeOrderStatus(status);
    if (update.status === 'cancelled') {
      throw new HttpsError('failed-precondition', 'Use cancelOrder with a cancellation reason.');
    }
    if (order.orderType === 'whatsapp' && SALE_STATUSES.includes(update.status) && order.stockReserved !== true) {
      throw new HttpsError('failed-precondition', 'Confirm the WhatsApp request before advancing its sales status.');
    }
  }
  if (paymentStatus) {
    update.paymentStatus = normalizePaymentStatus(paymentStatus);
  }
  if (Object.keys(update).length === 0) {
    throw new HttpsError('invalid-argument', 'At least one status field is required.');
  }

  update.updatedAt = FieldValue.serverTimestamp();

  await orderRef.update(update);
  const updated = await orderRef.get();
  return { orderId, ...updated.data() };
});

// --- Pet Transport Management (Admin Protected) ---
exports.getAdminTransportBookings = onCall(async (request) => {
  await assertAdmin(request);
  const db = getDb();
  const snapshot = await db
    .collection('artifacts').doc(APP_ID).collection('public').doc('data')
    .collection('transportBookings')
    .get();

  const bookings = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  bookings.sort((a, b) => {
    const da = `${a.pickupDate || ''} ${a.pickupTime || ''}`;
    const dbTime = `${b.pickupDate || ''} ${b.pickupTime || ''}`;
    return da.localeCompare(dbTime);
  });

  return { bookings };
});

exports.createAdminTransportBooking = onCall(async (request) => {
  await assertAdmin(request);
  const raw = request?.data || {};
  const db = getDb();

  const clientName = String(raw.clientName || '').trim();
  const petName = String(raw.petName || '').trim();
  const pickupLocation = String(raw.pickupLocation || raw.from || '').trim();
  const destination = String(raw.destination || raw.to || '').trim();
  const pickupDate = String(raw.pickupDate || '').trim();
  const pickupTime = String(raw.pickupTime || '').trim();
  const phone = normalizePhone(raw.phone);
  const notes = String(raw.notes || '').trim();
  const rawStatus = String(raw.status || 'pending').trim().toLowerCase();
  const allowedStatuses = ['pending', 'confirmed', 'completed', 'cancelled'];
  const status = allowedStatuses.includes(rawStatus) ? rawStatus : 'pending';

  if (!clientName || !petName || !pickupLocation || !destination || !pickupDate || !pickupTime) {
    throw new HttpsError('invalid-argument', 'Client name, pet name, pickup location, destination, pickup date and pickup time are all required.');
  }

  const bookingId = String(raw.bookingId || raw.id || '').trim() || `TRP-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const bookingRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('transportBookings').doc(bookingId);

  const bookingData = {
    id: bookingId,
    bookingId,
    clientName,
    petName,
    pickupLocation,
    destination,
    pickupDate,
    pickupTime,
    phone,
    notes,
    status,
    createdBy: request.auth.uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  };

  await bookingRef.set(bookingData);
  return { bookingId, booking: bookingData };
});

exports.updateAdminTransportBooking = onCall(async (request) => {
  await assertAdmin(request);
  const raw = request?.data || {};
  const db = getDb();
  const bookingId = String(raw.bookingId || raw.id || '').trim();
  if (!bookingId) {
    throw new HttpsError('invalid-argument', 'Booking ID is required.');
  }

  const bookingRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('transportBookings').doc(bookingId);
  const snap = await bookingRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Transport booking not found.');
  }

  const existing = snap.data() || {};
  const clientName = raw.clientName !== undefined ? String(raw.clientName).trim() : existing.clientName;
  const petName = raw.petName !== undefined ? String(raw.petName).trim() : existing.petName;
  const pickupLocation = raw.pickupLocation !== undefined ? String(raw.pickupLocation).trim() : (raw.from !== undefined ? String(raw.from).trim() : existing.pickupLocation);
  const destination = raw.destination !== undefined ? String(raw.destination).trim() : (raw.to !== undefined ? String(raw.to).trim() : existing.destination);
  const pickupDate = raw.pickupDate !== undefined ? String(raw.pickupDate).trim() : existing.pickupDate;
  const pickupTime = raw.pickupTime !== undefined ? String(raw.pickupTime).trim() : existing.pickupTime;
  const phone = raw.phone !== undefined ? normalizePhone(raw.phone) : existing.phone;
  const notes = raw.notes !== undefined ? String(raw.notes).trim() : existing.notes;
  const rawStatus = raw.status !== undefined ? String(raw.status).trim().toLowerCase() : existing.status;
  const allowedStatuses = ['pending', 'confirmed', 'completed', 'cancelled'];
  const status = allowedStatuses.includes(rawStatus) ? rawStatus : existing.status;

  if (!clientName || !petName || !pickupLocation || !destination || !pickupDate || !pickupTime) {
    throw new HttpsError('invalid-argument', 'Client name, pet name, pickup location, destination, pickup date and pickup time cannot be empty.');
  }

  const patch = {
    clientName,
    petName,
    pickupLocation,
    destination,
    pickupDate,
    pickupTime,
    phone,
    notes,
    status,
    updatedAt: FieldValue.serverTimestamp()
  };

  await bookingRef.update(patch);
  const updatedSnap = await bookingRef.get();
  return { bookingId, ...updatedSnap.data() };
});

exports.deleteAdminTransportBooking = onCall(async (request) => {
  await assertAdmin(request);
  const db = getDb();
  const bookingId = String(request?.data?.bookingId || request?.data?.id || '').trim();
  if (!bookingId) {
    throw new HttpsError('invalid-argument', 'Booking ID is required.');
  }

  const bookingRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('transportBookings').doc(bookingId);
  const snap = await bookingRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Transport booking not found.');
  }

  await bookingRef.delete();
  return { bookingId, deleted: true };
});

module.exports = {
  getPublicProductCatalogue: exports.getPublicProductCatalogue,
  syncPublicProductCatalogue: exports.syncPublicProductCatalogue,
  createProduct: exports.createProduct,
  updateProduct: exports.updateProduct,
  archiveProduct: exports.archiveProduct,
  adjustProductStock: exports.adjustProductStock,
  updateCustomerSatisfaction: exports.updateCustomerSatisfaction,
  getAdminDashboardStats: exports.getAdminDashboardStats,
  createAdminOrder: exports.createAdminOrder,
  backfillOrderNumbers: exports.backfillOrderNumbers,
  updateAdminOrder: exports.updateAdminOrder,
  getAdminOrders: exports.getAdminOrders,
  getAdminCustomers: exports.getAdminCustomers,
  getAdminProducts: exports.getAdminProducts,
  createGuestOrder: exports.createGuestOrder,
  createWhatsAppOrderRequest: exports.createWhatsAppOrderRequest,
  confirmWhatsAppOrder: exports.confirmWhatsAppOrder,
  getOrderStatus: exports.getOrderStatus,
  cancelOrder: exports.cancelOrder,
  adminUpdateOrderState: exports.adminUpdateOrderState,
  getAdminTransportBookings: exports.getAdminTransportBookings,
  createAdminTransportBooking: exports.createAdminTransportBooking,
  updateAdminTransportBooking: exports.updateAdminTransportBooking,
  deleteAdminTransportBooking: exports.deleteAdminTransportBooking,
  rebuildPublicProductCatalogue
};
