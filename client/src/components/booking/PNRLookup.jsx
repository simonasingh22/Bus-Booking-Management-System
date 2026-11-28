import { useState } from 'react';
import { Search } from 'lucide-react';
import api from '../../services/api';

export default function PNRLookup() {
  const [pnr, setPnr] = useState('');
  const [booking, setBooking] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event) => {
    event.preventDefault();
    const reference = pnr.trim().toUpperCase();
    if (!reference) {
      setError('Enter your PNR to look up a ticket.');
      setBooking(null);
      return;
    }

    setLoading(true);
    setError('');
    setBooking(null);
    try {
      const response = await api.get(`/bookings/pnr/${encodeURIComponent(reference)}`);
      if (response.data?.success && response.data?.data?.booking) {
        setBooking(response.data.data.booking);
      } else {
        setError(response.data?.message || 'Ticket details could not be loaded.');
      }
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Ticket lookup is temporarily unavailable.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section aria-labelledby="pnr-lookup-heading" style={{ padding: '2rem 1.5rem 4rem' }}>
      <div className="container" style={{ maxWidth: '800px' }}>
        <div style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: '16px', padding: '1.5rem' }}>
          <h2 id="pnr-lookup-heading" style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '0.4rem' }}>
            Find your ticket
          </h2>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem', marginBottom: '1rem' }}>
            Enter the PNR from your booking confirmation to view the itinerary and seat details.
          </p>
          <form onSubmit={handleSubmit} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <label htmlFor="pnr-input" className="sr-only">PNR</label>
            <input
              id="pnr-input"
              value={pnr}
              onChange={(event) => setPnr(event.target.value)}
              maxLength={40}
              autoComplete="off"
              placeholder="Enter PNR"
              style={{ flex: '1 1 220px', padding: '0.7rem 0.85rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}
            />
            <button type="submit" disabled={loading} className="btn btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <Search size={16} /> {loading ? 'Looking up…' : 'Look up PNR'}
            </button>
          </form>

          {error && <p role="alert" style={{ color: '#f87171', marginTop: '0.85rem', fontSize: '0.875rem' }}>{error}</p>}

          {booking && (
            <div aria-live="polite" style={{ marginTop: '1rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '10px', background: 'var(--color-bg-primary)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <strong>{booking.pnr}</strong>
                <span style={{ textTransform: 'capitalize', color: booking.bookingStatus === 'confirmed' ? 'var(--color-accent-light)' : 'var(--color-text-secondary)' }}>
                  {booking.bookingStatus}
                </span>
              </div>
              <p style={{ color: 'var(--color-text-primary)' }}>
                {booking.routeId?.sourceCity} → {booking.routeId?.destinationCity}
              </p>
              <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem', marginTop: '0.25rem' }}>
                {typeof booking.tripId?.departureDate === 'string' ? booking.tripId.departureDate.slice(0, 10) : ''}
                {booking.tripId?.departureTime ? ` · ${booking.tripId.departureTime}` : ''}
                {booking.busId?.name ? ` · ${booking.busId.name}` : ''}
              </p>
              <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem', marginTop: '0.25rem' }}>
                Seats: {booking.passengers?.map((passenger) => passenger.seatNumber).join(', ') || 'Not available'}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
