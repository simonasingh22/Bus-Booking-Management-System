const mongoose = require('mongoose');
const Operator = require('../modules/operators/Operator.model');
const Bus = require('../modules/buses/Bus.model');
const Trip = require('../modules/trips/Trip.model');
const { AppError } = require('./helpers');

const idOf = (value) => value?._id || value;
const sameId = (left, right) => Boolean(left && right) && String(idOf(left)) === String(idOf(right));

const getActiveOperatorCompanyId = async (user) => {
  if (user?.role !== 'operator') return null;
  const operatorId = idOf(user.operatorId);
  if (!operatorId || !mongoose.isValidObjectId(operatorId)) {
    throw new AppError('Your account is not linked to an active operator profile.', 403);
  }
  const operator = await Operator.findOne({ _id: operatorId, isActive: true }).select('_id');
  if (!operator) {
    throw new AppError('Your operator profile is missing or inactive.', 403);
  }
  return operator._id;
};

const assertOperatorOwnsBus = (companyId, bus) => {
  if (!bus || !sameId(bus.operatorId, companyId)) {
    throw new AppError('Resource not found.', 404);
  }
};

const resolveTripCompany = async (trip) => {
  if (!trip?._id || !trip.operatorId || !trip.busId) return null;
  const bus = await Bus.findById(idOf(trip.busId)).select('operatorId');
  if (!bus || !sameId(trip.operatorId, bus.operatorId)) return null;
  return idOf(bus.operatorId);
};

const assertOperatorOwnsTrip = async (companyId, trip) => {
  const tripCompanyId = await resolveTripCompany(trip);
  if (!tripCompanyId || !sameId(tripCompanyId, companyId)) {
    throw new AppError('Resource not found.', 404);
  }
  return tripCompanyId;
};

const resolveBookingCompany = async (booking) => {
  if (!booking?._id || !booking.tripId || !booking.busId || !booking.operatorId) return null;
  const trip = await Trip.findById(idOf(booking.tripId)).select('operatorId busId');
  if (!trip || !trip.operatorId || !trip.busId) return null;
  const bus = await Bus.findById(idOf(trip.busId)).select('operatorId');
  if (
    !bus ||
    !sameId(trip.operatorId, bus.operatorId) ||
    !sameId(booking.busId, trip.busId) ||
    !sameId(booking.operatorId, bus.operatorId)
  ) {
    return null;
  }
  return idOf(bus.operatorId);
};

const assertOperatorOwnsBooking = async (companyId, booking) => {
  const bookingCompanyId = await resolveBookingCompany(booking);
  if (!bookingCompanyId || !sameId(bookingCompanyId, companyId)) {
    throw new AppError('Booking not found.', 404);
  }
  return bookingCompanyId;
};

const getOperatorTripPairs = async (companyId) => {
  const trips = await Trip.find({ operatorId: companyId }).select('_id busId operatorId');
  if (!trips.length) return [];
  const busIds = trips.map((trip) => idOf(trip.busId)).filter(Boolean);
  const buses = await Bus.find({ _id: { $in: busIds }, operatorId: companyId }).select('_id operatorId');
  const ownedBusIds = new Set(buses.filter((bus) => sameId(bus.operatorId, companyId)).map((bus) => String(bus._id)));
  return trips
    .filter((trip) => sameId(trip.operatorId, companyId) && ownedBusIds.has(String(idOf(trip.busId))))
    .map((trip) => ({ tripId: idOf(trip._id), busId: idOf(trip.busId), operatorId: companyId }));
};

const applyOperatorBookingScope = (query, pairs) => {
  if (!pairs.length) {
    query._id = { $in: [] };
    return query;
  }
  const companyPairs = pairs.map(({ tripId, busId, operatorId }) => ({ tripId, busId, operatorId }));
  query.$and = [...(query.$and || []), { $or: companyPairs }];
  return query;
};

const getOperatorBookingFilter = (pairs) => {
  const query = {};
  applyOperatorBookingScope(query, pairs);
  return query;
};

const applyOperatorTripScope = (query, tripIds) => {
  if (!tripIds.length) {
    query._id = { $in: [] };
    return query;
  }
  query._id = { ...(query._id || {}), $in: tripIds };
  return query;
};

const filterOwnedTrips = async (companyId, trips) => {
  const busIds = trips.map((trip) => idOf(trip.busId)).filter(Boolean);
  if (!busIds.length) return [];
  const buses = await Bus.find({ _id: { $in: busIds }, operatorId: companyId }).select('_id operatorId');
  const ownedBusIds = new Set(buses.filter((bus) => sameId(bus.operatorId, companyId)).map((bus) => String(bus._id)));
  return trips.filter((trip) =>
    sameId(trip.operatorId, companyId) && ownedBusIds.has(String(idOf(trip.busId)))
  );
};

module.exports = {
  idOf,
  sameId,
  getActiveOperatorCompanyId,
  assertOperatorOwnsBus,
  assertOperatorOwnsTrip,
  resolveTripCompany,
  resolveBookingCompany,
  assertOperatorOwnsBooking,
  getOperatorTripPairs,
  applyOperatorBookingScope,
  getOperatorBookingFilter,
  applyOperatorTripScope,
  filterOwnedTrips,
};
