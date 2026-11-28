const { AppError } = require('./helpers');

const normalizeSeatNumbers = (seatNumbers, maxSeats = 6) => {
  if (!Array.isArray(seatNumbers) || seatNumbers.length === 0) {
    throw new AppError('Please provide at least one seat number.', 400);
  }
  if (seatNumbers.length > maxSeats) {
    throw new AppError(`You can select a maximum of ${maxSeats} seats per transaction.`, 400);
  }

  const normalized = seatNumbers.map((seatNumber) => {
    if (typeof seatNumber !== 'string' || !seatNumber.trim()) {
      throw new AppError('Each seat number must be a non-empty string.', 400);
    }
    return seatNumber.trim().toUpperCase();
  });

  if (new Set(normalized).size !== normalized.length) {
    throw new AppError('A seat can only be selected once per transaction.', 400);
  }
  return normalized;
};

const claimSeatForBooking = ({ Seat, tripId, seatNumber, userId, bookingId, passenger, now }) =>
  Seat.findOneAndUpdate(
    {
      tripId,
      seatNumber,
      $or: [
        { status: 'available' },
        { status: 'locked', lockExpiresAt: { $lte: now } },
        { status: 'locked', lockedBy: userId, lockExpiresAt: { $gt: now } },
      ],
    },
    {
      $set: {
        status: 'booked',
        bookingId,
        passenger,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
        lockToken: null,
      },
    },
    { new: true }
  );

const releaseBookingSeatClaims = ({ Seat, tripId, bookingId, seatNumbers }) => {
  if (!seatNumbers.length) return Promise.resolve({ modifiedCount: 0 });
  return Seat.updateMany(
    {
      tripId,
      seatNumber: { $in: seatNumbers },
      status: 'booked',
      bookingId,
    },
    {
      $set: {
        status: 'available',
        bookingId: null,
        passenger: null,
        lockedBy: null,
        lockedAt: null,
        lockExpiresAt: null,
        lockToken: null,
      },
    }
  );
};

module.exports = {
  normalizeSeatNumbers,
  claimSeatForBooking,
  releaseBookingSeatClaims,
};
