const mongoose = require('mongoose');
const Booking = require('./Booking.model');
const Trip = require('../trips/Trip.model');
const Seat = require('../seats/Seat.model');
const Payment = require('../payments/Payment.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const {
  getAuthenticatedBookingFilter,
  assertCanReadBooking,
} = require('../../utils/bookingAuthorization');
const {
  getOperatorTripPairs,
  applyOperatorBookingScope,
  assertOperatorOwnsTrip,
} = require('../../utils/operatorAuthorization');
const {
  normalizeSeatNumbers,
  claimSeatForBooking,
  releaseBookingSeatClaims,
} = require('../../utils/seatIntegrity');
const { parsePagination, literalRegex } = require('../../utils/queryValidation');

/**
 * @desc    Create a confirmed bus booking (Passenger Journey & Concurrency Check)
 * @route   POST /api/bookings
 * @access  Private (Authenticated User)
 */
const createBooking = asyncHandler(async (req, res, next) => {
  const {
    tripId,
    passengers,
    boardingPoint,
    droppingPoint,
    contactDetails,
    idempotencyKey: requestedIdempotencyKey,
    paymentMethod = 'razorpay',
    razorpayPaymentId,
    razorpayOrderId,
  } = req.body;
  let idempotencyKey = requestedIdempotencyKey;
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
      return next(new AppError('Idempotency key must be a non-empty string of at most 128 characters.', 400));
    }
    idempotencyKey = idempotencyKey.trim();
  }

  // 1. Idempotency Check (prevents duplicate submission on network retries)
  if (idempotencyKey) {
    const existingBooking = await Booking.findOne({
      idempotencyKey,
      ...getAuthenticatedBookingFilter(req.user),
    })
      .populate('tripId')
      .populate('busId')
      .populate('operatorId')
      .populate('routeId');

    if (existingBooking) {
      if (existingBooking.bookingStatus !== 'confirmed') {
        return next(new AppError('A booking request with this idempotency key is already being processed or has failed.', 409));
      }
      return sendSuccess(res, 200, 'Existing booking returned (idempotent).', {
        booking: existingBooking,
      });
    }
  }

  // 2. Validate Inputs
  if (!tripId || !passengers || !Array.isArray(passengers) || passengers.length === 0) {
    return next(new AppError('Please provide tripId and a list of passengers.', 400));
  }

  if (passengers.length > 6) {
    return next(new AppError('Maximum of 6 passengers permitted per booking.', 400));
  }

  if (!boardingPoint || !droppingPoint || !contactDetails) {
    return next(new AppError('Please provide boardingPoint, droppingPoint, and contactDetails.', 400));
  }

  const trip = await Trip.findById(tripId);
  if (!trip || trip.status !== 'scheduled') {
    return next(new AppError('This trip is not open for new bookings.', 400));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  let seatNumbers;
  try {
    seatNumbers = normalizeSeatNumbers(passengers.map((passenger) => passenger?.seatNumber));
  } catch (error) {
    return next(error);
  }

  // 3. Concurrency & Seat Integrity Check
  const seats = await Seat.find({
    tripId,
    seatNumber: { $in: seatNumbers },
  });

  if (seats.length !== seatNumbers.length) {
    return next(new AppError('One or more selected seats do not exist on this bus.', 400));
  }

  const now = new Date();
  for (const s of seats) {
    if (s.status === 'booked') {
      return next(
        new AppError(
          `Seat ${s.seatNumber} has already been confirmed by another passenger.`,
          409 // Conflict
        )
      );
    }

    // If locked, must be locked by the CURRENT user and not expired
    if (
      s.status === 'locked' &&
      s.lockExpiresAt > now &&
      String(s.lockedBy) !== String(req.user._id)
    ) {
      return next(
        new AppError(
          `Seat ${s.seatNumber} is temporarily reserved by another passenger.`,
          409 // Conflict
        )
      );
    }
  }

  // 4. Calculate Fares
  let totalBaseFare = 0;
  const enrichedPassengers = passengers.map((p) => {
    const seatNumber = p.seatNumber.trim().toUpperCase();
    const seatDoc = seats.find((s) => s.seatNumber === seatNumber);
    const fare = seatDoc ? seatDoc.fare : trip.fares.seater;
    totalBaseFare += fare;

    return {
      seatNumber,
      deck: seatDoc?.deck || 'lower',
      seatType: seatDoc?.seatType || 'seater',
      name: p.name.trim(),
      age: Number(p.age),
      gender: p.gender.toLowerCase(),
      fare,
    };
  });

  const gstAmount = Math.round(totalBaseFare * 0.05); // 5% GST
  const discountAmount = 0;
  const totalAmount = totalBaseFare + gstAmount - discountAmount;

  const verifiedPayment = await Payment.findOne({
    userId: req.user._id,
    razorpayOrderId,
    razorpayPaymentId,
    status: 'captured',
    amount: totalAmount,
  });
  if (!verifiedPayment) {
    return next(new AppError('Payment must be verified before confirming the booking.', 402));
  }
  if (verifiedPayment.bookingId) {
    return next(new AppError('This payment is already linked to a booking.', 409));
  }

  // Persist a pending reservation first. The status becomes confirmed only
  // after every seat is claimed and the trip counter/payment link are updated.
  let booking;
  try {
    booking = await Booking.create({
      userId: req.user._id,
      tripId: trip._id,
      operatorId: trip.operatorId,
      busId: trip.busId,
      routeId: trip.routeId,
      passengers: enrichedPassengers,
      totalSeats: passengers.length,
      totalBaseFare,
      gstAmount,
      discountAmount,
      totalAmount,
      boardingPoint,
      droppingPoint,
      contactDetails,
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      idempotencyKey,
    });
  } catch (error) {
    if (error.code === 11000 && idempotencyKey) {
      const existingBooking = await Booking.findOne({ userId: req.user._id, idempotencyKey })
        .populate('tripId')
        .populate('busId')
        .populate('operatorId')
        .populate('routeId');
      if (existingBooking?.bookingStatus === 'confirmed') {
        return sendSuccess(res, 200, 'Existing booking returned (idempotent).', { booking: existingBooking });
      }
      if (existingBooking) {
        return next(new AppError('A booking request with this idempotency key is already being processed or has failed.', 409));
      }
      if (error.keyPattern?.idempotencyKey) {
        return next(new AppError('This idempotency key is already in use.', 409));
      }
    }
    throw error;
  }

  const claimedSeats = [];
  let tripCounterUpdated = false;
  try {
    // Each write is conditional on the seat still being available, expired, or
    // actively locked by this customer. A competing request can claim none of
    // the same seats after this write succeeds.
    for (const passenger of enrichedPassengers) {
      const claimed = await claimSeatForBooking({
        Seat,
        tripId,
        seatNumber: passenger.seatNumber,
        userId: req.user._id,
        bookingId: booking._id,
        passenger: { name: passenger.name, age: passenger.age, gender: passenger.gender },
        now,
      });
      if (!claimed) {
        throw new AppError(`Seat ${passenger.seatNumber} is no longer available. Please choose another seat.`, 409);
      }
      claimedSeats.push(passenger.seatNumber);
    }

    const updatedTrip = await Trip.findOneAndUpdate(
      { _id: trip._id, status: 'scheduled', availableSeats: { $gte: passengers.length } },
      { $inc: { availableSeats: -passengers.length } },
      { new: true }
    );
    if (!updatedTrip) {
      throw new AppError('Trip availability changed. Please refresh the seat layout and try again.', 409);
    }
    tripCounterUpdated = true;

    // Link the already verified payment; never create a second payment record.
    verifiedPayment.bookingId = booking._id;
    await verifiedPayment.save();

    booking.paymentId = verifiedPayment._id;
    booking.paymentStatus = 'paid';
    booking.bookingStatus = 'confirmed';
    await booking.save();
  } catch (error) {
    const cleanup = [
      releaseBookingSeatClaims({ Seat, tripId, bookingId: booking._id, seatNumbers: claimedSeats }),
      ...(tripCounterUpdated
        ? [Trip.updateOne({ _id: trip._id }, { $inc: { availableSeats: passengers.length } })]
        : []),
      Payment.updateOne(
        { _id: verifiedPayment._id, bookingId: booking._id },
        { $set: { bookingId: null } }
      ),
    ];
    const cleanupResults = await Promise.allSettled(cleanup);
    verifiedPayment.bookingId = null;
    booking.bookingStatus = 'failed';
    booking.paymentStatus = 'pending';
    booking.paymentId = null;
    try {
      await booking.save();
    } catch {
      return next(new AppError('Booking finalization failed and requires support review.', 500));
    }
    if (cleanupResults.some((result) => result.status === 'rejected')) {
      return next(new AppError('Booking finalization failed and requires support review.', 500));
    }
    return next(error);
  }

  // 9. Log Material Audit Action
  await logAuditAction({
    req,
    action: 'BOOKING_CONFIRM',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      totalSeats: booking.totalSeats,
      seats: seatNumbers,
      amount: totalAmount,
    },
  });

  const populatedBooking = await Booking.findById(booking._id)
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime fares status boardingPoints droppingPoints')
    .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
    .populate('operatorId', 'name contactPhone rating logo')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState distanceKm estimatedDurationMinutes');

  sendSuccess(res, 201, 'Booking confirmed successfully!', {
    booking: populatedBooking,
    payment: {
      _id: verifiedPayment._id,
      bookingId: verifiedPayment.bookingId,
      amount: verifiedPayment.amount,
      currency: verifiedPayment.currency,
      status: verifiedPayment.status,
    },
  });
});

