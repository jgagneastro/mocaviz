"""Foreground extinction at the measured SPHEREx wavelengths.

Gordon et al. (2023, ApJ 950, 86), doi:10.3847/1538-4357/accb59.
At R(V)=3.1 the slope term vanishes. Use the optical and IR intercepts
with the V renormalization of dust_extinction 1.7, without a runtime
dependency on its Astropy models. Wavelength arguments here are in microns.
"""
import numpy as np

LAW = "G23"
RV = 3.1
MAX_AV = 50.0
VERSION = f"{LAW}_RV{RV}_profile_v1"


def parameters(av):
    return {"av": float(av), "rv": RV, "reddening_law": LAW, "av_at_limit": bool(av >= MAX_AV)}


def _transition(t):
    t = np.clip(t, 0., 1.)
    return t * t * (3 - 2 * t)


def _drude(x, amplitude, center, width, asymmetry=0.):
    if asymmetry:
        width = 2 * width / (1 + np.exp(asymmetry * (x - center)))
    return amplitude / (1 + ((x - center**2 / x) / width)**2)


def extinction_ratio(wave_um):
    """A(lambda)/A(V), including the optical/IR blend and silicate wings."""
    w = np.asarray(wave_um, float)
    if not np.all((w >= 0.33) & (w <= 32.)):
        raise ValueError("SPHEREx extinction requires wavelengths in 0.33–32 µm.")
    x = 1 / w
    optical = np.polynomial.polynomial.polyval(x, [-.35848, .7122, .08746, -.05403, .00674])
    optical += (_drude(x, .03893, 2.288, .243) + _drude(x, .02965, 2.054, .179)
                + _drude(x, .01747, 1.587, .243))
    pivot = 4.30578
    blend = _transition(.5 + (w - pivot) / 4.78338)
    infrared = .38526 * w**-1.68467 * (1 - blend + blend * (w / pivot)**(1.68467 - .78791))
    infrared += (_drude(w, .06652, 9.8434, 2.21205, -.24703)
                 + _drude(w, .0267, 19.58294, 17., -.27))
    weight = _transition((w - .9) / .2)
    return ((1 - weight) * optical + weight * infrared) / .9854


def transmission(wave_um, av):
    """Multiply the intrinsic model by this factor. Never rescale the data."""
    return 10. ** (-.4 * av * extinction_ratio(wave_um))


def profile_av(wave_um, models, loss):
    """Profile the positive scale at each trial A(V), separately per template.

    Start with a global sweep because robust rejection can create local minima.
    Include both endpoints and retain the best previous value during refinement.
    Bound the temporary trial matrices for spectra with repeated measurements.
    """
    k = -.4 * np.log(10.) * extinction_ratio(wave_um)
    av = np.zeros(len(models))
    if len(k) < 3 or np.ptp(k) < 1.e-6:
        return av
    coarse = np.arange(0., MAX_AV + 1, 2.)
    batch = max(1, 200000 // (len(k) * len(coarse)))
    for start in range(0, len(models), batch):
        m = models[start:start + batch, None, :]
        grid = np.broadcast_to(coarse, (len(m), len(coarse)))
        rows = np.arange(len(m))
        for level in range(6):
            scores = loss(m * np.exp(grid[:, :, None] * k))
            center = grid[rows, scores.argmin(axis=1)]
            # Clipping keeps zero in the search even when the best coarse
            # value is on a boundary. The final spacing is 0.002 mag.
            delta = 2. / 4**(level + 1)
            grid = np.clip(center[:, None] + delta * np.arange(-4, 5), 0., MAX_AV)
        av[start:start + len(m)] = center
    return av


def attenuate_overlay(overlay, av):
    """Apply the screen *after* F_nu interpolation, just as in the fit."""
    overlay["av"] = float(av)
    if av:
        for prefix in ("", "curve_"):
            values = np.asarray(overlay[prefix + "flux"])
            overlay[prefix + "flux"] = (values * transmission(overlay[prefix + "wavelength_um"], av)).tolist()
