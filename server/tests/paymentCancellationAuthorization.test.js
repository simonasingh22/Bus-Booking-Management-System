const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../modules/users/User.model');
const Payment = require('../modules/payments/Payment.model');
const Booking = require('../modules/bookings/Booking.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');

const previousJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase12a3-payment-cancel-auth-test-secret';
process.env.JWT_SECRET = testJwtSecret;
const previousRazorpayKeyId = process.env.RAZORPAY_KEY_ID;
const previousRazorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;
process.env.RAZORPAY_KEY_ID = 'rzp_test_phase12a3key';
process.env.RAZORPAY_KEY_SECRET = 'phase12a3-payment-test-secret';

const paymentRoutes = require('../modules/payments/payments.routes');
const cancellationRoutes = require('../modules/cancellations/cancellations.routes');
const errorHandler = require('../middleware/errorHandler');

const app = express();
app.use(express.json());
app.use('/api/payments', paymentRoutes);
app.use('/api/cancellations', cancellationRoutes);
app.use(errorHandler);

const ids = {
  customerA: '65f123456789abcdef123451',
  customerB: '65f123456789abcdef123452',
  admin: '65f123456789abcdef123453',
  booking: '65f123456789abcdef123461',
  payment: '65f123456789abcdef123471',
};
const users = {
  [ids.customerA]: { _id: ids.customerA, role: 'customer', isActive: true },
  [ids.customerB]: { _id: ids.customerB, role: 'customer', isActive: true },
  [ids.admin]: { _id: ids.admin, role: 'admin', isActive: true },
};

