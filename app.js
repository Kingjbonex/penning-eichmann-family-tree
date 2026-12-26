/* ==========================================================================
   Penning & Eichmann — Interactive Family Lineage Atlas Engine
   Zero-dependency, offline-capable static application
   ========================================================================== */

(function () {
  "use strict";

  const DATA = window.FAMILY_DATA;
  const PEOPLE = DATA.people;
  const BRANCHES = DATA.branches;
  const MARKERS = DATA.mapMarkers;
  const PLACE_NOTES = DATA.placeNotes;
  const ARCS = DATA.migrationArcs;
  const TIMELINE_EVENTS = DATA.timelineEvents;
  const HISTORICAL_ERAS = DATA.historicalEras;
  const CONFLICTS = DATA.conflicts;
  const COLLATERAL = DATA.collateralGroups;
  const DEAD_ENDS = DATA.deadEnds;
  const TOP_UNLOCKS = DATA.topUnlocks;

  const PEOPLE_BY_ID = new Map(PEOPLE.map((p) => [p.id, p]));
  const DEAD_ENDS_BY_ID = new Map(DEAD_ENDS.map((d) => [d.id, d]));
  const MARKERS_BY_ID = new Map(MARKERS.map((m) => [m.id, m]));

  const GEN_ROMAN = ["0", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
  const GEN_TITLES = [
    "Children",
    "Subject, Spouse & Siblings",
    "Parents",
    "Grandparents",
    "Great-Grandparents",
    "2nd Great-Grandparents",
    "3rd Great-Grandparents",
    "4th Great-Grandparents",
    "5th Great-Grandparents",
    "6th Great-Grandparents",
    "7th Great-Grandparents",
    "8th Great-Grandparents"
  ];
  const EUROPE_PLACE_IDS = new Set([
    "zirkwitz", "sellin", "kussin", "tybjerg", "gerzlow", "westersode", "bad-windsheim",
    "kirchheim-baden", "kappel-lolland", "fyresdal-telemark", "hurdal-buskerud",
    "zidderich-mecklenburg", "neuendorf-pommern", "aurich-ostfriesland", "norwich-england"
  ]);

  // ==================== APP STATE ====================
  const state = {
    view: "tree",
    theme: localStorage.getItem("pe-tree-theme") || "dark",
    lineFilter: "all",
    confFilter: "all",
    branchHighlight: null,
    showFrontiers: true,
    orientation: "horizontal", // "horizontal" | "vertical"
    selectedId: null,
    hoveredId: null,
    pinnedTraceId: null,

    // Tree camera
    cam: { x: 80, y: 80, scale: 0.82 },
    camAnim: null,
    suppressNextClick: false,
    layout: { nodes: new Map(), frontiers: [], edges: [], marriages: [], bounds: { w: 2600, h: 1600 }, genPositions: new Map() },

    // Fan chart
    fanRoot: "combined", // "combined" | "james-penning" | "stephanie-penning"
    fanMode: "adaptive", // "adaptive" | "ahnentafel"
    fanShowFrontiers: true,

    // Living History Timeline
    timelineSort: "birth", // "birth" | "gen" | "branch"
    scrubYear: 1936,
    timelineTimer: null,

    // Migration Atlas
    atlasRegion: "transatlantic", // "transatlantic" | "europe" | "america"
    selectedPlaceId: "zirkwitz",
    activeChapterIdx: 0,
    atlasTimer: null,

    // Command palette
    cmdOpen: false,
    cmdIndex: 0,
    cmdItems: [],

    // Research Frontier saved checkboxes
    resolvedLeads: loadResolvedLeads()
  };

  function loadResolvedLeads() {
    try {
      const raw = localStorage.getItem("pe-resolved-leads");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveResolvedLeads() {
    try {
      localStorage.setItem("pe-resolved-leads", JSON.stringify(state.resolvedLeads));
    } catch {}
  }

  // ==================== HELPERS ====================
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function branchColor(branchKey) {
    const b = BRANCHES[branchKey] || BRANCHES["penning-weber"];
    return state.theme === "light" ? b.lightColor : b.color;
  }

  function getLineageToRoot(personId) {
    const start = PEOPLE_BY_ID.get(personId);
    if (!start) return [];
    if (start.gen === 0) {
      const father = start.fatherId ? PEOPLE_BY_ID.get(start.fatherId) : null;
      const mother = start.motherId ? PEOPLE_BY_ID.get(start.motherId) : null;
      return [start, father, mother].filter(Boolean);
    }
    if (start.isSibling) {
      return [start];
    }
    const chain = [];
    let cur = start;
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.push(cur);
      cur = cur.childId ? PEOPLE_BY_ID.get(cur.childId) : null;
    }
    return chain; // [ancestor, ..., Gen 1 root]
  }

  function passesFilters(person) {
    if (state.lineFilter === "paternal" && person.line !== "paternal" && person.line !== "root") return false;
    if (state.lineFilter === "maternal" && person.line !== "maternal" && person.line !== "root") return false;
    if (state.lineFilter === "spouse" && person.line !== "spouse" && !(person.gen === 0 && person.motherId === "stephanie-penning")) return false;
    if (state.lineFilter === "pagel" && person.line !== "pagel" && person.id !== "greg-drewes") return false;
    if (state.lineFilter === "creed" && person.line !== "creed" && person.id !== "dawn-creed") return false;
    if (state.confFilter !== "all" && person.confidence !== state.confFilter) return false;
    if (state.branchHighlight && person.branch !== state.branchHighlight && person.branch !== "root") return false;
    return true;
  }

  function getPathIdSet(personId) {
    const p = PEOPLE_BY_ID.get(personId);
    if (!p) return new Set();
    if (p.isSibling) {
      const s = new Set([p.id]);
      if (p.fatherId) s.add(p.fatherId);
      if (p.motherId) s.add(p.motherId);
      return s;
    }
    return new Set(getLineageToRoot(personId).map((x) => x.id));
  }

  function estimateDeathForTimeline(p) {
    if (p.living) return 2026;
    if (p.deathYear) return p.deathYear;
    if (p.birthYear) return Math.min(2020, p.birthYear + 68);
    return 1900;
  }

  function estimateBirthForTimeline(p) {
    if (p.birthYear) return p.birthYear;
    if (p.id === "james-penning") return 1988;
    if (p.id === "mark-penning" || p.id === "cathy-eichmann") return 1959;
    return 1900;
  }

  function isAliveInYear(p, year) {
    if (p.living) {
      // Respect living privacy: don't claim exact birth years for living relatives
      return false;
    }
    const b = p.birthYear;
    const d = p.deathYear || (p.birthYear ? p.birthYear + 65 : null);
    if (!b || !d) return false;
    return year >= b && year <= d;
  }

  // ==================== THEME & NAVIGATION ====================
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("pe-tree-theme", theme); } catch {}
    // Re-render current views that use JS colors
    renderTree();
    if (state.view === "fan") renderFanChart();
    if (state.view === "timeline") renderTimeline();
    if (state.view === "atlas") renderAtlas();
  }

  function switchView(viewName) {
    if (!["tree", "fan", "timeline", "atlas", "chronicle"].includes(viewName)) return;
    stopTimelinePlay();
    stopAtlasPlay();
    state.view = viewName;

    document.querySelectorAll(".view-tab").forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    document.querySelectorAll(".view-pane").forEach((pane) => {
      pane.classList.toggle("active", pane.id === "view-" + viewName);
    });

    if (viewName === "tree") {
      requestAnimationFrame(() => updateMinimap());
    } else if (viewName === "fan") {
      renderFanChart();
    } else if (viewName === "timeline") {
      renderTimeline();
    } else if (viewName === "atlas") {
      renderAtlas();
    } else if (viewName === "chronicle") {
      renderChronicle();
    }
  }

  // ==================== VIEW 1: SPATIAL PEDIGREE TREE ====================
  function computeTreeLayout() {
    const isHoriz = state.orientation === "horizontal";
    const CARD_W = 242;
    const CARD_H = 86;
    const FRONTIER_W = 196;
    const FRONTIER_H = 62;

    const COL_STEP = isHoriz ? 308 : 268;
    const ROW_STEP = isHoriz ? 102 : 150;
    const PAD_X = 76;
    const PAD_Y = 146;

    const nodes = new Map();
    const frontiers = [];
    const edges = [];
    const marriages = [];

    // Recursive slot assignment so no two cards ever collide
    let cursor = 0;

    function assignSlot(personId, isFirstHalfBreak) {
      const p = PEOPLE_BY_ID.get(personId);
      if (!p) return 0;

      const hasParents = p.fatherId || p.motherId;
      let slot;

      if (hasParents) {
        const fSlot = p.fatherId ? assignSlot(p.fatherId, false) : null;
        if (personId === "james-penning") {
          cursor += 0.55; // breathing room between Paternal & Maternal halves
        }
        const mSlot = p.motherId ? assignSlot(p.motherId, false) : null;
        if (fSlot !== null && mSlot !== null) {
          slot = (fSlot + mSlot) / 2;
        } else {
          slot = fSlot !== null ? fSlot : mSlot;
        }
      } else {
        slot = cursor;
        cursor += 1;
      }

      const depth = p.gen; // Gen 0 = col 0 (children), Gen 1 = col 1 (James & Maren), Gen 9 = col 9
      let x, y;
      if (isHoriz) {
        x = PAD_X + depth * COL_STEP;
        y = PAD_Y + slot * ROW_STEP;
      } else {
        // Bottom-to-top vertical tree: Gen 0 at very bottom, Gen XI at top
        x = PAD_X + slot * COL_STEP;
        y = PAD_Y + (11 - p.gen) * ROW_STEP;
      }

      nodes.set(p.id, { person: p, x, y, w: CARD_W, h: CARD_H, slot });

      // Optional Research Frontier Ghost Node
      if (state.showFrontiers && p.brickWall && !hasParents) {
        const lead = DEAD_ENDS_BY_ID.get(p.brickWall);
        if (lead) {
          const fx = isHoriz ? x + COL_STEP : x + (CARD_W - FRONTIER_W) / 2;
          const fy = isHoriz ? y + (CARD_H - FRONTIER_H) / 2 : y - ROW_STEP + (CARD_H - FRONTIER_H) / 2;
          frontiers.push({
            id: "frontier-" + p.id,
            person: p,
            lead,
            x: fx,
            y: fy,
            w: FRONTIER_W,
            h: FRONTIER_H
          });
        }
      }

      return slot;
    }

    assignSlot("james-penning", false);
    cursor += 1.4; // clean architectural breathing room between James’s & Stephanie’s lineages
    assignSlot("stephanie-penning", false);
    cursor += 1.6; // breathing room for Dawn & Garry Creed Jr.’s wing
    assignSlot("garry-creed-jr", false);
    cursor += 1.8; // breathing room for Greg & Julie (Pagel) Drewes’s wing
    assignSlot("julie-pagel", false);

    // Place Sister Maren Penning cleanly right below James in Gen 1
    const jamesNode = nodes.get("james-penning");
    const stephNode = nodes.get("stephanie-penning");
    const garryNode = nodes.get("garry-creed-jr");
    const julieNode = nodes.get("julie-pagel");
    const maren = PEOPLE_BY_ID.get("maren-penning");
    if (jamesNode && maren) {
      const mx = isHoriz ? jamesNode.x : jamesNode.x + COL_STEP;
      const my = isHoriz ? jamesNode.y + ROW_STEP + 6 : jamesNode.y;
      nodes.set(maren.id, { person: maren, x: mx, y: my, w: CARD_W, h: CARD_H, slot: jamesNode.slot + 1 });
    }

    // Place Dawn (Drewes) Creed right beside Garry Creed Jr. in Gen 1
    const dawn = PEOPLE_BY_ID.get("dawn-creed");
    if (garryNode && dawn) {
      const dx = isHoriz ? garryNode.x : garryNode.x - COL_STEP;
      const dy = isHoriz ? garryNode.y - ROW_STEP - 6 : garryNode.y;
      nodes.set(dawn.id, { person: dawn, x: dx, y: dy, w: CARD_W, h: CARD_H, slot: garryNode.slot - 1 });
    }

    // Place Gregory "Greg" Drewes right beside Julie (Pagel) Drewes in Gen 1
    const greg = PEOPLE_BY_ID.get("greg-drewes");
    if (julieNode && greg) {
      const gx = isHoriz ? julieNode.x : julieNode.x - COL_STEP;
      const gy = isHoriz ? julieNode.y - ROW_STEP - 6 : julieNode.y;
      nodes.set(greg.id, { person: greg, x: gx, y: gy, w: CARD_W, h: CARD_H, slot: julieNode.slot - 1 });
    }

    // Helper to place a Gen 0 child group cleanly centered between two parents
    function placeChildGroup(childIds, parentA, parentB) {
      if (!parentA || !parentB) return;
      const midY = (parentA.y + parentB.y) / 2;
      const midX = (parentA.x + parentB.x) / 2;
      childIds.forEach((cid, idx) => {
        const cp = PEOPLE_BY_ID.get(cid);
        if (!cp) return;
        const offset = idx - (childIds.length - 1) / 2;
        const cx = isHoriz ? PAD_X : midX + offset * (CARD_W + 24);
        const cy = isHoriz ? midY + offset * 98 : Math.max(parentA.y, parentB.y) + ROW_STEP;
        nodes.set(cp.id, { person: cp, x: cx, y: cy, w: CARD_W, h: CARD_H, slot: idx });
      });
    }

    // Place Gen 0 Children groups cleanly in Column 0 / Bottom Row
    placeChildGroup(["hazel-penning", "leo-penning", "logan-penning", "sophie-penning"], jamesNode, stephNode);
    placeChildGroup(["bethany-creed", "kyle-creed", "tyler-creed", "hannah-creed"], nodes.get("dawn-creed"), garryNode);
    placeChildGroup(["sean-drewes", "daniel-drewes"], nodes.get("greg-drewes"), julieNode);

    // Build parent-child edges and marriage badges
    for (const [id, node] of nodes) {
      const p = node.person;
      const fNode = p.fatherId ? nodes.get(p.fatherId) : null;
      const mNode = p.motherId ? nodes.get(p.motherId) : null;

      if (fNode) {
        edges.push({ from: node, to: fNode, parentId: fNode.person.id, childId: p.id, branch: fNode.person.branch });
      }
      if (mNode) {
        edges.push({ from: node, to: mNode, parentId: mNode.person.id, childId: p.id, branch: mNode.person.branch });
      }
      if (!p.isSibling && p.gen > 0 && fNode && mNode && fNode.person.marriageYear) {
        const mx = isHoriz
          ? (node.x + node.w + fNode.x) / 2
          : (fNode.x + fNode.w / 2 + mNode.x + mNode.w / 2) / 2;
        const my = isHoriz
          ? (fNode.y + fNode.h / 2 + mNode.y + mNode.h / 2) / 2
          : (node.y + fNode.y + fNode.h) / 2;
        marriages.push({ x: mx, y: my, year: fNode.person.marriageYear, childId: p.id, fatherId: fNode.person.id, motherId: mNode.person.id });
      }
    }

    // Normalize coordinates so no node ever has negative x/y
    let minX = Infinity, minY = Infinity;
    for (const n of nodes.values()) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
    }
    const shiftX = minX < PAD_X ? PAD_X - minX : 0;
    const shiftY = minY < PAD_Y ? PAD_Y - minY : 0;
    if (shiftX || shiftY) {
      for (const n of nodes.values()) { n.x += shiftX; n.y += shiftY; }
      for (const f of frontiers) { f.x += shiftX; f.y += shiftY; }
      for (const m of marriages) { m.x += shiftX; m.y += shiftY; }
    }

    // Compute world bounds & gen anchor positions
    let maxX = 0, maxY = 0;
    const genPositions = new Map();
    for (const n of nodes.values()) {
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
      const g = n.person.gen;
      if (!genPositions.has(g)) genPositions.set(g, { minX: n.x, maxX: n.x + n.w, minY: n.y, maxY: n.y + n.h });
      else {
        const gp = genPositions.get(g);
        gp.minX = Math.min(gp.minX, n.x);
        gp.maxX = Math.max(gp.maxX, n.x + n.w);
        gp.minY = Math.min(gp.minY, n.y);
        gp.maxY = Math.max(gp.maxY, n.y + n.h);
      }
    }
    for (const f of frontiers) {
      maxX = Math.max(maxX, f.x + f.w);
      maxY = Math.max(maxY, f.y + f.h);
    }

    state.layout = {
      nodes,
      frontiers,
      edges,
      marriages,
      bounds: { w: maxX + 160, h: maxY + 140 },
      genPositions
    };
  }

  function bezierEdgePath(from, to, isHoriz) {
    if (isHoriz) {
      const x1 = from.x + from.w;
      const y1 = from.y + from.h / 2;
      const x2 = to.x;
      const y2 = to.y + to.h / 2;
      const midX = x1 + (x2 - x1) * 0.52;
      return `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
    } else {
      const x1 = from.x + from.w / 2;
      const y1 = from.y;
      const x2 = to.x + to.w / 2;
      const y2 = to.y + to.h;
      const midY = y1 + (y2 - y1) * 0.52;
      return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
    }
  }

  function renderTree() {
    computeTreeLayout();
    const { nodes, frontiers, edges, marriages, bounds, genPositions } = state.layout;
    const isHoriz = state.orientation === "horizontal";

    const world = document.getElementById("treeWorld");
    const svg = document.getElementById("treeSvg");
    const headersEl = document.getElementById("treeGenHeaders");
    const nodesEl = document.getElementById("treeNodes");

    world.style.width = bounds.w + "px";
    world.style.height = bounds.h + "px";
    svg.setAttribute("width", bounds.w);
    svg.setAttribute("height", bounds.h);

    // 1. Render SVG Edges
    let svgHtml = "";
    for (const e of edges) {
      const d = bezierEdgePath(e.from, e.to, isHoriz);
      const col = branchColor(e.branch);
      svgHtml += `<path class="tree-edge" data-child="${e.childId}" data-parent="${e.parentId}" data-color="${col}" d="${d}" />`;
    }
    // Frontier dotted edges
    for (const f of frontiers) {
      const parentNode = nodes.get(f.person.id);
      if (!parentNode) continue;
      const d = bezierEdgePath(parentNode, f, isHoriz);
      svgHtml += `<path class="tree-edge frontier-edge" data-frontier-of="${f.person.id}" d="${d}" />`;
    }
    // Marriage pills
    for (const m of marriages) {
      svgHtml += `
        <g class="marriage-group" data-child="${m.childId}" data-father="${m.fatherId}" data-mother="${m.motherId}">
          <rect class="marriage-pill" x="${m.x - 26}" y="${m.y - 10}" width="52" height="20" rx="10" />
          <text class="marriage-text" x="${m.x}" y="${m.y}">m.${m.year}</text>
        </g>
      `;
    }
    svgHtml += `<g id="treeFlowOverlay"></g>`;
    svg.innerHTML = svgHtml;

    // 2. Render Generation Column Headers (Gen 0 through Gen XI)
    let headersHtml = "";
    for (let g = 0; g <= 11; g++) {
      const gp = genPositions.get(g);
      if (!gp) continue;
      if (isHoriz) {
        headersHtml += `
          <div class="gen-col-header" style="left:${gp.minX}px; top:84px; width:242px;">
            <span class="gen-col-roman">GEN ${GEN_ROMAN[g]}</span>
            <span class="gen-col-label">${GEN_TITLES[g]}</span>
          </div>
        `;
      } else {
        headersHtml += `
          <div class="gen-col-header" style="left:16px; top:${gp.minY + 18}px; width:72px; border-bottom:0;">
            <span class="gen-col-roman">GEN ${GEN_ROMAN[g]}</span>
          </div>
        `;
      }
    }
    headersEl.innerHTML = headersHtml;

    // 3. Render Person Nodes & Frontier Nodes
    let nodesHtml = "";
    for (const [id, n] of nodes) {
      const p = n.person;
      const col = branchColor(p.branch);
      const isRoot = p.branch === "root";
      const yearsDisplay = p.living
        ? `<span class="node-living-tag">LIVING</span>`
        : `<span class="node-years">${escapeHtml(p.years || "")}</span>`;

      const conflictDot = p.conflict ? `<span class="node-dot conflict" title="Documented source conflict"></span>` : "";
      const confClass = p.confidence === "Confirmed" ? "confirmed" : "probable";

      nodesHtml += `
        <div class="person-node ${isRoot ? "is-root" : ""}" data-id="${p.id}" style="left:${n.x}px; top:${n.y}px; --node-color:${col};" role="button" tabindex="0" aria-label="${escapeHtml(p.name)}, ${escapeHtml(p.relationship)}">
          <div class="node-top">
            <span class="node-name">${escapeHtml(p.shortName)}</span>
            <span class="node-badges">
              ${conflictDot}
              <span class="node-dot ${confClass}" title="${escapeHtml(p.confidence)}"></span>
            </span>
          </div>
          <div class="node-mid">${escapeHtml(p.relationship)}</div>
          <div class="node-bottom">
            <span class="node-subline">${escapeHtml(p.subline)}</span>
            ${yearsDisplay}
          </div>
        </div>
      `;
    }

    for (const f of frontiers) {
      const resolved = !!state.resolvedLeads[f.lead.id];
      nodesHtml += `
        <div class="frontier-node" data-frontier-person="${f.person.id}" style="left:${f.x}px; top:${f.y}px;" role="button" tabindex="0">
          <span class="frontier-kicker">${resolved ? "✓ Marked Unlocked" : "Research Frontier →"}</span>
          <span class="frontier-title">${escapeHtml(f.lead.recordsNeeded[0])}</span>
        </div>
      `;
    }

    nodesEl.innerHTML = nodesHtml;

    // Attach node events
    nodesEl.querySelectorAll(".person-node").forEach((el) => {
      const id = el.dataset.id;
      el.addEventListener("mouseenter", () => {
        state.hoveredId = id;
        updateTreeVisualStates();
      });
      el.addEventListener("mouseleave", () => {
        state.hoveredId = null;
        updateTreeVisualStates();
      });
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.suppressNextClick) {
          state.suppressNextClick = false;
          return;
        }
        openDossier(id);
      });
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openDossier(id);
        }
      });
    });

    nodesEl.querySelectorAll(".frontier-node").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.suppressNextClick) {
          state.suppressNextClick = false;
          return;
        }
        openDossier(el.dataset.frontierPerson, true);
      });
    });

    applyCameraTransform();
    updateTreeVisualStates();
    updateMinimap();
  }

  function updateTreeVisualStates() {
    const activeFocusId = state.hoveredId || state.pinnedTraceId;
    const pathSet = activeFocusId ? getPathIdSet(activeFocusId) : null;
    const focusPerson = activeFocusId ? PEOPLE_BY_ID.get(activeFocusId) : null;
    const focusColor = focusPerson ? branchColor(focusPerson.branch) : branchColor("penning-weber");

    // Bloodline banner
    const banner = document.getElementById("bloodlineBanner");
    const bannerText = document.getElementById("bloodlineText");
    const clearBtn = document.getElementById("bloodlineClear");
    const gen1Roots = ["james-penning", "stephanie-penning", "julie-pagel", "garry-creed-jr"];
    if (activeFocusId && !gen1Roots.includes(activeFocusId) && focusPerson) {
      if (focusPerson.gen === 0) {
        const f = focusPerson.fatherId ? PEOPLE_BY_ID.get(focusPerson.fatherId) : null;
        const m = focusPerson.motherId ? PEOPLE_BY_ID.get(focusPerson.motherId) : null;
        const pLabel = [f, m].filter(Boolean).map((x) => escapeHtml(x.shortName)).join(" &amp; ");
        bannerText.innerHTML = `<strong>Next Generation:</strong> ${escapeHtml(focusPerson.shortName)} &rarr; ${pLabel}`;
      } else if (focusPerson.isSibling) {
        const parentLabel = focusPerson.side === "spouse" ? "Steve &amp; Olivia Drewes" : "Mark Penning &amp; Cathy Eichmann";
        bannerText.innerHTML = `<strong>Sibling:</strong> ${escapeHtml(focusPerson.shortName)} &rarr; ${parentLabel}`;
      } else {
        const chain = getLineageToRoot(activeFocusId).reverse();
        bannerText.innerHTML = `<strong>${chain.length - 1} gen path:</strong> ` + chain.map((c) => escapeHtml(c.shortName)).join(" &rarr; ");
      }
      banner.hidden = false;
      clearBtn.hidden = !state.pinnedTraceId;
    } else {
      banner.hidden = true;
    }

    // Update person nodes
    document.querySelectorAll(".person-node").forEach((el) => {
      const id = el.dataset.id;
      const p = PEOPLE_BY_ID.get(id);
      const visible = passesFilters(p);
      el.classList.toggle("filtered-out", !visible);
      el.classList.toggle("selected", id === state.selectedId);

      if (pathSet) {
        const onPath = pathSet.has(id);
        el.classList.toggle("on-path", onPath);
        el.classList.toggle("dimmed", !onPath);
      } else {
        el.classList.remove("on-path", "dimmed");
      }
    });

    document.querySelectorAll(".frontier-node").forEach((el) => {
      const pid = el.dataset.frontierPerson;
      el.classList.toggle("dimmed", !!pathSet && !pathSet.has(pid));
    });

    // Update SVG edges + animated flow overlay
    const flowOverlay = document.getElementById("treeFlowOverlay");
    let flowHtml = "";

    document.querySelectorAll(".tree-edge").forEach((edgeEl) => {
      if (edgeEl.classList.contains("frontier-edge")) {
        const fof = edgeEl.dataset.frontierOf;
        edgeEl.classList.toggle("dimmed", !!pathSet && !pathSet.has(fof));
        return;
      }
      const child = edgeEl.dataset.child;
      const parent = edgeEl.dataset.parent;
      const childP = PEOPLE_BY_ID.get(child);
      const parentP = PEOPLE_BY_ID.get(parent);
      const filtered = !passesFilters(childP) || !passesFilters(parentP);

      if (pathSet) {
        const onPath = pathSet.has(child) && pathSet.has(parent);
        edgeEl.classList.toggle("highlighted", onPath);
        edgeEl.classList.toggle("dimmed", !onPath);
        edgeEl.style.stroke = onPath ? focusColor : "";
        if (onPath) {
          flowHtml += `<path class="tree-edge-flow" d="${edgeEl.getAttribute("d")}" stroke="${focusColor}" />`;
        }
      } else {
        edgeEl.classList.remove("highlighted");
        edgeEl.classList.toggle("dimmed", filtered);
        edgeEl.style.stroke = state.branchHighlight && parentP.branch === state.branchHighlight ? branchColor(parentP.branch) : "";
      }
    });

    if (flowOverlay) flowOverlay.innerHTML = flowHtml;
  }

  // ==================== TREE CAMERA PAN / ZOOM / MINIMAP ====================
  function applyCameraTransform() {
    const world = document.getElementById("treeWorld");
    world.style.transform = `translate3d(${state.cam.x}px, ${state.cam.y}px, 0) scale(${state.cam.scale})`;
    document.getElementById("zoomReadout").textContent = Math.round(state.cam.scale * 100) + "%";
    updateMinimap();
  }

  function animateCamera(targetX, targetY, targetScale, duration = 420) {
    if (state.camAnim) cancelAnimationFrame(state.camAnim);
    const startX = state.cam.x;
    const startY = state.cam.y;
    const startS = state.cam.scale;
    const t0 = performance.now();

    function step(now) {
      const t = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - t, 3);
      state.cam.x = startX + (targetX - startX) * ease;
      state.cam.y = startY + (targetY - startY) * ease;
      state.cam.scale = startS + (targetScale - startS) * ease;
      applyCameraTransform();
      if (t < 1) {
        state.camAnim = requestAnimationFrame(step);
      } else {
        state.camAnim = null;
      }
    }
    state.camAnim = requestAnimationFrame(step);
  }

  function fitTreeToViewport(instant = false) {
    const vp = document.getElementById("treeViewport");
    const vw = vp.clientWidth || window.innerWidth;
    const vh = vp.clientHeight || window.innerHeight - 60;
    const { w, h } = state.layout.bounds;
    const padX = 70;
    const padTop = 76;
    const padBottom = 86;
    const availW = Math.max(320, vw - padX * 2);
    const availH = Math.max(240, vh - padTop - padBottom);
    const scale = Math.max(0.32, Math.min(0.95, Math.min(availW / w, availH / h)));
    const tx = padX + (availW - w * scale) / 2;
    const ty = padTop + (availH - h * scale) / 2;
    if (instant) {
      state.cam = { x: tx, y: ty, scale };
      applyCameraTransform();
    } else {
      animateCamera(tx, ty, scale);
    }
  }

  function focusNodeInTree(personId, targetScale = 0.92) {
    const n = state.layout.nodes.get(personId);
    if (!n) return;
    const vp = document.getElementById("treeViewport");
    const vw = vp.clientWidth || window.innerWidth;
    const vh = vp.clientHeight || window.innerHeight - 60;
    // Slight left offset so open right Dossier Drawer doesn't cover the card
    const drawerOffset = state.selectedId && vw > 960 ? 190 : 0;
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    const tx = (vw - drawerOffset) / 2 - cx * targetScale;
    const ty = vh / 2 - cy * targetScale;
    animateCamera(tx, ty, targetScale);
  }

  function focusGenerationInTree(gen) {
    const gp = state.layout.genPositions.get(gen);
    if (!gp) return;
    const vp = document.getElementById("treeViewport");
    const vw = vp.clientWidth || window.innerWidth;
    const vh = vp.clientHeight || window.innerHeight - 60;
    const cx = (gp.minX + gp.maxX) / 2;
    const cy = (gp.minY + gp.maxY) / 2;
    const gh = gp.maxY - gp.minY + 180;
    const gw = gp.maxX - gp.minX + 260;
    const scale = Math.max(0.55, Math.min(0.95, Math.min((vw - 120) / gw, (vh - 180) / gh)));
    animateCamera(vw / 2 - cx * scale, vh / 2 - cy * scale, scale);
  }

  function focusFilteredNodes(instant = false) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let count = 0;
    for (const n of state.layout.nodes.values()) {
      if (!passesFilters(n.person)) continue;
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x + n.w);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y + n.h);
      count++;
    }
    if (!count) return;
    const vp = document.getElementById("treeViewport");
    const vw = vp.clientWidth || window.innerWidth;
    const vh = vp.clientHeight || window.innerHeight - 60;
    const isMobile = vw < 860;
    const padX = isMobile ? 20 : 80;
    const padY = isMobile ? 96 : 100;
    const gw = Math.max(300, maxX - minX);
    const gh = Math.max(240, maxY - minY);
    let scale = Math.max(isMobile ? 0.56 : 0.36, Math.min(0.94, Math.min((vw - padX * 2) / gw, (vh - padY * 2) / gh)));
    const cx = isMobile ? (minX + Math.min(gw, (vw - padX * 2) / scale) / 2) : (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const tx = vw / 2 - cx * scale;
    const ty = vh / 2 - cy * scale;
    if (instant) {
      state.cam = { x: tx, y: ty, scale };
      applyCameraTransform();
    } else {
      animateCamera(tx, ty, scale);
    }
  }

  function updateMinimap() {
    const canvas = document.getElementById("minimapCanvas");
    const vpBox = document.getElementById("minimapViewport");
    const vp = document.getElementById("treeViewport");
    if (!canvas || !vpBox || !vp) return;

    const ctx = canvas.getContext("2d");
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    const { nodes, bounds } = state.layout;
    const sx = (cw - 12) / bounds.w;
    const sy = (ch - 12) / bounds.h;
    const s = Math.min(sx, sy);
    const ox = (cw - bounds.w * s) / 2;
    const oy = (ch - bounds.h * s) / 2;

    for (const n of nodes.values()) {
      ctx.fillStyle = branchColor(n.person.branch);
      ctx.globalAlpha = n.person.id === state.selectedId ? 1 : 0.72;
      ctx.fillRect(ox + n.x * s, oy + n.y * s, Math.max(4, n.w * s), Math.max(2.5, n.h * s));
    }
    ctx.globalAlpha = 1;

    // Viewport rectangle
    const vw = vp.clientWidth || 1;
    const vh = vp.clientHeight || 1;
    const worldLeft = -state.cam.x / state.cam.scale;
    const worldTop = -state.cam.y / state.cam.scale;
    const worldW = vw / state.cam.scale;
    const worldH = vh / state.cam.scale;

    vpBox.style.left = Math.max(0, ox + worldLeft * s) + "px";
    vpBox.style.top = Math.max(0, oy + worldTop * s) + "px";
    vpBox.style.width = Math.min(cw, worldW * s) + "px";
    vpBox.style.height = Math.min(ch, worldH * s) + "px";
  }

  function initTreeInteraction() {
    const vp = document.getElementById("treeViewport");
    const activePointers = new Map();
    let dragging = false;
    let dragMoved = false;
    let startX = 0, startY = 0;
    let lastX = 0, lastY = 0;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchWorldX = 0;
    let pinchWorldY = 0;

    function beginPinch() {
      const pts = Array.from(activePointers.values());
      if (pts.length < 2) return;
      const rect = vp.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      pinchStartDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      pinchStartScale = state.cam.scale;
      pinchWorldX = (midX - state.cam.x) / state.cam.scale;
      pinchWorldY = (midY - state.cam.y) / state.cam.scale;
      dragging = false;
      dragMoved = true;
      state.suppressNextClick = true;
      if (state.camAnim) { cancelAnimationFrame(state.camAnim); state.camAnim = null; }
    }

    vp.addEventListener("pointerdown", (e) => {
      if (e.button && e.button !== 0) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 1) {
        // Allow starting a pan gesture anywhere (even on cards for smooth touch dragging!)
        dragging = true;
        dragMoved = false;
        state.suppressNextClick = false;
        startX = lastX = e.clientX;
        startY = lastY = e.clientY;
        if (state.camAnim) { cancelAnimationFrame(state.camAnim); state.camAnim = null; }
      } else if (activePointers.size === 2) {
        beginPinch();
      }
    });

    window.addEventListener("pointermove", (e) => {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size >= 2) {
        const pts = Array.from(activePointers.values());
        const rect = vp.getBoundingClientRect();
        const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
        const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const newScale = Math.max(0.24, Math.min(2.0, pinchStartScale * (dist / pinchStartDist)));
        state.cam.scale = newScale;
        state.cam.x = midX - pinchWorldX * newScale;
        state.cam.y = midY - pinchWorldY * newScale;
        applyCameraTransform();
        return;
      }

      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (!dragMoved && Math.hypot(e.clientX - startX, e.clientY - startY) > 6) {
        dragMoved = true;
        state.suppressNextClick = true;
        vp.classList.add("grabbing");
      }
      if (dragMoved) {
        lastX = e.clientX;
        lastY = e.clientY;
        state.cam.x += dx;
        state.cam.y += dy;
        applyCameraTransform();
      }
    });

    function endPointer(e) {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.delete(e.pointerId);
      if (activePointers.size === 1) {
        const remaining = Array.from(activePointers.values())[0];
        dragging = true;
        lastX = remaining.x;
        lastY = remaining.y;
      } else if (activePointers.size === 0) {
        dragging = false;
        vp.classList.remove("grabbing");
        if (dragMoved) {
          setTimeout(() => { state.suppressNextClick = false; }, 60);
        }
      }
    }

    window.addEventListener("pointerup", endPointer);
    window.addEventListener("pointercancel", endPointer);

    vp.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (state.camAnim) { cancelAnimationFrame(state.camAnim); state.camAnim = null; }
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      // Support smooth trackpad panning vs pinch/ctrl zoom or standard wheel zoom
      if (e.ctrlKey || Math.abs(e.deltaY) >= 20 && Math.abs(e.deltaX) === 0) {
        const factor = Math.exp(-e.deltaY * 0.0022);
        const newScale = Math.max(0.28, Math.min(1.85, state.cam.scale * factor));
        const ratio = newScale / state.cam.scale;
        state.cam.x = mx - (mx - state.cam.x) * ratio;
        state.cam.y = my - (my - state.cam.y) * ratio;
        state.cam.scale = newScale;
      } else {
        state.cam.x -= e.deltaX;
        state.cam.y -= e.deltaY;
      }
      applyCameraTransform();
    }, { passive: false });

    // Minimap click-to-pan
    const minimap = document.getElementById("minimap");
    minimap.addEventListener("pointerdown", (e) => {
      const rect = minimap.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { bounds } = state.layout;
      const s = Math.min((rect.width - 12) / bounds.w, (rect.height - 12) / bounds.h);
      const ox = (rect.width - bounds.w * s) / 2;
      const oy = (rect.height - bounds.h * s) / 2;
      const worldX = (mx - ox) / s;
      const worldY = (my - oy) / s;
      const vw = vp.clientWidth;
      const vh = vp.clientHeight;
      animateCamera(vw / 2 - worldX * state.cam.scale, vh / 2 - worldY * state.cam.scale, state.cam.scale, 260);
    });
  }

  // ==================== VIEW 2: RADIAL PEDIGREE FAN CHART ====================
  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function describeAnnularSector(cx, cy, rInner, rOuter, startDeg, endDeg) {
    const p1 = polarToCartesian(cx, cy, rOuter, startDeg);
    const p2 = polarToCartesian(cx, cy, rOuter, endDeg);
    const p3 = polarToCartesian(cx, cy, rInner, endDeg);
    const p4 = polarToCartesian(cx, cy, rInner, startDeg);
    const largeArc = endDeg - startDeg > 180 ? 1 : 0;
    return [
      `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
      `A ${rInner} ${rInner} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
      "Z"
    ].join(" ");
  }

  function renderFanChart() {
    const wrap = document.getElementById("fanSvgWrap");
    if (!wrap) return;

    const W = 1020;
    const H = 620;
    const cx = 520;
    const cy = 500;
    const START_ANGLE = -188;
    const END_ANGLE = 8;
    const TOTAL_SPAN = END_ANGLE - START_ANGLE;

    const isCombined = state.fanRoot === "combined";
    const isStephOnly = state.fanRoot === "stephanie-penning";
    const isJulieOnly = state.fanRoot === "julie-pagel";
    const isGarryOnly = state.fanRoot === "garry-creed-jr";
    // RING_RADII[0] = core radius; ringDepth d draws from RING_RADII[d-1] to RING_RADII[d]
    const RING_RADII = isCombined
      ? [48, 84, 120, 156, 192, 228, 264, 300, 336, 372, 408, 444, 476]
      : isStephOnly
      ? [54, 102, 150, 198, 246, 294, 342, 390, 438]
      : isGarryOnly
      ? [54, 98, 142, 186, 230, 274, 318, 362, 406, 448]
      : isJulieOnly
      ? [62, 134, 206, 278, 350, 422]
      : [52, 92, 132, 172, 212, 252, 292, 332, 372, 412, 450];

    const weights = new Map();
    function computeWeight(id) {
      const p = PEOPLE_BY_ID.get(id);
      if (!p) return 1;
      if (!p.fatherId && !p.motherId) {
        weights.set(id, 1);
        return 1;
      }
      const fw = p.fatherId ? computeWeight(p.fatherId) : 0;
      const mw = p.motherId ? computeWeight(p.motherId) : 0;
      const total = Math.max(1, fw + mw);
      weights.set(id, total);
      return total;
    }
    computeWeight("james-penning");
    computeWeight("stephanie-penning");
    computeWeight("julie-pagel");
    computeWeight("garry-creed-jr");

    const sectors = [];
    const frontierCaps = [];

    function traverseAdaptive(id, a0, a1, ringDepth) {
      const p = PEOPLE_BY_ID.get(id);
      if (!p) return;
      if (ringDepth >= 1 && ringDepth < RING_RADII.length) {
        sectors.push({ person: p, a0, a1, r0: RING_RADII[ringDepth - 1], r1: RING_RADII[ringDepth], ringDepth });
      }
      if (p.fatherId || p.motherId) {
        const fw = p.fatherId ? weights.get(p.fatherId) : 0;
        const mw = p.motherId ? weights.get(p.motherId) : 0;
        const sum = fw + mw;
        const mid = a0 + ((a1 - a0) * fw) / sum;
        if (p.fatherId) traverseAdaptive(p.fatherId, a0, mid, ringDepth + 1);
        if (p.motherId) traverseAdaptive(p.motherId, mid, a1, ringDepth + 1);
      } else if (state.fanShowFrontiers && p.brickWall) {
        const lead = DEAD_ENDS_BY_ID.get(p.brickWall);
        if (lead && ringDepth < RING_RADII.length - 1) {
          frontierCaps.push({
            person: p,
            lead,
            a0: a0 + 0.5,
            a1: a1 - 0.5,
            r0: RING_RADII[ringDepth] + 4,
            r1: RING_RADII[ringDepth] + 18
          });
        }
      }
    }

    function traverseBinary(id, a0, a1, ringDepth) {
      const p = PEOPLE_BY_ID.get(id);
      if (!p) return;
      if (ringDepth >= 1 && ringDepth < RING_RADII.length) {
        sectors.push({ person: p, a0, a1, r0: RING_RADII[ringDepth - 1], r1: RING_RADII[ringDepth], ringDepth });
      }
      const mid = (a0 + a1) / 2;
      if (p.fatherId) traverseBinary(p.fatherId, a0, mid, ringDepth + 1);
      if (p.motherId) traverseBinary(p.motherId, mid, a1, ringDepth + 1);
      if (!p.fatherId && !p.motherId && state.fanShowFrontiers && p.brickWall) {
        const lead = DEAD_ENDS_BY_ID.get(p.brickWall);
        if (lead && ringDepth < RING_RADII.length - 1) {
          frontierCaps.push({ person: p, lead, a0, a1, r0: RING_RADII[ringDepth] + 4, r1: RING_RADII[ringDepth] + 16 });
        }
      }
    }

    const walker = state.fanMode === "adaptive" ? traverseAdaptive : traverseBinary;
    if (isCombined) {
      const jW = weights.get("james-penning") || 1;
      const sW = Math.max(jW * 0.42, weights.get("stephanie-penning") || 1);
      const splitAngle = state.fanMode === "adaptive"
        ? START_ANGLE + TOTAL_SPAN * (jW / (jW + sW))
        : START_ANGLE + TOTAL_SPAN / 2;
      walker("james-penning", START_ANGLE, splitAngle, 1);
      walker("stephanie-penning", splitAngle, END_ANGLE, 1);
    } else if (isStephOnly) {
      walker("stephanie-penning", START_ANGLE, END_ANGLE, 0);
    } else if (isJulieOnly) {
      walker("julie-pagel", START_ANGLE, END_ANGLE, 0);
    } else if (isGarryOnly) {
      walker("garry-creed-jr", START_ANGLE, END_ANGLE, 0);
    } else {
      walker("james-penning", START_ANGLE, END_ANGLE, 0);
    }

    const isDark = state.theme === "dark";
    const textCol = isDark ? "#f4f5f8" : "#14161c";
    const subCol = isDark ? "rgba(255,255,255,0.68)" : "rgba(20,22,28,0.72)";

    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;

    // Subtle concentric guide rings
    for (let g = 1; g < RING_RADII.length; g++) {
      const r = RING_RADII[g];
      const p1 = polarToCartesian(cx, cy, r, START_ANGLE);
      const p2 = polarToCartesian(cx, cy, r, END_ANGLE);
      svg += `<path d="M ${p1.x} ${p1.y} A ${r} ${r} 0 1 1 ${p2.x} ${p2.y}" fill="none" stroke="${isDark ? "rgba(255,255,255,0.05)" : "rgba(20,22,28,0.06)"}" stroke-dasharray="2 5" />`;
    }

    // Draw wedges
    for (const s of sectors) {
      const p = s.person;
      const col = branchColor(p.branch);
      const span = s.a1 - s.a0;
      const pad = span > 6 ? 0.45 : 0.12;
      const pathD = describeAnnularSector(cx, cy, s.r0 + 1.5, s.r1 - 1.5, s.a0 + pad, s.a1 - pad);
      const fillOpacity = p.confidence === "Probable" ? (isDark ? 0.24 : 0.16) : (isDark ? 0.34 : 0.23);

      const midA = (s.a0 + s.a1) / 2;
      const midR = (s.r0 + s.r1) / 2;
      const pos = polarToCartesian(cx, cy, midR, midA);

      let labelHtml = "";
      if (span >= 6.2) {
        const tangential = span > 28 || (s.ringDepth === 1 && span > 22);
        let rot = tangential ? midA + 90 : midA;
        if (rot > 90) rot -= 180;
        if (rot < -90) rot += 180;
        const maxChars = tangential ? Math.max(6, Math.floor(span * 0.42)) : 12;
        let nameStr = p.shortName.replace(/"[^"]*"\s*/g, "").replace(/\s*\(b\..*?\)/g, "");
        if (nameStr.length > maxChars) {
          const parts = nameStr.split(" ");
          nameStr = parts[0].length <= maxChars ? parts[0] : nameStr.slice(0, Math.max(4, maxChars - 1)) + "…";
        }
        const fSize = s.ringDepth <= 2 ? 11 : s.ringDepth <= 5 ? 9.8 : 9;
        labelHtml = `
          <text x="${pos.x.toFixed(1)}" y="${pos.y.toFixed(1)}" transform="rotate(${rot.toFixed(1)} ${pos.x.toFixed(1)} ${pos.y.toFixed(1)})"
            text-anchor="middle" dominant-baseline="central" fill="${textCol}" font-size="${fSize}" font-weight="600" style="pointer-events:none;">
            ${escapeHtml(nameStr)}
          </text>
        `;
        if (tangential && span >= 34 && p.years && s.ringDepth <= 3 && (s.r1 - s.r0) >= 44) {
          const yrPos = polarToCartesian(cx, cy, midR - 13, midA);
          labelHtml += `
            <text x="${yrPos.x.toFixed(1)}" y="${yrPos.y.toFixed(1)}" transform="rotate(${rot.toFixed(1)} ${yrPos.x.toFixed(1)} ${yrPos.y.toFixed(1)})"
              text-anchor="middle" dominant-baseline="central" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="8.2" style="pointer-events:none;">
              ${escapeHtml(p.years)}
            </text>
          `;
        }
      }

      svg += `
        <g class="fan-wedge" data-id="${p.id}">
          <path d="${pathD}" fill="${col}" fill-opacity="${fillOpacity}" stroke="${col}" stroke-opacity="0.72" stroke-width="1.2" />
          ${labelHtml}
        </g>
      `;
    }

    // Frontier dashed caps
    for (const fc of frontierCaps) {
      if (fc.a1 - fc.a0 < 2) continue;
      const d = describeAnnularSector(cx, cy, fc.r0, fc.r1, fc.a0, fc.a1);
      svg += `
        <path class="fan-frontier" data-person="${fc.person.id}" data-lead="${fc.lead.id}"
          d="${d}" fill="rgba(245,158,11,0.12)" stroke="${branchColor("penning-weber")}" stroke-width="1.1" stroke-dasharray="3 3" opacity="0.7" />
      `;
    }

    // Core medallion
    const rootCol = isStephOnly
      ? branchColor("drewes-guyer")
      : isJulieOnly
      ? branchColor("pagel-oleson")
      : isGarryOnly
      ? branchColor("creed-miller")
      : branchColor("root");
    const coreR = RING_RADII[0] - 2;
    if (isCombined) {
      svg += `
        <g class="fan-wedge" data-id="hazel-penning">
          <circle cx="${cx}" cy="${cy}" r="${coreR}" fill="${rootCol}" fill-opacity="${isDark ? 0.24 : 0.18}" stroke="${rootCol}" stroke-width="2" />
          <text x="${cx}" y="${cy - 11}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="17">Hazel · Leo</text>
          <text x="${cx}" y="${cy + 9}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="16">Logan · Sophie</text>
          <text x="${cx}" y="${cy + 27}" text-anchor="middle" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="7.5">GEN 0 · CHILDREN</text>
        </g>
      `;
    } else if (isStephOnly) {
      svg += `
        <g class="fan-wedge" data-id="stephanie-penning">
          <circle cx="${cx}" cy="${cy}" r="${coreR}" fill="${rootCol}" fill-opacity="${isDark ? 0.24 : 0.18}" stroke="${rootCol}" stroke-width="2" />
          <text x="${cx}" y="${cy - 6}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="20">Stephanie</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="17">Penning</text>
          <text x="${cx}" y="${cy + 31}" text-anchor="middle" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="8">NÉE DREWES</text>
        </g>
      `;
    } else if (isJulieOnly) {
      svg += `
        <g class="fan-wedge" data-id="julie-pagel">
          <circle cx="${cx}" cy="${cy}" r="${coreR}" fill="${rootCol}" fill-opacity="${isDark ? 0.24 : 0.18}" stroke="${rootCol}" stroke-width="2" />
          <text x="${cx}" y="${cy - 8}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="22">Julie</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="19">Drewes</text>
          <text x="${cx}" y="${cy + 34}" text-anchor="middle" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="8.5">NÉE PAGEL</text>
        </g>
      `;
    } else if (isGarryOnly) {
      svg += `
        <g class="fan-wedge" data-id="garry-creed-jr">
          <circle cx="${cx}" cy="${cy}" r="${coreR}" fill="${rootCol}" fill-opacity="${isDark ? 0.24 : 0.18}" stroke="${rootCol}" stroke-width="2" />
          <text x="${cx}" y="${cy - 6}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="20">Garry</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="17">Creed Jr.</text>
          <text x="${cx}" y="${cy + 31}" text-anchor="middle" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="8">TN &rarr; IL &rarr; IA</text>
        </g>
      `;
    } else {
      svg += `
        <g class="fan-wedge" data-id="james-penning">
          <circle cx="${cx}" cy="${cy}" r="${coreR}" fill="${rootCol}" fill-opacity="${isDark ? 0.24 : 0.18}" stroke="${rootCol}" stroke-width="2" />
          <text x="${cx}" y="${cy - 6}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="19">James</text>
          <text x="${cx}" y="${cy + 13}" text-anchor="middle" fill="${textCol}" font-family="Instrument Serif, Georgia, serif" font-size="17">Penning</text>
          <text x="${cx}" y="${cy + 29}" text-anchor="middle" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="8">GEN I · ROOT</text>
        </g>
      `;
    }

    // Generation ring ticks along right horizon
    for (let g = 1; g < RING_RADII.length; g++) {
      const r = (RING_RADII[g - 1] + RING_RADII[g]) / 2;
      const pt = polarToCartesian(cx, cy, r, END_ANGLE + 5);
      const label = isCombined ? `G${g}` : `G${g + 1}`;
      svg += `<text x="${pt.x.toFixed(1)}" y="${pt.y.toFixed(1)}" fill="${subCol}" font-family="JetBrains Mono, monospace" font-size="9" text-anchor="start">${label}</text>`;
    }

    svg += `</svg>`;
    let familyBarHtml;
    if (isJulieOnly) {
      familyBarHtml = `
        <div class="fan-descendants-bar">
          <span class="fan-desc-label">Spouse</span>
          <button class="fan-desc-chip" style="border-color:rgba(52,211,153,0.4);background:rgba(52,211,153,0.1);" data-open="greg-drewes">Greg Drewes</button>
          <span class="fan-desc-sep"></span>
          <span class="fan-desc-label">Sons</span>
          <button class="fan-desc-chip" style="border-color:rgba(56,189,248,0.45);background:rgba(56,189,248,0.12);" data-open="sean-drewes">Sean</button>
          <button class="fan-desc-chip" style="border-color:rgba(56,189,248,0.45);background:rgba(56,189,248,0.12);" data-open="daniel-drewes">Daniel</button>
        </div>
      `;
    } else if (isGarryOnly) {
      familyBarHtml = `
        <div class="fan-descendants-bar">
          <span class="fan-desc-label">Spouse</span>
          <button class="fan-desc-chip" style="border-color:rgba(52,211,153,0.4);background:rgba(52,211,153,0.1);" data-open="dawn-creed">Dawn Creed</button>
          <span class="fan-desc-sep"></span>
          <span class="fan-desc-label">Children</span>
          ${["bethany-creed", "kyle-creed", "tyler-creed", "hannah-creed"].map((cid) => {
            const cp = PEOPLE_BY_ID.get(cid);
            return cp ? `<button class="fan-desc-chip" style="border-color:rgba(251,146,60,0.45);background:rgba(251,146,60,0.12);" data-open="${cp.id}">${escapeHtml(cp.shortName.split(" ")[0])}</button>` : "";
          }).join("")}
        </div>
      `;
    } else {
      familyBarHtml = `
        <div class="fan-descendants-bar">
          <span class="fan-desc-label">Children</span>
          ${["hazel-penning", "leo-penning", "logan-penning", "sophie-penning"].map((cid) => {
            const cp = PEOPLE_BY_ID.get(cid);
            return cp ? `<button class="fan-desc-chip" data-open="${cp.id}">${escapeHtml(cp.shortName.split(" ")[0])}</button>` : "";
          }).join("")}
          <span class="fan-desc-sep"></span>
          <span class="fan-desc-label">Siblings &amp; In-Laws</span>
          <button class="fan-desc-chip" data-open="maren-penning">Maren</button>
          <button class="fan-desc-chip" style="border-color:rgba(52,211,153,0.4);background:rgba(52,211,153,0.1);" data-open="dawn-creed">Dawn</button>
          <button class="fan-desc-chip" style="border-color:rgba(251,146,60,0.45);background:rgba(251,146,60,0.12);" data-open="garry-creed-jr">Garry</button>
          <button class="fan-desc-chip" style="border-color:rgba(52,211,153,0.4);background:rgba(52,211,153,0.1);" data-open="greg-drewes">Greg</button>
          <button class="fan-desc-chip" style="border-color:rgba(56,189,248,0.45);background:rgba(56,189,248,0.12);" data-open="julie-pagel">Julie</button>
        </div>
      `;
    }
    wrap.innerHTML = svg + familyBarHtml;

    wrap.querySelectorAll(".fan-desc-chip").forEach((btn) => {
      btn.addEventListener("click", () => openDossier(btn.dataset.open));
    });

    // Bind fan hover & click
    wrap.querySelectorAll(".fan-wedge").forEach((el) => {
      const id = el.dataset.id;
      el.addEventListener("mouseenter", () => highlightFanPath(id));
      el.addEventListener("mouseleave", () => clearFanPath());
      el.addEventListener("click", () => openDossier(id));
    });

    wrap.querySelectorAll(".fan-frontier").forEach((el) => {
      const pid = el.dataset.person;
      const lid = el.dataset.lead;
      el.addEventListener("mouseenter", () => showFanFrontierHud(pid, lid));
      el.addEventListener("mouseleave", () => clearFanPath());
      el.addEventListener("click", () => openDossier(pid, true));
    });
  }

  function highlightFanPath(personId) {
    const pathSet = getPathIdSet(personId);
    document.querySelectorAll("#fanSvgWrap .fan-wedge").forEach((el) => {
      const onPath = pathSet.has(el.dataset.id);
      el.classList.toggle("on-path", onPath);
      el.classList.toggle("dimmed", !onPath);
    });

    const p = PEOPLE_BY_ID.get(personId);
    if (!p) return;
    const chain = getLineageToRoot(personId).reverse();
    const hudEmpty = document.getElementById("fanHudEmpty");
    const hudActive = document.getElementById("fanHudActive");
    hudEmpty.hidden = true;
    hudActive.hidden = false;

    hudActive.innerHTML = `
      <span class="hud-kicker">GEN ${GEN_ROMAN[p.gen]} &middot; ${escapeHtml(p.subline)}</span>
      <h3>${escapeHtml(p.name)}</h3>
      <p>${escapeHtml(p.bio || p.matchNote || "")}</p>
      <div class="hud-breadcrumb">
        ${chain.map((c, i) => `<span>${i > 0 ? "→ " : ""}${escapeHtml(c.shortName)}</span>`).join("")}
      </div>
      <div class="hud-detail-row"><span>Relationship</span><span>${escapeHtml(p.relationship)}</span></div>
      <div class="hud-detail-row"><span>Lifespan</span><span>${p.living ? "Living" : escapeHtml(p.years || "—")}</span></div>
      <div class="hud-detail-row"><span>Confidence</span><span>${escapeHtml(p.confidence)}</span></div>
      <div class="hud-detail-row"><span>Sources</span><span>${p.sources.length} primary links</span></div>
    `;
  }

  function showFanFrontierHud(personId, leadId) {
    const p = PEOPLE_BY_ID.get(personId);
    const lead = DEAD_ENDS_BY_ID.get(leadId);
    if (!p || !lead) return;
    document.getElementById("fanHudEmpty").hidden = true;
    const hudActive = document.getElementById("fanHudActive");
    hudActive.hidden = false;
    hudActive.innerHTML = `
      <span class="hud-kicker">Research Frontier &middot; ${escapeHtml(lead.surname)} Line</span>
      <h3>${escapeHtml(lead.title)}</h3>
      <p>${escapeHtml(lead.detail)}</p>
      <div class="hud-detail-row"><span>Records needed</span><span>${escapeHtml(lead.recordsNeeded.join(", "))}</span></div>
    `;
  }

  function clearFanPath() {
    document.querySelectorAll("#fanSvgWrap .fan-wedge").forEach((el) => {
      el.classList.remove("on-path", "dimmed");
    });
    document.getElementById("fanHudEmpty").hidden = false;
    document.getElementById("fanHudActive").hidden = true;
  }

  // ==================== VIEW 3: LIVING HISTORY TIMELINE ====================
  const MILESTONES = [
    { year: 1635, label: "1635 Baden", text: "Peter Deutsch is born in Heidelberg/Kirchheim, Baden during the Thirty Years' War." },
    { year: 1714, label: "1714 Acadia", text: "Jean Baptiste Landry marries Madeleine Melanson at Saint-Charles-des-Mines, Grand-Pré, Nova Scotia." },
    { year: 1754, label: "1754 Pomerania", text: "Maria (Ziemer) Weber is born in Prussian Pomerania while John Guyer II lives in Quaker North Carolina." },
    { year: 1840, label: "1840 Prussia", text: "Carl Weber & Bertha Jahnke are born in Kreis Greifenberg, Pomerania, and Carl Pagel in Mecklenburg." },
    { year: 1871, label: "1871 Bark Rjukan", text: "Ole Tarjesen Flaten sails from Telemark, Norway on the bark Rjukan to Houston County, Minnesota." },
    { year: 1883, label: "1883 Baltimore", text: "Ludwig & Ernestine Eichman arrive in Baltimore en route to Dakota Territory; Jørgen Hansen emigrates from Denmark." },
    { year: 1897, label: "1897 Myrtle", text: "Peter Stanley Penning marries Pomeranian-born Augusta Weber in Freeborn County, Minnesota." },
    { year: 1936, label: "1936 Peak Overlap", text: "Eleanor Grapes is born outside Manchester, IA—peak multi-generational overlap across all five families!" },
    { year: 1999, label: "1999 Century Bridge", text: "Erhart (95), Hazel (~92), Isadora (85), Rodney, Gertrude, Rocky, Lois, Willie, and Eleanor bridge into the 21st century." }
  ];

  function renderTimeline() {
    // Render milestone chips once
    const chipsEl = document.getElementById("milestoneChips");
    chipsEl.innerHTML = MILESTONES.map(
      (m) => `<button class="milestone-chip ${state.scrubYear === m.year ? "active" : ""}" data-year="${m.year}">${m.label}</button>`
    ).join("");
    chipsEl.querySelectorAll(".milestone-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopTimelinePlay();
        setScrubYear(Number(btn.dataset.year));
      });
    });

    const container = document.getElementById("swimlaneContainer");
    const historicalPeople = PEOPLE.filter((p) => !p.living);

    // Sort
    const sorted = [...historicalPeople].sort((a, b) => {
      if (state.timelineSort === "birth") return (a.birthYear || 9999) - (b.birthYear || 9999);
      if (state.timelineSort === "gen") return b.gen - a.gen || (a.birthYear || 0) - (b.birthYear || 0);
      return a.branch.localeCompare(b.branch) || (a.birthYear || 0) - (b.birthYear || 0);
    });

    const MIN_Y = 1620;
    const MAX_Y = 2028;
    const LABEL_W = 224;
    const CHART_W = 1040;
    const TOTAL_W = LABEL_W + CHART_W + 76;
    const ROW_H = 26;
    const TOP_PAD = 54;
    const TOTAL_H = TOP_PAD + sorted.length * ROW_H + 20;

    const xOf = (yr) => LABEL_W + ((yr - MIN_Y) / (MAX_Y - MIN_Y)) * CHART_W;
    const isDark = state.theme === "dark";
    const gridCol = isDark ? "rgba(255,255,255,0.06)" : "rgba(20,22,28,0.08)";
    const textCol = isDark ? "#e5e8f0" : "#14161c";
    const mutedCol = isDark ? "#768096" : "#6c7385";

    let svg = `<svg viewBox="0 0 ${TOTAL_W} ${TOTAL_H}" width="${TOTAL_W}" height="${TOTAL_H}" xmlns="http://www.w3.org/2000/svg">`;

    // Decade gridlines & axis labels
    for (let yr = 1640; yr <= 2020; yr += 20) {
      const x = xOf(yr);
      svg += `<line x1="${x}" y1="${TOP_PAD - 8}" x2="${x}" y2="${TOTAL_H - 12}" stroke="${gridCol}" stroke-width="1" />`;
      svg += `<text x="${x}" y="16" text-anchor="middle" fill="${mutedCol}" font-family="JetBrains Mono, monospace" font-size="10">${yr}</text>`;
    }

    // Historical Era vertical markers (staggered two tiers so labels never collide)
    HISTORICAL_ERAS.forEach((era, eIdx) => {
      const x = xOf(era.year);
      const labelY = eIdx % 2 === 0 ? 31 : 43;
      svg += `<line x1="${x}" y1="${labelY + 3}" x2="${x}" y2="${TOTAL_H - 12}" stroke="${isDark ? "rgba(245,158,11,0.16)" : "rgba(180,83,9,0.18)"}" stroke-dasharray="3 4" />`;
      svg += `<text x="${x + 4}" y="${labelY}" fill="${mutedCol}" font-size="9" opacity="0.9">${escapeHtml(era.label)}</text>`;
    });

    // Rows
    sorted.forEach((p, idx) => {
      const y = TOP_PAD + idx * ROW_H;
      const b = estimateBirthForTimeline(p);
      const d = estimateDeathForTimeline(p);
      const x1 = xOf(b);
      const x2 = xOf(d);
      const w = Math.max(8, x2 - x1);
      const col = branchColor(p.branch);
      const alive = isAliveInYear(p, state.scrubYear);
      const age = state.scrubYear - b;
      const unknownDeath = !p.deathYear;

      svg += `
        <g class="swimlane-row" data-id="${p.id}" opacity="${alive ? 1 : 0.44}">
          <rect x="0" y="${y}" width="${TOTAL_W}" height="${ROW_H}" fill="${idx % 2 === 0 ? "transparent" : (isDark ? "rgba(255,255,255,0.016)" : "rgba(20,22,28,0.02)")}" />
          <text x="${LABEL_W - 12}" y="${y + ROW_H / 2}" text-anchor="end" dominant-baseline="central"
            fill="${alive ? textCol : mutedCol}" font-size="11.5" font-weight="${alive ? 600 : 400}">
            ${escapeHtml(p.shortName)}
          </text>
          <rect class="swimlane-bar" x="${x1}" y="${y + 5}" width="${w}" height="15" rx="7.5"
            fill="${col}" fill-opacity="${alive ? (isDark ? 0.88 : 0.84) : 0.3}"
            stroke="${col}" stroke-width="${alive ? 1.5 : 0.7}"
            ${unknownDeath ? 'stroke-dasharray="4 3"' : ""} />
          <text x="${x2 + 8}" y="${y + ROW_H / 2}" dominant-baseline="central"
            fill="${alive ? col : mutedCol}" font-family="JetBrains Mono, monospace" font-size="10" font-weight="${alive ? 600 : 400}">
            ${alive ? (age === 0 ? "born " + state.scrubYear : `age ${age}`) : escapeHtml(p.years || "")}
          </text>
        </g>
      `;
    });

    // Scrubber vertical hairline
    const sx = xOf(state.scrubYear);
    svg += `
      <line id="scrubberLine" x1="${sx}" y1="24" x2="${sx}" y2="${TOTAL_H - 10}" stroke="${branchColor("penning-weber")}" stroke-width="2" />
      <circle cx="${sx}" cy="24" r="4.5" fill="${branchColor("penning-weber")}" />
    `;

    svg += `</svg>`;
    container.innerHTML = svg;

    container.querySelectorAll(".swimlane-row").forEach((row) => {
      row.addEventListener("click", () => openDossier(row.dataset.id));
    });

    updateSpotlightBanner();
  }

  function setScrubYear(year) {
    state.scrubYear = Math.max(1625, Math.min(2025, year));
    document.getElementById("yearScrubber").value = state.scrubYear;
    renderTimeline();
  }

  function updateSpotlightBanner() {
    const yr = state.scrubYear;
    document.getElementById("spotlightYear").textContent = yr;
    const aliveList = PEOPLE.filter((p) => isAliveInYear(p, yr));
    const gens = new Set(aliveList.map((p) => p.gen));

    document.getElementById("spotlightCount").textContent =
      `${aliveList.length} documented ${aliveList.length === 1 ? "ancestor" : "ancestors"} alive across ${gens.size} ${gens.size === 1 ? "generation" : "generations"}`;

    // Find closest contextual note
    const exactMilestone = MILESTONES.find((m) => m.year === yr);
    let context = "";
    if (exactMilestone) {
      context = exactMilestone.text;
    } else {
      const bornThisYear = aliveList.filter((p) => p.birthYear === yr);
      const diedThisYear = aliveList.filter((p) => p.deathYear === yr);
      if (bornThisYear.length) {
        context = `Birth year of ${bornThisYear.map((p) => p.shortName).join(" & ")}.`;
      } else if (diedThisYear.length) {
        context = `Passing of ${diedThisYear.map((p) => p.shortName).join(" & ")}.`;
      } else if (aliveList.length) {
        const oldest = aliveList.reduce((a, b) => (a.birthYear < b.birthYear ? a : b));
        const youngest = aliveList.reduce((a, b) => (a.birthYear > b.birthYear ? a : b));
        context = `Eldest: ${oldest.shortName} (age ${yr - oldest.birthYear}) · Youngest: ${youngest.shortName} (age ${yr - youngest.birthYear}).`;
      } else {
        context = "Explore the timeline scrubber to trace overlapping lives across three centuries.";
      }
    }
    document.getElementById("spotlightContext").textContent = context;
  }

  function toggleTimelinePlay() {
    const btn = document.getElementById("timelinePlayBtn");
    if (state.timelineTimer) {
      stopTimelinePlay();
      return;
    }
    if (state.scrubYear >= 2024) state.scrubYear = 1625;
    btn.innerHTML = `<svg viewBox="0 0 14 14" fill="currentColor"><rect x="3" y="2.5" width="3" height="9" rx="1"/><rect x="8" y="2.5" width="3" height="9" rx="1"/></svg><span>Pause</span>`;
    state.timelineTimer = setInterval(() => {
      if (state.scrubYear >= 2025) {
        stopTimelinePlay();
        return;
      }
      setScrubYear(state.scrubYear + 1);
    }, 85);
  }

  function stopTimelinePlay() {
    if (state.timelineTimer) {
      clearInterval(state.timelineTimer);
      state.timelineTimer = null;
      const btn = document.getElementById("timelinePlayBtn");
      if (btn) btn.innerHTML = `<svg viewBox="0 0 14 14" fill="currentColor"><path d="M3.5 2.4 11.5 7 3.5 11.6V2.4Z"/></svg><span>Play Centuries</span>`;
    }
  }

  // ==================== VIEW 4: TRANSATLANTIC MIGRATION ATLAS ====================
  const ATLAS_REGIONS = {
    transatlantic: { minLng: -134, maxLng: 28, minLat: 20, maxLat: 66 },
    europe: { minLng: -4, maxLng: 22, minLat: 47.2, maxLat: 62.6 },
    america: { minLng: -129, maxLng: -60, minLat: 29, maxLat: 51 }
  };

  function categoryToBranch(cat) {
    if (cat === "Penning & Weber") return "penning-weber";
    if (cat === "Hansen & Andersen") return "hansen-andersen";
    if (cat === "Gieser & Flatten") return "gieser-flatten";
    if (cat === "Grapes & Lamphiear") return "grapes-bramow";
    if (cat === "Drewes & Guyer") return "drewes-guyer";
    if (cat === "Pagel & Oleson") return "pagel-oleson";
    if (cat === "Creed & Miller") return "creed-miller";
    return "eichmann-horning";
  }

  function renderAtlas() {
    const container = document.getElementById("atlasSvgContainer");
    if (!container) return;

    const W = 1000;
    const H = 620;
    const bounds = ATLAS_REGIONS[state.atlasRegion] || ATLAS_REGIONS.transatlantic;

    // Mercator-like aspect projection for crisp proportions
    function mercY(lat) {
      const rad = (lat * Math.PI) / 180;
      return Math.log(Math.tan(Math.PI / 4 + rad / 2));
    }
    const yTop = mercY(bounds.maxLat);
    const yBot = mercY(bounds.minLat);

    function project(lng, lat) {
      const x = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * W;
      const y = ((yTop - mercY(lat)) / (yTop - yBot)) * H;
      return [x, y];
    }

    function ringsToPath(polys) {
      let d = "";
      for (const ring of polys) {
        for (let i = 0; i < ring.length; i++) {
          const [x, y] = project(ring[i][0], ring[i][1]);
          d += (i === 0 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1);
        }
        d += "Z";
      }
      return d;
    }

    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`;

    // Graticule lines
    for (let lng = -120; lng <= 30; lng += 15) {
      const [x1, y1] = project(lng, bounds.minLat);
      const [x2, y2] = project(lng, bounds.maxLat);
      svg += `<line class="atlas-graticule" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" />`;
    }
    for (let lat = 30; lat <= 60; lat += 10) {
      const [x1, y1] = project(bounds.minLng, lat);
      const [x2, y2] = project(bounds.maxLng, lat);
      svg += `<line class="atlas-graticule" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" />`;
    }

    // Countries
    for (const c of (window.GEO_COUNTRIES || [])) {
      svg += `<path class="atlas-country" d="${ringsToPath(c.p)}" />`;
    }

    // US States
    for (const st of (window.GEO_US_STATES || [])) {
      svg += `<path class="atlas-state" d="${ringsToPath(st.p)}" />`;
    }

    // Migration Arcs
    for (const arc of ARCS) {
      const mFrom = MARKERS_BY_ID.get(arc.from);
      const mTo = MARKERS_BY_ID.get(arc.to);
      if (!mFrom || !mTo) continue;
      const [x1, y1] = project(mFrom.lng, mFrom.lat);
      const [x2, y2] = project(mTo.lng, mTo.lat);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy);
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 - Math.min(130, dist * 0.24);
      const col = branchColor(arc.branch);
      const isActiveArc = arc.from === state.selectedPlaceId || arc.to === state.selectedPlaceId;
      const pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      svg += `<path class="atlas-arc" d="${pathD}" stroke="${col}" opacity="${isActiveArc ? 0.95 : 0.45}" stroke-width="${isActiveArc ? 2.8 : 1.8}" />`;
      if (isActiveArc || state.atlasRegion === "transatlantic") {
        svg += `<path class="atlas-arc-pulse" d="${pathD}" stroke="${col}" opacity="${isActiveArc ? 1 : 0.55}" />`;
      }
    }

    // Numbered Pins
    const isDark = state.theme === "dark";
    const labelOffsets = {
      zirkwitz: [14, -12],
      sellin: [14, 14],
      kussin: [-14, 14],
      tybjerg: [14, -10],
      gerzlow: [14, 10],
      baltimore: [14, 10],
      myrtle: [-14, 16],
      glenville: [-16, -18],
      austin: [14, -14],
      manchester: [-14, 18],
      "salem-sf": [-16, -4],
      "santa-rosa": [14, -8],
      juniata: [14, -10],
      bayham: [14, -10],
      galena: [14, 14],
      elkader: [14, 0],
      "west-union": [-14, -12],
      "clermont-elgin": [14, -10],
      westersode: [-14, -10],
      "bad-windsheim": [14, 4],
      eldorado: [-14, -14],
      "bledsoe-tn": [14, 6],
      "centralia-il": [-14, 4],
      "poseyville-in": [14, 4],
      "grandview-ia": [-14, 14],
      "nashua-waverly-ia": [-14, 0],
      "kirchheim-baden": [-14, 4],
      "kappel-lolland": [-14, -10],
      "fyresdal-telemark": [-14, 4],
      "hurdal-buskerud": [14, -4],
      "zidderich-mecklenburg": [-14, 12],
      "neuendorf-pommern": [14, 14],
      "aurich-ostfriesland": [-14, -4],
      "norwich-england": [-14, 4],
      "grand-pre-acadia": [-14, -12],
      "new-london-ct": [14, 6],
      "perquimans-nc": [14, 8],
      "albemarle-va": [14, 2],
      "houston-mn": [14, -4],
      "holton-ks": [-14, 4]
    };

    const shortLabels = {
      myrtle: "Myrtle",
      glenville: "Glenville",
      "salem-sf": "Salem / Sioux Falls",
      juniata: "Juniata Co., PA",
      "west-union": "West Union",
      "clermont-elgin": "Clermont & Elgin",
      westersode: "Cadenberge / Westersode",
      "bad-windsheim": "Bad Windsheim",
      eldorado: "Eldorado, IA",
      "bledsoe-tn": "Bledsoe Co., TN",
      "centralia-il": "Centralia, IL",
      "poseyville-in": "Poseyville, IN",
      "grandview-ia": "Grandview, IA",
      "nashua-waverly-ia": "Nashua / Waverly",
      "kirchheim-baden": "Heidelberg, Baden",
      "kappel-lolland": "Kappel, Lolland",
      "fyresdal-telemark": "Telemark, Norway",
      "hurdal-buskerud": "Hurdal & Buskerud, NO",
      "zidderich-mecklenburg": "Mecklenburg",
      "neuendorf-pommern": "Neuendorf / Kolberg",
      "aurich-ostfriesland": "Aurich, East Frisia",
      "norwich-england": "Norwich, England",
      "grand-pre-acadia": "Grand-Pré, Acadia",
      "new-london-ct": "New London, CT",
      "perquimans-nc": "Perquimans, NC",
      "albemarle-va": "Albemarle, VA",
      "houston-mn": "Houston, MN",
      "holton-ks": "Holton, KS / OK"
    };

    MARKERS.forEach((m, idx) => {
      const [x, y] = project(m.lng, m.lat);
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) return;
      const col = branchColor(categoryToBranch(m.category));
      const isSelected = m.id === state.selectedPlaceId;
      const [ox, oy] = labelOffsets[m.id] || [14, 0];
      const anchor = ox < 0 ? "end" : "start";
      const shortCity = shortLabels[m.id] || m.label.split(",")[0];
      const showLabel = isSelected ||
        (state.atlasRegion === "transatlantic" && ["zirkwitz", "fyresdal-telemark", "norwich-england", "kirchheim-baden", "grand-pre-acadia", "perquimans-nc", "austin", "salem-sf", "santa-rosa", "bledsoe-tn"].includes(m.id)) ||
        (state.atlasRegion === "europe" && !["sellin", "kussin", "neuendorf-pommern"].includes(m.id)) ||
        (state.atlasRegion === "america" && !["myrtle", "glenville", "elkader", "clermont-elgin", "eldorado", "nashua-waverly-ia", "manchester", "houston-mn", "juniata"].includes(m.id));

      svg += `
        <g class="atlas-pin" data-place="${m.id}" transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
          ${isSelected ? `<circle class="atlas-pin-ring" r="20" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="1.2" />` : ""}
          <circle r="${isSelected ? 10 : 7.5}" fill="${col}" stroke="${isDark ? "#080a0f" : "#ffffff"}" stroke-width="2" />
          <text y="0.5" text-anchor="middle" dominant-baseline="central" fill="${isDark ? "#080a0f" : "#ffffff"}" font-family="JetBrains Mono, monospace" font-size="8.5" font-weight="700">${idx + 1}</text>
          ${showLabel ? `
            <text x="${ox}" y="${oy}" text-anchor="${anchor}" fill="${isDark ? "#f4f5f8" : "#14161c"}"
              font-size="${isSelected ? 12 : 10.5}" font-weight="${isSelected ? 700 : 500}"
              stroke="${isDark ? "#090d16" : "#eef2f6"}" stroke-width="3.5" paint-order="stroke">
              ${escapeHtml(shortCity)}
            </text>
          ` : ""}
        </g>
      `;
    });

    svg += `</svg>`;
    container.innerHTML = svg;

    container.querySelectorAll(".atlas-pin").forEach((pin) => {
      pin.addEventListener("click", () => {
        stopAtlasPlay();
        selectPlace(pin.dataset.place);
      });
    });

    renderAtlasSidebar();
  }

  function selectPlace(placeId) {
    state.selectedPlaceId = placeId;
    const chIdx = TIMELINE_EVENTS.findIndex((e) => e.placeId === placeId);
    if (chIdx >= 0) state.activeChapterIdx = chIdx;
    renderAtlas();
  }

  function selectChapter(idx, autoZoom = true) {
    state.activeChapterIdx = idx;
    const ch = TIMELINE_EVENTS[idx];
    if (!ch) return;
    state.selectedPlaceId = ch.placeId;
    if (autoZoom) {
      if (EUROPE_PLACE_IDS.has(ch.placeId)) {
        state.atlasRegion = "europe";
      } else if (ch.placeId === "baltimore") {
        state.atlasRegion = "transatlantic";
      } else {
        state.atlasRegion = "america";
      }
      document.querySelectorAll("#atlasRegionGroup .pill-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.region === state.atlasRegion);
      });
    }
    renderAtlas();
  }

  function renderAtlasSidebar() {
    const place = PLACE_NOTES[state.selectedPlaceId] || PLACE_NOTES.zirkwitz;
    const marker = MARKERS_BY_ID.get(state.selectedPlaceId);
    const residents = PEOPLE.filter((p) => (p.placeIds || []).includes(state.selectedPlaceId));

    const placeCard = document.getElementById("atlasPlaceCard");
    placeCard.innerHTML = `
      <span class="eyebrow">${escapeHtml(place.era)} &middot; ${escapeHtml(marker?.category || "")}</span>
      <h3>${escapeHtml(place.title)}</h3>
      <p>${escapeHtml(place.summary)}</p>
      <div class="dossier-section-title" style="margin-bottom:8px;">Connected Ancestors (${residents.length})</div>
      <div class="place-residents">
        ${residents.map((p) => `
          <button class="resident-chip" data-person="${p.id}">
            <span class="branch-swatch" style="background:${branchColor(p.branch)}"></span>
            <span>${escapeHtml(p.shortName)}</span>
          </button>
        `).join("")}
      </div>
    `;
    placeCard.querySelectorAll(".resident-chip").forEach((btn) => {
      btn.addEventListener("click", () => openDossier(btn.dataset.person));
    });

    // Story bar
    const ch = TIMELINE_EVENTS[state.activeChapterIdx] || TIMELINE_EVENTS[0];
    document.getElementById("atlasStepEra").textContent = ch.lead;
    document.getElementById("atlasStepTitle").textContent = ch.title;

    const dotsEl = document.getElementById("atlasStepDots");
    dotsEl.innerHTML = TIMELINE_EVENTS.map(
      (ev, i) => `<button class="step-dot ${i === state.activeChapterIdx ? "active" : ""}" data-ch="${i}" title="${escapeHtml(ev.lead + " — " + ev.title)}"></button>`
    ).join("");
    dotsEl.querySelectorAll(".step-dot").forEach((d) => {
      d.addEventListener("click", () => {
        stopAtlasPlay();
        selectChapter(Number(d.dataset.ch), true);
      });
    });

    // Chapters list
    const listEl = document.getElementById("atlasChaptersList");
    listEl.innerHTML = TIMELINE_EVENTS.map((ev, i) => `
      <button class="chapter-item ${i === state.activeChapterIdx ? "active" : ""}" data-ch="${i}">
        <div class="chapter-lead">${escapeHtml(ev.lead)}</div>
        <div class="chapter-title">${escapeHtml(ev.title)}</div>
        <div class="chapter-detail">${escapeHtml(ev.detail)}</div>
      </button>
    `).join("");
    listEl.querySelectorAll(".chapter-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopAtlasPlay();
        selectChapter(Number(btn.dataset.ch), true);
      });
    });
  }

  function toggleAtlasPlay() {
    const btn = document.getElementById("atlasPlayBtn");
    if (state.atlasTimer) {
      stopAtlasPlay();
      return;
    }
    btn.innerHTML = `<svg viewBox="0 0 14 14" fill="currentColor"><rect x="3" y="2.5" width="3" height="9" rx="1"/><rect x="8" y="2.5" width="3" height="9" rx="1"/></svg><span>Pause</span>`;
    let idx = state.activeChapterIdx;
    selectChapter(idx, true);
    state.atlasTimer = setInterval(() => {
      idx = (idx + 1) % TIMELINE_EVENTS.length;
      selectChapter(idx, true);
    }, 3200);
  }

  function stopAtlasPlay() {
    if (state.atlasTimer) {
      clearInterval(state.atlasTimer);
      state.atlasTimer = null;
      const btn = document.getElementById("atlasPlayBtn");
      if (btn) btn.innerHTML = `<svg viewBox="0 0 14 14" fill="currentColor"><path d="M3.5 2.4 11.5 7 3.5 11.6V2.4Z"/></svg><span>Play Journey</span>`;
    }
  }

  // ==================== VIEW 5: EDITORIAL CHRONICLE & RESEARCH VAULT ====================
  function inlineLink(id, label, variant = "") {
    return `<button class="inline-person-link ${variant}" data-person="${id}">${escapeHtml(label)}</button>`;
  }

  function renderChronicle() {
    // Stories
    const storiesEl = document.getElementById("storiesGrid");
    storiesEl.innerHTML = `
      <article class="story-card">
        <span class="eyebrow">Paternal Line &middot; 12 Generations &middot; 1625–2026</span>
        <h3>Story of the Penning, Gieser &amp; Flatten Line</h3>
        <p>Your paternal ancestry now spans <strong>401 years</strong> across four European homelands. Through ${inlineLink("arthur-gieser", "Arthur Gieser")}’s father ${inlineLink("johann-jakob-gieser-1846", "Johann Jakob Gieser")} (1846–1926), German Protestant church books in <strong>Kirchheim &amp; Heidelberg, Baden</strong> trace the Gieser, Pfisterer, Ulrich, and Deutsch families all the way back to ${inlineLink("philipp-gieser", "Philipp Gieser")} (1655–1697) and ${inlineLink("peter-deutsch", "Peter Deutsch")} (1635–1724). Arthur’s mother, ${inlineLink("mary-olson-1864", "Mary Olson")} (1864–1960), adds a deep Danish root on <strong>Lolland Island</strong> (${inlineLink("hendrik-olsen", "Hendrik Olsen")} &rarr; ${inlineLink("niels-rod-1625", "Niels Rød")}, b. 1625 in Kappel)—while ${inlineLink("emma-flatten", "Emma Anderena Flatten")}’s parents ${inlineLink("ole-o-flatten", "Ole O. Flatten")} and ${inlineLink("ingebor-moen", "Ingebor Moen")} trace back to 1700 in <strong>Fyresdal &amp; Mo, Telemark, Norway</strong> (${inlineLink("ole-tarjesen-flaten", "Ole Tarjesen Flaten")} sailed in 1871 on the bark <em>Rjukan</em>).</p>
        <p>On the Penning–Weber–Hansen half, Pomeranian church books trace ${inlineLink("augusta-weber", "Augusta Weber")} back to 1754 in Zirkwitz (${inlineLink("maria-ziemer", "Maria Ziemer")}), where she married German-born ${inlineLink("peter-penning", "Peter Stanley Penning")} (1868–1924, son of ${inlineLink("john-penning", "John Penning")} &amp; Sophia). Their son ${inlineLink("erhart-penning", "Erhart Penning")} married ${inlineLink("hazel-hansen", "Hazel Hansen")} in 1929, whose Danish ancestors (${inlineLink("jorgen-hansen", "Jørgen Hansen")} &amp; ${inlineLink("anna-andersen", "Anna Andersen")}) now climb back to 1709–1723 across Zealand (${inlineLink("anders-olsen-1752", "Anders Olsen")} &amp; ${inlineLink("niels-steffensen", "Niels Steffensen")}).</p>
      </article>
      <article class="story-card">
        <span class="eyebrow" style="color:var(--branch-eichmann);">Maternal Line &middot; 11 Generations &middot; 1682–2026</span>
        <h3>Story of the Eichmann, Horning, Grapes &amp; Bramow Line</h3>
        <p>Your maternal tree unites German pioneers with unexpected <strong>French-Acadian</strong> and <strong>Colonial New England</strong> roots. ${inlineLink("ludwig-eichman", "Ludwig John Eichman", "maternal")} (1852–1924) and ${inlineLink("ernestine-schultz", "Ernestine Schultz", "maternal")} (daughter of ${inlineLink("augusta-retzlaf", "Augusta Retzlaf", "maternal")}, 1829–1919) emigrated from Gerzlow, Brandenburg in 1883 to Lake County, South Dakota. Their son ${inlineLink("edward-eichmann", "Edward Eichmann", "maternal")} married ${inlineLink("frances-horning", "Frances Johana Horning", "maternal")}, whose parents ${inlineLink("robert-horning", "Robert Horning", "maternal")} and ${inlineLink("louise-schwader", "Louise Schwader", "maternal")} now unlock <strong>Neuendorf, Pomerania</strong> (${inlineLink("johann-horning-1790", "Johann Hörning", "maternal")}), <strong>Mecklenburg-Schwerin</strong> (${inlineLink("fritz-schwader", "Fritz Schwader", "maternal")} &amp; ${inlineLink("louisa-wittenberg", "Louisa Wittenberg", "maternal")}), and 1742 Kolberg (${inlineLink("joachim-pierstorff-1742", "Joachim Pierstorff", "maternal")}).</p>
        <p>On your grandmother ${inlineLink("eleanor-grapes", "Eleanor Grapes", "maternal")}’s side, FamilySearch confirmed ${inlineLink("chester-grapes", "Chester Burdette Grapes", "maternal")} (b. Kingfisher, OK) as the son of ${inlineLink("james-grapes-sr", "James E. Grapes Sr.", "maternal")} &amp; ${inlineLink("augusta-lamphiear", "Augusta Lamphiear", "maternal")}—unlocking both <strong>Colonial Connecticut</strong> (${inlineLink("solomon-lamphere-1708", "Solomon Lamphere", "maternal")}, 1708–1782, Norwich) and <strong>Grand-Pré, Acadia (Nova Scotia)</strong> (${inlineLink("jean-baptiste-landry-1699", "Jean Baptiste Landry", "maternal")}, m. 1714 at Saint-Charles-des-Mines!). Meanwhile, ${inlineLink("isadora-bramow", "Isadora Bramow", "maternal")}’s parents ${inlineLink("frederick-bramow", "Frederick Christian Bramow", "maternal")} (sailed 1891 on <em>Rhaetia</em>) and ${inlineLink("minnie-sommer", "Minnie Sommer", "maternal")} hail from <strong>Zidderich &amp; Crivitz, Mecklenburg-Schwerin</strong>.</p>
      </article>
      <article class="story-card span-wide">
        <span class="eyebrow" style="color:var(--branch-drewes);">Stephanie’s Lineage &middot; 10 Generations &middot; 1710 Quaker NC, Norway, Hanover, Bavaria &amp; Pomerania</span>
        <h3>Story of the Drewes, Koester, Guyer &amp; Christianson Line</h3>
        <p>Your wife ${inlineLink("stephanie-penning", "Stephanie (Drewes) Penning", "spouse")} grew up in West Union, Iowa alongside ${inlineLink("dawn-creed", "Dawn Creed", "spouse")} and ${inlineLink("greg-drewes", "Greg Drewes", "spouse")}. On ${inlineLink("steve-drewes", "Steve Drewes", "spouse")}’s side, ${inlineLink("rodney-drewes", "Rodney Drewes", "spouse")} and ${inlineLink("gertrude-koester", "Gertrude Koester", "spouse")} unite neighbors from northern Germany: ${inlineLink("henry-drewes", "Henry Drewes", "spouse")}’s parents ${inlineLink("dietrich-drews", "Dietrich Drews", "spouse")} &amp; ${inlineLink("anna-winter", "Anna Winter", "spouse")} married in <strong>Cadenberge, Hanover</strong> (1850, climbing to ${inlineLink("claus-drewes-1767", "Claus Drewes", "spouse")}, b. 1767)—just four miles from ${inlineLink("johann-koster", "Johann Köster", "spouse")}’s home in Westersode! ${inlineLink("clara-hanneman", "Clara Hanneman", "spouse")} adds Pomeranian roots via ${inlineLink("fredericka-groth", "Fredericka Groth", "spouse")} (1842–1935), alongside ${inlineLink("anna-maria-trapp", "Anna Maria Trapp", "spouse")} from Bad Windsheim, Bavaria.</p>
        <p>On ${inlineLink("olivia-guyer", "Olivia Guyer", "spouse")}’s side, FamilySearch revealed a surprise: ${inlineLink("ethan-guyer-sr", "Ethan Grant Guyer", "spouse")} (1864–1954) descends from <strong>Colonial Quaker pioneers in Perquimans County, North Carolina</strong>—climbing through ${inlineLink("jesse-elias-guyer", "Jesse Elias", "spouse")}, ${inlineLink("samuel-guyer-1816", "Samuel", "spouse")} &amp; ${inlineLink("eliza-albertson", "Eliza Albertson", "spouse")}, and ${inlineLink("jesse-guyer-1777", "Jesse", "spouse")} to ${inlineLink("john-guyer-1710", "John Guyer I", "spouse")} (1710–1754)! Equally rich are Olivia’s three <strong>Norwegian parish lines</strong>: ${inlineLink("emma-nelson", "Emma Josephine Nelson", "spouse")} from <strong>Hurdal, Akershus</strong> (${inlineLink("ole-christian-nilsen", "Ole Christian Nilsen", "spouse")}), ${inlineLink("ole-christianson", "Ole Christianson", "spouse")} from <strong>Nes &amp; Flå, Buskerud</strong> (${inlineLink("christian-grimsgaard", "Christian Grimsgaard", "spouse")}, 1816), and wife ${inlineLink("clara-ruroden", "Clara Josephine Ruroden", "spouse")} from <strong>Gran, Oppland</strong> (${inlineLink("thorsten-ruroden", "Thorsten Ruroden", "spouse")}).</p>
      </article>
      <article class="story-card">
        <span class="eyebrow" style="color:var(--branch-pagel);">Julie’s Lineage &middot; 7 Generations &middot; 1793 East Frisia &amp; Mecklenburg &rarr; Iowa</span>
        <h3>Story of Julie (Pagel) Drewes’s Line</h3>
        <p>${inlineLink("greg-drewes", "Greg Drewes", "spouse")} and ${inlineLink("julie-pagel", "Julie (Pagel) Drewes", "pagel")} raise sons ${inlineLink("sean-drewes", "Sean", "pagel")} and ${inlineLink("daniel-drewes", "Daniel", "pagel")} in Waverly, Iowa. FamilySearch records unlocked both of ${inlineLink("duane-pagel", "Duane Pagel", "pagel")}’s parents—${inlineLink("carl-pagel", "Carl Louis Pagel", "pagel")} (1905–1981) and ${inlineLink("anna-jurgens", "Anna Sylvia Jurgens", "pagel")}—all the way back to <strong>East Frisia</strong> and <strong>Mecklenburg, Germany</strong>!</p>
        <p>Carl’s father ${inlineLink("louis-fred-pagel", "Louis Fred Pagel", "pagel")} (1872 Holton, KS – 1955 Shell Rock, IA) was the son of Mecklenburg immigrant ${inlineLink("carl-pagel-1840", "Carl Pagel", "pagel")} (b. 1840), while mother ${inlineLink("alice-poppen", "Alice Harms Poppen", "pagel")} (1874 Oldeborg) and Anna’s parents ${inlineLink("george-juergens", "George Juergens", "pagel")} (1884 Viktorbur) &amp; ${inlineLink("jennie-weichers", "Jennie Weichers", "pagel")} trace through <strong>Aurich, Engerhafe, Visquard, Hesel &amp; Strackholt</strong> back to 1793.</p>
      </article>
      <article class="story-card">
        <span class="eyebrow" style="color:var(--branch-creed);">Garry’s Lineage &middot; 11 Generations &middot; Colonial Virginia, England, TN, IL, IN &amp; OK &rarr; Iowa</span>
        <h3>Story of Garry Creed’s Line</h3>
        <p>${inlineLink("dawn-creed", "Dawn Creed", "spouse")} and ${inlineLink("garry-creed-jr", "Garry Creed Jr.", "creed")} raise ${inlineLink("bethany-creed", "Bethany", "creed")}, ${inlineLink("kyle-creed", "Kyle", "creed")}, ${inlineLink("tyler-creed", "Tyler", "creed")}, and ${inlineLink("hannah-creed", "Hannah", "creed")} in Center Point, Iowa. On Garry’s mother ${inlineLink("linda-miller", "Linda Lou Miller", "creed")}’s side, ${inlineLink("laverne-miller", "LaVerne Albert Miller", "creed")} (b. 1919 Chelsea, OK) and ${inlineLink("violet-christmas", "Violet Louise Christmas", "creed")} (b. 1923 Posey Co., IN) trace back through ${inlineLink("john-albert-miller", "John Albert Miller", "creed")} and ${inlineLink("alva-christmas", "Alva Earl Christmas", "creed")} across Indiana, Arkansas, Kentucky, and Oklahoma.</p>
        <p>On ${inlineLink("garry-creed-sr", "Garry Sr.", "creed")}’s side, ${inlineLink("dwight-creed", "Dwight Creed", "creed")} &amp; ${inlineLink("donna-carter", "Donna Carter", "creed")} (parents ${inlineLink("charlie-carter", "Charley Carter", "creed")} &amp; ${inlineLink("fannie-williams", "Fanny Williams", "creed")}) connect through ${inlineLink("james-creed-sr", "Capt. James Henderson Creed", "creed")} &amp; ${inlineLink("stacey-randolph", "Stacey Randolph", "creed")} straight into <strong>Colonial Virginia</strong>: ${inlineLink("peyton-randolph", "Peyton Randolph", "creed")} (1760–1851) &rarr; ${inlineLink("henry-randolph-1710", "Henry Randolph", "creed")} (1710 England &rarr; Albemarle Co., VA, confirmed!), plus a Probable Creed chain through ${inlineLink("matthew-creed-1722", "Matthew Creed", "creed")} (Orange Co., VA) to ${inlineLink("matthew-john-creed-1691", "Matthew John Creed", "creed")} (m. 1710 Norwich, England).</p>
      </article>
    `;
    storiesEl.querySelectorAll(".inline-person-link").forEach((btn) => {
      btn.addEventListener("click", () => openDossier(btn.dataset.person));
    });

    // Conflicts
    const conflictsEl = document.getElementById("conflictsGrid");
    conflictsEl.innerHTML = CONFLICTS.map((c) => `
      <div class="conflict-card">
        <div class="conflict-head">
          <h3>${escapeHtml(c.person)}</h3>
          <span class="conflict-badge">Conflict</span>
        </div>
        <div class="conflict-box">
          <strong>${escapeHtml(c.claimA.source)}</strong>
          <p>${escapeHtml(c.claimA.detail)}</p>
        </div>
        <div class="conflict-box">
          <strong>${escapeHtml(c.claimB.source)}</strong>
          <p>${escapeHtml(c.claimB.detail)}</p>
        </div>
        <button class="mini-link-btn" data-person="${c.personId}">Inspect full dossier &rarr;</button>
      </div>
    `).join("");
    conflictsEl.querySelectorAll("[data-person]").forEach((btn) => {
      btn.addEventListener("click", () => openDossier(btn.dataset.person));
    });

    // Collateral relatives
    const colEl = document.getElementById("collateralGrid");
    const lineColorMap = {
      paternal: "var(--branch-penning)",
      maternal: "var(--branch-eichmann)",
      spouse: "var(--branch-drewes)",
      pagel: "var(--branch-pagel)",
      creed: "var(--branch-creed)"
    };
    const lineLabelMap = {
      paternal: "paternal line",
      maternal: "maternal line",
      spouse: "drewes & guyer",
      pagel: "pagel & oleson",
      creed: "creed & miller"
    };
    colEl.innerHTML = COLLATERAL.map((g) => `
      <div class="collateral-card">
        <span class="eyebrow" style="color:${lineColorMap[g.line] || "var(--branch-penning)"};">${lineLabelMap[g.line] || (g.line + " line")}</span>
        <h3>${escapeHtml(g.title)}</h3>
        <div class="collateral-source">${escapeHtml(g.source)}</div>
        <div class="collateral-chips">
          ${g.items.map((it) => `<span class="collateral-chip">${escapeHtml(it)}</span>`).join("")}
        </div>
      </div>
    `).join("");

    // Top 3 Unlocks
    document.getElementById("topUnlocksGrid").innerHTML = TOP_UNLOCKS.map((u) => `
      <div class="unlock-card">
        <span class="unlock-num">PRIORITY ${u.num}</span>
        <h3>${escapeHtml(u.title)}</h3>
        <p>${escapeHtml(u.detail)}</p>
      </div>
    `).join("");

    renderDeadEnds();
  }

  function renderDeadEnds() {
    const resolvedCount = DEAD_ENDS.filter((d) => state.resolvedLeads[d.id]).length;
    const pct = Math.round((resolvedCount / DEAD_ENDS.length) * 100);
    document.getElementById("frontierProgress").innerHTML = `
      <span>${resolvedCount} / ${DEAD_ENDS.length} unlocked</span>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
    `;

    const grid = document.getElementById("deadEndsGrid");
    grid.innerHTML = DEAD_ENDS.map((d) => {
      const checked = !!state.resolvedLeads[d.id];
      return `
        <div class="deadend-card ${checked ? "resolved" : ""}">
          <div class="deadend-top">
            <label class="deadend-check-label">
              <input type="checkbox" data-lead="${d.id}" ${checked ? "checked" : ""} />
              <span class="deadend-surname" style="border-left:3px solid ${branchColor(d.branch)};">${escapeHtml(d.surname)}</span>
            </label>
            <button class="mini-link-btn" data-locate="${d.personId}">Locate in Tree &rarr;</button>
          </div>
          <h4>${escapeHtml(d.title)}</h4>
          <p>${escapeHtml(d.detail)}</p>
          <div class="deadend-footer">
            <div class="record-tags">
              ${d.recordsNeeded.map((r) => `<span class="record-tag">${escapeHtml(r)}</span>`).join("")}
            </div>
          </div>
        </div>
      `;
    }).join("");

    grid.querySelectorAll("input[type='checkbox']").forEach((cb) => {
      cb.addEventListener("change", () => {
        state.resolvedLeads[cb.dataset.lead] = cb.checked;
        saveResolvedLeads();
        renderDeadEnds();
        renderTree();
      });
    });

    grid.querySelectorAll("[data-locate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.locate;
        switchView("tree");
        state.pinnedTraceId = pid;
        updateTreeVisualStates();
        focusNodeInTree(pid, 0.94);
        openDossier(pid, true);
      });
    });
  }

  // ==================== ANCESTOR DOSSIER DRAWER ====================
  function openDossier(personId, scrollToFrontier = false) {
    const p = PEOPLE_BY_ID.get(personId);
    if (!p) return;
    state.selectedId = personId;

    const drawer = document.getElementById("dossierDrawer");
    const backdrop = document.getElementById("drawerBackdrop");
    const body = document.getElementById("dossierBody");

    document.getElementById("dossierAhn").textContent = p.ahn ? `AHN #${p.ahn} · GEN ${GEN_ROMAN[p.gen]}` : `GEN ${GEN_ROMAN[p.gen]} · ${p.gen === 0 ? "NEXT GEN" : "SIBLING"}`;

    const chain = getLineageToRoot(personId).reverse(); // James → ... → Person
    const father = p.fatherId ? PEOPLE_BY_ID.get(p.fatherId) : null;
    const mother = p.motherId ? PEOPLE_BY_ID.get(p.motherId) : null;
    const spouse = p.spouseId ? PEOPLE_BY_ID.get(p.spouseId) : null;
    const child = p.childId ? PEOPLE_BY_ID.get(p.childId) : null;
    const extraChildren = (p.childrenIds || []).map((id) => PEOPLE_BY_ID.get(id)).filter(Boolean);
    const siblings = [];
    if (p.siblingIds) {
      for (const sid of p.siblingIds) { const sp = PEOPLE_BY_ID.get(sid); if (sp) siblings.push(sp); }
    } else if (p.isSibling) {
      const jp = PEOPLE_BY_ID.get("james-penning");
      if (jp) siblings.push(jp);
    } else if (p.gen === 0) {
      for (const other of PEOPLE) {
        if (other.gen === 0 && other.id !== p.id && other.fatherId === p.fatherId && other.motherId === p.motherId) {
          siblings.push(other);
        }
      }
    }
    const lead = p.brickWall ? DEAD_ENDS_BY_ID.get(p.brickWall) : null;
    const col = branchColor(p.branch);
    const branchLabel = (BRANCHES[p.branch] || BRANCHES.root).label;

    const vitals = [];
    if (p.parents) vitals.push(["Parents", p.parents]);
    if (!p.living && p.birth) vitals.push(["Born", p.birth]);
    if (!p.living && p.marriage) vitals.push(["Marriage", p.marriage]);
    if (p.living && p.marriage) vitals.push(["Spouse", p.marriage]);
    if (!p.living && p.death) vitals.push(["Died", p.death]);
    if (!p.living && p.burial) vitals.push(["Burial", p.burial]);
    if (!p.living && p.places) vitals.push(["Places lived", p.places]);
    if (p.matchNote) vitals.push(["Record match", p.matchNote]);

    const kinHtml = [];
    if (father) kinHtml.push(`<button class="kin-chip" data-open="${father.id}"><span class="kin-role">Father</span><span>${escapeHtml(father.shortName)}</span></button>`);
    if (mother) kinHtml.push(`<button class="kin-chip" data-open="${mother.id}"><span class="kin-role">Mother</span><span>${escapeHtml(mother.shortName)}</span></button>`);
    if (spouse) kinHtml.push(`<button class="kin-chip" data-open="${spouse.id}"><span class="kin-role">Spouse</span><span>${escapeHtml(spouse.shortName)}</span></button>`);
    for (const sib of siblings) {
      const role = ["maren-penning", "dawn-creed", "stephanie-penning", "hazel-penning", "sophie-penning", "bethany-creed", "hannah-creed"].includes(sib.id)
        ? "Sister"
        : (["james-penning", "greg-drewes", "leo-penning", "logan-penning", "sean-drewes", "daniel-drewes", "kyle-creed", "tyler-creed"].includes(sib.id) ? "Brother" : "Sibling");
      kinHtml.push(`<button class="kin-chip" data-open="${sib.id}"><span class="kin-role">${role}</span><span>${escapeHtml(sib.shortName)}</span></button>`);
    }
    if (extraChildren.length) {
      for (const ch of extraChildren) {
        kinHtml.push(`<button class="kin-chip" data-open="${ch.id}"><span class="kin-role">Child</span><span>${escapeHtml(ch.shortName)}</span></button>`);
      }
    } else if (child) {
      kinHtml.push(`<button class="kin-chip" data-open="${child.id}"><span class="kin-role">Child</span><span>${escapeHtml(child.shortName)}</span></button>`);
    }

    body.innerHTML = `
      <div class="dossier-hero">
        <div class="dossier-badges">
          <span class="status-badge ${p.confidence === "Confirmed" ? "confirmed" : "probable"}">● ${escapeHtml(p.confidence)}</span>
          <span class="status-badge branch"><span class="branch-swatch" style="background:${col};"></span>${escapeHtml(branchLabel)}</span>
          ${p.living ? `<span class="status-badge confirmed">Living · Privacy Protected</span>` : ""}
        </div>
        <h2 class="dossier-name">${escapeHtml(p.name)}</h2>
        <div class="dossier-rel">${escapeHtml(p.relationship)}${p.years ? " &middot; " + escapeHtml(p.years) : ""}</div>
      </div>

      <div class="dossier-actions">
        <button class="dossier-btn primary" id="traceInTreeBtn">✦ Trace Bloodline in Tree</button>
        ${(p.placeIds && p.placeIds.length) ? `<button class="dossier-btn" id="showOnAtlasBtn">◎ View on Atlas</button>` : ""}
      </div>

      ${chain.length > 1 ? `
        <div>
          <h3 class="dossier-section-title">Direct Lineage Path (${chain.length - 1} steps from ${escapeHtml(chain[0].shortName.split(" ")[0])})</h3>
          <div class="lineage-trail">
            ${chain.map((c, idx) => `
              ${idx > 0 ? `<span class="trail-arrow">→</span>` : ""}
              <button class="trail-chip ${c.id === p.id ? "current" : ""}" data-open="${c.id}">${escapeHtml(c.shortName)}</button>
            `).join("")}
          </div>
        </div>
      ` : ""}

      ${p.bio ? `
        <div>
          <h3 class="dossier-section-title">Biographical Note</h3>
          <p class="dossier-bio">${escapeHtml(p.bio)}</p>
        </div>
      ` : ""}

      ${kinHtml.length ? `
        <div>
          <h3 class="dossier-section-title">Immediate Tree Connections</h3>
          <div class="kin-chips">${kinHtml.join("")}</div>
        </div>
      ` : ""}

      <div>
        <h3 class="dossier-section-title">Archival Vitals &amp; Verification</h3>
        <div class="vitals-list">
          ${vitals.map(([k, v]) => `
            <div class="vital-row">
              <span class="vital-label">${escapeHtml(k)}</span>
              <span class="vital-value">${escapeHtml(v)}</span>
            </div>
          `).join("")}
        </div>
      </div>

      ${p.conflict ? `
        <div class="conflict-callout">
          <strong>Documented Source Conflict</strong>
          ${escapeHtml(p.conflict)}
        </div>
      ` : ""}

      ${lead ? `
        <div class="frontier-callout" id="dossierFrontierBlock">
          <strong>Research Frontier · Next Unlock</strong>
          ${escapeHtml(lead.detail)}
        </div>
      ` : ""}

      <div>
        <h3 class="dossier-section-title">Primary Sources (${p.sources.length})</h3>
        <div class="sources-list">
          ${p.sources.map((s) => `
            <a class="source-link" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
              <span>${escapeHtml(s.label)}</span>
              <span class="source-ext">↗</span>
            </a>
          `).join("")}
        </div>
      </div>
    `;

    body.querySelectorAll("[data-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.dataset.open;
        openDossier(nextId);
        if (state.view === "tree") focusNodeInTree(nextId, state.cam.scale);
      });
    });

    const traceBtn = document.getElementById("traceInTreeBtn");
    if (traceBtn) {
      traceBtn.addEventListener("click", () => {
        state.pinnedTraceId = p.id;
        switchView("tree");
        updateTreeVisualStates();
        focusNodeInTree(p.id, 0.9);
      });
    }

    const atlasBtn = document.getElementById("showOnAtlasBtn");
    if (atlasBtn && p.placeIds && p.placeIds.length) {
      atlasBtn.addEventListener("click", () => {
        closeDossier();
        state.selectedPlaceId = p.placeIds[0];
        if (EUROPE_PLACE_IDS.has(state.selectedPlaceId)) {
          state.atlasRegion = "europe";
        } else {
          state.atlasRegion = "america";
        }
        document.querySelectorAll("#atlasRegionGroup .pill-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.region === state.atlasRegion);
        });
        switchView("atlas");
      });
    }

    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    backdrop.hidden = false;
    updateTreeVisualStates();

    if (scrollToFrontier) {
      const fb = document.getElementById("dossierFrontierBlock");
      if (fb) setTimeout(() => fb.scrollIntoView({ behavior: "smooth", block: "center" }), 180);
    } else {
      body.scrollTop = 0;
    }
  }

  function closeDossier() {
    state.selectedId = null;
    document.getElementById("dossierDrawer").classList.remove("open");
    document.getElementById("dossierDrawer").setAttribute("aria-hidden", "true");
    document.getElementById("drawerBackdrop").hidden = true;
    updateTreeVisualStates();
  }

  function stepDossier(delta) {
    if (!state.selectedId) return;
    const idx = PEOPLE.findIndex((p) => p.id === state.selectedId);
    if (idx < 0) return;
    const next = PEOPLE[(idx + delta + PEOPLE.length) % PEOPLE.length];
    openDossier(next.id);
    if (state.view === "tree") focusNodeInTree(next.id, state.cam.scale);
  }

  // ==================== COMMAND PALETTE (⌘K) ====================
  function openCmd() {
    state.cmdOpen = true;
    const overlay = document.getElementById("cmdOverlay");
    const input = document.getElementById("cmdInput");
    overlay.hidden = false;
    input.value = "";
    state.cmdIndex = 0;
    renderCmdResults("");
    setTimeout(() => input.focus(), 20);
  }

  function closeCmd() {
    state.cmdOpen = false;
    document.getElementById("cmdOverlay").hidden = true;
  }

  function renderCmdResults(query) {
    const q = query.trim().toLowerCase();
    const results = [];

    // People matches
    const peopleMatches = PEOPLE.filter((p) => {
      if (!q) return p.gen <= 4 || p.id === "carl-weber" || p.id === "maria-ziemer" || p.id === "ludwig-eichman";
      const hay = [p.name, p.shortName, p.relationship, p.subline, p.places || "", p.birth || "", p.death || "", p.burial || "", p.years || "", p.bio || "", p.conflict ? "conflict" : ""].join(" ").toLowerCase();
      return hay.includes(q);
    }).slice(0, 12);

    for (const p of peopleMatches) {
      results.push({
        group: "Ancestors",
        title: p.name,
        sub: `${p.relationship} · ${p.subline}`,
        meta: p.living ? "Living" : (p.years || `Gen ${p.gen}`),
        color: branchColor(p.branch),
        action: () => {
          closeCmd();
          openDossier(p.id);
          if (state.view === "tree") {
            state.pinnedTraceId = p.id;
            updateTreeVisualStates();
            focusNodeInTree(p.id, 0.94);
          }
        }
      });
    }

    // Place matches
    const placeMatches = MARKERS.filter((m) => {
      if (!q) return false;
      return (m.label + " " + m.detail + " " + m.category).toLowerCase().includes(q);
    });

    for (const m of placeMatches) {
      results.push({
        group: "Historic Places",
        title: m.label,
        sub: m.detail,
        meta: "Atlas",
        color: branchColor(categoryToBranch(m.category)),
        action: () => {
          closeCmd();
          state.selectedPlaceId = m.id;
          state.atlasRegion = EUROPE_PLACE_IDS.has(m.id) ? "europe" : "america";
          switchView("atlas");
        }
      });
    }

    state.cmdItems = results;
    state.cmdIndex = Math.min(state.cmdIndex, Math.max(0, results.length - 1));

    const container = document.getElementById("cmdResults");
    if (!results.length) {
      container.innerHTML = `<div style="padding:28px; text-align:center; color:var(--text-tertiary);">No matching ancestors or places for “${escapeHtml(query)}”</div>`;
      return;
    }

    let html = "";
    let lastGroup = "";
    results.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        html += `<div class="cmd-group-title">${escapeHtml(item.group)}</div>`;
      }
      html += `
        <button class="cmd-item ${idx === state.cmdIndex ? "active" : ""}" data-idx="${idx}">
          <div class="cmd-item-main">
            <span class="branch-swatch" style="background:${item.color}"></span>
            <div style="min-width:0;">
              <div class="cmd-item-title">${escapeHtml(item.title)}</div>
              <div class="cmd-item-sub">${escapeHtml(item.sub)}</div>
            </div>
          </div>
          <span class="cmd-item-meta">${escapeHtml(item.meta)}</span>
        </button>
      `;
    });

    container.innerHTML = html;
    container.querySelectorAll(".cmd-item").forEach((el) => {
      el.addEventListener("click", () => {
        const item = state.cmdItems[Number(el.dataset.idx)];
        if (item) item.action();
      });
    });
  }

  // ==================== BUILD STATIC CHROME & BIND EVENTS ====================
  function buildDockControls() {
    // Generation Jump Pills (0..XI)
    const genPills = document.getElementById("genJumpPills");
    genPills.innerHTML = Array.from({ length: 12 }, (_, g) => {
      return `<button class="gen-pill" data-gen="${g}" title="Jump to Generation ${GEN_ROMAN[g]} (${GEN_TITLES[g]})">${GEN_ROMAN[g]}</button>`;
    }).join("");
    genPills.querySelectorAll(".gen-pill").forEach((btn) => {
      btn.addEventListener("click", () => focusGenerationInTree(Number(btn.dataset.gen)));
    });

    // Branch Legend Chips
    const legendEl = document.getElementById("branchLegend");
    const keys = ["penning-weber", "hansen-andersen", "gieser-flatten", "eichmann-horning", "grapes-bramow", "drewes-guyer", "pagel-oleson", "creed-miller"];
    legendEl.innerHTML = keys.map((k) => {
      const b = BRANCHES[k];
      const shortLbl = b.label.split(" & ")[0];
      return `
        <button class="branch-chip" data-branch="${k}" title="Highlight ${escapeHtml(b.label)} (${escapeHtml(b.short)})">
          <span class="branch-swatch" style="background:${branchColor(k)}"></span>
          <span>${escapeHtml(shortLbl)}</span>
        </button>
      `;
    }).join("");
    legendEl.querySelectorAll(".branch-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.branch;
        state.branchHighlight = state.branchHighlight === k ? null : k;
        legendEl.querySelectorAll(".branch-chip").forEach((c) => c.classList.toggle("active", c.dataset.branch === state.branchHighlight));
        updateTreeVisualStates();
      });
    });
  }

  function exportDatasetJson() {
    const blob = new Blob([JSON.stringify(DATA, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "penning-eichmann-family-tree.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function initEvents() {
    // View tabs
    document.querySelectorAll(".view-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Brand Home reset
    document.getElementById("brandHomeBtn").addEventListener("click", () => {
      state.pinnedTraceId = null;
      state.branchHighlight = null;
      document.querySelectorAll(".branch-chip").forEach((c) => c.classList.remove("active"));
      switchView("tree");
      updateTreeVisualStates();
      fitTreeToViewport(false);
    });

    // Theme Toggle
    document.getElementById("themeToggle").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
      buildDockControls();
    });

    // Export JSON
    document.getElementById("exportBtn").addEventListener("click", exportDatasetJson);

    // Tree filters
    document.querySelectorAll("[data-line]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lineFilter = btn.dataset.line;
        document.querySelectorAll("[data-line]").forEach((b) => b.classList.toggle("active", b.dataset.line === state.lineFilter));
        updateTreeVisualStates();
        if (state.lineFilter === "all") {
          fitTreeToViewport(false);
        } else {
          focusFilteredNodes();
        }
      });
    });

    document.querySelectorAll("[data-conf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.confFilter = btn.dataset.conf;
        document.querySelectorAll("[data-conf]").forEach((b) => b.classList.toggle("active", b.dataset.conf === state.confFilter));
        updateTreeVisualStates();
      });
    });

    document.getElementById("toggleFrontiers").addEventListener("click", (e) => {
      state.showFrontiers = !state.showFrontiers;
      e.currentTarget.classList.toggle("active", state.showFrontiers);
      renderTree();
    });

    document.getElementById("toggleOrientation").addEventListener("click", (e) => {
      state.orientation = state.orientation === "horizontal" ? "vertical" : "horizontal";
      document.getElementById("orientationLabel").textContent = state.orientation === "horizontal" ? "Horizontal" : "Vertical";
      e.currentTarget.classList.toggle("active", state.orientation === "vertical");
      renderTree();
      fitTreeToViewport(false);
    });

    document.getElementById("bloodlineClear").addEventListener("click", () => {
      state.pinnedTraceId = null;
      updateTreeVisualStates();
    });

    // Zoom buttons
    document.getElementById("zoomInBtn").addEventListener("click", () => {
      const vp = document.getElementById("treeViewport");
      const newS = Math.min(1.85, state.cam.scale * 1.2);
      const r = newS / state.cam.scale;
      animateCamera(vp.clientWidth / 2 - (vp.clientWidth / 2 - state.cam.x) * r, vp.clientHeight / 2 - (vp.clientHeight / 2 - state.cam.y) * r, newS, 220);
    });
    document.getElementById("zoomOutBtn").addEventListener("click", () => {
      const vp = document.getElementById("treeViewport");
      const newS = Math.max(0.28, state.cam.scale / 1.2);
      const r = newS / state.cam.scale;
      animateCamera(vp.clientWidth / 2 - (vp.clientWidth / 2 - state.cam.x) * r, vp.clientHeight / 2 - (vp.clientHeight / 2 - state.cam.y) * r, newS, 220);
    });
    document.getElementById("fitTreeBtn").addEventListener("click", () => fitTreeToViewport(false));
    document.getElementById("centerRootBtn").addEventListener("click", () => focusNodeInTree("james-penning", 0.96));

    // Fan chart controls
    document.querySelectorAll("[data-fan-root]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fanRoot = btn.dataset.fanRoot;
        document.querySelectorAll("[data-fan-root]").forEach((b) => b.classList.toggle("active", b.dataset.fanRoot === state.fanRoot));
        renderFanChart();
      });
    });
    document.querySelectorAll("[data-fan-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fanMode = btn.dataset.fanMode;
        document.querySelectorAll("[data-fan-mode]").forEach((b) => b.classList.toggle("active", b.dataset.fanMode === state.fanMode));
        renderFanChart();
      });
    });
    document.getElementById("fanShowFrontiers").addEventListener("click", (e) => {
      state.fanShowFrontiers = !state.fanShowFrontiers;
      e.currentTarget.classList.toggle("active", state.fanShowFrontiers);
      renderFanChart();
    });

    // Timeline controls
    document.querySelectorAll("[data-tsort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timelineSort = btn.dataset.tsort;
        document.querySelectorAll("[data-tsort]").forEach((b) => b.classList.toggle("active", b.dataset.tsort === state.timelineSort));
        renderTimeline();
      });
    });
    document.getElementById("yearScrubber").addEventListener("input", (e) => {
      stopTimelinePlay();
      setScrubYear(Number(e.target.value));
    });
    document.getElementById("timelinePlayBtn").addEventListener("click", toggleTimelinePlay);

    // Atlas controls
    document.querySelectorAll("#atlasRegionGroup .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopAtlasPlay();
        state.atlasRegion = btn.dataset.region;
        document.querySelectorAll("#atlasRegionGroup .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.region === state.atlasRegion));
        renderAtlas();
      });
    });
    document.getElementById("atlasPlayBtn").addEventListener("click", toggleAtlasPlay);

    // Dossier controls
    document.getElementById("dossierCloseBtn").addEventListener("click", closeDossier);
    document.getElementById("drawerBackdrop").addEventListener("click", closeDossier);
    document.getElementById("dossierPrevBtn").addEventListener("click", () => stepDossier(-1));
    document.getElementById("dossierNextBtn").addEventListener("click", () => stepDossier(1));

    // Command palette
    document.getElementById("cmdTrigger").addEventListener("click", openCmd);
    document.getElementById("cmdOverlay").addEventListener("click", (e) => {
      if (e.target.id === "cmdOverlay") closeCmd();
    });
    document.getElementById("cmdInput").addEventListener("input", (e) => {
      state.cmdIndex = 0;
      renderCmdResults(e.target.value);
    });

    // Global Keyboard Shortcuts
    window.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        state.cmdOpen ? closeCmd() : openCmd();
        return;
      }

      if (state.cmdOpen) {
        if (e.key === "Escape") { closeCmd(); return; }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          state.cmdIndex = Math.min(state.cmdItems.length - 1, state.cmdIndex + 1);
          renderCmdResults(document.getElementById("cmdInput").value);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          state.cmdIndex = Math.max(0, state.cmdIndex - 1);
          renderCmdResults(document.getElementById("cmdInput").value);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const item = state.cmdItems[state.cmdIndex];
          if (item) item.action();
          return;
        }
        return;
      }

      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

      if (e.key === "Escape") {
        if (state.selectedId) closeDossier();
        else if (state.pinnedTraceId) { state.pinnedTraceId = null; updateTreeVisualStates(); }
      } else if (e.key === "/") {
        e.preventDefault();
        openCmd();
      } else if (e.key === "ArrowLeft" && state.selectedId) {
        stepDossier(-1);
      } else if (e.key === "ArrowRight" && state.selectedId) {
        stepDossier(1);
      } else if (e.key === "1") switchView("tree");
      else if (e.key === "2") switchView("fan");
      else if (e.key === "3") switchView("timeline");
      else if (e.key === "4") switchView("atlas");
      else if (e.key === "5") switchView("chronicle");
      else if (state.view === "tree" && e.key === "0") fitTreeToViewport(false);
    });

    window.addEventListener("resize", () => {
      if (state.view === "tree") updateMinimap();
    });
  }

  // ==================== BOOTSTRAP ====================
  function boot() {
    const params = new URLSearchParams(window.location.search);
    const urlTheme = params.get("theme");
    if (urlTheme === "light" || urlTheme === "dark") {
      state.theme = urlTheme;
    }
    const urlView = params.get("view") || window.location.hash.replace("#", "");
    const urlPerson = params.get("person");
    const urlRegion = params.get("region");
    const urlFanRoot = params.get("fanRoot");
    const urlLine = params.get("line");
    if (urlFanRoot && ["combined", "james-penning", "stephanie-penning", "julie-pagel", "garry-creed-jr"].includes(urlFanRoot)) {
      state.fanRoot = urlFanRoot;
      document.querySelectorAll("[data-fan-root]").forEach((b) => {
        b.classList.toggle("active", b.dataset.fanRoot === state.fanRoot);
      });
    }
    if (urlLine && ["all", "paternal", "maternal", "spouse", "pagel", "creed"].includes(urlLine)) {
      state.lineFilter = urlLine;
      document.querySelectorAll("[data-line]").forEach((b) => {
        b.classList.toggle("active", b.dataset.line === state.lineFilter);
      });
    }
    if (urlRegion && ATLAS_REGIONS[urlRegion]) {
      state.atlasRegion = urlRegion;
      document.querySelectorAll("#atlasRegionGroup .pill-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.region === state.atlasRegion);
      });
    }

    document.documentElement.setAttribute("data-theme", state.theme);
    buildDockControls();
    initTreeInteraction();
    initEvents();
    renderTree();

    requestAnimationFrame(() => {
      // Crisp, readable hero framing showing James through Generations IV–V cleanly with minimap overview
      const vp = document.getElementById("treeViewport");
      const vw = vp.clientWidth || window.innerWidth;
      const vh = vp.clientHeight || window.innerHeight - 60;
      const rootNode = state.layout.nodes.get("hazel-penning") || state.layout.nodes.get("james-penning");
      const jamesNode = state.layout.nodes.get("james-penning");
      const stephNode = state.layout.nodes.get("stephanie-penning");
      if (rootNode && jamesNode && stephNode && vw >= 900) {
        const spanY = (stephNode.y + 320) - (jamesNode.y - 120);
        const s = Math.max(0.42, Math.min(0.54, (vh - 150) / spanY));
        const midY = (jamesNode.y + stephNode.y + 120) / 2;
        state.cam = {
          x: 42 - rootNode.x * s,
          y: vh / 2 - midY * s + 8,
          scale: s
        };
        applyCameraTransform();
      } else if (rootNode && jamesNode && stephNode) {
        // Mobile framing: crisp, immediately legible cards centered on James, Maren, Mark & Cathy
        const s = Math.max(0.62, Math.min(0.76, (vw - 24) / 520));
        state.cam = {
          x: 16 - jamesNode.x * s,
          y: vh / 2 - (jamesNode.y + 42) * s,
          scale: s
        };
        applyCameraTransform();
      } else {
        fitTreeToViewport(true);
      }

      if (["tree", "fan", "timeline", "atlas", "chronicle"].includes(urlView)) {
        switchView(urlView);
      }
      if (urlLine && urlLine !== "all") {
        updateTreeVisualStates();
        focusFilteredNodes(true);
      }
      if (urlPerson && PEOPLE_BY_ID.has(urlPerson)) {
        state.pinnedTraceId = urlPerson;
        updateTreeVisualStates();
        openDossier(urlPerson);
      }
    });
  }

  boot();
})();
