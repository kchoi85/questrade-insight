import { safeExternalFetch } from "../repositories/httpClient.js";
import { money } from "../utils/number.js";
import { parseRssItems } from "../utils/rss.js";

export async function getMarketIntelligence(symbols) {
  const watchlist = [
    { symbol: "^VIX", label: "VIX" },
    { symbol: "^GSPC", label: "S&P 500" },
    { symbol: "^IXIC", label: "Nasdaq" },
    { symbol: "QQQ", label: "QQQ" },
    { symbol: "IWM", label: "Russell 2000" }
  ];
  const uniqueSymbols = [...new Set(symbols)].slice(0, 12);
  const tracked = [
    ...watchlist,
    ...uniqueSymbols
      .filter((symbol) => !watchlist.some((item) => item.symbol === symbol))
      .map((symbol) => ({ symbol, label: symbol }))
  ];

  const [market, news] = await Promise.all([
    Promise.all(tracked.map((item) => fetchYahooQuote(item))).then((items) => items.filter(Boolean)),
    fetchNews(uniqueSymbols)
  ]);

  return {
    generatedAt: new Date().toISOString(),
    market,
    news,
    sources: [
      "Yahoo Finance chart data",
      "Yahoo Finance RSS headlines"
    ]
  };
}

async function fetchYahooQuote(item) {
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.symbol)}`);
  url.searchParams.set("range", "1d");
  url.searchParams.set("interval", "5m");
  url.searchParams.set("includePrePost", "true");

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return null;

    const result = payload.chart?.result?.[0];
    if (!result) return null;

    const meta = result.meta || {};
    const quote = result.indicators?.quote?.[0] || {};
    const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
    const closes = Array.isArray(quote.close)
      ? quote.close
          .map((value, index) => ({
            value: money(value, NaN),
            timestamp: timestamps[index] ? new Date(timestamps[index] * 1000).toISOString() : null
          }))
          .filter((point) => Number.isFinite(point.value))
      : [];
    const price = money(meta.regularMarketPrice, closes.at(-1)?.value || 0);
    const previousClose = money(meta.chartPreviousClose || meta.previousClose, closes.at(-2)?.value || price);
    const change = price - previousClose;
    const changePct = previousClose ? change / previousClose * 100 : 0;

    return {
      symbol: item.symbol,
      label: item.label,
      price,
      previousClose,
      change,
      changePct,
      currency: meta.currency || "USD",
      exchange: meta.exchangeName || "",
      marketState: meta.marketState || "",
      closes: closes.slice(-220).map((point) => point.value),
      timestamps: closes.slice(-220).map((point) => point.timestamp),
      timestamp: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null
    };
  } catch {
    return null;
  }
}

export async function getTickerSnapshot(symbol, range) {
  const [quote, chart] = await Promise.all([
    fetchYahooQuoteDetail(symbol),
    fetchYahooChartHistory(symbol, range)
  ]);

  if (!quote && !chart) {
    const error = new Error(`No market data returned for ${symbol}.`);
    error.statusCode = 404;
    throw error;
  }

  return {
    generatedAt: new Date().toISOString(),
    symbol,
    range,
    quote: quote || (chart ? normalizeYahooChartQuote(symbol, chart.meta, chart.history) : null),
    history: chart?.history || [],
    meta: chart?.meta || {}
  };
}

async function fetchYahooQuoteDetail(symbol) {
  const url = new URL("https://query1.finance.yahoo.com/v7/finance/quote");
  url.searchParams.set("symbols", symbol);

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return null;

    const quote = payload.quoteResponse?.result?.[0];
    if (!quote) return null;

    return normalizeYahooQuoteDetail(quote);
  } catch {
    return null;
  }
}

async function fetchYahooChartHistory(symbol, range) {
  const config = tickerRangeConfig(range);
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`);

  if (config.periodDays) {
    const end = Math.floor(Date.now() / 1000);
    const start = end - config.periodDays * 86400;
    url.searchParams.set("period1", String(start));
    url.searchParams.set("period2", String(end));
  } else {
    url.searchParams.set("range", config.yahooRange);
  }

  url.searchParams.set("interval", config.interval);
  url.searchParams.set("includePrePost", "true");
  url.searchParams.set("events", "div,splits");

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return null;

    const result = payload.chart?.result?.[0];
    if (!result) return null;

    const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
    const quote = result.indicators?.quote?.[0] || {};
    const closes = Array.isArray(quote.close) ? quote.close : [];
    const volumes = Array.isArray(quote.volume) ? quote.volume : [];
    const history = closes
      .map((value, index) => ({
        time: timestamps[index] ? new Date(timestamps[index] * 1000).toISOString() : null,
        price: money(value, NaN),
        volume: money(volumes[index], 0)
      }))
      .filter((point) => point.time && Number.isFinite(point.price));

    return {
      meta: result.meta || {},
      history
    };
  } catch {
    return null;
  }
}

