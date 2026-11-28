const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../modules/users/User.model');
const Operator = require('../modules/operators/Operator.model');
const Bus = require('../modules/buses/Bus.model');
const Trip = require('../modules/trips/Trip.model');
const Route = require('../modules/routes/Route.model');
const Seat = require('../modules/seats/Seat.model');
const Booking = require('../modules/bookings/Booking.model');
const Payment = require('../modules/payments/Payment.model');
const Cancellation = require('../modules/cancellations/Cancellation.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');

const previousJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase12a4-operator-scope-tests-32-bytes';
process.env.JWT_SECRET = testJwtSecret;

const app = express();
app.use(express.json());
app.use('/api/bookings', require('../modules/bookings/bookings.routes'));
app.use('/api/buses', require('../modules/buses/buses.routes'));
app.use('/api/trips', require('../modules/trips/trips.routes'));
app.use('/api/cancellations', require('../modules/cancellations/cancellations.routes'));
app.use('/api/payments', require('../modules/payments/payments.routes'));
app.use('/api/reports', require('../modules/reports/reports.routes'));
app.use('/api/seats', require('../modules/seats/seats.routes'));
app.use(require('../middleware/errorHandler'));

const ids = {
  operatorA: '65f123456789abcdef123451',
  operatorB: '65f123456789abcdef123452',
  admin: '65f123456789abcdef123453',
  busA: '65f123456789abcdef123461',
  busB: '65f123456789abcdef123462',
  tripA: '65f123456789abcdef123471',
  tripB: '65f123456789abcdef123472',
  route: '65f123456789abcdef123481',
  bookingA: '65f123456789abcdef123491',
  bookingB: '65f123456789abcdef123492',
  paymentB: '65f123456789abcdef1234a1',
};
const users = {
  [ids.operatorA]: { _id: ids.operatorA, role: 'operator', operatorId: ids.operatorA, isActive: true },
  [ids.operatorB]: { _id: ids.operatorB, role: 'operator', operatorId: ids.operatorB, isActive: true },
  [ids.admin]: { _id: ids.admin, role: 'admin', isActive: true },
};
const tripB = { _id: ids.tripB, operatorId: ids.operatorB, busId: ids.busB, routeId: ids.route, status: 'scheduled' };
const busB = { _id: ids.busB, operatorId: ids.operatorB, status: 'active' };
const bookingB = {
  _id: ids.bookingB,
  tripId: ids.tripB,
  busId: ids.busB,
  operatorId: ids.operatorB,
  userId: '65f123456789abcdef123499',
  bookingStatus: 'confirmed',
};

const queryResult = (value) => ({
  select() { return this; },
  populate() { return this; },
  sort() { return this; },
  skip() { return this; },
  limit() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});
const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};
const token = (id) => jwt.sign({ id, role: 'admin' }, testJwtSecret);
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

