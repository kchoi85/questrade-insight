import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = __dirname;
const publicDir = path.join(rootDir, "public");
const cacheDir = path.join(rootDir, ".cache");
const sessionPath = path.join(cacheDir, "questrade-session.json");
const portfolioSnapshotPath = path.join(cacheDir, "portfolio-snapshot.json");
const TRUMP_WATCH_TTL_MS = 60_000;

const fileEnv = await loadEnv(path.join(rootDir, ".env"));
const env = {
  ...fileEnv,
  ...process.env
};
const port = Number(process.env.PORT || env.PORT || 5177);
const tokenPlaceholder = "paste_your_questrade_refresh_token_here";
const questradeEnv = (env.QUESTRADE_ENV || "live").toLowerCase();
const loginBase =
  questradeEnv === "practice"
    ? "https://practicelogin.questrade.com"
    : "https://login.questrade.com";
const performanceStartDate = env.QUESTRADE_PERFORMANCE_START_DATE || "2020-01-01T00:00:00.000Z";
const manualNetDeposits = money(env.QUESTRADE_NET_DEPOSITS, NaN);
const ACTIVITY_CACHE_TTL_MS = 15 * 60_000;
const ACTIVITY_WINDOW_DAYS = 30;
const ACTIVITY_BATCH_SIZE = 3;

let session = await readJson(sessionPath);
let lastPortfolioSnapshot = await readJson(portfolioSnapshotPath);
const trumpWatchCache = new Map();
const activityCache = new Map();

process.on("unhandledRejection", (error) => {
  console.error(
    `[${new Date().toISOString()}] background task failed: ${error?.stack || error?.message || error}`
  );
});

const server = createServer(async (req, res) => {
  const requestStartedAt = Date.now();
  const requestId = Math.random().toString(36).slice(2, 8);

  res.on("finish", () => {
    const durationMs = Date.now() - requestStartedAt;
    console.log(
      `[${new Date().toISOString()}] ${requestId} ${req.method} ${req.url} -> ${res.statusCode} (${durationMs}ms)`
    );
  });

  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);

    if (url.pathname === "/api/status") {
      return sendJson(res, 200, getStatus());
    }

    if (url.pathname === "/api/portfolio") {
      const portfolio = await getPortfolio();
      return sendJson(res, 200, portfolio);
    }

    if (url.pathname === "/api/intelligence") {
      const symbols = parseSymbols(url.searchParams.get("symbols"));
      const intelligence = await getMarketIntelligence(symbols);
      return sendJson(res, 200, intelligence);
    }

    if (url.pathname === "/api/trump-watch") {
      const symbols = parseSymbols(url.searchParams.get("symbols"));
      const watch = await getTrumpWatch(symbols);
      return sendJson(res, 200, watch);
    }

    if (url.pathname === "/api/ticker") {
      const symbol = parseSymbols(url.searchParams.get("symbol"))[0];
      const range = parseTickerRange(url.searchParams.get("range"));
      if (!symbol) {
        return sendJson(res, 400, { error: "Ticker symbol is required" });
      }

      const ticker = await getTickerSnapshot(symbol, range);
      return sendJson(res, 200, ticker);
    }

    if (url.pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "API route not found" });
    }

    return serveStatic(url.pathname, res);
  } catch (error) {
    const status = Number(error.statusCode || 500);
    console.error(
      `[${new Date().toISOString()}] ${requestId} ${req.method} ${req.url} failed: ${
        error.stack || error.message || error
      }`
    );
    return sendJson(res, status, {
      error: error.message || "Unexpected server error",
      setup: getStatus()
    });
  }
});

let activePort = port;
server.on("error", (error) => {
  if (error.code === "EADDRINUSE" && activePort < port + 20) {
    activePort += 1;
    server.listen(activePort);
    return;
  }

  throw error;
});
server.on("listening", () => {
  console.log(`Questrade portfolio report running at http://localhost:${activePort}`);
});
server.listen(activePort);

