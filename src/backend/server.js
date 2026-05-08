import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logRequest } from "./middleware/requestLogger.js";
import { serveStatic, sendJson, sendText } from "./http/staticFiles.js";
import { loadEnv } from "./utils/fileSystem.js";
import { money } from "./utils/number.js";
import { createPortfolioService } from "./services/portfolio.service.js";
import {
  getMarketIntelligence,
  getTickerSnapshot,
  parseTickerRange
} from "./services/market.service.js";
import { createTrumpWatchService } from "./services/trumpWatch.service.js";
import { parseSymbols } from "./validators/queryValidators.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../..");
const cacheDir = path.join(rootDir, ".cache");
const clientBuildDir = path.join(rootDir, "dist");
const sessionPath = path.join(cacheDir, "questrade-session.json");
const portfolioSnapshotPath = path.join(cacheDir, "portfolio-snapshot.json");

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

const portfolioService = await createPortfolioService({
  env,
  cacheDir,
  sessionPath,
  portfolioSnapshotPath,
  tokenPlaceholder,
  questradeEnv,
  loginBase,
  performanceStartDate:
    env.QUESTRADE_PERFORMANCE_START_DATE || "2020-01-01T00:00:00.000Z",
  manualNetDeposits: money(env.QUESTRADE_NET_DEPOSITS, NaN),
  activityCacheTtlMs: 15 * 60_000,
  activityWindowDays: 30,
  activityBatchSize: 3
});

const trumpWatchService = createTrumpWatchService({
  env,
  ttlMs: 60_000
});

process.on("unhandledRejection", (error) => {
  console.error(
    `[${new Date().toISOString()}] background task failed: ${error?.stack || error?.message || error}`
  );
});

const server = createServer(async (req, res) => {
  const requestStartedAt = Date.now();
  const requestId = Math.random().toString(36).slice(2, 8);

  res.on("finish", () => {
    logRequest({
      startedAt: requestStartedAt,
      requestId,
      method: req.method,
      url: req.url,
      statusCode: res.statusCode
    });
  });

  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);

    if (req.method === "OPTIONS") {
      return sendText(res, 204, "", "text/plain");
    }

    if (url.pathname === "/api/status") {
      return sendJson(res, 200, portfolioService.getStatus());
    }

    if (url.pathname === "/api/portfolio") {
      const portfolio = await portfolioService.getPortfolio();
      return sendJson(res, 200, portfolio);
    }

    if (url.pathname === "/api/intelligence") {
      const symbols = parseSymbols(url.searchParams.get("symbols"));
      const intelligence = await getMarketIntelligence(symbols);
      return sendJson(res, 200, intelligence);
    }

    if (url.pathname === "/api/trump-watch") {
      const symbols = parseSymbols(url.searchParams.get("symbols"));
      const watch = await trumpWatchService.getTrumpWatch(symbols);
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

    return serveStatic(url.pathname, res, clientBuildDir);
  } catch (error) {
    const status = Number(error.statusCode || 500);
    console.error(
      `[${new Date().toISOString()}] ${requestId} ${req.method} ${req.url} failed: ${
        error.stack || error.message || error
      }`
    );
    return sendJson(res, status, {
      error: error.message || "Unexpected server error",
      setup: portfolioService.getStatus()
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
