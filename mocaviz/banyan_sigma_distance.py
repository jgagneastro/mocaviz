"""Distance windows for target and association eligibility."""

# Adapted from the distance policy in banyan_sigma_moca_wrapper.
# Copyright (c) 2026 Jonathan Gagné. MIT license, see LICENSE.

import math

import numpy as np


def spatial_component_distance_bounds(center, covariance, nsigma=3.0):
    """Radial extrema of (x-center)^T covariance^-1 (x-center) <= nsigma^2.

    Accept a single XYZ mean/covariance or matching batches. This uses the XYZ
    marginal covariance, including correlations, not a linearized radial error.
    In the principal-axis frame x = m + a*u, ||u|| <= 1. The nearest and farthest
    points follow scalar Lagrange-multiplier equations solved by bisection.
    The farthest-point hard case (mean orthogonal to the longest axis) explicitly
    assigns the remaining unit-sphere radius to a longest axis. Tiny outward
    padding prevents floating-point roundoff excluding an endpoint.
    """
    center = np.asarray(center, dtype=float)
    covariance = np.asarray(covariance, dtype=float)
    single = center.shape == (3,)
    if single:
        center, covariance = center[None], covariance[None]
    if (
        center.ndim != 2
        or center.shape[1] != 3
        or covariance.shape != (len(center), 3, 3)
    ):
        raise ValueError("Expected XYZ centers and matching 3x3 spatial covariances")
    if not np.isfinite(nsigma) or nsigma <= 0:
        raise ValueError("nsigma must be finite and positive")
    if not np.isfinite(center).all() or not np.isfinite(covariance).all():
        raise ValueError("Spatial Gaussian parameters must be finite")
    if not np.allclose(covariance, covariance.swapaxes(-1, -2), rtol=1e-12, atol=1e-12):
        raise ValueError("Spatial covariance must be symmetric")
    eigenvalues, rotation = np.linalg.eigh(covariance)
    if np.any(eigenvalues <= 0):
        raise ValueError("Spatial covariance must be positive definite")
    axis2 = nsigma**2 * eigenvalues
    axes = np.sqrt(axis2)
    mean = np.einsum("nji,nj->ni", rotation, center)
    c = axes * mean
    cnorm = np.linalg.norm(c, axis=1)

    # Nearest point: u_i = -a_i*m_i/(a_i^2+t), t >= 0.
    low, high = np.zeros(len(center)), cnorm.copy()
    for _ in range(64):
        mid = (low + high) / 2
        outside = np.sum((c / (axis2 + mid[:, None])) ** 2, axis=1) > 1
        low = np.where(outside, mid, low)
        high = np.where(outside, high, mid)
    nearest = np.linalg.norm(mean * low[:, None] / (axis2 + low[:, None]), axis=1)
    nearest[np.sum(mean**2 / axis2, axis=1) <= 1] = 0

    # Farthest point: t >= max(a_i^2); bisect delta = t-max(a_i^2)
    # to retain accuracy near a pole. At a hard case delta tends to zero.
    gap = axis2[:, -1, None] - axis2
    low, high = np.zeros(len(center)), cnorm.copy()
    for _ in range(64):
        mid = (low + high) / 2
        denominator = gap + mid[:, None]
        u = np.divide(c, denominator, out=np.zeros_like(c), where=denominator > 0)
        u[(denominator == 0) & (c != 0)] = np.inf
        outside = np.sum(u**2, axis=1) > 1
        low = np.where(outside, mid, low)
        high = np.where(outside, high, mid)
    denominator = gap + high[:, None]
    u = np.divide(c, denominator, out=np.zeros_like(c), where=denominator > 0)
    remaining = np.maximum(0, 1 - np.sum(u**2, axis=1))
    u[:, -1] = np.where(c[:, -1] < 0, -1, 1) * np.sqrt(u[:, -1] ** 2 + remaining)
    farthest = np.linalg.norm(mean + axes * u, axis=1)
    padding = 1e-12 * (np.linalg.norm(center, axis=1) + axes[:, -1] + 1)
    bounds = np.column_stack((np.maximum(0, nearest - padding), farthest + padding))
    return bounds[0] if single else bounds


def apply_spatial_distance_bounds(models):
    """Assign the same outer 3-sigma XYZ distance envelope to each component."""
    names = np.char.strip(np.asarray(models["NAME"]).astype(str))
    group_names, groups = np.unique(names, return_inverse=True)
    association = names != "FIELD"
    bounds = spatial_component_distance_bounds(
        np.asarray(models["CENTER_VEC"])[association, :3],
        np.asarray(models["COVARIANCE_MATRIX"])[association, :3, :3],
    )

    # Keep every component of an eligible association in the likelihood.
    lower = np.full(len(group_names), np.inf)
    upper = np.full(len(group_names), -np.inf)
    np.minimum.at(lower, groups[association], bounds[:, 0])
    np.maximum.at(upper, groups[association], bounds[:, 1])
    lower[group_names == "FIELD"] = 0.0
    upper[group_names == "FIELD"] = np.inf
    models["DISTANCE_MIN"] = lower[groups]
    models["DISTANCE_MAX"] = upper[groups]


def observed_distance_bounds(distance, uncertainty):
    """Expand the target's 3-sigma distance interval as in the local runner."""
    if any(value is None or not math.isfinite(value) or value <= 0
           for value in (distance, uncertainty)):
        return 0.0, 250.0
    minimum = max(0.0, 0.9 * (distance - 3.0 * uncertainty) - 10.0)
    maximum = max(75.0, 1.1 * (distance + 3.0 * uncertainty) + 10.0)
    return minimum, maximum