function normalizeYahooQuoteDetail(quote) {
  const bidSize = quote.bidSize ? shareSize(quote.bidSize) : null;
  const askSize = quote.askSize ? shareSize(quote.askSize) : null;
  const dividendRate = money(quote.trailingAnnualDividendRate ?? quote.dividendRate, NaN);
  const dividendYield = money(quote.trailingAnnualDividendYield ?? quote.dividendYield, NaN);

  return {
    symbol: quote.symbol,
    shortName: quote.shortName || quote.longName || quote.symbol,
    longName: quote.longName || quote.shortName || quote.symbol,
    exchange: quote.fullExchangeName || quote.exchange || "",
    currency: quote.currency || "USD",
    marketState: quote.marketState || "",
    regularMarketPrice: money(quote.regularMarketPrice, null),
    regularMarketChange: money(quote.regularMarketChange, null),
    regularMarketChangePercent: money(quote.regularMarketChangePercent, null),
    stats: [
      ["Previous Close", numberValue(quote.regularMarketPreviousClose)],
      ["Open", numberValue(quote.regularMarketOpen)],
      [
        "Bid",
        quote.bid ? `${numberValue(quote.bid)}${bidSize ? ` x ${bidSize}` : ""}` : "--"
      ],
      [
        "Ask",
        quote.ask ? `${numberValue(quote.ask)}${askSize ? ` x ${askSize}` : ""}` : "--"
      ],
      [
        "Day's Range",
        quote.regularMarketDayLow && quote.regularMarketDayHigh
          ? `${numberValue(quote.regularMarketDayLow)} - ${numberValue(quote.regularMarketDayHigh)}`
          : quote.regularMarketDayRange || "--"
      ],
      [
        "52 Week Range",
        quote.fiftyTwoWeekLow && quote.fiftyTwoWeekHigh
          ? `${numberValue(quote.fiftyTwoWeekLow)} - ${numberValue(quote.fiftyTwoWeekHigh)}`
          : quote.fiftyTwoWeekRange || "--"
      ],
      ["Volume", integerValue(quote.regularMarketVolume)],
      ["Avg. Volume", integerValue(quote.averageDailyVolume3Month || quote.averageDailyVolume10Day)],
      ["Market Cap (intraday)", compactValue(quote.marketCap)],
      ["Beta (5Y Monthly)", numberValue(quote.beta)],
      ["PE Ratio (TTM)", numberValue(quote.trailingPE)],
      ["EPS (TTM)", numberValue(quote.epsTrailingTwelveMonths)],
      ["Earnings Date", dateRangeValue(quote.earningsTimestampStart, quote.earningsTimestampEnd)],
      [
        "Forward Dividend & Yield",
        Number.isFinite(dividendRate) && Number.isFinite(dividendYield)
          ? `${numberValue(dividendRate)} (${numberValue(dividendYield * 100)}%)`
          : "--"
      ],
      ["Ex-Dividend Date", dateValue(quote.exDividendDate)],
      ["1y Target Est", numberValue(quote.targetMeanPrice)]
    ]
  };
}

