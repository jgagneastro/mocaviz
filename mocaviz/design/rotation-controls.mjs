// Use the existing checkboxes as the on/off indicator in both linked panels.
export function labelRotation(input,running) {
  if(!input)return;
  const fr=document.documentElement.lang==='fr';
  const start=fr?'Lancer la rotation':'Start rotation';
  const pause=fr?'Suspendre la rotation':'Pause rotation';
  input.checked=running;
  input.parentElement.title=running?pause:start;
  input.parentElement.lastChild.textContent=' '+(running?(fr?'Rotation automatique':'Auto rotate'):start);
}

export function orbitControls(container,motion,onZoom) {
  const box=document.createElement('div');
  box.className='mv-orbit';
  box.innerHTML='<label><input type="checkbox"> <span></span></label><label><input type="checkbox" checked> '+
    (document.documentElement.lang==='fr'?'Zoom à la molette':'Wheel zoom')+'</label>';
  const [auto,wheel]=box.querySelectorAll('input');
  auto.onchange=()=>motion.setAuto(auto.checked);
  wheel.onchange=()=>onZoom(wheel.checked);
  labelRotation(auto,motion.automatic);
  container.prepend(box);
  return {box,auto,wheel};
}
