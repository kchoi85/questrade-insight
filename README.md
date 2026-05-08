# Questrade Portfolio Report

A local portfolio dashboard inspired by `portfolio_stakeholder_report.html`, but wired for Questrade data through a private `.env` file.

## Start

1. Open `.env`.
2. Replace `paste_your_questrade_refresh_token_here` with the refresh token from Questrade's API centre.
3. Leave `QUESTRADE_ENV=live`, or change it to `practice` if the token came from a practice account.
4. Run:

```powershell
npm start
```

5. Open `http://localhost:5177`.

## Notes

- The browser never receives your Questrade token.
- Questrade rotates refresh tokens after redemption. This app stores the latest returned token in `.cache/questrade-session.json`, which is ignored by git.
- If the cache token stops working, generate a fresh token in Questrade and paste it into `.env`.
- This first version reads accounts, balances, and positions. It does not place trades.
- Trump Risk Watch polls a cached local endpoint every 60 seconds while the page is open. It reads Trump's Truth RSS and Google News by default. Add `X_BEARER_TOKEN` to `.env` if you want official X timeline posts included, and override `TRUMP_TRUTH_FEED_URL` only if you prefer a different RSS source.
