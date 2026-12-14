"""Live Gold (XAU/USD) fundamental data fetcher and composite scoring engine.

Uses only Python standard library modules so the dashboard runs with zero
external package installations.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _http_get_text(url: str, timeout: float = 8.0, headers: dict[str, str] | None = None) -> str:
    req_headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def _http_get_json(url: str, timeout: float = 8.0, headers: dict[str, str] | None = None) -> Any:
    text = _http_get_text(url, timeout=timeout, headers=headers)
    return json.loads(text)


def _http_post_json(
    url: str,
    payload: dict[str, Any],
    timeout: float = 8.0,
    headers: dict[str, str] | None = None,
) -> Any:
    req_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    if headers:
        req_headers.update(headers)
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
        return json.loads(raw.decode(charset, errors="replace"))


def safe_float(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        if math.isnan(value) or math.isinf(value):
            return None
        return float(value)
    text = str(value).strip()
    if not text or text in {".", "NA", "N/A", "null", "None", "--"}:
        return None
    try:
        num = float(text.replace(",", ""))
        if math.isnan(num) or math.isinf(num):
            return None
        return num
    except ValueError:
        return None


def fetch_yahoo_quote(symbol: str, range_str: str = "5d", interval: str = "15m") -> dict[str, Any]:
    """Fetch price, change, and intraday series from Yahoo Finance chart API."""
    encoded = urllib.parse.quote(symbol, safe="")
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
        f"?range={urllib.parse.quote(range_str)}&interval={urllib.parse.quote(interval)}"
        "&includePrePost=true"
    )
    data = _http_get_json(url, timeout=8.0)
    chart = data.get("chart") or {}
    if chart.get("error"):
        raise RuntimeError(f"Yahoo error for {symbol}: {chart['error']}")
    results = chart.get("result") or []
    if not results:
        raise RuntimeError(f"No Yahoo result for {symbol}")

    result = results[0]
    meta = result.get("meta") or {}
    indicators = (result.get("indicators") or {}).get("quote") or [{}]
    quote = indicators[0] if indicators else {}
    closes = [safe_float(v) for v in (quote.get("close") or [])]
    timestamps = result.get("timestamp") or []

    series: list[dict[str, Any]] = []
    for ts, close in zip(timestamps, closes):
        if close is not None:
            series.append({"t": int(ts), "v": round(close, 4)})

    price = safe_float(meta.get("regularMarketPrice"))
    if price is None and series:
        price = series[-1]["v"]

    # Prefer 1-day previousClose over chartPreviousClose (which is range-start close on 5d charts)
    prev_close = safe_float(meta.get("previousClose"))
    if prev_close is None:
        prev_close = safe_float(meta.get("regularMarketPreviousClose"))
    if prev_close is None:
        prev_close = safe_float(meta.get("chartPreviousClose"))

    change = None
    change_pct = None
    if price is not None and prev_close not in (None, 0.0):
        change = price - prev_close
        change_pct = (change / prev_close) * 100.0

    return {
        "symbol": symbol,
        "shortName": meta.get("shortName") or meta.get("symbol") or symbol,
        "currency": meta.get("currency") or "USD",
        "exchange": meta.get("exchangeName") or "",
        "marketState": meta.get("marketState") or "UNKNOWN",
        "price": price,
        "prevClose": prev_close,
        "change": change,
        "changePct": change_pct,
        "dayHigh": safe_float(meta.get("regularMarketDayHigh")),
        "dayLow": safe_float(meta.get("regularMarketDayLow")),
        "volume": safe_float(meta.get("regularMarketVolume")),
        "fiftyTwoWeekHigh": safe_float(meta.get("fiftyTwoWeekHigh")),
        "fiftyTwoWeekLow": safe_float(meta.get("fiftyTwoWeekLow")),
        "marketTime": meta.get("regularMarketTime"),
        "series": series[-60:],
        "source": "Yahoo Finance",
        "status": "live",
    }


def fetch_spot_metals() -> dict[str, Any]:
    """Fetch live spot XAU/USD and XAG/USD from Gold-API with Swissquote fallback."""
    xau_price = None
    xag_price = None
    bid = None
    ask = None
    sources: list[str] = []

    try:
        xau_data = _http_get_json("https://api.gold-api.com/price/XAU", timeout=6.0)
        xau_price = safe_float(xau_data.get("price"))
        if xau_price is not None:
            sources.append("Gold-API")
    except Exception:  # noqa: BLE001
        pass

    try:
        xag_data = _http_get_json("https://api.gold-api.com/price/XAG", timeout=6.0)
        xag_price = safe_float(xag_data.get("price"))
    except Exception:  # noqa: BLE001
        pass

    # Swissquote live institutional XAU/USD BBO quote (preferred midpoint so Bid <= Spot <= Ask)
    try:
        sq = _http_get_json(
            "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD",
            timeout=6.0,
        )
        if isinstance(sq, list) and sq:
            profiles = sq[0].get("spreadProfilePrices") or []
            if profiles:
                bid = safe_float(profiles[0].get("bid"))
                ask = safe_float(profiles[0].get("ask"))
                if bid is not None and ask is not None:
                    xau_price = round((bid + ask) / 2.0, 2)
                    if "Swissquote" not in sources:
                        sources.insert(0, "Swissquote")
    except Exception:  # noqa: BLE001
        pass

    if xau_price is None:
        raise RuntimeError("All live spot XAU/USD feeds unavailable")

    return {
        "xauPrice": xau_price,
        "xagPrice": xag_price,
        "bid": bid,
        "ask": ask,
        "source": " / ".join(sources) if sources else "Spot Feed",
        "status": "live",
    }


def parse_treasury_csv(csv_text: str) -> list[dict[str, Any]]:
    """Parse US Treasury daily yield curve CSV (newest-first in Treasury files -> returns oldest-first)."""
    reader = csv.DictReader(io.StringIO(csv_text))
    rows: list[dict[str, Any]] = []
    for raw in reader:
        date_val = (raw.get("Date") or "").strip()
        if not date_val:
            continue
        parsed: dict[str, Any] = {"date": date_val}
        for k, v in raw.items():
            if k and k != "Date":
                num = safe_float(v)
                if num is not None:
                    parsed[k.strip()] = num
        rows.append(parsed)
    rows.reverse()
    return rows


def fetch_treasury_curves(year: int | None = None) -> dict[str, Any]:
    """Fetch official US Treasury Real & Nominal Yield Curves (no API key required)."""
    yr = year or dt.datetime.now(dt.timezone.utc).year
    real_rows: list[dict[str, Any]] = []
    nom_rows: list[dict[str, Any]] = []

    for candidate_year in (yr, yr - 1):
        if not real_rows:
            try:
                real_url = (
                    f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
                    f"daily-treasury-rates.csv/{candidate_year}/all"
                    f"?type=daily_treasury_real_yield_curve&field_tdr_date_value={candidate_year}&page&_format=csv"
                )
                real_rows = parse_treasury_csv(_http_get_text(real_url, timeout=8.0))
            except Exception:  # noqa: BLE001
                pass
        if not nom_rows:
            try:
                nom_url = (
                    f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
                    f"daily-treasury-rates.csv/{candidate_year}/all"
                    f"?type=daily_treasury_yield_curve&field_tdr_date_value={candidate_year}&page&_format=csv"
                )
                nom_rows = parse_treasury_csv(_http_get_text(nom_url, timeout=8.0))
            except Exception:  # noqa: BLE001
                pass
        if real_rows and nom_rows:
            break

    if not real_rows and not nom_rows:
        raise RuntimeError("US Treasury yield curve CSVs returned no observations")

    def _build_series(rows: list[dict[str, Any]], col: str) -> dict[str, Any]:
        pts = [{"date": r["date"], "value": r[col]} for r in rows if col in r]
        if not pts:
            return {}
        recent = pts[-24:]
        latest = recent[-1]
        prev = recent[-2] if len(recent) >= 2 else None
        return {
            "date": latest["date"],
            "value": latest["value"],
            "prevValue": prev["value"] if prev else None,
            "delta": round(latest["value"] - prev["value"], 3) if prev else None,
            "history": recent,
            "source": "US Treasury",
        }

    out: dict[str, Any] = {}
    if real_rows:
        out["REAL10Y"] = _build_series(real_rows, "10 YR")
        out["REAL5Y"] = _build_series(real_rows, "5 YR")
    if nom_rows:
        out["NOM10Y"] = _build_series(nom_rows, "10 Yr")
        out["NOM2Y"] = _build_series(nom_rows, "2 Yr")
        out["NOM1M"] = _build_series(nom_rows, "1 Mo")
        out["NOM3M"] = _build_series(nom_rows, "3 Mo")

    # Derive 10Y Implied Breakeven Inflation = Nominal 10Y - Real 10Y (matched by date when possible)
    nom_by_date = {r["date"]: r.get("10 Yr") for r in nom_rows if "10 Yr" in r}
    be_history: list[dict[str, Any]] = []
    for r in real_rows:
        d = r["date"]
        if "10 YR" in r and d in nom_by_date and nom_by_date[d] is not None:
            be_history.append({"date": d, "value": round(nom_by_date[d] - r["10 YR"], 3)})
    if be_history:
        recent_be = be_history[-24:]
        latest_be = recent_be[-1]
        prev_be = recent_be[-2] if len(recent_be) >= 2 else None
        out["BREAKEVEN10Y"] = {
            "date": latest_be["date"],
            "value": latest_be["value"],
            "prevValue": prev_be["value"] if prev_be else None,
            "delta": round(latest_be["value"] - prev_be["value"], 3) if prev_be else None,
            "history": recent_be,
            "source": "US Treasury (10Y Nom - 10Y Real)",
        }

    return out


def _summarize_monthly_cpi(monthly: list[tuple[str, float]], source: str = "US BLS") -> dict[str, Any]:
    """Compute latest value, MoM%, exact calendar YoY%, and 24-month history from (YYYY-MM, val) rows."""
    deduped = sorted(dict(monthly).items(), key=lambda x: x[0])
    if not deduped:
        raise RuntimeError("No monthly BLS points parsed")

    by_month = dict(deduped)
    latest_date, latest_val = deduped[-1]
    year_str, month_str = latest_date.split("-")
    year_num = int(year_str)
    month_num = int(month_str)

    prev_year, prev_month = (year_num - 1, 12) if month_num == 1 else (year_num, month_num - 1)
    prev_key = f"{prev_year:04d}-{prev_month:02d}"
    prev_val = by_month.get(prev_key)
    if prev_val is None and len(deduped) >= 2:
        prev_val = deduped[-2][1]
    mom_pct = ((latest_val - prev_val) / prev_val * 100.0) if prev_val not in (None, 0.0) else None

    yoy_key = f"{year_num - 1:04d}-{month_num:02d}"
    val_12m = by_month.get(yoy_key)
    yoy_pct = ((latest_val - val_12m) / val_12m * 100.0) if val_12m not in (None, 0.0) else None

    return {
        "date": latest_date,
        "value": latest_val,
        "momPct": round(mom_pct, 2) if mom_pct is not None else None,
        "yoyPct": round(yoy_pct, 2) if yoy_pct is not None else None,
        "history": [{"date": d, "value": v} for d, v in deduped[-24:]],
        "source": source,
    }


def parse_bls_series(payload: dict[str, Any], source: str = "US BLS") -> dict[str, Any]:
    """Parse BLS publicAPI v1/v2 JSON response into latest value, MoM%, YoY%, and history."""
    series_list = ((payload.get("Results") or {}).get("series")) or []
    if not series_list:
        raise RuntimeError("No BLS series data returned")
    raw_points = series_list[0].get("data") or []
    monthly: list[tuple[str, float]] = []
    for row in raw_points:
        period = row.get("period") or ""
        if not period.startswith("M") or period == "M13":
            continue
        val = safe_float(row.get("value"))
        year = row.get("year")
        if val is not None and year:
            label = f"{int(year):04d}-{int(period[1:]):02d}"
            monthly.append((label, val))
    return _summarize_monthly_cpi(monthly, source=source)


def parse_bls_html_table(html_text: str) -> dict[str, Any]:
    """Parse official BLS timeseries HTML table (exempt from BLS v1 shared-IP daily API limits)."""
    table_match = re.search(
        r"<table[^>]*class=[\"'][^\"']*regular-data[^\"']*[\"'][^>]*>(.*?)</table>",
        html_text,
        re.S | re.I,
    )
    if not table_match:
        raise RuntimeError("BLS regular-data table not found in HTML")

    table_html = table_match.group(1)
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", table_html, re.S | re.I)
    monthly: list[tuple[str, float]] = []
    for row_html in rows:
        th_match = re.search(r"<th[^>]*>(.*?)</th>", row_html, re.S | re.I)
        if not th_match:
            continue
        year_text = re.sub(r"<[^>]+>", "", th_match.group(1)).strip()
        if not re.fullmatch(r"\d{4}", year_text):
            continue
        tds = re.findall(r"<td[^>]*>(.*?)</td>", row_html, re.S | re.I)
        for month_idx, td in enumerate(tds[:12], start=1):
            cleaned = re.sub(r"<[^>]+>", "", td).replace("&nbsp;", "").strip()
            # Strip trailing footnote markers like "(P)" while ignoring missing markers like "-(X)"
            cleaned = re.sub(r"\([^)]*\)$", "", cleaned).strip()
            val = safe_float(cleaned)
            if val is not None:
                monthly.append((f"{year_text}-{month_idx:02d}", val))

    return _summarize_monthly_cpi(monthly, source="US BLS")


def fetch_bls_cpi() -> dict[str, Any]:
    """Fetch official US CPI-U All Items and Core CPI with cloud-safe fallbacks.

    Order:
    1) BLS API v2 when BLS_API_KEY is configured (500 req/day quota).
    2) BLS official timeseries HTML page (data.bls.gov — no shared-IP v1 daily cap).
    3) BLS publicAPI v1 JSON fallback.
    """
    series_map = (("CPI_HEADLINE", "CUSR0000SA0"), ("CPI_CORE", "CUSR0000SA0L1E"))
    api_key = os.environ.get("BLS_API_KEY", "").strip()
    out: dict[str, Any] = {}

    if api_key:
        try:
            now_year = dt.datetime.now(dt.timezone.utc).year
            payload = {
                "seriesid": [sid for _, sid in series_map],
                "startyear": str(now_year - 2),
                "endyear": str(now_year),
                "registrationkey": api_key,
            }
            data = _http_post_json(
                "https://api.bls.gov/publicAPI/v2/timeseries/data/",
                payload,
                timeout=10.0,
            )
            if data.get("status") == "REQUEST_SUCCEEDED":
                by_id = {
                    s.get("seriesID"): s
                    for s in ((data.get("Results") or {}).get("series") or [])
                }
                for key, series_id in series_map:
                    if series_id in by_id:
                        out[key] = parse_bls_series(
                            {"Results": {"series": [by_id[series_id]]}},
                            source="US BLS v2",
                        )
                if len(out) == len(series_map):
                    return out
        except Exception:  # noqa: BLE001
            pass

    last_err: Exception | None = None
    for key, series_id in series_map:
        if key in out:
            continue
        # Primary keyless path: official BLS timeseries page (avoids shared cloud IP 25/day v1 cap)
        try:
            html_text = _http_get_text(f"https://data.bls.gov/timeseries/{series_id}", timeout=10.0)
            out[key] = parse_bls_html_table(html_text)
            continue
        except Exception as exc:  # noqa: BLE001
            last_err = exc

        # Secondary keyless fallback: BLS publicAPI v1 JSON
        try:
            url = f"https://api.bls.gov/publicAPI/v1/timeseries/data/{series_id}"
            data = _http_get_json(url, timeout=8.0)
            if data.get("status") != "REQUEST_SUCCEEDED":
                raise RuntimeError(f"BLS API error for {series_id}: {data.get('message')}")
            out[key] = parse_bls_series(data, source="US BLS")
        except Exception as exc:  # noqa: BLE001
            last_err = exc

    if not out:
        raise RuntimeError(f"All BLS CPI feeds failed: {last_err}")
    return out


GOLD_CALENDAR_CATALYST_RULES: list[tuple[tuple[str, ...], str, str]] = [
    (
        ("fomc", "federal funds", "fed chair", "powell", "fed ", "interest rate"),
        "Fed / Rates",
        "Dovish tone or rate-cut path -> Bullish XAU; hawkish hold/hike -> Bearish XAU.",
    ),
    (
        ("cpi", "pce", "ppi", "inflation", "price index"),
        "Inflation",
        "Softer print lowers real yields -> Bullish XAU; hot print lifts USD/yields -> Bearish XAU.",
    ),
    (
        ("non-farm", "nfp", "payroll", "unemployment", "jolts", "jobless", "claims", "adp", "employment"),
        "Labor Market",
        "Cooling labor data boosts cut odds -> Bullish XAU; strong jobs lift USD/rates -> Bearish XAU.",
    ),
    (
        ("gdp", "retail sales", "ism", "pmi", "consumer sentiment", "durable goods", "empire", "philly"),
        "Growth & Consumer",
        "Weaker growth sparks cut/safe-haven bids -> Bullish XAU; strong beat -> Bearish XAU.",
    ),
]


def _classify_calendar_event(title: str) -> tuple[str, str, bool]:
    lower = title.lower()
    for keywords, category, hint in GOLD_CALENDAR_CATALYST_RULES:
        if any(kw in lower for kw in keywords):
            return category, hint, True
    return (
        "US Macro",
        "Watch US Treasury yields & DXY reaction immediately after release.",
        False,
    )


def parse_economic_calendar(
    raw_events: list[dict[str, Any]],
    now_utc: dt.datetime | None = None,
) -> dict[str, Any]:
    """Filter and enrich ForexFactory weekly calendar JSON for Gold-moving USD events."""
    now = now_utc or dt.datetime.now(dt.timezone.utc)
    events: list[dict[str, Any]] = []

    for raw in raw_events:
        if (raw.get("country") or "").upper() != "USD":
            continue
        title = (raw.get("title") or "").strip()
        if not title:
            continue
        impact = (raw.get("impact") or "Low").strip()
        category, hint, is_key_catalyst = _classify_calendar_event(title)
        if impact not in {"High", "Medium"} and not is_key_catalyst:
            continue

        raw_date = (raw.get("date") or "").strip()
        event_utc: dt.datetime | None = None
        if raw_date:
            try:
                parsed_dt = dt.datetime.fromisoformat(raw_date.replace("Z", "+00:00"))
                event_utc = parsed_dt.astimezone(dt.timezone.utc)
            except ValueError:
                event_utc = None

        is_upcoming = bool(event_utc and event_utc > now)
        events.append(
            {
                "title": title,
                "country": "USD",
                "impact": impact,
                "category": category,
                "goldImpactHint": hint,
                "forecast": (raw.get("forecast") or "").strip() or "—",
                "previous": (raw.get("previous") or "").strip() or "—",
                "timestampUtc": event_utc.isoformat() if event_utc else raw_date,
                "isUpcoming": is_upcoming,
            }
        )

    events.sort(key=lambda e: e.get("timestampUtc") or "")
    upcoming = [e for e in events if e.get("isUpcoming")]
    next_high = next((e for e in upcoming if e.get("impact") == "High"), None) or (
        upcoming[0] if upcoming else None
    )

    return {
        "events": events[:16],
        "upcomingCount": len(upcoming),
        "highImpactCount": sum(1 for e in events if e.get("impact") == "High"),
        "nextEvent": next_high,
        "source": "ForexFactory USD Weekly",
        "status": "live",
    }


def _et_to_utc(year: int, month: int, day: int, hour: int, minute: int) -> dt.datetime:
    """Convert US Eastern Time wall-clock timestamp to UTC."""
    try:
        tz = ZoneInfo("America/New_York")
        return dt.datetime(year, month, day, hour, minute, tzinfo=tz).astimezone(dt.timezone.utc)
    except ZoneInfoNotFoundError:
        # Fallback when tzdata is absent on minimal Windows installs: approximate US DST (Mar-Nov = EDT -4, else EST -5)
        offset_hours = -4 if 3 < month < 11 else -5
        tz = dt.timezone(dt.timedelta(hours=offset_hours))
        return dt.datetime(year, month, day, hour, minute, tzinfo=tz).astimezone(dt.timezone.utc)


_MONTH_MAP = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


def parse_fomc_calendar_html(html_text: str, now_utc: dt.datetime | None = None) -> list[dict[str, Any]]:
    """Parse official Federal Reserve FOMC meeting decision dates (2:00 PM ET)."""
    now = now_utc or dt.datetime.now(dt.timezone.utc)
    events: list[dict[str, Any]] = []
    # Split into year sections starting with "YYYY FOMC Meetings"
    sections = re.split(r"(?=\b20\d{2}\s+FOMC Meetings\b)", html_text)
    for sec in sections:
        ym = re.match(r"(20\d{2})\s+FOMC Meetings", sec)
        if not ym:
            continue
        year = int(ym.group(1))
        if year < now.year - 1 or year > now.year + 2:
            continue
        rows = re.findall(
            r"fomc-meeting__month[^>]*>\s*<strong>([^<]+)</strong>.*?fomc-meeting__date[^>]*>([^<]+)<",
            sec,
            re.S | re.I,
        )
        for month_raw, date_raw in rows:
            month_parts = [p.strip().lower() for p in month_raw.replace("-", "/").split("/") if p.strip()]
            if not month_parts:
                continue
            has_sep = "*" in date_raw
            nums = [int(n) for n in re.findall(r"\d+", date_raw)]
            if not nums:
                continue
            decision_day = nums[-1]
            decision_month_name = month_parts[-1]
            month_num = _MONTH_MAP.get(decision_month_name)
            if not month_num:
                continue
            try:
                ts_utc = _et_to_utc(year, month_num, decision_day, 14, 0)
            except ValueError:
                continue
            title = "FOMC Rate Decision & SEP Dot Plot" if has_sep else "FOMC Rate Decision & Statement"
            events.append(
                {
                    "title": title,
                    "country": "USD",
                    "impact": "High",
                    "forecast": "—",
                    "previous": "—",
                    "date": ts_utc.isoformat(),
                }
            )
    return events


def parse_bea_schedule_html(html_text: str, now_utc: dt.datetime | None = None) -> list[dict[str, Any]]:
    """Parse official US BEA release schedule (GDP, PCE Personal Income & Outlays, Trade)."""
    now = now_utc or dt.datetime.now(dt.timezone.utc)
    events: list[dict[str, Any]] = []
    rows = re.findall(r"<tr[^>]*scheduled-releases-type-press[^>]*>(.*?)</tr>", html_text, re.S | re.I)

    cur_year = now.year
    prev_month: int | None = None
    for row in rows:
        dm = re.search(r"release-date[^>]*>([^<]+)<", row, re.I)
        tm = re.search(r"<small[^>]*>([^<]+)</small>", row, re.I)
        ttl_m = re.search(r"release-title[^>]*>(.*?)</td>", row, re.S | re.I)
        if not dm or not ttl_m:
            continue
        date_str = dm.group(1).strip()
        m_parts = re.match(r"([A-Za-z]+)\s+(\d{1,2})", date_str)
        if not m_parts:
            continue
        month_num = _MONTH_MAP.get(m_parts.group(1).lower())
        day_num = int(m_parts.group(2))
        if not month_num:
            continue
        if prev_month is not None and month_num < prev_month:
            cur_year += 1
        elif prev_month is None and month_num < now.month - 1:
            cur_year += 1
        prev_month = month_num

        raw_title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", ttl_m.group(1))).strip()
        lower = raw_title.lower()
        if "personal income and outlays" in lower:
            short_title = "US Core PCE & Personal Income (BEA)"
            impact = "High"
        elif "gross domestic product" in lower or lower.startswith("gdp"):
            short_title = f"US {raw_title.split(',')[0].strip()} (BEA)"
            impact = "High"
        elif "international trade" in lower:
            short_title = "US International Trade Balance (BEA)"
            impact = "Medium"
        else:
            continue

        hour, minute = 8, 30
        if tm:
            t_match = re.match(r"(\d{1,2}):(\d{2})\s*(AM|PM)", tm.group(1).strip(), re.I)
            if t_match:
                h = int(t_match.group(1))
                minute = int(t_match.group(2))
                ampm = t_match.group(3).upper()
                if ampm == "PM" and h != 12:
                    h += 12
                elif ampm == "AM" and h == 12:
                    h = 0
                hour = h

        try:
            ts_utc = _et_to_utc(cur_year, month_num, day_num, hour, minute)
        except ValueError:
            continue
        events.append(
            {
                "title": short_title,
                "country": "USD",
                "impact": impact,
                "forecast": "—",
                "previous": "—",
                "date": ts_utc.isoformat(),
            }
        )
    return events


def parse_census_calendar_html(html_text: str) -> list[dict[str, Any]]:
    """Parse official US Census Bureau Economic Indicator release calendar."""
    events: list[dict[str, Any]] = []
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", html_text, re.S | re.I)
    for row in rows:
        key_m = re.search(r"sorttable_customkey=[\"'](\d{12})[\"']", row, re.I)
        if not key_m:
            continue
        key = key_m.group(1)
        year, month, day = int(key[0:4]), int(key[4:6]), int(key[6:8])
        hour, minute = int(key[8:10]), int(key[10:12])
        a_m = re.search(r"<a[^>]*>(.*?)</a>", row, re.S | re.I)
        if not a_m:
            continue
        raw_title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", a_m.group(1))).strip()
        lower = raw_title.lower()
        if "retail and food services" in lower:
            short_title = "US Advance Retail Sales (Census)"
            impact = "High"
        elif "durable goods" in lower:
            short_title = "US Durable Goods Orders (Census)"
            impact = "High"
        elif "new residential construction" in lower:
            short_title = "US Housing Starts & Building Permits (Census)"
            impact = "Medium"
        elif "new residential sales" in lower:
            short_title = "US New Home Sales (Census)"
            impact = "Medium"
        else:
            continue
        try:
            ts_utc = _et_to_utc(year, month, day, hour, minute)
        except ValueError:
            continue
        events.append(
            {
                "title": short_title,
                "country": "USD",
                "impact": impact,
                "forecast": "—",
                "previous": "—",
                "date": ts_utc.isoformat(),
            }
        )
    return events


def fetch_official_us_macro_calendar(now_utc: dt.datetime | None = None) -> dict[str, Any]:
    """Cloud-safe fallback aggregating official Fed FOMC, US BEA, and US Census calendars."""
    now = now_utc or dt.datetime.now(dt.timezone.utc)
    raw_events: list[dict[str, Any]] = []
    sources: list[str] = []

    try:
        fed_html = _http_get_text("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", timeout=8.0)
        fed_events = parse_fomc_calendar_html(fed_html, now_utc=now)
        if fed_events:
            raw_events.extend(fed_events)
            sources.append("Fed")
    except Exception:  # noqa: BLE001
        pass

    try:
        bea_html = _http_get_text("https://www.bea.gov/news/schedule", timeout=8.0)
        bea_events = parse_bea_schedule_html(bea_html, now_utc=now)
        if bea_events:
            raw_events.extend(bea_events)
            sources.append("BEA")
    except Exception:  # noqa: BLE001
        pass

    try:
        census_html = _http_get_text("https://www.census.gov/economic-indicators/calendar-listview.html", timeout=8.0)
        census_events = parse_census_calendar_html(census_html)
        if census_events:
            raw_events.extend(census_events)
            sources.append("Census")
    except Exception:  # noqa: BLE001
        pass

    if not raw_events:
        raise RuntimeError("Official US macro calendar sources unavailable")

    window_start = now - dt.timedelta(days=2)
    window_end = now + dt.timedelta(days=60)
    windowed: list[dict[str, Any]] = []
    for ev in raw_events:
        try:
            ts = dt.datetime.fromisoformat(ev["date"].replace("Z", "+00:00")).astimezone(dt.timezone.utc)
        except ValueError:
            continue
        if window_start <= ts <= window_end:
            windowed.append(ev)

    cal = parse_economic_calendar(windowed, now_utc=now)
    cal["source"] = f"US Gov Schedule ({' / '.join(sources)})"
    return cal


def fetch_economic_calendar() -> dict[str, Any]:
    """Fetch live USD economic calendar with cloud-safe official US Gov fallback."""
    try:
        url = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
        raw = _http_get_json(url, timeout=6.0)
        if isinstance(raw, list) and raw:
            parsed = parse_economic_calendar(raw)
            if parsed.get("events"):
                return parsed
    except Exception:  # noqa: BLE001
        pass

    return fetch_official_us_macro_calendar()


def fetch_cftc_gold_cot() -> dict[str, Any]:
    """Fetch latest COMEX Gold Commitments of Traders via CFTC public Socrata API."""
    url = (
        "https://publicreporting.cftc.gov/resource/6dca-aqww.json"
        "?cftc_contract_market_code=088691"
        "&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=6"
    )
    rows = _http_get_json(url, timeout=10.0)
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("No CFTC Gold COT rows returned")

    parsed: list[dict[str, Any]] = []
    for row in rows:
        noncomm_long = safe_float(row.get("noncomm_positions_long_all"))
        noncomm_short = safe_float(row.get("noncomm_positions_short_all"))
        comm_long = safe_float(row.get("comm_positions_long_all"))
        comm_short = safe_float(row.get("comm_positions_short_all"))
        oi = safe_float(row.get("open_interest_all"))
        net_spec = (
            (noncomm_long - noncomm_short)
            if (noncomm_long is not None and noncomm_short is not None)
            else None
        )
        net_comm = (
            (comm_long - comm_short)
            if (comm_long is not None and comm_short is not None)
            else None
        )
        parsed.append(
            {
                "date": (row.get("report_date_as_yyyy_mm_dd") or "")[:10],
                "openInterest": oi,
                "nonCommLong": noncomm_long,
                "nonCommShort": noncomm_short,
                "netSpeculative": net_spec,
                "netCommercial": net_comm,
            }
        )

    latest = parsed[0]
    prev = parsed[1] if len(parsed) > 1 else {}
    wow_net_change = None
    if latest.get("netSpeculative") is not None and prev.get("netSpeculative") is not None:
        wow_net_change = latest["netSpeculative"] - prev["netSpeculative"]

    return {
        "latest": latest,
        "wowNetSpecChange": wow_net_change,
        "history": list(reversed(parsed)),
        "source": "CFTC Public Reporting",
        "status": "live",
    }


BULLISH_NEWS_KEYWORDS = {
    "rate cut": 1.4,
    "dovish": 1.3,
    "safe haven": 1.3,
    "safe-haven": 1.3,
    "central bank": 1.2,
    "central banks": 1.2,
    "geopolitical": 1.1,
    "inflation": 0.9,
    "recession": 1.0,
    "etf inflows": 1.2,
    "weak dollar": 1.2,
    "dollar falls": 1.1,
    "rally": 0.8,
    "surge": 0.8,
    "record high": 1.0,
    "debt": 0.7,
    "tariff": 0.7,
    "uncertainty": 0.8,
}

BEARISH_NEWS_KEYWORDS = {
    "rate hike": -1.5,
    "hawkish": -1.3,
    "strong dollar": -1.2,
    "dollar surges": -1.2,
    "dollar rises": -1.0,
    "yields jump": -1.2,
    "yields rise": -1.0,
    "profit taking": -0.9,
    "profit-taking": -0.9,
    "sell-off": -1.0,
    "selloff": -1.0,
    "etf outflows": -1.2,
    "ceasefire": -0.9,
    "risk-on": -0.8,
    "tumbles": -0.9,
    "slumps": -0.9,
    "retreats": -0.7,
}


def score_headline_sentiment(title: str) -> tuple[float, str]:
    lower = title.lower()
    score = 0.0
    for kw, weight in BULLISH_NEWS_KEYWORDS.items():
        if kw in lower:
            score += weight
    for kw, weight in BEARISH_NEWS_KEYWORDS.items():
        if kw in lower:
            score += weight
    if score >= 0.6:
        label = "Bullish"
    elif score <= -0.6:
        label = "Bearish"
    else:
        label = "Neutral"
    return round(score, 2), label


def parse_news_rss(xml_text: str, limit: int = 12) -> list[dict[str, Any]]:
    root = ET.fromstring(xml_text)
    items: list[dict[str, Any]] = []
    for item in root.findall("./channel/item")[:limit]:
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        source_el = item.find("source")
        publisher = (source_el.text or "").strip() if source_el is not None and source_el.text else ""
        clean_title = re.sub(r"\s+-\s+[^-]+$", "", title) if publisher and title.endswith(publisher) else title
        sent_score, sent_label = score_headline_sentiment(clean_title)
        items.append(
            {
                "title": clean_title,
                "link": link,
                "pubDate": pub_date,
                "publisher": publisher or "News Feed",
                "sentimentScore": sent_score,
                "sentiment": sent_label,
            }
        )
    return items


def fetch_gold_news() -> dict[str, Any]:
    query = urllib.parse.quote("gold price XAUUSD Federal Reserve inflation real yields")
    url = f"https://news.google.com/rss/search?q={query}&hl=en-US&gl=US&ceid=US:en"
    xml_text = _http_get_text(url, timeout=8.0)
    items = parse_news_rss(xml_text, limit=12)
    avg_score = (
        round(sum(i["sentimentScore"] for i in items) / len(items), 2)
        if items
        else 0.0
    )
    return {
        "items": items,
        "averageSentiment": avg_score,
        "source": "Google News RSS",
        "status": "live",
    }


@dataclass
class DriverSignal:
    id: str
    name: str
    category: str
    value_display: str
    delta_display: str
    score: float  # -100 to +100 (Gold bullish > 0, bearish < 0)
    weight: float
    bias: str
    rationale: str
    source: str
    freshness: str


def _clamp(val: float, low: float = -100.0, high: float = 100.0) -> float:
    return max(low, min(high, val))


def _bias_label(score: float) -> str:
    if score >= 35:
        return "Strong Bullish"
    if score >= 12:
        return "Bullish"
    if score <= -35:
        return "Strong Bearish"
    if score <= -12:
        return "Bearish"
    return "Neutral"


def compute_fundamental_summary(payload: dict[str, Any]) -> dict[str, Any]:
    """Synthesize all fundamental pillars into a weighted Gold Fundamental Score."""
    markets: dict[str, Any] = payload.get("markets") or {}
    macro: dict[str, Any] = payload.get("macro") or {}
    cot: dict[str, Any] = payload.get("cot") or {}
    news: dict[str, Any] = payload.get("news") or {}

    signals: list[DriverSignal] = []

    # 1. Real Yields (US Treasury 10Y Real Yield + TIP ETF intraday proxy)
    real10y = macro.get("REAL10Y") or {}
    real_yield = safe_float(real10y.get("value"))
    real_yield_delta = safe_float(real10y.get("delta"))
    tip = markets.get("TIP") or {}
    tip_chg = safe_float(tip.get("changePct"))
    if real_yield is not None:
        # Lower/falling real yields reduce opportunity cost of holding Gold.
        level_component = _clamp((1.85 - real_yield) * 32.0, -70.0, 70.0)
        delta_component = _clamp(-(real_yield_delta or 0.0) * 350.0, -40.0, 40.0)
        tip_component = _clamp((tip_chg or 0.0) * 20.0, -25.0, 25.0)
        score = _clamp(level_component + delta_component + tip_component)
        signals.append(
            DriverSignal(
                id="real_yield",
                name="US 10Y Real Yield (TIPS)",
                category="Rates & Real Yields",
                value_display=f"{real_yield:.2f}%",
                delta_display=f"{real_yield_delta:+.2f}% d/d" if real_yield_delta is not None else "Daily",
                score=round(score, 1),
                weight=0.25,
                bias=_bias_label(score),
                rationale=(
                    "Lower or falling real yields reduce the opportunity cost of holding non-yielding Gold."
                    if score >= 0
                    else "Elevated real yields increase competition from inflation-protected Treasuries."
                ),
                source="US Treasury Real Curve",
                freshness=real10y.get("date") or "Daily",
            )
        )

    # 2. US Dollar Index (DXY)
    dxy = markets.get("DX-Y.NYB") or {}
    dxy_price = safe_float(dxy.get("price"))
    dxy_chg_pct = safe_float(dxy.get("changePct"))
    if dxy_price is not None:
        intraday_comp = _clamp(-(dxy_chg_pct or 0.0) * 65.0, -75.0, 75.0)
        level_comp = _clamp((102.0 - dxy_price) * 5.0, -35.0, 35.0)
        score = _clamp(intraday_comp + level_comp)
        signals.append(
            DriverSignal(
                id="dxy",
                name="US Dollar Index (DXY)",
                category="Currency & Liquidity",
                value_display=f"{dxy_price:.2f}",
                delta_display=f"{dxy_chg_pct:+.2f}%" if dxy_chg_pct is not None else "—",
                score=round(score, 1),
                weight=0.20,
                bias=_bias_label(score),
                rationale=(
                    "Softer USD makes Gold cheaper for non-USD buyers and supports XAU/USD."
                    if score >= 0
                    else "Stronger USD creates a direct FX headwind for dollar-denominated Gold."
                ),
                source="Yahoo Finance (DX-Y.NYB)",
                freshness="Live (1m)",
            )
        )

    # 3. Inflation Regime (10Y Breakeven + Official BLS CPI YoY)
    be10y = macro.get("BREAKEVEN10Y") or {}
    cpi = macro.get("CPI_HEADLINE") or {}
    breakeven = safe_float(be10y.get("value"))
    cpi_yoy = safe_float(cpi.get("yoyPct"))
    if breakeven is not None or cpi_yoy is not None:
        parts = []
        sub_scores = []
        if breakeven is not None:
            parts.append(f"10Y BE {breakeven:.2f}%")
            sub_scores.append(_clamp((breakeven - 2.15) * 80.0))
        if cpi_yoy is not None:
            parts.append(f"CPI {cpi_yoy:.2f}% YoY")
            sub_scores.append(_clamp((cpi_yoy - 2.30) * 45.0))
        score = _clamp(sum(sub_scores) / len(sub_scores))
        signals.append(
            DriverSignal(
                id="inflation",
                name="Inflation & Breakevens",
                category="Macro Inflation",
                value_display=" | ".join(parts),
                delta_display=(
                    f"{be10y.get('delta'):+.2f}% BE"
                    if safe_float(be10y.get("delta")) is not None
                    else (f"{cpi.get('momPct'):+.2f}% m/m" if safe_float(cpi.get("momPct")) is not None else "Macro")
                ),
                score=round(score, 1),
                weight=0.15,
                bias=_bias_label(score),
                rationale=(
                    "Sticky inflation / elevated breakevens reinforce Gold's purchasing-power hedge demand."
                    if score >= 0
                    else "Contained inflation expectations reduce immediate urgency for inflation hedging."
                ),
                source="US Treasury & BLS CPI",
                freshness=be10y.get("date") or cpi.get("date") or "Macro",
            )
        )

    # 4. Nominal Yields & Yield Curve (US 10Y ^TNX + Treasury 2s10s Spread)
    tnx = markets.get("^TNX") or {}
    nom10 = macro.get("NOM10Y") or {}
    nom2 = macro.get("NOM2Y") or {}
    tnx_val = safe_float(tnx.get("price"))
    tnx_chg = safe_float(tnx.get("changePct"))
    y10 = safe_float(nom10.get("value"))
    y2 = safe_float(nom2.get("value"))
    curve_spread = (y10 - y2) if (y10 is not None and y2 is not None) else None
    if tnx_val is not None or curve_spread is not None:
        sub_scores = []
        if tnx_chg is not None:
            sub_scores.append(_clamp(-tnx_chg * 32.0))
        if curve_spread is not None:
            sub_scores.append(_clamp((0.35 - curve_spread) * 25.0, -40.0, 50.0))
        score = _clamp(sum(sub_scores) / max(1, len(sub_scores)))
        val_disp = f"10Y {tnx_val:.2f}%" if tnx_val is not None else f"10Y {y10:.2f}%"
        delta_disp = (
            f"{tnx_chg:+.2f}% | 2s10s {curve_spread:+.2f}%"
            if (tnx_chg is not None and curve_spread is not None)
            else (f"{tnx_chg:+.2f}%" if tnx_chg is not None else f"2s10s {curve_spread:+.2f}%")
        )
        signals.append(
            DriverSignal(
                id="yield_curve",
                name="Nominal Yields & 2s10s Curve",
                category="Rates & Real Yields",
                value_display=val_disp,
                delta_display=delta_disp,
                score=round(score, 1),
                weight=0.10,
                bias=_bias_label(score),
                rationale=(
                    "Retreating Treasury yields or flat curve dynamics support Gold valuation."
                    if score >= 0
                    else "Rising nominal yields tighten financial conditions against Gold."
                ),
                source="Yahoo (^TNX) & US Treasury",
                freshness="Live / Daily",
            )
        )

    # 5. Safe-Haven & Risk Appetite (VIX + S&P 500)
    vix = markets.get("^VIX") or {}
    spx = markets.get("^GSPC") or {}
    vix_val = safe_float(vix.get("price"))
    vix_chg = safe_float(vix.get("changePct"))
    spx_chg = safe_float(spx.get("changePct"))
    if vix_val is not None:
        vix_level = _clamp((vix_val - 17.0) * 5.0, -50.0, 60.0)
        vix_move = _clamp((vix_chg or 0.0) * 4.0, -30.0, 35.0)
        spx_move = _clamp(-(spx_chg or 0.0) * 25.0, -35.0, 35.0)
        score = _clamp(vix_level + 0.5 * vix_move + 0.5 * spx_move)
        signals.append(
            DriverSignal(
                id="risk_sentiment",
                name="Risk-Off / Safe-Haven Flow",
                category="Risk & Volatility",
                value_display=f"VIX {vix_val:.2f}",
                delta_display=f"VIX {vix_chg:+.2f}% | SPX {spx_chg:+.2f}%" if (vix_chg is not None and spx_chg is not None) else "Live",
                score=round(score, 1),
                weight=0.10,
                bias=_bias_label(score),
                rationale=(
                    "Elevated volatility or equity softness encourages defensive safe-haven allocation."
                    if score >= 0
                    else "Calm risk-on equity markets reduce immediate defensive hedging demand."
                ),
                source="Yahoo Finance (^VIX, ^GSPC)",
                freshness="Live (1m)",
            )
        )

    # 6. Institutional & ETF Confirmation (GLD + GDX Miners)
    gld = markets.get("GLD") or {}
    gdx = markets.get("GDX") or {}
    gld_chg = safe_float(gld.get("changePct"))
    gdx_chg = safe_float(gdx.get("changePct"))
    if gld_chg is not None or gdx_chg is not None:
        rel_strength = ((gdx_chg or 0.0) - (gld_chg or 0.0)) * 20.0
        etf_momentum = (gld_chg or 0.0) * 35.0
        score = _clamp(etf_momentum + rel_strength)
        signals.append(
            DriverSignal(
                id="etf_miners",
                name="ETF & Miners Confirmation",
                category="Flows & Confirmation",
                value_display=f"GLD ${safe_float(gld.get('price')) or 0:.2f} | GDX ${safe_float(gdx.get('price')) or 0:.2f}",
                delta_display=f"GLD {gld_chg or 0:+.2f}% | GDX {gdx_chg or 0:+.2f}%",
                score=round(score, 1),
                weight=0.08,
                bias=_bias_label(score),
                rationale=(
                    "Gold miners and ETF price action confirm institutional participation."
                    if score >= 0
                    else "Lagging miners/ETF flows signal cautious institutional conviction."
                ),
                source="Yahoo Finance (GLD, GDX)",
                freshness="Live (1m)",
            )
        )

    # 7. CFTC Futures Positioning (COT Non-Commercial Net Length)
    cot_latest = cot.get("latest") or {}
    net_spec = safe_float(cot_latest.get("netSpeculative"))
    wow_chg = safe_float(cot.get("wowNetSpecChange"))
    if net_spec is not None:
        trend_comp = _clamp((wow_chg or 0.0) / 800.0, -50.0, 50.0)
        crowding_comp = _clamp((220000.0 - abs(net_spec - 180000.0)) / 3000.0, -35.0, 35.0)
        score = _clamp(trend_comp + crowding_comp)
        signals.append(
            DriverSignal(
                id="cot_positioning",
                name="COMEX Speculative Net Long (COT)",
                category="Positioning",
                value_display=f"{net_spec:,.0f} contracts",
                delta_display=f"{wow_chg:+,.0f} w/w" if wow_chg is not None else "Weekly",
                score=round(score, 1),
                weight=0.06,
                bias=_bias_label(score),
                rationale=(
                    "Managed/speculative positioning shows constructive demand without extreme exhaustion."
                    if score >= 0
                    else "Positioning unwinds or crowded net length elevate pullback risk."
                ),
                source="CFTC COT Report",
                freshness=cot_latest.get("date") or "Weekly",
            )
        )

    # 8. Macro & Geopolitical News Sentiment
    avg_news = safe_float(news.get("averageSentiment"))
    news_items = news.get("items") or []
    if news_items and avg_news is not None:
        score = _clamp(avg_news * 60.0)
        signals.append(
            DriverSignal(
                id="news_sentiment",
                name="Macro & Geopolitical News Tone",
                category="News & Narrative",
                value_display=f"{avg_news:+.2f} avg score ({len(news_items)} headlines)",
                delta_display=_bias_label(score),
                score=round(score, 1),
                weight=0.06,
                bias=_bias_label(score),
                rationale=(
                    "Recent Gold/Fed news flow skews supportive (dovish, inflation, or safe-haven catalysts)."
                    if score >= 0
                    else "Recent headlines lean hawkish or risk-on, capping Gold upside."
                ),
                source="Google News RSS",
                freshness="Live (1m)",
            )
        )

    total_weight = sum(s.weight for s in signals)
    composite_score = (
        round(sum(s.score * s.weight for s in signals) / total_weight, 1)
        if total_weight > 0
        else 0.0
    )
    composite_bias = _bias_label(composite_score)
    bullish_count = sum(1 for s in signals if s.score >= 12)
    bearish_count = sum(1 for s in signals if s.score <= -12)
    neutral_count = len(signals) - bullish_count - bearish_count

    top_bulls = sorted([s for s in signals if s.score > 0], key=lambda x: x.score * x.weight, reverse=True)[:3]
    top_bears = sorted([s for s in signals if s.score < 0], key=lambda x: x.score * x.weight)[:3]

    summary_parts = []
    if signals:
        summary_parts.append(
            f"Composite Gold Fundamental Score is {composite_score:+.1f}/100 ({composite_bias}) "
            f"across {len(signals)} live macro pillars ({bullish_count} bullish, {neutral_count} neutral, {bearish_count} bearish)."
        )
        if top_bulls:
            summary_parts.append(
                "Primary tailwinds: " + ", ".join(f"{s.name} ({s.score:+.0f})" for s in top_bulls) + "."
            )
        if top_bears:
            summary_parts.append(
                "Primary headwinds: " + ", ".join(f"{s.name} ({s.score:+.0f})" for s in top_bears) + "."
            )
    else:
        summary_parts.append(
            "No live fundamental feeds were reachable from this host. Check internet access or firewall rules and click Refresh."
        )

    return {
        "compositeScore": composite_score,
        "compositeBias": composite_bias,
        "coverageCount": len(signals),
        "expectedPillars": 8,
        "counts": {
            "bullish": bullish_count,
            "neutral": neutral_count,
            "bearish": bearish_count,
        },
        "narrative": " ".join(summary_parts),
        "signals": [
            {
                "id": s.id,
                "name": s.name,
                "category": s.category,
                "value": s.value_display,
                "delta": s.delta_display,
                "score": s.score,
                "weightPct": round((s.weight / total_weight) * 100.0, 1) if total_weight > 0 else 0.0,
                "contribution": round(s.score * (s.weight / total_weight), 1) if total_weight > 0 else 0.0,
                "bias": s.bias,
                "rationale": s.rationale,
                "source": s.source,
                "freshness": s.freshness,
            }
            for s in signals
        ],
    }


def _intraday_bias_label(score: float) -> str:
    """Strictly 3-state intraday bias: Bullish, Neutral, or Bearish."""
    if score >= 12:
        return "Bullish"
    if score <= -12:
        return "Bearish"
    return "Neutral"


def compute_intraday_snapshot(payload: dict[str, Any]) -> dict[str, Any]:
    """Compute unified 3-state Intraday Gold Signal, Divergence, and Spot-adjusted Key Levels."""
    markets: dict[str, Any] = payload.get("markets") or {}
    gold: dict[str, Any] = payload.get("goldHeadline") or {}

    dxy = markets.get("DX-Y.NYB") or {}
    tnx = markets.get("^TNX") or {}
    tip = markets.get("TIP") or {}
    vix = markets.get("^VIX") or {}
    spx = markets.get("^GSPC") or {}
    gld = markets.get("GLD") or {}
    gdx = markets.get("GDX") or {}
    gc_fut = markets.get("GC=F") or {}

    dxy_price = safe_float(dxy.get("price"))
    dxy_chg = safe_float(dxy.get("changePct"))
    tnx_price = safe_float(tnx.get("price"))
    tnx_chg = safe_float(tnx.get("changePct"))
    tip_price = safe_float(tip.get("price"))
    tip_chg = safe_float(tip.get("changePct"))
    vix_price = safe_float(vix.get("price"))
    vix_chg = safe_float(vix.get("changePct"))
    spx_chg = safe_float(spx.get("changePct"))
    gld_price = safe_float(gld.get("price"))
    gld_chg = safe_float(gld.get("changePct"))
    gdx_price = safe_float(gdx.get("price"))
    gdx_chg = safe_float(gdx.get("changePct"))

    raw_components: list[dict[str, Any]] = []
    if dxy_chg is not None:
        sc = round(_clamp(-dxy_chg * 85.0), 1)
        raw_components.append(
            {
                "id": "dxy",
                "name": "US Dollar Index (DXY)",
                "category": "Currency",
                "value": f"{dxy_price:.2f}" if dxy_price is not None else "—",
                "delta": f"{dxy_chg:+.2f}%",
                "score": sc,
                "weight": 0.35,
                "bias": _intraday_bias_label(sc),
                "source": "Yahoo (DX-Y.NYB)",
                "freshness": "Live (1m)",
            }
        )
    if tnx_chg is not None:
        sc = round(_clamp(-tnx_chg * 38.0), 1)
        raw_components.append(
            {
                "id": "us10y",
                "name": "US 10Y Treasury Yield",
                "category": "Rates",
                "value": f"{tnx_price:.2f}%" if tnx_price is not None else "—",
                "delta": f"{tnx_chg:+.2f}%",
                "score": sc,
                "weight": 0.25,
                "bias": _intraday_bias_label(sc),
                "source": "Yahoo (^TNX)",
                "freshness": "Live (1m)",
            }
        )
    if tip_chg is not None:
        sc = round(_clamp(tip_chg * 75.0), 1)
        raw_components.append(
            {
                "id": "tip",
                "name": "TIPS Real-Yield Proxy (TIP)",
                "category": "Real Yields",
                "value": f"${tip_price:.2f}" if tip_price is not None else "—",
                "delta": f"{tip_chg:+.2f}%",
                "score": sc,
                "weight": 0.15,
                "bias": _intraday_bias_label(sc),
                "source": "Yahoo (TIP)",
                "freshness": "Live (1m)",
            }
        )
    if vix_chg is not None or spx_chg is not None:
        sc = round(_clamp((vix_chg or 0.0) * 5.0 - (spx_chg or 0.0) * 30.0), 1)
        raw_components.append(
            {
                "id": "risk",
                "name": "Risk-Off Flow (VIX / SPX)",
                "category": "Safe Haven",
                "value": f"VIX {vix_price:.2f}" if vix_price is not None else "—",
                "delta": f"VIX {vix_chg or 0:+.2f}% | SPX {spx_chg or 0:+.2f}%",
                "score": sc,
                "weight": 0.15,
                "bias": _intraday_bias_label(sc),
                "source": "Yahoo (^VIX, ^GSPC)",
                "freshness": "Live (1m)",
            }
        )
    if gld_chg is not None or gdx_chg is not None:
        sc = round(_clamp((gld_chg or 0.0) * 35.0 + ((gdx_chg or 0.0) - (gld_chg or 0.0)) * 20.0), 1)
        raw_components.append(
            {
                "id": "etf",
                "name": "ETF & Miners (GLD / GDX)",
                "category": "Flows",
                "value": f"GLD ${gld_price or 0:.2f} | GDX ${gdx_price or 0:.2f}",
                "delta": f"GLD {gld_chg or 0:+.2f}% | GDX {gdx_chg or 0:+.2f}%",
                "score": sc,
                "weight": 0.10,
                "bias": _intraday_bias_label(sc),
                "source": "Yahoo (GLD, GDX)",
                "freshness": "Live (1m)",
            }
        )

    total_w = sum(c["weight"] for c in raw_components)
    components: list[dict[str, Any]] = []
    for c in raw_components:
        norm_w = (c["weight"] / total_w) if total_w > 0 else 0.0
        components.append(
            {
                "id": c["id"],
                "name": c["name"],
                "category": c["category"],
                "value": c["value"],
                "delta": c["delta"],
                "score": c["score"],
                "weightPct": round(norm_w * 100.0, 1),
                "contribution": round(c["score"] * norm_w, 1),
                "bias": c["bias"],
                "source": c["source"],
                "freshness": c["freshness"],
            }
        )

    pulse_score = (
        round(sum(c["score"] * c["weight"] for c in raw_components) / total_w, 1)
        if total_w > 0
        else 0.0
    )
    pulse_bias = _intraday_bias_label(pulse_score)
    bull_count = sum(1 for c in components if c["bias"] == "Bullish")
    bear_count = sum(1 for c in components if c["bias"] == "Bearish")
    neut_count = len(components) - bull_count - bear_count

    top_bull = max((c for c in components if c["score"] > 0), key=lambda x: x["contribution"], default=None)
    top_bear = min((c for c in components if c["score"] < 0), key=lambda x: x["contribution"], default=None)
    narrative_parts = [
        f"Intraday Gold Signal is {pulse_bias.upper()} ({pulse_score:+.1f}/100) across {len(components)} live 1m drivers."
    ]
    if top_bull:
        narrative_parts.append(f"Top tailwind: {top_bull['name'].split(' (')[0]} ({top_bull['score']:+.0f}).")
    if top_bear:
        narrative_parts.append(f"Top headwind: {top_bear['name'].split(' (')[0]} ({top_bear['score']:+.0f}).")

    spot_pct = safe_float(gold.get("spotChangePct"))
    if spot_pct is None:
        spot_pct = safe_float(gold.get("futuresChangePct"))

    # Divergence detector comparing Gold spot move vs intraday USD & 10Y Yield impulse
    headwind = (dxy_chg or 0.0) + (tnx_chg or 0.0) * 0.4
    if spot_pct is None or (dxy_chg is None and tnx_chg is None):
        divergence = {
            "status": "Awaiting Live Feed",
            "tone": "neut",
            "detail": "Waiting for live XAU, DXY, and US 10Y ticks.",
        }
    elif spot_pct >= 0.20 and headwind >= 0.25:
        divergence = {
            "status": "Bullish Absorption",
            "tone": "bull",
            "detail": "Gold rising despite firmer DXY / yields — active safe-haven or dip-buying bid.",
        }
    elif spot_pct <= -0.20 and headwind <= -0.25:
        divergence = {
            "status": "Bearish Divergence",
            "tone": "bear",
            "detail": "Gold falling despite softer DXY / yields — distribution or profit-taking pressure.",
        }
    elif spot_pct >= 0.20 and headwind <= -0.15:
        divergence = {
            "status": "Confirmed Rally",
            "tone": "bull",
            "detail": "Gold strength confirmed by softer USD and easing Treasury yields.",
        }
    elif spot_pct <= -0.20 and headwind >= 0.15:
        divergence = {
            "status": "Confirmed Selloff",
            "tone": "bear",
            "detail": "Gold weakness confirmed by firmer USD and rising Treasury yields.",
        }
    else:
        divergence = {
            "status": "Range / Mixed",
            "tone": "neut",
            "detail": "Gold and intraday macro drivers (DXY, 10Y) are balanced or pulling opposite ways.",
        }

    # Spot-adjusted Intraday Range & Classic Pivots (S1 / Pivot / R1)
    spot_price = safe_float(gold.get("spotPrice"))
    efp = safe_float(gold.get("efpBasis")) or 0.0
    fut_high = safe_float(gc_fut.get("dayHigh"))
    fut_low = safe_float(gc_fut.get("dayLow"))
    fut_prev = safe_float(gc_fut.get("prevClose"))

    series_vals = [safe_float(pt.get("v")) for pt in (gold.get("series") or [])]
    clean_vals = [v for v in series_vals if v is not None]
    if fut_high is None and clean_vals:
        fut_high = max(clean_vals[-24:])
    if fut_low is None and clean_vals:
        fut_low = min(clean_vals[-24:])

    day_high = round(fut_high - efp, 2) if fut_high is not None else None
    day_low = round(fut_low - efp, 2) if fut_low is not None else None
    if spot_price is not None:
        if day_high is not None and spot_price > day_high:
            day_high = round(spot_price, 2)
        if day_low is not None and spot_price < day_low:
            day_low = round(spot_price, 2)

    prev_close = round(fut_prev - efp, 2) if fut_prev is not None else None
    range_pct = None
    if spot_price is not None and day_high is not None and day_low is not None and day_high > day_low:
        range_pct = round(_clamp(((spot_price - day_low) / (day_high - day_low)) * 100.0, 0.0, 100.0), 1)

    pivot = r1 = s1 = None
    ref_close = prev_close if prev_close is not None else spot_price
    if day_high is not None and day_low is not None and ref_close is not None:
        pivot = round((day_high + day_low + ref_close) / 3.0, 2)
        r1 = round((2.0 * pivot) - day_low, 2)
        s1 = round((2.0 * pivot) - day_high, 2)

    return {
        "pulseScore": pulse_score,
        "pulseBias": pulse_bias,
        "signalBias": pulse_bias,
        "counts": {"bullish": bull_count, "neutral": neut_count, "bearish": bear_count},
        "narrative": " ".join(narrative_parts),
        "components": components,
        "divergence": divergence,
        "levels": {
            "dayHigh": day_high,
            "dayLow": day_low,
            "prevClose": prev_close,
            "rangePct": range_pct,
            "pivot": pivot,
            "r1": r1,
            "s1": s1,
        },
        "drivers": [
            {
                "id": "dxy",
                "label": "DXY Dollar",
                "value": f"{dxy_price:.2f}" if dxy_price is not None else "—",
                "changePct": dxy_chg,
                "goldEffect": "bear" if (dxy_chg or 0) > 0.1 else ("bull" if (dxy_chg or 0) < -0.1 else "neut"),
            },
            {
                "id": "us10y",
                "label": "US 10Y Yield",
                "value": f"{tnx_price:.2f}%" if tnx_price is not None else "—",
                "changePct": tnx_chg,
                "goldEffect": "bear" if (tnx_chg or 0) > 0.25 else ("bull" if (tnx_chg or 0) < -0.25 else "neut"),
            },
            {
                "id": "vix",
                "label": "CBOE VIX",
                "value": f"{vix_price:.2f}" if vix_price is not None else "—",
                "changePct": vix_chg,
                "goldEffect": "bull" if (vix_chg or 0) > 1.0 else ("bear" if (vix_chg or 0) < -1.0 else "neut"),
            },
            {
                "id": "gld",
                "label": "GLD / GDX",
                "value": f"${gld_price:.2f}" if gld_price is not None else "—",
                "changePct": gld_chg,
                "goldEffect": "bull" if (gld_chg or 0) > 0.15 else ("bear" if (gld_chg or 0) < -0.15 else "neut"),
            },
        ],
    }


MARKET_SYMBOLS: list[tuple[str, str, str]] = [
    ("GC=F", "COMEX Gold Futures", "15m"),
    ("SI=F", "Silver Futures", "15m"),
    ("DX-Y.NYB", "US Dollar Index (DXY)", "15m"),
    ("^TNX", "US 10Y Yield", "15m"),
    ("^IRX", "US 3M T-Bill Yield", "15m"),
    ("^VIX", "CBOE VIX", "15m"),
    ("^GSPC", "S&P 500", "15m"),
    ("CL=F", "WTI Crude Oil", "15m"),
    ("GLD", "SPDR Gold ETF (GLD)", "15m"),
    ("GDX", "Gold Miners ETF (GDX)", "15m"),
    ("TIP", "iShares TIPS Bond ETF", "15m"),
]


class DashboardDataManager:
    """Thread-safe cached aggregator for 1-minute live Gold fundamentals."""

    def __init__(self, ttl_seconds: int = 55) -> None:
        self.ttl_seconds = ttl_seconds
        self._lock = threading.Lock()
        self._cache: dict[str, Any] | None = None
        self._last_fetch_ts: float = 0.0
        self._treasury_cot_cache: dict[str, Any] = {}
        self._treasury_cot_ts: float = 0.0
        self._bls_cache: dict[str, Any] = {}
        self._bls_ts: float = 0.0
        self._calendar_cache: dict[str, Any] = {}
        self._calendar_ts: float = 0.0

    def get_dashboard_data(self, force_refresh: bool = False) -> dict[str, Any]:
        with self._lock:
            now = time.time()
            if (
                not force_refresh
                and self._cache is not None
                and (now - self._last_fetch_ts) < self.ttl_seconds
            ):
                cached = dict(self._cache)
                cached["cacheHit"] = True
                return cached

            data = self._collect_all(
                refresh_treasury_cot=not self._treasury_cot_cache or (now - self._treasury_cot_ts) > 900,
                refresh_bls=not self._bls_cache or (now - self._bls_ts) > 43200,
                refresh_calendar=not self._calendar_cache or (now - self._calendar_ts) > 7200,
            )
            self._cache = data
            self._last_fetch_ts = time.time()
            result = dict(data)
            result["cacheHit"] = False
            return result

    def _collect_all(
        self,
        refresh_treasury_cot: bool,
        refresh_bls: bool,
        refresh_calendar: bool = True,
    ) -> dict[str, Any]:
        started = time.time()
        errors: list[dict[str, str]] = []
        markets: dict[str, Any] = {}

        results_lock = threading.Lock()
        threads: list[threading.Thread] = []

        def fetch_symbol_task(sym: str, label: str, interval: str) -> None:
            try:
                q = fetch_yahoo_quote(sym, range_str="5d", interval=interval)
                q["label"] = label
                with results_lock:
                    markets[sym] = q
            except Exception as exc:  # noqa: BLE001
                with results_lock:
                    errors.append({"feed": f"Yahoo:{sym}", "error": str(exc)})

        for sym, label, interval in MARKET_SYMBOLS:
            t = threading.Thread(target=fetch_symbol_task, args=(sym, label, interval), daemon=True)
            t.start()
            threads.append(t)

        spot_metals: dict[str, Any] = {}
        news_data: dict[str, Any] = {}

        def fetch_spot_task() -> None:
            nonlocal spot_metals
            try:
                spot_metals = fetch_spot_metals()
            except Exception as exc:  # noqa: BLE001
                with results_lock:
                    errors.append({"feed": "SpotMetals", "error": str(exc)})

        def fetch_news_task() -> None:
            nonlocal news_data
            try:
                news_data = fetch_gold_news()
            except Exception as exc:  # noqa: BLE001
                with results_lock:
                    errors.append({"feed": "GoogleNewsRSS", "error": str(exc)})

        t_spot = threading.Thread(target=fetch_spot_task, daemon=True)
        t_news = threading.Thread(target=fetch_news_task, daemon=True)
        t_spot.start()
        t_news.start()
        threads.extend([t_spot, t_news])

        treasury_data: dict[str, Any] = dict(self._treasury_cot_cache.get("treasury") or {})
        cot_data: dict[str, Any] = dict(self._treasury_cot_cache.get("cot") or {})
        bls_data: dict[str, Any] = dict(self._bls_cache)
        calendar_data: dict[str, Any] = dict(self._calendar_cache)

        if refresh_treasury_cot:
            def fetch_treasury_task() -> None:
                nonlocal treasury_data
                try:
                    treasury_data = fetch_treasury_curves()
                except Exception as exc:  # noqa: BLE001
                    with results_lock:
                        errors.append({"feed": "USTreasury", "error": str(exc)})

            def fetch_cot_task() -> None:
                nonlocal cot_data
                try:
                    cot_data = fetch_cftc_gold_cot()
                except Exception as exc:  # noqa: BLE001
                    with results_lock:
                        errors.append({"feed": "CFTC_COT", "error": str(exc)})

            t_tr = threading.Thread(target=fetch_treasury_task, daemon=True)
            t_cot = threading.Thread(target=fetch_cot_task, daemon=True)
            t_tr.start()
            t_cot.start()
            threads.extend([t_tr, t_cot])

        if refresh_bls:
            def fetch_bls_task() -> None:
                nonlocal bls_data
                try:
                    bls_data = fetch_bls_cpi()
                except Exception as exc:  # noqa: BLE001
                    with results_lock:
                        errors.append({"feed": "BLS_CPI", "error": str(exc)})

            t_bls = threading.Thread(target=fetch_bls_task, daemon=True)
            t_bls.start()
            threads.append(t_bls)

        if refresh_calendar:
            def fetch_calendar_task() -> None:
                nonlocal calendar_data
                try:
                    calendar_data = fetch_economic_calendar()
                except Exception as exc:  # noqa: BLE001
                    with results_lock:
                        errors.append({"feed": "EconCalendar", "error": str(exc)})

            t_cal = threading.Thread(target=fetch_calendar_task, daemon=True)
            t_cal.start()
            threads.append(t_cal)

        for t in threads:
            t.join(timeout=10.0)

        if refresh_treasury_cot and (treasury_data or cot_data):
            self._treasury_cot_cache = {"treasury": treasury_data, "cot": cot_data}
            self._treasury_cot_ts = time.time()
        if refresh_bls and bls_data:
            self._bls_cache = bls_data
            self._bls_ts = time.time()
        if refresh_calendar and calendar_data:
            self._calendar_cache = calendar_data
            self._calendar_ts = time.time()

        macro_data: dict[str, Any] = {}
        macro_data.update(treasury_data)
        macro_data.update(bls_data)

        gc_fut = markets.get("GC=F") or {}
        si_fut = markets.get("SI=F") or {}

        spot_price = safe_float(spot_metals.get("xauPrice")) or safe_float(gc_fut.get("price"))
        futures_pct = safe_float(gc_fut.get("changePct"))
        if spot_metals.get("xauPrice") is not None:
            # Gold-API / Swissquote don't include previous close; avoid mixing Futures prevClose + EFP basis.
            if futures_pct is not None and (100.0 + futures_pct) != 0:
                implied_prev = spot_price / (1.0 + (futures_pct / 100.0))
                spot_chg = round(spot_price - implied_prev, 2)
                spot_pct = round(futures_pct, 2)
            else:
                spot_chg = None
                spot_pct = None
        else:
            spot_chg = safe_float(gc_fut.get("change"))
            spot_pct = futures_pct

        silver_price = safe_float(spot_metals.get("xagPrice")) or safe_float(si_fut.get("price"))
        gold_silver_ratio = (
            round(spot_price / silver_price, 2)
            if (spot_price is not None and silver_price not in (None, 0.0))
            else None
        )

        futures_price = safe_float(gc_fut.get("price"))
        efp_basis = (
            round(futures_price - spot_price, 2)
            if (futures_price is not None and spot_price is not None)
            else None
        )

        y10 = safe_float((macro_data.get("NOM10Y") or {}).get("value"))
        y2 = safe_float((macro_data.get("NOM2Y") or {}).get("value"))
        curve_2s10s = round(y10 - y2, 3) if (y10 is not None and y2 is not None) else None

        payload: dict[str, Any] = {
            "timestampUtc": dt.datetime.now(dt.timezone.utc).isoformat(),
            "fetchDurationMs": int((time.time() - started) * 1000),
            "refreshIntervalSeconds": 60,
            "goldHeadline": {
                "spotPrice": spot_price,
                "spotChange": spot_chg,
                "spotChangePct": spot_pct,
                "bid": safe_float(spot_metals.get("bid")),
                "ask": safe_float(spot_metals.get("ask")),
                "futuresPrice": futures_price,
                "futuresChangePct": safe_float(gc_fut.get("changePct")),
                "efpBasis": efp_basis,
                "silverPrice": silver_price,
                "goldSilverRatio": gold_silver_ratio,
                "spotSource": spot_metals.get("source") or gc_fut.get("source") or "Unavailable",
                "series": gc_fut.get("series") or [],
            },
            "derivedMacro": {
                "curve2s10s": curve_2s10s,
                "realYield10Y": safe_float((macro_data.get("REAL10Y") or {}).get("value")),
                "breakeven10Y": safe_float((macro_data.get("BREAKEVEN10Y") or {}).get("value")),
                "nom1m": safe_float((macro_data.get("NOM1M") or {}).get("value")),
                "cpiYoY": safe_float((macro_data.get("CPI_HEADLINE") or {}).get("yoyPct")),
                "coreCpiYoY": safe_float((macro_data.get("CPI_CORE") or {}).get("yoyPct")),
            },
            "markets": markets,
            "macro": macro_data,
            "cot": cot_data,
            "news": news_data,
            "calendar": calendar_data,
            "errors": errors,
        }
        payload["summary"] = compute_fundamental_summary(payload)
        payload["intraday"] = compute_intraday_snapshot(payload)
        return payload
