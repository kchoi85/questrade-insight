export function parseCsvSymbols(value) {
  return String(value || '')
    .split(',')
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);
}

export function parseSymbols(value) {
  return parseCsvSymbols(value).filter((symbol) =>
    /^[A-Z0-9.^-]{1,16}$/.test(symbol),
  );
}

export function isSupportedTickerRange(value) {
  return ['1d', '3d', '1mo', '3mo', '6mo', 'ytd', '1y', '3y', 'max'].includes(
    value,
  );
}
