"""Verified access for private MOCAviz pages and their data endpoints."""
from __future__ import annotations

from flask import Response, g, jsonify, request, redirect
from . import gnirs_planner as planner
from . import moca_session
from . import app as science

TEAM_TOOLS = frozenset({"gnirs-planner", "legacy-radial-velocities"})
# These existing specialist entries also stay out of the public menu. Their
# own backends retain their independent access checks.
PRIVATE_MENU = TEAM_TOOLS | {
    "spectrum-compare",
    "retrieval-explorer",
    "moca-flows",
    "rvbam-explorer",
}
LEGACY_API = {
    "legacy_radial_velocities_options": "options",
    "legacy_radial_velocities_data": "data",
    "legacy_radial_velocities_clear_cache": "cache/clear",
}


def normalize_path():
    key = request.path.strip("/")
    return key[3:] if key.startswith("js/") else key


def private_response(response):
    if getattr(g, "team_route", False):
        response.headers.update(
            {
                "Cache-Control": "private, no-store",
                "Referrer-Policy": "no-referrer",
                "X-Robots-Tag": "noindex, nofollow, noarchive",
                "X-Content-Type-Options": "nosniff",
            }
        )
        response.vary.add("Authorization")
        response.vary.add("X-MOCA-User")
        response.vary.add("X-MOCA-Password")
    return response


def denied():
    # Only the explicit team entrance prompts the browser to authenticate.
    if normalize_path() == "team":
        return Response(
            "Collaborator access required. Accès réservé aux collaborateurs.",
            401,
            content_type="text/plain; charset=utf-8",
            headers={
                "WWW-Authenticate": 'Basic realm="MOCAviz collaborators", charset="UTF-8"'
            },
        )
    return Response(status=404)


def authenticate():
    # Browser authentication is confined to /team/. No account information in
    # HTML, links, client storage or query parameters. Accept explicit request
    # headers from existing clients. A role name alone grants no access.
    g.team_route = True
    if moca_session.active():
        return moca_session.account()
    user = request.headers.get("X-MOCA-User")
    password = request.headers.get("X-MOCA-Password")
    auth = request.authorization if normalize_path().startswith("team") else None
    if auth and auth.type.lower() == "basic":
        if user is not None or password is not None:
            return None
        user, password = auth.username, auth.password
    if user != "collaborators" or not password or len(password) > 1024:
        return None
    account = {"user": user, "password": password}
    try:
        with planner.connection(account):
            pass
    except Exception:
        return None
    return account


def legacy(operation, account):
    # Never use query parameters as connection settings. The caller's identity
    # was checked against MySQL on this request, including for warm caches.
    if operation == "cache/clear":
        if moca_session.active():
            return Response(status=403)
        if request.method != "POST" or not request.is_json:
            return Response(status=405)
        return science.legacy_radial_velocities_clear_cache()
    if request.method not in {"GET", "HEAD"}:
        return Response(status=405)
    args = {
        key: request.args[key]
        for key in (
            "dataset",
            "rv_dataset",
            "target_name",
            "template_name",
            "pipeline_version",
            "target",
            "template",
            "version",
        )
        if key in request.args
    }
    args.update(
        host="mocadb.ca",
        port="3306",
        user=account["user"],
        pwd=account["password"],
        dbase=planner.PRIVATE_DB,
    )
    try:
        if operation == "options":
            result = science._load_legacy_rv_options_from_db(args)
        elif operation == "data":
            result = science._load_legacy_rv_dataset_from_db(args)
        else:
            return Response(status=404)
        return jsonify(ok=True, source="MOCAdb", **result)
    except Exception:
        return (
            jsonify(ok=False, error="The radial velocity data could not be loaded."),
            503,
        )
    finally:
        args.clear()


def guard():
    """Check protected routes before any general-purpose response cache."""
    key = normalize_path()
    if key == "team" and not request.path.endswith("/"):
        return redirect("/team/")
    endpoint = request.endpoint or ""
    rv = LEGACY_API.get(endpoint)
    if key.startswith("team/api/legacy-radial-velocities/"):
        rv = key.split("/", 3)[3]
    if key.startswith("team/api/gnirs/"):
        operation = key.split("/", 3)[3]
        if request.method != "POST" or "/" in operation:
            return Response(status=404)
        g.team_route = True
        # The planner validates the live database identity for every call.
        return planner.api(operation)
    protected_page = endpoint in {
        "legacy_radial_velocities_page",
        "mcmc_rvs_legacy_redirect",
        "gnirs_planner.page",
        "gnirs_planner_compat.page",
    }
    if (
        key == "static/legacy_radial_velocities.html"
        or key == "static/gnirs_planner/index.html"
    ):
        return Response(status=404)
    if key not in {
        "team",
        "team/gnirs-planner",
        "team/legacy-radial-velocities",
    } and not (protected_page or rv):
        return None
    if any(
        k.lower()
        in {
            "user",
            "username",
            "password",
            "pwd",
            "dbase",
            "db",
            "database",
            "port",
            "host",
            "mock",
        }
        for k in request.args
    ):
        g.team_route = True
        return Response(status=404)
    account = authenticate()
    if not account:
        return denied()
    try:
        if rv:
            return legacy(rv, account)
        if request.method not in {"GET", "HEAD"}:
            return Response(status=405)
        if key.endswith("gnirs-planner"):
            page = planner.html_page("index.html")
            return planner.private_response(page)
        g.verified_team = True
    finally:
        account.clear()
