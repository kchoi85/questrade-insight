import { apiRequest } from './apiClient.js';

export function getPortfolio() {
  return apiRequest(`/api/portfolio?t=${Date.now()}`);
}

export function getMarketIntelligence(symbols) {
  const query = encodeURIComponent(symbols.join(','));
  return apiRequest(`/api/intelligence?symbols=${query}&t=${Date.now()}`);
}

export function getTrumpWatch(symbols) {
  const query = encodeURIComponent(symbols.join(','));
  return apiRequest(`/api/trump-watch?symbols=${query}&t=${Date.now()}`);
}

export function getTickerSnapshot(symbol, range) {
  return apiRequest(
    `/api/ticker?symbol=${encodeURIComponent(symbol)}&range=${encodeURIComponent(range)}&t=${Date.now()}`,
  );
}