async function getPortfolio() {
  const auth = await getAuthSession();
  try {
    const portfolio = await loadPortfolioFromQuestrade(auth);
    await savePortfolioSnapshot(portfolio);
    return portfolio;
  } catch (error) {
    if (error.statusCode === 429) {
      return stalePortfolioSnapshot(error);
    }

    if (error.statusCode !== 401) throw error;

    session = {
      ...session,
      access_token: null,
      expires_in: 0
    };
    const refreshedAuth = await getAuthSession({ forceRefresh: true });
    const portfolio = await loadPortfolioFromQuestrade(refreshedAuth);
    await savePortfolioSnapshot(portfolio);
    return portfolio;
  }
}

async function savePortfolioSnapshot(portfolio) {
  lastPortfolioSnapshot = {
    ...portfolio,
    cache: {
      status: "fresh",
      savedAt: new Date().toISOString()
    }
  };

  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(portfolioSnapshotPath, JSON.stringify(lastPortfolioSnapshot, null, 2));
  } catch (error) {
    console.warn(`Unable to save portfolio snapshot: ${error.message}`);
  }
}

function stalePortfolioSnapshot(error) {
  if (!lastPortfolioSnapshot) {
    const wrapped = new Error(
      "Questrade rate limit reached. Wait a minute, then refresh the dashboard."
    );
    wrapped.statusCode = 429;
    throw wrapped;
  }

  return {
    ...lastPortfolioSnapshot,
    cache: {
      ...(lastPortfolioSnapshot.cache || {}),
      status: "stale",
      reason: "rate_limit",
      message:
        "Questrade rate limit reached, so this view is using the last successful portfolio snapshot.",
      servedAt: new Date().toISOString(),
      sourceError: error.message || "Rate limit exceeded"
    }
  };
}

async function loadPortfolioFromQuestrade(auth) {
  const accountsData = await questradeFetch(auth, "/v1/accounts");
  const accounts = Array.isArray(accountsData.accounts) ? accountsData.accounts : [];

  const detailed = await Promise.all(
    accounts.map(async (account) => {
      const [balances, positions, activities] = await Promise.all([
        questradeFetch(auth, `/v1/accounts/${encodeURIComponent(account.number)}/balances`),
        questradeFetch(auth, `/v1/accounts/${encodeURIComponent(account.number)}/positions`),
        Number.isFinite(manualNetDeposits)
          ? Promise.resolve({ activities: [], complete: false })
          : loadAccountActivities(auth, account.number)
      ]);

      return normalizeAccount(account, balances, positions, activities);
    })
  );
  await enrichPositionsWithQuotes(auth, detailed);

  return {
    generatedAt: new Date().toISOString(),
    environment: questradeEnv,
    apiServer: auth.api_server,
    accounts: detailed,
    all: summarizeAccounts(detailed)
  };
}

async function enrichPositionsWithQuotes(auth, accounts) {
  const symbolIds = [
    ...new Set(
      accounts
        .flatMap((account) => account.positions)
        .map((position) => position.symbolId)
        .filter(Boolean)
    )
  ];

  if (symbolIds.length === 0) return;

  try {
    const quotesData = await questradeFetch(auth, `/v1/markets/quotes?ids=${symbolIds.join(",")}`);
    const quoteMap = new Map(
      (Array.isArray(quotesData.quotes) ? quotesData.quotes : []).map((quote) => [
        quote.symbolId,
        normalizeQuote(quote)
      ])
    );

    for (const account of accounts) {
      account.positions = account.positions.map((position) => ({
        ...position,
        quote: quoteMap.get(position.symbolId) || null
      }));
    }
  } catch (error) {
    console.warn(`Quote enrichment skipped: ${error.message}`);
  }
}

