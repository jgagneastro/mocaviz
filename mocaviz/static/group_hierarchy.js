import {buildBranches, pathTo} from "./Branches.mjs";
import {chart, colour} from "./Sunburst.mjs";

const language = document.documentElement.lang;
const fr = language === "fr";
const t = (en,french) => fr ? french : en;
const all = t("All groups","Tous les groupes");
const number = n => n.toLocaleString(language);
const $ = id => document.getElementById("gh-"+id);
const input = $("aid-search");
const trail = document.querySelector(".branch-trail");
const centre = document.querySelector(".branch-centre");
const canvas = $("plot").querySelector("canvas");
const base = new URL("../",import.meta.url);
const site = "https://mocadb.ca/"+language;
const rootId = "ALL";
const clean = s => String(s ?? "").trim();
const normalize = s => clean(s).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
  .replace(/β/g,"beta").replace(/α/g,"alpha").replace(/γ/g,"gamma").replace(/[\s._-]+/g,"");
const aid = row => clean(row.original_aid || row.aid || row.id);
const distance = row => row.avg_dist!=null && Number.isFinite(+row.avg_dist)
  ? (+row.avg_dist).toLocaleString(language,{maximumFractionDigits:1})+" pc" : "";
const age = row => row.age_myr ? String(row.age_myr).replaceAll("+/-","±")+" "+t("Myr","Ma") : "";
const element = (tag,text) => {
  const e = document.createElement(tag);
  if (text!=null) e.textContent = text;
  return e;
};
function button(label,fn) {
  const e = element("button",label);
  e.type = "button";
  e.onclick = fn;
  return e;
}
let catalog, path = [];
const diagram = chart(canvas,document.querySelector(".branch-tip"),centre,
  document.querySelector(".branch-motion"),select,slice=>{
    const row = record(slice.path);
    return [[slice.node.id,row.name].filter(Boolean).join(" · "),
      [age(row),distance(row)].filter(Boolean).join(" · "),row.alternate_names?.slice(0,100)].filter(Boolean).join("\n");
  });

