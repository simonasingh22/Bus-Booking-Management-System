const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { toPublicSeat } = require('../modules/seats/seats.controller');

describe('Public seat layout response', () => {
  it('includes seat-map fields and omits lock ownership, lock tokens, passenger and booking details', () => {
    const publicSeat = toPublicSeat({
      _id: 'seat-id',
      tripId: 'trip-id',
      busId: 'bus-id',
      seatNumber: 'A1',
      deck: 'lower',
      seatType: 'seater',
      row: 1,
      column: 1,
      fare: 500,
      status: 'booked',
      isLadiesOnly: false,
      lockedBy: 'customer-id',
      lockedAt: new Date(),
      lockExpiresAt: new Date(),
      lockToken: 'private-lock-token',
      bookingId: 'booking-id',
      passenger: { name: 'Private Passenger', age: 33, gender: 'female' },
    });

    assert.deepEqual(Object.keys(publicSeat), [
      '_id', 'tripId', 'busId', 'seatNumber', 'deck', 'seatType', 'row', 'column', 'fare', 'status', 'isLadiesOnly',
    ]);
    assert.equal(publicSeat.seatNumber, 'A1');
    assert.equal(publicSeat.status, 'booked');
    assert.equal(JSON.stringify(publicSeat).includes('Private Passenger'), false);
    assert.equal(JSON.stringify(publicSeat).includes('customer-id'), false);
  });
});
