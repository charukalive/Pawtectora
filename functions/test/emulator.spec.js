const { strictEqual, ok } = require('node:assert/strict');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const admin = require('firebase-admin');
const { test } = require('node:test');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const functionsTest = require('firebase-functions-test')({ projectId: 'demo-pawtectora' });
const backend = require('../index');
const { compareCatalogue } = require('../../scripts/dry-run-public-catalogue-sync');
const { rebuildPublicProductCatalogue } = require('../catalogue');

const db = admin.firestore();
const wrapped = {
  syncPublicProductCatalogue: functionsTest.wrap(backend.syncPublicProductCatalogue),
  createProduct: functionsTest.wrap(backend.createProduct),
  updateProduct: functionsTest.wrap(backend.updateProduct),
  archiveProduct: functionsTest.wrap(backend.archiveProduct),
  adjustProductStock: functionsTest.wrap(backend.adjustProductStock),
  updateCustomerSatisfaction: functionsTest.wrap(backend.updateCustomerSatisfaction),
  getAdminDashboardStats: functionsTest.wrap(backend.getAdminDashboardStats),
  createAdminOrder: functionsTest.wrap(backend.createAdminOrder),
  backfillOrderNumbers: functionsTest.wrap(backend.backfillOrderNumbers),
  updateAdminOrder: functionsTest.wrap(backend.updateAdminOrder),
  getAdminOrders: functionsTest.wrap(backend.getAdminOrders),
  getAdminCustomers: functionsTest.wrap(backend.getAdminCustomers),
  getAdminProducts: functionsTest.wrap(backend.getAdminProducts),
  createGuestOrder: functionsTest.wrap(backend.createGuestOrder),
  createWhatsAppOrderRequest: functionsTest.wrap(backend.createWhatsAppOrderRequest),
  confirmWhatsAppOrder: functionsTest.wrap(backend.confirmWhatsAppOrder),
  getOrderStatus: functionsTest.wrap(backend.getOrderStatus),
  getPublicProductCatalogue: functionsTest.wrap(backend.getPublicProductCatalogue),
  cancelOrder: functionsTest.wrap(backend.cancelOrder),
  adminUpdateOrderState: functionsTest.wrap(backend.adminUpdateOrderState),
  getAdminTransportBookings: functionsTest.wrap(backend.getAdminTransportBookings),
  createAdminTransportBooking: functionsTest.wrap(backend.createAdminTransportBooking),
  updateAdminTransportBooking: functionsTest.wrap(backend.updateAdminTransportBooking),
  deleteAdminTransportBooking: functionsTest.wrap(backend.deleteAdminTransportBooking)
};
const APP_ID = 'pawtectora-app';
const PRODUCT_PATH = `artifacts/${APP_ID}/public/data/products`;
const ORDER_PATH = `artifacts/${APP_ID}/public/data/orders`;
const CUSTOMER_PATH = `artifacts/${APP_ID}/public/data/customers`;

async function resetCollections() {
  const root = db.collection('artifacts').doc(APP_ID).collection('public').doc('data');
  for (const collectionName of ['products', 'customers', 'orders', 'publicProducts', 'orderAttempts', 'orderStatusRateLimits', 'transportBookings', 'counters']) {
    const snapshot = await root.collection(collectionName).get();
    await Promise.all(snapshot.docs.map((doc) => doc.ref.delete()));
  }
}

async function seedProduct({
  productId = 'PRD-2001',
  stock = 2,
  price = 1000,
  published = true,
  category = 'Food',
  name = 'Sample product',
  image = 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fsample.png?alt=media',
  imageApproved = true,
  archived = false
} = {}) {
  const productRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc(productId);
  await productRef.set({
    id: productId,
    name,
    price,
    stock,
    published,
    category,
    image,
    imageApproved,
    description: 'Safe sample product',
    archived
  });
  return productRef;
}

async function seedOrderAttempt({
  idempotencyKey = 'repeat-1',
  orderId = 'ORD-1',
  result = { orderId, status: 'pending', paymentStatus: 'unpaid' }
} = {}) {
  const attemptRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orderAttempts').doc(idempotencyKey);
  await attemptRef.set({ idempotencyKey, orderId, result });
}

test('unauthorized admin access is rejected', async () => {
  await resetCollections();
  await assert.rejects(
    async () => wrapped.syncPublicProductCatalogue({
      auth: { uid: 'guest-uid', token: { admin: false } },
      data: {}
    }),
    /Admin authorization is required/
  );
});

test('guest can create a valid order and idempotency prevents duplicate charges', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1001', stock: 2, price: 1000, name: 'Guest order product' });

  const requestPayload = {
    customerName: 'Ayesha Perera',
    phone: '+94 77 123 4567',
    email: 'ayesha@example.com',
    city: 'Colombo',
    address: '32 Palm Lane, Colombo',
    deliveryInstructions: 'Call on arrival',
    deliveryCharge: 350,
    total: 1350,
    idempotencyKey: 'guest-order-1',
    items: [
      { productId: 'PRD-1001', qty: 1, unitPrice: 1000, name: 'Guest order product' }
    ]
  };

  const firstResult = await wrapped.createGuestOrder({ data: requestPayload });
  strictEqual(firstResult.status, 'pending');
  strictEqual(firstResult.paymentStatus, 'unpaid');
  ok(firstResult.accessToken);

  const afterFirstStock = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-1001').get()).data().stock;
  strictEqual(afterFirstStock, 1);

  const secondResult = await wrapped.createGuestOrder({ data: requestPayload });
  strictEqual(secondResult.orderId, firstResult.orderId);

  const afterSecondStock = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-1001').get()).data().stock;
  strictEqual(afterSecondStock, 1);

  const status = await wrapped.getOrderStatus({ data: { orderId: firstResult.orderId, accessToken: firstResult.accessToken } });
  strictEqual(status.orderId, firstResult.orderId);
  strictEqual(status.status, 'pending');
  strictEqual(Object.prototype.hasOwnProperty.call(status, 'customerName'), false);
  strictEqual(Object.prototype.hasOwnProperty.call(status, 'items'), false);

  await assert.rejects(
    () => wrapped.getOrderStatus({ data: { orderId: firstResult.orderId, phone: '+94 77 123 4567' } }),
    /Order ID and access token are required/
  );
  await assert.rejects(
    () => wrapped.getOrderStatus({ data: { orderId: firstResult.orderId, accessToken: 'wrong-token' } }),
    /Order access could not be verified/
  );
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await assert.rejects(
      () => wrapped.getOrderStatus({ data: { orderId: firstResult.orderId, accessToken: `wrong-token-${attempt}` } }),
      /Order access could not be verified/
    );
  }
  await assert.rejects(
    () => wrapped.getOrderStatus({ data: { orderId: firstResult.orderId, accessToken: 'rate-limited-token' } }),
    /Too many order-status attempts/
  );
});

test('invalid totals are rejected before stock changes', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1002', stock: 5, price: 2000, name: 'Wrong total product' });

  await assert.rejects(
    () => wrapped.createGuestOrder({
      data: {
        customerName: 'John Doe',
        phone: '+94 71 111 2222',
        email: 'john@example.com',
        city: 'Kandy',
        address: 'Sample address',
        deliveryCharge: 350,
        total: 999,
        items: [{ productId: 'PRD-1002', qty: 1, unitPrice: 2000, name: 'Wrong total product' }]
      }
    }),
    /Order total does not match/
  );

  const stockAfterReject = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-1002').get()).data().stock;
  strictEqual(stockAfterReject, 5);
});

test('out-of-stock products are rejected and customer cannot read another order', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1003', stock: 0, price: 500, published: true, name: 'Zero stock product' });

  await assert.rejects(
    () => wrapped.createGuestOrder({
      data: {
        customerName: 'Guest user',
        phone: '+94 70 202 0304',
        email: 'guest@example.com',
        city: 'Galle',
        address: 'No Stock Street',
        deliveryCharge: 350,
        total: 850,
        items: [{ productId: 'PRD-1003', qty: 1, unitPrice: 500, name: 'Zero stock product' }]
      }
    }),
    /Insufficient stock/
  );

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc('ORD-777').set({
    orderId: 'ORD-777',
    phone: '+94 70 999 8888',
    status: 'pending',
    paymentStatus: 'unpaid',
    total: 500,
    items: [{ productId: 'PRD-1003', qty: 1, name: 'Zero stock product', price: 500 }]
  });

  await assert.rejects(
    () => wrapped.getOrderStatus({ data: { orderId: 'ORD-777', phone: '+94 70 123 4567' } }),
    /Order ID and access token are required/
  );
});

