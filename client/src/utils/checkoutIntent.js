export const restoreAvailableSeats = (requestedSeats, currentSeats, maxSeats = 6) => {
  const seatNumbers = [...new Set(
    (Array.isArray(requestedSeats) ? requestedSeats : [])
      .map((seat) => typeof seat?.seatNumber === 'string' ? seat.seatNumber : null)
      .filter(Boolean)
  )];
  const availableByNumber = new Map(
    (Array.isArray(currentSeats) ? currentSeats : [])
      .filter((seat) => seat.status === 'available')
      .map((seat) => [seat.seatNumber, seat])
  );
  const seats = seatNumbers
    .map((seatNumber) => availableByNumber.get(seatNumber))
    .filter(Boolean)
    .slice(0, maxSeats);

  return { seats, unavailableCount: seatNumbers.length - seats.length };
};
