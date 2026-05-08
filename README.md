# Questrade Portfolio Report

A private local portfolio dashboard for Questrade accounts. The backend redeems and refreshes Questrade tokens locally, normalizes portfolio and market data, and serves a browser dashboard with portfolio metrics, market monitor panels, ticker lookup, intelligence summaries, and risk views.

## Setup

1. Copy `.env.example` to `.env`.
2. Add `QUESTRADE_REFRESH_TOKEN`.
3. Leave `QUESTRADE_ENV=live`, or set `practice` for a practice token.
4. Install dependencies:

```powershell
npm install
```

5. Build the React frontend:

```powershell
npm run build
```

6. Start the local backend/static server:

```powershell
npm start
```

7. Open `http://localhost:5177`.

For frontend development with Vite, run the backend in one terminal and the React dev server in another:

```powershell
npm run dev:backend
npm run dev
```

Then open `http://127.0.0.1:5176`.

## Commands

- `npm start`: run the backend/static server.
- `npm run dev`: run the React/Vite dev server with `/api` proxied to port `5177`.
- `npm run build`: build the React frontend into `dist/`.
- `npm run check`: syntax-check backend and legacy dashboard modules.
- `npm test`: run backend unit tests.
- `npm run test:frontend`: run frontend component tests after dependencies are installed.

## Environment

See `.env.example` for all supported variables.

- `QUESTRADE_REFRESH_TOKEN`: Questrade API refresh token. Required.
- `QUESTRADE_ENV`: `live` or `practice`.
- `PORT`: backend port, default `5177`.
- `QUESTRADE_NET_DEPOSITS`: optional consolidated net-deposit baseline from Questrade's performance screen. Useful when the activities API cannot return complete history.
- `QUESTRADE_PERFORMANCE_START_DATE`: optional activity scan start date.
- `X_BEARER_TOKEN`: optional X API token for Trump Risk Watch.
- `TRUMP_TRUTH_FEED_URL`: optional alternate Truth Social RSS source.

Secrets stay in `.env` and `.cache/`; both should remain local.

## Folder Structure

```txt
src/
  frontend/
    app/                 React entry point
    components/layout/   React shell/layout components
    hooks/               Reusable React hooks
    legacy/              Isolated imperative dashboard controller
    services/            API client and feature services
    styles/              Dashboard CSS
  backend/
    server.js            Local HTTP server runtime
    config/              Constants and future env validation
    middleware/          Request logging/error helpers
    validators/          Query/input validation helpers
    utils/               API response utilities
  shared/
    constants/           Shared constants
    types/               Shared JSDoc API DTO types
tests/
  backend/               Node test runner examples
  frontend/              Vitest/Testing Library example
```

## API Summary

- `GET /api/status`: local connection/config status.
- `GET /api/portfolio`: normalized Questrade accounts, balances, positions, and consolidated summary.
- `GET /api/intelligence?symbols=BMNR,RKLB`: Yahoo market context and headlines.
- `GET /api/trump-watch?symbols=BMNR,RKLB`: policy/news watch signals.
- `GET /api/ticker?symbol=BMNR&range=1d`: ticker quote and chart snapshot.

Known recoverable failures, such as Questrade rate limits, are handled without exposing stack traces. Portfolio rate limits use the last successful local snapshot when available.

## Migration Note

The previous implementation placed almost all frontend behavior in `public/app.js` and almost all backend behavior in root `server.js`. The `/public` source files have been removed; frontend source now lives under `src/frontend` and builds into `dist/`. This refactor introduces a production-style `src/` structure and a React/Vite frontend shell while preserving the existing imperative dashboard controller in `src/frontend/legacy/`. That legacy module is now explicitly mounted from React, which makes future panel-by-panel conversion to typed React components possible without breaking the current dashboard.

The backend runtime has moved to `src/backend/server.js`; root `server.js` remains as a compatibility entry point.

## Recommended Follow-ups

- Convert each legacy dashboard panel into React components, starting with Market Monitor and Market Pulse.
- Move Questrade/Yahoo/Trump-watch logic from `src/backend/server.js` into focused route, controller, service, and repository modules.
- Add TypeScript once the module boundaries stabilize.
- Add schema validation with Zod for query parameters and external API payloads.
- Add integration tests around `/api/portfolio` using mocked Questrade responses.
