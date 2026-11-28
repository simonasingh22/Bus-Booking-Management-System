const MIN_JWT_SECRET_BYTES = 32;

/** Return the configured JWT secret or fail closed without revealing it. */
const getJwtSecret = (env = process.env) => {
  const secret = env.JWT_SECRET;
  if (
    typeof secret !== 'string' ||
    secret.trim().length === 0 ||
    Buffer.byteLength(secret, 'utf8') < MIN_JWT_SECRET_BYTES
  ) {
    throw new Error(
      `JWT_SECRET is required and must be at least ${MIN_JWT_SECRET_BYTES} bytes. Configure it in the server environment.`
    );
  }
  return secret;
};

module.exports = { getJwtSecret, MIN_JWT_SECRET_BYTES };
