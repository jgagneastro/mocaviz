"""Single-target vectorized evaluation for the BANYAN Σ workspace."""
import numpy as np
from scipy.special import logsumexp
from datetime import datetime
from typing import Mapping
import time
from io import StringIO
import csv
from flask import Response
from .app import (
    _banyan_sigma_observables_from_payload,
    _banyan_sigma_top_n,
    _banyan_sigma_call_kwargs,
    _banyan_sigma_hypothesis_info,
    _banyan_sigma_hypothesis_filter_meta,
    _pythonize,
    BANYAN_SIGMA_CACHE_SCHEMA,
)


def evaluate(star, table, names, limits):
    from .vendor.banyan_sigma.core import (
        banyan_sigma_solve_multivar,
        solver_output_columns,
    )

    assert len(star) == 1
    names = np.asarray(names).astype(str)
    lookup = {name: i for i, name in enumerate(names)}
    g = np.array(
        [lookup[x] for x in np.char.strip(np.asarray(table["NAME"]).astype(str))]
    )
    field = np.char.find(names, "FIELD") >= 0
    include = np.ones(len(g), dtype=bool)
    if limits is not None:
        low, high = limits[0]
        include = field[g] | (
            (np.asarray(table["DISTANCE_MIN"]) <= high)
            & (np.asarray(table["DISTANCE_MAX"]) >= low)
        )

    def column(k):
        return np.asarray(table[k], dtype=float)[include]

    def value(k):
        return np.full(int(include.sum()), float(star[k].iloc[0]))

    args = [value(k) for k in ("RA", "DEC", "PMRA", "PMDEC", "EPMRA", "EPMDEC")]
    result = banyan_sigma_solve_multivar(
        *args,
        rv_measured=value("RV"),
        rv_error=value("ERV"),
        dist_measured=value("DIST"),
        dist_error=value("EDIST"),
        psira=value("PSIRA"),
        psidec=value("PSIDEC"),
        psira_error=value("EPSIRA"),
        psidec_error=value("EPSIDEC"),
        precision_matrix=column("PRECISION_MATRIX"),
        center_vec=column("CENTER_VEC"),
        precision_matrix_determinant=column("PRECISION_DETERM"),
    )
    # Same reduction as membership_probability for the multi-component table.
    # Combine in log-space, retaining the complete detail columns in one pass.
    ng = len(names)
    _, first = np.unique(g, return_index=True)
    weight = np.asarray(table["COEFFICIENT"], dtype=float)
    weight = np.where(np.bincount(g)[g] == 1, 1.0, weight)
    weight = weight / np.bincount(g, weights=weight)[g]
    all_values = np.full((ng, len(solver_output_columns)), -np.inf)
    values = result[solver_output_columns].to_numpy()
    # Mix likelihoods in log space and average physical diagnostics with
    # posterior component probabilities, as in the public release.
    labels = g[include]
    joint = np.log(weight[include]) + values[:, 0]
    joint = np.where(np.isfinite(joint), joint, -np.inf)
    np.logaddexp.at(all_values[:, 0], labels, joint)
    logp = all_values[:, 0].copy()
    good = np.isfinite(joint) & np.isfinite(logp[labels])
    factors = np.exp(joint[good] - logp[labels[good]])
    all_values[:, 1:] = 0
    np.add.at(
        all_values[:, 1:],
        labels[good],
        factors[:, None] * np.where(np.isfinite(values[good, 1:]), values[good, 1:], 0),
    )
    all_values[~np.isfinite(logp), 1:] = np.nan
    young = ~field
    if np.any(np.isfinite(logp[young])):
        idx = int(np.isfinite(value("RV")[0])) + 2 * int(np.isfinite(value("DIST")[0]))
        priors = np.asarray(table["LN_PRIOR"], dtype=float)[first].reshape(ng, -1)
        prior = priors[:, idx if priors.shape[1] > 1 else 0]
        logp[field] -= logsumexp(logp[young] + prior[young]) - logsumexp(logp[young])
    logp -= logsumexp(logp)
    return logp, all_values, np.bincount(g[include], minlength=ng) > 0


def geometry(obs, used):
    from .vendor.banyan_sigma.core import equatorial_XYZ, equatorial_UVW

    ra, dec, pmra, pmdec = [
        np.array([obs[key]], float) for key in ("ra", "dec", "pmra", "pmdec")
    ]

    def vec(arr):
        return [float(np.ravel(a)[0]) for a in arr[:3]]

    def velocity(rv, d):
        return np.array(
            vec(equatorial_UVW(ra, dec, pmra, pmdec, np.array([rv]), np.array([d])))
        )

    tangent = velocity(0.0, 1.0)
    distance = (
        1000.0 / obs["plx"]
        if "PLX" in used
        else obs["dist"]
        if "DIST" in used
        else None
    )
    return dict(
        position=vec(equatorial_XYZ(ra, dec, np.ones(1))),
        tangent=tangent.tolist(),
        radial=(velocity(1.0, 1.0) - tangent).tolist(),
        distance=distance,
        rv=obs["rv"] if "RV" in used else None,
    )


