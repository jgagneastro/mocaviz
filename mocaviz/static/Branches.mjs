// Keep one identity for each association, but retain its path on every sector.
// A subgroup may be shared by two larger associations.
export function buildBranches({groups, links}) {
  const nodes = groups.map(([id,name,type,flag]) => ({
    id,name,type,flag,children:[],parents:new Map()
  }));
  for (const [parent,child,overlap] of links) {
    const p = nodes[parent], c = nodes[child];
    if (p === c || c.parents.has(p)) continue;
    p.children.push(c);
    c.parents.set(p,overlap);
  }
  function measure(node) {
    if (node.weight) return node.weight;
    // Ignore a back edge if a malformed relationship closes a cycle.
    node.visiting = true;
    node.children = node.children.filter(child => {
      if (!child.visiting) return true;
      child.parents.delete(node);
      return false;
    });
    node.weight = 1 + node.children.reduce((sum,child) => sum + measure(child),0);
    node.visiting = false;
    return node.weight;
  }
  const bySize = (a,b) => b.weight-a.weight || a.id.localeCompare(b.id);
  for (const node of nodes) measure(node);
  for (const node of nodes) node.children.sort(bySize);
  const roots = nodes.filter(n => !n.parents.size).sort(bySize);
  return {nodes,roots};
}

export function pathTo(node) {
  const path = [];
  while (node) {
    path.push(node);
    node = node.parents.keys().next().value;
  }
  return path.reverse();
}

// Only draw the first three rings below the current focus. Angular widths
// count branch entries, not the number of stars. Deeper levels open on click.
export function sectors(children, ancestors) {
  const result = [];
  function split(siblings, path, start, span, depth, colour) {
    const total = siblings.reduce((sum,g) => sum+g.weight,0);
    for (const [i,node] of siblings.entries()) {
      const angle = span * node.weight / total;
      const sector = {node,path:[...path,node],start,end:start+angle,depth,colour:colour ?? i};
      result.push(sector);
      if (depth < 2 && node.children.length) {
        split(node.children,sector.path,start,angle,depth+1,sector.colour);
      }
      start += angle;
    }
  }
  split(children,ancestors,0,2*Math.PI,0);
  const rings = 1 + result.reduce((max,s) => Math.max(max,s.depth),0);
  for (const s of result) {
    s.inner = s.depth/rings;
    s.outer = (s.depth+1)/rings;
  }
  return result;
}

// Match the entire path because a group can occur in several branches.
// Project each ring into the other's coordinates once, before animation.
// Radii run from 0 at the centre button to 1 at the outer edge.
export function zoomTargets(from, to) {
  const back = from.path.length > to.path.length;
  const [wide, detail] = back ? [to,from] : [from,to];
  const pivot = wide.slices.find(s => s.path.length === detail.path.length &&
    s.path.every((node,i) => node === detail.path[i]));
  if (!pivot) return null; // A search or long jump may have no visible common sector.

  const turn = Math.PI*2;
  const scale = (pivot.end-pivot.start)/turn;
  const expand = angle => Math.min(turn, Math.max(0, (angle-pivot.start)/scale));
  const collapse = angle => pivot.start + angle*scale;
  const project = (slices, angle, offset, band) => slices.map(s => ({
    start: angle(s.start), end: angle(s.end),
    inner: (s.depth+offset)*band, outer: (s.depth+offset+1)*band
  }));
  const expanded = project(wide.slices,expand,-pivot.depth-1,detail.slices[0].outer);
  const collapsed = project(detail.slices,collapse,pivot.depth+1,wide.slices[0].outer);
  return back ? {exit:collapsed, enter:expanded} : {exit:expanded, enter:collapsed};
}
