"""Public bilingual MOCAviz pages for the production Flask application."""
from __future__ import annotations

import gzip, hashlib, re
from pathlib import Path
from functools import lru_cache
from urllib.parse import urlencode
from flask import (
    abort,
    redirect,
    request,
    render_template,
    Response,
    send_from_directory,
    jsonify,
)
from markupsafe import Markup
from .app import app as science
from flask import g
from . import moca_session, studio_data, team_access
from . import association_scenes

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DESIGN = ROOT / "design"
tools = {}
for line in (ROOT / "tools.tsv").read_text().splitlines():
    if not line or line.startswith("#"):
        continue
    slug, group, renderer, icon, en, fr, desc, descr = line.split("|")
    tools[slug] = dict(
        slug=slug,
        group=group,
        kind=renderer,
        icon=icon,
        title=(en, fr),
        about=(desc, descr),
    )
groups = dict(
    A=("Young associations", "Associations jeunes"),
    D=("Ultracool dwarfs", "Naines ultrafroides"),
    K=("Kinematics & systems", "Cinématique et systèmes"),
    R=("Research & review", "Recherche et validation"),
    O=("Observing & outreach", "Observation et diffusion"),
)
native_files = {
    slug: slug.replace("-", "_")
    for slug, t in tools.items()
    if t["kind"] in ("lab", "native")
}
native_files.update(
    {
        "bd-colors": "index",
        "xyz": "xyzuvw_three",
        "xyz-dual": "xyz2_three",
        "age-pdfs": "trueflow_age_pdfs",
    }
)
aliases = {
    "xyzuvw": "xyz",
    "xyz2": "xyz-dual",
    "mcmc-rvs": "legacy-radial-velocities",
    "trueflow-age-pdfs": "age-pdfs",
    "trueflow_age_pdfs": "age-pdfs",
    "trueflow-agepdfs": "age-pdfs",
    "oage-pdfs": "age-pdfs",
}
routes = {
    r.rule.strip("/"): r.endpoint
    for r in science.url_map.iter_rules()
    if "<" not in r.rule and not r.rule.startswith("/js/")
}
for old, endpoint in routes.items():
    if old in tools:
        continue
    target = next((s for s in tools if endpoint == routes.get(s)), None)
    if endpoint.startswith("xyz2_legacy"):
        target = "xyz-dual"
    if endpoint.startswith("xyzuvw_legacy"):
        target = "xyz"
    if target:
        aliases[old] = target
CONNECTION_KEYS = frozenset(
    {
        "pwd",
        "user",
        "username",
        "port",
        "db",
        "dbase",
        "database",
        "host",
        "password",
        "token",
        "key",
        "dbuser",
        "role",
        "authorization",
        "db_password",
        "db_user",
        "db_host",
    }
)


def params():
    return {
        k: v
        for k, v in request.args.items()
        if k.lower() not in CONNECTION_KEYS | {"workspace", "interface", "mock"}
    }


@lru_cache(maxsize=80)
def fingerprint(path, stamp):
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def asset(name):
    p = DESIGN / name
    return "/design/" + name + "?v=" + fingerprint(p, p.stat().st_mtime_ns)


@lru_cache(maxsize=50)
def compressed(path, stamp):
    return gzip.compress(path.read_bytes(), compresslevel=5, mtime=0)


def serve(folder, filename):
    path = (folder / filename).resolve()
    if (
        not path.is_file()
        or folder not in path.parents
        or any(f.startswith(".") for f in Path(filename).parts)
    ):
        abort(404)
    if path.suffix not in {
        ".mjs",
        ".js",
        ".css",
        ".svg",
        ".webp",
        ".jpg",
        ".jpeg",
        ".woff2",
        ".png",
        ".json",
        ".txt",
        ".ico",
        ".ttf",
        ".gif",
    }:
        abort(404)
    stamp = path.stat().st_mtime_ns
    options = {"max_age": 31536000 if request.args.get("v") else 0}
    res = send_from_directory(folder, filename, **options)
    if path.suffix in {".js", ".mjs", ".css", ".svg", ".json"}:
        res.vary.add("Accept-Encoding")
        if (
            res.status_code == 200
            and path.stat().st_size > 1200
            and request.accept_encodings["gzip"] > 0
        ):
            res.direct_passthrough = False
            res.close()
            res.set_data(compressed(path, stamp))
            res.headers["Content-Encoding"] = "gzip"
            res.set_etag(str(stamp) + "-gz")
            res.make_conditional(request)
    if request.args.get("v"):
        res.cache_control.immutable = (
            True if len(request.args.get("v")) == 12 else False
        )
    if len(request.args.get("v", "")) != 12:
        res.cache_control.no_cache = True
    if path.suffix == ".mjs":
        res.mimetype = "application/javascript"
    return res