test('archived products cannot be ordered through guest checkout', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-ARCHIVED-ORDER', stock: 2, price: 600, archived: true, name: 'Archived order product' });

  await assert.rejects(
    () => wrapped.createGuestOrder({ data: {
      customerName: 'Archived Buyer',
      phone: '+94 77 888 9999',
      email: 'archived@example.com',
      city: 'Colombo',
      address: 'Archived Street',
      deliveryCharge: 350,
      total: 950,
      items: [{ productId: 'PRD-ARCHIVED-ORDER', name: 'Archived order product', qty: 1, unitPrice: 600 }]
    } }),
    /Product PRD-ARCHIVED-ORDER is not available/
  );
});

test('concurrent last-unit purchase only one order succeeds', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1004', stock: 1, price: 750, name: 'Last unit product' });

  const payload = {
    customerName: 'Concurrent User',
    phone: '+94 77 222 3333',
    email: 'concurrent@example.com',
    city: 'Colombo',
    address: 'Last Unit Place',
    deliveryCharge: 350,
    total: 1100,
    items: [{ productId: 'PRD-1004', qty: 1, unitPrice: 750, name: 'Last unit product' }]
  };

  const results = await Promise.allSettled([
    wrapped.createGuestOrder({ data: { ...payload, idempotencyKey: 'race-a' } }),
    wrapped.createGuestOrder({ data: { ...payload, idempotencyKey: 'race-b' } })
  ]);

  const successes = results.filter((result) => result.status === 'fulfilled').length;
  strictEqual(successes, 1, 'Only one of the two simultaneous last-unit requests should succeed.');

  const finalStock = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-1004').get()).data().stock;
  strictEqual(finalStock, 0);
});

test('admin can sync public catalogue and guest reads are limited to the sanitized public catalogue', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1005', stock: 5, price: 1500, name: 'Public product', category: 'Essentials' });

  const adminSync = await wrapped.syncPublicProductCatalogue({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {}
  });
  strictEqual(adminSync.count, 1);

  const publicCatalogue = await wrapped.getPublicProductCatalogue({ data: {} });
  strictEqual(publicCatalogue.products.length, 1);
  strictEqual(publicCatalogue.products[0].price, 1500);
  strictEqual(publicCatalogue.products[0].id, 'PRD-1005');

  const publicDoc = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-1005').get();
  ok(publicDoc.exists);
  strictEqual(publicDoc.data().price, 1500);
});

test('catalogue dry run reports create, update, skip and remove without writes', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-DRY-CREATE', name: 'Create product' });
  await seedProduct({ productId: 'PRD-DRY-UPDATE', name: 'Updated private name' });
  await seedProduct({ productId: 'PRD-DRY-SKIP', name: 'Unchanged product' });
  await seedProduct({ productId: 'PRD-DRY-ARCHIVED', name: 'Archived product' });
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-DRY-ARCHIVED').update({ archived: true });

  const publicProducts = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts');
  await publicProducts.doc('PRD-DRY-UPDATE').set({ id: 'PRD-DRY-UPDATE', name: 'Old public name', price: 1000, category: 'Food', image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fsample.png?alt=media', description: 'Safe sample product', published: true, stock: 2, archived: false });
  await publicProducts.doc('PRD-DRY-SKIP').set({ id: 'PRD-DRY-SKIP', name: 'Unchanged product', price: 1000, category: 'Food', image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fsample.png?alt=media', description: 'Safe sample product', published: true, stock: 2, archived: false });
  await publicProducts.doc('PRD-DRY-REMOVE').set({ id: 'PRD-DRY-REMOVE', name: 'Orphaned public product', price: 1000, published: true, archived: false });

  const before = await publicProducts.get();
  const result = await compareCatalogue(db);
  const after = await publicProducts.get();

  strictEqual(result.projectId, 'demo-pawtectora');
  strictEqual(result.counts.create, 1);
  strictEqual(result.counts.update, 1);
  strictEqual(result.counts.skip, 1);
  strictEqual(result.counts.remove, 1);
  strictEqual(result.writesPerformed, 0);
  strictEqual(before.size, after.size);
  strictEqual(before.docs.map((doc) => doc.id).join(','), after.docs.map((doc) => doc.id).join(','));
});

test('catalogue publication excludes unpublished, archived and invalid products', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-ELIGIBLE', name: 'Eligible product', price: 1250, image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Feligible.png?alt=media', imageApproved: true });
  await seedProduct({ productId: 'PRD-UNPUBLISHED', published: false });
  await seedProduct({ productId: 'PRD-ARCHIVED', archived: true });
  await seedProduct({ productId: 'PRD-NO-NAME', name: '' });
  await seedProduct({ productId: 'PRD-BAD-PRICE', price: 0 });
  await seedProduct({ productId: 'PRD-NO-IMAGE', image: '' });
  await seedProduct({ productId: 'PRD-BAD-IMAGE', image: 'data:image/png;base64,invalid' });
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ELIGIBLE').update({ cost: 500, internalNote: 'private value' });

  const syncResult = await wrapped.syncPublicProductCatalogue({ auth: { uid: 'admin-uid', token: { admin: true } }, data: {} });
  strictEqual(syncResult.count, 1);
  strictEqual(syncResult.products[0].id, 'PRD-ELIGIBLE');

  const publicCatalogue = await wrapped.getPublicProductCatalogue({ data: {} });
  strictEqual(publicCatalogue.products.length, 1);
  strictEqual(publicCatalogue.products[0].id, 'PRD-ELIGIBLE');
  strictEqual(Object.prototype.hasOwnProperty.call(publicCatalogue.products[0], 'cost'), false);
  strictEqual(Object.prototype.hasOwnProperty.call(publicCatalogue.products[0], 'internalNote'), false);

  const dryRun = await compareCatalogue(db);
  strictEqual(dryRun.publishedProducts, 6);
  strictEqual(dryRun.unpublishedProducts, 1);
  strictEqual(dryRun.archivedProducts, 1);
  strictEqual(dryRun.eligibleProducts, 1);
  strictEqual(dryRun.ineligibleProducts, 6);
  strictEqual(dryRun.eligibleProductIds.join(','), 'PRD-ELIGIBLE');
  strictEqual(dryRun.ineligibleProductsByReason['unpublished'].includes('PRD-UNPUBLISHED'), true);
  strictEqual(dryRun.ineligibleProductsByReason['archived'].includes('PRD-ARCHIVED'), true);
  strictEqual(dryRun.ineligibleProductsByReason['missing-name'].includes('PRD-NO-NAME'), true);
  strictEqual(dryRun.ineligibleProductsByReason['invalid-price'].includes('PRD-BAD-PRICE'), true);
  strictEqual(dryRun.ineligibleProductsByReason['missing-image'].includes('PRD-NO-IMAGE'), true);
  strictEqual(dryRun.ineligibleProductsByReason['invalid-image'].includes('PRD-BAD-IMAGE'), true);

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ELIGIBLE').update({ published: false });
  await wrapped.syncPublicProductCatalogue({ auth: { uid: 'admin-uid', token: { admin: true } }, data: {} });
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-ELIGIBLE').get()).exists, false);

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ELIGIBLE').update({ published: true, archived: true });
  await wrapped.syncPublicProductCatalogue({ auth: { uid: 'admin-uid', token: { admin: true } }, data: {} });
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-ELIGIBLE').get()).exists, false);
});

test('admin can create a multi-item manual order', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-ADMIN-1', stock: 5, price: 1000, name: 'Admin order product one' });
  await seedProduct({ productId: 'PRD-ADMIN-2', stock: 3, price: 500, name: 'Admin order product two' });

  const result = await wrapped.createAdminOrder({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      customerName: 'Manual Customer',
      phone: '+94 77 123 4567',
      email: 'manual@example.com',
      customerEmail: 'manual@example.com',
      city: 'Colombo',
      address: 'Manual order address',
      deliveryCharge: 350,
      discount: 0,
      status: 'pending',
      paymentStatus: 'unpaid',
      items: [
        { productId: 'PRD-ADMIN-1', name: 'Admin order product one', price: 1000, qty: 2 },
        { productId: 'PRD-ADMIN-2', name: 'Admin order product two', price: 500, qty: 1 }
      ]
    }
  });

  ok(result.orderId);
  strictEqual(result.order.total, 2850);
  strictEqual(Object.prototype.hasOwnProperty.call(result.order, 'accessTokenHash'), false);
  const order = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(result.orderId).get()).data();
  strictEqual(order.customerEmail, 'manual@example.com');
  strictEqual(order.items.length, 2);
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ADMIN-1').get()).data().stock, 3);
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ADMIN-2').get()).data().stock, 2);
});

