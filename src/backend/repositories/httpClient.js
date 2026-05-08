export async function safeFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    const wrapped = new Error(
      `Unable to reach Questrade from this machine. ${error.cause?.message || error.message || ""}`.trim()
    );
    wrapped.statusCode = 502;
    throw wrapped;
  }
}

export async function safeExternalFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    const wrapped = new Error(
      `Unable to reach market data source from this machine. ${error.cause?.message || error.message || ""}`.trim()
    );
    wrapped.statusCode = 502;
    throw wrapped;
  }
}