@lru_cache(maxsize=32)
def _native_source(path, stamp):
    doc = path.read_text()
    head = doc.partition("</head>")[0].partition("<head>")[-1]
    head = re.sub(r"<(?:meta|title)[^>]*>(?:[^<]*</title>)?", "", head)
    match = re.search(r"<body([^>]*)>(.*)</body>", doc, re.S)
    classes = re.search(r'class="([^"]+)"', match[1])
    return head, match[2], classes[1] if classes else ""


def native_markup(slug):
    # Passenger workers outlive static releases. Cache the parsed document,
    # but resolve immutable script and CSS URLs against the current files.
    source = STATIC / (native_files[slug] + ".html")
    head, body, classes = _native_source(source, source.stat().st_mtime_ns)

    def tag(m):
        path = m[1]
        if path == "plotly.min.js":
            return '"/plotly.min.js?v=studio-1"'
        filename = STATIC / path[7:]
        try:
            stamp = filename.stat().st_mtime_ns
        except FileNotFoundError:
            return m[0]
        return '"/' + path + "?v=" + fingerprint(filename, stamp) + '"'

    def revise(text):
        return (
            re.sub(
                r'"(static/[^?" ]+\.(?:css|js)|plotly\.min\.js)(?:\?[^"]*)?"', tag, text
            )
            .replace('"./static/', '"/static/')
            .replace("+/-", "±")
        )

    return Markup(revise(head)), Markup(revise(body)), classes


def install(app):
    """Keep the original scientific APIs and protected workspaces in charge."""
    app.register_blueprint(association_scenes.pages)
    app.add_url_rule(
        "/design/<path:filename>",
        "design_asset",
        lambda filename: serve(DESIGN, filename),
    )
    app.add_url_rule("/api/studio/data", "public_studio_data", public_data)
    app.add_url_rule(
        "/api/studio/banyan", "studio_banyan", run_banyan, methods=["POST"]
    )
    app.add_url_rule("/api/session/status", "moca_session_status", moca_session.status)
    # Verification must run before the scientific API's encoded-response cache.
    app.before_request_funcs.setdefault(None, []).insert(0, moca_session.authorize)
    app.after_request_funcs.setdefault(None, []).insert(0, moca_session.protect)
    app.before_request(team_access.guard)
    app.before_request(page)
    app.after_request(team_access.private_response)
    app.after_request(finish_page)


def public_data():
    try:
        return studio_data.lab()
    except studio_data.SQLAlchemyError:
        return jsonify(ok=False, error="Catalogue unavailable"), 503


def run_banyan():
    from .banyan_studio import run

    if request.content_length is None or request.content_length > 16384:
        abort(413)
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        abort(400)
    export = request.args.get("format") == "csv"
    try:
        result = run(body, export)
    except (ValueError, TypeError, KeyError, ArithmeticError):
        return jsonify(ok=False, error="Invalid BANYAN Σ input"), 400
    if export:
        return result
    return jsonify(ok=True, result=result, cache={"hit": False}, source="banyan_sigma")