test('order numbers increment, delivery rule applies, duplicate warning and packed/completed statuses work', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-NUM-1', stock: 20, price: 1000, name: 'Numbered product' });
  await seedProduct({ productId: 'PRD-NUM-2', stock: 20, price: 2500, name: 'Free delivery product' });
  const admin = { auth: { uid: 'admin-uid', token: { admin: true } } };
  const base = {
    customerName: 'Number Customer', phone: '077 555 0101', email: 'number@example.com',
    city: 'Colombo', address: 'Number Street', status: 'pending', paymentStatus: 'unpaid'
  };

  // Under Rs. 5,000: Rs. 350 delivery added by backend even if client sends 0.
  const first = await wrapped.createAdminOrder({ ...admin, data: { ...base, deliveryCharge: 0, items: [{ productId: 'PRD-NUM-1', name: 'Numbered product', price: 1000, qty: 1 }] } });
  strictEqual(first.order.orderNumber, 1);
  strictEqual(first.order.orderNumberLabel, '0001');
  strictEqual(first.order.deliveryCharge, 350);
  strictEqual(first.order.total, 1350);

  // Same phone, items and total within 24h is rejected as duplicate.
  await assert.rejects(
    () => wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '+94 77 555 0101', items: [{ productId: 'PRD-NUM-1', name: 'Numbered product', price: 1000, qty: 1 }] } }),
    /DUPLICATE_ORDER/
  );

  // Override saves anyway and the number increments.
  const second = await wrapped.createAdminOrder({ ...admin, data: { ...base, overrideDuplicate: true, items: [{ productId: 'PRD-NUM-1', name: 'Numbered product', price: 1000, qty: 1 }] } });
  strictEqual(second.order.orderNumber, 2);
  strictEqual(second.order.orderNumberLabel, '0002');

  // At Rs. 5,000 subtotal delivery is free.
  const third = await wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0202', items: [{ productId: 'PRD-NUM-2', name: 'Free delivery product', price: 2500, qty: 2 }] } });
  strictEqual(third.order.orderNumber, 3);
  strictEqual(third.order.deliveryCharge, 0);
  strictEqual(third.order.total, 5000);

  // Pickup is free even under the threshold.
  const pickup = await wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0303', address: 'Pawtectora Store Pickup (Colombo 07, Sri Lanka)', items: [{ productId: 'PRD-NUM-1', name: 'Numbered product', price: 1000, qty: 1 }] } });
  strictEqual(pickup.order.deliveryCharge, 0);
  strictEqual(pickup.order.total, 1000);

  // Packed and completed are accepted sales statuses.
  const packed = await wrapped.adminUpdateOrderState({ ...admin, data: { orderId: first.orderId, status: 'packed' } });
  strictEqual(packed.status, 'packed');
  const completed = await wrapped.adminUpdateOrderState({ ...admin, data: { orderId: first.orderId, status: 'completed' } });
  strictEqual(completed.status, 'completed');
  const stats = await wrapped.getAdminDashboardStats({ ...admin, data: {} });
  strictEqual(stats.completedSales, 1);
});

test('requested order number is honoured once, backfill numbers old orders oldest first and is idempotent', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-NUM-REQ', stock: 20, price: 1000, name: 'Requested number product' });
  const admin = { auth: { uid: 'admin-uid', token: { admin: true } } };
  const base = {
    customerName: 'Requested Customer', email: 'requested@example.com',
    city: 'Colombo', address: 'Requested Street', status: 'pending', paymentStatus: 'unpaid',
    items: [{ productId: 'PRD-NUM-REQ', name: 'Requested number product', price: 1000, qty: 1 }]
  };
  const ordersCol = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders');

  // Legacy orders without numbers, seeded out of order.
  await ordersCol.doc('ORD-LEGACY-NEWER').set({ orderId: 'ORD-LEGACY-NEWER', status: 'delivered', total: 1000, createdAt: new Date('2026-12-02T00:00:00Z') });
  await ordersCol.doc('ORD-LEGACY-OLDER').set({ orderId: 'ORD-LEGACY-OLDER', status: 'delivered', total: 1000, createdAt: new Date('2026-12-01T00:00:00Z') });
  await ordersCol.doc('ORD-LEGACY-NUMBERED').set({ orderId: 'ORD-LEGACY-NUMBERED', orderNumber: 40, orderNumberLabel: '0040', status: 'delivered', total: 1000, createdAt: new Date('2026-11-30T00:00:00Z') });

  // Manual form can request an exact number.
  const requested = await wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0404', requestedOrderNumber: '0050' } });
  strictEqual(requested.order.orderNumber, 50);
  strictEqual(requested.order.orderNumberLabel, '0050');

  // The same number again is rejected, and invalid numbers are rejected.
  await assert.rejects(
    () => wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0505', requestedOrderNumber: 50 } }),
    /ORDER_NUMBER_TAKEN/
  );
  await assert.rejects(
    () => wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0606', requestedOrderNumber: '12A' } }),
    /digits only/
  );

  // Auto numbering continues after the requested number.
  const auto = await wrapped.createAdminOrder({ ...admin, data: { ...base, phone: '077 555 0707' } });
  strictEqual(auto.order.orderNumber, 51);

  // Backfill assigns the two legacy orders after the highest number, oldest first.
  const backfill = await wrapped.backfillOrderNumbers({ ...admin, data: {} });
  strictEqual(backfill.assignedCount, 2);
  strictEqual(backfill.firstOrderNumberLabel, '0052');
  strictEqual(backfill.lastOrderNumberLabel, '0053');
  strictEqual((await ordersCol.doc('ORD-LEGACY-OLDER').get()).data().orderNumberLabel, '0052');
  strictEqual((await ordersCol.doc('ORD-LEGACY-NEWER').get()).data().orderNumberLabel, '0053');
  strictEqual((await ordersCol.doc('ORD-LEGACY-NUMBERED').get()).data().orderNumberLabel, '0040');

  // Second run is a no-op and non-admins are rejected.
  const again = await wrapped.backfillOrderNumbers({ ...admin, data: {} });
  strictEqual(again.assignedCount, 0);
  await assert.rejects(
    () => wrapped.backfillOrderNumbers({ auth: { uid: 'guest-uid', token: { admin: false } }, data: {} }),
    /Admin authorization is required/
  );
});

test('order cancellation restores stock and admin updates are restricted', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-1006', stock: 3, price: 500, name: 'Cancellation product' });

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc('ORD-321').set({
    orderId: 'ORD-321',
    phone: '+94 77 111 2222',
    status: 'pending',
    paymentStatus: 'unpaid',
    total: 500,
    items: [{ productId: 'PRD-1006', qty: 1, name: 'Cancellation product', price: 500 }]
  });

  await wrapped.cancelOrder({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: { orderId: 'ORD-321', reason: 'Customer requested cancellation' }
  });

  const orderAfterCancel = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc('ORD-321').get()).data();
  strictEqual(orderAfterCancel.status, 'cancelled');

  const productAfterCancel = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-1006').get()).data();
  strictEqual(productAfterCancel.stock, 4);

  await assert.rejects(
    async () => wrapped.adminUpdateOrderState({
      auth: { uid: 'guest-uid', token: { admin: false } },
      data: { orderId: 'ORD-321', status: 'shipped' }
    }),
    /Admin authorization is required/
  );
});

test('admin order edits lock product lines while allowing metadata and payment updates', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-EDIT-1', stock: 4, price: 800, name: 'Locked line product' });
  const orderRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc('ORD-EDIT-1');
  const originalItems = [{ productId: 'PRD-EDIT-1', name: 'Locked line product', price: 800, qty: 1 }];
  await orderRef.set({
    orderId: 'ORD-EDIT-1',
    customerName: 'Original Customer',
    customerEmail: 'original@example.com',
    phone: '94770000000',
    city: 'Colombo',
    address: 'Original address',
    status: 'pending',
    paymentStatus: 'unpaid',
    total: 800,
    items: originalItems
  });

  await assert.rejects(
    () => wrapped.updateAdminOrder({
      auth: { uid: 'admin-uid', token: { admin: true } },
      data: {
        orderId: 'ORD-EDIT-1',
        customerName: 'Changed Customer',
        customerEmail: 'changed@example.com',
        phone: '94771111111',
        city: 'Kandy',
        address: 'Changed address',
        status: 'pending',
        paymentStatus: 'unpaid',
        items: [{ productId: 'PRD-EDIT-1', name: 'Locked line product', price: 800, qty: 2 }],
        total: 1600
      }
    }),
    /Order items cannot be edited after creation/
  );

  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-EDIT-1').get()).data().stock, 4);

  const updated = await wrapped.updateAdminOrder({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      orderId: 'ORD-EDIT-1',
      customerName: 'Changed Customer',
      customerEmail: 'changed@example.com',
      phone: '94771111111',
      city: 'Kandy',
      address: 'Changed address',
      deliveryInstructions: 'Call first',
      status: 'confirmed',
      paymentStatus: 'paid',
      items: originalItems,
      total: 800
    }
  });

  strictEqual(updated.customerName, 'Changed Customer');
  strictEqual(updated.status, 'confirmed');
  strictEqual(updated.paymentStatus, 'paid');
  strictEqual(JSON.stringify(updated.items), JSON.stringify(originalItems));
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-EDIT-1').get()).data().stock, 4);
});

