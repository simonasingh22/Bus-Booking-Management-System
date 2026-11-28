const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../modules/users/User.model');
const Booking = require('../modules/bookings/Booking.model');
const Trip = require('../modules/trips/Trip.model');
const Bus = require('../modules/buses/Bus.model');
const Operator = require('../modules/operators/Operator.model');

const previousJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase12a2-booking-auth-test-secret-32-bytes';
process.env.JWT_SECRET = testJwtSecret;

const bookingsRoutes = require('../modules/bookings/bookings.routes');
const errorHandler = require('../middleware/errorHandler');

const app = express();
app.use(express.json());
app.use('/api/bookings', bookingsRoutes);
app.use(errorHandler);

const users = {
  '65f123456789abcdef123451': {
    _id: '65f123456789abcdef123451', role: 'customer', isActive: true,
  },
  '65f123456789abcdef123452': {
    _id: '65f123456789abcdef123452', role: 'customer', isActive: true,
  },
  '65f123456789abcdef123453': {
    _id: '65f123456789abcdef123453', role: 'admin', isActive: true,
  },
  '65f123456789abcdef123454': {
    _id: '65f123456789abcdef123454', role: 'operator', operatorId: '65f123456789abcdef123455', isActive: true,
  },
};

const queryResult = (value) => {
  const query = {
    populate() { return this; },
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  };
  return query;
};

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const tokenFor = (userId, tokenRole) => jwt.sign({ id: userId, role: tokenRole }, testJwtSecret);

