# Gold (XAU/USD) Fundamental Dashboard

A zero-dependency Python + vanilla web dashboard that aggregates live Gold market, macro, positioning, and news fundamentals, auto-refreshes every **60 seconds**, and synthesizes all pillars into a weighted **Composite Fundamental Bias & Score**.

## Data Sources (No API Keys Required)

- **Live Spot Gold & Silver (1m sync):** Gold-API (`XAU`, `XAG`) + Swissquote institutional XAU/USD BBO feed + Yahoo Finance COMEX Futures (`GC=F`, `SI=F`).
- **Cross-Asset Intermarket Drivers (1m sync):** Yahoo Finance (`DX-Y.NYB`, `^TNX`, `^IRX`, `TIP`, `^VIX`, `^GSPC`, `CL=F`, `GLD`, `GDX`).
- **US Real Yields & Treasury Curve:** Official US Treasury daily real & nominal par yield curve CSVs (10Y Real Yield, 10Y Implied Breakeven Inflation, 1M Policy Anchor, 2s10s Curve Spread).
- **US CPI Inflation:** Official US Bureau of Labor Statistics (BLS) timeseries (`CUSR0000SA0` Headline CPI, `CUSR0000SA0L1E` Core CPI) with cloud-safe HTML parsing fallback (avoids BLS Public API v1 shared-IP daily limits) plus optional `BLS_API_KEY` (BLS v2) support.
- **Gold Economic Calendar:** Weekly USD high/medium-impact catalysts (`ForexFactory` feed) with live countdowns and XAU/USD reaction playbooks.
- **Futures Positioning:** CFTC Commitments of Traders (`088691` COMEX Gold) public reporting API.
- **Macro & Geopolitical News Tone:** Google News RSS feed scored on hawkish/dovish, inflation, dollar, and safe-haven catalysts.

## Interactive Features

- **Custom Pillar Weight Sliders & Presets:** Re-weight the 8 fundamental pillars live (`Balanced`, `Rates & USD`, `Inflation & Haven`, `Equal`), persisted in `localStorage`.
- **What-If Macro Simulator:** Stress-test Real Yield, DXY, Breakeven, VIX, and News Tone scenarios against the live composite score.
- **Price & Score Alerts:** Set Gold Spot or Composite Score thresholds with optional audio chime and browser notifications.
- **Mobile/Tablet UX & Export:** Compact section tabs on mobile/tablet, Dark/Light theme toggle, 1-click **Copy Brief**, and **Export CSV**.

## Running Locally

```powershell
C:\Users\rayud\AppData\Local\Python\bin\python.exe server.py
```

Then open [http://127.0.0.1:8787](http://127.0.0.1:8787) in your browser.

## Deploying 24/7 to the Cloud (Mobile, Tablet & Desktop)

`server.py` automatically detects the `PORT` environment variable (binding to `0.0.0.0:$PORT` when `PORT` is set), and includes `render.yaml`, `Procfile`, `requirements.txt`, and `Dockerfile`.

### Render (Fastest Free / Starter Option)
1. Push this folder to a GitHub repository.
2. In [Render](https://render.com), click **New + -> Blueprint** (or **Web Service**) and select your repo.
3. Render reads `render.yaml` automatically (`Start Command: python server.py`, `Health Check Path: /api/health`).
4. Open the generated `https://*.onrender.com` URL on your phone, tablet, and desktop.

### Railway / Docker / Fly.io
- **Railway:** Connect the GitHub repo; Railway detects `Procfile` / `Dockerfile` and binds `PORT` automatically.
- **Docker:**
  ```bash
  docker build -t gold-fundamental-dashboard .
  docker run -p 8787:8787 -e PORT=8787 gold-fundamental-dashboard
  ```

### Install on Mobile & Tablet Home Screen
Once opened over HTTPS on your phone or tablet:
- **iOS (Safari):** Tap **Share -> Add to Home Screen** (`Gold Terminal`).
- **Android (Chrome):** Tap **Menu -> Add to Home screen / Install app**.

## Running Tests

```powershell
C:\Users\rayud\AppData\Local\Python\bin\python.exe -m unittest discover -s tests -v
```
