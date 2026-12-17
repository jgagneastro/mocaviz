export const modelMax=10**(1+18.875/5), measuredMax=20385.832930873734;
export const bayScale=250, bayWarp=Math.asinh(modelMax/bayScale);
// Final binary32 boundary of the 516-shell Edenhofer v1.0.2 release.
export const joinPc=1248.10009765625;
export const extended=key=>key==='bayestar'||key==='combined';