const queryResult = (value) => ({
  populate() { return this; },
  select() { return this; },
  sort() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const token = (id, role = 'customer') => jwt.sign({ id, role }, testJwtSecret);
let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
  if (previousRazorpayKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
  else process.env.RAZORPAY_KEY_ID = previousRazorpayKeyId;
  if (previousRazorpayKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
  else process.env.RAZORPAY_KEY_SECRET = previousRazorpayKeySecret;
});

const request = (path, { id, role = 'customer', method = 'GET', body } = {}) => {
  const headers = {};
  if (id) headers.Authorization = `Bearer ${token(id, role)}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
};

describe('Payment and cancellation ownership authorization', () => {
  it('denies unauthenticated payment and cancellation reads', async () => {
    assert.equal((await request(`/api/payments/${ids.payment}`)).status, 401);
    assert.equal((await request(`/api/cancellations/estimate/${ids.booking}`)).status, 401);
  });

  it('conceals another customer payment and rejects verification by order ID', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Payment, 'findById', () => queryResult({ _id: ids.payment, userId: ids.customerB }));
    let verifiedFilter;
    stub(t, Payment, 'findOne', (filter) => {
      verifiedFilter = filter;
      return queryResult(null);
    });

    const read = await request(`/api/payments/${ids.payment}`, { id: ids.customerA });
    assert.equal(read.status, 404);
    const verify = await request('/api/payments/verify', {
      id: ids.customerA,
      method: 'POST',
      body: { razorpayOrderId: 'order-customer-b', razorpayPaymentId: 'pay-forged', isSimulation: true },
    });
    assert.equal(verify.status, 404);
    assert.deepEqual(verifiedFilter, { razorpayOrderId: 'order-customer-b', userId: ids.customerA });
  });

  it('does not let the client simulation flag bypass verification for a Razorpay order', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, AuditLog, 'create', async () => ({}));
    stub(t, Payment, 'findOne', () => queryResult({
      _id: ids.payment,
      userId: ids.customerA,
      gateway: 'razorpay',
      orderCreationStatus: 'ready',
      razorpayOrderId: 'order-customer-a',
      status: 'created',
      bookingId: null,
    }));

    const response = await request('/api/payments/verify', {
      id: ids.customerA,
      method: 'POST',
      body: { razorpayOrderId: 'order-customer-a', razorpayPaymentId: 'pay-forged', isSimulation: true },
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).message, 'Payment signature verification failed.');
  });

  it('accepts the server-classified local simulation and keeps repeat verification idempotent', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, AuditLog, 'create', async () => ({}));
    const payment = {
      _id: ids.payment,
      userId: ids.customerA,
      gateway: 'test_simulation',
      orderCreationStatus: 'ready',
      razorpayOrderId: 'order-local-simulation',
      status: 'created',
      bookingId: null,
      saveCount: 0,
    };
    stub(t, Payment, 'findOne', () => queryResult(payment));
    stub(t, Payment, 'findOneAndUpdate', async (_filter, update) => {
      Object.assign(payment, update.$set);
      payment.saveCount += 1;
      return payment;
    });
    const body = {
      razorpayOrderId: 'order-local-simulation',
      razorpayPaymentId: 'pay-local-simulation',
      isSimulation: true,
      status: 'failed',
      userId: ids.customerB,
    };

    const first = await request('/api/payments/verify', { id: ids.customerA, method: 'POST', body });
    const repeated = await request('/api/payments/verify', { id: ids.customerA, method: 'POST', body });
    assert.equal(first.status, 200);
    assert.equal(repeated.status, 200);
    assert.equal(payment.status, 'captured');
    assert.equal(payment.userId, ids.customerA);
    assert.equal(payment.saveCount, 1);
  });

  it('allows a customer to read their own payment and preserves admin access', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Payment, 'findById', () => queryResult({
      _id: ids.payment,
      userId: ids.customerA,
      status: 'captured',
      razorpayOrderId: 'private-order-id',
      razorpayPaymentId: 'private-payment-id',
      razorpaySignature: 'private-signature',
      bookingId: { _id: ids.booking, pnr: 'BUS-TEST', totalAmount: 1200, passengers: [{ name: 'Private Passenger' }] },
    }));
    stub(t, Booking, 'findById', () => queryResult({ userId: ids.customerA }));

    const own = await request(`/api/payments/${ids.payment}`, { id: ids.customerA });
    assert.equal(own.status, 200);
    const customerPayload = await own.json();
    assert.equal(customerPayload.data.payment.bookingId.pnr, 'BUS-TEST');
    assert.equal('razorpayOrderId' in customerPayload.data.payment, false);
    assert.equal('razorpayPaymentId' in customerPayload.data.payment, false);
    assert.equal('razorpaySignature' in customerPayload.data.payment, false);
    assert.equal('passengers' in customerPayload.data.payment.bookingId, false);
    const admin = await request(`/api/payments/${ids.payment}`, { id: ids.admin, role: 'admin' });
    assert.equal(admin.status, 200);
  });

  it('conceals a payment whose linked booking belongs to another customer', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Payment, 'findById', () => queryResult({
      _id: ids.payment,
      userId: ids.customerA,
      bookingId: { _id: ids.booking, pnr: 'BUS-FOREIGN' },
    }));
    stub(t, Booking, 'findById', () => queryResult({ userId: ids.customerB }));

    const response = await request(`/api/payments/${ids.payment}`, { id: ids.customerA });
    assert.equal(response.status, 404);
  });

  it('denies another customer cancellation estimates and cancellation requests without touching refund state', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    const foreignBooking = { _id: ids.booking, userId: ids.customerB };
    stub(t, Booking, 'findById', () => queryResult(foreignBooking));
    let refundLookupCalled = false;
    stub(t, require('../modules/cancellations/Cancellation.model'), 'findOne', () => {
      refundLookupCalled = true;
      return queryResult(null);
    });

    const estimate = await request(`/api/cancellations/estimate/${ids.booking}`, { id: ids.customerA });
    assert.equal(estimate.status, 404);
    const cancel = await request('/api/cancellations', {
      id: ids.customerA,
      method: 'POST',
      body: { bookingId: ids.booking, userId: ids.customerB, refundStatus: 'processed' },
    });
    assert.equal(cancel.status, 404);
    assert.equal(refundLookupCalled, false);
  });
});
