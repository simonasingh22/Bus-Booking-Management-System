const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const Payment = require('../modules/payments/Payment.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const { createOrder, verifyPayment } = require('../modules/payments/payments.controller');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const preserveEnv = (t, key, value) => {
  const original = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
};

const invoke = (handler, req) => new Promise((resolve) => {
  handler(
    { headers: {}, socket: { remoteAddress: '127.0.0.1' }, ...req },
    { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } },
    (error) => resolve({ error })
  );
});

const testCredentials = (t) => {
  preserveEnv(t, 'RAZORPAY_KEY_ID', 'rzp_test_payment_lifecycle');
  preserveEnv(t, 'RAZORPAY_KEY_SECRET', 'phase12b2-test-only-secret');
  preserveEnv(t, 'NODE_ENV', 'test');
};

const orderRequest = (gateway = 'test_simulation', idempotencyKey = 'payment-attempt-1') => ({
  user: { _id: 'customer-1', role: 'customer' },
  body: { amount: 125.5, currency: 'INR', gateway, idempotencyKey },
});

describe('Payment order and capture lifecycle', { concurrency: false }, () => {
  it('reuses the same payment order for an identical idempotency key', async (t) => {
    preserveEnv(t, 'NODE_ENV', 'test');
    let payment;
    let createCount = 0;
    stub(t, Payment, 'findOne', async () => payment || null);
    stub(t, Payment, 'create', async (data) => {
      createCount += 1;
      payment = { _id: 'payment-1', ...data };
      return payment;
    });
    stub(t, AuditLog, 'create', async () => ({}));

    const first = await invoke(createOrder, orderRequest());
    const second = await invoke(createOrder, orderRequest());

    assert.equal(first.statusCode, 201, first.error?.stack || 'Expected first order creation to succeed.');
    assert.equal(second.statusCode, 200);
    assert.equal(first.body.data.orderId, second.body.data.orderId);
    assert.equal(createCount, 1);
  });

  it('rejects reusing a payment idempotency key with a different amount', async (t) => {
    preserveEnv(t, 'NODE_ENV', 'test');
    const payment = {
      _id: 'payment-1', amount: 100, currency: 'INR', gateway: 'test_simulation',
      orderCreationStatus: 'ready', razorpayOrderId: 'order-simulation-1',
    };
    stub(t, Payment, 'findOne', async () => payment);
    let createCalled = false;
    stub(t, Payment, 'create', async () => { createCalled = true; return payment; });

    const result = await invoke(createOrder, orderRequest());

    assert.equal(result.error.statusCode, 409);
    assert.equal(createCalled, false);
  });

  it('records a real Razorpay order only after validating its amount, currency, and receipt', async (t) => {
    testCredentials(t);
    let payment;
    let requestBody;
    stub(t, Payment, 'findOne', async () => null);
    stub(t, Payment, 'create', async (data) => {
      payment = { _id: 'payment-2', ...data, async save() {} };
      return payment;
    });
    stub(t, AuditLog, 'create', async () => ({}));
    stub(t, global, 'fetch', async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return {
            id: 'order_razorpay_test_2',
            amount: requestBody.amount,
            currency: requestBody.currency,
            receipt: requestBody.receipt,
          };
        },
      };
    });

    const result = await invoke(createOrder, orderRequest('razorpay', 'stable-attempt-key'));

    assert.equal(result.statusCode, 201);
    assert.equal(result.body.data.gateway, 'razorpay');
    assert.equal(result.body.data.orderId, 'order_razorpay_test_2');
    assert.equal(requestBody.amount, 12550);
    assert.equal(requestBody.currency, 'INR');
    assert.equal(requestBody.receipt.length <= 40, true);
    assert.equal(payment.orderCreationStatus, 'ready');
    assert.equal(payment.status, 'created');
  });

  it('marks failed gateway order creation without returning a fabricated order ID', async (t) => {
    testCredentials(t);
    let payment;
    stub(t, Payment, 'findOne', async () => null);
    stub(t, Payment, 'create', async (data) => {
      payment = { _id: 'payment-3', ...data, async save() {} };
      return payment;
    });
    stub(t, global, 'fetch', async () => ({ ok: false }));

    const result = await invoke(createOrder, orderRequest('razorpay', 'failed-attempt-key'));

    assert.equal(result.error.statusCode, 502);
    assert.equal(payment.razorpayOrderId, undefined);
    assert.equal(payment.orderCreationStatus, 'failed');
    assert.equal(payment.status, 'failed');
  });

  it('captures only a gateway payment that matches the stored order and amount', async (t) => {
    testCredentials(t);
    const orderId = 'order_server_trusted';
    const paymentId = 'pay_gateway_captured';
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const payment = {
      _id: 'payment-4', userId: 'customer-1', gateway: 'razorpay', orderCreationStatus: 'ready',
      razorpayOrderId: orderId, amount: 125.5, currency: 'INR', status: 'created', bookingId: null,
    };
    let capturedUpdate;
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, global, 'fetch', async () => ({
      ok: true,
      async json() { return { id: paymentId, order_id: orderId, amount: 12550, currency: 'INR', status: 'captured' }; },
    }));
    stub(t, Payment, 'findOneAndUpdate', async (_filter, update) => {
      capturedUpdate = update.$set;
      Object.assign(payment, capturedUpdate);
      return payment;
    });
    stub(t, AuditLog, 'create', async () => ({}));

    const result = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: {
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
        isSimulation: false,
      },
    });

    assert.equal(result.statusCode, 200);
    assert.equal(capturedUpdate.status, 'captured');
    assert.equal(payment.razorpayPaymentId, paymentId);
  });

  it('does not capture an authorized, mismatched, or unavailable gateway payment', async (t) => {
    testCredentials(t);
    const orderId = 'order_server_trusted_2';
    const paymentId = 'pay_gateway_authorized';
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const payment = {
      _id: 'payment-5', userId: 'customer-1', gateway: 'razorpay', orderCreationStatus: 'ready',
      razorpayOrderId: orderId, amount: 125.5, currency: 'INR', status: 'created', bookingId: null,
    };
    let updateStatus;
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, global, 'fetch', async () => ({
      ok: true,
      async json() { return { id: paymentId, order_id: orderId, amount: 12550, currency: 'INR', status: 'authorized' }; },
    }));
    stub(t, Payment, 'findOneAndUpdate', async (_filter, update) => {
      updateStatus = update.$set.status;
      Object.assign(payment, update.$set);
      return payment;
    });

    const result = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature, isSimulation: false },
    });

    assert.equal(result.error.statusCode, 409);
    assert.equal(updateStatus, 'authorized');
    assert.notEqual(payment.status, 'captured');
  });

  it('rejects captured gateway data with a different amount and leaves local state unchanged', async (t) => {
    testCredentials(t);
    const orderId = 'order_amount_mismatch';
    const paymentId = 'pay_amount_mismatch';
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const payment = {
      _id: 'payment-7', userId: 'customer-1', gateway: 'razorpay', orderCreationStatus: 'ready',
      razorpayOrderId: orderId, amount: 125.5, currency: 'INR', status: 'created', bookingId: null,
    };
    let stateWrite = false;
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, global, 'fetch', async () => ({
      ok: true,
      async json() { return { id: paymentId, order_id: orderId, amount: 12500, currency: 'INR', status: 'captured' }; },
    }));
    stub(t, Payment, 'findOneAndUpdate', async () => { stateWrite = true; return payment; });

    const result = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature, isSimulation: false },
    });

    assert.equal(result.error.statusCode, 409);
    assert.equal(stateWrite, false);
    assert.equal(payment.status, 'created');
  });

  it('keeps the payment un-captured when Razorpay status lookup is unavailable', async (t) => {
    testCredentials(t);
    const orderId = 'order_status_unavailable';
    const paymentId = 'pay_status_unavailable';
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const payment = {
      _id: 'payment-8', userId: 'customer-1', gateway: 'razorpay', orderCreationStatus: 'ready',
      razorpayOrderId: orderId, amount: 125.5, currency: 'INR', status: 'created', bookingId: null,
    };
    let stateWrite = false;
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, global, 'fetch', async () => ({ ok: false }));
    stub(t, Payment, 'findOneAndUpdate', async () => { stateWrite = true; return payment; });

    const result = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature, isSimulation: false },
    });

    assert.equal(result.error.statusCode, 502);
    assert.equal(stateWrite, false);
    assert.equal(payment.status, 'created');
  });

  it('returns idempotent success only for the payment ID already captured on the order', async (t) => {
    testCredentials(t);
    const orderId = 'order_already_captured';
    const paymentId = 'pay_already_captured';
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const payment = {
      _id: 'payment-6', userId: 'customer-1', gateway: 'razorpay', orderCreationStatus: 'ready',
      razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature,
      amount: 125.5, currency: 'INR', status: 'captured', bookingId: null,
    };
    stub(t, Payment, 'findOne', async () => payment);
    let gatewayCalled = false;
    stub(t, global, 'fetch', async () => { gatewayCalled = true; throw new Error('should not run'); });

    const matching = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature, isSimulation: false },
    });
    const conflicting = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: 'pay_another', razorpaySignature: signature, isSimulation: false },
    });
    const badReplay = await invoke(verifyPayment, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: 'bad-signature', isSimulation: false },
    });

    assert.equal(matching.statusCode, 200);
    assert.equal(conflicting.error.statusCode, 409);
    assert.equal(badReplay.error.statusCode, 400);
    assert.equal(gatewayCalled, false);
  });

  it('disables explicit payment simulation in production', async (t) => {
    preserveEnv(t, 'NODE_ENV', 'production');
    let createCalled = false;
    stub(t, Payment, 'findOne', async () => null);
    stub(t, Payment, 'create', async () => { createCalled = true; return {}; });

    const result = await invoke(createOrder, orderRequest('test_simulation'));

    assert.equal(result.error.statusCode, 403);
    assert.equal(createCalled, false);
  });
});