/**
 * @desc    Get booking details by ID
 * @route   GET /api/bookings/:id
 * @access  Private
 */
const getBookingById = asyncHandler(async (req, res, next) => {
  const booking = await Booking.findById(req.params.id)
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime fares status boardingPoints droppingPoints')
    .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
    .populate('operatorId', 'name contactPhone rating logo')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState distanceKm estimatedDurationMinutes')
    .populate('paymentId', 'amount currency status refund createdAt updatedAt');

  await assertCanReadBooking(req.user, booking, req.operatorCompanyId);

  sendSuccess(res, 200, 'Booking retrieved successfully.', { booking });
});

/**
 * @desc    Get booking by unique PNR
 * @route   GET /api/bookings/pnr/:pnr
 * @access  Public / Private
 */
const getBookingByPNR = asyncHandler(async (req, res, next) => {
  const booking = await Booking.findOne({ pnr: req.params.pnr.trim().toUpperCase() })
    .select(
      'pnr bookingStatus tripId busId operatorId routeId passengers.seatNumber passengers.deck passengers.seatType boardingPoint.pointName boardingPoint.time droppingPoint.pointName droppingPoint.time'
    )
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime')
    .populate('busId', 'name busNumber busType')
    .populate('operatorId', 'name')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState');

  if (!booking) {
    return next(new AppError(`No booking found with PNR ${req.params.pnr}.`, 404));
  }

  const asObject = (value) => value?.toObject ? value.toObject() : value;
  const pick = (value, fields) => {
    const object = asObject(value);
    if (!object) return null;
    return Object.fromEntries(fields
      .filter((field) => object[field] !== undefined && object[field] !== null)
      .map((field) => [field, object[field]]));
  };
  const publicBooking = {
    pnr: booking.pnr,
    bookingStatus: booking.bookingStatus,
    tripId: pick(booking.tripId, ['tripCode', 'departureDate', 'departureTime', 'arrivalDate', 'arrivalTime']),
    busId: pick(booking.busId, ['name', 'busNumber', 'busType']),
    operatorId: pick(booking.operatorId, ['name']),
    routeId: pick(booking.routeId, ['sourceCity', 'sourceState', 'destinationCity', 'destinationState']),
    passengers: (booking.passengers || []).map((passenger) =>
      pick(passenger, ['seatNumber', 'deck', 'seatType'])
    ),
    boardingPoint: pick(booking.boardingPoint, ['pointName', 'time']),
    droppingPoint: pick(booking.droppingPoint, ['pointName', 'time']),
  };

  sendSuccess(res, 200, 'Booking details retrieved by PNR.', { booking: publicBooking });
});

