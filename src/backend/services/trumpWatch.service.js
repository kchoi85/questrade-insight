import { safeExternalFetch } from "../repositories/httpClient.js";
import { dateMs, escapeRegExp, parseRssItems, stripTags, trimText } from "../utils/rss.js";

let env = {};
let trumpWatchTtlMs = 60_000;
const trumpWatchCache = new Map();

export function createTrumpWatchService(options) {
  env = options.env;
  trumpWatchTtlMs = options.ttlMs || trumpWatchTtlMs;
  return { getTrumpWatch };
}

async function getTrumpWatch(symbols) {
  const cacheKey = [...new Set(symbols)].sort().join(",");
  const cached = trumpWatchCache.get(cacheKey);

  if (cached && Date.now() - cached.fetchedAt < trumpWatchTtlMs) {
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
    pollingSeconds: Math.round(trumpWatchTtlMs / 1000),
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
