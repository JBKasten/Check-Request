"""Entry point — creates the Flask app, starts the scheduler, and serves."""

import atexit
import logging

from app import create_app, run_scrape
from scheduler import start_scheduler, stop_scheduler

log = logging.getLogger(__name__)


def main():
    app = create_app()

    # Do an initial scrape before the server opens for traffic
    log.info("Running initial scrape…")
    run_scrape(app)

    # Start background polling
    start_scheduler(app, run_scrape)
    atexit.register(stop_scheduler)

    # Serve
    app.run(host="0.0.0.0", port=5000, debug=False, use_reloader=False)


if __name__ == "__main__":
    main()
