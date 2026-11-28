const { describe, it } = require('node:test');
const assert = require('node:assert');
const { generatePNR } = require('../utils/pnrGenerator');
const {
  normalizeSeatNumbers,
  claimSeatForBooking,
  releaseBookingSeatClaims,
} = require('../utils/seatIntegrity');

describe('Bookings & Seat Integrity Unit Tests', () => {
  it('should generate unique PNRs with BUS-YYYYMMDD prefix', () => {
    const pnr1 = generatePNR();
    const pnr2 = generatePNR();

    assert.notStrictEqual(pnr1, pnr2, 'PNRs must be unique');
    assert.match(pnr1, /^BUS-\d{8}-[A-F0-9]{8}$/);
    assert.match(pnr2, /^BUS-\d{8}-[A-F0-9]{8}$/);
  });

  it('should calculate GST (5%) and total payable accurately', () => {
    const passengers = [
      { seatNumber: 'A1', fare: 800 },
      { seatNumber: 'A2', fare: 800 },
      { seatNumber: 'U1', fare: 1200 },
    ];

    const baseFare = passengers.reduce((sum, p) => sum + p.fare, 0);
    const gstAmount = Math.round(baseFare * 0.05);
    const totalAmount = baseFare + gstAmount;

    assert.strictEqual(baseFare, 2800);
    assert.strictEqual(gstAmount, 140);
    assert.strictEqual(totalAmount, 2940);
  });

  it('should reject booking when any requested seat is already in booked status', () => {
    const seatInventory = [
      { seatNumber: 'A1', status: 'booked' },
      { seatNumber: 'A2', status: 'available' },
    ];

    const validateSeatAvailability = (requestedSeatNumbers) => {
      for (const seatNum of requestedSeatNumbers) {
        const found = seatInventory.find((s) => s.seatNumber === seatNum);
        if (!found || found.status === 'booked') {
          return { available: false, conflictSeat: seatNum };
        }
      }
      return { available: true };
    };

    const attempt1 = validateSeatAvailability(['A2']);
    assert.strictEqual(attempt1.available, true);

    const attempt2 = validateSeatAvailability(['A1', 'A2']);
    assert.strictEqual(attempt2.available, false);
    assert.strictEqual(attempt2.conflictSeat, 'A1');
  });

  it('should verify idempotency key prevents duplicate booking creation', () => {
    const bookingStore = new Map();

    const processBooking = (idempotencyKey, bookingPayload) => {
      if (idempotencyKey && bookingStore.has(idempotencyKey)) {
        return { isDuplicate: true, booking: bookingStore.get(idempotencyKey) };
      }

      const newBooking = {
        id: `book_${Date.now()}`,
        pnr: generatePNR(),
        ...bookingPayload,
      };

      if (idempotencyKey) {
        bookingStore.set(idempotencyKey, newBooking);
      }

      return { isDuplicate: false, booking: newBooking };
    };

    const idempotencyKey = 'client_retry_uuid_777';
    const payload = { tripId: 'trip_1', seats: ['B1'] };

    // Initial submission
    const res1 = processBooking(idempotencyKey, payload);
    assert.strictEqual(res1.isDuplicate, false);
    const originalPNR = res1.booking.pnr;

    // Retried submission with identical key
    const res2 = processBooking(idempotencyKey, payload);
    assert.strictEqual(res2.isDuplicate, true);
    assert.strictEqual(res2.booking.pnr, originalPNR);
  });

  it('normalizes seat identifiers and rejects duplicate or malformed selections', () => {
    assert.deepStrictEqual(normalizeSeatNumbers([' a1 ', 'B2']), ['A1', 'B2']);
    assert.throws(() => normalizeSeatNumbers(['A1', ' a1 ']), (error) => error.statusCode === 400);
    assert.throws(() => normalizeSeatNumbers(['']), (error) => error.statusCode === 400);
    assert.throws(() => normalizeSeatNumbers(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']), (error) => error.statusCode === 400);
  });

  it('allows only one competing booking to atomically claim an available seat', async () => {
    const now = new Date();
    const seat = { tripId: 'trip-1', seatNumber: 'A1', status: 'available' };
    const Seat = {
      async findOneAndUpdate(filter, update) {
        const canClaim = filter.$or.some((condition) => {
          if (condition.status !== seat.status) return false;
          if (condition.status === 'available') return true;
          if (condition.lockExpiresAt?.$lte) return seat.lockExpiresAt <= condition.lockExpiresAt.$lte;
          if (condition.lockExpiresAt?.$gt) {
            return seat.lockedBy === condition.lockedBy && seat.lockExpiresAt > condition.lockExpiresAt.$gt;
          }
          return false;
        });
        if (!canClaim) return null;
        Object.assign(seat, update.$set);
        return { ...seat };
      },
    };

    const claims = await Promise.all([
      claimSeatForBooking({ Seat, tripId: 'trip-1', seatNumber: 'A1', userId: 'user-1', bookingId: 'booking-1', passenger: {}, now }),
      claimSeatForBooking({ Seat, tripId: 'trip-1', seatNumber: 'A1', userId: 'user-2', bookingId: 'booking-2', passenger: {}, now }),
    ]);

    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(seat.status, 'booked');
    assert.ok(['booking-1', 'booking-2'].includes(seat.bookingId));
  });

  it('rolls back only seats still booked by the failed booking', async () => {
    let received;
    const Seat = {
      updateMany(filter, update) {
        received = { filter, update };
        return Promise.resolve({ modifiedCount: 0 });
      },
    };

    await releaseBookingSeatClaims({ Seat, tripId: 'trip-1', bookingId: 'booking-1', seatNumbers: ['A1'] });

    assert.deepStrictEqual(received.filter, {
      tripId: 'trip-1',
      seatNumber: { $in: ['A1'] },
      status: 'booked',
      bookingId: 'booking-1',
    });
    assert.equal(received.update.$set.status, 'available');
  });
});
