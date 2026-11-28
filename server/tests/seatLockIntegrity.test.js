const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Seat = require('../modules/seats/Seat.model');
const Trip = require('../modules/trips/Trip.model');
const { lockSeats } = require('../modules/seats/seats.controller');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

describe('Atomic seat lock batch integrity', () => {
  it('rolls back only seats acquired by the failed lock batch', async (t) => {
    stub(t, Trip, 'findById', async () => ({ _id: 'trip-1', status: 'scheduled' }));

    let lockAttempts = 0;
    let rollback;
    stub(t, Seat, 'findOneAndUpdate', async (filter, update) => {
      lockAttempts += 1;
      if (lockAttempts === 1) {
        assert.equal(filter.seatNumber, 'A1');
        assert.ok(update.$set.lockToken);
        return { seatNumber: 'A1' };
      }
      return null;
    });
    stub(t, Seat, 'updateMany', async (filter, update) => {
      rollback = { filter, update };
      return { modifiedCount: 1 };
    });

    const outcome = await new Promise((resolve) => {
      lockSeats(
        { body: { tripId: 'trip-1', seatNumbers: ['A1', 'B1'] }, user: { _id: 'customer-1', role: 'customer' } },
        { status() { return this; }, json() {} },
        resolve
      );
    });

    assert.equal(outcome.statusCode, 409);
    assert.equal(lockAttempts, 3); // claim A1, claim B1, then check same-owner renewal
    assert.deepEqual(rollback.filter.seatNumber.$in, ['A1']);
    assert.equal(rollback.filter.lockedBy, 'customer-1');
    assert.ok(rollback.filter.lockToken);
    assert.equal(rollback.update.$set.status, 'available');
  });

  it('rejects duplicate seat numbers before writing inventory', async (t) => {
    let inventoryTouched = false;
    stub(t, Seat, 'findOneAndUpdate', async () => { inventoryTouched = true; return null; });
    const outcome = await new Promise((resolve) => {
      lockSeats(
        { body: { tripId: 'trip-1', seatNumbers: ['A1', ' a1 '] }, user: { _id: 'customer-1', role: 'customer' } },
        { status() { return this; }, json() {} },
        resolve
      );
    });

    assert.equal(outcome.statusCode, 400);
    assert.equal(inventoryTouched, false);
  });
});