// The catalogue can contain several display IDs for one group (overlap or
// different parents). Keep the metadata per edge but draw the physical IDs.
function build(data) {
  const records = new Map(), byId = new Map(), edges = new Map();
  for (const r of data.rows) {
    const id = aid(r);
    byId.set(r.id,r);
    if (!records.has(id) || records.get(id).synthetic) records.set(id,r);
  }
  const groups = [], links = [], indices = new Map();
  for (const [id,row] of records) {
    if (id===rootId) continue;
    indices.set(id,groups.length);
    groups.push([id,row.name||"",row.physical_nature||"",+row.suboptimal_grouping]);
  }
  for (const row of data.rows) {
    const id = aid(row), parent = row.parent_id;
    if (!indices.has(parent) || !indices.has(id) || parent===id) continue;
    const key = parent+"\0"+id;
    if (edges.has(key)) continue;
    edges.set(key,row);
    links.push([indices.get(parent),indices.get(id),+row.partial_subgroup_overlap | (+row.complete_parent_overlap<<1)]);
  }
  const {nodes,roots} = buildBranches({groups,links});
  if (!roots.length) throw Error(t("No hierarchy available.","Aucune hiérarchie disponible."));
  const lookup = new Map();
  for (const node of nodes) {
    const row = records.get(node.id);
    node.search = normalize([node.id,node.name,row.alternate_names].join(" "));
    lookup.set(node.id.toLowerCase(),node);
  }
  return {nodes,roots,lookup,records,byId,edges,descendants:data.descendants||{}};
}
function record(chain) {
  if (!chain.length) return catalog.records.get(rootId);
  const id = chain.at(-1).id;
  return catalog.edges.get(chain.at(-2)?.id+"\0"+id) || catalog.records.get(id);
}
function pathFor(value,route="") {
  if (clean(value).toUpperCase()===rootId) return [];
  const row = catalog.byId.get(value);
  const group = catalog.lookup.get((row ? aid(row) : value).toLowerCase());
  if (!group) return null;
  if (route) {
    const chain = route.split("/").map(id=>catalog.lookup.get(id.toLowerCase()));
    if (chain.at(-1)===group && chain.every((n,i)=>n && (i ? n.parents.has(chain[i-1]) : !n.parents.size))) return chain;
  }
  const parent = row && catalog.lookup.get(clean(row.parent_id).toLowerCase());
  return parent && group.parents.has(parent) ? [...pathTo(parent),group] : pathTo(group);
}
function readPath() {
  const p = new URLSearchParams(location.search);
  return pathFor(p.get("node") || p.get("asso") || p.get("aid") || p.get("moca_aid") || rootId,p.get("path"))
    || (p.get("asso") && pathFor(p.get("asso"))) || [];
}
function sync(row) {
  const u = new URL(location.href);
  for (const k of ["node","asso","aid","moca_aid","path"]) u.searchParams.delete(k);
  if (path.length) {
    u.searchParams.set("asso",aid(row));
    if (row.id!==aid(row)) u.searchParams.set("node",row.id);
    if (path.length>1) u.searchParams.set("path",path.map(n=>n.id).join("/"));
  }
  history.replaceState(history.state,"",u);
}
function search() {
  if (!catalog) return;
  const term = normalize(input.value);
  const direct = pathFor(clean(input.value));
  if (direct) return select(direct);
  const hit = term && catalog.nodes.find(n=>normalize(n.id)===term) ||
    term && catalog.nodes.find(n=>n.search.includes(term));
  if (hit) return select(pathTo(hit));
  input.setCustomValidity(t("Choose an association from the list.","Choisissez une association dans la liste."));
  input.reportValidity();
}
function breadcrumbs() {
  trail.replaceChildren(button(all,()=>select([])));
  path.forEach((n,i)=>{
    const separator = element("span","›");
    separator.setAttribute("aria-hidden","true");
    trail.append(separator,button(n.id,()=>select(path.slice(0,i+1))));
  });
  trail.lastElementChild.setAttribute("aria-current","location");
  const group = path.at(-1);
  centre.replaceChildren(element("strong",group?.id || number(catalog.nodes.length)),
    element("span",group ? t("Go up","Remonter") : t("groups","groupes")));
  centre.disabled = !group;
  centre.onclick = ()=>select(path.slice(0,-1));
}
function list(items,ancestors,leaf) {
  const target = $("groups");
  const fragment = document.createDocumentFragment();
  for (const [i,n] of items.entries()) {
    const b = button("",()=>select([...ancestors,n]));
    b.style.setProperty("--branch",colour(i));
    b.title = [n.id,n.name].filter(Boolean).join(" · ");
    b.append(element("strong",n.id),element("span",n.name || window.mocaText(n.type)));
    if (n.children.length) b.append(element("small",number(n.children.length)));
    if (leaf===n) b.setAttribute("aria-current","true");
    b.onpointerenter = b.onfocus = ()=>diagram.highlight(n);
    b.onpointerleave = b.onblur = ()=>diagram.highlight(null);
    fragment.append(b);
  }
  target.replaceChildren(fragment);
  target.scrollTop = 0;
}
function select(next,animate=true) {
  path = next;
  const group = path.at(-1), leaf = group && !group.children.length ? group : null;
  const ancestors = leaf ? path.slice(0,-1) : path;
  const items = ancestors.at(-1)?.children || catalog.roots;
  const row = record(path);
  input.setCustomValidity("");
  input.value = group?.id || "";
  breadcrumbs();
  diagram.render(items,ancestors,leaf,animate);
  list(items,ancestors,leaf);
  renderInfo(row,group,items,leaf);
  sync(row);
}
function renderInfo(row,group,items,leaf) {
  const id = group?.id || rootId;
  const children = group ? group.children : catalog.roots;
  const descendants = group ? catalog.descendants[id] || [] : [];
  const ids = group ? Array.from(new Set([id,...descendants])) : [];
  const title = group ? [id,row.name && row.name!==id && row.name].filter(Boolean).join(" · ") : all;
  const direct = t("Direct subgroups","Sous-groupes directs");
  const subtitle = leaf ? t("Related groups","Groupes voisins") : group ? direct : t("Top-level groups","Groupes principaux");
  const heading = $("list-heading").querySelector(".mv-fold") || $("list-heading");
  heading.textContent = subtitle+" · "+number(items.length);
  $("selected-summary").replaceChildren(element("strong",group ? id : all),
    element("span",group ? row.name : number(catalog.nodes.length)+t(" groups"," groupes")));
  const stats = [[children.length,direct]];
  if (group) stats.push([descendants.length,t("Descendants","Descendants")],[ids.length,t("Groups on XYZ map","Groupes sur la carte XYZ")]);
  $("branch-stats").replaceChildren(...stats.map(([n,name])=>{
    const div = element("div");
    div.append(element("strong",number(n)),element("span",name));
    return div;
  }));
  $("parents").replaceChildren();
  if (group?.parents.size>1) {
    $("parents").append(element("strong",t("Parents","Groupes parents")));
    for (const parent of group.parents.keys()) $("parents").append(button(parent.id,()=>select(pathTo(parent))));
  }
  $("summary").textContent = group ? title : number(catalog.nodes.length)+t(" groups"," groupes");
  $("hint").textContent = group ? t("Select the centre to go up one level.","Cliquez au centre pour remonter d’un niveau.")
    : t("Choose a sector. Wider sectors contain more groups.","Choisissez un secteur. Les secteurs plus larges contiennent plus de groupes.");
  $("detail-title").textContent = title;
  $("detail-subtitle").textContent = path.length>1 ? t("Parent group · ","Groupe parent · ")+path.at(-2).id : "";
  const details = $("details");
  details.replaceChildren();
  if (group) {
    const flags = [];
    if (+row.partial_subgroup_overlap) flags.push(t("Partial subgroup overlap","Chevauchement partiel"));
    if (+row.complete_parent_overlap) flags.push(t("Complete parent overlap","Chevauchement complet du groupe parent"));
    const dl = element("dl");
    dl.className = "group-hierarchy-fields";
    const fields = [
      [t("Other names","Autres noms"),row.alternate_names],
      [t("Physical nature","Nature physique"),row.physical_nature],
      [t("Age","Âge"),[age(row),row.age_ref].filter(Boolean).join(" · ")],
      [t("Average distance","Distance moyenne"),distance(row)],
      [t("Branch","Branche"),row.branch],
      [t("Members","Membres"),row.nobj!=null && number(+row.nobj)],
      [t("Suboptimal grouping","Regroupement sous-optimal"),+row.suboptimal_grouping?t("Yes","Oui"):t("No","Non")],
      [t("Overlap","Chevauchement"),flags.join(" · ")],
      [t("Relationship comments","Notes sur la relation"),row.relationship_comments],
      [t("Comments","Commentaires"),row.comments]
    ];
    for (const [label,value] of fields) {
      if (!value) continue;
      const field = element("div");
      field.className = "group-hierarchy-field";
      field.append(element("dt",label),element("dd",String(value).replaceAll("+/-","±")));
      dl.append(field);
    }
    details.append(dl);
  }
  if (children.length) {
    const chips = element("div");
    chips.className = "gh-chip-list";
    chips.setAttribute("data-raw","");
    for (const child of children) {
      const b = button(child.id,()=>select([...path,child]));
      b.className = "gh-chip";
      b.title = child.name;
      chips.append(b);
    }
    details.append(element("strong",direct+" · "+number(children.length)),chips);
  }
  setLinks(group?.id,ids);
}