function normalizeYahooChartQuote(symbol, meta = {}, history = []) {
  const firstPoint = history.find((point) => Number.isFinite(point.price));
  const lastPoint = [...history].reverse().find((point) => Number.isFinite(point.price));
  const price = money(meta.regularMarketPrice, lastPoint?.price ?? null);
  const previousClose = money(meta.chartPreviousClose ?? meta.previousClose, NaN);
  const open = money(meta.regularMarketOpen, firstPoint?.price ?? NaN);
  const change =
    Number.isFinite(price) && Number.isFinite(previousClose)
      ? price - previousClose
      : null;
  const changePct =
    Number.isFinite(change) && previousClose ? change / previousClose * 100 : null;

  return {
    symbol: meta.symbol || symbol,
    shortName: meta.shortName || meta.longName || symbol,
    longName: meta.longName || meta.shortName || symbol,
    exchange: meta.fullExchangeName || meta.exchangeName || "",
    currency: meta.currency || "USD",
    marketState: meta.marketState || "",
    regularMarketPrice: price,
    regularMarketChange: change,
    regularMarketChangePercent: changePct,
    stats: [
      ["Previous Close", numberValue(previousClose)],
      ["Open", numberValue(open)],
      ["Bid", "--"],
      ["Ask", "--"],
      [
        "Day's Range",
        meta.regularMarketDayLow && meta.regularMarketDayHigh
          ? `${numberValue(meta.regularMarketDayLow)} - ${numberValue(meta.regularMarketDayHigh)}`
          : "--"
      ],
      [
        "52 Week Range",
        meta.fiftyTwoWeekLow && meta.fiftyTwoWeekHigh
          ? `${numberValue(meta.fiftyTwoWeekLow)} - ${numberValue(meta.fiftyTwoWeekHigh)}`
          : "--"
      ],
      ["Volume", integerValue(meta.regularMarketVolume || lastPoint?.volume)],
      ["Avg. Volume", "--"],
      ["Market Cap (intraday)", "--"],
      ["Beta (5Y Monthly)", "--"],
      ["PE Ratio (TTM)", "--"],
      ["EPS (TTM)", "--"],
      ["Earnings Date", "--"],
      ["Forward Dividend & Yield", "--"],
      ["Ex-Dividend Date", "--"],
      ["1y Target Est", "--"]
    ]
  };
}

export function parseTickerRange(value) {
  const range = String(value || "1d").toLowerCase();
  return ["1d", "3d", "1mo", "3mo", "6mo", "ytd", "1y", "3y", "max"].includes(range)
    ? range
    : "1d";
}

function tickerRangeConfig(range) {
  return {
    "1d": { yahooRange: "1d", interval: "5m" },
    "3d": { periodDays: 3, interval: "15m" },
    "1mo": { yahooRange: "1mo", interval: "1h" },
    "3mo": { yahooRange: "3mo", interval: "1d" },
    "6mo": { yahooRange: "6mo", interval: "1d" },
    ytd: { yahooRange: "ytd", interval: "1d" },
    "1y": { yahooRange: "1y", interval: "1d" },
    "3y": { periodDays: 365 * 3, interval: "1wk" },
    max: { yahooRange: "max", interval: "1mo" }
  }[range] || { yahooRange: "1d", interval: "5m" };
}

function numberValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: number >= 100 ? 2 : 4
  }).format(number);
}

function integerValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 0
  }).format(number);
}

function compactValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 3
  }).format(number);
}

function dateValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "--";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(new Date(number * 1000));
}

function dateRangeValue(start, end) {
  const startValue = dateValue(start);
  const endValue = dateValue(end);
  if (startValue === "--") return "--";
  if (endValue === "--" || endValue === startValue) return startValue;
  return `${startValue} - ${endValue}`;
}

function shareSize(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return integerValue(number < 100 ? number * 100 : number);
}

async function fetchNews(symbols) {
  const topicSymbols = symbols.length > 0 ? symbols.join(",") : "^GSPC,^VIX,QQQ";
  const url = new URL("https://feeds.finance.yahoo.com/rss/2.0/headline");
  url.searchParams.set("s", topicSymbols);
  url.searchParams.set("region", "US");
  url.searchParams.set("lang", "en-US");

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const xml = await response.text();
    if (!response.ok) return [];

    return parseRssItems(xml).slice(0, 10);
  } catch {
    return [];
  }
}
