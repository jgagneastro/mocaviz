"""Read and project the separate Gaia DR4 CCD astrometry series."""

import math

import numpy as np
from astropy.time import Time


GAIA_EPOCH_SQL = """
    SELECT s.series_id, CAST(s.gaia_dr4_id AS CHAR) AS gaia_dr4_id, s.product,
           CAST(s.source_id AS CHAR) AS source_id, s.bandpass, s.time_scale, s.time_origin_jd,
           CAST(e.transit_id AS CHAR) AS transit_id, e.ccd_index,
           CAST(e.obs_time_tcb_ns AS CHAR) AS obs_time_tcb_ns, e.obs_time_bary_corr_ns,
           e.ra0_deg, e.dec0_deg, e.scan_pos_angle_deg, e.zeta_deg,
           e.centroid_pos_al_mas, e.centroid_pos_ac_mas, e.calculated_pos_ac_mas,
           e.centroid_pos_error_al_mas, e.centroid_pos_error_ac_mas, e.agis_source_excess_noise_mas,
           e.parallax_factor_al, e.parallax_factor_ac, e.ipd_error_al_mas, e.ipd_error_ac_mas,
           e.used_by_agis_al, e.used_by_agis_ac, e.blended, e.multipeak, e.g_class, e.gates,
           e.transit_acq_flags, e.transit_proc_flags, e.ccd_proc_flags
    FROM cat_gaiadr4_epoch_astrometry_series s
    JOIN data_gaia_dr4_epoch_astrometry e USING (series_id)
    JOIN moca_objects mo ON mo.moca_oid=s.moca_oid AND mo.ignored=0
    WHERE s.moca_oid=:oid
      AND (:management=1 OR (s.is_public=1 AND s.rls='public' AND mo.is_public=1 AND mo.rls='public'))
    ORDER BY e.obs_time_tcb_ns,s.product,e.transit_id,e.ccd_index
"""

MAS_TO_RAD = math.pi / (180 * 3_600_000)
NS_PER_DAY = 86_400_000_000_000


def _finite(*values):
    return all(value is not None and math.isfinite(value) for value in values)


def display_projection(row):
    """Invert the Gaia tangent plane and retain the provenance of the AC axis."""
    ra0, dec0, angle, along = (
        row[key] for key in ("ra0_deg", "dec0_deg", "scan_pos_angle_deg", "centroid_pos_al_mas")
    )
    measured_ac = row["centroid_pos_ac_mas"]
    across = measured_ac if measured_ac is not None else row["calculated_pos_ac_mas"]
    # The published product includes some grossly invalid centroid offsets.
    if not _finite(ra0, dec0, angle, along, across) or abs(along) > 60_000 or abs(across) > 60_000:
        return {}
    if not (0 <= ra0 <= 360 and -90 <= dec0 <= 90):
        return {}
    sin_scan, cos_scan = math.sin(math.radians(angle)), math.cos(math.radians(angle))
    east = (along * sin_scan - across * cos_scan) * MAS_TO_RAD
    north = (along * cos_scan + across * sin_scan) * MAS_TO_RAD
    sin_dec, cos_dec = math.sin(math.radians(dec0)), math.cos(math.radians(dec0))
    denom = cos_dec - north * sin_dec
    result = {
        "display_ra_deg": (ra0 + math.degrees(math.atan2(east, denom))) % 360,
        "display_dec_deg": math.degrees(math.atan2(sin_dec + north * cos_dec, math.hypot(east, denom))),
        "display_ac_kind": "measured" if measured_ac is not None else "calculated",
    }
    factor_al, factor_ac = row["parallax_factor_al"], row["parallax_factor_ac"]
    if _finite(factor_al, factor_ac):
        result.update(
            display_parallax_east=factor_al * sin_scan - factor_ac * cos_scan,
            display_parallax_north=factor_al * cos_scan + factor_ac * sin_scan,
        )
    return result


def prepare_gaia_epochs(rows):
    if not rows:
        return []
    # The browser uses UTC Julian year for its time axis. Keep exact native identifiers
    # and the original uncorrected TCB event time as decimal strings for export.
    tcb = [row for row in rows if row["time_scale"].upper() == "TCB"]
    if tcb:
        split = [divmod(int(row["obs_time_tcb_ns"]), NS_PER_DAY) for row in tcb]
        jd = np.array([row["time_origin_jd"] + day for row, (day, _) in zip(tcb, split)])
        fractions = np.array([ns / NS_PER_DAY for _, ns in split])
        utc_years = Time(jd, fractions, format="jd", scale="tcb").utc.jyear
        for row, year in zip(tcb, utc_years):
            row["epoch_utc_jyear"] = float(year)
            row.update(display_projection(row))
    return rows
