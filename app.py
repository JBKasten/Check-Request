"""
Flask application — serves the REST API and the frontend.

Endpoints
---------
GET /               → frontend SPA
GET /api/calls      → paginated list of calls (JSON)
GET /api/calls/today→ today's calls only
GET /api/stats      → aggregate counts
GET /api/status     → scraper health / last-run info
POST /api/scrape    → trigger a manual scrape (admin use)
"""

import logging
from datetime import datetime, timezone, timedelta

import pytz
from flask import Flask, jsonify, request, render_template, send_from_directory
from flask_cors import CORS
from sqlalchemy import func, desc

import config
from models import db, Call, ScrapeLog
from scraper import fetch_all_calls

# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger(__name__)


def create_app():
    app = Flask(__name__, static_folder="static", template_folder="templates")
    app.config["SQLALCHEMY_DATABASE_URI"] = config.DATABASE_URI
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    app.config["JSON_SORT_KEYS"] = False

    db.init_app(app)
    CORS(app)

    with app.app_context():
        db.create_all()

    # Register routes
    _register_routes(app)
    return app


# ---------------------------------------------------------------------------
# Scrape helper (runs inside app context)
# ---------------------------------------------------------------------------


def run_scrape(app):
    """Fetch calls and upsert into the database."""
    with app.app_context():
        calls, error = fetch_all_calls()
        new_count = 0

        for c in calls:
            existing = Call.query.filter_by(source_id=c["source_id"]).first()
            if existing:
                # Update mutable fields
                existing.status = c.get("status")
                existing.last_updated = datetime.now(timezone.utc)
            else:
                row = Call(**c)
                db.session.add(row)
                new_count += 1

        # Prune old records beyond the rolling window
        total = Call.query.count()
        if total > config.MAX_DB_RECORDS:
            to_delete = total - config.MAX_DB_RECORDS
            oldest_ids = (
                db.session.query(Call.id)
                .order_by(Call.call_datetime.asc())
                .limit(to_delete)
                .all()
            )
            Call.query.filter(Call.id.in_([r[0] for r in oldest_ids])).delete(
                synchronize_session=False
            )

        db.session.commit()

        log_entry = ScrapeLog(
            source="OCSO+FHP",
            records_fetched=len(calls),
            records_new=new_count,
            success=error is None,
            error_message=error,
        )
        db.session.add(log_entry)
        db.session.commit()

        log.info("Scrape done: %d fetched, %d new", len(calls), new_count)
        return len(calls), new_count, error


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