const request = (id, path, { method = 'GET', body } = {}) => fetch(`${baseUrl}${path}`, {
  method,
  headers: {
    Authorization: `Bearer ${token(id)}`,
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

const stubOperatorSession = (t) => {
  stub(t, User, 'findById', async (id) => users[String(id)] || null);
  stub(t, Operator, 'findOne', () => queryResult({ _id: ids.operatorA, isActive: true }));
};

describe('Operator company authorization', () => {
  it('fails closed when an operator link is missing or inactive', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Operator, 'findOne', () => queryResult(null));
    const response = await request(ids.operatorA, '/api/reports/dashboard-stats');
    assert.equal(response.status, 403);
  });

  it('denies cross-company booking reads and cancellation/refund estimates', async (t) => {
    stubOperatorSession(t);
    stub(t, Booking, 'findById', () => queryResult(bookingB));
    stub(t, Trip, 'findById', () => queryResult(tripB));
    stub(t, Bus, 'findById', () => queryResult(busB));

    const booking = await request(ids.operatorA, `/api/bookings/${ids.bookingB}`);
    const estimate = await request(ids.operatorA, `/api/cancellations/estimate/${ids.bookingB}`);
    const cancel = await request(ids.operatorA, '/api/cancellations', {
      method: 'POST',
      body: { bookingId: ids.bookingB, operatorId: ids.operatorA },
    });
    assert.equal(booking.status, 404);
    assert.equal(estimate.status, 404);
    assert.equal(cancel.status, 404);
  });

  it('does not allow an operator to create a booking against another company trip', async (t) => {
    stubOperatorSession(t);
    stub(t, Trip, 'findById', () => queryResult(tripB));
    stub(t, Bus, 'findById', () => queryResult(busB));
    let seatQuery = false;
    stub(t, Seat, 'find', () => { seatQuery = true; return queryResult([]); });

    const response = await request(ids.operatorA, '/api/bookings', {
      method: 'POST',
      body: {
        tripId: ids.tripB,
        passengers: [{ seatNumber: 'A1', name: 'Operator User', age: 30, gender: 'other' }],
        boardingPoint: { pointName: 'Pune', time: '10:00' },
        droppingPoint: { pointName: 'Mumbai', time: '15:00' },
        contactDetails: { email: 'operator@example.test', phone: '9876543210' },
      },
    });
    assert.equal(response.status, 404);
    assert.equal(seatQuery, false);
  });

  it('denies operator access when stored booking, trip and bus ownership disagree', async (t) => {
    stubOperatorSession(t);
    const inconsistent = {
      ...bookingB,
      tripId: ids.tripA,
      busId: ids.busB,
      operatorId: ids.operatorA,
    };
    stub(t, Booking, 'findById', () => queryResult(inconsistent));
    stub(t, Trip, 'findById', () => queryResult({
      _id: ids.tripA,
      operatorId: ids.operatorA,
      busId: ids.busA,
    }));
    stub(t, Bus, 'findById', () => queryResult({ _id: ids.busA, operatorId: ids.operatorA }));

    const response = await request(ids.operatorA, `/api/bookings/${ids.bookingB}`);
    assert.equal(response.status, 404);
  });

  it('does not let booking list query identifiers override company scope', async (t) => {
    stubOperatorSession(t);
    const ownTrip = { _id: ids.tripA, operatorId: ids.operatorA, busId: ids.busA };
    stub(t, Trip, 'find', () => queryResult([ownTrip]));
    stub(t, Bus, 'find', () => queryResult([{ _id: ids.busA, operatorId: ids.operatorA }]));
    let capturedFilter;
    stub(t, Booking, 'find', (filter) => { capturedFilter = filter; return queryResult([]); });
    stub(t, Booking, 'countDocuments', async () => 0);

    const response = await request(ids.operatorA,
      `/api/bookings?operatorId=${ids.operatorB}&tripId=${ids.tripB}&busId=${ids.busB}`);
    assert.equal(response.status, 200);
    assert.deepEqual(capturedFilter.$and[0].$or, [{
      tripId: ids.tripA,
      busId: ids.busA,
      operatorId: ids.operatorA,
    }]);
    assert.equal(capturedFilter.tripId, ids.tripB);
    assert.equal(capturedFilter.busId, undefined);
  });

  it('ignores forged company filters in operator trip search and occupancy reporting', async (t) => {
    stubOperatorSession(t);
    const ownTrip = { _id: ids.tripA, operatorId: ids.operatorA, busId: ids.busA };
    stub(t, Trip, 'find', (filter) => {
      if (filter.status) return queryResult([]);
      return queryResult([ownTrip]);
    });
    let searchFilter;
    let reportFilter;
    const originalCountDocuments = Trip.countDocuments;
    Trip.countDocuments = async (filter) => { searchFilter = filter; return 0; };
    t.after(() => { Trip.countDocuments = originalCountDocuments; });
    stub(t, Bus, 'find', () => queryResult([{ _id: ids.busA, operatorId: ids.operatorA }]));

    const search = await request(ids.operatorA, `/api/trips?operatorId=${ids.operatorB}`);
    assert.equal(search.status, 200);
    // Search filter includes the complete company scope, even when a client supplies another ID.
    assert.equal(searchFilter.operatorId, ids.operatorA);
    assert.deepEqual(searchFilter._id.$in, [ids.tripA]);

    const originalTripFind = Trip.find;
    Trip.find = (filter) => {
      if (filter.status) reportFilter = filter;
      return queryResult([]);
    };
    t.after(() => { Trip.find = originalTripFind; });
    const occupancy = await request(ids.operatorA,
      `/api/reports/occupancy-summary?operatorId=${ids.operatorB}`);
    assert.equal(occupancy.status, 200);
    assert.equal(reportFilter.operatorId, ids.operatorA);
  });

  it('scopes operator dashboard bookings and revenue inputs to validated company trips', async (t) => {
    stubOperatorSession(t);
    const ownTrip = {
      _id: ids.tripA,
      operatorId: ids.operatorA,
      busId: ids.busA,
      totalSeats: 30,
      status: 'scheduled',
    };
    stub(t, Trip, 'find', (filter) => queryResult(filter.status ? [ownTrip] : [ownTrip]));
    stub(t, Bus, 'find', () => queryResult([{ _id: ids.busA, operatorId: ids.operatorA }]));
    stub(t, Bus, 'countDocuments', async (filter) => {
      assert.equal(String(filter.operatorId), ids.operatorA);
      return 1;
    });
    stub(t, Payment, 'find', () => queryResult([]));
    const bookingFilters = [];
    stub(t, Booking, 'find', (filter) => {
      bookingFilters.push(filter);
      return queryResult([]);
    });

    const response = await request(ids.operatorA,
      `/api/reports/dashboard-stats?operatorId=${ids.operatorB}`);
    assert.equal(response.status, 200);
    assert.ok(bookingFilters.some((filter) => JSON.stringify(filter).includes(ids.operatorA)));
    const payload = await response.json();
    assert.equal(payload.data.stats.totalBookings, 0);
    assert.equal(payload.data.stats.activeBuses, 1);
  });

  it('denies cross-company payment details and passenger manifests', async (t) => {
    stubOperatorSession(t);
    stub(t, Payment, 'findById', () => queryResult({ _id: ids.paymentB, userId: bookingB.userId, bookingId: ids.bookingB }));
    stub(t, Payment, 'findOne', () => queryResult({
      _id: ids.paymentB,
      userId: ids.operatorA,
      gateway: 'test_simulation',
      orderCreationStatus: 'ready',
      status: 'created',
      bookingId: ids.bookingB,
    }));
    stub(t, Booking, 'findById', () => queryResult(bookingB));
    stub(t, Trip, 'findById', () => queryResult(tripB));
    stub(t, Bus, 'findById', () => queryResult(busB));

    const payment = await request(ids.operatorA, `/api/payments/${ids.paymentB}`);
    const verify = await request(ids.operatorA, '/api/payments/verify', {
      method: 'POST',
      body: { razorpayOrderId: 'foreign-order', razorpayPaymentId: 'forged', isSimulation: true },
    });
    const manifest = await request(ids.operatorA, `/api/reports/trip-manifest/${ids.tripB}`);
    assert.equal(payment.status, 404);
    assert.equal(verify.status, 404);
    assert.equal(manifest.status, 404);
  });

  it('scopes operator cancellation history through validated company bookings', async (t) => {
    stubOperatorSession(t);
    stub(t, Trip, 'find', () => queryResult([{
      _id: ids.tripA, operatorId: ids.operatorA, busId: ids.busA,
    }]));
    stub(t, Bus, 'find', () => queryResult([{ _id: ids.busA, operatorId: ids.operatorA }]));
    stub(t, Booking, 'find', () => queryResult([{ _id: ids.bookingA }]));
    let cancellationFilter;
    stub(t, Cancellation, 'find', (filter) => {
      cancellationFilter = filter;
      return queryResult([]);
    });

    const response = await request(ids.operatorA, '/api/cancellations/my-cancellations');
    assert.equal(response.status, 200);
    assert.deepEqual(cancellationFilter, { bookingId: { $in: [ids.bookingA] } });
  });

  it('denies cross-company bus and trip mutations despite forged ownership fields', async (t) => {
    stubOperatorSession(t);
    stub(t, Bus, 'findById', () => queryResult(busB));
    stub(t, Trip, 'findById', () => queryResult(tripB));
    let busWrite = false;
    let tripWrite = false;
    let seatWrite = false;
    stub(t, Bus, 'findByIdAndUpdate', async () => { busWrite = true; return busB; });
    stub(t, Trip.prototype, 'save', async function save() { tripWrite = true; });
    stub(t, Seat, 'findOneAndUpdate', async () => { seatWrite = true; return null; });

    const bus = await request(ids.operatorA, `/api/buses/${ids.busB}`, {
      method: 'PATCH', body: { name: 'forged', operatorId: ids.operatorA },
    });
    const trip = await request(ids.operatorA, `/api/trips/${ids.tripB}/status`, {
      method: 'PATCH', body: { status: 'cancelled', operatorId: ids.operatorA },
    });
    const busDelete = await request(ids.operatorA, `/api/buses/${ids.busB}`, { method: 'DELETE' });
    const tripDelete = await request(ids.operatorA, `/api/trips/${ids.tripB}`, { method: 'DELETE' });
    const seatLock = await request(ids.operatorA, '/api/seats/lock', {
      method: 'POST', body: { tripId: ids.tripB, seatNumbers: ['A1'] },
    });
    assert.equal(bus.status, 404);
    assert.equal(trip.status, 404);
    assert.equal(busDelete.status, 404);
    assert.equal(tripDelete.status, 404);
    assert.equal(seatLock.status, 404);
    assert.equal(busWrite, false);
    assert.equal(tripWrite, false);
    assert.equal(seatWrite, false);
  });

  it('binds an operator-created bus to the authenticated company, ignoring forged operatorId', async (t) => {
    stubOperatorSession(t);
    stub(t, Operator, 'findById', () => queryResult({ _id: ids.operatorA, isActive: true }));
    stub(t, Bus, 'findOne', () => queryResult(null));
    let createdBus;
    stub(t, Bus, 'create', async (data) => { createdBus = data; return { ...data, _id: ids.busA }; });
    stub(t, AuditLog, 'create', async () => ({}));

    const response = await request(ids.operatorA, '/api/buses', {
      method: 'POST',
      body: {
        busNumber: 'KA01AA1234', name: 'Own Bus', operatorId: ids.operatorB,
        busType: 'AC', totalSeats: 1, seatTemplate: [{ seatNumber: 'A1', seatType: 'seater' }],
      },
    });
    assert.equal(response.status, 201);
    assert.equal(String(createdBus.operatorId), ids.operatorA);
  });

  it('binds an operator-created trip to its company and verifies its bus belongs there', async (t) => {
    stubOperatorSession(t);
    const ownBus = {
      _id: ids.busA,
      operatorId: ids.operatorA,
      totalSeats: 1,
      seatTemplate: [{ seatNumber: 'A1', seatType: 'seater' }],
    };
    let busFilter;
    let createdTrip;
    stub(t, Bus, 'findOne', (filter) => { busFilter = filter; return queryResult(ownBus); });
    stub(t, Route, 'findOne', () => queryResult({
      _id: ids.route,
      stops: [],
      sourceCity: 'Pune',
      destinationCity: 'Mumbai',
    }));
    stub(t, Trip, 'create', async (data) => { createdTrip = data; return { ...data, _id: ids.tripA }; });
    stub(t, Seat, 'insertMany', async (rows) => rows);
    stub(t, AuditLog, 'create', async () => ({}));

    const response = await request(ids.operatorA, '/api/trips', {
      method: 'POST',
      body: {
        busId: ids.busA,
        routeId: ids.route,
        operatorId: ids.operatorB,
        departureDate: '2027-01-10',
        departureTime: '10:00',
        arrivalDate: '2027-01-10',
        arrivalTime: '15:00',
        fares: { seater: 1000, sleeper: 0 },
      },
    });
    assert.equal(response.status, 201);
    assert.equal(String(busFilter.operatorId), ids.operatorA);
    assert.equal(String(createdTrip.operatorId), ids.operatorA);
  });

  it('preserves administrator cross-company booking access', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, Booking, 'findById', () => queryResult(bookingB));
    const response = await request(ids.admin, `/api/bookings/${ids.bookingB}`);
    assert.equal(response.status, 200);
  });

  it('preserves administrator management of another company bus and trip', async (t) => {
    stub(t, User, 'findById', async (id) => users[String(id)] || null);
    stub(t, AuditLog, 'create', async () => ({}));
    stub(t, Bus, 'findById', () => queryResult(busB));
    stub(t, Bus, 'findByIdAndUpdate', async () => busB);
    const tripDoc = { ...tripB, async save() {} };
    stub(t, Trip, 'findById', () => queryResult(tripDoc));

    const bus = await request(ids.admin, `/api/buses/${ids.busB}`, {
      method: 'PATCH', body: { name: 'Admin update' },
    });
    const trip = await request(ids.admin, `/api/trips/${ids.tripB}/status`, {
      method: 'PATCH', body: { status: 'boarding' },
    });
    assert.equal(bus.status, 200);
    assert.equal(trip.status, 200);
  });
});
