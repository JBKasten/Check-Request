"""SQLAlchemy models for storing police/fire calls."""

from datetime import datetime, timezone
from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()


class Call(db.Model):
    __tablename__ = "calls"

    id = db.Column(db.Integer, primary_key=True)

    # Unique identifier from the source system (prevents duplicates)
    source_id = db.Column(db.String(128), unique=True, nullable=False)

    # When the call was dispatched (stored as UTC)
    call_datetime = db.Column(db.DateTime(timezone=True), nullable=False, index=True)

    # Type of call (FIRE, VEHICLE CRASH, BATTERY, etc.)
    call_type = db.Column(db.String(128), nullable=False)

    # Human-readable location / address
    location = db.Column(db.String(512), nullable=False)

    # Geographic coordinates (if available)
    latitude = db.Column(db.Float, nullable=True)
    longitude = db.Column(db.Float, nullable=True)

    # Which agency reported this (OCSO, CFTOD, etc.)
    agency = db.Column(db.String(64), default="OCSO")

    # Raw status from CAD (e.g. DISPATCHED, ON SCENE, CLOSED)
    status = db.Column(db.String(64), nullable=True)

    # Case/incident number if provided
    incident_number = db.Column(db.String(64), nullable=True)

    # When we first scraped this record
    first_seen = db.Column(
        db.DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
    )

    # Last time we refreshed this record (status can change)
    last_updated = db.Column(
        db.DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "source_id": self.source_id,
            "call_datetime": (
                self.call_datetime.isoformat() if self.call_datetime else None
            ),
            "call_type": self.call_type,
            "location": self.location,
            "latitude": self.latitude,
            "longitude": self.longitude,
            "agency": self.agency,
            "status": self.status,
            "incident_number": self.incident_number,
            "first_seen": (
                self.first_seen.isoformat() if self.first_seen else None
            ),
            "last_updated": (
                self.last_updated.isoformat() if self.last_updated else None
            ),
        }


class ScrapeLog(db.Model):
    """Keeps track of each scrape run for diagnostics."""

    __tablename__ = "scrape_log"

    id = db.Column(db.Integer, primary_key=True)
    ran_at = db.Column(
        db.DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
    )
    source = db.Column(db.String(128))
    records_fetched = db.Column(db.Integer, default=0)
    records_new = db.Column(db.Integer, default=0)
    success = db.Column(db.Boolean, default=True)
    error_message = db.Column(db.Text, nullable=True)
