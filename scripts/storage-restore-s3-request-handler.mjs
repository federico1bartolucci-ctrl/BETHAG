const CONNECTION_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;
const SOCKET_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Bound each restore S3 request while retaining a generous transfer window
 * for large Storage objects. socketTimeout is the inactivity cutoff for the
 * underlying connection; requestTimeout is kept aligned with the backup path.
 */
export function createStorageRestoreS3RequestHandlerOptions() {
  return {
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  };
}
