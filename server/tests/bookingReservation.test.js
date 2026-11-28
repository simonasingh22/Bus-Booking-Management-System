const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Booking = require('../modules/bookings/Booking.model');
const Trip = require('../modules/trips/Trip.model');
const Seat = require('../modules/seats/Seat.model');
const Payment = require('../modules/payments/Payment.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const { createBooking } = require('../modules/bookings/bookings.controller');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const queryResult = (value) => ({
  populate() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const invoke = (req) => new Promise((resolve) => {
  createBooking(
    req,
    { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } },
    (error) => resolve({ error })
  );
});

const bookingRequest = () => ({
  user: { _id: 'customer-1', role: 'customer' },
  headers: {},
  socket: { remoteAddress: '127.0.0.1' },
  body: {
    tripId: 'trip-1',
    passengers: [{ seatNumber: 'A1', name: 'Passenger One', age: 30, gender: 'other' }],
    boardingPoint: { pointName: 'Origin', time: '08:00' },
    droppingPoint: { pointName: 'Destination', time: '10:00' },
    contactDetails: { email: 'customer@example.test', phone: '9876543210' },
    razorpayOrderId: 'order-1',
    razorpayPaymentId: 'payment-1',
  },
});

describe('Booking seat reservation lifecycle', () => {
  it('returns the confirmed booking on an idempotent retry without touching inventory', async (t) => {
    const existing = { _id: 'booking-existing', bookingStatus: 'confirmed', pnr: 'BUS-TEST' };
    let inventoryTouched = false;
    stub(t, Booking, 'findOne', () => queryResult(existing));
    stub(t, Seat, 'find', () => { inventoryTouched = true; return queryResult([]); });
    stub(t, Trip, 'findById', async () => { inventoryTouched = true; return null; });

    const req = bookingRequest();
    req.body.idempotencyKey = 'customer-retry-key';
    const result = await invoke(req);

    assert.equal(result.statusCode, 200);
    assert.equal(result.body.data.booking.pnr, 'BUS-TEST');
    assert.equal(inventoryTouched, false);
  });

  it('confirms a booking only after conditional seat claim and atomic trip decrement', async (t) => {
    const trip = {
      _id: 'trip-1', status: 'scheduled', operatorId: 'operator-1', busId: 'bus-1', routeId: 'route-1',
      fares: { seater: 1000 }, totalSeats: 10, availableSeats: 10,
    };
    const seat = { _id: 'seat-1', tripId: 'trip-1', seatNumber: 'A1', status: 'available', fare: 1000, deck: 'lower', seatType: 'seater' };
    const payment = {
      _id: 'payment-1', userId: 'customer-1', amount: 1050, status: 'captured', bookingId: null,
      async save() {},
    };
    let booking;
    let claimFilter;
    let tripFilter;
    let tripUpdate;

    stub(t, Trip, 'findById', async () => trip);
    stub(t, Trip, 'findOneAndUpdate', async (filter, update) => {
      tripFilter = filter;
      tripUpdate = update;
      return { ...trip, availableSeats: 9 };
    });
    stub(t, Seat, 'find', () => queryResult([seat]));
    stub(t, Seat, 'findOneAndUpdate', async (filter, update) => {
      claimFilter = filter;
      return { ...seat, ...update.$set };
    });
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, Booking, 'create', async (data) => {
      booking = { _id: 'booking-1', ...data, async save() {} };
      return booking;
    });
    stub(t, Booking, 'findById', () => queryResult(booking));
    stub(t, AuditLog, 'create', async () => ({}));

    const result = await invoke(bookingRequest());

    assert.equal(result.statusCode, 201);
    assert.equal(result.body.data.booking.bookingStatus, 'confirmed');
    assert.equal(result.body.data.booking.paymentStatus, 'paid');
    assert.equal(payment.bookingId, booking._id);
    assert.equal(claimFilter.tripId, 'trip-1');
    assert.equal(claimFilter.seatNumber, 'A1');
    assert.equal(claimFilter.$or.some((condition) => condition.status === 'available'), true);
    assert.equal(tripFilter.status, 'scheduled');
    assert.deepEqual(tripUpdate, { $inc: { availableSeats: -1 } });
  });

  it('fails the booking and releases only its own seat claims when a concurrent claimant wins', async (t) => {
    const trip = {
      _id: 'trip-1', status: 'scheduled', operatorId: 'operator-1', busId: 'bus-1', routeId: 'route-1',
      fares: { seater: 1000 }, totalSeats: 10, availableSeats: 10,
    };
    const seat = { _id: 'seat-1', tripId: 'trip-1', seatNumber: 'A1', status: 'available', fare: 1000, deck: 'lower', seatType: 'seater' };
    const payment = {
      _id: 'payment-1', userId: 'customer-1', amount: 1050, status: 'captured', bookingId: null,
      async save() {},
    };
    let booking;
    let savedStatus;
    let releaseFilter;
    let tripCounterTouched = false;

    stub(t, Trip, 'findById', async () => trip);
    stub(t, Trip, 'findOneAndUpdate', async () => { tripCounterTouched = true; return trip; });
    stub(t, Trip, 'updateOne', async () => ({ modifiedCount: 1 }));
    stub(t, Seat, 'find', () => queryResult([seat]));
    stub(t, Seat, 'findOneAndUpdate', async () => null);
    stub(t, Seat, 'updateMany', async (filter) => { releaseFilter = filter; return { modifiedCount: 0 }; });
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, Payment, 'updateOne', async () => ({ modifiedCount: 0 }));
    stub(t, Booking, 'create', async (data) => {
      booking = {
        _id: 'booking-2', ...data,
        async save() { savedStatus = this.bookingStatus; },
      };
      return booking;
    });
    stub(t, AuditLog, 'create', async () => ({}));

    const result = await invoke(bookingRequest());

    assert.equal(result.error.statusCode, 409);
    assert.equal(savedStatus, 'failed');
    assert.equal(tripCounterTouched, false);
    assert.equal(releaseFilter, undefined); // no seat was claimed by this booking
    assert.equal(payment.bookingId, null);
  });
});
