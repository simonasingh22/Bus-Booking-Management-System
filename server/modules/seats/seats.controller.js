const crypto = require('crypto');
const Seat = require('./Seat.model');
const Trip = require('../trips/Trip.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const { assertOperatorOwnsTrip } = require('../../utils/operatorAuthorization');
const { normalizeSeatNumbers } = require('../../utils/seatIntegrity');

const toPublicSeat = (seat) => ({
  _id: seat._id,
  tripId: seat.tripId,
  busId: seat.busId,
  seatNumber: seat.seatNumber,
  deck: seat.deck,
  seatType: seat.seatType,
  row: seat.row,
  column: seat.column,
  fare: seat.fare,
  status: seat.status,
  isLadiesOnly: seat.isLadiesOnly,
});

/**
 * @desc    Get all seats for a trip with automatic expired lock clearance
 * @route   GET /api/seats/trip/:tripId
 * @access  Public
 */
const getSeatsByTrip = asyncHandler(async (req, res, next) => {
  const { tripId } = req.params;

  const trip = await Trip.findById(tripId);
  if (!trip) {
    return next(new AppError('Trip not found.', 404));
  }

  // Auto-release expired locks on read
  const now = new Date();
  await Seat.updateMany(
    { tripId, status: 'locked', lockExpiresAt: { $lte: now } },
    { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null }
  );

  const seats = await Seat.find({ tripId }).sort({ deck: 1, row: 1, column: 1 });

  // Compute live seat metrics
  const availableCount = seats.filter((s) => s.status === 'available').length;
  const lockedCount = seats.filter((s) => s.status === 'locked').length;
  const bookedCount = seats.filter((s) => s.status === 'booked').length;

  sendSuccess(res, 200, 'Seats retrieved successfully.', {
    tripId,
    total: seats.length,
    counts: {
      available: availableCount,
      locked: lockedCount,
      booked: bookedCount,
    },
    seats: seats.map(toPublicSeat),
  });
});

/**
 * @desc    Temporarily lock seats during checkout (Atomic Concurrency Protection)
 * @route   POST /api/seats/lock
 * @access  Private (Authenticated User)
 */
const lockSeats = asyncHandler(async (req, res, next) => {
  const { tripId, seatNumbers } = req.body;

  if (!tripId) {
    return next(new AppError('Please provide tripId and an array of seatNumbers to lock.', 400));
  }
  let normalizedSeats;
  try {
    normalizedSeats = normalizeSeatNumbers(seatNumbers);
  } catch (error) {
    return next(error);
  }

  const trip = await Trip.findById(tripId);
  if (!trip || trip.status !== 'scheduled') {
    return next(new AppError('Trip is no longer accepting new bookings.', 400));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  const now = new Date();
  const lockExpiresAt = new Date(now.getTime() + 10 * 60 * 1000); // 10 minutes lock
  const lockToken = crypto.randomUUID();

  const successfullyLocked = [];
  const newlyLocked = [];

  // Atomic lock attempt for each seat
  try {
    for (const seatNum of normalizedSeats) {
      const lockedDoc = await Seat.findOneAndUpdate(
        {
          tripId,
          seatNumber: seatNum,
          $or: [
            { status: 'available' },
            { status: 'locked', lockExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'locked',
            lockedBy: req.user._id,
            lockedAt: now,
            lockExpiresAt,
            lockToken,
          },
        },
        { new: true }
      );

      if (lockedDoc) {
        newlyLocked.push(seatNum);
        successfullyLocked.push(seatNum);
        continue;
      }

      // Re-lock by the same customer extends the existing lock without making
      // that pre-existing reservation part of this batch's rollback.
      const renewedLock = await Seat.findOneAndUpdate(
        {
          tripId,
          seatNumber: seatNum,
          status: 'locked',
          lockedBy: req.user._id,
          lockExpiresAt: { $gt: now },
        },
        { $set: { lockExpiresAt, lockToken } },
        { new: true }
      );

      if (!renewedLock) {
        await Seat.updateMany(
          {
            tripId,
            seatNumber: { $in: newlyLocked },
            status: 'locked',
            lockedBy: req.user._id,
            lockToken,
          },
          { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
        );
        return next(
          new AppError(
            `Seat ${seatNum} was just selected by another passenger. Please choose an available seat.`,
            409
          )
        );
      }
      successfullyLocked.push(seatNum);
    }
  } catch (error) {
    if (newlyLocked.length) {
      await Seat.updateMany(
        {
          tripId,
          seatNumber: { $in: newlyLocked },
          status: 'locked',
          lockedBy: req.user._id,
          lockToken,
        },
        { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
      );
    }
    throw error;
  }

  // A trip may have been cancelled after the initial read but while the batch
  // was acquiring its seats. Recheck before returning a successful lock.
  const stillOpenTrip = await Trip.findOne({ _id: tripId, status: 'scheduled' }).select('_id');
  if (!stillOpenTrip) {
    await Seat.updateMany(
      {
        tripId,
        seatNumber: { $in: successfullyLocked },
        status: 'locked',
        lockedBy: req.user._id,
        lockToken,
      },
      { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
    );
    return next(new AppError('Trip is no longer accepting new bookings.', 409));
  }

  await logAuditAction({
    req,
    action: 'SEAT_LOCK',
    entityType: 'Seat',
    entityId: tripId,
    details: { seats: successfullyLocked, lockExpiresAt },
  });

  sendSuccess(res, 200, 'Seats locked successfully for 10 minutes.', {
    tripId,
    lockedSeats: successfullyLocked,
    lockExpiresAt,
  });
});

/**
 * @desc    Release locked seats (User deselects or checkout abandoned)
 * @route   POST /api/seats/release
 * @access  Private (Authenticated User)
 */
const releaseSeats = asyncHandler(async (req, res, next) => {
  const { tripId, seatNumbers } = req.body;

  if (!tripId) {
    return next(new AppError('Please provide tripId and seatNumbers.', 400));
  }
  let normalizedSeats;
  try {
    normalizedSeats = normalizeSeatNumbers(seatNumbers);
  } catch (error) {
    return next(error);
  }

  if (req.user.role === 'operator') {
    const trip = await Trip.findById(tripId);
    if (!trip) return next(new AppError('Trip not found.', 404));
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  const query = {
    tripId,
    seatNumber: { $in: normalizedSeats },
    status: 'locked',
  };

  // Only the user who locked it or admin can release it
  if (req.user.role !== 'admin') {
    query.lockedBy = req.user._id;
  }

  await Seat.updateMany(query, {
    status: 'available',
    lockedBy: null,
    lockedAt: null,
    lockExpiresAt: null,
    lockToken: null,
  });

  await logAuditAction({
    req,
    action: 'SEAT_RELEASE',
    entityType: 'Seat',
    entityId: tripId,
    details: { seats: normalizedSeats },
  });

  sendSuccess(res, 200, 'Seats released successfully.', { tripId, releasedSeats: normalizedSeats });
});

module.exports = {
  getSeatsByTrip,
  lockSeats,
  releaseSeats,
  toPublicSeat,
};
