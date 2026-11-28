# Bus Booking Client

The frontend is a React and Vite application written in JavaScript. The root [README](../README.md) documents full project setup, API configuration, payment test mode, and deployment requirements.

## Development

From this directory, install dependencies with `npm install` and start the Vite development server with `npm run dev`. The local server uses `http://localhost:5173` and proxies `/api` requests to `http://localhost:5000`.

## Verification

- `npm test` runs the frontend helper tests using Node.js built-in `node:test`.
- `npm run build` creates the deployable static site in `dist/`.
- `npm run lint` runs Oxlint; resolve errors and review any warnings.

For a deployed frontend, set `VITE_API_URL` to the backend API base URL ending in `/api` before building. Set `VITE_RAZORPAY_KEY_ID` only to the public Razorpay test key ID. Never place gateway secrets in frontend variables.
