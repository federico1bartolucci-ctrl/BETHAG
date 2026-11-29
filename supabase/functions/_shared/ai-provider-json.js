import { aiProviderFailure } from "./ai-provider-failure.js";

function safeErrorName(error) {
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : "Error";
}

/**
 * Call an AI provider endpoint and normalize transport, invalid-JSON and HTTP
 * failures to the phase-specific public error contract. The original error and
 * provider payload are retained only for server-side diagnostics.
 */
export async function requestAiProviderJson(fetchImpl, input, init, phase) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }
  if (phase !== "upload" && phase !== "analysis") {
    throw new TypeError("Unsupported AI provider phase");
  }

  const failure = aiProviderFailure(phase);
  let response;
  try {
    response = await fetchImpl(input, init);
  } catch (error) {
    return {
      ok: false,
      kind: "transport",
      response: null,
      data: null,
      error,
      errorName: safeErrorName(error),
      failure,
    };
  }

  let data;
  try {
    data = await response.json();
  } catch (error) {
    return {
      ok: false,
      kind: "invalid-json",
      response,
      data: null,
      error,
      errorName: safeErrorName(error),
      failure,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      kind: "http",
      response,
      data,
      error: null,
      failure,
    };
  }

  return {
    ok: true,
    kind: "success",
    response,
    data,
    error: null,
    failure: null,
  };
}
