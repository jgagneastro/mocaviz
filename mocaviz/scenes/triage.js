export const fitKey = key => key;
export const flagNote = () => '';
export const defaultKey = (sets, query) =>
  (sets.find(s => s.key === query) || sets.find(s => s.adopted) || sets[0]).key;
export const releaseGuide = 'The star overlay uses visible BSMDID 23 reference stars matched by association ID. Their measurements and RVs can differ from the training data. Unavailable correlations are treated as zero. The model supplies a conditional distance draw and, in orbit mode, a velocity draw.';
