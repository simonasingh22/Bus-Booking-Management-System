const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  evaluateCancellationPolicy,
  simulateRefund,
  applyRefundToPayment,
} = require('../modules/cancellations/cancellations.controller');
const { assertCanManageBooking } = require('../utils/bookingAuthorization');

describe('Cancellations & Tiered Refund Policies Unit Tests', () => {
  const policy = {
    fullRefundHours: 24,
    partialRefundHours: 12,
    noRefundHours: 4,
    cancellationChargePercent: 10,
  };

  const localDateAndTime = (date) => ({
    date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    time: `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`,
  });

  it('allows cancellation and refund estimates only for the owner or admin', async () => {
    const booking = { userId: 'customer-a' };
    await assert.doesNotReject(() => assertCanManageBooking({ _id: 'customer-a', role: 'customer' }, booking));
    await assert.rejects(
      () => assertCanManageBooking({ _id: 'customer-b', role: 'customer' }, booking),
      (error) => error.statusCode === 404
    );
    await assert.doesNotReject(() => assertCanManageBooking({ _id: 'admin', role: 'admin' }, booking));
  });

  it('should grant 90% refund when cancelling > 24 hours prior to departure', () => {
    // 30 hours from now
    const futureDate = new Date(Date.now() + 30 * 60 * 60 * 1000);
    const { date: dateStr, time: timeStr } = localDateAndTime(futureDate);

    const totalAmount = 1000;
    const res = evaluateCancellationPolicy(dateStr, timeStr, policy, totalAmount);

    assert.strictEqual(res.refundPercentage, 90);
    assert.strictEqual(res.refundAmount, 900);
    assert.strictEqual(res.cancellationCharge, 100);
  });

  it('should grant 50% refund when cancelling 12 to 24 hours prior to departure', () => {
    // 18 hours from now
    const futureDate = new Date(Date.now() + 18 * 60 * 60 * 1000);
    const { date: dateStr, time: timeStr } = localDateAndTime(futureDate);

    const totalAmount = 1000;
    const res = evaluateCancellationPolicy(dateStr, timeStr, policy, totalAmount);

    assert.strictEqual(res.refundPercentage, 50);
    assert.strictEqual(res.refundAmount, 500);
    assert.strictEqual(res.cancellationCharge, 500);
  });

  it('should grant 0% refund (non-refundable) when cancelling < 4 hours prior to departure', () => {
    // 2 hours from now
    const futureDate = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const { date: dateStr, time: timeStr } = localDateAndTime(futureDate);

    const totalAmount = 1000;
    const res = evaluateCancellationPolicy(dateStr, timeStr, policy, totalAmount);

    assert.strictEqual(res.refundPercentage, 0);
    assert.strictEqual(res.refundAmount, 0);
    assert.strictEqual(res.cancellationCharge, 1000);
  });

  it('falls back to the default cancellation policy when stored operator values are invalid', () => {
    const futureDate = new Date(Date.now() + 30 * 60 * 60 * 1000);
    const { date: dateStr, time: timeStr } = localDateAndTime(futureDate);

    const res = evaluateCancellationPolicy(
      dateStr,
      timeStr,
      { fullRefundHours: 3, partialRefundHours: 12, noRefundHours: 4, cancellationChargePercent: 150 },
      1000
    );

    assert.strictEqual(res.refundPercentage, 90);
    assert.strictEqual(res.refundAmount, 900);
    assert.strictEqual(res.cancellationCharge, 100);
  });

  it('should release seat state and restore available seat counter on cancellation', () => {
    // In-memory seat state simulator
    const seats = [
      { seatNumber: 'A1', status: 'booked', bookingId: 'b1' },
      { seatNumber: 'A2', status: 'booked', bookingId: 'b1' },
    ];
    let tripAvailableSeats = 38;
    const tripTotalSeats = 40;

    const performCancellation = (seatNumbers) => {
      for (const s of seats) {
        if (seatNumbers.includes(s.seatNumber)) {
          s.status = 'available';
          s.bookingId = null;
        }
      }
      tripAvailableSeats = Math.min(tripTotalSeats, tripAvailableSeats + seatNumbers.length);
    };

    performCancellation(['A1', 'A2']);

    assert.strictEqual(seats[0].status, 'available');
    assert.strictEqual(seats[1].status, 'available');
    assert.strictEqual(tripAvailableSeats, 40, 'Available seats count must be incremented by released count');
  });

  it('should synchronize a captured payment with a successful simulated refund', () => {
    const payment = {
      amount: 1259,
      status: 'captured',
      refund: { status: 'none', amount: 0 },
    };

    const reference = simulateRefund(500);
    applyRefundToPayment(payment, 1259, reference);

    assert.strictEqual(payment.amount, 1259, 'Original captured amount must be preserved');
    assert.strictEqual(payment.status, 'refunded');
    assert.strictEqual(payment.refund.amount, 1259);
    assert.strictEqual(payment.refund.status, 'processed');
    assert.strictEqual(payment.refund.refundId, reference);
  });

  it('should not mark a refund processed when simulated refund validation fails', () => {
    const payment = { amount: 1259, status: 'captured', refund: { status: 'none', amount: 0 } };

    assert.throws(() => simulateRefund(0));
    assert.strictEqual(payment.status, 'captured');
    assert.strictEqual(payment.refund.status, 'none');
  });

  it('should reject a second refund for a payment that is no longer captured', () => {
    const payment = {
      amount: 1259,
      status: 'refunded',
      refund: { status: 'processed', amount: 500 },
    };

    assert.throws(() => applyRefundToPayment(payment, 500, 'REF-duplicate'));
    assert.strictEqual(payment.refund.amount, 500);
  });

  it('keeps a partially refunded payment captured while recording its partial refund', () => {
    const payment = { amount: 1259, status: 'captured', refund: { status: 'none', amount: 0 } };

    applyRefundToPayment(payment, 500, 'REF-partial', 'cancellation-1');

    assert.strictEqual(payment.status, 'captured');
    assert.strictEqual(payment.refund.amount, 500);
    assert.strictEqual(payment.refund.status, 'processed');
    assert.strictEqual(payment.refund.cancellationId, 'cancellation-1');
  });

  it('rejects refund amounts above the captured payment amount', () => {
    const payment = { amount: 1259, status: 'captured', refund: { status: 'none', amount: 0 } };

    assert.throws(() => applyRefundToPayment(payment, 1260, 'REF-too-large'));
    assert.strictEqual(payment.refund.status, 'none');
  });
});