const request = async (path, { userId, tokenRole, method = 'GET', body } = {}) => {
  const headers = {};
  if (userId) headers.Authorization = `Bearer ${tokenFor(userId, tokenRole)}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
};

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
});

describe('Booking read authorization', () => {
  it('rejects unauthenticated access to protected individual and list endpoints', async () => {
    const byId = await request('/api/bookings/65f123456789abcdef123461');
    const list = await request('/api/bookings/my-bookings');
    assert.strictEqual(byId.status, 401);
    assert.strictEqual(list.status, 401);
  });

  it('allows a customer to read their own booking', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    const booking = {
      _id: '65f123456789abcdef123461',
      userId: users['65f123456789abcdef123451']._id,
      pnr: 'BUS-20261124-AAAA1111',
    };
    stub(t, Booking, 'findById', () => queryResult(booking));

    const response = await request(`/api/bookings/${booking._id}`, {
      userId: users['65f123456789abcdef123451']._id,
      tokenRole: 'customer',
    });
    assert.strictEqual(response.status, 200);
    assert.strictEqual((await response.json()).data.booking.pnr, booking.pnr);
  });

  it('conceals another customer booking and ignores a forged admin role claim', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    const booking = {
      _id: '65f123456789abcdef123461',
      userId: users['65f123456789abcdef123452']._id,
      pnr: 'BUS-20261124-BBBB2222',
    };
    stub(t, Booking, 'findById', () => queryResult(booking));

    const response = await request(`/api/bookings/${booking._id}`, {
      userId: users['65f123456789abcdef123451']._id,
      tokenRole: 'admin',
    });
    assert.strictEqual(response.status, 404);
    assert.deepStrictEqual(await response.json(), { success: false, message: 'Booking not found.' });
  });

  it('scopes the customer booking list to req.user despite a supplied userId query', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    let findFilter;
    const ownBooking = { _id: '65f123456789abcdef123461', userId: users['65f123456789abcdef123451']._id };
    stub(t, Booking, 'find', (filter) => {
      findFilter = filter;
      return queryResult([ownBooking]);
    });

    const response = await request(
      `/api/bookings/my-bookings?userId=${users['65f123456789abcdef123452']._id}`,
      { userId: users['65f123456789abcdef123451']._id, tokenRole: 'customer' }
    );
    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(findFilter, { userId: users['65f123456789abcdef123451']._id });
    assert.strictEqual((await response.json()).data.bookings[0].userId, users['65f123456789abcdef123451']._id);
  });

  it('retains admin directory access and existing operator booking-read behavior', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    const booking = {
      _id: '65f123456789abcdef123461',
      userId: users['65f123456789abcdef123452']._id,
      tripId: '65f123456789abcdef123466',
      busId: '65f123456789abcdef123467',
      operatorId: users['65f123456789abcdef123454'].operatorId,
      pnr: 'BUS-20261124-CCCC3333',
    };
    stub(t, Booking, 'findById', () => queryResult(booking));
    stub(t, Operator, 'findOne', () => queryResult({ _id: users['65f123456789abcdef123454'].operatorId }));
    stub(t, Trip, 'findById', () => queryResult({
      _id: booking.tripId,
      operatorId: users['65f123456789abcdef123454'].operatorId,
      busId: booking.busId,
    }));
    stub(t, Trip, 'find', () => queryResult([{
      _id: booking.tripId,
      operatorId: users['65f123456789abcdef123454'].operatorId,
      busId: booking.busId,
    }]));
    stub(t, Bus, 'findById', () => queryResult({ _id: booking.busId, operatorId: users['65f123456789abcdef123454'].operatorId }));
    stub(t, Bus, 'find', () => queryResult([{ _id: booking.busId, operatorId: users['65f123456789abcdef123454'].operatorId }]));
    let directoryFilter;
    stub(t, Booking, 'find', (filter) => {
      directoryFilter = filter;
      return queryResult([booking]);
    });
    stub(t, Booking, 'countDocuments', async () => 1);

    const adminResponse = await request(`/api/bookings/${booking._id}`, {
      userId: users['65f123456789abcdef123453']._id,
      tokenRole: 'customer',
    });
    assert.strictEqual(adminResponse.status, 200);

    const adminDirectoryResponse = await request('/api/bookings', {
      userId: users['65f123456789abcdef123453']._id,
      tokenRole: 'customer',
    });
    assert.strictEqual(adminDirectoryResponse.status, 200);
    assert.deepStrictEqual(directoryFilter, {});

    const operatorResponse = await request(`/api/bookings/${booking._id}`, {
      userId: users['65f123456789abcdef123454']._id,
      tokenRole: 'admin',
    });
    assert.strictEqual(operatorResponse.status, 200);

    const operatorDirectoryResponse = await request('/api/bookings', {
      userId: users['65f123456789abcdef123454']._id,
      tokenRole: 'admin',
    });
    assert.strictEqual(operatorDirectoryResponse.status, 200);
    assert.deepStrictEqual(directoryFilter.$and[0].$or, [{
      tripId: booking.tripId,
      busId: booking.busId,
      operatorId: users['65f123456789abcdef123454'].operatorId,
    }]);
  });

  it('returns 404 for a missing booking', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Booking, 'findById', () => queryResult(null));

    const response = await request('/api/bookings/65f123456789abcdef123461', {
      userId: users['65f123456789abcdef123451']._id,
      tokenRole: 'customer',
    });
    assert.strictEqual(response.status, 404);
    assert.deepStrictEqual(await response.json(), { success: false, message: 'Booking not found.' });
  });

  it('keeps public PNR lookup useful while omitting personal, internal, and payment fields', async (t) => {
    let findFilter;
    const booking = {
      _id: '65f123456789abcdef123461',
      pnr: 'BUS-20261124-DDDD4444',
      bookingStatus: 'confirmed',
      userId: users['65f123456789abcdef123451']._id,
      paymentId: { _id: 'payment-id', razorpayPaymentId: 'gateway-payment', gateway: 'razorpay' },
      contactDetails: { email: 'private@example.com', phone: '9876543210' },
      tripId: { _id: 'trip-id', tripCode: 'TRIP-1', departureDate: '2026-11-25', departureTime: '10:00', arrivalDate: '2026-11-25', arrivalTime: '15:00' },
      busId: { _id: 'bus-id', name: 'Sample Bus', busNumber: 'KA01AB1234', busType: 'AC', operatorContact: '9876543210' },
      operatorId: { _id: 'operator-id', name: 'Sample Operator', contactPhone: '9876543210' },
      routeId: { _id: 'route-id', sourceCity: 'Pune', sourceState: 'Maharashtra', destinationCity: 'Mumbai', destinationState: 'Maharashtra' },
      passengers: [{ seatNumber: 'A1', deck: 'lower', seatType: 'seater', name: 'Private Passenger', age: 35, gender: 'other', fare: 900 }],
      boardingPoint: { pointName: 'Pune Central', time: '10:00', landmark: 'Private landmark' },
      droppingPoint: { pointName: 'Mumbai Terminal', time: '15:00', landmark: 'Private landmark' },
    };
    stub(t, Booking, 'findOne', (filter) => {
      findFilter = filter;
      return queryResult(booking);
    });

    const response = await request(`/api/bookings/pnr/${booking.pnr}`);
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.deepStrictEqual(findFilter, { pnr: booking.pnr });
    assert.strictEqual(body.data.booking.pnr, booking.pnr);
    assert.strictEqual(body.data.booking.tripId.tripCode, 'TRIP-1');
    assert.strictEqual(body.data.booking.passengers[0].seatNumber, 'A1');
    assert.strictEqual('userId' in body.data.booking, false);
    assert.strictEqual('paymentId' in body.data.booking, false);
    assert.strictEqual('contactDetails' in body.data.booking, false);
    assert.strictEqual(JSON.stringify(body.data.booking).includes('"email"'), false);
    assert.strictEqual(JSON.stringify(body.data.booking).includes('private@example.com'), false);
    assert.strictEqual(JSON.stringify(body.data.booking).includes('gateway-payment'), false);
    assert.strictEqual(JSON.stringify(body.data.booking).includes('Private Passenger'), false);
    assert.strictEqual(JSON.stringify(body.data.booking).includes('operatorContact'), false);
  });

  it('scopes idempotent booking retry lookup to the authenticated user', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    let findFilter;
    stub(t, Booking, 'findOne', (filter) => {
      findFilter = filter;
      return queryResult(null);
    });
    stub(t, Trip, 'findById', async () => null);

    const response = await request('/api/bookings', {
      method: 'POST',
      userId: users['65f123456789abcdef123451']._id,
      tokenRole: 'customer',
      body: { idempotencyKey: 'someone-elses-key', userId: users['65f123456789abcdef123452']._id },
    });
    assert.strictEqual(response.status, 400);
    assert.deepStrictEqual(findFilter, {
      idempotencyKey: 'someone-elses-key',
      userId: users['65f123456789abcdef123451']._id,
    });
  });
});