/**
 * @desc    Get all bookings for logged-in customer
 * @route   GET /api/bookings/my-bookings
 * @access  Private (Customer)
 */
const getMyBookings = asyncHandler(async (req, res) => {
  const bookings = await Booking.find(getAuthenticatedBookingFilter(req.user))
    .populate('tripId')
    .populate('busId', 'name busNumber busType amenities')
    .populate('operatorId', 'name contactPhone rating')
    .populate('routeId', 'sourceCity destinationCity')
    .sort({ createdAt: -1 });

  sendSuccess(res, 200, 'User bookings retrieved successfully.', {
    count: bookings.length,
    bookings,
  });
});

/**
 * @desc    Get all bookings (Admin/Operator dashboard)
 * @route   GET /api/bookings
 * @access  Private (Admin or Operator)
 */
const getAllBookings = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 15 });

  const query = {};

  if (req.user.role === 'operator') {
    const pairs = await getOperatorTripPairs(req.operatorCompanyId);
    applyOperatorBookingScope(query, pairs);
  } else if (req.query.operatorId) {
    if (!mongoose.isValidObjectId(req.query.operatorId)) {
      throw new AppError('operatorId must be a valid identifier.', 400);
    }
    query.operatorId = req.query.operatorId;
  }

  if (req.query.tripId) {
    if (!mongoose.isValidObjectId(req.query.tripId)) {
      throw new AppError('tripId must be a valid identifier.', 400);
    }
    query.tripId = req.query.tripId;
  }

  if (req.query.status) {
    if (typeof req.query.status !== 'string' || !Booking.schema.path('bookingStatus').enumValues.includes(req.query.status)) {
      throw new AppError('status is not supported.', 400);
    }
    query.bookingStatus = req.query.status;
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) {
      query.$or = [
        { pnr: searchRegex },
        { 'contactDetails.email': searchRegex },
        { 'contactDetails.phone': searchRegex },
        { 'passengers.name': searchRegex },
      ];
    }
  }

  const [bookings, total] = await Promise.all([
    Booking.find(query)
      .populate('userId', 'name email phone')
      .populate('operatorId', 'name')
      .populate('busId', 'name busNumber')
      .populate('routeId', 'sourceCity destinationCity')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Booking.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Bookings directory retrieved successfully.', {
    bookings,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

module.exports = {
  createBooking,
  getBookingById,
  getBookingByPNR,
  getMyBookings,
  getAllBookings,
};