test('WhatsApp requests are recorded without stock reservation and confirmation reserves once', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-WA-1', stock: 2, price: 900, name: 'WhatsApp product' });
  const payload = {
    customerName: 'WhatsApp Customer',
    phone: '+94 77 333 4444',
    email: 'wa@example.com',
    city: 'Negombo',
    address: '12 Beach Road',
    deliveryInstructions: 'Leave at reception',
    deliveryCharge: 350,
    total: 1250,
    items: [{ productId: 'PRD-WA-1', name: 'WhatsApp product', qty: 1, unitPrice: 900 }]
  };

  const request = await wrapped.createWhatsAppOrderRequest({ data: payload });
  strictEqual(request.status, 'awaiting_confirmation');
  const requestRef = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(request.orderId);
  const requestData = (await requestRef.get()).data();
  strictEqual(requestData.customerEmail, 'wa@example.com');
  strictEqual(requestData.city, 'Negombo');
  strictEqual(requestData.stockReserved, false);
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-WA-1').get()).data().stock, 2);

  await assert.rejects(
    () => wrapped.adminUpdateOrderState({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId, status: 'delivered' } }),
    /Confirm the WhatsApp request before advancing/
  );

  const confirmed = await wrapped.confirmWhatsAppOrder({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId } });
  strictEqual(confirmed.status, 'confirmed');
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-WA-1').get()).data().stock, 1);

  await wrapped.confirmWhatsAppOrder({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId } });
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-WA-1').get()).data().stock, 1);
});

test('unconfirmed WhatsApp requests are excluded from sales and cancellation restores stock once', async () => {
  await resetCollections();
  await seedProduct({ productId: 'PRD-WA-2', stock: 2, price: 700, name: 'Reporting product' });
  const request = await wrapped.createWhatsAppOrderRequest({ data: {
    customerName: 'Pending Customer', phone: '+94 77 444 5555', email: 'pending@example.com', city: 'Matara', address: 'Pending Street',
    deliveryCharge: 350, total: 1050, items: [{ productId: 'PRD-WA-2', name: 'Reporting product', qty: 1, unitPrice: 700 }]
  } });
  const statsBefore = await wrapped.getAdminDashboardStats({ auth: { uid: 'admin-uid', token: { admin: true } }, data: {} });
  strictEqual(statsBefore.completedSales, 0);
  strictEqual(statsBefore.whatsappRequests, 1);

  await wrapped.confirmWhatsAppOrder({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId } });
  await wrapped.cancelOrder({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId, reason: 'Customer changed mind' } });
  await wrapped.cancelOrder({ auth: { uid: 'admin-uid', token: { admin: true } }, data: { orderId: request.orderId, reason: 'Repeated cancellation' } });
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-WA-2').get()).data().stock, 2);
});

test('admin product management, stock adjustment and dashboard stats are supported via the trusted backend', async () => {
  await resetCollections();

  const created = await wrapped.createProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-2007',
      name: 'Trusted backend product',
      price: 1200,
      cost: 900,
      stock: 3,
      category: 'Essentials',
      image: './assets/dog_food.png',
      description: 'Created via backend'
    }
  });
  strictEqual(created.productId, 'PRD-2007');

  const updated = await wrapped.updateProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-2007',
      name: 'Trusted backend product update',
      price: 1500,
      stock: 4,
      image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fprd-2007.png?alt=media',
      imageApproved: true,
      published: true,
      archived: false
    }
  });
  strictEqual(updated.product.name, 'Trusted backend product update');
  const syncedProduct = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-2007').get()).data();
  strictEqual(syncedProduct.image, 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fprd-2007.png?alt=media');

  const adjusted = await wrapped.adjustProductStock({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: { productId: 'PRD-2007', delta: -1, reason: 'sale-adjustment' }
  });
  strictEqual(adjusted.newStock, 3);
  const publicAfterAdjustment = (await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-2007').get()).data();
  strictEqual(publicAfterAdjustment.stock, 3);

  const stats = await wrapped.getAdminDashboardStats({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {}
  });
  strictEqual(stats.totalProducts, 1);
  strictEqual(stats.lowStockCount, 1);

  await wrapped.archiveProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: { productId: 'PRD-2007' }
  });

  const publicProducts = await wrapped.getPublicProductCatalogue({ data: {} });
  strictEqual(publicProducts.products.some((product) => product.id === 'PRD-2007'), false);

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('customers').doc('CUST-TEST').set({
    id: 'CUST-TEST',
    name: 'Customer Test',
    phone: '+94 77 555 5555',
    satisfaction: 'Average'
  });

  const customer = await wrapped.updateCustomerSatisfaction({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: { customerId: 'CUST-TEST', rating: 'Excellent' }
  });
  strictEqual(customer.satisfaction, 'Excellent');
});

test('anonymous and non-admin users cannot invoke protected admin operations', async () => {
  const protectedOperations = [
    ['createProduct', { data: { name: 'Blocked product', price: 100, stock: 1 } }],
    ['updateProduct', { data: { productId: 'PRD-ZZ', name: 'Blocked update', price: 100 } }],
    ['archiveProduct', { data: { productId: 'PRD-ZZ' } }],
    ['adjustProductStock', { data: { productId: 'PRD-ZZ', delta: -1 } }],
    ['updateCustomerSatisfaction', { data: { customerId: 'CUST-ZZ', rating: 'Excellent' } }],
    ['getAdminDashboardStats', { data: {} }],
    ['createAdminOrder', { data: { customerName: 'Blocked Buyer', phone: '+94771234567', address: 'Nope', items: [{ productId: 'PRD-ZZ', name: 'Blocked product', qty: 1, price: 100 }] } }],
    ['updateAdminOrder', { data: { orderId: 'ORD-ZZ', customerName: 'Blocked Buyer', items: [] } }],
    ['getAdminOrders', { data: {} }],
    ['getAdminCustomers', { data: {} }],
    ['getAdminProducts', { data: {} }],
    ['confirmWhatsAppOrder', { data: { orderId: 'ORD-ZZ' } }],
    ['cancelOrder', { data: { orderId: 'ORD-ZZ' } }],
    ['adminUpdateOrderState', { data: { orderId: 'ORD-ZZ', status: 'shipped' } }]
  ];

  for (const [fnName, payload] of protectedOperations) {
    await assert.rejects(() => wrapped[fnName]({ auth: null, ...payload }), /Authentication is required\.|Admin authorization is required\./);
    await assert.rejects(() => wrapped[fnName]({ auth: { uid: 'ordinary-user', token: { admin: false } }, ...payload }), /Admin authorization is required\./);
  }
});

test('Firestore and Storage rules block public writes and allow admin uploads', async () => {
  const firestoreRulesPath = path.resolve(__dirname, '../../firestore.rules');
  const storageRulesPath = path.resolve(__dirname, '../../storage.rules');
  const firestoreRules = fs.readFileSync(firestoreRulesPath, 'utf8');
  const storageRules = fs.readFileSync(storageRulesPath, 'utf8');

  const env = await initializeTestEnvironment({
    projectId: 'demo-pawtectora',
    firestore: { rules: firestoreRules },
    storage: { rules: storageRules }
  });

  try {
    await env.withSecurityRulesDisabled(async (context) => {
      const firestore = context.firestore();
      const guestProductRef = firestore.doc('artifacts/pawtectora-app/public/data/publicProducts/PRD Public');
      await guestProductRef.set({ id: 'PRD Public', price: 999, name: 'Public read only' });
    });

    await assertSucceeds(
      env.unauthenticatedContext().firestore().doc('artifacts/pawtectora-app/public/data/publicProducts/PRD Public').get()
    );

    await assertFails(
      env.unauthenticatedContext().firestore().doc('artifacts/pawtectora-app/public/data/orders/ORD-999').set({
        orderId: 'ORD-999',
        total: 500,
        phone: '+94 77 123 4567'
      })
    );

    const adminContext = env.authenticatedContext('admin-rules-user', { admin: true });
    await assertSucceeds(
      adminContext.firestore().doc('artifacts/pawtectora-app/public/data/products/PRD-RULES').set({
        name: 'Rules test product',
        price: 600,
        stock: 8,
        published: true,
        category: 'Food',
        image: './assets/dog_food.png',
        description: 'Rules product'
      })
    );

    const pngData = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB4LqAAAAA1J0pA', 'base64');
    const guestUpload = env.unauthenticatedContext().storage().ref('products/guest.png').putString(`data:image/png;base64,${pngData.toString('base64')}`, 'data_url');
    await assertFails(guestUpload);

    const adminUpload = adminContext.storage().ref('products/admin.png').putString(`data:image/png;base64,${pngData.toString('base64')}`, 'data_url');
    await assertSucceeds(adminUpload);

    await assertFails(env.unauthenticatedContext().storage().ref('products/admin.png').putString(`data:image/png;base64,${pngData.toString('base64')}`, 'data_url'));
    await assertSucceeds(adminContext.storage().ref('products/admin.png').putString(`data:image/png;base64,${pngData.toString('base64')}`, 'data_url'));
    await assertFails(env.unauthenticatedContext().storage().ref('products/admin.png').delete());
    await assertSucceeds(adminContext.storage().ref('products/admin.png').delete());
  } finally {
    await env.cleanup();
  }
});

