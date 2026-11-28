import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getLocalDateOffset, shiftLocalDate, formatLocalDateLabel } from '../src/utils/localDate.js';
import { restoreAvailableSeats } from '../src/utils/checkoutIntent.js';

describe('frontend and API integration helpers', () => {
  it('formats and shifts travel dates using calendar dates', () => {
    assert.equal(getLocalDateOffset(1, new Date(2026, 0, 1, 12)), '2026-01-02');
    assert.equal(shiftLocalDate('2028-02-28', 1), '2028-02-29');
    assert.equal(shiftLocalDate('2028-03-01', -1), '2028-02-29');
    assert.match(formatLocalDateLabel('2026-01-01', 'en-IN', { day: 'numeric', month: 'short' }), /Jan/);
  });

  it('restores only currently available server seats and uses server fare data', () => {
    const currentSeats = [
      { seatNumber: 'A1', status: 'available', fare: 850 },
      { seatNumber: 'A2', status: 'locked', fare: 600 },
    ];
    const result = restoreAvailableSeats([
      { seatNumber: 'A1', fare: 1 },
      { seatNumber: 'A2', fare: 1 },
      { seatNumber: 'A1', fare: 1 },
      { seatNumber: 'missing', fare: 1 },
    ], currentSeats);

    assert.deepEqual(result.seats, [currentSeats[0]]);
    assert.equal(result.unavailableCount, 2);
    assert.equal(result.seats[0].fare, 850);
  });
});