async function getAuthSession(options = {}) {
  if (!options.forceRefresh && session?.access_token && session?.api_server && !isExpired(session)) {
    return session;
  }

  const candidates = [
    session?.refresh_token,
    env.QUESTRADE_REFRESH_TOKEN && env.QUESTRADE_REFRESH_TOKEN !== tokenPlaceholder
      ? env.QUESTRADE_REFRESH_TOKEN
      : null
  ].filter((token, index, tokens) => token && tokens.indexOf(token) === index);

  if (candidates.length === 0) {
    const error = new Error("Add your Questrade refresh token to .env, then refresh this page.");
    error.statusCode = 401;
    throw error;
  }

  let lastError;
  for (const refreshToken of candidates) {
    try {
      return await redeemRefreshToken(refreshToken);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

async function redeemRefreshToken(refreshToken) {
  const authUrl = new URL("/oauth2/token", loginBase);
  authUrl.searchParams.set("grant_type", "refresh_token");
  authUrl.searchParams.set("refresh_token", refreshToken);

  const response = await safeFetch(authUrl);
  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      payload.error_description || payload.error || "Questrade rejected the refresh token."
    );
    error.statusCode = response.status;
    throw error;
  }

  session = {
    ...payload,
    obtained_at: Date.now(),
    environment: questradeEnv
  };

  await mkdir(cacheDir, { recursive: true });
  await writeFile(sessionPath, JSON.stringify(session, null, 2));

  return session;
}

async function questradeFetch(auth, route) {
  const url = new URL(route, ensureTrailingSlash(auth.api_server));
  const response = await safeFetch(url, {
    headers: {
      Authorization: `Bearer ${auth.access_token}`
    }
  });
  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(payload.message || payload.error || `Questrade request failed: ${route}`);
    error.statusCode = response.status;
    throw error;
  }

  return payload;
}

async function safeFetch(url, options) {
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

async function safeExternalFetch(url, options) {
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

async function getMarketIntelligence(symbols) {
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

async function getTrumpWatch(symbols) {
  const cacheKey = [...new Set(symbols)].sort().join(",");
  const cached = trumpWatchCache.get(cacheKey);

  if (cached && Date.now() - cached.fetchedAt < TRUMP_WATCH_TTL_MS) {
    return {
      ...cached.payload,
      cached: true
    };
  }

  const [truthPosts, xPosts, news] = await Promise.all([
    fetchTrumpTruthPosts(),
    fetchTrumpTweets(),
    fetchTrumpPolicyNews(symbols)
  ]);

  const items = dedupeTrumpItems([...truthPosts, ...xPosts, ...news])
    .map((item) => scoreTrumpItem(item, symbols))
    .filter((item) => item.score >= 32)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return dateMs(b.pubDate) - dateMs(a.pubDate);
    })
    .slice(0, 14);

  const payload = {
    generatedAt: new Date().toISOString(),
    pollingSeconds: Math.round(TRUMP_WATCH_TTL_MS / 1000),
    items,
    critical: items.filter((item) => item.score >= 72).slice(0, 4),
    summary: summarizeTrumpWatch(items),
    sources: [
      "Trump's Truth RSS archive",
      env.X_BEARER_TOKEN ? "X API user timeline" : "X API optional via X_BEARER_TOKEN",
      "Google News RSS"
    ],
    xApiConfigured: Boolean(env.X_BEARER_TOKEN),
    cached: false
  };

  trumpWatchCache.set(cacheKey, {
    fetchedAt: Date.now(),
    payload
  });

  return payload;
}

async function fetchTrumpTruthPosts() {
  const feedUrl = env.TRUMP_TRUTH_FEED_URL || "https://www.trumpstruth.org/feed";

  try {
    const response = await safeExternalFetch(feedUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const xml = await response.text();
    if (!response.ok) return [];

    return parseRssItems(xml)
      .slice(0, 10)
      .map((item) => ({
        ...item,
        type: "post",
        source: "Trump's Truth",
        author: "@realDonaldTrump"
      }));
  } catch {
    return [];
  }
}

async function fetchTrumpTweets() {
  if (!env.X_BEARER_TOKEN) return [];

  const userId = env.TRUMP_X_USER_ID || "25073877";
  const url = new URL(`https://api.x.com/2/users/${encodeURIComponent(userId)}/tweets`);
  url.searchParams.set("max_results", "10");
  url.searchParams.set("exclude", "retweets,replies");
  url.searchParams.set("tweet.fields", "created_at,text");

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        Authorization: `Bearer ${env.X_BEARER_TOKEN}`,
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(payload.data)) return [];

    return payload.data.map((tweet) => ({
      type: "tweet",
      source: "X",
      author: "@realDonaldTrump",
      title: trimText(tweet.text, 140),
      description: tweet.text || "",
      pubDate: tweet.created_at || null,
      link: `https://x.com/realDonaldTrump/status/${tweet.id}`,
      guid: tweet.id
    }));
  } catch {
    return [];
  }
}

