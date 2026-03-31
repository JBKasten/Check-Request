"""
Background scheduler — polls the OCSO/FHP feeds every SCRAPE_INTERVAL seconds.
Uses APScheduler with a thread-pool executor so it doesn't block Flask requests.
"""

import logging
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger

import config

log = logging.getLogger(__name__)
_scheduler = None


def start_scheduler(app, run_scrape_fn):
    """
    Start the background scrape job.

    Parameters
    ----------
    app            : Flask application instance
    run_scrape_fn  : callable — the run_scrape(app) function from app.py
    """
    global _scheduler

    if _scheduler and _scheduler.running:
        log.warning("Scheduler already running; skipping start")
        return

    _scheduler = BackgroundScheduler(daemon=True)
    _scheduler.add_job(
        func=run_scrape_fn,
        args=[app],
        trigger=IntervalTrigger(seconds=config.SCRAPE_INTERVAL),
        id="ocso_scrape",
        name="Scrape OCSO / FHP calls for service",
        replace_existing=True,
        max_instances=1,  # prevents overlapping runs
    )
    _scheduler.start()
    log.info(
        "Scheduler started — scraping every %d seconds", config.SCRAPE_INTERVAL
    )


def stop_scheduler():
    global _scheduler
    if _scheduler and _scheduler.running:
        _scheduler.shutdown(wait=False)
        log.info("Scheduler stopped")
