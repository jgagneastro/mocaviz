"""Production WSGI entry point for MOCAviz.

The maintained Flask application owns the canonical root URLs.  Mounting the
same application at ``/js`` keeps existing bookmarks and API clients working
without maintaining a second implementation.
"""

from __future__ import annotations

import os
import sys

# Request-time imports must not create bytecode files on the web server.
sys.dont_write_bytecode = True

from dotenv import load_dotenv
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.serving import run_simple

load_dotenv()

# Passenger and the standalone planner can share the existing private catalogue.
# Never seed it at startup or create a file per process.
_shared_gnirs = "/var/lib/mocaviz/gnirs.sqlite"
if os.path.isfile(_shared_gnirs) and not os.path.islink(_shared_gnirs):
    os.environ.setdefault("MOCAVIZ_GNIRS_CACHE_FILE", _shared_gnirs)

from mocaviz.app import app as production_app
from mocaviz.studio import install as install_studio

install_studio(production_app)


# Phusion Passenger imports this module and serves ``application``.
application = DispatcherMiddleware(
    production_app,
    {
        "/js": production_app,
    },
)

# Retain familiar names for shells and tools that import the entry point.
app = production_app
server = production_app


if __name__ == "__main__":
    port = int(os.environ.get("MOCAVIZ_PORT", os.environ.get("PORT", "8050")))
    run_simple(
        "127.0.0.1",
        port,
        application,
        use_debugger=True,
        use_reloader=False,
    )