async function fetchTrumpPolicyNews(symbols) {
  const riskTerms = [
    "tariff",
    "trade",
    "China",
    "Federal Reserve",
    "rates",
    "sanctions",
    "oil",
    "energy",
    "crypto",
    "tax",
    "chips",
    "semiconductor",
    "stock market"
  ];
  const symbolTerms = symbols.slice(0, 8).filter((symbol) => !symbol.startsWith("^"));
  const queryParts = [
    "Trump",
    `(${riskTerms.map((term) => JSON.stringify(term)).join(" OR ")})`
  ];

  if (symbolTerms.length) {
    queryParts.push(`(${symbolTerms.join(" OR ")})`);
  }

  queryParts.push("when:7d");

  const url = new URL("https://news.google.com/rss/search");
  url.searchParams.set("q", queryParts.join(" "));
  url.searchParams.set("hl", "en-US");
  url.searchParams.set("gl", "US");
  url.searchParams.set("ceid", "US:en");

  try {
    const response = await safeExternalFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 QuestradePortfolioReport/0.1"
      }
    });
    const xml = await response.text();
    if (!response.ok) return [];

    return parseRssItems(xml)
      .slice(0, 12)
      .map((item) => ({
        ...item,
        type: "news",
        source: "Google News",
        author: "News"
      }));
  } catch {
    return [];
  }
}

function scoreTrumpItem(item, symbols) {
  const text = `${item.title || ""} ${item.description || ""}`.toLowerCase();
  const reasons = [];
  let score = item.type === "tweet" ? 66 : item.type === "post" ? 58 : 34;

  const keywords = [
    [/tariff|dut(y|ies)|trade war|import|export/g, 26, "Trade/tariffs"],
    [/fed|federal reserve|powell|interest rate|rate cut|rate hike|treasury|yield/g, 22, "Rates/Fed"],
    [/china|taiwan|semiconductor|chips?\b|ai chip/g, 21, "China/chips"],
    [/oil|energy|opec|iran|middle east|russia|ukraine|sanction/g, 18, "Energy/geopolitics"],
    [/tax|capital gains|corporate tax|budget|deficit|debt ceiling/g, 18, "Tax/fiscal"],
    [/crypto|bitcoin|ethereum|coinbase|sec\b/g, 16, "Crypto"],
    [/pharma|healthcare|medicare|drug price/g, 14, "Healthcare"],
    [/market|stocks?|wall street|nasdaq|s&p|dow|futures|dollar/g, 15, "Market tape"],
    [/executive order|announces|threatens|approves|ban\b|probe|investigation/g, 15, "Policy action"]
  ];

  for (const [pattern, weight, label] of keywords) {
    if (pattern.test(text)) {
      score += weight;
      reasons.push(label);
    }
  }

  const symbolHits = symbols.filter((symbol) => {
    if (!symbol || symbol.startsWith("^")) return false;
    return new RegExp(`(^|[^a-z0-9])${escapeRegExp(symbol.toLowerCase())}([^a-z0-9]|$)`).test(text);
  });

  if (symbolHits.length) {
    score += 25;
    reasons.push(`Portfolio mention: ${symbolHits.slice(0, 3).join(", ")}`);
  }

  const ageHours = (Date.now() - dateMs(item.pubDate)) / 36e5;
  if (Number.isFinite(ageHours)) {
    if (ageHours <= 6) score += 12;
    else if (ageHours <= 24) score += 8;
    else if (ageHours <= 72) score += 4;
  }

  const priority =
    score >= 72 ? "Critical" : score >= 54 ? "Elevated" : "Watch";
  const tone = score >= 72 ? "red" : score >= 54 ? "amber" : "blue";

  return {
    type: item.type || "news",
    source: item.source || "News",
    author: item.author || "",
    title: trimText(stripTags(item.title || ""), 180),
    description: trimText(stripTags(item.description || ""), 260),
    link: item.link || "",
    pubDate: item.pubDate || null,
    score,
    priority,
    tone,
    reasons: [...new Set(reasons)].slice(0, 4)
  };
}

