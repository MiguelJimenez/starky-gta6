(function () {
  "use strict";

  const DATA = window.GTAVI_DATA;
  const STORAGE_KEY = "starky_gta6_state_v1";
  const SYNC_KEY = "starky_gta6_gist_cfg_v1";
  const GIST_FILENAME = "starky-gta6-progress.json";

  const TYPE_LABELS = {
    story: { label: "Historia", cls: "b-story" },
    side: { label: "Secundaria", cls: "b-side" },
    upgrade: { label: "Upgrade", cls: "b-upgrade" },
    weapon: { label: "Arma única", cls: "b-weapon" },
    operation: { label: "Operación", cls: "b-operation" },
    secret: { label: "Secreto", cls: "b-secret" },
    checkpoint: { label: "Guardado / PONR", cls: "b-checkpoint" }
  };

  function defaultState() {
    return {
      checked: {},
      dualUpgrades: {},
      robberyCounts: {},
      saveSlots: DATA.defaultSaveSlots.map((s) => ({ ...s })),
      updatedAt: 0
    };
  }

  let state = loadState();
  let syncCfg = loadSyncCfg();
  let ui = {
    tab: "route",
    search: "",
    onlyPending: false,
    onlyMissable: false,
    selectedRegion: "leonida-keys",
    expanded: {},
    collapsedChapters: {},
    whereStepId: null,
    syncStatus: syncCfg.token ? "idle" : "local",
    lastSync: ""
  };
  let pushTimer = null;
  let pendingPonrStepId = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        checked: parsed.checked || {},
        dualUpgrades: parsed.dualUpgrades || {},
        robberyCounts: parsed.robberyCounts || {},
        saveSlots: DATA.defaultSaveSlots.map((def) => {
          const found = (parsed.saveSlots || []).find((x) => x.id === def.id);
          return found ? { ...def, ...found } : { ...def };
        }),
        updatedAt: parsed.updatedAt || 0
      };
    } catch {
      return defaultState();
    }
  }

  function loadSyncCfg() {
    try {
      return JSON.parse(localStorage.getItem(SYNC_KEY) || "{}") || {};
    } catch {
      return {};
    }
  }

  function saveState(triggerSync = true) {
    state.updatedAt = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (triggerSync && syncCfg.token && syncCfg.gistId) {
      scheduleGistPush();
    }
  }

  function saveSyncCfg() {
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function regionById(id) {
    return DATA.regions.find((r) => r.id === id) || DATA.regions[0];
  }

  function chapterById(id) {
    return DATA.chapters.find((c) => c.id === id);
  }

  function getProgressStats() {
    const total = DATA.steps.length;
    const done = DATA.steps.filter((s) => !!state.checked[s.id]).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { total, done, pct };
  }

  function getNextPendingStep() {
    return DATA.steps.find((s) => !state.checked[s.id]) || null;
  }

  function getUncheckedMissablesInChapter(chapterId, beforeOrder = Infinity) {
    return DATA.steps.filter(
      (s) =>
        s.chapter === chapterId &&
        s.order < beforeOrder &&
        s.missable &&
        !state.checked[s.id]
    );
  }

  function toggleStep(stepId, force = false) {
    const step = DATA.steps.find((s) => s.id === stepId);
    if (!step) return;
    const willCheck = !state.checked[stepId];

    if (willCheck && !force && step.ponrCheckChapter) {
      const missing = getUncheckedMissablesInChapter(step.ponrCheckChapter, step.order);
      if (missing.length > 0) {
        openPonrModal(step, missing);
        return;
      }
    }

    if (willCheck) {
      state.checked[stepId] = true;
      if (step.saveSlotId) {
        const slot = state.saveSlots.find((sl) => sl.id === step.saveSlotId);
        if (slot && !slot.saved) {
          slot.saved = true;
          slot.date = new Date().toLocaleDateString("es-ES");
          if (!slot.note) slot.note = step.es;
        }
      }
    } else {
      delete state.checked[stepId];
    }

    saveState(true);
    renderAll();
  }

  function toggleDualChar(stepId, who) {
    const cur = state.dualUpgrades[stepId] || { jason: false, lucia: false };
    cur[who] = !cur[who];
    state.dualUpgrades[stepId] = cur;
    if (cur.jason || cur.lucia) {
      state.checked[stepId] = true;
    } else {
      delete state.checked[stepId];
    }
    saveState(true);
    renderAll();
  }

  function openPonrModal(step, missing) {
    pendingPonrStepId = step.id;
    const desc = document.getElementById("ponrDesc");
    const list = document.getElementById("ponrList");
    const ch = chapterById(step.ponrCheckChapter);
    let extra = step.ponrCheckChapter === "ch1"
      ? " Recuerda además ingresar hasta $5,000 en Family Savings y gastar el resto en armas."
      : "";
    desc.textContent = `Al avanzar en «${step.en} (${step.es})» se cierra ${ch.num} y aún tienes ${missing.length} elementos perdibles o críticos sin marcar:${extra}`;
    list.innerHTML = missing
      .map((m) => `<li><strong>#${m.order} ${escapeHtml(m.en)}</strong> (${escapeHtml(m.es)})</li>`)
      .join("");
    document.getElementById("ponrModal").classList.add("open");
  }

  function closePonrModal() {
    pendingPonrStepId = null;
    document.getElementById("ponrModal").classList.remove("open");
  }

  function openRegionOnMap(regionId) {
    ui.selectedRegion = regionId;
    ui.tab = "map";
    renderAll();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function locateStepInRoute(stepId) {
    const st = DATA.steps.find((x) => x.id === stepId);
    if (!st) return;
    ui.tab = "route";
    ui.search = "";
    ui.onlyPending = false;
    ui.onlyMissable = false;
    ui.collapsedChapters[st.chapter] = false;
    ui.whereStepId = stepId;
    document.getElementById("searchInput").value = "";
    document.getElementById("clearSearch").hidden = true;
    renderAll();
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-step-id="${stepId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("highlight");
        setTimeout(() => el.classList.remove("highlight"), 2200);
      }
    });
  }

  function matchesSearch(step, q) {
    if (!q) return true;
    const hay = [
      step.en, step.es, step.location, step.block, step.reward,
      step.tactical, step.protagonist, regionById(step.region).name,
      chapterById(step.chapter).num
    ].join(" ").toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  }

  function isWeaponStep(s) {
    return s.type === "weapon" || /arma|pistola|rifle|escopeta|smg|francotirador|revólver|bate|cuchillo|ametralladora|lmg/i.test(s.reward || "");
  }

  function renderTabs() {
    const counts = {
      route: DATA.steps.filter((s) => !state.checked[s.id]).length,
      missables: DATA.steps.filter((s) => s.missable && !state.checked[s.id]).length,
      upgrades: DATA.steps.filter((s) => (s.type === "upgrade" || s.upgradeNum) && !state.checked[s.id]).length,
      weapons: DATA.steps.filter((s) => isWeaponStep(s) && !state.checked[s.id]).length,
      operations: DATA.steps.filter((s) => s.type === "operation" && !state.checked[s.id]).length,
      secrets: DATA.steps.filter((s) => s.type === "secret" && !state.checked[s.id]).length,
      robberies: DATA.robberies.reduce((acc, r) => acc + (state.robberyCounts[r.id] || 0), 0),
      map: DATA.regions.length,
      saves: state.saveSlots.filter((x) => x.saved).length + "/4"
    };

    const defs = [
      ["route", "🧭 Ruta Óptima", counts.route],
      ["missables", "⚠️ Perdibles", counts.missables],
      ["upgrades", "⚡ 8 Upgrades", counts.upgrades],
      ["weapons", "🔫 Armas", counts.weapons],
      ["operations", "🏴 Operaciones", counts.operations],
      ["secrets", "🥚 Secretos", counts.secrets],
      ["robberies", "💰 Robos", counts.robberies],
      ["map", "🗺️ Mapa", "7 zonas"],
      ["saves", "💾 4 Guardados", counts.saves]
    ];

    const nav = document.getElementById("tabs");
    nav.innerHTML = defs
      .map(
        ([id, label, cnt]) =>
          `<button class="tab ${ui.tab === id ? "active" : ""}" data-tab="${id}">${label} <span class="tab-count">${cnt}</span></button>`
      )
      .join("");

    nav.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.tab = btn.dataset.tab;
        renderAll();
      });
    });
  }

  function renderHeader() {
    const { total, done, pct } = getProgressStats();
    document.getElementById("globalFill").style.width = `${pct}%`;
    document.getElementById("globalLabel").textContent = `${done} / ${total} (${pct}%)`;

    const pill = document.getElementById("syncBtn");
    const txt = document.getElementById("syncText");
    pill.className = "sync-pill";
    if (!syncCfg.token) {
      txt.textContent = "Sync Gist";
    } else if (ui.syncStatus === "syncing") {
      pill.classList.add("syncing");
      txt.textContent = "Sincronizando…";
    } else if (ui.syncStatus === "error") {
      pill.classList.add("error");
      txt.textContent = "Error Sync";
    } else {
      pill.classList.add("synced");
      txt.textContent = ui.lastSync ? `Gist ${ui.lastSync}` : "Gist OK";
    }

    document.getElementById("onlyPendingBtn").classList.toggle("on", ui.onlyPending);
    document.getElementById("onlyMissableBtn").classList.toggle("on", ui.onlyMissable);
  }

  function renderNextStep() {
    const slot = document.getElementById("nextStepSlot");
    const next = getNextPendingStep();
    if (!next) {
      slot.innerHTML = `
        <div class="next-card">
          <div>
            <div class="next-kicker">🏆 ¡Ruta 100% completada!</div>
            <div class="next-title">Has marcado los ${DATA.steps.length} pasos de Grand Theft Auto VI</div>
            <div class="next-tip">Recuerda revisar tu pestaña de Robos y tus 4 ranuras de guardado si quieres probar finales alternativos.</div>
          </div>
        </div>`;
      return;
    }
    const ch = chapterById(next.chapter);
    slot.innerHTML = `
      <div class="next-card">
        <div style="flex:1; min-width:220px;">
          <div class="next-kicker">▶ Tu siguiente paso · ${escapeHtml(ch.num)} · ${escapeHtml(regionById(next.region).short)}</div>
          <div class="next-title">#${next.order} ${escapeHtml(next.en)} <span class="step-es">(${escapeHtml(next.es)})</span></div>
          <div class="next-tip">${escapeHtml(next.tactical)}</div>
        </div>
        <div class="next-actions">
          <button class="btn btn-cyan btn-sm" id="jumpNextBtn">📍 Ver en ruta</button>
          <button class="btn btn-primary btn-sm" id="doneNextBtn">✓ Marcar hecho</button>
        </div>
      </div>`;
    document.getElementById("jumpNextBtn").addEventListener("click", () => locateStepInRoute(next.id));
    document.getElementById("doneNextBtn").addEventListener("click", () => toggleStep(next.id));
  }

  function renderWhereBanner() {
    const slot = document.getElementById("whereBannerSlot");
    if (!ui.whereStepId) {
      slot.innerHTML = "";
      return;
    }
    const st = DATA.steps.find((x) => x.id === ui.whereStepId);
    if (!st) { slot.innerHTML = ""; return; }
    const ch = chapterById(st.chapter);
    const earlierMissables = DATA.steps.filter((x) => x.order < st.order && x.missable && !state.checked[x.id]);
    slot.innerHTML = `
      <div class="where-banner">
        <div>
          📍 Ubicado en <strong>${escapeHtml(ch.num)} (${escapeHtml(ch.es)})</strong> · Paso #${st.order} <strong>${escapeHtml(st.en)}</strong>.
          ${earlierMissables.length
            ? `<span style="color:#ff9aa5;">Tienes <strong>${earlierMissables.length} perdibles anteriores</strong> sin marcar.</span>`
            : `<span style="color:var(--green);">¡Todo lo perdible anterior está al día!</span>`}
        </div>
        <button class="btn btn-ghost btn-sm" id="closeWhereBtn">Ocultar</button>
      </div>`;
    document.getElementById("closeWhereBtn").addEventListener("click", () => {
      ui.whereStepId = null;
      renderWhereBanner();
    });
  }

  function renderStepRow(step, showLocateBtn = false) {
    const done = !!state.checked[step.id];
    const expanded = !!ui.expanded[step.id];
    const tInfo = TYPE_LABELS[step.type] || TYPE_LABELS.story;
    const reg = regionById(step.region);
    const dual = state.dualUpgrades[step.id] || { jason: false, lucia: false };

    let missBadge = "";
    if (step.missable === "timer") missBadge = `<span class="badge b-timer">⏳ RELOJ DE ARENA</span>`;
    else if (step.missable === "instant") missBadge = `<span class="badge b-missable">⚠️ PERDIBLE EN MISIÓN</span>`;
    else if (step.missable === "chapter") missBadge = `<span class="badge b-missable">⚠️ PERDIBLE CAPÍTULO</span>`;

    const decBadge = step.decision ? `<span class="badge b-decision">🔀 DECISIÓN</span>` : "";
    const upgBadge = step.upgradeNum ? `<span class="badge b-upgrade">UPGRADE #${escapeHtml(step.upgradeNum)}</span>` : "";

    const dualHtml = step.dualChar ? `
      <div class="dual-row">
        <button class="char-chip ${dual.jason ? "on" : ""}" data-dual="${step.id}:jason">${dual.jason ? "✓" : "○"} Jason</button>
        <button class="char-chip ${dual.lucia ? "on" : ""}" data-dual="${step.id}:lucia">${dual.lucia ? "✓" : "○"} Lucía</button>
      </div>` : "";

    const pins = Array.isArray(step.mapPins) ? step.mapPins : [];
    let footerMapHtml = "";
    if (pins.length === 1) {
      footerMapHtml = `<a class="btn btn-cyan btn-sm" href="${escapeHtml(step.mapUrl)}" target="_blank" rel="noopener" title="${escapeHtml(step.mapPinLabel || "Pin exacto en MapGenie")}">🎯 Pin exacto (MapGenie)</a>`;
    } else if (pins.length > 1) {
      footerMapHtml = `<a class="btn btn-cyan btn-sm" href="${escapeHtml(step.mapUrl)}" target="_blank" rel="noopener" title="${escapeHtml(step.mapPinLabel || "Pines exactos en MapGenie")}">🎯 Ver ${pins.length} pines (MapGenie)</a>`;
    } else if (step.mapUrl) {
      footerMapHtml = `<a class="btn btn-cyan btn-sm" href="${escapeHtml(step.mapUrl)}" target="_blank" rel="noopener" title="${escapeHtml(step.mapPinLabel || "Mapa filtrado")}">🗺️ Mapa filtrado</a>`;
    } else {
      footerMapHtml = `
        <button class="btn btn-ghost btn-sm" data-goto-region="${escapeHtml(step.region)}">📍 Zona: ${escapeHtml(reg.short)}</button>
        <a class="btn btn-ghost btn-sm" href="${escapeHtml(step.guideUrl)}" target="_blank" rel="noopener">📖 Guía misión</a>`;
    }

    const detailsHtml = expanded ? `
      <div class="step-details">
        <p><strong>Detalle completo:</strong> ${escapeHtml(step.details)}</p>
        ${step.reward ? `<p><strong>Recompensa:</strong> ${escapeHtml(step.reward)}</p>` : ""}
        <p><strong>Ubicación exacta:</strong> ${escapeHtml(step.location)} (${escapeHtml(reg.county)})</p>
        ${step.mapPinLabel ? `<p><strong>Mapa filtrado:</strong> ${escapeHtml(step.mapPinLabel)} <span style="color:var(--muted);">(oculta el resto de iconos automáticamente)</span></p>` : ""}
        <div class="detail-links">
          ${pins.length > 0 ? `<a class="btn btn-cyan btn-sm" href="${escapeHtml(step.mapUrl)}" target="_blank" rel="noopener">🎯 ${pins.length === 1 ? "Abrir pin exacto en MapGenie" : `Abrir ${pins.length} pines en MapGenie`}</a>` : ""}
          ${step.gtabaseUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(step.gtabaseUrl)}" target="_blank" rel="noopener">🗺️ Categoría filtrada (GTABase)</a>` : ""}
          <button class="btn btn-ghost btn-sm" data-goto-region="${escapeHtml(step.region)}">📍 Ver zona en Mapa Leonida</button>
          <a class="btn btn-ghost btn-sm" href="${escapeHtml(step.guideUrl)}" target="_blank" rel="noopener">📖 Guía / Walkthrough</a>
          ${step.saveSlotId ? `<button class="btn btn-ghost btn-sm" data-goto-saves="1">💾 Abrir Gestor de 4 Guardados</button>` : ""}
        </div>
      </div>` : "";

    return `
      <article class="step-item ${done ? "done" : ""} ${step.type === "checkpoint" ? "checkpoint" : ""}" data-step-id="${step.id}">
        <button class="check-btn ${done ? "checked" : ""}" data-check="${step.id}" aria-label="Marcar ${escapeHtml(step.en)}">✓</button>
        <div class="step-body">
          <div class="step-top">
            <span class="step-order">#${step.order}</span>
            <span class="step-title">${escapeHtml(step.en)} <span class="step-es">(${escapeHtml(step.es)})</span></span>
          </div>
          <div class="badges">
            <span class="badge ${tInfo.cls}">${tInfo.label}</span>
            ${upgBadge}
            ${missBadge}
            ${decBadge}
            <span class="badge">👤 ${escapeHtml(step.protagonist)}</span>
            <span class="badge">📍 ${escapeHtml(reg.short)}</span>
          </div>
          <div class="step-tactical">${escapeHtml(step.tactical)}</div>
          ${dualHtml}
          <div class="step-footer">
            <button class="btn btn-ghost btn-sm" data-expand="${step.id}">${expanded ? "▲ Ocultar detalle" : "▼ Ver detalle completo"}</button>
            ${footerMapHtml}
            ${showLocateBtn ? `<button class="btn btn-ghost btn-sm" data-locate="${step.id}">📍 Estoy aquí</button>` : ""}
          </div>
          ${detailsHtml}
        </div>
      </article>`;
  }

  function bindStepHandlers(root) {
    root.querySelectorAll("[data-check]").forEach((btn) => {
      btn.addEventListener("click", () => toggleStep(btn.dataset.check));
    });
    root.querySelectorAll("[data-expand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.expand;
        ui.expanded[id] = !ui.expanded[id];
        renderView();
      });
    });
    root.querySelectorAll("[data-locate]").forEach((btn) => {
      btn.addEventListener("click", () => locateStepInRoute(btn.dataset.locate));
    });
    root.querySelectorAll("[data-dual]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [id, who] = btn.dataset.dual.split(":");
        toggleDualChar(id, who);
      });
    });
    root.querySelectorAll("[data-goto-saves]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.tab = "saves";
        renderAll();
      });
    });
    root.querySelectorAll("[data-goto-region]").forEach((btn) => {
      btn.addEventListener("click", () => openRegionOnMap(btn.dataset.gotoRegion));
    });
  }

  function renderRouteView() {
    const q = ui.search.trim().toLowerCase();
    const filtered = DATA.steps.filter((s) => {
      if (ui.onlyPending && state.checked[s.id]) return false;
      if (ui.onlyMissable && !s.missable) return false;
      return matchesSearch(s, q);
    });

    if (filtered.length === 0) {
      return `<div class="empty-state">No hay pasos que coincidan con ese filtro. Prueba a limpiar la búsqueda o desactivar «Solo pendientes».</div>`;
    }

    return DATA.chapters.map((ch) => {
      const chAll = DATA.steps.filter((s) => s.chapter === ch.id);
      const chDone = chAll.filter((s) => state.checked[s.id]).length;
      const chSteps = filtered.filter((s) => s.chapter === ch.id);
      if (chSteps.length === 0) return "";
      const isCollapsed = !q && !!ui.collapsedChapters[ch.id];

      let blocksHtml = "";
      if (!isCollapsed) {
        let lastBlock = null;
        for (const st of chSteps) {
          if (st.block !== lastBlock) {
            lastBlock = st.block;
            const cls = st.block.includes("PUNTO DE NO RETORNO") ? "ponr" : st.block.includes("URGENTE") ? "urgent" : "";
            blocksHtml += `<div class="block-header ${cls}">${escapeHtml(st.block)}</div>`;
          }
          blocksHtml += renderStepRow(st, !!q);
        }
      }

      return `
        <section class="chapter-card">
          <div class="chapter-head" data-toggle-ch="${ch.id}">
            <div>
              <h2>${escapeHtml(ch.num)} · ${escapeHtml(ch.en)} <span class="step-es">(${escapeHtml(ch.es)})</span></h2>
              <div class="chapter-meta">📍 ${escapeHtml(ch.zone)} · 👤 ${escapeHtml(ch.protagonist)}</div>
            </div>
            <div class="chapter-right">
              <span class="chapter-pct">${chDone}/${chAll.length}</span>
              <span>${isCollapsed ? "▸" : "▾"}</span>
            </div>
          </div>
          ${!isCollapsed ? `<div class="chapter-summary">${escapeHtml(ch.summary)}</div>${blocksHtml}` : ""}
        </section>`;
    }).join("");
  }

  function renderFilteredListView(predicate, heading, intro) {
    const q = ui.search.trim().toLowerCase();
    const list = DATA.steps.filter((s) => {
      if (!predicate(s)) return false;
      if (ui.onlyPending && state.checked[s.id]) return false;
      if (ui.onlyMissable && !s.missable) return false;
      return matchesSearch(s, q);
    });

    if (list.length === 0) {
      return `<div class="empty-state">No hay elementos pendientes aquí con los filtros actuales.</div>`;
    }

    return `
      <div class="chapter-card">
        <div class="chapter-head">
          <div>
            <h2>${heading}</h2>
            <div class="chapter-meta">${intro} · Sincronizado con la Ruta Óptima</div>
          </div>
          <span class="chapter-pct">${list.filter((s) => state.checked[s.id]).length}/${list.length}</span>
        </div>
        ${list.map((st) => renderStepRow(st, true)).join("")}
      </div>`;
  }

  function renderRobberiesView() {
    const totalHit = DATA.robberies.reduce((a, r) => a + (state.robberyCounts[r.id] || 0), 0);
    const totalMax = DATA.robberies.reduce((a, r) => a + r.total, 0);
    return `
      <div class="panel-card" style="margin-bottom:14px;">
        <h3>💰 Robos sobre la marcha (Sin ensuciar tu ruta principal)</h3>
        <p style="font-size:0.84rem; color:var(--muted); margin:4px 0 10px;">
          Usa estos contadores rápidos cuando pilles cajeros o joyerías de paso. Recuerda las reglas verificadas: si acude la policía entra en <strong>Lockdown</strong>; tras vaciarlo queda en <strong>Previously Hit</strong>; los complejos se reinician tras <strong>2 días de juego + ~2 horas reales</strong>.
        </p>
        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
          <span class="badge b-upgrade" style="font-size:0.82rem; padding:5px 10px;">Progreso robos: ${totalHit} / ${totalMax}</span>
          <a class="btn btn-cyan btn-sm" href="${DATA.mapLinks.mapgenie}" target="_blank" rel="noopener">🎯 Mapa MapGenie (Leonida)</a>
          <a class="btn btn-primary btn-sm" href="${DATA.mapLinks.lostgamerRobberies}" target="_blank" rel="noopener">🗺️ Mapa de 287 Robos (Lostgamer)</a>
        </div>
      </div>
      <div class="grid-2">
        ${DATA.robberies.map((r) => {
          const val = state.robberyCounts[r.id] || 0;
          const pct = Math.min(100, Math.round((val / r.total) * 100));
          return `
            <div class="panel-card">
              <h3>${escapeHtml(r.name)}</h3>
              <div class="badges">
                <span class="badge b-story">${escapeHtml(r.chapter)}</span>
                <span class="badge b-weapon">${escapeHtml(r.reward)}</span>
              </div>
              <div class="counter-row">
                <div>
                  <div class="counter-val">${val} / ${r.total}</div>
                  <div style="font-size:0.74rem; color:var(--muted);">${pct}% completado</div>
                </div>
                <div class="counter-btns">
                  <button class="counter-btn" data-rob="${r.id}:-1" aria-label="Restar">−</button>
                  <button class="counter-btn" data-rob="${r.id}:1" aria-label="Sumar">+</button>
                </div>
              </div>
              <p style="font-size:0.83rem; color:#d2dcf5; margin:6px 0 10px;"><strong>Táctica:</strong> ${escapeHtml(r.tactic)}</p>
              <div style="display:flex; flex-wrap:wrap; gap:6px;">
                <a class="btn btn-cyan btn-sm" href="${escapeHtml(r.mapUrl)}" target="_blank" rel="noopener">${escapeHtml(r.mapLabel || "🗺️ Ver ubicaciones en mapa")}</a>
                ${r.secondaryUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(r.secondaryUrl)}" target="_blank" rel="noopener">${escapeHtml(r.secondaryLabel)}</a>` : ""}
              </div>
            </div>`;
        }).join("")}
      </div>`;
  }

  function renderMapView() {
    const activeReg = regionById(ui.selectedRegion);
    const regionSteps = DATA.steps.filter((s) => {
      if (s.region !== activeReg.id) return false;
      if (ui.onlyPending && state.checked[s.id]) return false;
      if (ui.onlyMissable && !s.missable) return false;
      return matchesSearch(s, ui.search.trim().toLowerCase());
    });

    const nodesSvg = DATA.regions.map((r) => {
      const allR = DATA.steps.filter((s) => s.region === r.id);
      const pendR = allR.filter((s) => !state.checked[s.id]).length;
      const isSel = r.id === activeReg.id;
      return `
        <g class="region-node" data-select-region="${r.id}">
          <circle class="pin" cx="${r.x * 4}" cy="${r.y * 4}" r="${isSel ? 23 : 17}"
                  fill="${r.color}" fill-opacity="${isSel ? 0.35 : 0.18}"
                  stroke="${r.color}" stroke-width="${isSel ? 3 : 2}"></circle>
          <circle cx="${r.x * 4}" cy="${r.y * 4}" r="11" fill="${r.color}"></circle>
          <text x="${r.x * 4}" y="${r.y * 4 + 4}" text-anchor="middle" font-size="10" font-weight="900" fill="#08101c">${pendR}</text>
          <text x="${r.x * 4}" y="${r.y * 4 + 31}" text-anchor="middle" font-size="11" font-weight="700" fill="#eef3ff">${escapeHtml(r.short)}</text>
        </g>`;
    }).join("");

    return `
      <div class="map-shell">
        <div class="leonida-svg-wrap">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:6px;">
            <strong style="font-size:0.9rem;">🗺️ Mapa Regional de Leonida (pendientes por zona)</strong>
            <span style="font-size:0.75rem; color:var(--muted);">Pulsa una región para barrer todo lo cercano</span>
          </div>
          <svg class="leonida-svg" viewBox="0 0 400 390" role="img" aria-label="Mapa esquemático interactivo de Leonida">
            <!-- Silueta esquemática de Leonida -->
            <path d="M95,40 L260,32 L320,95 L350,210 L325,290 L255,325 L235,355 L175,350 L150,295 L80,255 L55,180 L70,100 Z"
                  fill="rgba(255,255,255,0.04)" stroke="rgba(0,229,255,0.28)" stroke-width="2" />
            <!-- Lake Tallaloko -->
            <ellipse cx="168" cy="160" rx="34" ry="22" fill="rgba(0,229,255,0.12)" stroke="rgba(0,229,255,0.3)" stroke-width="1.5"/>
            <!-- Cayos de Leonida -->
            <path d="M210,330 Q225,355 255,360" fill="none" stroke="rgba(165,94,234,0.45)" stroke-width="6" stroke-linecap="round"/>
            ${nodesSvg}
          </svg>
          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px;">
            <a class="btn btn-cyan btn-sm" href="${DATA.mapLinks.mapgenie}" target="_blank" rel="noopener">🎯 MapGenie (Leonida)</a>
            <a class="btn btn-ghost btn-sm" href="${DATA.mapLinks.gtabaseWeapons}" target="_blank" rel="noopener">🔫 Armas Únicas (GTABase)</a>
            <a class="btn btn-ghost btn-sm" href="${DATA.mapLinks.gtabaseOperations}" target="_blank" rel="noopener">🏴 Operaciones (GTABase)</a>
            <a class="btn btn-ghost btn-sm" href="${DATA.mapLinks.lostgamerRobberies}" target="_blank" rel="noopener">💰 287 Robos (Lostgamer)</a>
          </div>
        </div>

        <div class="chapter-card" style="margin-bottom:0;">
          <div class="chapter-head">
            <div>
              <h2>${escapeHtml(activeReg.name)}</h2>
              <div class="chapter-meta">${escapeHtml(activeReg.county)} · ${escapeHtml(activeReg.desc)}</div>
            </div>
            <span class="chapter-pct">${regionSteps.filter((s) => state.checked[s.id]).length}/${regionSteps.length}</span>
          </div>
          ${regionSteps.length
            ? regionSteps.map((st) => renderStepRow(st, true)).join("")
            : `<div class="empty-state">¡Zona barrida! No queda nada pendiente aquí.</div>`}
        </div>
      </div>`;
  }

  function renderSavesView() {
    return `
      <div class="panel-card" style="margin-bottom:14px;">
        <h3>💾 Gestor de tus 4 Ranuras de Guardado Manual</h3>
        <p style="font-size:0.84rem; color:var(--muted); margin:4px 0 0;">
          GTA VI <strong>no tiene selector de repetición de misiones</strong>. Mantén estas 4 ranuras separadas en tu consola para no perder nunca ningún contenido ni final alternativo. Este registro se sincroniza también con tu Gist privado.
        </p>
      </div>
      <div class="grid-2">
        ${state.saveSlots.map((sl) => `
          <div class="slot-card ${sl.saved ? "saved" : ""}">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
              <div>
                <h3 style="margin:0 0 4px;">${escapeHtml(sl.name)}</h3>
                <div style="font-size:0.78rem; color:var(--gold); font-weight:700;">Cuándo guardar: ${escapeHtml(sl.recommended)}</div>
              </div>
              <button class="check-btn ${sl.saved ? "checked" : ""}" data-slot-toggle="${sl.id}" aria-label="Marcar ranura guardada">✓</button>
            </div>
            <p style="font-size:0.82rem; color:var(--muted); margin:8px 0;">${escapeHtml(sl.why)}</p>
            <input class="slot-input" data-slot-note="${sl.id}" value="${escapeHtml(sl.note)}" placeholder="Nota rápida (ej: tras Recalibration, $5k guardados)">
            <div style="margin-top:6px; font-size:0.74rem; color:var(--muted);">
              ${sl.saved ? `✅ Marcada como guardada${sl.date ? " el " + escapeHtml(sl.date) : ""}` : "⏳ Pendiente de guardar en consola"}
            </div>
          </div>`).join("")}
      </div>`;
  }

  function renderView() {
    const root = document.getElementById("viewRoot");
    const showControls = !["robberies", "saves"].includes(ui.tab);
    document.getElementById("controlsBar").style.display = showControls ? "flex" : "none";

    if (ui.tab === "route") {
      root.innerHTML = renderRouteView();
      root.querySelectorAll("[data-toggle-ch]").forEach((el) => {
        el.addEventListener("click", () => {
          const id = el.dataset.toggleCh;
          ui.collapsedChapters[id] = !ui.collapsedChapters[id];
          renderView();
        });
      });
      bindStepHandlers(root);
    } else if (ui.tab === "missables") {
      root.innerHTML = renderFilteredListView(
        (s) => !!s.missable,
        "⚠️ Todo lo Perdible y Contrarreloj",
        "Misiones con reloj de arena, armas únicas perdibles y puntos de no retorno"
      );
      bindStepHandlers(root);
    } else if (ui.tab === "upgrades") {
      root.innerHTML = renderFilteredListView(
        (s) => s.type === "upgrade" || !!s.upgradeNum,
        "⚡ Los 8 Upgrades Permanentes (+ Extras)",
        "Jason y Lucía tienen estadísticas independientes: marca cada personaje donde aplique"
      );
      bindStepHandlers(root);
    } else if (ui.tab === "weapons") {
      root.innerHTML = renderFilteredListView(
        (s) => isWeaponStep(s),
        "🔫 Armas Únicas, Silenciadas y Legendarias",
        "Todas las armas especiales del juego (las armas propias sobreviven al cierre del Cap. 1)"
      );
      bindStepHandlers(root);
    } else if (ui.tab === "operations") {
      root.innerHTML = renderFilteredListView(
        (s) => s.type === "operation",
        "🏴 Operaciones Ilegales y Sedes de Bandas",
        "Realiza barrido limpio de Key Valuables para el 100%"
      );
      bindStepHandlers(root);
    } else if (ui.tab === "secrets") {
      root.innerHTML = renderFilteredListView(
        (s) => s.type === "secret",
        "🥚 Secretos, Easter Eggs e Interacciones",
        "Maletero de Mandy, caimán, barco de Michael, baile de Vicki, Scarface y Postgame"
      );
      bindStepHandlers(root);
    } else if (ui.tab === "robberies") {
      root.innerHTML = renderRobberiesView();
      root.querySelectorAll("[data-rob]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const [id, delta] = btn.dataset.rob.split(":");
          const rob = DATA.robberies.find((r) => r.id === id);
          const next = Math.max(0, Math.min(rob.total, (state.robberyCounts[id] || 0) + Number(delta)));
          state.robberyCounts[id] = next;
          saveState(true);
          renderAll();
        });
      });
    } else if (ui.tab === "map") {
      root.innerHTML = renderMapView();
      root.querySelectorAll("[data-select-region]").forEach((node) => {
        node.addEventListener("click", () => {
          ui.selectedRegion = node.dataset.selectRegion;
          renderView();
        });
      });
      bindStepHandlers(root);
    } else if (ui.tab === "saves") {
      root.innerHTML = renderSavesView();
      root.querySelectorAll("[data-slot-toggle]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sl = state.saveSlots.find((x) => x.id === btn.dataset.slotToggle);
          sl.saved = !sl.saved;
          sl.date = sl.saved ? new Date().toLocaleDateString("es-ES") : "";
          saveState(true);
          renderAll();
        });
      });
      root.querySelectorAll("[data-slot-note]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const sl = state.saveSlots.find((x) => x.id === inp.dataset.slotNote);
          sl.note = inp.value;
          saveState(true);
        });
      });
    }
  }

  function renderAll() {
    renderHeader();
    renderTabs();
    renderNextStep();
    renderWhereBanner();
    renderView();
  }

  /* ===================== GITHUB PRIVATE GIST SYNC ===================== */
  async function ghApi(path, opts = {}) {
    const res = await fetch(`https://api.github.com${path}`, {
      ...opts,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${syncCfg.token}`,
        "Content-Type": "application/json",
        ...(opts.headers || {})
      }
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`GitHub HTTP ${res.status}: ${txt.slice(0, 120)}`);
    }
    return res.json();
  }

  async function findOrCreateGist() {
    if (syncCfg.gistId) return syncCfg.gistId;
    const gists = await ghApi("/gists?per_page=100");
    const existing = gists.find((g) => g.files && g.files[GIST_FILENAME]);
    if (existing) {
      syncCfg.gistId = existing.id;
      saveSyncCfg();
      return existing.id;
    }
    const created = await ghApi("/gists", {
      method: "POST",
      body: JSON.stringify({
        description: "Starky GTA VI — Progreso sincronizado (privado)",
        public: false,
        files: {
          [GIST_FILENAME]: { content: JSON.stringify(state, null, 2) }
        }
      })
    });
    syncCfg.gistId = created.id;
    saveSyncCfg();
    return created.id;
  }

  async function pullFromGist(silent = false) {
    if (!syncCfg.token) return;
    ui.syncStatus = "syncing";
    renderHeader();
    try {
      const id = await findOrCreateGist();
      const gist = await ghApi(`/gists/${id}`);
      const file = gist.files && gist.files[GIST_FILENAME];
      if (file && file.content) {
        const remote = JSON.parse(file.content);
        if ((remote.updatedAt || 0) > (state.updatedAt || 0)) {
          state = {
            checked: remote.checked || {},
            dualUpgrades: remote.dualUpgrades || {},
            robberyCounts: remote.robberyCounts || {},
            saveSlots: DATA.defaultSaveSlots.map((def) => {
              const found = (remote.saveSlots || []).find((x) => x.id === def.id);
              return found ? { ...def, ...found } : { ...def };
            }),
            updatedAt: remote.updatedAt || Date.now()
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
          if (!silent) toast("☁️ Progreso descargado desde GitHub Gist");
        } else if ((state.updatedAt || 0) > (remote.updatedAt || 0)) {
          await pushToGist(true);
        }
      }
      ui.syncStatus = "synced";
      ui.lastSync = new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
      renderAll();
    } catch (err) {
      ui.syncStatus = "error";
      renderHeader();
      if (!silent) toast("Error de sincronización: " + err.message);
    }
  }

  async function pushToGist(silent = false) {
    if (!syncCfg.token) return;
    ui.syncStatus = "syncing";
    renderHeader();
    try {
      const id = await findOrCreateGist();
      await ghApi(`/gists/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(state, null, 2) }
          }
        })
      });
      ui.syncStatus = "synced";
      ui.lastSync = new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
      renderHeader();
      if (!silent) toast("☁️ Progreso guardado en GitHub Gist");
    } catch (err) {
      ui.syncStatus = "error";
      renderHeader();
      if (!silent) toast("Error al subir a Gist: " + err.message);
    }
  }

  function scheduleGistPush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => pushToGist(true), 1400);
  }

  function openSyncModal() {
    document.getElementById("ghTokenInput").value = syncCfg.token || "";
    document.getElementById("ghGistInput").value = syncCfg.gistId || "";
    const hasCfg = !!syncCfg.token;
    document.getElementById("disconnectGistBtn").hidden = !hasCfg;
    document.getElementById("syncNowBtn").hidden = !hasCfg;
    document.getElementById("syncMeta").textContent = hasCfg
      ? `Conectado · Gist ID: ${syncCfg.gistId || "(se autodetectará)"} ${ui.lastSync ? "· Última sync: " + ui.lastSync : ""}`
      : "Estado actual: guardado solo en este navegador (localStorage).";
    document.getElementById("syncModal").classList.add("open");
  }

  function closeSyncModal() {
    document.getElementById("syncModal").classList.remove("open");
  }

  /* ===================== GLOBAL EVENT BINDINGS ===================== */
  document.getElementById("searchInput").addEventListener("input", (e) => {
    ui.search = e.target.value;
    document.getElementById("clearSearch").hidden = !ui.search;
    renderView();
  });
  document.getElementById("clearSearch").addEventListener("click", () => {
    ui.search = "";
    document.getElementById("searchInput").value = "";
    document.getElementById("clearSearch").hidden = true;
    renderView();
  });
  document.getElementById("onlyPendingBtn").addEventListener("click", () => {
    ui.onlyPending = !ui.onlyPending;
    renderAll();
  });
  document.getElementById("onlyMissableBtn").addEventListener("click", () => {
    ui.onlyMissable = !ui.onlyMissable;
    renderAll();
  });

  document.getElementById("syncBtn").addEventListener("click", openSyncModal);
  document.getElementById("closeSyncModal").addEventListener("click", closeSyncModal);
  document.getElementById("syncModal").addEventListener("click", (e) => {
    if (e.target.id === "syncModal") closeSyncModal();
  });

  document.getElementById("connectGistBtn").addEventListener("click", async () => {
    const token = document.getElementById("ghTokenInput").value.trim();
    const gistId = document.getElementById("ghGistInput").value.trim();
    if (!token) {
      toast("Pega primero tu token de GitHub con permiso gist");
      return;
    }
    syncCfg = { token, gistId: gistId || undefined };
    saveSyncCfg();
    await pullFromGist(false);
    document.getElementById("ghGistInput").value = syncCfg.gistId || "";
    closeSyncModal();
  });

  document.getElementById("syncNowBtn").addEventListener("click", async () => {
    await pullFromGist(false);
    await pushToGist(false);
    closeSyncModal();
  });

  document.getElementById("disconnectGistBtn").addEventListener("click", () => {
    syncCfg = {};
    saveSyncCfg();
    ui.syncStatus = "local";
    ui.lastSync = "";
    toast("Sincronización Gist desconectada (datos locales conservados)");
    closeSyncModal();
    renderHeader();
  });

  document.getElementById("exportJsonBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `starky-gta6-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    toast("Copia de seguridad descargada");
  });

  document.getElementById("importJsonInput").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        state = {
          checked: parsed.checked || {},
          dualUpgrades: parsed.dualUpgrades || {},
          robberyCounts: parsed.robberyCounts || {},
          saveSlots: DATA.defaultSaveSlots.map((def) => {
            const found = (parsed.saveSlots || []).find((x) => x.id === def.id);
            return found ? { ...def, ...found } : { ...def };
          }),
          updatedAt: Date.now()
        };
        saveState(true);
        renderAll();
        closeSyncModal();
        toast("Progreso importado correctamente");
      } catch {
        toast("Archivo JSON no válido");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  });

  document.getElementById("ponrReviewBtn").addEventListener("click", () => {
    closePonrModal();
    ui.tab = "missables";
    ui.onlyPending = true;
    renderAll();
  });
  document.getElementById("ponrProceedBtn").addEventListener("click", () => {
    const id = pendingPonrStepId;
    closePonrModal();
    if (id) toggleStep(id, true);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && syncCfg.token) {
      pullFromGist(true);
    }
  });

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  renderAll();
  if (syncCfg.token) {
    pullFromGist(true);
  }
})();