def page():
    if request.method not in {"GET", "HEAD"}:
        return
    key = request.path.strip("/")
    verified = bool(getattr(g, "verified_team", False))
    if verified and key == "team":
        key = ""
    if verified and key.startswith("team/"):
        key = key[5:]
    if key == "js":
        key = ""
    if key.startswith("js/"):
        key = key[3:]
    if aliases.get(key, key) in team_access.TEAM_TOOLS and not verified:
        abort(404)
    if key and key not in tools and key not in aliases:
        return
    # Only the explicit, read-only SPHEREx review sandbox accepts simulated data.
    review_demo = (
        key in ("spherex-review", "spherex-autotype")
        and request.args.get("workspace") == "1"
        and request.args.get("mock") == "1"
    )
    if any(name.lower() in CONNECTION_KEYS for name in request.args) or (
        "mock" in request.args and not review_demo
    ):
        return redirect("/" + key + "?" + urlencode(params()))
    classic = (not verified or (moca_session.active() and key in tools
                               and key not in team_access.PRIVATE_MENU))
    if key in association_scenes.ROUTES:
        return association_scenes.page(key)
    if request.args.get("interface") == "classic" and classic:
        return
    if key in aliases and key not in tools:
        return redirect("/" + aliases[key] + "?" + urlencode(params()))
    if key and request.path.endswith("/"):
        return redirect("/" + key + "?" + urlencode(params()))
    lang = "fr" if request.args.get("lang") == "fr" else "en"
    fr = int(lang == "fr")
    entry = tools.get(key)
    if key and not entry:
        abort(404)
    view = entry["kind"] if entry else "home"
    if key in ("spectra", "spectral-typing", "spectral-index-explorer") and not set(
        request.args
    ).intersection(("specid", "moca_specid", "specids")):
        oid = request.args.get("oid", type=int) or request.args.get(
            "moca_oid", type=int
        )
        if oid:
            spec = studio_data.spectrum(oid)
            if not spec:
                return Response(
                    "Aucun spectre utilisable pour cette cible."
                    if fr
                    else "No usable spectrum for this target.",
                    status=404,
                    mimetype="text/plain",
                )
            return redirect("/" + key + "?" + urlencode(dict(params(), specid=spec)))
    if view == "lab" and (
        request.args.get("mode") == "full" or "," in request.args.get("asso", "")
    ):
        view = "native"
    if view == "bench" and request.args.get("workspace") == "1":
        return None
    head, markup, classes = native_markup(key) if view == "native" else ("", "", "")

    def link(slug=key, **overrides):
        out = params() if slug == key else {}
        out.update(lang=lang)
        out.update(overrides)
        return (
            (
                "/team/"
                if verified and ((not slug and not moca_session.active()) or slug in team_access.TEAM_TOOLS)
                else ("/js/" if not slug else "/")
            )
            + slug
            + "?"
            + urlencode({k: v for k, v in out.items() if v is not None})
        )

    visible = {
        name: info
        for name, info in tools.items()
        if verified or name not in team_access.PRIVATE_MENU
    }
    return render_template(
        "studio.html",
        tools=visible,
        verified=verified,
        website_session=moca_session.active(),
        classic=classic,
        entry=entry,
        groups={
            k: v
            for k, v in groups.items()
            if any(t["group"] == k for t in visible.values())
        },
        key=key,
        lang=lang,
        fr=fr,
        link=link,
        view=view,
        nativehead=head,
        markup=markup,
        classes=classes,
        asset=asset,
    )


def finish_page(res):
    api = request.path.startswith("/api/studio/")
    if api:
        res.headers["Cache-Control"] = "private, no-store"
    if getattr(g, "moca_binding", False) or (res.mimetype != "text/html" and not api):
        return res
    res.headers["Referrer-Policy"] = "no-referrer"
    res.headers["X-Content-Type-Options"] = "nosniff"
    key = request.path.strip("/")
    if key.startswith("js/"):
        key = key[3:]
    if key == "team":
        key = ""
    if key.startswith("team/"):
        key = key[5:]
    if key and key not in tools:
        return res
    if request.args.get("interface") == "classic":
        return res
    if "no-store" not in res.headers.get("Cache-Control", ""):
        res.headers["Cache-Control"] = "private, no-store"
    # Decorate the original HTML only after the workspace's own access checks.
    if (
        tools.get(key, {}).get("kind") == "bench"
        and (request.args.get("workspace") == "1" or key == "gnirs-planner")
        and res.status_code in (200, 403)
        and request.method == "GET"
        and not res.headers.get("Content-Encoding")
    ):
        lang = "fr" if request.args.get("lang") == "fr" else "en"
        res.direct_passthrough = False
        doc = res.get_data(as_text=True)
        marker = " data-moca-session" if moca_session.active() else ""
        doc = re.sub(
            r"<html\b[^>]*>",
            f'<html lang="{lang}" data-tool="{key}" data-workspace{marker}>',
            doc,
            count=1,
            flags=re.I,
        )
        locale = (
            f'<script src="{asset("fr.js")}"></script><script src="{asset("extra-fr.js")}"></script>'
            if lang == "fr"
            else ""
        )
        insert = (
            locale
            + f'<link rel="stylesheet" href="{asset("themes.css")}"><script src="{asset("themes.js")}"></script><script src="{asset("figures.js")}"></script><script src="{asset("localize.js")}"></script>'
        )
        doc = doc.replace("<head>", "<head>" + insert, 1).replace(
            "</head>",
            f'<link rel="stylesheet" href="{asset("workspace.css")}"></head>',
            1,
        )
        res.close()
        res.set_data(doc.replace("+/-", "±"))
        for name in ["ETag", "Last-Modified", "Content-Range", "Accept-Ranges"]:
            res.headers.pop(name, None)
    if (
        request.method == "GET"
        and res.status_code == 200
        and not res.direct_passthrough
        and "Content-Encoding" not in res.headers
    ):
        res.vary.add("Accept-Encoding")
        if request.accept_encodings["gzip"] > 0:
            res.set_data(gzip.compress(res.get_data(), compresslevel=3, mtime=0))
            res.headers["Content-Encoding"] = "gzip"
    return res