test('new products default to unpublished drafts and publication requires approved genuine images', async () => {
  await resetCollections();

  // 1. New products default to unpublished drafts
  const createdDraft = await wrapped.createProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-DRAFT-1',
      name: 'Draft Pet Food',
      price: 1500,
      stock: 10,
      image: './assets/dog_food.png'
    }
  });
  strictEqual(createdDraft.product.published, false, 'New products must default to unpublished');
  strictEqual(createdDraft.product.imageApproved, false, 'New products must default to unapproved images');
  const draftDoc = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-DRAFT-1').get();
  strictEqual(draftDoc.data().published, false);
  const publicDraftSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-DRAFT-1').get();
  strictEqual(publicDraftSnap.exists, false, 'Draft product must not be added to public catalogue');

  // 2. Placeholder images rejected for publication
  await assert.rejects(
    () => wrapped.createProduct({
      auth: { uid: 'admin-uid', token: { admin: true } },
      data: {
        productId: 'PRD-FAIL-PLACEHOLDER',
        name: 'Placeholder Product',
        price: 1000,
        published: true,
        imageApproved: true,
        image: './assets/dog_food.png'
      }
    }),
    /placeholder/i
  );
  const publicPlaceholderSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-FAIL-PLACEHOLDER').get();
  strictEqual(publicPlaceholderSnap.exists, false, 'Invalid publication attempt must not create public record');

  // 3. Unapproved genuine-image references rejected for publication
  await assert.rejects(
    () => wrapped.createProduct({
      auth: { uid: 'admin-uid', token: { admin: true } },
      data: {
        productId: 'PRD-FAIL-UNAPPROVED',
        name: 'Unapproved Genuine Product',
        price: 1000,
        published: true,
        imageApproved: false,
        image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fgenuine.jpg?alt=media'
      }
    }),
    /approved/i
  );
  const publicUnapprovedSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-FAIL-UNAPPROVED').get();
  strictEqual(publicUnapprovedSnap.exists, false, 'Unapproved image publication attempt must not create public record');

  // 4. Approved images allow publication when all other conditions are valid
  const publishedSuccess = await wrapped.createProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-PUB-SUCCESS',
      name: 'Approved Real Product',
      price: 2500,
      stock: 5,
      image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fgenuine.jpg?alt=media',
      imageApproved: true,
      published: true
    }
  });
  strictEqual(publishedSuccess.product.published, true);
  const publicSuccessSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-PUB-SUCCESS').get();
  strictEqual(publicSuccessSnap.exists, true, 'Approved product must be published to public catalogue');
  strictEqual(publicSuccessSnap.data().name, 'Approved Real Product');
});

test('brand logo fallback permits publication for products lacking genuine images while enforcing imageApproved false', async () => {
  await resetCollections();

  // 1. Create and publish product with brand logo fallback
  const publishedLogo = await wrapped.createProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-LOGO-1',
      name: 'Logo Fallback Grooming Kit',
      price: 2400,
      stock: 6,
      category: 'Grooming',
      image: './assets/logo.svg',
      published: true
    }
  });
  strictEqual(publishedLogo.product.published, true);
  strictEqual(publishedLogo.product.image, './assets/logo.svg');
  strictEqual(publishedLogo.product.imageApproved, false, 'Logo fallback must never be falsely marked imageApproved: true');

  // Verify public catalogue entry
  const publicLogoSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-LOGO-1').get();
  strictEqual(publicLogoSnap.exists, true, 'Product with logo fallback must be present in public catalogue');
  strictEqual(publicLogoSnap.data().image, './assets/logo.svg');
  strictEqual(publicLogoSnap.data().imageApproved, false, 'Public catalogue must preserve imageApproved: false');

  // 2. Falsely claiming imageApproved: true on logo fallback is forced to false
  const updatedFakeApproval = await wrapped.updateProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-LOGO-1',
      imageApproved: true
    }
  });
  strictEqual(updatedFakeApproval.product.imageApproved, false, 'Fake image approval on logo fallback must be forced to false');
  const publicUpdatedSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-LOGO-1').get();
  strictEqual(publicUpdatedSnap.data().imageApproved, false);

  // 3. Creating product with empty image defaults to brand logo fallback
  const createdWithDefault = await wrapped.createProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-DEFAULT-LOGO',
      name: 'Default Image Product',
      price: 1500,
      stock: 4,
      published: true
    }
  });
  strictEqual(createdWithDefault.product.image, './assets/logo.svg', 'Omitting image must default to brand logo fallback');
  strictEqual(createdWithDefault.product.imageApproved, false);
  const publicDefaultSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-DEFAULT-LOGO').get();
  strictEqual(publicDefaultSnap.exists, true);
  strictEqual(publicDefaultSnap.data().image, './assets/logo.svg');

  // 4. Ineligible products using logo fallback remain excluded
  // Missing name:
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-LOGO-NONAME').set({
    id: 'PRD-LOGO-NONAME',
    name: '',
    price: 1200,
    stock: 5,
    image: './assets/logo.svg',
    published: true,
    archived: false,
    imageApproved: false
  });
  // Invalid price:
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-LOGO-BADPRICE').set({
    id: 'PRD-LOGO-BADPRICE',
    name: 'Bad Price Product',
    price: 0,
    stock: 5,
    image: './assets/logo.svg',
    published: true,
    archived: false,
    imageApproved: false
  });
  // Archived:
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-LOGO-ARCHIVED').set({
    id: 'PRD-LOGO-ARCHIVED',
    name: 'Archived Logo Product',
    price: 1200,
    stock: 5,
    image: './assets/logo.svg',
    published: true,
    archived: true,
    imageApproved: false
  });
  // Unpublished:
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-LOGO-UNPUB').set({
    id: 'PRD-LOGO-UNPUB',
    name: 'Unpublished Logo Product',
    price: 1200,
    stock: 5,
    image: './assets/logo.svg',
    published: false,
    archived: false,
    imageApproved: false
  });

  await wrapped.syncPublicProductCatalogue({ auth: { uid: 'admin-uid', token: { admin: true } }, data: {} });

  const catalogue = await wrapped.getPublicProductCatalogue({ data: {} });
  const ids = catalogue.products.map(p => p.id);
  strictEqual(ids.includes('PRD-LOGO-1'), true, 'Valid logo product is in public catalogue');
  strictEqual(ids.includes('PRD-DEFAULT-LOGO'), true, 'Valid default logo product is in public catalogue');
  strictEqual(ids.includes('PRD-LOGO-NONAME'), false, 'Missing name must be excluded');
  strictEqual(ids.includes('PRD-LOGO-BADPRICE'), false, 'Invalid price must be excluded');
  strictEqual(ids.includes('PRD-LOGO-ARCHIVED'), false, 'Archived product must be excluded');
  strictEqual(ids.includes('PRD-LOGO-UNPUB'), false, 'Unpublished product must be excluded');

  // 5. Arbitrary local placeholders (like dog_food.png) still strictly fail publication
  await assert.rejects(
    () => wrapped.createProduct({
      auth: { uid: 'admin-uid', token: { admin: true } },
      data: {
        productId: 'PRD-FAIL-DOGFOOD',
        name: 'Arbitrary Placeholder Product',
        price: 1000,
        published: true,
        image: './assets/dog_food.png'
      }
    }),
    /placeholder|approved/i
  );

  // 6. Replacing logo fallback with genuine approved photo works cleanly
  const upgradedToGenuine = await wrapped.updateProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-LOGO-1',
      image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fprd-logo-1.jpg?alt=media',
      imageApproved: true
    }
  });
  strictEqual(upgradedToGenuine.product.imageApproved, true, 'Genuine photo with imageApproved: true is accepted');
  const publicUpgradedSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-LOGO-1').get();
  strictEqual(publicUpgradedSnap.data().image, 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fprd-logo-1.jpg?alt=media');
  strictEqual(publicUpgradedSnap.data().imageApproved, true);
});

