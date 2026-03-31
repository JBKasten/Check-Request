"""
Scraper for public law-enforcement Calls for Service around Walt Disney World.

Primary source: Orange County Sheriff's Office (OCSO), Florida.
  - Public records under Florida Statute §119.07(1)
  - OCSO crime/call viewer: https://www.ocso.com

The scraper tries two approaches in order:
  1. ArcGIS GeoJSON REST endpoint (machine-readable, preferred)
  2. HTML table from the OCSO public calls page (fallback)

Only calls whose location matches Disney-area keywords OR whose coordinates
fall inside the WDW bounding box are kept.
"""

import hashlib
import logging
from datetime import datetime, timezone
from typing import Optional

import requests
from bs4 import BeautifulSoup

import config

log = logging.getLogger(__name__)

# Shared requests session with a realistic browser UA to avoid blocks
_SESSION = requests.Session()
_SESSION.headers.update(
    {
        "User-Agent": (
            "Mozilla/5.0 (compatible; WDWCallsMonitor/1.0; "
            "+https://github.com/jbkasten/check-request)"
        ),
        "Accept": "application/json, text/html, */*",
    }
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _make_source_id(agency: str, call_type: str, location: str, dt: datetime) -> str:
    """Deterministic ID so we can upsert without duplicates."""
    raw = f"{agency}|{call_type}|{location}|{dt.isoformat()}"
    return hashlib.sha1(raw.encode()).hexdigest()


def _is_wdw_location(location: str, lat: Optional[float], lon: Optional[float]) -> bool:
    """Return True if this call is in/around Walt Disney World."""
    loc_lower = location.lower()
    if any(kw in loc_lower for kw in config.WDW_LOCATION_KEYWORDS):
        return True
    bb = config.WDW_BBOX
    if (
        lat is not None
        and lon is not None
        and bb["lat_min"] <= lat <= bb["lat_max"]
        and bb["lon_min"] <= lon <= bb["lon_max"]
    ):
        return True
    return False


def _parse_dt(raw: str) -> Optional[datetime]:
    """Try several common datetime formats; return UTC datetime or None."""
    formats = [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%SZ",
        "%Y-%m-%d %H:%M:%S",
        "%m/%d/%Y %I:%M %p",
        "%m/%d/%Y %H:%M",
        "%m/%d/%y %I:%M %p",
        "%m/%d/%y %H:%M",
    ]
    raw = raw.strip()
    for fmt in formats:
        try:
            naive = datetime.strptime(raw, fmt)
            # OCSO times are US/Eastern; store as UTC
            import pytz

            eastern = pytz.timezone("America/New_York")
            aware = eastern.localize(naive)
            return aware.astimezone(timezone.utc)
        except ValueError:
            continue
    # If numeric epoch (ms)
    try:
        ts = int(raw)
        if ts > 1e10:  # milliseconds
            ts //= 1000
        return datetime.fromtimestamp(ts, tz=timezone.utc)
    except (ValueError, OSError):
        pass
    log.debug("Could not parse datetime: %r", raw)
    return None


# ---------------------------------------------------------------------------
# Source 1: OCSO ArcGIS GeoJSON
# ---------------------------------------------------------------------------


def _scrape_ocso_geojson() -> list[dict]:
    """
    Fetch calls from OCSO's ArcGIS REST endpoint.

    The endpoint returns GeoJSON FeatureCollection. Field names may vary
    between OCSO system upgrades; we try common variants.
    """
    url = config.OCSO_GEOJSON_URL
    try:
        resp = _SESSION.get(url, timeout=20)
        resp.raise_for_status()
    except requests.RequestException as exc:
        log.warning("OCSO GeoJSON fetch failed: %s", exc)
        return []

    try:
        data = resp.json()
    except ValueError:
        log.warning("OCSO GeoJSON response is not valid JSON")
        return []

    features = data.get("features", [])
    results = []

    for feat in features:
        props = feat.get("properties") or {}
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates") or []

        lat = lon = None
        if len(coords) == 2:
            lon, lat = coords[0], coords[1]

        # Field name variants across OCSO system versions
        def _get(*keys):
            for k in keys:
                v = props.get(k) or props.get(k.upper()) or props.get(k.lower())
                if v:
                    return str(v).strip()
            return ""

        dt_raw = _get("CALL_DATETIME", "datetime", "call_date", "date_time", "callDateTime")
        call_type = _get("CALL_TYPE", "call_type", "callType", "type", "incident_type")
        location = _get("LOCATION", "address", "call_location", "address1", "location_desc")
        status = _get("STATUS", "call_status", "status")
        incident_no = _get("INCIDENT_NUMBER", "case_number", "incidentNumber")

        if not call_type and not location:
            continue

        dt = _parse_dt(dt_raw) if dt_raw else datetime.now(timezone.utc)

        if not _is_wdw_location(location, lat, lon):
            continue

        source_id = _make_source_id("OCSO", call_type, location, dt)

        results.append(
            {
                "source_id": source_id,
                "call_datetime": dt,
                "call_type": call_type.upper(),
                "location": location,
                "latitude": lat,
                "longitude": lon,
                "agency": "OCSO",
                "status": status or None,
                "incident_number": incident_no or None,
            }
        )

    log.info("OCSO GeoJSON: fetched %d features, %d in WDW area", len(features), len(results))
    return results


# ---------------------------------------------------------------------------
# Source 2: OCSO HTML table (fallback)
# ---------------------------------------------------------------------------


def _scrape_ocso_html() -> list[dict]:
    """
    Parse the OCSO public calls-for-service HTML page.
    Table columns: Date/Time | Incident Type | Location | Status
    """
    url = config.OCSO_CALLS_URL
    try:
        resp = _SESSION.get(url, timeout=20)
        resp.raise_for_status()
    except requests.RequestException as exc:
        log.warning("OCSO HTML fetch failed: %s", exc)
        return []

    soup = BeautifulSoup(resp.text, "lxml")
    results = []

    for table in soup.find_all("table"):
        headers = [th.get_text(strip=True).lower() for th in table.find_all("th")]
        if not any("date" in h or "time" in h or "incident" in h for h in headers):
            continue

        # Map header names to column indices
        idx = {}
        for i, h in enumerate(headers):
            if "date" in h or "time" in h:
                idx.setdefault("datetime", i)
            elif "incident" in h or "type" in h or "call" in h:
                idx.setdefault("call_type", i)
            elif "location" in h or "address" in h:
                idx.setdefault("location", i)
            elif "status" in h:
                idx.setdefault("status", i)

        for row in table.find_all("tr")[1:]:
            cells = [td.get_text(strip=True) for td in row.find_all("td")]
            if len(cells) < 2:
                continue

            dt_raw = cells[idx.get("datetime", 0)] if "datetime" in idx else ""
            call_type = cells[idx.get("call_type", 1)] if "call_type" in idx else ""
            location = cells[idx.get("location", 2)] if len(cells) > idx.get("location", 2) else ""
            status = cells[idx.get("status", 3)] if "status" in idx and len(cells) > idx["status"] else ""

            if not call_type:
                continue

            dt = _parse_dt(dt_raw) if dt_raw else datetime.now(timezone.utc)

            if not _is_wdw_location(location, None, None):
                continue

            source_id = _make_source_id("OCSO", call_type, location, dt)
            results.append(
                {
                    "source_id": source_id,
                    "call_datetime": dt,
                    "call_type": call_type.upper(),
                    "location": location,
                    "latitude": None,
                    "longitude": None,
                    "agency": "OCSO",
                    "status": status or None,
                    "incident_number": None,
                }
            )

    log.info("OCSO HTML: found %d WDW-area calls", len(results))
    return results


# ---------------------------------------------------------------------------
# Source 3: Florida Highway Patrol CAD (supplemental)
# ---------------------------------------------------------------------------


def _scrape_fhp() -> list[dict]:
    """
    Florida Highway Patrol publishes active incidents via a GeoJSON endpoint.
    This catches crashes and traffic incidents on I-4 and SR-535 near WDW.
    """
    url = (
        "https://fl511.com/api/v2/get/event"
        "?format=geojson&status=active&county=Orange,Osceola"
    )
    try:
        resp = _SESSION.get(url, timeout=15)
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        log.debug("FHP feed skipped: %s", exc)
        return []

    results = []
    for feat in data.get("features", []):
        props = feat.get("properties") or {}
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates") or []
        lat = lon = None
        if len(coords) == 2:
            lon, lat = float(coords[0]), float(coords[1])

        if not _is_wdw_location(props.get("location", ""), lat, lon):
            continue

        dt_raw = props.get("startDate") or props.get("start") or ""
        dt = _parse_dt(dt_raw) if dt_raw else datetime.now(timezone.utc)
        call_type = (props.get("eventType") or props.get("type") or "TRAFFIC INCIDENT").upper()
        location = props.get("location") or props.get("description") or "I-4 / WDW area"

        source_id = _make_source_id("FHP", call_type, location, dt)
        results.append(
            {
                "source_id": source_id,
                "call_datetime": dt,
                "call_type": call_type,
                "location": location,
                "latitude": lat,
                "longitude": lon,
                "agency": "FHP",
                "status": props.get("status"),
                "incident_number": str(props.get("id") or ""),
            }
        )

    log.info("FHP: %d WDW-area events", len(results))
    return results


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def fetch_all_calls() -> tuple[list[dict], str | None]:
    """
    Run all scrapers and return (calls_list, error_message_or_None).
    Tries GeoJSON first; falls back to HTML; supplements with FHP data.
    """
    error = None
    calls = _scrape_ocso_geojson()

    if not calls:
        log.info("GeoJSON returned no WDW calls; trying HTML fallback")
        calls = _scrape_ocso_html()
        if not calls:
            error = (
                "No data returned from OCSO GeoJSON or HTML sources. "
                "The upstream URL may have changed — check config.OCSO_GEOJSON_URL "
                "and config.OCSO_CALLS_URL."
            )

    # Merge FHP traffic incidents
    fhp = _scrape_fhp()
    seen = {c["source_id"] for c in calls}
    for c in fhp:
        if c["source_id"] not in seen:
            calls.append(c)

    return calls, error
