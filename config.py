"""
Configuration for the WDW Police Calls tracker.

Data sourced from the Orange County Sheriff's Office (OCSO) public
Calls for Service feed — a legally public record under Florida Statute 119.
https://www.ocso.com
"""

import os
from datetime import timezone

# --- Database ---
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATABASE_URI = os.getenv("DATABASE_URI", f"sqlite:///{os.path.join(BASE_DIR, 'calls.db')}")

# --- Scrape interval (seconds) ---
SCRAPE_INTERVAL = int(os.getenv("SCRAPE_INTERVAL", "60"))

# --- OCSO public data sources ---
# Orange County Sheriff's Office Calls for Service
# This is a public record feed (Florida Statute §119.07)
OCSO_CALLS_URL = "https://www.ocso.com/Services/Calls-for-Service"

# ArcGIS / GeoJSON feed used by OCSO's public crime viewer
# (same data, machine-readable format)
OCSO_GEOJSON_URL = (
    "https://gis.ocso.com/arcgis/rest/services/public/OCSO_CFS/MapServer/0/query"
    "?where=1%3D1&outFields=*&f=geojson&resultRecordCount=500"
    "&orderByFields=CALL_DATETIME+DESC"
)

# Reedy Creek / Central Florida Tourism Oversight District fire/EMS CAD
CFTOD_FEED_URL = os.getenv("CFTOD_FEED_URL", "")

# --- Disney World bounding box (lat/lon) ---
# Covers all WDW theme parks, resorts, Disney Springs, and surrounding roads
WDW_BBOX = {
    "lat_min": 28.31,
    "lat_max": 28.46,
    "lon_min": -81.65,
    "lon_max": -81.48,
}

# --- Keyword filter for location/address fields ---
# Incidents whose location contains ANY of these strings are included
WDW_LOCATION_KEYWORDS = [
    # Major landmarks
    "disney",
    "epcot",
    "magic kingdom",
    "animal kingdom",
    "hollywood studios",
    "disney springs",
    # Roads on or around WDW property
    "buena vista",
    "western way",
    "world drive",
    "world dr",
    "vista blvd",
    "bonnet creek",
    "reedy creek",
    "seven seas",
    "osceola pkwy",
    "flamingo crossing",
    "celebration blvd",
    # Resorts / hotels
    "shades of green",
    "yacht club",
    "beach club",
    "boardwalk",
    "wilderness lodge",
    "polynesian",
    "grand floridian",
    "contemporary resort",
    "all-star",
    "pop century",
    "art of animation",
    "port orleans",
    "old key west",
    "saratoga springs",
    "bay lake",
    # Area zip codes (if location includes zip)
    "32830",
    "32836",
]

# Timezone for display
DISPLAY_TZ = "America/New_York"

# Max records to keep in DB per run (rolling window)
MAX_DB_RECORDS = 10000