def compare_models(table, rows):
    identifiers = np.char.strip(np.asarray(table["NAME"]).astype(str))
    for row in rows:
        row["components"] = [
            dict(
                mean=np.asarray(table["CENTER_VEC"][i], float).tolist(),
                covariance=np.asarray(table["COVARIANCE_MATRIX"][i], float).tolist(),
                weight=float(table["COEFFICIENT"][i])
                if np.isfinite(table["COEFFICIENT"][i])
                else 1.0,
            )
            for i in np.flatnonzero(identifiers == row["hypothesis"])
        ]


def compute(kwargs, table, names, top_n, export):
    from .vendor.banyan_sigma import membership_probability
    from .vendor.banyan_sigma.core import solver_output_columns

    logp, values, mask = membership_probability(
        **{**kwargs, "custom_models": table.copy()}, studio=True
    )
    columns = [k.lower() for k in solver_output_columns]
    order = np.argsort(-logp, kind="stable")
    rows = []
    for i in order:
        if not mask[i]:
            continue
        p = float(np.exp(logp[i]))
        row = dict(
            rank=len(rows) + 1,
            hypothesis=str(names[i]),
            probability=p,
            probability_pct=p * 100,
            is_field="FIELD" in names[i],
        )
        row.update(
            {
                key: float(x) if np.isfinite(x) else None
                for key, x in zip(columns, values[i])
            }
        )
        rows.append(row)
    if export:
        # Recompute from the submitted observation. Any Passenger worker
        # can handle the download without saving a target or a CSV on disk.
        stream = StringIO()
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
        return Response(
            stream.getvalue(),
            mimetype="text/csv",
            headers={
                "Content-Disposition": "attachment; filename=banyan_sigma_all.csv",
                "Cache-Control": "private, no-store",
            },
        )
    likely = [dict(r) for r in rows if not r["is_field"]][:top_n]
    compare_models(table, likely)
    return logp, rows[:top_n], likely, len(rows)


def run(payload, export=False):
    observables = _banyan_sigma_observables_from_payload(payload)
    options = (
        payload.get("options")
        if isinstance(payload.get("options"), Mapping)
        else payload
    )
    top_n = _banyan_sigma_top_n(options.get("top_n"))
    call_kwargs, used_observables, distance_filter = _banyan_sigma_call_kwargs(
        observables, options
    )
    model_info = _banyan_sigma_hypothesis_info()
    hypotheses = model_info["hypotheses"]
    hypothesis_filter = _banyan_sigma_hypothesis_filter_meta(
        model_info, distance_filter
    )

    started = time.time()
    output = compute(call_kwargs, model_info["models"], hypotheses, top_n, export)
    if export:
        return output
    rankings, top_rows, matches, scored = output
    lnp_seconds = round(time.time() - started, 3)
    lnp = rankings[None, :]
    detail_seconds = 0
    probabilities = np.exp(lnp[0])
    probabilities = np.where(np.isfinite(probabilities), probabilities, 0.0)
    order = np.argsort(probabilities)[::-1]
    nonfield = np.array(["FIELD" not in name for name in hypotheses], dtype=bool)
    field_probability = float(np.sum(probabilities[~nonfield]))
    ya_probability = float(np.sum(probabilities[nonfield]))
    best_index = int(order[0]) if order.size else -1
    best_hyp = hypotheses[best_index] if best_index >= 0 else None
    nonfield_order = [int(index) for index in order if nonfield[int(index)]]
    best_ya = hypotheses[nonfield_order[0]] if nonfield_order else None

    list_prob_yas = [
        {
            "hypothesis": hypotheses[int(index)],
            "probability_pct": float(probabilities[int(index)] * 100.0),
        }
        for index in order
        if nonfield[int(index)] and probabilities[int(index)] >= 0.05
    ]

    return {
        "observables": {key: _pythonize(value) for key, value in observables.items()},
        "used_observables": used_observables,
        "summary": {
            "ya_probability": ya_probability,
            "ya_probability_pct": ya_probability * 100.0,
            "field_probability": field_probability,
            "field_probability_pct": field_probability * 100.0,
            "best_hyp": best_hyp,
            "best_ya": best_ya,
            "list_prob_yas": list_prob_yas,
        },
        "geometry": geometry(observables, used_observables),
        "matches": matches,
        "scored": scored,
        "top_rows": top_rows,
        "meta": {
            "loaded_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
            "top_n": top_n,
            "lnp_seconds": lnp_seconds,
            "detail_seconds": detail_seconds,
            "query_seconds": round(lnp_seconds + detail_seconds, 3),
            "hypothesis_count": model_info["hypothesis_count"],
            "component_count": model_info["component_count"],
            "model_mtime": model_info["model_mtime"],
            "distance_filter": distance_filter,
            "hypothesis_filter": hypothesis_filter,
            "cache_schema": BANYAN_SIGMA_CACHE_SCHEMA,
        },
    }
