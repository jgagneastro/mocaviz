"""Bind the MOCAviz browser to a live MOCAdb login without sharing login cookies."""

from __future__ import annotations

import json
import os
import re
import secrets
import ssl
import stat
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from pathlib import Path

from flask import Response, g, has_request_context, jsonify, request

SITE = "https://dataviz.mocadb.ca"
MARKER = (
    "__Secure-mocaviz-active"  # A hint to start linking. Never authorizes a request.
)
COOKIE = "__Host-mocaviz"
PRIVATE = "mocadb_private_tables"
_TLS_CONTEXT = ssl.create_default_context()
_BIND_POLICY = (
    "default-src 'none'; script-src 'self'; connect-src 'self' https://mocadb.ca; "
    "base-uri 'none'; frame-ancestors 'self' https://mocadb.ca"
)


def active():
    return has_request_context() and getattr(g, "moca_session", False)


def configured_password():
    # The production password lives outside both the Git checkout and the
    # document root. Never fall back to the ambient database identity.
    configured = os.environ.get("MOCAVIZ_COLLABORATOR_PASSWORD")
    if configured:
        return configured
    path = Path.home() / ".config" / "mocaviz" / "collaborator-password"
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "r") as handle:
            info = os.fstat(handle.fileno())
            if (
                stat.S_ISREG(info.st_mode)
                and info.st_uid == os.geteuid()
                and not (info.st_mode & 0o077)
                and 0 < info.st_size <= 1024
            ):
                return handle.read().rstrip("\r\n")
    except (OSError, UnicodeError):
        pass
    return None


def account():
    """Used only after verification. Never use an ambient MOCA_* or ATM_* account."""
    if active():
        return {"user": "collaborators", "password": g.moca_password}
    return None


def check(digest):
    # The target, TLS verification, request size and deadline are independent
    # of client input. No redirects, cookies, query strings or HTTP proxies.
    connection = HTTPSConnection("mocadb.ca", timeout=3, context=_TLS_CONTEXT)
    try:
        connection.request(
            "POST",
            "/api/dataviz/check",
            "challenge=" + digest,
            {"Content-Type": "application/x-www-form-urlencoded"},
        )
        response = connection.getresponse()
        if (
            response.status != 200
            or response.headers.get_content_type() != "application/json"
        ):
            return None
        result = json.loads(response.read(128))
        if isinstance(result, dict) and type(result.get("active")) is bool:
            return result["active"]
    except (OSError, ValueError, HTTPException):
        pass
    finally:
        connection.close()
    return None


def bootstrap():
    # Bind a new host-only cookie. The page receives only its SHA-256 digest.
    secret = secrets.token_hex(32)
    challenge = sha256(secret.encode("ascii")).hexdigest()
    lang = "fr" if request.args.get("lang") == "fr" else "en"
    label = "Connexion à MOCAdb…" if lang == "fr" else "Connecting to MOCAdb…"
    html = f"""<!doctype html><html lang="{lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MOCAviz</title><p role="status">{label}</p>
<script src="/design/session.js" data-challenge="{challenge}"></script></html>"""
    res = Response(html, mimetype="text/html")
    res.set_cookie(COOKIE, secret, httponly=True, secure=True, samesite="Lax", path="/")
    g.moca_binding = True
    return res


def status():
    return jsonify(active=active(), linking=getattr(g, "linking", False))


def authorize():
    """Runs before *any* page, API or response cache, at both WSGI mounts."""
    path = (
        request.path[4:]
        if request.path.startswith("/js/")
        else request.path.lstrip("/")
    )
    if path.startswith(("static/", "design/")) or path in (
        "favicon.ico",
        "plotly.min.js",
    ):
        return
    g.moca_dynamic = True
    if request.cookies.get(MARKER) != "1":
        return
    # A browser can invent the marker or request a role. Neither grants access.
    if request.host.lower() not in ("dataviz.mocadb.ca", "dataviz.mocadb.ca:443"):
        return
    g.linking = True
    if request.method not in ("GET", "HEAD") and not (
        request.headers.get("Origin") == SITE
        or (
            request.headers.get("Origin") in (None, "null")
            and request.headers.get("Sec-Fetch-Site") == "same-origin"
        )
    ):
        return Response(status=403)
    secret = request.cookies.get(COOKIE, "")
    if re.fullmatch("[0-9a-f]{64}", secret):
        result = check(sha256(secret.encode("ascii")).hexdigest())
        if result is None:
            return unavailable()
        if result:
            g.moca_password = configured_password()
            if not g.moca_password:
                return unavailable()
            g.moca_session = True
            g.linking = False
            g.verified_team = True
            return
    if request.endpoint == "moca_session_status":
        return
    if request.method == "GET" and not path.startswith(("api/", "team/api/")):
        return bootstrap()
    # Never run the original request against another catalogue mid-session.
    return jsonify(ok=False, error="MOCAdb sign-in required."), 401


def unavailable():
    if request.args.get("lang") == "fr":
        message = "Connexion à MOCAdb indisponible. Veuillez réessayer."
    else:
        message = "MOCAdb sign-in unavailable. Please try again."
    return jsonify(ok=False, error=message), 503


def protect(res):
    if getattr(g, "moca_binding", False):
        # Some workspace blueprints set a stricter connect-src on their pages.
        # Only this isolated, data-free handoff needs cross-origin access.
        res.headers["Content-Security-Policy"] = _BIND_POLICY
    if getattr(g, "moca_dynamic", False):
        res.vary.add("Cookie")
        if (
            active()
            or getattr(g, "linking", False)
            or request.endpoint
            in {"moca_session_status", "auth_context", "js_home_context"}
        ):
            res.headers["Cache-Control"] = "private, no-store"
            res.headers["Referrer-Policy"] = "no-referrer"
            res.headers["X-Content-Type-Options"] = "nosniff"
    return res