function setLinks(id,ids) {
  const report = $("report-link"), xyz = $("xyz-link"), members = $("members-link");
  for (const a of [report,xyz,members]) {
    if (id) a.removeAttribute("aria-disabled");
    else {
      a.removeAttribute("href");
      a.setAttribute("aria-disabled","true");
    }
  }
  if (!id) return;
  report.href = site+"/search/results?"+new URLSearchParams({"search-type":"association","search-query":id});
  const u = new URL("xyz",base);
  u.search = new URLSearchParams({lang:language,axes:"xyz",asso:ids.join(","),mtid:"BF,HM,CM"});
  xyz.href = u.href;
  const query = "SELECT sam.* FROM summary_all_members sam LEFT JOIN moca_membership_types mmt "+
    "ON (mmt.moca_mtid=sam.moca_mtid) WHERE sam.moca_aid='"+id.replaceAll("'","''")+
    "' ORDER BY mmt.level DESC,sam.sptn ASC";
  members.href = site+"/query?"+new URLSearchParams({query});
}

function exportChart() {
  const png = document.createElement("canvas");
  png.width = png.height = canvas.width;
  const ctx = png.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,png.width,png.height);
  ctx.drawImage(canvas,0,0);
  const label = path.at(-1)?.id || all;
  ctx.fillStyle = "#10233e";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "600 "+Math.round(png.width*.035)+"px Inter,system-ui";
  ctx.fillText(label,png.width/2,png.height/2,png.width*.245);
  const filename = "mocadb_hierarchy_"+(path.at(-1)?.id || rootId)+".png";
  png.toBlob(blob=>{
    if (!blob) return;
    const a = element("a");
    a.download = filename;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  });
}

