(() => {
    // =========================================================================
    // NUCLEAR THUNDER: NATIVE i18n (i18n/*.json via t())
    // AUTO-TEAM + 60FPS MARKERS + BATTALION + HEADING A* + WEAPON RINGS + RESPAWN + WSO AI
    // =========================================================================
    const GRID_SIZE = 128;
    const POLL_MS = 250;

    function tr(key, vars = {}) {
        if (typeof t === "function") {
            const val = t(key, vars);
            if (val !== undefined && val !== null) return String(val);
        }
        return key;
    }

    function detectCurrentLang() {
        const sels = document.querySelectorAll("select");
        for (const sel of sels) {
            const vals = Array.from(sel.options).map(o => String(o.value || "").toLowerCase());
            if (vals.includes("en") && (vals.includes("zh-cn") || vals.includes("ru") || vals.includes("id"))) {
                const v = String(sel.value || "en");
                return v.toLowerCase().startsWith("zh") ? "zh-CN" : v.toLowerCase().slice(0, 2);
            }
        }
        const hl = String(document.documentElement.lang || "en");
        return hl.toLowerCase().startsWith("zh") ? "zh-CN" : hl.toLowerCase().slice(0, 2);
    }

    const routeLayer = L.layerGroup().addTo(map);
    const threatRingsLayer = L.layerGroup().addTo(map);
    const liveLayer = L.layerGroup().addTo(map);
    const liveUnitsLayer = L.layerGroup().addTo(map);
    const destroyedLayer = L.layerGroup().addTo(map);

    let liveEnabled = false;
    let followPlane = false;
    let autoRerouteEnabled = true;
    let wsoAutoEnabled = false;
    let ringsEnabled = true;
    let liveTimer = null;
    let isPolling = false;
    let isUserDraggingMap = false;

    let playerMarker = null;
    let liveState = { connected: false, latlng: null, heading: 0, altM: 100, tasKmh: 900 };
    let lastDisconnectKey = "tac.offline";

    let pickMode = null; // "start" | "target" | "sead" | null
    let startLatLng = null;
    let targetLatLng = null;
    let lastRouteSummary = null;
    let currentRouteLatLngs = [];
    let routeLineBg = null;
    let routeLineFg = null;
    let routeUsingLiveOrigin = false;
    let isComputingRoute = false;
    let arrivedNotified = false;
    const destroyedSites = new Set();

    const respawnTimers = new Map();
    const RESPAWN_DEFAULTS_SEC = {
        longSams: 300,
        shortSams: 180,
        ewRadars: 240,
        fleet: 420,
        depots: 360,
        ground: 180
    };

    const WEAPON_RANGES_M = {
        none: 0,
        agm65b: 8000,
        agm65d: 14000,
        agm65g: 16000,
        agm88c: 35000,
        aim120b: 28000
    };

    let animRafId = null;
    let lastAnimTs = 0;
    let nextLiveUnitId = 1;
    const liveUnitPool = new Map();
    const playerAnim = {
        active: false,
        currLat: 0, currLng: 0, currHdg: 0,
        targetLat: 0, targetLng: 0, targetHdg: 0
    };

    map.on("dragstart", () => { isUserDraggingMap = true; });
    map.on("dragend", () => { isUserDraggingMap = false; });

    const threatGridCache = {
        key: null, cost: null, cover: null, emitters: [],
        cellPixels: IMG_SIZE / GRID_SIZE, cellMeters: 1000, waterLevel: 0
    };
    const rerouteState = { lastTime: 0, lastHeading: null, lastOrigin: null, lastDestroyedSig: "" };
    const wsoState = { busy: false, lastCallTime: 0, lastHeading: null, lastCover: 0, lastOrigin: null };
    let lastRingDrawTime = 0;

    // ---- 1. Style Panel UI --------------------------------------------------
    const style = document.createElement("style");
    style.textContent = `
        .tactical-panel {
            position: fixed;
            top: 10px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 1100;
            width: min(475px, calc(100vw - 120px));
            background: rgba(15, 17, 26, 0.95);
            border: 1px solid #4a5568;
            border-radius: 8px;
            box-shadow: 0 4px 18px rgba(0, 0, 0, 0.65);
            color: #edf2f7;
            font: 12px/1.35 Inter, ui-sans-serif, system-ui, sans-serif;
            backdrop-filter: blur(6px);
        }
        .tactical-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 7px 11px;
            border-bottom: 1px solid #2d3748;
            cursor: pointer;
            user-select: none;
        }
        .tactical-header strong {
            font-size: 12px;
            letter-spacing: 0.04em;
            text-transform: uppercase;
            color: #63b3ed;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .tactical-badge {
            font-size: 10px;
            font-weight: 700;
            padding: 2px 6px;
            border-radius: 4px;
            background: #2d3748;
            color: #a0aec0;
            white-space: nowrap;
        }
        .tactical-badge.is-live { background: #22543d; color: #9ae6b4; }
        .tactical-body { padding: 9px 11px; display: flex; flex-direction: column; gap: 7px; }
        .tactical-panel.is-minimized .tactical-body { display: none; }
        .tactical-panel.is-minimized .tactical-header { border-bottom: 0; }
        .tactical-row { display: flex; gap: 6px; align-items: center; }
        .tactical-row label {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
            font-size: 10px;
            color: #a0aec0;
            font-weight: 700;
        }
        .tactical-row label > span {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .tactical-row select, .tactical-row input {
            width: 100%;
            box-sizing: border-box;
            min-width: 0;
            padding: 4px 5px;
            border: 1px solid #4a5568;
            border-radius: 4px;
            background: #202734;
            color: #edf2f7;
            font: 600 11px/1.2 inherit;
        }
        .tactical-btn {
            flex: 1;
            min-width: 0;
            padding: 6px 5px;
            border: 1px solid #4a5568;
            border-radius: 5px;
            background: #202734;
            color: #edf2f7;
            font: 700 10.5px/1.2 inherit;
            cursor: pointer;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .tactical-btn:hover { border-color: #63b3ed; }
        .tactical-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .tactical-btn.is-active { background: #63b3ed; color: #0f111a; border-color: #63b3ed; }
        .tactical-btn.is-sead-active { background: #dd6b20; color: #fff; border-color: #fbd38d; }
        .tactical-btn.is-primary { background: #2b6cb0; border-color: #63b3ed; color: #fff; }
        .tactical-btn.is-primary:hover { background: #3182ce; }
        .tactical-btn.is-ai { background: #553c9a; border-color: #b794f4; color: #fff; }
        .tactical-btn.is-ai:hover { background: #6b46c1; }
        .tactical-btn.is-live-on { background: #2f855a; border-color: #68d391; color: #fff; }
        .tactical-btn.is-auto-on { background: #2c7a7b; border-color: #4fd1c5; color: #fff; }
        .tactical-status {
            padding: 6px 8px;
            border-radius: 5px;
            background: #171c27;
            border: 1px solid #2d3748;
            font-size: 11px;
            color: #cbd5e0;
        }
        .tactical-status b { color: #f6e05e; }
        .tac-director-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 5px 8px;
            border-radius: 5px;
            background: #0d1522;
            border: 1px solid #2c5282;
            font: 700 11px/1.25 ui-monospace, SFMono-Regular, Menlo, monospace;
            color: #90cdf4;
        }
        .tac-director-bar[hidden] { display: none; }
        .tac-battalion-bar {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 4px;
            padding: 6px;
            border-radius: 5px;
            background: #131824;
            border: 1px solid #2d3748;
        }
        .tac-bat-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 4px;
            padding: 3px 6px;
            border-radius: 4px;
            background: #1b2233;
            font-size: 10px;
            color: #a0aec0;
        }
        .tac-bat-item span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .tac-bat-item strong { color: #edf2f7; font-size: 10.5px; }
        .tac-bat-item.is-low strong { color: #f6ad55; }
        .tac-bat-item.is-zero strong { color: #68d391; text-decoration: line-through; }
        .tactical-ai-box {
            max-height: 180px;
            overflow-y: auto;
            padding: 8px 9px;
            border-radius: 5px;
            background: #141726;
            border: 1px solid #6b46c1;
            font-size: 11.5px;
            line-height: 1.45;
            color: #e9d8fd;
        }
        .tactical-ai-box[hidden] { display: none; }
        .tactical-ai-box strong { color: #f6e05e; }
        .wt-plane-icon {
            display: flex;
            align-items: center;
            justify-content: center;
            will-change: transform;
            filter: drop-shadow(0 0 6px rgba(0, 245, 212, 0.95));
        }
        .wt-plane-icon svg, .wt-unit-badge svg { will-change: transform; }
        .wt-unit-marker {
            display: flex;
            flex-direction: column;
            align-items: center;
            pointer-events: auto;
            will-change: transform;
        }
        .wt-unit-badge {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 19px;
            height: 19px;
            border-radius: 4px;
            background: rgba(15, 17, 26, 0.88);
            border: 1.6px solid #e2e8f0;
            box-shadow: 0 1px 4px rgba(0, 0, 0, 0.85);
        }
        .wt-unit-badge.is-threat {
            border-radius: 50%;
            box-shadow: 0 0 7px rgba(245, 101, 101, 0.85);
        }
        .wt-unit-tag {
            margin-top: 1px;
            padding: 0 3px;
            border-radius: 3px;
            background: rgba(15, 17, 26, 0.88);
            font: 800 8px/1.2 Inter, sans-serif;
            letter-spacing: 0.03em;
            color: #edf2f7;
            white-space: nowrap;
            text-shadow: 0 1px 2px #000;
        }
        .sam-dead-pin {
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 1px 5px;
            min-width: 24px;
            height: 20px;
            border-radius: 10px;
            background: rgba(26, 32, 44, 0.94);
            border: 1.8px solid #fc8181;
            color: #fc8181;
            font: 900 10px/1 ui-monospace, monospace;
            white-space: nowrap;
            box-shadow: 0 0 6px rgba(0,0,0,0.9);
        }
        .site-dmg-pin {
            padding: 1px 4px;
            border-radius: 4px;
            background: rgba(26, 32, 44, 0.92);
            border: 1px solid #f6ad55;
            color: #fbd38d;
            font: 800 9px/1.2 Inter, sans-serif;
            white-space: nowrap;
            box-shadow: 0 1px 4px rgba(0,0,0,0.85);
        }
        .route-pin {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 24px;
            height: 24px;
            border-radius: 50%;
            border: 2px solid #fff;
            font: 800 11px/1 Inter, sans-serif;
            box-shadow: 0 2px 6px rgba(0,0,0,0.8);
        }
        .tac-toast-wrap {
            position: fixed;
            bottom: 14px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 1200;
            display: flex;
            flex-direction: column-reverse;
            gap: 5px;
            width: min(340px, calc(100vw - 480px));
            min-width: 240px;
            pointer-events: none;
        }
        .tac-toast {
            padding: 6px 10px;
            border-radius: 6px;
            background: rgba(15, 17, 26, 0.93);
            border-left: 3.5px solid #63b3ed;
            border-top: 1px solid #2d3748;
            border-right: 1px solid #2d3748;
            border-bottom: 1px solid #2d3748;
            color: #edf2f7;
            font: 11px/1.3 Inter, ui-sans-serif, system-ui, sans-serif;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65);
            animation: tacToastIn 0.18s ease-out;
        }
        .tac-toast.is-danger { border-left-color: #f56565; }
        .tac-toast.is-kill { border-left-color: #48bb78; }
        .tac-toast.is-warn { border-left-color: #ecc94b; }
        .tac-toast-title { font-weight: 800; font-size: 11px; margin-bottom: 1px; }
        .tac-toast-sub { color: #cbd5e0; font-size: 10px; }
        @keyframes tacToastIn {
            from { opacity: 0; transform: translateY(8px); }
            to { opacity: 1; transform: translateY(0); }
        }
    `;
    document.head.appendChild(style);

    // ---- 2. Buat Panel UI + Container Toast ---------------------------------
    const panel = document.createElement("aside");
    panel.className = "tactical-panel";
    panel.innerHTML = `
        <div class="tactical-header" id="tac-toggle">
            <strong id="tac-title"></strong>
            <span class="tactical-badge" id="tac-badge"></span>
        </div>
        <div class="tactical-body">
            <div class="tactical-row">
                <button type="button" class="tactical-btn" id="btn-live-wt"></button>
                <button type="button" class="tactical-btn" id="btn-follow"></button>
                <button type="button" class="tactical-btn is-auto-on" id="btn-auto-reroute"></button>
                <button type="button" class="tactical-btn is-auto-on" id="btn-rings"></button>
                <button type="button" class="tactical-btn" id="btn-sead-mark"></button>
            </div>
            <div class="tactical-row">
                <label style="flex:0.85"><span id="lbl-enemy"></span>
                    <select id="route-enemy">
                        <option value="1" id="opt-team-red"></option>
                        <option value="2" id="opt-team-blue"></option>
                    </select>
                </label>
                <label style="flex:1.25"><span id="lbl-mode"></span>
                    <select id="route-mode">
                        <option value="stealth" id="opt-mode-stealth"></option>
                        <option value="sead" id="opt-mode-sead"></option>
                    </select>
                </label>
                <label style="flex:1.15"><span id="lbl-weapon"></span>
                    <select id="route-weapon">
                        <option value="agm65d" selected>AGM-65D (14km)</option>
                        <option value="agm65b">AGM-65B (8km)</option>
                        <option value="agm65g">AGM-65G (16km)</option>
                        <option value="agm88c">AGM-88C (35km)</option>
                        <option value="aim120b">AIM-120B (28km)</option>
                        <option value="none" id="opt-wep-off"></option>
                    </select>
                </label>
                <label style="flex:0.65"><span id="lbl-alt"></span>
                    <input type="number" id="route-alt" value="100" min="15" max="15000" step="50">
                </label>
            </div>
            <div class="tac-battalion-bar" id="tac-battalion-bar"></div>
            <div class="tactical-row">
                <button type="button" class="tactical-btn" id="btn-pick-start"></button>
                <button type="button" class="tactical-btn" id="btn-pick-target"></button>
                <button type="button" class="tactical-btn" id="btn-wso-auto"></button>
            </div>
            <div class="tactical-row">
                <button type="button" class="tactical-btn is-primary" id="btn-calc-route"></button>
                <button type="button" class="tactical-btn is-ai" id="btn-ai-wso" disabled></button>
                <button type="button" class="tactical-btn" id="btn-clear-route" style="flex:0.38"></button>
            </div>
            <div class="tac-director-bar" id="tac-director" hidden></div>
            <div class="tactical-status" id="tac-status"></div>
            <div class="tactical-ai-box" id="tac-ai-box" hidden></div>
        </div>
    `;
    document.body.appendChild(panel);
    L.DomEvent.disableClickPropagation(panel);
    L.DomEvent.disableScrollPropagation(panel);

    const toastWrap = document.createElement("div");
    toastWrap.className = "tac-toast-wrap";
    document.body.appendChild(toastWrap);

    const elTitle = panel.querySelector("#tac-title");
    const elBadge = panel.querySelector("#tac-badge");
    const elDirector = panel.querySelector("#tac-director");
    const elStatus = panel.querySelector("#tac-status");
    const elBattalion = panel.querySelector("#tac-battalion-bar");
    const elAiBox = panel.querySelector("#tac-ai-box");
    const btnLive = panel.querySelector("#btn-live-wt");
    const btnFollow = panel.querySelector("#btn-follow");
    const btnAutoReroute = panel.querySelector("#btn-auto-reroute");
    const btnRings = panel.querySelector("#btn-rings");
    const btnSeadMark = panel.querySelector("#btn-sead-mark");
    const btnStart = panel.querySelector("#btn-pick-start");
    const btnTarget = panel.querySelector("#btn-pick-target");
    const btnWsoAuto = panel.querySelector("#btn-wso-auto");
    const btnCalc = panel.querySelector("#btn-calc-route");
    const btnAi = panel.querySelector("#btn-ai-wso");
    const btnClear = panel.querySelector("#btn-clear-route");
    const selEnemy = panel.querySelector("#route-enemy");
    const selMode = panel.querySelector("#route-mode");
    const selWeapon = panel.querySelector("#route-weapon");
    const inpAlt = panel.querySelector("#route-alt");

    function applyLanguageUI(resetIdleStatus = false) {
        elTitle.textContent = tr("tac.title");
        btnLive.textContent = tr(liveEnabled ? "tac.liveOn" : "tac.liveOff");
        btnFollow.textContent = tr(followPlane ? "tac.followOn" : "tac.followOff");
        btnAutoReroute.textContent = tr(autoRerouteEnabled ? "tac.autoRouteOn" : "tac.autoRouteOff");
        btnRings.textContent = tr(ringsEnabled ? "tac.ringsOn" : "tac.ringsOff");
        btnSeadMark.textContent = tr("tac.samBtn", { n: destroyedSites.size });

        panel.querySelector("#lbl-enemy").textContent = tr("tac.enemy");
        panel.querySelector("#opt-team-red").textContent = tr("team.redfor");
        panel.querySelector("#opt-team-blue").textContent = tr("team.blufor");
        panel.querySelector("#lbl-mode").textContent = tr("tac.mode");
        panel.querySelector("#lbl-weapon").textContent = tr("tac.weapon");
        panel.querySelector("#lbl-alt").textContent = tr("tac.alt");
        panel.querySelector("#opt-mode-stealth").textContent = tr("tac.modeStealth");
        panel.querySelector("#opt-mode-sead").textContent = tr("tac.modeSead");
        panel.querySelector("#opt-wep-off").textContent = tr("tac.wepOff");

        btnStart.textContent = tr("tac.setStart");
        btnTarget.textContent = tr("tac.setTarget");
        btnWsoAuto.textContent = tr(wsoAutoEnabled ? "tac.wsoAutoOn" : "tac.wsoAutoOff");
        btnCalc.textContent = tr("tac.calcRoute");
        if (!wsoState.busy) btnAi.textContent = tr("tac.wsoBrief");
        btnClear.textContent = tr("tac.reset");

        if (!liveState.connected) {
            elBadge.textContent = tr(lastDisconnectKey);
        }
        if (resetIdleStatus && !lastRouteSummary && !pickMode) {
            elStatus.innerHTML = tr("tac.status.init");
        }
        renderBattalionBar();
        updateDirectorBar();
    }

    // Otomatis refresh UI tepat setelah index.html selesai memuat file i18n/*.json baru
    let lastTranslatedTitle = "";
    function syncI18nNow() {
        const titleNow = tr("tac.title");
        if (titleNow !== lastTranslatedTitle) {
            lastTranslatedTitle = titleNow;
            applyLanguageUI(true);
        }
    }

    const titleEl = document.querySelector("title");
    if (titleEl) {
        new MutationObserver(() => setTimeout(syncI18nNow, 20)).observe(titleEl, {
            childList: true, characterData: true, subtree: true
        });
    }
    new MutationObserver(() => setTimeout(syncI18nNow, 20)).observe(document.documentElement, {
        attributes: true, attributeFilter: ["lang"]
    });
    document.addEventListener("change", (ev) => {
        if (ev.target && ev.target.tagName === "SELECT") {
            setTimeout(syncI18nNow, 150);
            setTimeout(syncI18nNow, 450);
        }
    });

    panel.querySelector("#tac-toggle").addEventListener("click", () => {
        panel.classList.toggle("is-minimized");
    });

    function showToast(title, subtitle, tone = "info", durationMs = 4500) {
        const node = document.createElement("div");
        node.className = `tac-toast${tone !== "info" ? ` is-${tone}` : ""}`;
        node.innerHTML = `
            <div class="tac-toast-title">${escapeHtml(title)}</div>
            ${subtitle ? `<div class="tac-toast-sub">${escapeHtml(subtitle)}</div>` : ""}
        `;
        toastWrap.prepend(node);
        while (toastWrap.children.length > 3) toastWrap.lastElementChild.remove();
        setTimeout(() => { if (node.parentNode) node.remove(); }, durationMs);
    }

    function angleDiffDeg(a, b) {
        return ((((a - b) % 360) + 540) % 360) - 180;
    }

    function metersToMapRadius(meters) {
        const def = activeMapDefinition();
        const worldSpanX = Math.max(1, (def.mapCoord1[0] - def.mapCoord0[0]));
        return (meters / worldSpanX) * IMG_SIZE;
    }

    function formatCountdown(sec) {
        const s = Math.max(0, Math.ceil(sec));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return m > 0 ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
    }

    function pointToSegmentDistMeters(ptLL, aLL, bLL) {
        const [px, pz] = mapLatLngToWorld(ptLL);
        const [ax, az] = mapLatLngToWorld(aLL);
        const [bx, bz] = mapLatLngToWorld(bLL);
        const dx = bx - ax, dz = bz - az;
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
        return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
    }

    function pointToPolylineDistMeters(ptLL, lineLLs) {
        if (!Array.isArray(lineLLs) || lineLLs.length < 2) return Infinity;
        let best = Infinity;
        for (let i = 1; i < lineLLs.length; i++) {
            const d = pointToSegmentDistMeters(ptLL, lineLLs[i - 1], lineLLs[i]);
            if (d < best) best = d;
        }
        return best;
    }

    function smoothPolyline(pts) {
        if (!Array.isArray(pts) || pts.length < 3) return pts;
        const out = [pts[0]];
        for (let i = 0; i < pts.length - 1; i++) {
            const p0 = pts[i], p1 = pts[i + 1];
            if (i > 0) out.push(L.latLng(0.75 * p0.lat + 0.25 * p1.lat, 0.75 * p0.lng + 0.25 * p1.lng));
            if (i < pts.length - 2) out.push(L.latLng(0.25 * p0.lat + 0.75 * p1.lat, 0.25 * p0.lng + 0.75 * p1.lng));
        }
        out.push(pts[pts.length - 1]);
        return out;
    }

    // ---- 2.5. Loop Interpolasi 60 FPS + Rings ------------------------------
    function clearLiveUnitsPool() {
        liveUnitPool.forEach(u => liveUnitsLayer.removeLayer(u.marker));
        liveUnitPool.clear();
    }

    function tickSmoothAnimation(ts) {
        animRafId = requestAnimationFrame(tickSmoothAnimation);
        const dt = lastAnimTs ? Math.min(0.1, (ts - lastAnimTs) / 1000) : 0.016;
        lastAnimTs = ts;

        const alphaPos = 1 - Math.exp(-11 * dt);
        const alphaHdg = 1 - Math.exp(-13 * dt);

        if (playerAnim.active && playerMarker) {
            playerAnim.currLat += (playerAnim.targetLat - playerAnim.currLat) * alphaPos;
            playerAnim.currLng += (playerAnim.targetLng - playerAnim.currLng) * alphaPos;
            playerAnim.currHdg = (playerAnim.currHdg + angleDiffDeg(playerAnim.targetHdg, playerAnim.currHdg) * alphaHdg + 360) % 360;

            const smoothLL = L.latLng(playerAnim.currLat, playerAnim.currLng);
            playerMarker.setLatLng(smoothLL);

            const pEl = playerMarker.getElement();
            const pSvg = pEl ? pEl.querySelector("svg") : null;
            if (pSvg) pSvg.style.transform = `rotate(${playerAnim.currHdg.toFixed(1)}deg)`;

            if (followPlane && !isUserDraggingMap && !map._animatingZoom) {
                map.panTo(smoothLL, { animate: false });
            }

            if (routeUsingLiveOrigin && routeLineBg && routeLineFg && currentRouteLatLngs.length >= 2) {
                currentRouteLatLngs[0] = smoothLL;
                while (currentRouteLatLngs.length > 2) {
                    const dNext = pointToSegmentDistMeters(smoothLL, currentRouteLatLngs[1], currentRouteLatLngs[1]);
                    if (dNext < 320) currentRouteLatLngs.splice(1, 1);
                    else break;
                }
                routeLineBg.setLatLngs(currentRouteLatLngs);
                routeLineFg.setLatLngs(currentRouteLatLngs);
            }

            if (ts - lastRingDrawTime > 320) {
                lastRingDrawTime = ts;
                renderThreatAndWeaponRings(smoothLL);
            }
        }

        liveUnitPool.forEach(u => {
            const dLat = u.targetLat - u.currLat;
            const dLng = u.targetLng - u.currLng;
            if (Math.abs(dLat) > 1e-4 || Math.abs(dLng) > 1e-4) {
                u.currLat += dLat * alphaPos;
                u.currLng += dLng * alphaPos;
                u.marker.setLatLng([u.currLat, u.currLng]);
            }
            if (u.kind === "plane") {
                const diff = angleDiffDeg(u.targetHdg, u.currHdg);
                if (Math.abs(diff) > 0.25) {
                    u.currHdg = (u.currHdg + diff * alphaHdg + 360) % 360;
                    const uEl = u.marker.getElement();
                    const uSvg = uEl ? uEl.querySelector("svg") : null;
                    if (uSvg) uSvg.style.transform = `rotate(${u.currHdg.toFixed(1)}deg)`;
                }
            }
        });
    }

    function startSmoothLoop() {
        if (animRafId !== null) return;
        lastAnimTs = 0;
        animRafId = requestAnimationFrame(tickSmoothAnimation);
    }

    function stopSmoothLoop() {
        if (animRafId !== null) {
            cancelAnimationFrame(animRafId);
            animRafId = null;
        }
        playerAnim.active = false;
    }

    // ---- 2.6. Real-Time SAM/AAA Rings + Weapon Range Ring ------------------
    function renderThreatAndWeaponRings(playerLL) {
        threatRingsLayer.clearLayers();
        if (!ringsEnabled) return;

        const wepMeters = WEAPON_RANGES_M[selWeapon.value] || 0;
        if (playerLL && wepMeters > 0) {
            L.circle(playerLL, {
                radius: metersToMapRadius(wepMeters),
                color: "#48bb78",
                weight: 1.8,
                opacity: 0.85,
                dashArray: "6, 6",
                fillColor: "#48bb78",
                fillOpacity: 0.04,
                interactive: false
            }).addTo(threatRingsLayer);
        }

        const enemyTeam = Number(selEnemy.value) === 2 ? 2 : 1;
        const altAgl = Math.max(15, Number(inpAlt.value) || 100);
        const grid = getThreatCostGrid(enemyTeam, altAgl, selMode.value);
        const emitters = grid.emitters || [];
        if (!emitters.length) return;

        const [px, pz] = playerLL ? mapLatLngToWorld(playerLL) : [0, 0];
        const maxDrawDistM = playerLL ? 65000 : 120000;
        const groundM = (playerLL && terrainReadoutReady)
            ? Math.max(terrainHeightAtMapPoint(playerLL.lng, playerLL.lat) ?? grid.waterLevel, grid.waterLevel)
            : grid.waterLevel;
        const estTargetH = groundM + (liveState.connected ? Math.max(altAgl, liveState.altM - groundM) : altAgl);

        let drawn = 0;
        for (const em of emitters) {
            if (drawn >= 14) break;
            const emLL = L.latLng(em.y * grid.cellPixels, em.x * grid.cellPixels);
            const [ex, ez] = mapLatLngToWorld(emLL);
            const distToPlane = playerLL ? Math.hypot(ex - px, ez - pz) : 0;
            if (playerLL && distToPlane > maxDrawDistM + Math.max(em.radar, em.engagement)) continue;

            let masked = false;
            if (playerLL && terrainReadoutReady && distToPlane > 1500) {
                const steps = 10;
                const emH = em.groundH + (em.ship ? 20 : 10);
                let maxElevRatio = -Infinity;
                for (let s = 1; s < steps; s++) {
                    const tStep = s / steps;
                    const sLat = playerLL.lat + (emLL.lat - playerLL.lat) * tStep;
                    const sLng = playerLL.lng + (emLL.lng - playerLL.lng) * tStep;
                    const sh = terrainHeightAtMapPoint(sLng, sLat) ?? grid.waterLevel;
                    const ratio = (sh - estTargetH) / Math.max(1, distToPlane * tStep);
                    if (ratio > maxElevRatio) maxElevRatio = ratio;
                }
                if (maxElevRatio > (emH - estTargetH) / distToPlane + 0.008) masked = true;
            }

            drawn++;
            const alphaScale = masked ? 0.3 : 1;

            if (em.radar > 0) {
                L.circle(emLL, {
                    radius: metersToMapRadius(em.radar),
                    color: "#ecc94b",
                    weight: 1.1,
                    opacity: 0.45 * alphaScale,
                    dashArray: "4, 6",
                    fill: false,
                    interactive: false
                }).addTo(threatRingsLayer);
            }
            if (em.engagement > 0) {
                L.circle(emLL, {
                    radius: metersToMapRadius(em.engagement),
                    color: "#ed8936",
                    weight: 1.6,
                    opacity: 0.72 * alphaScale,
                    fillColor: "#ed8936",
                    fillOpacity: 0.05 * alphaScale,
                    interactive: false
                }).addTo(threatRingsLayer);

                L.circle(emLL, {
                    radius: metersToMapRadius(em.engagement * 0.55),
                    color: "#f56565",
                    weight: 1.8,
                    opacity: 0.85 * alphaScale,
                    fillColor: "#f56565",
                    fillOpacity: 0.1 * alphaScale,
                    interactive: false
                }).addTo(threatRingsLayer);
            }
        }
    }

    // ---- 3. Auto-Detect Tim + Battalion Tracker + Respawn + Kill Feed -------
    const hudCursor = { lastEvt: 0, lastDmg: 0 };
    const autoTeamState = { myTeam: null, enemyTeam: null, mapSig: null };
    const seenLiveSpotted = new Map();
    const battalionState = { team: null, era: null, mapLabel: null, sites: new Map(), killsLogged: 0 };

    function normToken(s) {
        return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }

    function bucketForCategory(cat) {
        if (cat === "longSams") return "longSams";
        if (cat === "shortSams") return "shortSams";
        if (cat === "ewRadars") return "ewRadars";
        if (cat === "fleet") return "fleet";
        if (["depots", "ammoDepots", "fuelDepots", "vehicleDepots", "strongpoints", "airfields"].includes(cat)) return "depots";
        return "ground";
    }

    function armRespawnTimer(site, customSec = null) {
        if (!site || !site.name) return;
        const cat = operationalCategory(site);
        const sec = customSec || RESPAWN_DEFAULTS_SEC[bucketForCategory(cat)] || 240;
        respawnTimers.set(site.name, {
            expiresAt: Date.now() + sec * 1000,
            durationSec: sec,
            label: siteDisplayName(site)
        });
    }

    function initBattalionState(forceReset = false) {
        if (!Array.isArray(globalSiteData) || !globalSiteData.length) return;
        const enemyTeam = Number(selEnemy.value) === 2 ? 2 : 1;
        const era = selectedPresetId();
        const mapLabel = activeMapDefinition()?.label || "";

        if (!forceReset && battalionState.team === enemyTeam && battalionState.era === era && battalionState.mapLabel === mapLabel && battalionState.sites.size > 0) return;

        battalionState.team = enemyTeam;
        battalionState.era = era;
        battalionState.mapLabel = mapLabel;
        battalionState.sites.clear();
        battalionState.killsLogged = 0;

        globalSiteData.forEach(site => {
            if (site.team !== enemyTeam || !site.world_pos) return;
            const cat = operationalCategory(site);
            const rawUnits = site.units_by_era?.[era] || [];
            const totalUnits = Math.max(1, rawUnits.length);
            const unitKeys = rawUnits.map(u => ({
                raw: normToken(u.name),
                disp: normToken(displayName(u.name, { short: true })),
                role: String(u.role || "").toLowerCase()
            }));
            const isAlreadyDead = destroyedSites.has(site.name);
            battalionState.sites.set(site.name, {
                site, cat, bucket: bucketForCategory(cat),
                siteNameNorm: normToken(siteDisplayName(site)),
                totalUnits, remainingUnits: isAlreadyDead ? 0 : totalUnits, unitKeys
            });
        });
        renderBattalionBar();
        renderDestroyedMarkers();
    }

    function renderBattalionBar() {
        const labels = [
            ["longSams", tr("tac.bat.longSam")],
            ["shortSams", tr("tac.bat.shortSam")],
            ["ewRadars", tr("tac.bat.radar")],
            ["depots", tr("tac.bat.depot")],
            ["fleet", tr("tac.bat.fleet")],
            ["ground", tr("tac.bat.ground")]
        ];
        const counts = {};
        labels.forEach(([k]) => { counts[k] = { rem: 0, tot: 0 }; });

        battalionState.sites.forEach(entry => {
            const c = counts[entry.bucket];
            if (!c) return;
            c.tot += entry.totalUnits;
            c.rem += destroyedSites.has(entry.site.name) ? 0 : entry.remainingUnits;
        });

        elBattalion.innerHTML = labels.map(([k, label]) => {
            const { rem, tot } = counts[k];
            const cls = tot > 0 && rem === 0 ? "is-zero" : (rem < tot ? "is-low" : "");
            return `<div class="tac-bat-item ${cls}"><span>${escapeHtml(label)}</span><strong>${rem}/${tot}</strong></div>`;
        }).join("");
    }

    // Boot: tunggu i18n JSON & globalSiteData selesai dimuat
    const bootTimer = setInterval(() => {
        syncI18nNow();
        if (Array.isArray(globalSiteData) && globalSiteData.length && tr("tac.title") !== "tac.title") {
            applyLanguageUI(true);
            initBattalionState(true);
            renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
            clearInterval(bootTimer);
        }
    }, 250);

    setInterval(() => {
        if (!respawnTimers.size) return;
        const now = Date.now();
        let anyExpired = false;

        respawnTimers.forEach((info, siteName) => {
            const remSec = (info.expiresAt - now) / 1000;
            if (remSec <= 0) {
                respawnTimers.delete(siteName);
                destroyedSites.delete(siteName);
                const entry = battalionState.sites.get(siteName);
                if (entry) entry.remainingUnits = entry.totalUnits;
                anyExpired = true;
                showToast(tr("tac.toast.respawnTitle", { label: info.label }), tr("tac.toast.respawnSub"), "warn", 5000);
            } else {
                const el = document.querySelector(`[data-respawn-site="${CSS.escape(siteName)}"]`);
                if (el) el.textContent = `✕ ${formatCountdown(remSec)}`;
            }
        });

        if (anyExpired) {
            threatGridCache.key = null;
            renderDestroyedMarkers();
            renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
            if (targetLatLng && (startLatLng || liveState.connected)) {
                computeAndDrawRoute({ isAuto: true, reason: tr("tac.reason.samRespawn") });
            }
        }
    }, 1000);

    function parseColorRgb(colorStr) {
        const s = String(colorStr || "").trim();
        if (s.startsWith("#")) {
            const hex = s.length === 4 ? s.slice(1).split("").map(c => c + c).join("") : s.slice(1, 7);
            const n = parseInt(hex, 16);
            if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        }
        const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    }

    function classifyObjRelation(colorStr) {
        const rgb = parseColorRgb(colorStr);
        if (!rgb) return "unknown";
        const [r, g, b] = rgb;
        if (b > 140 && b - r > 55) return "friendly";
        if (g > 150 && g - r > 50 && g - b > 40) return "friendly";
        if (r > 165 && r - b > 70) return "enemy";
        return "unknown";
    }

    function syncEnemyDropdowns(enemyTeam, skipTopSelect = false) {
        const targetVal = String(enemyTeam);
        const redRe = /redfor|красн|红方/i;
        const blueRe = /blufor|син|蓝方/i;
        const targetRe = enemyTeam === 1 ? redRe : blueRe;

        if (!skipTopSelect && selEnemy.value !== targetVal) {
            selEnemy.value = targetVal;
            selEnemy.dispatchEvent(new Event("change", { bubbles: true }));
        }

        document.querySelectorAll("select").forEach(sel => {
            if (sel === selEnemy || sel === selWeapon || sel === selMode) return;
            const opts = Array.from(sel.options);
            const hasRed = opts.some(o => redRe.test(o.textContent) || o.value === "1");
            const hasBlue = opts.some(o => blueRe.test(o.textContent) || o.value === "2");
            if (opts.length !== 2 || !hasRed || !hasBlue) return;

            const matchOpt = opts.find(o => targetRe.test(o.textContent) || o.value === targetVal);
            if (matchOpt && sel.value !== matchOpt.value) {
                sel.value = matchOpt.value;
                sel.dispatchEvent(new Event("change", { bubbles: true }));
            }
        });
    }

    selEnemy.addEventListener("change", () => {
        const enemyTeam = Number(selEnemy.value) === 2 ? 2 : 1;
        syncEnemyDropdowns(enemyTeam, true);
        initBattalionState(true);
        threatGridCache.key = null;
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
        if (targetLatLng && (startLatLng || liveState.connected)) computeAndDrawRoute({ isAuto: true });
    });

    selMode.addEventListener("change", () => {
        threatGridCache.key = null;
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
        if (targetLatLng && (startLatLng || liveState.connected)) computeAndDrawRoute({ isAuto: true });
    });

    selWeapon.addEventListener("change", () => {
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
    });

    inpAlt.addEventListener("change", () => {
        threatGridCache.key = null;
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
        if (targetLatLng && (startLatLng || liveState.connected)) computeAndDrawRoute({ isAuto: true });
    });

    function resetMatchSession() {
        autoTeamState.myTeam = null;
        autoTeamState.enemyTeam = null;
        autoTeamState.mapSig = null;
        hudCursor.lastEvt = 0;
        hudCursor.lastDmg = 0;
        seenLiveSpotted.clear();
        threatGridCache.key = null;
        playerAnim.active = false;
        elDirector.hidden = true;
    }

    function autoDetectAndSyncTeam(objs, info, playerLatLng) {
        if (!Array.isArray(globalSiteData) || !globalSiteData.length) return;
        const sig = info && Array.isArray(info.map_min) ? `${info.map_min.join(",")}|${info.map_max.join(",")}` : "default";
        if (autoTeamState.mapSig && autoTeamState.mapSig !== sig) {
            resetMatchSession();
            destroyedSites.clear();
            respawnTimers.clear();
            initBattalionState(true);
        }
        if (autoTeamState.myTeam) return;

        const votes = { 1: 0, 2: 0 };
        objs.forEach(o => {
            if (o.type !== "airfield" && o.type !== "ground_model") return;
            if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) return;
            const rel = classifyObjRelation(o.color);
            if (rel === "unknown") return;

            const ll = wtNormToLatLng(o.x, o.y, info);
            const [ox, oz] = mapLatLngToWorld(ll);
            let bestTeam = null, bestDist = o.type === "airfield" ? 6500 : 3500;

            for (const site of globalSiteData) {
                if (!site.world_pos || (site.team !== 1 && site.team !== 2)) continue;
                const d = Math.hypot(site.world_pos[0] - ox, site.world_pos[2] - oz);
                if (d < bestDist) { bestDist = d; bestTeam = site.team; }
            }
            if (bestTeam) {
                const myCandidate = rel === "friendly" ? bestTeam : (bestTeam === 1 ? 2 : 1);
                votes[myCandidate] += o.type === "airfield" ? 5 : 1;
            }
        });

        let detectedMyTeam = null;
        if (votes[1] !== votes[2] && Math.max(votes[1], votes[2]) >= 2) {
            detectedMyTeam = votes[1] > votes[2] ? 1 : 2;
        } else {
            const [px, pz] = mapLatLngToWorld(playerLatLng);
            const airfields = globalSiteData.filter(s => s.world_pos && operationalCategory(s) === "airfields");
            const pool = airfields.length ? airfields : globalSiteData.filter(s => s.world_pos);
            let minRed = Infinity, minBlue = Infinity;
            pool.forEach(s => {
                const d = Math.hypot(s.world_pos[0] - px, s.world_pos[2] - pz);
                if (s.team === 1 && d < minRed) minRed = d;
                if (s.team === 2 && d < minBlue) minBlue = d;
            });
            if (minRed !== Infinity || minBlue !== Infinity) detectedMyTeam = minRed <= minBlue ? 1 : 2;
        }

        if (!detectedMyTeam) return;

        autoTeamState.myTeam = detectedMyTeam;
        autoTeamState.enemyTeam = detectedMyTeam === 1 ? 2 : 1;
        autoTeamState.mapSig = sig;
        syncEnemyDropdowns(autoTeamState.enemyTeam);
        initBattalionState(true);

        const myLabel = tr(autoTeamState.myTeam === 1 ? "team.redfor" : "team.blufor");
        const enemyLabel = tr(autoTeamState.enemyTeam === 1 ? "team.redfor" : "team.blufor");
        elStatus.innerHTML = tr("tac.status.autoTeam", { my: myLabel, enemy: enemyLabel });
        showToast(tr("tac.toast.matchTitle", { my: myLabel }), tr("tac.toast.matchSub", { enemy: enemyLabel }), "info");
    }

    function advanceHudCursor(hudmsg) {
        if (!hudmsg || typeof hudmsg !== "object") return { events: [], damage: [] };
        const events = Array.isArray(hudmsg.events) ? hudmsg.events : [];
        const damage = Array.isArray(hudmsg.damage) ? hudmsg.damage : [];
        events.forEach(e => { if (Number(e.id) > hudCursor.lastEvt) hudCursor.lastEvt = Number(e.id); });
        damage.forEach(d => { if (Number(d.id) > hudCursor.lastDmg) hudCursor.lastDmg = Number(d.id); });
        return { events, damage };
    }

    function matchSiteForKill(victimRaw, playerLatLng) {
        const vNorm = normToken(victimRaw);
        if (!vNorm || !battalionState.sites.size) return null;

        const [px, pz] = playerLatLng ? mapLatLngToWorld(playerLatLng) : [0, 0];
        let bestEntry = null, bestScore = -1;

        const isLongSamKw = /\b(s 300|s300|patriot|buk|hawk|mim 104|hq 9|sam radar)\b/.test(vNorm);
        const isShortSamKw = /\b(pantsir|tor|osa|strela|roland|adats|tunguska|shilka|gepard|lav ad|flarak|ito|crotale|zsu|spaa|aaa|aa)\b/.test(vNorm);
        const isRadarKw = /\b(radar|ew|search|track|p 18|nebo)\b/.test(vNorm);
        const isDepotKw = /\b(depot|storage|factory|assembly|ammo|fuel|bunker|strongpoint|hq)\b/.test(vNorm);
        const isShipKw = /\b(destroyer|cruiser|frigate|corvette|carrier|ship|boat|dd|ff|cc)\b/.test(vNorm);

        battalionState.sites.forEach(entry => {
            if (entry.remainingUnits <= 0 || destroyedSites.has(entry.site.name)) return;

            let score = 0;
            for (const uk of entry.unitKeys) {
                if (uk.disp && (vNorm.includes(uk.disp) || uk.disp.includes(vNorm))) score = Math.max(score, 100);
                else if (uk.raw && (vNorm.includes(uk.raw) || uk.raw.includes(vNorm))) score = Math.max(score, 90);
            }
            if (score === 0 && entry.siteNameNorm && vNorm.includes(entry.siteNameNorm)) score = 70;
            if (score === 0) {
                if (isLongSamKw && entry.bucket === "longSams") score = 55;
                else if (isShortSamKw && entry.bucket === "shortSams") score = 55;
                else if (isRadarKw && (entry.bucket === "ewRadars" || entry.bucket === "longSams")) score = 50;
                else if (isDepotKw && entry.bucket === "depots") score = 50;
                else if (isShipKw && entry.bucket === "fleet") score = 50;
            }
            if (score <= 0) return;

            if (playerLatLng && entry.site.world_pos) {
                const distKm = Math.hypot(entry.site.world_pos[0] - px, entry.site.world_pos[2] - pz) / 1000;
                score += Math.max(0, 25 - distKm * 0.5);
            }
            if (score > bestScore) { bestScore = score; bestEntry = entry; }
        });
        return bestEntry;
    }

    function processHudKillFeed(hudmsg, playerLatLng) {
        const { damage } = advanceHudCursor(hudmsg);
        if (!damage.length) return;
        initBattalionState(false);

        let needRouteRecalc = false;

        damage.forEach(d => {
            const msg = String(d.msg || "").trim();
            if (!msg) return;

            const m = msg.match(/(?:destroyed|has destroyed|wrecked|menghancurkan|уничтожил|摧毁了|击毁了)\s*(.+)$/i);
            if (!m) return;

            const victim = m[1].replace(/["'.。]+$/g, "").replace(/^["']+/, "").trim();
            if (!victim) return;

            const matched = matchSiteForKill(victim, playerLatLng);
            if (!matched) return;

            matched.remainingUnits = Math.max(0, matched.remainingUnits - 1);
            battalionState.killsLogged++;

            const siteLabel = siteDisplayName(matched.site);
            const isFullyDead = matched.remainingUnits === 0;

            if (isFullyDead && ["shortSams", "longSams", "ewRadars", "fleet"].includes(matched.cat)) {
                destroyedSites.add(matched.site.name);
                armRespawnTimer(matched.site);
                threatGridCache.key = null;
                needRouteRecalc = true;
            }

            showToast(
                tr("tac.toast.killTitle", { victim }),
                isFullyDead
                    ? tr("tac.toast.killDead", { site: siteLabel })
                    : tr("tac.toast.killRem", { site: siteLabel, rem: matched.remainingUnits, tot: matched.totalUnits }),
                "kill",
                5500
            );
        });

        renderBattalionBar();
        renderDestroyedMarkers();
        renderThreatAndWeaponRings(playerLatLng || (liveState.connected ? liveState.latlng : null));

        if (needRouteRecalc && (startLatLng || liveState.connected) && targetLatLng) {
            computeAndDrawRoute({ isAuto: true, reason: tr("tac.reason.samDead") });
        }
    }

    function wtNormToLatLng(x, y, info) {
        if (info && info.valid && Array.isArray(info.map_min) && Array.isArray(info.map_max)) {
            const wx = info.map_min[0] + x * (info.map_max[0] - info.map_min[0]);
            const wz = info.map_max[1] - y * (info.map_max[1] - info.map_min[1]);
            return L.latLng(worldToLatLng(wx, wz));
        }
        return L.latLng((1 - y) * IMG_SIZE, x * IMG_SIZE);
    }

    function makePlaneIcon(headingDeg) {
        return L.divIcon({
            className: "wt-plane-icon",
            html: `<svg width="28" height="28" viewBox="0 0 24 24" style="transform: rotate(${headingDeg.toFixed(1)}deg)">
                <path d="M12 2L14.5 9.5L22 13L22 15L14.5 13.5L14 19L17 21V22.5L12 21L7 22.5V21L10 19L9.5 13.5L2 15V13L9.5 9.5L12 2Z"
                    fill="#00f5d4" stroke="#0f111a" stroke-width="1.3"/>
            </svg>`,
            iconSize: [28, 28],
            iconAnchor: [14, 14]
        });
    }

    function classifyLiveUnit(o, ll) {
        const iconRaw = String(o.icon || "");
        const low = iconRaw.toLowerCase();

        if (o.type === "aircraft") {
            if (/heli/.test(low)) return { code: "HELI", label: tr("tac.unit.heli"), kind: "heli", threat: false };
            if (/bomber/.test(low)) return { code: "BMB", label: tr("tac.unit.bomber"), kind: "plane", threat: false };
            if (/assault|strike/.test(low)) return { code: "CAS", label: tr("tac.unit.cas"), kind: "plane", threat: false };
            return { code: "JET", label: tr("tac.unit.jet"), kind: "plane", threat: false };
        }
        if (/airdef|spaa|aaa|sam|radar|flak/.test(low)) return { code: "AAA", label: tr("tac.unit.aa"), kind: "aa", threat: true };
        if (/carrier|battleship|cruiser|destroyer|frigate|ship|boat/.test(low)) {
            const code = /destroyer/.test(low) ? "DD" : /cruiser/.test(low) ? "CC" : /carrier/.test(low) ? "CV" : "SHIP";
            return { code, label: tr("tac.unit.ship", { raw: iconRaw || "Ship" }), kind: "ship", threat: true };
        }
        if (/heavytank|mediumtank/.test(low)) return { code: "MBT", label: tr("tac.unit.tank"), kind: "tank", threat: false };
        if (/tankdestroyer|spg/.test(low)) return { code: "TD", label: tr("tac.unit.td"), kind: "tank", threat: false };
        if (/lighttank|wheeled|tracked|apc|ifv/.test(low)) return { code: "IFV", label: tr("tac.unit.ifv"), kind: "ifv", threat: false };
        if (/structure|bunker|pillbox|artillery/.test(low)) return { code: "STR", label: tr("tac.unit.str"), kind: "str", threat: false };

        if (Array.isArray(globalSiteData) && globalSiteData.length) {
            const [ox, oz] = mapLatLngToWorld(ll);
            let bestSite = null, bestD = 1500;
            for (const s of globalSiteData) {
                if (!s.world_pos) continue;
                const d = Math.hypot(s.world_pos[0] - ox, s.world_pos[2] - oz);
                if (d < bestD) { bestD = d; bestSite = s; }
            }
            if (bestSite) {
                const cat = operationalCategory(bestSite);
                const sName = siteDisplayName(bestSite);
                if (cat === "longSams") return { code: "SAM", label: tr("tac.unit.longSam", { site: sName }), kind: "aa", threat: true };
                if (cat === "shortSams") return { code: "AAA", label: tr("tac.unit.shortSam", { site: sName }), kind: "aa", threat: true };
                if (cat === "ewRadars") return { code: "RDR", label: tr("tac.unit.radar", { site: sName }), kind: "aa", threat: true };
                if (cat === "fleet") return { code: "SHIP", label: tr("tac.unit.shipSite", { site: sName }), kind: "ship", threat: true };
            }
        }
        return { code: "GND", label: iconRaw || tr("tac.unit.ground"), kind: "ifv", threat: false };
    }

    function unitSvgByKind(kind, color, headingDeg = 0) {
        const c = escapeHtml(color || "#e2e8f0");
        if (kind === "plane") return `<svg width="14" height="14" viewBox="0 0 24 24" style="transform:rotate(${headingDeg.toFixed(1)}deg)"><path d="M12 2L20 20L12 16L4 20Z" fill="${c}" stroke="#0f111a" stroke-width="1.6"/></svg>`;
        if (kind === "heli") return `<svg width="14" height="14" viewBox="0 0 24 24"><path d="M4 6H20M12 6V12M8 12H16L14 18H10Z" stroke="${c}" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`;
        if (kind === "aa") return `<svg width="13" height="13" viewBox="0 0 24 24"><path d="M4 19H20L12 5Z" fill="none" stroke="${c}" stroke-width="2.2"/><circle cx="12" cy="14" r="2.2" fill="${c}"/></svg>`;
        if (kind === "tank") return `<svg width="13" height="13" viewBox="0 0 24 24"><rect x="4" y="9" width="16" height="9" rx="2" fill="none" stroke="${c}" stroke-width="2"/><line x1="12" y1="9" x2="12" y2="3" stroke="${c}" stroke-width="2.2"/></svg>`;
        if (kind === "ship") return `<svg width="13" height="13" viewBox="0 0 24 24"><path d="M3 14L6 19H18L21 14H3ZM9 14V8H15V14" fill="none" stroke="${c}" stroke-width="2"/></svg>`;
        if (kind === "str") return `<svg width="12" height="12" viewBox="0 0 24 24"><path d="M4 19V11L12 5L20 11V19Z" fill="none" stroke="${c}" stroke-width="2.2"/></svg>`;
        return `<svg width="12" height="12" viewBox="0 0 24 24"><path d="M12 4L20 12L12 20L4 12Z" fill="none" stroke="${c}" stroke-width="2.2"/></svg>`;
    }

    function bearingAndClockText(fromLL, toLL, playerHeadingDeg) {
        const [x1, z1] = mapLatLngToWorld(fromLL);
        const [x2, z2] = mapLatLngToWorld(toLL);
        const distM = Math.hypot(x2 - x1, z2 - z1);
        const bearing = (Math.atan2(x2 - x1, z2 - z1) * 180 / Math.PI + 360) % 360;
        const rel = angleDiffDeg(bearing, playerHeadingDeg);
        let dirKey = "tac.rel.front";
        if (rel >= 25 && rel < 70) dirKey = "tac.rel.frontRight";
        else if (rel >= 70 && rel < 115) dirKey = "tac.rel.right";
        else if (rel >= 115 && rel <= 180) dirKey = "tac.rel.rearRight";
        else if (rel <= -25 && rel > -70) dirKey = "tac.rel.frontLeft";
        else if (rel <= -70 && rel > -115) dirKey = "tac.rel.left";
        else if (rel <= -115) dirKey = "tac.rel.rearLeft";
        return { distM, bearing: Math.round(bearing), rel, dir: tr(dirKey) };
    }

    function renderLiveOtherUnits(objs, info, playerObj, playerLatLng, playerHeading) {
        const now = Date.now();
        let count = 0;

        for (const [k, ts] of seenLiveSpotted.entries()) {
            if (now - ts > 60000) seenLiveSpotted.delete(k);
        }

        const matchedPoolIds = new Set();

        objs.forEach(o => {
            if (o === playerObj) return;
            if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) return;
            if (o.type !== "aircraft" && o.type !== "ground_model") return;

            const ll = wtNormToLatLng(o.x, o.y, info);
            const color = o.color || "#e2e8f0";
            const rel = classifyObjRelation(color);
            const cls = classifyLiveUnit(o, ll);
            const hdg = o.type === "aircraft" ? (Math.atan2(o.dx || 0, -(o.dy || -1)) * 180 / Math.PI + 360) % 360 : 0;
            count++;

            const nav = playerLatLng ? bearingAndClockText(playerLatLng, ll, playerHeading) : null;
            const sideLabel = rel === "enemy" ? tr("tac.side.enemy") : rel === "friendly" ? tr("tac.side.ally") : tr("tac.side.unit");
            const distTxt = nav ? ` · ${(nav.distM / 1000).toFixed(1)} km (${String(nav.bearing).padStart(3, "0")}°)` : "";
            const tipHtml = `<b>[${escapeHtml(sideLabel)}] ${escapeHtml(cls.label)}</b>${escapeHtml(distTxt)}`;

            const maxSnapPx = o.type === "aircraft" ? IMG_SIZE * 0.045 : IMG_SIZE * 0.015;
            let bestExisting = null, bestDist = maxSnapPx;

            liveUnitPool.forEach(u => {
                if (matchedPoolIds.has(u.id) || u.code !== cls.code || u.rel !== rel) return;
                const d = Math.hypot(u.targetLat - ll.lat, u.targetLng - ll.lng);
                if (d < bestDist) { bestDist = d; bestExisting = u; }
            });

            if (bestExisting) {
                matchedPoolIds.add(bestExisting.id);
                bestExisting.targetLat = ll.lat; bestExisting.targetLng = ll.lng;
                bestExisting.targetHdg = hdg; bestExisting.lastSeen = now;
                if (bestExisting.marker.getTooltip()) bestExisting.marker.setTooltipContent(tipHtml);
            } else {
                const isEnemyThreat = rel === "enemy" && cls.threat;
                const marker = L.marker(ll, {
                    icon: L.divIcon({
                        className: "wt-unit-marker",
                        html: `<div class="wt-unit-badge${isEnemyThreat ? " is-threat" : ""}" style="border-color:${escapeHtml(color)}">${unitSvgByKind(cls.kind, color, hdg)}</div><div class="wt-unit-tag" style="color:${escapeHtml(color)}">${escapeHtml(cls.code)}</div>`,
                        iconSize: [24, 30], iconAnchor: [12, 12]
                    }),
                    zIndexOffset: o.type === "aircraft" ? 1650 : (isEnemyThreat ? 1550 : 1400)
                }).addTo(liveUnitsLayer);
                marker.bindTooltip(tipHtml, { direction: "top", offset: [0, -8] });

                const id = nextLiveUnitId++;
                matchedPoolIds.add(id);
                liveUnitPool.set(id, {
                    id, marker, code: cls.code, kind: cls.kind, color, rel,
                    currLat: ll.lat, currLng: ll.lng, targetLat: ll.lat, targetLng: ll.lng,
                    currHdg: hdg, targetHdg: hdg, lastSeen: now
                });
            }

            if (rel === "enemy" && nav && nav.distM <= 25000) {
                const [wx, wz] = mapLatLngToWorld(ll);
                const spotKey = `${cls.code}:${Math.round(wx / 1000)}:${Math.round(wz / 1000)}`;
                if (!seenLiveSpotted.has(spotKey)) {
                    seenLiveSpotted.set(spotKey, now);
                    showToast(
                        tr("tac.toast.spotTitle", { label: cls.label }),
                        tr("tac.toast.spotSub", { km: (nav.distM / 1000).toFixed(1), brg: String(nav.bearing).padStart(3, "0"), dir: nav.dir }),
                        cls.threat ? "danger" : "warn",
                        4200
                    );
                }
            }
        });

        liveUnitPool.forEach((u, id) => {
            if (!matchedPoolIds.has(id) && now - u.lastSeen > 1200) {
                liveUnitsLayer.removeLayer(u.marker);
                liveUnitPool.delete(id);
            }
        });
        return count;
    }

    function getCoverAtLatLng(ll) {
        if (!threatGridCache.cover) return 0;
        const cp = threatGridCache.cellPixels;
        const c = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(ll.lng / cp)));
        const r = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(ll.lat / cp)));
        return threatGridCache.cover[r * GRID_SIZE + c] || 0;
    }

    function updateDirectorBar() {
        if (!liveState.connected || !targetLatLng || !currentRouteLatLngs.length) {
            elDirector.hidden = true;
            return;
        }
        elDirector.hidden = false;

        let lookahead = targetLatLng;
        for (let i = 1; i < currentRouteLatLngs.length; i++) {
            const d = pointToSegmentDistMeters(liveState.latlng, currentRouteLatLngs[i], currentRouteLatLngs[i]);
            if (d >= 2600) { lookahead = currentRouteLatLngs[i]; break; }
        }
        const nav = bearingAndClockText(liveState.latlng, lookahead, liveState.heading);
        const hdgTxt = String(nav.bearing).padStart(3, "0");
        let turnTxt = tr("tac.dir.onCrs", { hdg: hdgTxt });
        if (nav.rel > 10) turnTxt = tr("tac.dir.right", { deg: Math.round(nav.rel), hdg: hdgTxt });
        else if (nav.rel < -10) turnTxt = tr("tac.dir.left", { deg: Math.round(-nav.rel), hdg: hdgTxt });

        const cover = getCoverAtLatLng(liveState.latlng);
        const plannedAlt = Math.max(15, Number(inpAlt.value) || 100);
        const groundM = terrainReadoutReady
            ? Math.max(terrainHeightAtMapPoint(liveState.latlng.lng, liveState.latlng.lat) ?? threatGridCache.waterLevel, threatGridCache.waterLevel)
            : threatGridCache.waterLevel;
        const estAgl = Math.max(0, Math.round(liveState.altM - groundM));
        const tooHigh = cover >= 1 && estAgl > plannedAlt + 90;
        const dropTxt = tooHigh ? tr("tac.dir.dropAlt") : "";

        const zoneBadge = cover === 2
            ? `<span style="color:#fc8181">${escapeHtml(tr("tac.dir.zoneSam") + dropTxt)}</span>`
            : cover === 1
                ? `<span style="color:#f6e05e">${escapeHtml(tr("tac.dir.zoneRadar") + dropTxt)}</span>`
                : `<span style="color:#68d391">${escapeHtml(tr("tac.dir.zoneSafe"))}</span>`;

        elDirector.innerHTML = `<span>${escapeHtml(turnTxt)}</span><span>${zoneBadge} · AGL ~${estAgl}m</span>`;
    }

    function maybeAutoReroute() {
        if (!liveEnabled || !autoRerouteEnabled || !liveState.connected || !targetLatLng || isComputingRoute) return;

        const [px, pz] = mapLatLngToWorld(liveState.latlng);
        const [tx, tz] = mapLatLngToWorld(targetLatLng);
        if (Math.hypot(tx - px, tz - pz) < 1200) {
            if (!arrivedNotified) {
                arrivedNotified = true;
                showToast(tr("tac.toast.arrivedTitle"), tr("tac.toast.arrivedSub"), "kill", 4500);
            }
            return;
        }
        arrivedNotified = false;

        const now = Date.now();
        if (now - rerouteState.lastTime < 900) return;

        const dSig = [...destroyedSites].sort().join("|");
        const hdgChanged = rerouteState.lastHeading === null || Math.abs(angleDiffDeg(liveState.heading, rerouteState.lastHeading)) >= 12;
        const movedMeters = rerouteState.lastOrigin ? Math.hypot(px - rerouteState.lastOrigin[0], pz - rerouteState.lastOrigin[1]) : Infinity;
        const offCourseMeters = pointToPolylineDistMeters(liveState.latlng, currentRouteLatLngs);
        const samChanged = dSig !== rerouteState.lastDestroyedSig;

        if (samChanged || offCourseMeters >= 450 || (hdgChanged && movedMeters >= 180) || movedMeters >= 1000) {
            const reason = samChanged
                ? tr("tac.reason.samChanged")
                : offCourseMeters >= 450
                    ? tr("tac.reason.offCourse", { km: (offCourseMeters / 1000).toFixed(1) })
                    : hdgChanged ? tr("tac.reason.turn") : "";
            computeAndDrawRoute({ isAuto: true, reason });
        }
    }

    function maybeAutoWsoCallout(reason = "") {
        if (!wsoAutoEnabled || wsoState.busy || !lastRouteSummary || !liveState.connected) return;
        const now = Date.now();
        if (now - wsoState.lastCallTime < 25000) return;

        const cover = getCoverAtLatLng(liveState.latlng);
        const hdgShift = wsoState.lastHeading === null ? 99 : Math.abs(angleDiffDeg(liveState.heading, wsoState.lastHeading));
        const [px, pz] = mapLatLngToWorld(liveState.latlng);
        const moved = wsoState.lastOrigin ? Math.hypot(px - wsoState.lastOrigin[0], pz - wsoState.lastOrigin[1]) : 9999;

        if ((cover === 2 && wsoState.lastCover < 2) || hdgShift >= 35 || moved >= 2500 || /sam|зрк|防空/i.test(reason)) {
            wsoState.lastCallTime = now;
            wsoState.lastHeading = liveState.heading;
            wsoState.lastCover = cover;
            wsoState.lastOrigin = [px, pz];
            requestWsoBriefing(true);
        }
    }

    async function pollWarThunder() {
        if (!liveEnabled || isPolling) return;
        isPolling = true;
        try {
            const res = await nativeFetch(`/wt-api/live?lastEvt=${hudCursor.lastEvt}&lastDmg=${hudCursor.lastDmg}`, { cache: "no-store" });
            const live = await res.json();

            if (!live || !live.connected) {
                clearLiveUnitsPool(); resetMatchSession(); setLiveDisconnected("tac.status.waitWt"); return;
            }
            if (!live.inMatch || !Array.isArray(live.mapObj)) {
                clearLiveUnitsPool(); resetMatchSession(); setLiveDisconnected("tac.status.hangar"); return;
            }

            const objs = live.mapObj;
            const info = live.mapInfo || null;
            const state = live.state || null;

            const player = objs.find(o => o.icon === "Player" || (o.type === "aircraft" && o.color === "#faC81E"));
            if (!player || !Number.isFinite(player.x) || !Number.isFinite(player.y)) {
                clearLiveUnitsPool(); playerAnim.active = false;
                processHudKillFeed(live.hudmsg, null);
                setLiveDisconnected("tac.status.waitSpawn"); return;
            }

            const latlng = wtNormToLatLng(player.x, player.y, info);
            autoDetectAndSyncTeam(objs, info, latlng);
            processHudKillFeed(live.hudmsg, latlng);

            const heading = (Math.atan2(player.dx || 0, -(player.dy || -1)) * 180 / Math.PI + 360) % 360;
            const altM = Number(state?.["H, m"]) || liveState.altM;
            const iasKmh = Number(state?.["IAS, km/h"]) || 0;
            const tasKmh = Number(state?.["TAS, km/h"]) || 900;

            const unitCount = renderLiveOtherUnits(objs, info, player, latlng, heading);
            const teamTag = autoTeamState.myTeam === 1 ? tr("team.redfor") : autoTeamState.myTeam === 2 ? tr("team.blufor") : "LIVE";

            liveState = { connected: true, latlng, heading, altM, tasKmh };
            elBadge.textContent = `${teamTag} · ${Math.round(altM)}m · ${Math.round(iasKmh)} km/h · ${unitCount} ${tr("tac.unitCount")}`;
            elBadge.classList.add("is-live");

            const jumpedFar = playerAnim.active && Math.hypot(latlng.lat - playerAnim.currLat, latlng.lng - playerAnim.currLng) > IMG_SIZE * 0.12;
            if (!playerMarker) {
                playerMarker = L.marker(latlng, { icon: makePlaneIcon(heading), zIndexOffset: 2000, interactive: false }).addTo(liveLayer);
                playerAnim.currLat = latlng.lat; playerAnim.currLng = latlng.lng; playerAnim.currHdg = heading;
            } else if (!playerAnim.active || jumpedFar) {
                playerAnim.currLat = latlng.lat; playerAnim.currLng = latlng.lng; playerAnim.currHdg = heading;
                playerMarker.setLatLng(latlng);
            }
            playerAnim.targetLat = latlng.lat; playerAnim.targetLng = latlng.lng; playerAnim.targetHdg = heading;
            playerAnim.active = true;

            updateDirectorBar();
            maybeAutoReroute();
        } catch (err) {
            setLiveDisconnected("tac.status.proxyErr");
        } finally {
            isPolling = false;
        }
    }

    function setLiveDisconnected(msgKey) {
        liveState.connected = false;
        playerAnim.active = false;
        lastDisconnectKey = msgKey;
        elBadge.textContent = tr(msgKey);
        elBadge.classList.remove("is-live");
        elDirector.hidden = true;
    }

    btnLive.addEventListener("click", () => {
        liveEnabled = !liveEnabled;
        btnLive.textContent = tr(liveEnabled ? "tac.liveOn" : "tac.liveOff");
        btnLive.classList.toggle("is-live-on", liveEnabled);
        if (liveEnabled) {
            startSmoothLoop(); pollWarThunder();
            liveTimer = setInterval(pollWarThunder, POLL_MS);
        } else {
            clearInterval(liveTimer); stopSmoothLoop();
            liveLayer.clearLayers(); clearLiveUnitsPool();
            playerMarker = null; resetMatchSession(); setLiveDisconnected("tac.offline");
        }
    });

    btnFollow.addEventListener("click", () => {
        followPlane = !followPlane;
        btnFollow.textContent = tr(followPlane ? "tac.followOn" : "tac.followOff");
        btnFollow.classList.toggle("is-active", followPlane);
    });

    btnAutoReroute.addEventListener("click", () => {
        autoRerouteEnabled = !autoRerouteEnabled;
        btnAutoReroute.textContent = tr(autoRerouteEnabled ? "tac.autoRouteOn" : "tac.autoRouteOff");
        btnAutoReroute.classList.toggle("is-auto-on", autoRerouteEnabled);
        if (autoRerouteEnabled && liveState.connected && targetLatLng) {
            startLatLng = null;
            computeAndDrawRoute({ isAuto: true, reason: tr("tac.reason.autoOn") });
        }
    });

    btnRings.addEventListener("click", () => {
        ringsEnabled = !ringsEnabled;
        btnRings.textContent = tr(ringsEnabled ? "tac.ringsOn" : "tac.ringsOff");
        btnRings.classList.toggle("is-auto-on", ringsEnabled);
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
    });

    btnWsoAuto.addEventListener("click", () => {
        wsoAutoEnabled = !wsoAutoEnabled;
        btnWsoAuto.textContent = tr(wsoAutoEnabled ? "tac.wsoAutoOn" : "tac.wsoAutoOff");
        btnWsoAuto.classList.toggle("is-ai", wsoAutoEnabled);
        if (wsoAutoEnabled) showToast(tr("tac.toast.wsoAutoTitle"), tr("tac.toast.wsoAutoSub"), "info", 4200);
    });

    // ---- 4. Mode Pilih Titik & SEAD Tracker + Respawn Badge ---------------
    function updateSeadButton() {
        btnSeadMark.textContent = tr("tac.samBtn", { n: destroyedSites.size });
        btnSeadMark.classList.toggle("is-sead-active", pickMode === "sead");
    }

    function renderDestroyedMarkers() {
        destroyedLayer.clearLayers();
        const now = Date.now();
        globalSiteData.forEach(site => {
            if (!site.world_pos) return;
            const ll = worldToLatLng(site.world_pos[0], site.world_pos[2]);

            if (destroyedSites.has(site.name)) {
                const rt = respawnTimers.get(site.name);
                const remText = rt ? `✕ ${formatCountdown((rt.expiresAt - now) / 1000)}` : "✕";
                L.marker(ll, {
                    icon: L.divIcon({
                        className: "",
                        html: `<div class="sam-dead-pin" data-respawn-site="${escapeHtml(site.name)}" title="${escapeHtml(siteDisplayName(site))}">${escapeHtml(remText)}</div>`,
                        iconSize: [44, 20], iconAnchor: [22, 10]
                    }),
                    zIndexOffset: 1500, interactive: false
                }).addTo(destroyedLayer);
                return;
            }

            const entry = battalionState.sites.get(site.name);
            if (entry && entry.remainingUnits < entry.totalUnits && entry.remainingUnits > 0) {
                L.marker(ll, {
                    icon: L.divIcon({
                        className: "",
                        html: `<div class="site-dmg-pin">${entry.remainingUnits}/${entry.totalUnits}</div>`,
                        iconSize: [30, 16], iconAnchor: [15, -8]
                    }),
                    zIndexOffset: 1450, interactive: false
                }).addTo(destroyedLayer);
            }
        });
        updateSeadButton();
        renderBattalionBar();
    }

    function toggleNearestSamDestroyed(clickLatLng) {
        const enemyTeam = Number(selEnemy.value) === 2 ? 2 : 1;
        const [cx, cz] = mapLatLngToWorld(clickLatLng);
        let nearest = null, minDist = Infinity;

        globalSiteData.forEach(site => {
            if (site.team !== enemyTeam || !site.world_pos) return;
            const cat = operationalCategory(site);
            if (!["shortSams", "longSams", "ewRadars", "fleet"].includes(cat)) return;
            const d = Math.hypot(site.world_pos[0] - cx, site.world_pos[2] - cz);
            if (d < minDist) { minDist = d; nearest = site; }
        });

        if (!nearest || minDist > 6000) {
            elStatus.innerHTML = tr("tac.status.samTooFar");
            return;
        }

        const entry = battalionState.sites.get(nearest.name);
        const sName = escapeHtml(siteDisplayName(nearest));
        if (destroyedSites.has(nearest.name)) {
            destroyedSites.delete(nearest.name);
            respawnTimers.delete(nearest.name);
            if (entry) entry.remainingUnits = entry.totalUnits;
            elStatus.innerHTML = tr("tac.status.samOn", { name: sName });
        } else {
            destroyedSites.add(nearest.name);
            armRespawnTimer(nearest);
            if (entry) entry.remainingUnits = 0;
            elStatus.innerHTML = tr("tac.status.samOff", { name: sName });
        }
        threatGridCache.key = null;
        renderDestroyedMarkers();
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);

        if ((startLatLng || liveState.connected) && targetLatLng) {
            computeAndDrawRoute({ isAuto: true, reason: tr("tac.reason.samChanged") });
        }
    }

    function setPickMode(mode) {
        pickMode = pickMode === mode ? null : mode;
        btnStart.classList.toggle("is-active", pickMode === "start");
        btnTarget.classList.toggle("is-active", pickMode === "target");
        updateSeadButton();
        map.getContainer().style.cursor = pickMode ? "crosshair" : "";
        if (pickMode === "start") elStatus.innerHTML = tr("tac.status.pickStart");
        else if (pickMode === "target") elStatus.innerHTML = tr(liveState.connected ? "tac.status.pickTargetLive" : "tac.status.pickTargetOffline");
        else if (pickMode === "sead") elStatus.innerHTML = tr("tac.status.pickSead");
    }

    btnStart.addEventListener("click", () => setPickMode("start"));
    btnTarget.addEventListener("click", () => setPickMode("target"));
    btnSeadMark.addEventListener("click", () => setPickMode("sead"));

    function renderPins(showStartPin = true) {
        routeLayer.clearLayers();
        routeLineBg = null; routeLineFg = null;
        if (showStartPin && startLatLng) {
            L.marker(startLatLng, { icon: L.divIcon({ className: "", html: `<span class="route-pin" style="background:#38a169;color:#fff">S</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }), interactive: false }).addTo(routeLayer);
        }
        if (targetLatLng) {
            L.marker(targetLatLng, { icon: L.divIcon({ className: "", html: `<span class="route-pin" style="background:#e53e3e;color:#fff">T</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }), interactive: false }).addTo(routeLayer);
        }
    }

    map.on("click", event => {
        if (!pickMode) return;
        if (pickMode === "sead") { toggleNearestSamDestroyed(event.latlng); return; }
        if (pickMode === "start") {
            startLatLng = event.latlng; setPickMode(null); renderPins(true);
            elStatus.innerHTML = targetLatLng ? tr("tac.status.startReady") : tr("tac.status.startNext");
        } else if (pickMode === "target") {
            targetLatLng = event.latlng; arrivedNotified = false;
            if (liveState.connected && autoRerouteEnabled) startLatLng = null;
            setPickMode(null); renderPins(!liveState.connected);
            if (startLatLng || liveState.connected) computeAndDrawRoute({ isAuto: false, reason: tr("tac.reason.newTarget") });
            else elStatus.innerHTML = tr("tac.status.targetNext");
        }
    });

    // ---- 5. Mesin Pathfinding A* (Cached Grid + Heading Turn Penalty) -------
    const AA_ROLES = new Set(["spaa", "launcher"]);

    function getActiveEmitters(team, era) {
        const merged = new Map();
        const cellPixels = IMG_SIZE / GRID_SIZE;
        globalSiteData.forEach(site => {
            if (site.team !== team || destroyedSites.has(site.name)) return;
            const ship = site.source_group === "ships";
            (site.units_by_era?.[era] || []).forEach(unit => {
                const specs = globalUnitSpecs[String(unit.name || "").toLowerCase()];
                const radarOff = /radar_off/.test(String(unit.template || ""));
                const threatSearch = Number(unit.threat_range);
                const detection = radarOff ? 0 : Number(threatSearch > 0 ? threatSearch : specs?.sensors?.detection?.nominal || Math.max(...(specs?.sensors?.detection?.scope_ranges || []), 0)) || 0;
                const tracking = radarOff ? 0 : Number(specs?.sensors?.tracking?.nominal || 0);
                const role = String(unit.role || "").toLowerCase();
                const engagement = ship || AA_ROLES.has(role) ? displayEngagementRange(unit, specs) || 0 : 0;
                const radar = Math.max(detection, tracking);
                if (!(radar > 0) && !(engagement > 0)) return;
                const position = unit.world_pos || site.world_pos;
                if (!position) return;
                const [lat, lng] = worldToLatLng(position[0], position[2]);
                const x = lng / cellPixels, y = lat / cellPixels;
                const key = `${Math.floor(x)},${Math.floor(y)},${ship ? "s" : "g"}`;
                const entry = merged.get(key) || { x, y, ship, radar: 0, engagement: 0, groundH: 0 };
                entry.radar = Math.max(entry.radar, radar);
                entry.engagement = Math.max(entry.engagement, engagement);
                merged.set(key, entry);
            });
        });
        return [...merged.values()];
    }

    function getThreatCostGrid(enemyTeam, flightAltAgl, mode) {
        const def = activeMapDefinition();
        const era = selectedPresetId();
        const altBucket = Math.max(50, Math.round(flightAltAgl / 50) * 50);
        const destroyedSig = [...destroyedSites].sort().join("|");
        const cacheKey = `${def.label}|${era}|${enemyTeam}|${mode}|${altBucket}|${destroyedSig}`;

        if (threatGridCache.key === cacheKey && threatGridCache.cost) return threatGridCache;

        const cellPixels = IMG_SIZE / GRID_SIZE;
        const cellMeters = (def.mapCoord1[0] - def.mapCoord0[0]) / GRID_SIZE;
        const waterLevel = Number(def.waterLevel) || 0;

        const ground = new Float32Array(GRID_SIZE * GRID_SIZE);
        for (let r = 0; r < GRID_SIZE; r++) {
            for (let c = 0; c < GRID_SIZE; c++) {
                const h = terrainReadoutReady ? terrainHeightAtMapPoint((c + 0.5) * cellPixels, (r + 0.5) * cellPixels) : waterLevel;
                ground[r * GRID_SIZE + c] = Math.max(h ?? waterLevel, waterLevel);
            }
        }

        const cover = new Uint8Array(GRID_SIZE * GRID_SIZE);
        const emitters = getActiveEmitters(enemyTeam, era);

        emitters.forEach(em => {
            const ex = em.x, ey = em.y;
            const maxRange = Math.max(em.radar, em.engagement);
            if (!(maxRange > 0)) return;
            const oc = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(ex)));
            const or = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(ey)));
            em.groundH = ground[or * GRID_SIZE + oc];
            const antenna = em.groundH + (em.ship ? 20 : 10);

            const reachCells = Math.min(maxRange / cellMeters, GRID_SIZE * 1.45);
            const rayCount = Math.max(64, Math.ceil(Math.PI * 2 * reachCells * 1.4));
            const steps = Math.ceil(reachCells);

            const markCell = (idx, dist) => {
                if (cover[idx] === 2) return;
                const rise = (ground[idx] + altBucket) - antenna;
                const slantSq = dist * dist + rise * rise;
                if (em.engagement > 0 && slantSq <= em.engagement * em.engagement) cover[idx] = 2;
                else if (em.radar > 0 && slantSq <= em.radar * em.radar) cover[idx] = 1;
            };

            markCell(or * GRID_SIZE + oc, 0);
            for (let ray = 0; ray < rayCount; ray++) {
                const angle = (ray / rayCount) * Math.PI * 2;
                const dx = Math.cos(angle), dy = Math.sin(angle);
                let horizon = -Infinity;
                for (let s = 1; s <= steps; s++) {
                    const c = Math.floor(ex + dx * s), r = Math.floor(ey + dy * s);
                    if (c < 0 || c >= GRID_SIZE || r < 0 || r >= GRID_SIZE) break;
                    const idx = r * GRID_SIZE + c, dist = s * cellMeters, surf = ground[idx];
                    if ((surf + altBucket - antenna) / dist >= horizon - 1e-6) markCell(idx, dist);
                    horizon = Math.max(horizon, (surf - antenna) / dist);
                }
            }
        });

        const radarPenalty = mode === "stealth" ? 10 : 3;
        const samPenalty = mode === "stealth" ? 90 : 28;
        const cost = new Float32Array(GRID_SIZE * GRID_SIZE);
        for (let i = 0; i < cost.length; i++) {
            cost[i] = (cover[i] === 2 ? samPenalty : cover[i] === 1 ? radarPenalty : 1) + Math.max(0, ground[i]) * 0.00025;
        }

        threatGridCache.key = cacheKey; threatGridCache.cost = cost; threatGridCache.cover = cover;
        threatGridCache.emitters = emitters; threatGridCache.cellPixels = cellPixels;
        threatGridCache.cellMeters = cellMeters; threatGridCache.waterLevel = waterLevel;
        return threatGridCache;
    }

    function runAStar(startCol, startRow, goalCol, goalRow, costGrid, initHeadingDeg = null) {
        const total = GRID_SIZE * GRID_SIZE;
        const startIdx = startRow * GRID_SIZE + startCol, goalIdx = goalRow * GRID_SIZE + goalCol;
        if (startIdx === goalIdx) return [startIdx];

        const useHeading = Number.isFinite(initHeadingDeg);
        const hRad = useHeading ? (initHeadingDeg * Math.PI / 180) : 0;
        const hx = Math.sin(hRad), hy = Math.cos(hRad);

        const gScore = new Float64Array(total); gScore.fill(Infinity); gScore[startIdx] = 0;
        const cameFrom = new Int32Array(total); cameFrom.fill(-1);
        const heap = makeMinHeap();
        heap.push(Math.hypot(goalCol - startCol, goalRow - startRow), startIdx);

        const dirs = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[1,-1,1.414],[-1,1,1.414],[-1,-1,1.414]];
        while (heap.size) {
            const item = heap.pop();
            if (!item) break;
            const current = item[1];
            if (current === goalIdx) break;

            const c = current % GRID_SIZE, r = Math.floor(current / GRID_SIZE), currG = gScore[current], prevIdx = cameFrom[current];
            let pdx = 0, pdy = 0;
            if (prevIdx !== -1) {
                const pc = prevIdx % GRID_SIZE, pr = Math.floor(prevIdx / GRID_SIZE);
                const plen = Math.hypot(c - pc, r - pr) || 1;
                pdx = (c - pc) / plen; pdy = (r - pr) / plen;
            }
            const distFromStart = Math.hypot(c - startCol, r - startRow);

            for (let d = 0; d < 8; d++) {
                const dc = dirs[d][0], dr = dirs[d][1], stepLen = dirs[d][2];
                const nc = c + dc, nr = r + dr;
                if (nc < 0 || nc >= GRID_SIZE || nr < 0 || nr >= GRID_SIZE) continue;

                const ux = dc / stepLen, uy = dr / stepLen;
                let turnPenalty = 0;
                if (useHeading && current === startIdx) {
                    turnPenalty = Math.pow(1 - Math.max(-1, Math.min(1, ux * hx + uy * hy)), 1.4) * 16;
                } else if (prevIdx !== -1) {
                    const pDot = Math.max(-1, Math.min(1, ux * pdx + uy * pdy));
                    const arcBoost = useHeading && distFromStart <= 6 ? (1 - distFromStart / 7) * 2.4 : 0;
                    turnPenalty = (1 - pDot) * (0.9 + arcBoost);
                }

                const nextIdx = nr * GRID_SIZE + nc;
                const tentativeG = currG + stepLen * costGrid[nextIdx] + turnPenalty;
                if (tentativeG < gScore[nextIdx]) {
                    gScore[nextIdx] = tentativeG; cameFrom[nextIdx] = current;
                    heap.push(tentativeG + Math.hypot(goalCol - nc, goalRow - nr), nextIdx);
                }
            }
        }

        if (cameFrom[goalIdx] === -1) return null;
        const path = [];
        for (let cur = goalIdx; cur !== -1; cur = cameFrom[cur]) { path.push(cur); if (cur === startIdx) break; }
        path.reverse();
        return path;
    }

    function collectTacticalContext(latlngs, targetLL, enemyTeam) {
        const era = selectedPresetId();
        const routeWorld = latlngs.map(ll => mapLatLngToWorld(ll));
        const [tx, tz] = mapLatLngToWorld(targetLL);

        let nearestTarget = null, nearestTargetDist = Infinity;
        const threats = [], destroyedList = [];

        globalSiteData.forEach(site => {
            if (site.team !== enemyTeam || !site.world_pos) return;
            if (destroyedSites.has(site.name)) { destroyedList.push(siteDisplayName(site)); return; }
            const [sx, , sz] = site.world_pos, cat = operationalCategory(site);
            const uniqueUnits = [...new Set((site.units_by_era?.[era] || []).map(u => displayName(u.name, { short: true })))].slice(0, 4);
            const distToTarget = Math.hypot(sx - tx, sz - tz);
            if (distToTarget < nearestTargetDist) {
                nearestTargetDist = distToTarget;
                nearestTarget = { site: siteDisplayName(site), category: cat, distKm: Number((distToTarget / 1000).toFixed(1)), units: uniqueUnits };
            }
            if (["shortSams", "longSams", "ewRadars", "airfields", "fleet"].includes(cat)) {
                let minRouteDist = Infinity;
                for (let i = 0; i < routeWorld.length; i++) {
                    const d = Math.hypot(sx - routeWorld[i][0], sz - routeWorld[i][1]);
                    if (d < minRouteDist) minRouteDist = d;
                }
                if (minRouteDist <= 18000) threats.push({ site: siteDisplayName(site), minDistFromRouteKm: Number((minRouteDist / 1000).toFixed(1)), units: uniqueUnits });
            }
        });
        threats.sort((a, b) => a.minDistFromRouteKm - b.minDistFromRouteKm);
        return { nearestTarget: nearestTargetDist <= 5000 ? nearestTarget : tr("tac.customTarget"), activeThreatsNearRoute: threats.slice(0, 6), destroyedSamSites: destroyedList };
    }

    function computeAndDrawRoute(opts = {}) {
        const isAuto = Boolean(opts.isAuto), reason = opts.reason || "";
        const usingLiveOrigin = liveState.connected && (autoRerouteEnabled || !startLatLng);
        const origin = usingLiveOrigin ? (playerAnim.active ? L.latLng(playerAnim.currLat, playerAnim.currLng) : liveState.latlng) : startLatLng;

        if (!origin || !targetLatLng) { if (!isAuto) elStatus.innerHTML = tr("tac.status.needTarget"); return; }
        if (!globalSiteData.length) { if (!isAuto) elStatus.innerHTML = tr("tac.status.loadingMap"); return; }
        if (isComputingRoute) return;

        const enemyTeam = Number(selEnemy.value) === 2 ? 2 : 1;
        const mode = selMode.value, altAgl = Math.max(15, Number(inpAlt.value) || 100);
        const initHeading = usingLiveOrigin ? liveState.heading : null;

        isComputingRoute = true;
        if (!isAuto) { elStatus.innerHTML = tr("tac.status.calcBusy"); btnAi.disabled = true; }

        const execute = () => {
            try {
                const { cost, cover, cellPixels } = getThreatCostGrid(enemyTeam, altAgl, mode);
                const clamp = v => Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(v / cellPixels)));
                const pathIdx = runAStar(clamp(origin.lng), clamp(origin.lat), clamp(targetLatLng.lng), clamp(targetLatLng.lat), cost, initHeading);
                if (!pathIdx || !pathIdx.length) { if (!isAuto) elStatus.innerHTML = tr("tac.status.calcFail"); return; }

                let safeCount = 0, radarCount = 0, samCount = 0;
                const rawLatLngs = [origin];
                for (let i = 1; i < pathIdx.length - 1; i++) {
                    const idx = pathIdx[i];
                    if (cover[idx] === 2) samCount++; else if (cover[idx] === 1) radarCount++; else safeCount++;
                    if (i % 2 === 0) rawLatLngs.push(L.latLng((Math.floor(idx / GRID_SIZE) + 0.5) * cellPixels, ((idx % GRID_SIZE) + 0.5) * cellPixels));
                }
                rawLatLngs.push(targetLatLng);

                const latlngs = smoothPolyline(rawLatLngs);
                currentRouteLatLngs = latlngs; routeUsingLiveOrigin = usingLiveOrigin;

                let distMeters = 0;
                for (let i = 1; i < latlngs.length; i++) {
                    const [x1, z1] = mapLatLngToWorld(latlngs[i - 1]), [x2, z2] = mapLatLngToWorld(latlngs[i]);
                    distMeters += Math.hypot(x2 - x1, z2 - z1);
                }

                const totalSteps = Math.max(1, safeCount + radarCount + samCount);
                const safePct = Math.round((safeCount / totalSteps) * 100), samPct = Math.round((samCount / totalSteps) * 100);
                const etaSec = Math.round(distMeters / ((liveState.connected ? Math.max(300, liveState.tasKmh) : 900) / 3.6));
                const etaText = `${Math.floor(etaSec / 60)}m ${etaSec % 60}s`;

                renderPins(!usingLiveOrigin);
                routeLineBg = L.polyline(latlngs, { color: "#0f111a", weight: 7, opacity: 0.72, interactive: false }).addTo(routeLayer);
                routeLineFg = L.polyline(latlngs, { color: usingLiveOrigin ? "#4fd1c5" : "#00f5d4", weight: 3.5, opacity: 0.98, dashArray: "10, 6", interactive: false }).addTo(routeLayer);

                const reasonTag = reason ? ` · <i>${escapeHtml(reason)}</i>` : "";
                elStatus.innerHTML = tr("tac.status.routeStats", { dist: formatDistance(distMeters), eta: etaText, reason: reasonTag, safe: safePct, sam: samPct });

                const tactical = collectTacticalContext(latlngs, targetLatLng, enemyTeam);
                const navToTarget = usingLiveOrigin ? bearingAndClockText(origin, targetLatLng, liveState.heading) : null;
                lastRouteSummary = {
                    lang: detectCurrentLang(),
                    map: activeMapDefinition().label,
                    scenario: presetDisplayName(selectedPresetId()),
                    enemy: enemyTeam === 1 ? "REDFOR" : "BLUFOR",
                    routeMode: mode,
                    weapon: selWeapon.value,
                    plannedAltAGL_m: altAgl,
                    distanceKm: Number((distMeters / 1000).toFixed(1)),
                    eta: etaText,
                    terrainMaskedPct: safePct,
                    samZonePct: samPct,
                    targetBearingFromNose: navToTarget ? `${navToTarget.bearing}° (${navToTarget.dir})` : null,
                    ...tactical
                };
                btnAi.disabled = false;

                rerouteState.lastTime = Date.now();
                rerouteState.lastHeading = usingLiveOrigin ? liveState.heading : null;
                rerouteState.lastOrigin = mapLatLngToWorld(origin);
                rerouteState.lastDestroyedSig = [...destroyedSites].sort().join("|");

                updateDirectorBar();
                renderThreatAndWeaponRings(usingLiveOrigin ? origin : (liveState.connected ? liveState.latlng : null));
                if (isAuto) maybeAutoWsoCallout(reason);
            } finally { isComputingRoute = false; }
        };
        if (isAuto) execute(); else setTimeout(execute, 15);
    }

    // ---- 6. Gemini WSO AI (Multi-Language) ----------------------------------
    function formatAiText(raw) {
        return escapeHtml(raw).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
    }

    async function requestWsoBriefing(isAuto = false) {
        if (!lastRouteSummary || wsoState.busy) return;
        wsoState.busy = true; btnAi.disabled = true;
        btnAi.textContent = tr(isAuto ? "tac.wsoAutoBusy" : "tac.wsoBusy");
        elAiBox.hidden = false;
        if (!isAuto) elAiBox.innerHTML = `<i>${escapeHtml(tr("tac.wso.connecting"))}</i>`;
        try {
            const payload = { ...lastRouteSummary, lang: detectCurrentLang() };
            const resp = await nativeFetch("/ai-wso", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
            const data = await resp.json();
            if (!resp.ok || data.error) elAiBox.innerHTML = `<span style="color:#fc8181"><b>Error:</b> ${escapeHtml(data.error || "AI Error")}</span>`;
            else {
                const header = isAuto ? `<div style="color:#4fd1c5;font-size:10px;font-weight:800;margin-bottom:3px">${escapeHtml(tr("tac.wso.autoHdr"))}</div>` : "";
                elAiBox.innerHTML = header + formatAiText(data.briefing || tr("tac.wso.noResp"));
                if (isAuto) showToast(tr("tac.toast.wsoUpdTitle"), tr("tac.toast.wsoUpdSub"), "info", 3800);
            }
        } catch (err) {
            elAiBox.innerHTML = `<span style="color:#fc8181"><b>Error:</b> ${escapeHtml(tr("tac.wso.connErr"))}</span>`;
        } finally { wsoState.busy = false; btnAi.disabled = false; btnAi.textContent = tr("tac.wsoBrief"); }
    }

    btnAi.addEventListener("click", () => requestWsoBriefing(false));
    btnCalc.addEventListener("click", () => computeAndDrawRoute({ isAuto: false, reason: tr("tac.reason.manual") }));
    btnClear.addEventListener("click", () => {
        startLatLng = null; targetLatLng = null; currentRouteLatLngs = [];
        routeLineBg = null; routeLineFg = null; routeUsingLiveOrigin = false;
        lastRouteSummary = null; arrivedNotified = false;
        rerouteState.lastHeading = null; rerouteState.lastOrigin = null; threatGridCache.key = null;
        destroyedSites.clear(); respawnTimers.clear();
        initBattalionState(true);
        renderThreatAndWeaponRings(liveState.connected ? liveState.latlng : null);
        btnAi.disabled = true; elDirector.hidden = true; elAiBox.hidden = true; elAiBox.innerHTML = "";
        setPickMode(null); routeLayer.clearLayers();
        elStatus.innerHTML = tr("tac.status.cleared");
    });

    applyLanguageUI(true);
})();