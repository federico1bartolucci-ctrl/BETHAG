const CONNECTION_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;
const SOCKET_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Bound each restore S3 request while retaining a generous transfer window
 * for large Storage objects. socketTimeout is the idle-connection cutoff;
 * throwOnRequestTimeout makes requestTimeout a hard request/response deadline.
 * The pinned restore SDK must support throwOnRequestTimeout (v3.910.0+).
 */
export function createStorageRestoreS3RequestHandlerOptions() {
  return {
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
    throwOnRequestTimeout: true,
    socketTimeout: SOCKET_TIMEOUT_MS,
  };
}