def _register_routes(app):

    @app.route("/")
    def index():
        return render_template("index.html")

    @app.route("/static/<path:filename>")
    def static_files(filename):
        return send_from_directory("static", filename)

    # ------------------------------------------------------------------
    # GET /api/calls
    # Query params:
    #   page      (int, default 1)
    #   per_page  (int, default 50, max 200)
    #   date      (YYYY-MM-DD, filter by ET date)
    #   call_type (string, partial match)
    #   agency    (OCSO | FHP | CFTOD)
    # ------------------------------------------------------------------
    @app.route("/api/calls")
    def api_calls():
        page = max(1, request.args.get("page", 1, type=int))
        per_page = min(200, max(1, request.args.get("per_page", 50, type=int)))
        date_str = request.args.get("date", "")
        call_type_filter = request.args.get("call_type", "").strip().upper()
        agency_filter = request.args.get("agency", "").strip().upper()

        eastern = pytz.timezone(config.DISPLAY_TZ)
        q = Call.query.order_by(desc(Call.call_datetime))

        if date_str:
            try:
                day = datetime.strptime(date_str, "%Y-%m-%d")
                day_et = eastern.localize(day)
                day_start = day_et.astimezone(timezone.utc)
                day_end = day_start + timedelta(days=1)
                q = q.filter(
                    Call.call_datetime >= day_start,
                    Call.call_datetime < day_end,
                )
            except ValueError:
                return jsonify({"error": "Invalid date format; use YYYY-MM-DD"}), 400

        if call_type_filter:
            q = q.filter(Call.call_type.ilike(f"%{call_type_filter}%"))

        if agency_filter:
            q = q.filter(Call.agency == agency_filter)

        pagination = q.paginate(page=page, per_page=per_page, error_out=False)

        return jsonify(
            {
                "total": pagination.total,
                "page": pagination.page,
                "per_page": per_page,
                "pages": pagination.pages,
                "calls": [c.to_dict() for c in pagination.items],
            }
        )

    # ------------------------------------------------------------------
    # GET /api/calls/today
    # ------------------------------------------------------------------
    @app.route("/api/calls/today")
    def api_calls_today():
        eastern = pytz.timezone(config.DISPLAY_TZ)
        now_et = datetime.now(eastern)
        today_start = eastern.localize(
            datetime(now_et.year, now_et.month, now_et.day)
        ).astimezone(timezone.utc)
        today_end = today_start + timedelta(days=1)

        calls = (
            Call.query.filter(
                Call.call_datetime >= today_start,
                Call.call_datetime < today_end,
            )
            .order_by(desc(Call.call_datetime))
            .all()
        )
        return jsonify({"date": now_et.strftime("%Y-%m-%d"), "calls": [c.to_dict() for c in calls]})

    # ------------------------------------------------------------------
    # GET /api/stats
    # ------------------------------------------------------------------
    @app.route("/api/stats")
    def api_stats():
        eastern = pytz.timezone(config.DISPLAY_TZ)
        now_et = datetime.now(eastern)
        today_start = eastern.localize(
            datetime(now_et.year, now_et.month, now_et.day)
        ).astimezone(timezone.utc)
        week_start = today_start - timedelta(days=7)

        total_all = Call.query.count()
        total_today = Call.query.filter(Call.call_datetime >= today_start).count()
        total_week = Call.query.filter(Call.call_datetime >= week_start).count()

        # Top call types this week
        top_types = (
            db.session.query(Call.call_type, func.count(Call.id).label("cnt"))
            .filter(Call.call_datetime >= week_start)
            .group_by(Call.call_type)
            .order_by(desc("cnt"))
            .limit(10)
            .all()
        )

        # Calls by day (last 7 days)
        daily = []
        for i in range(7):
            day_start = today_start - timedelta(days=i)
            day_end = day_start + timedelta(days=1)
            cnt = Call.query.filter(
                Call.call_datetime >= day_start,
                Call.call_datetime < day_end,
            ).count()
            daily.append(
                {
                    "date": (now_et - timedelta(days=i)).strftime("%Y-%m-%d"),
                    "count": cnt,
                }
            )

        return jsonify(
            {
                "total_all_time": total_all,
                "total_today": total_today,
                "total_last_7_days": total_week,
                "top_call_types_7d": [
                    {"type": t, "count": c} for t, c in top_types
                ],
                "daily_counts": list(reversed(daily)),
            }
        )

    # ------------------------------------------------------------------
    # GET /api/status
    # ------------------------------------------------------------------
    @app.route("/api/status")
    def api_status():
        last_run = ScrapeLog.query.order_by(desc(ScrapeLog.ran_at)).first()
        last_success = (
            ScrapeLog.query.filter_by(success=True)
            .order_by(desc(ScrapeLog.ran_at))
            .first()
        )
        return jsonify(
            {
                "scrape_interval_seconds": config.SCRAPE_INTERVAL,
                "last_run": last_run.ran_at.isoformat() if last_run else None,
                "last_run_success": last_run.success if last_run else None,
                "last_run_error": last_run.error_message if last_run else None,
                "last_successful_run": (
                    last_success.ran_at.isoformat() if last_success else None
                ),
                "total_calls_in_db": Call.query.count(),
                "data_sources": ["OCSO (Orange County Sheriff)", "FHP (Florida Highway Patrol)"],
            }
        )

    # ------------------------------------------------------------------
    # POST /api/scrape  (manual trigger)
    # ------------------------------------------------------------------
    @app.route("/api/scrape", methods=["POST"])
    def api_scrape():
        fetched, new_count, error = run_scrape(app)
        return jsonify(
            {
                "fetched": fetched,
                "new": new_count,
                "error": error,
            }
        ), (200 if not error else 206)