function dedupeTrumpItems(items) {
  const seen = new Set();
  const output = [];

  for (const item of items) {
    const key = (item.guid || item.link || item.title || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    if (!key || seen.has(key)) continue;

    seen.add(key);
    output.push(item);
  }

  return output;
}

function summarizeTrumpWatch(items) {
  if (!items.length) {
    return {
      label: "Quiet",
      tone: "green",
      text: "No high-signal Trump policy item is on the tape.",
      detail: "Keep normal market and portfolio alerts in focus."
    };
  }

  const top = items[0];
  const critical = items.filter((item) => item.score >= 72).length;
  const elevated = items.filter((item) => item.score >= 54 && item.score < 72).length;

  return {
    label: critical ? "Critical" : elevated ? "Elevated" : "Watch",
    tone: critical ? "red" : elevated ? "amber" : "blue",
    text: trimText(top.title, 150),
    detail: top.reasons.length ? top.reasons.join(" / ") : `${top.source} ${top.priority.toLowerCase()} signal`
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

async function getTickerSnapshot(symbol, range) {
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

function parseTickerRange(value) {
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

function parseSymbols(value) {
  return String(value || "")
    .split(",")
    .map((symbol) => symbol.trim().toUpperCase())
    .filter((symbol) => /^[A-Z0-9.^-]{1,16}$/.test(symbol));
}

function parseRssItems(xml) {
  const items = [];
  const itemMatches = xml.matchAll(/<item\b[\s\S]*?<\/item>/gi);

  for (const match of itemMatches) {
    const item = match[0];
    const title = decodeHtml(stripCdata(tagValue(item, "title")));
    const link = decodeHtml(stripCdata(tagValue(item, "link")));
    const pubDate = decodeHtml(stripCdata(tagValue(item, "pubDate")));
    const description = decodeHtml(stripTags(stripCdata(tagValue(item, "description"))));
    const content = decodeHtml(stripTags(stripCdata(tagValue(item, "content:encoded"))));
    const guid = decodeHtml(stripCdata(tagValue(item, "guid")));

    if (title && link) {
      items.push({
        title,
        link,
        pubDate,
        description: description || content,
        guid
      });
    }
  }

  return items;
}

function tagValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? match[1].trim() : "";
}

function stripCdata(value) {
  return value.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}

function stripTags(value) {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeHtml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
}

function trimText(value, length) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  if (clean.length <= length) return clean;
  return `${clean.slice(0, Math.max(0, length - 1)).trim()}…`;
}

function dateMs(value) {
  const date = value ? new Date(value) : null;
  const time = date?.getTime();
  return Number.isFinite(time) ? time : 0;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function loadAccountActivities(auth, accountNumber) {
  const start = new Date(performanceStartDate);
  const end = new Date();
  const cacheKey = `${accountNumber}:${start.toISOString().slice(0, 10)}:${end.toISOString().slice(0, 10)}`;
  const cached = activityCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < ACTIVITY_CACHE_TTL_MS) {
    return cached.value;
  }

  try {
    const activities = [];
    let successfulWindows = 0;
    const windows = activityWindows(start, end);

    for (let index = 0; index < windows.length; index += ACTIVITY_BATCH_SIZE) {
      const batch = windows.slice(index, index + ACTIVITY_BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async (window) => {
          try {
            return await questradeFetch(
              auth,
              `/v1/accounts/${encodeURIComponent(accountNumber)}/activities?startTime=${encodeURIComponent(window.start)}&endTime=${encodeURIComponent(window.end)}`
            );
          } catch (error) {
            console.warn(
              `Unable to load activities for ${accountNumber} ${window.start.slice(0, 10)}-${window.end.slice(0, 10)}: ${error.statusCode || ""} ${error.message || ""}`.trim()
            );
            return { activities: null };
          }
        })
      );

      for (const result of results) {
        if (Array.isArray(result.activities)) {
          successfulWindows += 1;
          activities.push(...result.activities);
        }
      }
    }

    const value = {
      activities,
      complete: successfulWindows === windows.length
    };
    activityCache.set(cacheKey, {
      fetchedAt: Date.now(),
      value
    });
    return value;
  } catch {
    return { activities: [], complete: false };
  }
}

function activityWindows(startDate, endDate) {
  const windows = [];
  const start = Number.isFinite(startDate.getTime()) ? startDate : new Date("2020-01-01T00:00:00.000Z");
  const end = Number.isFinite(endDate.getTime()) ? endDate : new Date();
  let cursor = new Date(start);

  while (cursor < end) {
    const windowEnd = new Date(Math.min(end.getTime(), cursor.getTime() + ACTIVITY_WINDOW_DAYS * 864e5));
    windows.push({
      start: cursor.toISOString(),
      end: windowEnd.toISOString()
    });
    cursor = new Date(windowEnd.getTime() + 1000);
  }

  return windows;
}

function normalizeAccount(account, balances, positionsResponse, activitiesResponse = {}) {
  const balance = chooseBalance(balances);
  const positions = Array.isArray(positionsResponse.positions) ? positionsResponse.positions : [];
  const performance = accountPerformance(balance, activitiesResponse.activities || [], activitiesResponse.complete);

  return {
    id: account.number,
    number: account.number,
    label: [account.type, account.clientAccountType].filter(Boolean).join(" / ") || account.number,
    type: account.type || "Account",
    status: account.status || "Unknown",
    isPrimary: Boolean(account.isPrimary),
    cash: money(balance.cash),
    marketValue: money(balance.marketValue),
    totalEquity: money(balance.totalEquity, money(balance.cash) + money(balance.marketValue)),
    buyingPower: money(balance.buyingPower),
    maintenanceExcess: money(balance.maintenanceExcess),
    netDeposits: performance.netDeposits,
    totalPnl: performance.totalPnl,
    simpleRateOfReturn: performance.simpleRateOfReturn,
    performanceComplete: Boolean(performance.performanceComplete),
    currency: balance.currency || "CAD",
    isRealTime: Boolean(balance.isRealTime),
    positions: positions.map(normalizePosition)
  };
}

function normalizePosition(position) {
  return {
    symbol: String(position.symbol || "Unknown"),
    symbolId: position.symbolId ?? null,
    quantity: money(position.openQuantity),
    currentMarketValue: money(position.currentMarketValue),
    currentPrice: money(position.currentPrice),
    averageEntryPrice: money(position.averageEntryPrice),
    closedPnl: money(position.closedPnl ?? position.closedPnL),
    openPnl: money(position.openPnl ?? position.openPnL),
    totalCost: money(position.totalCost),
    isRealTime: Boolean(position.isRealTime),
    isUnderReorg: Boolean(position.isUnderReorg),
    quote: null
  };
}

function accountPerformance(balance, activities, activitiesComplete = false) {
  const rawNetDeposits = money(balance.netDeposits ?? balance.netDeposit ?? balance.deposits, NaN);
  const rawTotalPnl = money(
    balance.totalPnl ?? balance.totalPnL ?? balance.totalProfitAndLoss ?? balance.profitAndLoss,
    NaN
  );
  const rawReturn = money(
    balance.simpleRateOfReturn ?? balance.rateOfReturn ?? balance.totalReturnPercent,
    NaN
  );

  const hasUsableRawDeposits = Number.isFinite(rawNetDeposits) && Math.abs(rawNetDeposits) > 0.005;
  if (Number.isFinite(rawTotalPnl) || hasUsableRawDeposits) {
    const totalEquity = money(balance.totalEquity, NaN);
    const totalPnl = Number.isFinite(rawTotalPnl)
      ? rawTotalPnl
      : Number.isFinite(totalEquity) && hasUsableRawDeposits
        ? totalEquity - rawNetDeposits
        : NaN;
    return {
      netDeposits: hasUsableRawDeposits ? rawNetDeposits : NaN,
      totalPnl,
      simpleRateOfReturn: Number.isFinite(rawReturn)
        ? rawReturn
        : hasUsableRawDeposits
          ? totalPnl / rawNetDeposits * 100
          : NaN,
      performanceComplete: true
    };
  }

  const netDeposits = activitiesComplete && Array.isArray(activities)
    ? activities.reduce((sum, activity) => sum + depositActivityAmount(activity), 0)
    : NaN;
  const totalEquity = money(balance.totalEquity, NaN);
  const totalPnl = Number.isFinite(totalEquity) && Number.isFinite(netDeposits)
    ? totalEquity - netDeposits
    : NaN;

  return {
    netDeposits,
    totalPnl,
    simpleRateOfReturn: Number.isFinite(netDeposits) && netDeposits
      ? totalPnl / netDeposits * 100
      : NaN,
    performanceComplete: activitiesComplete
  };
}

function depositActivityAmount(activity) {
  const text = [
    activity.type,
    activity.action,
    activity.description,
    activity.transactionType
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const amount = money(activity.netAmount ?? activity.amount, NaN);
  if (!Number.isFinite(amount)) return 0;

  if (
    /dividend|interest|fee|commission|trade|buy|sell|income|distribution|reorganization|redemption|split|tax/.test(
      text
    )
  ) {
    return 0;
  }

  if (
    /withdraw|withdrawal|transfer out|journal out|cash out|eft out|electronic funds transfer out|pre-authorized debit/.test(
      text
    )
  ) {
    return -Math.abs(amount);
  }
  if (
    /deposit|contribution|transfer in|journal in|cash in|eft in|electronic funds transfer in|pre-authorized deposit|bill payment/.test(
      text
    )
  ) {
    return Math.abs(amount);
  }
  return 0;
}

function normalizeQuote(quote) {
  return {
    symbol: String(quote.symbol || "Unknown"),
    symbolId: quote.symbolId ?? null,
    tier: quote.tier || "",
    bidPrice: money(quote.bidPrice),
    askPrice: money(quote.askPrice),
    lastTradePrice: money(quote.lastTradePrice ?? quote.last),
    lastTradePriceTrHrs: money(quote.lastTradePriceTrHrs),
    lastTradeTime: quote.lastTradeTime || null,
    openPrice: money(quote.openPrice),
    highPrice: money(quote.highPrice),
    lowPrice: money(quote.lowPrice),
    previousClose: money(quote.previousClose),
    volume: money(quote.volume),
    delay: money(quote.delay),
    isHalted: Boolean(quote.isHalted)
  };
}

function summarizeAccounts(accounts) {
  const positionsBySymbol = new Map();
  const total = accounts.reduce(
    (sum, account) => {
      sum.cash += account.cash;
      sum.marketValue += account.marketValue;
      sum.totalEquity += account.totalEquity;
      sum.buyingPower += account.buyingPower;
      sum.maintenanceExcess += account.maintenanceExcess;
      if (Number.isFinite(account.netDeposits)) sum.netDeposits += account.netDeposits;
      if (Number.isFinite(account.totalPnl)) sum.totalPnl += account.totalPnl;
      if (account.performanceComplete) sum.performanceCompleteCount += 1;
      sum.positionCount += account.positions.length;

      for (const position of account.positions) {
        const existing = positionsBySymbol.get(position.symbol) || {
          symbol: position.symbol,
          symbolId: position.symbolId,
          quantity: 0,
          currentMarketValue: 0,
          openPnl: 0,
          closedPnl: 0,
          totalCost: 0,
          accounts: new Set()
        };

        existing.quantity += position.quantity;
        existing.currentMarketValue += position.currentMarketValue;
        existing.openPnl += position.openPnl;
        existing.closedPnl += position.closedPnl;
        existing.totalCost += position.totalCost;
        existing.quote = existing.quote || position.quote;
        existing.accounts.add(account.number);
        positionsBySymbol.set(position.symbol, existing);
      }

      return sum;
    },
    {
      cash: 0,
      marketValue: 0,
      totalEquity: 0,
      buyingPower: 0,
      maintenanceExcess: 0,
      netDeposits: 0,
      totalPnl: 0,
      performanceCompleteCount: 0,
      positionCount: 0
    }
  );

  const positions = [...positionsBySymbol.values()].map((position) => ({
    ...position,
    accounts: position.accounts.size
  }));
  const hasNetDeposits =
    accounts.length > 0 && accounts.every((account) => Number.isFinite(account.netDeposits));
  const hasTotalPnl =
    accounts.length > 0 && accounts.every((account) => Number.isFinite(account.totalPnl));
  total.netDeposits = hasNetDeposits ? total.netDeposits : NaN;
  total.totalPnl = hasTotalPnl ? total.totalPnl : NaN;
  total.performanceComplete =
    accounts.length > 0 && total.performanceCompleteCount === accounts.length;
  delete total.performanceCompleteCount;

  if (Number.isFinite(manualNetDeposits) && manualNetDeposits > 0) {
    total.netDeposits = manualNetDeposits;
    total.totalPnl = total.totalEquity - manualNetDeposits;
    total.simpleRateOfReturn = total.totalPnl / manualNetDeposits * 100;
    total.performanceComplete = true;
    total.performanceSource = "manual_net_deposits";
  }

  return {
    ...total,
    simpleRateOfReturn:
      Number.isFinite(total.simpleRateOfReturn)
        ? total.simpleRateOfReturn
        : Number.isFinite(total.netDeposits) && Number.isFinite(total.totalPnl) && total.netDeposits
          ? total.totalPnl / total.netDeposits * 100
          : NaN,
    performanceSource: total.performanceSource || "questrade_activities",
    accountCount: accounts.length,
    positionCount: positions.length,
    positions
  };
}

function chooseBalance(balances) {
  const combined = Array.isArray(balances.combinedBalances) ? balances.combinedBalances : [];
  const perCurrency = Array.isArray(balances.perCurrencyBalances) ? balances.perCurrencyBalances : [];
  const fallback = Array.isArray(balances.sodCombinedBalances) ? balances.sodCombinedBalances : [];

  return (
    combined.find((balance) => balance.currency === "CAD") ||
    combined[0] ||
    perCurrency.find((balance) => balance.currency === "CAD") ||
    perCurrency[0] ||
    fallback.find((balance) => balance.currency === "CAD") ||
    fallback[0] ||
    {}
  );
}

function getStatus() {
  const envToken = env.QUESTRADE_REFRESH_TOKEN;
  const hasUsableEnvToken = Boolean(envToken && envToken !== tokenPlaceholder);
  const hasUsableCachedRefreshToken = Boolean(session?.refresh_token);

  return {
    tokenConfigured: hasUsableEnvToken || hasUsableCachedRefreshToken,
    envTokenConfigured: hasUsableEnvToken,
    cachedSession: Boolean(session?.access_token || session?.refresh_token),
    environment: questradeEnv,
    loginBase,
    expiresAt:
      session?.obtained_at && session?.expires_in
        ? new Date(session.obtained_at + session.expires_in * 1000).toISOString()
        : null
  };
}

function isExpired(auth) {
  const expiry = Number(auth.obtained_at || 0) + Number(auth.expires_in || 0) * 1000;
  return !expiry || Date.now() > expiry - 30_000;
}

function ensureTrailingSlash(value) {
  return value.endsWith("/") ? value : `${value}/`;
}

function money(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

async function serveStatic(requestPath, res) {
  const normalized = requestPath === "/" ? "/index.html" : requestPath;
  const safePath = path.normalize(decodeURIComponent(normalized)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, safePath);

  if (!filePath.startsWith(publicDir)) {
    return sendText(res, 403, "Forbidden", "text/plain");
  }

  if (!existsSync(filePath)) {
    return sendText(res, 404, "Not found", "text/plain");
  }

  const body = await readFile(filePath);
  return sendText(res, 200, body, contentType(filePath));
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml"
    }[ext] || "application/octet-stream"
  );
}

function sendJson(res, statusCode, payload) {
  return sendText(res, statusCode, JSON.stringify(payload, null, 2), "application/json; charset=utf-8");
}

function sendText(res, statusCode, body, type) {
  res.writeHead(statusCode, {
    "Content-Type": type,
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function loadEnv(filePath) {
  const output = {};

  try {
    const file = await readFile(filePath, "utf8");
    for (const rawLine of file.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const separator = line.indexOf("=");
      if (separator === -1) continue;

      const key = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();

      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      output[key] = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  return output;
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
