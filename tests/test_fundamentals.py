"""Unit and HTTP handler tests for the Gold Fundamental Dashboard."""

from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import fundamentals
import server


class TestParsersAndSentiment(unittest.TestCase):
    def test_parse_treasury_csv_reverses_to_oldest_first_and_skips_invalid(self) -> None:
        sample = 'Date,"5 YR","10 YR"\n12/11/2026,2.64,2.79\n12/10/2026,N/A,2.80\n'
        rows = fundamentals.parse_treasury_csv(sample)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["date"], "12/10/2026")
        self.assertNotIn("5 YR", rows[0])
        self.assertEqual(rows[1]["10 YR"], 2.79)

    def test_parse_bls_series_computes_mom_and_yoy(self) -> None:
        months = []
        for idx in range(13):
            year = 2025 + (idx // 12)
            month_num = (idx % 12) + 1
            val = 300.0 + idx * 1.0
            months.append({"year": str(year), "period": f"M{month_num:02d}", "value": str(val)})
        payload = {"Results": {"series": [{"data": list(reversed(months))}]}}
        parsed = fundamentals.parse_bls_series(payload)
        self.assertEqual(parsed["date"], "2026-01")
        self.assertEqual(parsed["value"], 312.0)
        self.assertEqual(parsed["yoyPct"], 4.0)

    def test_parse_bls_html_table_handles_missing_month_and_exact_yoy(self) -> None:
        html = """
        <TABLE id="table0" class="regular-data">
        <TR><TH scope="row">2025</TH>
          <TD>310.0</TD><TD>311.0</TD><TD>312.0</TD><TD>313.0</TD><TD>314.0</TD><TD>315.0</TD>
          <TD>316.0</TD><TD>317.0</TD><TD>318.0</TD><TD>-(X)</TD><TD>320.0</TD><TD>321.0</TD>
        </TR>
        <TR><TH scope="row">2026</TH>
          <TD>322.0</TD><TD>323.0</TD><TD>324.0</TD><TD>325.0</TD><TD>326.0</TD><TD>327.0</TD>
          <TD>328.0</TD><TD>329.0</TD><TD>330.0</TD><TD>331.0</TD><TD>332.8</TD><TD>&nbsp;</TD>
        </TR>
        </TABLE>
        """
        parsed = fundamentals.parse_bls_html_table(html)
        self.assertEqual(parsed["date"], "2026-11")
        self.assertEqual(parsed["value"], 332.8)
        # Exact calendar YoY compares 2026-11 (332.8) vs 2025-11 (320.0) = +4.00%
        self.assertEqual(parsed["yoyPct"], 4.0)

    def test_fetch_yahoo_quote_prefers_previous_close_over_chart_previous_close(self) -> None:
        mock_resp = {
            "chart": {
                "result": [
                    {
                        "meta": {
                            "symbol": "GC=F",
                            "regularMarketPrice": 3723.3,
                            "previousClose": 3743.7,
                            "chartPreviousClose": 3801.8,
                        },
                        "timestamp": [1797000000],
                        "indicators": {"quote": [{"close": [3723.3]}]},
                    }
                ]
            }
        }
        with patch.object(fundamentals, "_http_get_json", return_value=mock_resp):
            q = fundamentals.fetch_yahoo_quote("GC=F", range_str="5d", interval="15m")
        self.assertEqual(q["prevClose"], 3743.7)
        self.assertAlmostEqual(q["change"], -20.4, places=2)

    def test_parse_economic_calendar_filters_usd_and_classifies_catalysts(self) -> None:
        import datetime as dt

        raw = [
            {
                "title": "Core CPI m/m",
                "country": "USD",
                "date": "2026-12-15T08:30:00-05:00",
                "impact": "High",
                "forecast": "0.3%",
                "previous": "0.2%",
            },
            {
                "title": "ECB Press Conference",
                "country": "EUR",
                "date": "2026-12-15T09:00:00-05:00",
                "impact": "High",
            },
            {
                "title": "FOMC Statement",
                "country": "USD",
                "date": "2026-12-16T14:00:00-05:00",
                "impact": "High",
                "forecast": "",
                "previous": "",
            },
        ]
        now = dt.datetime(2026, 12, 13, 12, 0, tzinfo=dt.timezone.utc)
        cal = fundamentals.parse_economic_calendar(raw, now_utc=now)
        self.assertEqual(len(cal["events"]), 2)
        self.assertEqual(cal["upcomingCount"], 2)
        self.assertEqual(cal["highImpactCount"], 2)
        self.assertEqual(cal["nextEvent"]["title"], "Core CPI m/m")
        self.assertEqual(cal["nextEvent"]["category"], "Inflation")
        self.assertEqual(cal["events"][1]["category"], "Fed / Rates")

    def test_parse_official_us_gov_calendar_parsers(self) -> None:
        import datetime as dt

        now = dt.datetime(2026, 12, 13, 12, 0, tzinfo=dt.timezone.utc)
        fomc_html = """
        2027 FOMC Meetings
        <div class="row fomc-meeting">
          <div class="fomc-meeting__month"><strong>January</strong></div>
          <div class="fomc-meeting__date">26-27</div>
        </div>
        <div class="row fomc-meeting">
          <div class="fomc-meeting__month"><strong>March</strong></div>
          <div class="fomc-meeting__date">16-17*</div>
        </div>
        """
        fomc = fundamentals.parse_fomc_calendar_html(fomc_html, now_utc=now)
        self.assertEqual(len(fomc), 2)
        self.assertEqual(fomc[0]["title"], "FOMC Rate Decision & Statement")
        self.assertEqual(fomc[1]["title"], "FOMC Rate Decision & SEP Dot Plot")

        bea_html = """
        <tr class="scheduled-releases-type-press">
          <td class="scheduled-date"><div class="release-date">December 23</div><small class="text-muted">8:30 AM</small></td>
          <td class="release-title">Personal Income and Outlays, November 2026</td>
        </tr>
        """
        bea = fundamentals.parse_bea_schedule_html(bea_html, now_utc=now)
        self.assertEqual(len(bea), 1)
        self.assertEqual(bea[0]["title"], "US Core PCE & Personal Income (BEA)")
        self.assertEqual(bea[0]["impact"], "High")

        census_html = """
        <tr>
          <td><a href="/retail">Advance Monthly Sales for Retail and Food Services</a></td>
          <td sorttable_customkey="202701150830">January 15, 2027</td>
        </tr>
        """
        census = fundamentals.parse_census_calendar_html(census_html)
        self.assertEqual(len(census), 1)
        self.assertEqual(census[0]["title"], "US Advance Retail Sales (Census)")
        self.assertEqual(census[0]["impact"], "High")

    def test_headline_sentiment_scoring(self) -> None:
        score_bull, label_bull = fundamentals.score_headline_sentiment(
            "Gold rallies to record high on Fed rate cut bets and safe-haven demand"
        )
        self.assertGreater(score_bull, 0)
        self.assertEqual(label_bull, "Bullish")

        score_bear, label_bear = fundamentals.score_headline_sentiment(
            "Gold slumps as hawkish Fed lifts yields and strong dollar surges"
        )
        self.assertLess(score_bear, 0)
        self.assertEqual(label_bear, "Bearish")

    def test_parse_news_rss(self) -> None:
        rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Gold rises on central bank buying and rate cut expectations - Reuters</title>
            <link>https://example.com/1</link>
            <pubDate>Sun, 13 Dec 2026 02:00:00 GMT</pubDate>
            <source url="https://reuters.com">Reuters</source>
          </item>
        </channel></rss>"""
        items = fundamentals.parse_news_rss(rss, limit=5)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["publisher"], "Reuters")
        self.assertEqual(items[0]["sentiment"], "Bullish")


class TestFundamentalScoring(unittest.TestCase):
    def test_bullish_macro_regime_produces_positive_composite_score(self) -> None:
        payload = {
            "markets": {
                "DX-Y.NYB": {"price": 98.5, "changePct": -0.75},
                "^TNX": {"price": 3.85, "changePct": -1.4},
                "^VIX": {"price": 24.5, "changePct": 8.0},
                "^GSPC": {"price": 5700.0, "changePct": -1.1},
                "GLD": {"price": 255.0, "changePct": 1.2},
                "GDX": {"price": 43.0, "changePct": 2.4},
                "TIP": {"price": 109.0, "changePct": 0.6},
            },
            "macro": {
                "REAL10Y": {"value": 1.10, "delta": -0.06, "date": "12/11/2026"},
                "BREAKEVEN10Y": {"value": 2.55, "delta": 0.04, "date": "12/11/2026"},
                "CPI_HEADLINE": {"yoyPct": 3.1, "momPct": 0.3, "date": "2026-11"},
                "NOM10Y": {"value": 3.85},
                "NOM2Y": {"value": 3.95},
            },
            "cot": {
                "latest": {"netSpeculative": 185000, "date": "2026-12-08"},
                "wowNetSpecChange": 14000,
            },
            "news": {
                "averageSentiment": 0.9,
                "items": [{"title": "Fed rate cut lifts gold"}],
            },
        }
        summary = fundamentals.compute_fundamental_summary(payload)
        self.assertGreater(summary["compositeScore"], 20)
        self.assertIn("Bullish", summary["compositeBias"])
        self.assertEqual(summary["coverageCount"], 8)
        self.assertIn("Composite Gold Fundamental Score", summary["narrative"])
        total_contrib = sum(s["contribution"] for s in summary["signals"])
        self.assertAlmostEqual(total_contrib, summary["compositeScore"], delta=1.0)

    def test_bearish_macro_regime_produces_negative_composite_score(self) -> None:
        payload = {
            "markets": {
                "DX-Y.NYB": {"price": 107.0, "changePct": 0.85},
                "^TNX": {"price": 4.75, "changePct": 1.8},
                "^VIX": {"price": 12.2, "changePct": -6.0},
                "^GSPC": {"price": 6200.0, "changePct": 1.2},
                "GLD": {"price": 230.0, "changePct": -1.1},
                "GDX": {"price": 36.0, "changePct": -2.2},
                "TIP": {"price": 103.0, "changePct": -0.5},
            },
            "macro": {
                "REAL10Y": {"value": 2.75, "delta": 0.07, "date": "12/11/2026"},
                "BREAKEVEN10Y": {"value": 1.90, "delta": -0.03, "date": "12/11/2026"},
                "CPI_HEADLINE": {"yoyPct": 1.8, "momPct": 0.1, "date": "2026-11"},
                "NOM10Y": {"value": 4.75},
                "NOM2Y": {"value": 4.10},
            },
            "cot": {
                "latest": {"netSpeculative": 310000, "date": "2026-12-08"},
                "wowNetSpecChange": -28000,
            },
            "news": {
                "averageSentiment": -0.9,
                "items": [{"title": "Hawkish Fed crushes gold"}],
            },
        }
        summary = fundamentals.compute_fundamental_summary(payload)
        self.assertLess(summary["compositeScore"], -20)
        self.assertIn("Bearish", summary["compositeBias"])

    def test_empty_payload_handles_gracefully(self) -> None:
        summary = fundamentals.compute_fundamental_summary({})
        self.assertEqual(summary["compositeScore"], 0.0)
        self.assertEqual(summary["coverageCount"], 0)

    def test_intraday_pulse_divergence_and_pivots(self) -> None:
        payload = {
            "goldHeadline": {
                "spotPrice": 3750.0,
                "spotChangePct": 0.85,
                "efpBasis": 10.0,
                "series": [],
            },
            "markets": {
                "GC=F": {"dayHigh": 3770.0, "dayLow": 3730.0, "prevClose": 3740.0},
                "DX-Y.NYB": {"price": 105.2, "changePct": 0.45},
                "^TNX": {"price": 4.55, "changePct": 0.50},
                "TIP": {"price": 105.0, "changePct": -0.20},
                "^VIX": {"price": 20.0, "changePct": 2.0},
                "^GSPC": {"price": 6000.0, "changePct": -0.4},
                "GLD": {"price": 340.0, "changePct": 0.8},
                "GDX": {"price": 78.0, "changePct": 1.2},
            },
        }
        intra = fundamentals.compute_intraday_snapshot(payload)
        self.assertEqual(intra["divergence"]["status"], "Bullish Absorption")
        self.assertEqual(intra["divergence"]["tone"], "bull")
        # Spot-adjusted dayHigh = 3760, dayLow = 3720, prevClose = 3730 -> rangePct = (3750-3720)/40 = 75.0
        self.assertEqual(intra["levels"]["dayHigh"], 3760.0)
        self.assertEqual(intra["levels"]["dayLow"], 3720.0)
        self.assertEqual(intra["levels"]["rangePct"], 75.0)
        self.assertEqual(intra["levels"]["pivot"], 3736.67)
        self.assertEqual(len(intra["drivers"]), 4)
        self.assertIn(intra["signalBias"], {"Bullish", "Neutral", "Bearish"})
        self.assertEqual(len(intra["components"]), 5)
        total_contrib = sum(c["contribution"] for c in intra["components"])
        self.assertAlmostEqual(total_contrib, intra["pulseScore"], delta=1.0)


class TestLocalHttpServer(unittest.TestCase):
    def test_routes_and_security(self) -> None:
        httpd = server.create_server(host="127.0.0.1", port=0)
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()

        sample_payload = {
            "timestampUtc": "2026-12-13T03:00:00+00:00",
            "fetchDurationMs": 12,
            "refreshIntervalSeconds": 60,
            "goldHeadline": {"spotPrice": 3731.42},
            "summary": {"compositeScore": 15.0, "compositeBias": "Bullish", "signals": []},
        }

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                health = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(health["status"], "ok")

            head_req = urllib.request.Request(f"http://127.0.0.1:{port}/api/health", method="HEAD")
            with opener.open(head_req, timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.read(), b"")

            with opener.open(f"http://127.0.0.1:{port}/", timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                html = resp.read().decode("utf-8")
                self.assertIn("GOLD FUNDAMENTAL TERMINAL", html)

            with patch.object(
                server.GoldDashboardHandler.data_manager,
                "get_dashboard_data",
                return_value=sample_payload,
            ):
                with opener.open(f"http://127.0.0.1:{port}/api/dashboard?force=1", timeout=3) as resp:
                    self.assertEqual(resp.status, 200)
                    body = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(body["goldHeadline"]["spotPrice"], 3731.42)

            with opener.open(f"http://127.0.0.1:{port}/static/manifest.webmanifest", timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("application/manifest+json", resp.headers.get("Content-Type", ""))
                manifest = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(manifest["display"], "standalone")

            with opener.open(f"http://127.0.0.1:{port}/static/icon.svg", timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("image/svg+xml", resp.headers.get("Content-Type", ""))

            with self.assertRaises(urllib.error.HTTPError) as ctx:
                opener.open(f"http://127.0.0.1:{port}/static/../server.py", timeout=3)
            self.assertIn(ctx.exception.code, (403, 404))
            ctx.exception.close()
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=2)

    def test_resolve_bind_config_local_and_cloud_defaults(self) -> None:
        self.assertEqual(server.resolve_bind_config({}), ("127.0.0.1", 8787))
        self.assertEqual(server.resolve_bind_config({"PORT": "10000"}), ("0.0.0.0", 10000))
        self.assertEqual(
            server.resolve_bind_config({"PORT": "10000", "GOLD_DASH_HOST": "127.0.0.1"}),
            ("127.0.0.1", 10000),
        )
        self.assertEqual(server.resolve_bind_config({"GOLD_DASH_PORT": "9001"}), ("127.0.0.1", 9001))


if __name__ == "__main__":
    unittest.main()