test('editing archived or unpublished products preserves states and prevents accidental publication', async () => {
  await resetCollections();

  // Create unpublished draft with placeholder
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-DRAFT-2').set({
    id: 'PRD-DRAFT-2',
    name: 'Existing Draft',
    price: 800,
    stock: 3,
    image: './assets/cat_litter.png',
    published: false,
    archived: false,
    imageApproved: false
  });

  // Edit draft details without explicit publish
  const updatedDraft = await wrapped.updateProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-DRAFT-2',
      name: 'Updated Draft Name',
      price: 850
    }
  });
  strictEqual(updatedDraft.product.published, false, 'Ordinary edit of draft must preserve unpublished state');
  const publicDraftSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-DRAFT-2').get();
  strictEqual(publicDraftSnap.exists, false, 'Draft edit must not publish to public catalogue');

  // Attempt to publish draft with placeholder image must fail
  await assert.rejects(
    () => wrapped.updateProduct({
      auth: { uid: 'admin-uid', token: { admin: true } },
      data: {
        productId: 'PRD-DRAFT-2',
        published: true,
        imageApproved: true
      }
    }),
    /placeholder/i
  );
  strictEqual((await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-DRAFT-2').get()).exists, false);

  // Create archived product
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-ARCH-1').set({
    id: 'PRD-ARCH-1',
    name: 'Archived Product',
    price: 1200,
    stock: 2,
    image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Farch.png?alt=media',
    published: false,
    archived: true,
    imageApproved: true
  });

  // Edit archived product without unarchiving
  const updatedArchived = await wrapped.updateProduct({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {
      productId: 'PRD-ARCH-1',
      name: 'Renamed Archived Product'
    }
  });
  strictEqual(updatedArchived.product.archived, true, 'Editing archived product must keep it archived');
  strictEqual(updatedArchived.product.published, false, 'Editing archived product must keep it unpublished');
  const publicArchSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-ARCH-1').get();
  strictEqual(publicArchSnap.exists, false, 'Archived edit must not publish to public catalogue');
});

test('getAdminProducts allows admin access with cost details and denies unauthorized users', async () => {
  await resetCollections();

  // Seed a private draft product with internal cost and supplier details
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-PRIVATE-1').set({
    id: 'PRD-PRIVATE-1',
    name: 'Private Draft Shampoo',
    price: 3200,
    cost: 1800,
    stock: 12,
    category: 'Grooming',
    image: './assets/herbal_shampoo.png',
    supplierNotes: 'Vendor SKU #9921 - private markup 77%',
    published: false,
    archived: false,
    imageApproved: false
  });

  // Seed an approved published product
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-PUBLIC-1').set({
    id: 'PRD-PUBLIC-1',
    name: 'Public Dog Harness',
    price: 4500,
    cost: 2600,
    stock: 5,
    category: 'Essentials',
    image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fharness.jpg?alt=media',
    supplierNotes: 'Vendor SKU #1100',
    published: true,
    archived: false,
    imageApproved: true
  });

  // 1. Unauthenticated request to getAdminProducts must be rejected
  await assert.rejects(
    () => wrapped.getAdminProducts({ auth: null, data: {} }),
    /Authentication is required/
  );

  // 2. Ordinary authenticated user without admin claim must be rejected
  await assert.rejects(
    () => wrapped.getAdminProducts({
      auth: { uid: 'regular-customer-uid', token: { admin: false } },
      data: {}
    }),
    /Admin authorization is required/
  );

  // 3. Admin user successfully retrieves all private products including draft and cost fields
  const adminResult = await wrapped.getAdminProducts({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {}
  });
  strictEqual(Array.isArray(adminResult.products), true);
  strictEqual(adminResult.products.length, 2);

  const draftItem = adminResult.products.find((p) => p.id === 'PRD-PRIVATE-1');
  ok(draftItem, 'Draft product must be present in admin product list');
  strictEqual(draftItem.cost, 1800, 'Cost price must be available to admin');
  strictEqual(draftItem.supplierNotes, 'Vendor SKU #9921 - private markup 77%');
  strictEqual(draftItem.published, false);

  const publicItem = adminResult.products.find((p) => p.id === 'PRD-PUBLIC-1');
  ok(publicItem, 'Published product must be present in admin product list');
  strictEqual(publicItem.cost, 2600);

  // 4. In contrast, public product catalogue excludes draft and does not leak cost or supplier notes
  await wrapped.syncPublicProductCatalogue({
    auth: { uid: 'admin-uid', token: { admin: true } },
    data: {}
  });
  const publicCatalogue = await wrapped.getPublicProductCatalogue({ auth: null, data: {} });
  strictEqual(publicCatalogue.products.length, 1);
  strictEqual(publicCatalogue.products[0].id, 'PRD-PUBLIC-1');
  strictEqual(publicCatalogue.products[0].cost, undefined, 'Public catalogue must never expose cost');
  strictEqual(publicCatalogue.products[0].supplierNotes, undefined, 'Public catalogue must never expose supplier notes');
});

test('safer catalogue rebuild upserts eligible products and updates existing entries without deleting them', async () => {
  await resetCollections();

  // 1. Seed two eligible products with private fields
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-SAFE-A').set({
    id: 'PRD-SAFE-A',
    name: 'Safe Cat Food',
    price: 1500,
    cost: 900,
    stock: 10,
    category: 'Food',
    image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fcat_food.jpg?alt=media',
    supplierNotes: 'Direct vendor import',
    published: true,
    archived: false,
    imageApproved: true
  });

  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-SAFE-B').set({
    id: 'PRD-SAFE-B',
    name: 'Safe Dog Leash',
    price: 2500,
    cost: 1400,
    stock: 4,
    category: 'Essentials',
    image: 'https://firebasestorage.googleapis.com/v0/b/demo-pawtectora/o/products%2Fdog_leash.jpg?alt=media',
    supplierNotes: 'Vendor SKU #3322',
    published: true,
    archived: false,
    imageApproved: true
  });

  // Initial rebuild
  const initialProducts = await rebuildPublicProductCatalogue(db, APP_ID);
  strictEqual(initialProducts.length, 2);

  const publicCollection = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts');
  const snapA = await publicCollection.doc('PRD-SAFE-A').get();
  ok(snapA.exists);
  strictEqual(snapA.data().price, 1500);
  strictEqual(snapA.data().stock, 10);
  strictEqual(snapA.data().cost, undefined, 'Private cost must be excluded');
  strictEqual(snapA.data().supplierNotes, undefined, 'Private notes must be excluded');

  const snapB = await publicCollection.doc('PRD-SAFE-B').get();
  ok(snapB.exists);
  strictEqual(snapB.data().price, 2500);

  // 2. Update PRD-SAFE-A in private source of truth
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-SAFE-A').update({
    price: 1650,
    stock: 8
  });

  // Re-run rebuild
  const updatedProducts = await rebuildPublicProductCatalogue(db, APP_ID);
  strictEqual(updatedProducts.length, 2);

  const updatedSnapA = await publicCollection.doc('PRD-SAFE-A').get();
  strictEqual(updatedSnapA.data().price, 1650, 'Eligible product must be updated with new price');
  strictEqual(updatedSnapA.data().stock, 8, 'Eligible product must be updated with new stock');

  const stillExistingSnapB = await publicCollection.doc('PRD-SAFE-B').get();
  ok(stillExistingSnapB.exists, 'Other eligible product must still exist');
  strictEqual(stillExistingSnapB.data().price, 2500);
});

test('safer catalogue rebuild removes newly ineligible or deleted products while preserving eligible products', async () => {
  await resetCollections();

  // Seed 3 products initially
  await seedProduct({ productId: 'PRD-ACTIVE', name: 'Active Product', price: 1200, published: true, imageApproved: true });
  await seedProduct({ productId: 'PRD-TO-ARCHIVE', name: 'Product To Archive', price: 1800, published: true, imageApproved: true });
  await seedProduct({ productId: 'PRD-TO-UNPUBLISH', name: 'Product To Unpublish', price: 2200, published: true, imageApproved: true });

  await rebuildPublicProductCatalogue(db, APP_ID);

  const publicCollection = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts');
  strictEqual((await publicCollection.get()).size, 3);

  // Archive one, unpublish one, and inject an orphaned public record (simulating a deleted product)
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-TO-ARCHIVE').update({ archived: true });
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-TO-UNPUBLISH').update({ published: false });
  await publicCollection.doc('PRD-ORPHAN-STALE').set({ id: 'PRD-ORPHAN-STALE', name: 'Orphan Stale Product', price: 500 });

  strictEqual((await publicCollection.get()).size, 4);

  // Rebuild
  const rebuilt = await rebuildPublicProductCatalogue(db, APP_ID);
  strictEqual(rebuilt.length, 1);
  strictEqual(rebuilt[0].id, 'PRD-ACTIVE');

  // Verify only PRD-ACTIVE remains, and stale/ineligible entries are purged
  const finalPublicSnap = await publicCollection.get();
  strictEqual(finalPublicSnap.size, 1);
  strictEqual(finalPublicSnap.docs[0].id, 'PRD-ACTIVE');
  strictEqual((await publicCollection.doc('PRD-TO-ARCHIVE').get()).exists, false);
  strictEqual((await publicCollection.doc('PRD-TO-UNPUBLISH').get()).exists, false);
  strictEqual((await publicCollection.doc('PRD-ORPHAN-STALE').get()).exists, false);
});

