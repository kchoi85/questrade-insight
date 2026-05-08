import { mkdir, writeFile } from "node:fs/promises";
import { readJson } from "../utils/fileSystem.js";
import { safeFetch } from "../repositories/httpClient.js";
import { money } from "../utils/number.js";

let env = {};
let cacheDir;
let sessionPath;
let portfolioSnapshotPath;
let tokenPlaceholder;
let questradeEnv;
let loginBase;
let performanceStartDate;
let manualNetDeposits;
let ACTIVITY_CACHE_TTL_MS;
let ACTIVITY_WINDOW_DAYS;
let ACTIVITY_BATCH_SIZE;
let session;
let lastPortfolioSnapshot;
const activityCache = new Map();

export async function createPortfolioService(options) {
  env = options.env;
  cacheDir = options.cacheDir;
  sessionPath = options.sessionPath;
  portfolioSnapshotPath = options.portfolioSnapshotPath;
  tokenPlaceholder = options.tokenPlaceholder;
  questradeEnv = options.questradeEnv;
  loginBase = options.loginBase;
  performanceStartDate = options.performanceStartDate;
  manualNetDeposits = options.manualNetDeposits;
  ACTIVITY_CACHE_TTL_MS = options.activityCacheTtlMs;
  ACTIVITY_WINDOW_DAYS = options.activityWindowDays;
  ACTIVITY_BATCH_SIZE = options.activityBatchSize;
  session = await readJson(sessionPath);
  lastPortfolioSnapshot = await readJson(portfolioSnapshotPath);

  return { getPortfolio, getStatus };
}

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