async function load(clear=false) {
  $("plot-loader").classList.add("is-visible");
  $("reload").disabled = $("clear-cache").disabled = true;
  $("status").className = "status loading";
  $("status").textContent = t("Loading group hierarchy","Chargement de la hiérarchie");
  try {
    if (clear) {
      const response = await fetch(new URL("api/group-hierarchy/cache/clear",base),{method:"POST"});
      if (!response.ok) throw Error("HTTP "+response.status);
    }
    const response = await fetch(new URL("api/group-hierarchy/catalog",base));
    if (!response.ok) throw Error("HTTP "+response.status);
    const data = await response.json();
    if (!data.rows?.length) throw Error(t("No groups found","Aucun groupe trouvé"));
    catalog = build(data);
    $("aid-options").replaceChildren(...catalog.nodes.slice().sort((a,b)=>a.id.localeCompare(b.id)).map(n=>{
      const option = element("option");
      option.value = n.id;
      option.label = n.name || n.id;
      return option;
    }));
    select(readPath(),false);
    $("png").disabled = false;
    $("status").className = "status";
    $("status").textContent = number(catalog.nodes.length)+t(" groups"," groupes")+" · "+
      number(catalog.edges.size)+t(" relationships"," relations");
  } catch (error) {
    $("status").className = "status error";
    $("status").textContent = t("Could not load groups. ","Chargement impossible. ")+error.message;
    console.error(error);
  } finally {
    $("plot-loader").classList.remove("is-visible");
    $("reload").disabled = $("clear-cache").disabled = false;
  }
}

trail.setAttribute("aria-label",t("Group hierarchy","Hiérarchie des groupes"));
canvas.setAttribute("aria-label",t("Group hierarchy","Hiérarchie des groupes"));
document.querySelector(".gh-animate span").textContent = t("Animate zoom","Animer le zoom");
$("root").textContent = all;
$("report-link").textContent = t("MOCAdb report","Rapport MOCAdb");
$("xyz-link").textContent = t("XYZ map","Carte XYZ");
$("members-link").textContent = t("Member query","Requête des membres");
$("png").title = t("Download the sunburst","Télécharger le diagramme");
$("png").onclick = exportChart;
$("center").onclick = search;
$("root").onclick = ()=>{ if (catalog) select([]); };
input.oninput = ()=>input.setCustomValidity("");
input.onkeydown = e=>{ if (e.key==="Enter") { e.preventDefault(); search(); } };
$("reload").onclick = ()=>load();
$("clear-cache").onclick = ()=>load(true);
load();