test('catalogue rebuild safely handles validation failures without wiping existing public records', async () => {
  await resetCollections();

  const publicCollection = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts');

  // Pre-populate public catalogue with an existing live product
  await publicCollection.doc('PRD-LIVE-PRESERVED').set({
    id: 'PRD-LIVE-PRESERVED',
    name: 'Existing Live Product',
    price: 5000,
    category: 'Essentials',
    published: true,
    stock: 7
  });

  // Verify it exists prior to the rebuild attempt
  strictEqual((await publicCollection.doc('PRD-LIVE-PRESERVED').get()).exists, true);

  // Attempt rebuild with a validator that throws an error
  await assert.rejects(
    () => rebuildPublicProductCatalogue(db, APP_ID, {
      validate: async () => {
        throw new Error('Catalog invariant violated: critical data integrity check failed');
      }
    }),
    /critical data integrity check failed/
  );

  // Crucial test: verify the pre-existing public catalogue was NOT wiped or emptied!
  const preservedSnap = await publicCollection.doc('PRD-LIVE-PRESERVED').get();
  ok(preservedSnap.exists, 'Existing public product must remain untouched when validation fails');
  strictEqual(preservedSnap.data().name, 'Existing Live Product');
  strictEqual(preservedSnap.data().price, 5000);
});

test('catalogue rebuild chunks writes into batches respecting Firestore batch limits', async () => {
  await resetCollections();

  // Seed 4 eligible private products
  for (let i = 1; i <= 4; i++) {
    await seedProduct({
      productId: `PRD-CHUNK-${i}`,
      name: `Chunk Product ${i}`,
      price: 1000 * i,
      published: true,
      imageApproved: true
    });
  }

  // Run with batchSize = 2 to force multiple write batches
  const products = await rebuildPublicProductCatalogue(db, APP_ID, { batchSize: 2 });
  strictEqual(products.length, 4);

  const publicCollection = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts');
  const snap = await publicCollection.get();
  strictEqual(snap.size, 4);

  // Now archive 2 products and add an orphan, then rebuild with batchSize = 2 to force chunked deletes
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-CHUNK-3').update({ archived: true });
  await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-CHUNK-4').update({ archived: true });
  await publicCollection.doc('PRD-CHUNK-ORPHAN').set({ id: 'PRD-CHUNK-ORPHAN', name: 'Orphan', price: 99 });

  const rebuiltChunked = await rebuildPublicProductCatalogue(db, APP_ID, { batchSize: 2 });
  strictEqual(rebuiltChunked.length, 2);

  const afterSnap = await publicCollection.get();
  strictEqual(afterSnap.size, 2);
  ok(afterSnap.docs.some((d) => d.id === 'PRD-CHUNK-1'));
  ok(afterSnap.docs.some((d) => d.id === 'PRD-CHUNK-2'));
});

test('firebase.json defines all required emulator ports (auth, functions, firestore, storage)', () => {
  const firebaseJsonPath = path.resolve(__dirname, '../../firebase.json');
  const firebaseConfig = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8'));
  ok(firebaseConfig.emulators, 'emulators config block must exist');
  strictEqual(firebaseConfig.emulators.auth?.port, 9099, 'Auth emulator must be port 9099');
  strictEqual(firebaseConfig.emulators.functions?.port, 5001, 'Functions emulator must be port 5001');
  strictEqual(firebaseConfig.emulators.firestore?.port, 8080, 'Firestore emulator must be port 8080');
  strictEqual(firebaseConfig.emulators.storage?.port, 9199, 'Storage emulator must be port 9199');
});

test('setup-local-admin script enforces strict fail-safe protections against production target', () => {
  const scriptPath = path.resolve(__dirname, '../../scripts/setup-local-admin.js');
  ok(fs.existsSync(scriptPath), 'setup-local-admin.js script must exist');
  const scriptSource = fs.readFileSync(scriptPath, 'utf8');

  // Static checks on fail-safe code
  ok(scriptSource.includes("PRODUCTION_PROJECT_ID = 'pawtectora-b072c'"), 'Must declare production project guard');
  ok(scriptSource.includes("LOCAL_PROJECT_ID = 'demo-pawtectora'"), 'Must target demo-pawtectora');
  ok(scriptSource.includes("FATAL: Refusing to run setup-local-admin.js against production project"), 'Must have production refusal error');
  ok(scriptSource.includes("127.0.0.1") && scriptSource.includes("localhost"), 'Must enforce local host requirement');

  // Subprocess test: verify it exits with error code when FIREBASE_PROJECT_ID is production
  const { spawnSync } = require('node:child_process');
  const prodRun = spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, FIREBASE_PROJECT_ID: 'pawtectora-b072c' },
    encoding: 'utf8'
  });
  strictEqual(prodRun.status, 1, 'Script must exit with code 1 if targeted at production');
  ok(prodRun.stderr.includes('Refusing to run'), 'Must log refusal error');

  // Subprocess test: verify it exits with error code when host is remote
  const remoteRun = spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, FIREBASE_AUTH_EMULATOR_HOST: 'remote-firebase.example.com:9099' },
    encoding: 'utf8'
  });
  strictEqual(remoteRun.status, 1, 'Script must exit with code 1 if target host is not local');
  ok(remoteRun.stderr.includes('requires local Auth emulator host'), 'Must log host refusal error');
});

test('web clients isolate local development using demo-pawtectora and connect all emulators', () => {
  const adminHtml = fs.readFileSync(path.resolve(__dirname, '../../web/admin.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '../../web/index.html'), 'utf8');

  // Admin HTML checks
  ok(adminHtml.includes('projectId: "demo-pawtectora"'), 'admin.html must configure demo-pawtectora project');
  ok(adminHtml.includes('connectAuthEmulator'), 'admin.html must import connectAuthEmulator');
  ok(adminHtml.includes('connectFirestoreEmulator'), 'admin.html must import connectFirestoreEmulator');
  ok(adminHtml.includes('connectFunctionsEmulator'), 'admin.html must import connectFunctionsEmulator');
  ok(adminHtml.includes('connectStorageEmulator'), 'admin.html must import connectStorageEmulator');
  ok(adminHtml.includes('LOCAL EMULATOR — TEST DATA'), 'admin.html must display LOCAL EMULATOR indicator');
  ok(adminHtml.includes('Local Firebase Emulators Offline'), 'admin.html must provide fail-closed offline screen');

  // Storefront Index HTML checks
  ok(indexHtml.includes('projectId: "demo-pawtectora"'), 'index.html must configure demo-pawtectora project');
  ok(indexHtml.includes('connectAuthEmulator'), 'index.html must import connectAuthEmulator');
  ok(indexHtml.includes('connectFirestoreEmulator'), 'index.html must import connectFirestoreEmulator');
  ok(indexHtml.includes('connectFunctionsEmulator'), 'index.html must import connectFunctionsEmulator');
  ok(indexHtml.includes('LOCAL EMULATOR ENVIRONMENT'), 'index.html must display local emulator notice');
});

test('functions runtime configures FIREBASE_AUTH_EMULATOR_HOST for emulator/demo environments while protecting production', () => {
  const { spawnSync } = require('node:child_process');
  const indexJsPath = path.resolve(__dirname, '../index.js');

  // Case 1: In demo environment without FIREBASE_AUTH_EMULATOR_HOST set, sets 127.0.0.1:9099
  const demoEnv = { ...process.env, FIREBASE_PROJECT_ID: 'demo-pawtectora', GCLOUD_PROJECT: 'demo-pawtectora' };
  delete demoEnv.FIREBASE_AUTH_EMULATOR_HOST;
  const demoRun = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(indexJsPath)}); console.log(process.env.FIREBASE_AUTH_EMULATOR_HOST || 'NONE');`], {
    env: demoEnv,
    encoding: 'utf8'
  });
  strictEqual(demoRun.status, 0, `Subprocess should exit cleanly: ${demoRun.stderr}`);
  strictEqual(demoRun.stdout.trim(), '127.0.0.1:9099', 'Must configure local auth emulator host for demo project');

  // Case 2: In production environment (pawtectora-b072c), never points auth at emulator and removes host if present
  const prodEnv = { ...process.env, FIREBASE_PROJECT_ID: 'pawtectora-b072c', GCLOUD_PROJECT: 'pawtectora-b072c', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' };
  const prodRun = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(indexJsPath)}); console.log(process.env.FIREBASE_AUTH_EMULATOR_HOST || 'NONE');`], {
    env: prodEnv,
    encoding: 'utf8'
  });
  strictEqual(prodRun.status, 0, `Subprocess should exit cleanly: ${prodRun.stderr}`);
  strictEqual(prodRun.stdout.trim(), 'NONE', 'Must not configure or keep auth emulator host in production');

  // Case 3: When explicit custom auth host is already configured in emulator mode, preserves it
  const customEnv = { ...process.env, FIREBASE_PROJECT_ID: 'demo-pawtectora', GCLOUD_PROJECT: 'demo-pawtectora', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9098' };
  const customRun = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(indexJsPath)}); console.log(process.env.FIREBASE_AUTH_EMULATOR_HOST || 'NONE');`], {
    env: customEnv,
    encoding: 'utf8'
  });
  strictEqual(customRun.status, 0, `Subprocess should exit cleanly: ${customRun.stderr}`);
  strictEqual(customRun.stdout.trim(), '127.0.0.1:9098', 'Must preserve explicit pre-configured auth emulator host');
});

test('admin transport booking management: authorization, CRUD, and field validation', async () => {
  await resetCollections();

  const nonAdminContext = { auth: { uid: 'guest-uid', token: { admin: false } } };
  const adminContext = { auth: { uid: 'admin-uid', token: { admin: true } } };

  // 1. Non-admin calls are rejected
  await assert.rejects(
    () => wrapped.getAdminTransportBookings(nonAdminContext),
    /Admin authorization is required/
  );
  await assert.rejects(
    () => wrapped.createAdminTransportBooking({ ...nonAdminContext, data: { clientName: 'Alice' } }),
    /Admin authorization is required/
  );
  await assert.rejects(
    () => wrapped.updateAdminTransportBooking({ ...nonAdminContext, data: { bookingId: 'TRP-1' } }),
    /Admin authorization is required/
  );
  await assert.rejects(
    () => wrapped.deleteAdminTransportBooking({ ...nonAdminContext, data: { bookingId: 'TRP-1' } }),
    /Admin authorization is required/
  );

  // 2. Field validation: missing required fields
  await assert.rejects(
    () => wrapped.createAdminTransportBooking({
      ...adminContext,
      data: { clientName: 'Alice', petName: 'Max' } // missing pickupLocation, destination, pickupDate, pickupTime
    }),
    /required/
  );

  // 3. Admin creates valid booking
  const createResult = await wrapped.createAdminTransportBooking({
    ...adminContext,
    data: {
      clientName: 'Nimal Fernando',
      petName: 'Rocky (Golden Retriever)',
      pickupLocation: 'No 15, Galle Road, Colombo 03',
      destination: 'Pet Clinic, Dehiwala',
      pickupDate: '2026-11-05',
      pickupTime: '10:30 AM',
      phone: '076 086 8200',
      notes: 'Please bring harness crate',
      status: 'confirmed'
    }
  });

  ok(createResult.bookingId, 'Booking ID must be generated');
  strictEqual(createResult.booking.clientName, 'Nimal Fernando');
  strictEqual(createResult.booking.status, 'confirmed');

  // 4. Admin reads bookings
  const listResult = await wrapped.getAdminTransportBookings(adminContext);
  strictEqual(listResult.bookings.length, 1);
  strictEqual(listResult.bookings[0].petName, 'Rocky (Golden Retriever)');

  // 5. Admin updates booking
  const updateResult = await wrapped.updateAdminTransportBooking({
    ...adminContext,
    data: {
      bookingId: createResult.bookingId,
      status: 'completed',
      notes: 'Trip completed safely'
    }
  });
  strictEqual(updateResult.status, 'completed');
  strictEqual(updateResult.notes, 'Trip completed safely');

  // 6. Admin deletes booking
  const deleteResult = await wrapped.deleteAdminTransportBooking({
    ...adminContext,
    data: { bookingId: createResult.bookingId }
  });
  strictEqual(deleteResult.deleted, true);

  const emptyList = await wrapped.getAdminTransportBookings(adminContext);
  strictEqual(emptyList.bookings.length, 0);
});

test('product colour variants: publication, selection enforcement, and order persistence', async () => {
  await resetCollections();
  const adminContext = { auth: { uid: 'admin-uid', token: { admin: true } } };

  // 1. Create product with colour variants
  const createRes = await wrapped.createProduct({
    ...adminContext,
    data: {
      productId: 'PRD-BELT-01',
      name: 'Adjustable Pet Harness Belt',
      price: 2500,
      cost: 1500,
      stock: 10,
      category: 'Essentials',
      colours: ['Pink', 'Red', 'Blue', 'Black'],
      published: true,
      image: './assets/logo.svg',
      imageApproved: false
    }
  });

  assert.deepStrictEqual(createRes.product.colours, ['Pink', 'Red', 'Blue', 'Black']);

  // Public product should have colours
  const publicSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('publicProducts').doc('PRD-BELT-01').get();
  ok(publicSnap.exists, 'Public product must exist');
  assert.deepStrictEqual(publicSnap.data().colours, ['Pink', 'Red', 'Blue', 'Black']);

  // 2. Guest order without colour should be rejected
  await assert.rejects(
    () => wrapped.createGuestOrder({
      data: {
        customerName: 'Kamal Perera',
        phone: '071 234 5678',
        email: 'kamal@example.com',
        city: 'Colombo',
        address: '123 Main St',
        deliveryCharge: 350,
        total: 2850,
        items: [{ productId: 'PRD-BELT-01', qty: 1, price: 2500, name: 'Adjustable Pet Harness Belt' }]
      }
    }),
    /Please select an available colour/
  );

  // 3. Guest order with invalid colour should be rejected
  await assert.rejects(
    () => wrapped.createGuestOrder({
      data: {
        customerName: 'Kamal Perera',
        phone: '071 234 5678',
        email: 'kamal@example.com',
        city: 'Colombo',
        address: '123 Main St',
        deliveryCharge: 350,
        total: 2850,
        items: [{ productId: 'PRD-BELT-01', qty: 1, price: 2500, name: 'Adjustable Pet Harness Belt', selectedColour: 'Purple' }]
      }
    }),
    /Selected colour "Purple" is not available/
  );

  // 4. Guest order with valid colour succeeds
  const orderRes = await wrapped.createGuestOrder({
    data: {
      customerName: 'Kamal Perera',
      phone: '071 234 5678',
      email: 'kamal@example.com',
      city: 'Colombo',
      address: '123 Main St',
      deliveryCharge: 350,
      total: 2850,
      items: [{ productId: 'PRD-BELT-01', qty: 1, price: 2500, name: 'Adjustable Pet Harness Belt', selectedColour: 'Pink' }]
    }
  });

  ok(orderRes.orderId, 'Order must be created');

  const orderDoc = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('orders').doc(orderRes.orderId).get();
  ok(orderDoc.exists);
  strictEqual(orderDoc.data().items[0].selectedColour, 'Pink');

  // Stock deducted
  const updatedProductSnap = await db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('products').doc('PRD-BELT-01').get();
  strictEqual(updatedProductSnap.data().stock, 9);
});

test('firestore rules strictly forbid unauthenticated access to pet transport bookings', async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-pawtectora',
    firestore: {
      rules: fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080
    }
  });

  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const guestDb = testEnv.authenticatedContext('guest-user', { admin: false }).firestore();
  const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();

  const bookingRefUnauth = unauthDb.doc(`artifacts/${APP_ID}/public/data/transportBookings/TRP-SECURITY-TEST`);
  const bookingRefGuest = guestDb.doc(`artifacts/${APP_ID}/public/data/transportBookings/TRP-SECURITY-TEST`);
  const bookingRefAdmin = adminDb.doc(`artifacts/${APP_ID}/public/data/transportBookings/TRP-SECURITY-TEST`);

  // Deny unauthenticated reads and writes
  await assertFails(bookingRefUnauth.get());
  await assertFails(bookingRefUnauth.set({ clientName: 'Hacker' }));

  // Deny authenticated non-admin reads and writes
  await assertFails(bookingRefGuest.get());
  await assertFails(bookingRefGuest.set({ clientName: 'Guest' }));

  // Allow admin reads and writes
  await assertSucceeds(bookingRefAdmin.set({ clientName: 'Admin', petName: 'Buddy' }));
  await assertSucceeds(bookingRefAdmin.get());

  await testEnv.cleanup();
});




