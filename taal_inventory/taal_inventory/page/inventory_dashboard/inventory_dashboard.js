// ================================================================
//  Inventory Dashboard — Taal Inventory
//  v3 — cost-basis stock value, sales-only activity, current-month
//       scoping, Reorder Gap with medicine selector (ranked + per-item)
//  v4 — responsive layout (15 Dec 2026):
//       - the page sizes itself from its own width (CSS container
//         queries): 2 KPI tiles a row on a phone, 3 on a tablet, 6 on
//         a desktop; chart cards 1, 2 or 3 a row
//       - every grid track is minmax(0, 1fr); a chart can no longer
//         push its column wider than the screen (this made the page
//         scroll sideways at 1024 px)
//       - KPI labels wrap instead of being cut with "..."
//       - long item / patient / supplier names on the bar charts are
//         shortened to fit; the full name is in the tooltip
//       - the detail list opens on tap as well as on hover; it opens
//         upwards when there is no room below, and on a short screen
//         (phone in landscape) it uses the full height under the navbar
//       - chart colours follow the card, not the phone's dark mode
// ================================================================

frappe.pages["inventory-dashboard"].on_page_load = function (wrapper) {
    var page = frappe.ui.make_app_page({
        parent:        wrapper,
        title:         "Inventory Dashboard",
        single_column: true
    });
    page.taal_db = new TaalInventoryDashboard(page);
};

frappe.pages["inventory-dashboard"].on_page_show = function (wrapper) {
    if (wrapper.page && wrapper.page.taal_db) {
        wrapper.page.taal_db.refresh();
    }
};


class TaalInventoryDashboard {

    constructor(page) {
        this.page           = page;
        this._cjs           = {};    // Chart.js instances
        this._timer         = null;
        this._popup_cache   = {};    // keyed by popup key, cleared on refresh
        this._popup_timeout = null;  // delay before hiding popup
        this._reorder_items_loaded = false;
        this._setup();
    }

    // ── Setup ─────────────────────────────────────────────────────
    _setup() {
        this._inject_styles();

        this.page.add_inner_button("↺  Refresh", () => this.refresh());

        this.$last = $('<span style="font-size:11px;color:#94a3b8;margin-left:12px;"></span>');
        $(this.page.main).find(".page-actions").append(this.$last);

        $(this.page.body).html(this._skeleton());

        // ── Popup DOM element — appended once to body ────────────
        if (!$("#ti-popup").length) {
            $("body").append('<div id="ti-popup"></div>');
        }

        // ── Popup event delegation ────────────────────────────────
        $(this.page.body)
            .on("mouseenter", ".ti-kpi[data-popup]", (e) => {
                clearTimeout(this._popup_timeout);
                const key  = $(e.currentTarget).data("popup");
                const rect = e.currentTarget.getBoundingClientRect();
                this._show_popup(key, rect);
            })
            .on("mouseleave", ".ti-kpi[data-popup]", () => {
                this._popup_timeout = setTimeout(() => this._hide_popup(), 160);
            });

        // Keep popup alive when cursor moves onto it
        $(document)
            .on("mouseenter", "#ti-popup", () => clearTimeout(this._popup_timeout))
            .on("mouseleave", "#ti-popup", () => { this._hide_popup(); });

        // ── Touch screens have no hover ───────────────────────────
        // First tap opens the list (the browser sends the hover event
        // first, so the tap that follows it within half a second is
        // ignored). A later tap on the same tile closes it, and a tap
        // anywhere else closes it too.
        $(this.page.body).on("click", ".ti-kpi[data-popup]", (e) => {
            if (Date.now() - (this._popup_shown_at || 0) < 500) return;
            const key = $(e.currentTarget).data("popup");
            if (this._popup_open_key === key && $("#ti-popup").is(":visible")) {
                this._hide_popup();
                return;
            }
            clearTimeout(this._popup_timeout);
            this._show_popup(key, e.currentTarget.getBoundingClientRect());
        });
        $(document).on("click.ti_popup", (e) => {
            if (!$(e.target).closest(".ti-kpi[data-popup], #ti-popup").length) {
                this._hide_popup();
            }
        });
        // The list is fixed to the screen; close it when the page scrolls
        // so it never floats away from its tile.
        window.addEventListener("scroll", () => this._hide_popup(), { passive: true });

        // Re-fit the big numbers when the dashboard changes width
        if (window.ResizeObserver) {
            let queued = false;
            new ResizeObserver(() => {
                if (queued) return;
                queued = true;
                window.requestAnimationFrame(() => { queued = false; this._fit_numbers(); });
            }).observe($(this.page.body).get(0));
        }

        // ── Reorder Gap selector change handler (Point 6) ─────────
        $(this.page.body).on("change", "#ti-reorder-select", (e) => {
            const item = $(e.currentTarget).val();
            this._load_reorder_gap(item);
        });

        // Auto-refresh every 5 minutes
        this._timer = setInterval(() => this.refresh(), 300000);
    }

    // ── Data fetch ────────────────────────────────────────────────
    refresh() {
        this._popup_cache = {};   // clear stale drill-down data
        this._hide_popup();
        this._loading(true);

        frappe.call({
            method:  "taal_inventory.utils.dashboard.get_dashboard_data",
            freeze:  false,
            callback: (r) => {
                this._loading(false);
                if (r.message) {
                    this._render_kpis(r.message.kpis);
                    this._load_chartjs(() => {
                        this._render_charts(r.message.charts);
                    });
                    this.$last.text(
                        "Updated " + frappe.datetime.str_to_user(
                            frappe.datetime.now_datetime()
                        )
                    );
                }
            }
        });
    }

    // ── Page skeleton ─────────────────────────────────────────────
    _skeleton() {
        const sh = (lbl) =>
            `<div class="ti-sechd"><span class="ti-seclbl">${lbl}</span>`
            + `<div class="ti-secline"></div></div>`;

        const krow = (id) => `<div id="${id}" class="ti-kg"></div>`;

        const cg = (cls, ids) => {
            const cards = ids.map(id =>
                `<div class="ti-card" id="ti-card-${id}">`
                + `<div class="ti-ct" id="ti-t-${id}"></div>`
                + `<div id="ti-i-${id}"></div>`
                + `</div>`
            ).join("");
            return `<div class="${cls}">${cards}</div>`;
        };

        return `
        <div id="ti-wrap">
            ${sh("Core KPIs")}
            ${krow("ti-kr1")}
            ${sh("Stock Alerts")}
            ${krow("ti-kr2")}
            ${sh("This Month Activity")}
            ${krow("ti-kr3")}
            ${sh("Stock Movement")}
            ${cg("ti-g2", ["weekly_movement", "daily_dispensing"])}
            ${sh("Inventory Distribution")}
            ${cg("ti-g3", ["batch_status", "category_value", "writeoff_breakdown"])}
            ${sh("Top Items")}
            ${cg("ti-g3", ["top_fast_moving", "top_stock_value", "top_patients"])}
            ${sh("Financial & Supplier")}
            ${cg("ti-g3", ["monthly_profit", "supplier_purchase", "margin_category"])}
            ${sh("Expiry & Age")}
            ${cg("ti-g2", ["expiry_timeline", "batch_age"])}
            ${sh("Reorder Analysis")}
            ${cg("ti-g1", ["reorder_gap"])}
        </div>`;
    }

    // ── KPI Cards ─────────────────────────────────────────────────
    _render_kpis(d) {
        const rows = [
            {
                id: "ti-kr1",
                cards: [
                    { label: "Total Active Items",   value: d.total_active,   accent: "#2980b9", fmt: "int",      popup: null          },
                    { label: "Low Stock Items",       value: d.low_stock,      accent: "#e67e22", fmt: "int",      popup: "low_stock"   },
                    { label: "Critical Below Min",    value: d.critical,       accent: "#c0392b", fmt: "int",      popup: "critical"    },
                    { label: "Total Stock Value",     value: d.stock_value,    accent: "#1e8449", fmt: "currency", popup: null          },
                    { label: "Expiring in 30 Days",   value: d.exp_30,         accent: "#e74c3c", fmt: "int",      popup: "exp_30"      },
                    { label: "Active Batches",        value: d.active_batches, accent: "#2980b9", fmt: "int",      popup: null          },
                ]
            },
            {
                id: "ti-kr2",
                cards: [
                    { label: "Slow Moving Items",     value: d.slow_moving,    accent: "#7f8c8d", fmt: "int",      popup: "slow_moving" },
                    { label: "Expiring in 7 Days",    value: d.exp_7,          accent: "#c0392b", fmt: "int",      popup: "exp_7"       },
                    { label: "Overstock Items",        value: d.overstock,      accent: "#8e44ad", fmt: "int",      popup: "overstock"   },
                    { label: "Never Sold Items",       value: d.never_sold,     accent: "#7f8c8d", fmt: "int",      popup: "never_sold"  },
                    { label: "Write-offs This Month",  value: d.writeoffs,      accent: "#e74c3c", fmt: "int",      popup: null          },
                    { label: "Write-off Value",        value: d.writeoff_value, accent: "#c0392b", fmt: "currency", popup: null          },
                ]
            },
            {
                id: "ti-kr3",
                cards: [
                    { label: "This Month Stock In",   value: d.stock_in,        accent: "#1e8449", fmt: "float",    popup: null },
                    { label: "This Month Stock Out",  value: d.stock_out,       accent: "#e74c3c", fmt: "float",    popup: null },
                    { label: "Unique Patients",        value: d.unique_patients, accent: "#2980b9", fmt: "int",      popup: null },
                    { label: "Total Profit",           value: d.total_profit,    accent: "#1e8449", fmt: "currency", popup: null },
                    { label: "Avg Profit Margin",      value: d.avg_margin,      accent: "#16a085", fmt: "percent",  popup: null },
                    { label: "Purchase Spend",         value: d.purchase_spend,  accent: "#e67e22", fmt: "currency", popup: null },
                ]
            }
        ];

        const touch = window.matchMedia && window.matchMedia("(hover: none)").matches;
        const hint  = touch ? "tap for details" : "hover for details";

        rows.forEach((row, ri) => {
            const html = row.cards.map((c, ci) => {
                const delay     = (ri * 6 + ci) * 0.04;
                const popupAttr = c.popup ? ` data-popup="${c.popup}"` : "";
                const extraCls  = c.popup ? " ti-kpi-has-popup" : "";
                return `<div class="ti-kpi${extraCls}" style="--tc:${c.accent};`
                    + `animation-delay:${delay}s"${popupAttr}>`
                    + `<div class="ti-kl">${c.label}</div>`
                    + `<div class="ti-kv" data-target="${parseFloat(c.value) || 0}"`
                    + ` data-fmt="${c.fmt}">${this._fmt(c.value, c.fmt)}</div>`
                    + (c.popup ? `<div class="ti-kpi-hint">${hint}</div>` : "")
                    + `</div>`;
            }).join("");
            $(`#${row.id}`).html(html);
        });

        // Tiles hold their final text at this point: size them before
        // the count-up animation replaces the text with smaller numbers.
        this._fit_numbers();
        this._count_up();
    }

    // Big numbers stay on one line. If one is too long for its tile, step
    // its font size down until it fits, so a figure is never cut off.
    _fit_numbers() {
        document.querySelectorAll("#ti-wrap .ti-kv").forEach(el => {
            const now   = el.textContent;
            const final = this._fmt(el.dataset.target, el.dataset.fmt);
            el.textContent = final;               // measure with the final figure
            el.style.fontSize = "";
            let size = parseFloat(window.getComputedStyle(el).fontSize) || 22;
            while (size > 13 && el.scrollWidth > el.clientWidth + 1) {
                size -= 1;
                el.style.fontSize = size + "px";
            }
            el.textContent = now;
        });
    }

    // Colours for a chart, read from the card it sits on (not from the
    // phone's dark-mode setting: the cards are white either way).
    _surface(el) {
        let bg = "#ffffff";
        while (el && el !== document.documentElement) {
            const c = window.getComputedStyle(el).backgroundColor;
            if (c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)") { bg = c; break; }
            el = el.parentElement;
        }
        const m    = bg.match(/\d+(\.\d+)?/g) || [255, 255, 255];
        const lum  = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255;
        const dark = lum < 0.5;
        return {
            dark:   dark,
            border: bg,
            grid:   dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.06)",
            tick:   dark ? "#a8b0bd" : "#888780"
        };
    }

    // ── Number formatter ──────────────────────────────────────────
    _fmt(v, f) {
        const n = parseFloat(v) || 0;
        if (f === "currency") return "₹ " + Math.round(n).toLocaleString("en-IN");
        if (f === "percent")  return n.toFixed(1) + "%";
        return Math.round(n).toLocaleString("en-IN");
    }

    // ── Count-up animation ────────────────────────────────────────
    _count_up() {
        document.querySelectorAll(".ti-kv[data-target]").forEach(el => {
            const target = parseFloat(el.dataset.target) || 0;
            const fmt    = el.dataset.fmt;
            const steps  = 40;
            const dur    = 900;
            let   step   = 0;

            const fn = (v) => {
                if (fmt === "currency") return "₹ " + Math.round(v).toLocaleString("en-IN");
                if (fmt === "percent")  return v.toFixed(1) + "%";
                return Math.round(v).toLocaleString("en-IN");
            };

            const iv = setInterval(() => {
                step++;
                const ease = 1 - Math.pow(1 - step / steps, 3);
                el.textContent = fn(target * ease);
                if (step >= steps) {
                    el.textContent = fn(target);
                    clearInterval(iv);
                }
            }, dur / steps);
        });
    }

    // ── Chart.js CDN loader ───────────────────────────────────────
    _load_chartjs(cb) {
        if (window.Chart && typeof window.Chart.register === "function") {
            cb();
            return;
        }
        const s   = document.createElement("script");
        s.src     = "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js";
        s.onload  = cb;
        s.onerror = () => frappe.show_alert(
            { message: "Chart.js failed to load from CDN.", indicator: "red" }, 5
        );
        document.head.appendChild(s);
    }

    // ── Chart definitions ─────────────────────────────────────────
    _render_charts(charts) {
        const P = ["#2980b9","#8e44ad","#16a085","#e67e22","#c0392b",
                   "#1e8449","#d4ac0d","#7f8c8d","#e74c3c","#2ecc71"];

        const cfg = [
            { id: "weekly_movement",    title: "Weekly Stock In vs Out — This Month",   type: "bar",      colors: ["#1e8449","#e74c3c"], height: 240, hbar: false },
            { id: "daily_dispensing",   title: "Daily Dispensing — Last 30 Days",        type: "line",     colors: ["#2980b9"],           height: 240, hbar: false },
            { id: "batch_status",       title: "Batch Status Distribution",               type: "doughnut", colors: P,                     height: 240, hbar: false },
            { id: "category_value",     title: "Stock Value by Category",                type: "doughnut", colors: P,                     height: 240, hbar: false },
            { id: "writeoff_breakdown", title: "Write-off Breakdown — This Month",       type: "doughnut", colors: ["#c0392b","#e67e22","#7f8c8d","#e74c3c"], height: 240, hbar: false },
            { id: "top_fast_moving",    title: "Top 10 Fast Moving Items — This Month",  type: "bar",      colors: ["#2980b9"],           height: 400, hbar: true  },
            { id: "top_stock_value",    title: "Top 10 Items by Stock Value",            type: "bar",      colors: ["#8e44ad"],           height: 400, hbar: true  },
            { id: "top_patients",       title: "Top 10 Patients by Qty — Last 30 Days",  type: "bar",      colors: ["#16a085"],           height: 400, hbar: true  },
            { id: "monthly_profit",     title: "Monthly Profit Trend",                   type: "line",     colors: ["#1e8449"],           height: 240, hbar: false },
            { id: "supplier_purchase",  title: "Supplier Purchase Value",                type: "bar",      colors: ["#e67e22"],           height: 340, hbar: true  },
            { id: "margin_category",    title: "Avg Profit Margin % by Category",        type: "bar",      colors: ["#16a085"],           height: 240, hbar: false },
            { id: "expiry_timeline",    title: "Expiry Timeline — Next 3 Months",        type: "bar",      colors: ["#e74c3c"],           height: 240, hbar: false },
            { id: "batch_age",          title: "Batch Age Distribution",                 type: "bar",      colors: ["#2980b9"],           height: 240, hbar: false },
        ];

        cfg.forEach(c => {
            $(`#ti-t-${c.id}`).text(c.title);
            this._draw_chart(c.id, c.type, charts[c.id], c.colors, c.height, c.hbar);
        });

        // POINT 6: Reorder Gap is driven by a medicine selector, not the generic loop
        this._render_reorder_gap_selector();
    }

    // ═══════════════════════════════════════════════════════════════
    //  POINT 6 — REORDER GAP with medicine selector
    //  Default view: "All items (ranked)" — largest gap first.
    //  Per-item: pick any medicine. If it has no max_stock_qty set,
    //  show a prompt + a clickable link that opens the item's record.
    // ═══════════════════════════════════════════════════════════════
    _render_reorder_gap_selector() {
        const $card = $("#ti-i-reorder_gap");
        if (!$card.length) return;

        $(`#ti-t-reorder_gap`).text("Reorder Gap — Current Stock vs Target");

        $card.html(
            `<div style="margin-bottom:14px;">
                <select id="ti-reorder-select" class="ti-reorder-select">
                    <option value="__ALL__">All items (ranked by largest gap)</option>
                </select>
             </div>
             <div id="ti-reorder-result"></div>`
        );

        // Populate the dropdown with active items (once per refresh)
        frappe.call({
            method: "taal_inventory.utils.dashboard.get_pharmacy_items_for_reorder",
            callback: (r) => {
                const items = r.message || [];
                const $sel  = $("#ti-reorder-select");
                items.forEach(it => {
                    $sel.append(
                        `<option value="${it.name}">${(it.item_name || it.name)}</option>`
                    );
                });
                // Default load the ranked view
                this._load_reorder_gap("__ALL__");
            }
        });
    }

    _load_reorder_gap(selection) {
        const $res = $("#ti-reorder-result");
        $res.html('<div class="ti-nodata">Loading…</div>');

        // ── Ranked view (all configured items, largest gap first) ──
        if (!selection || selection === "__ALL__") {
            frappe.call({
                method: "taal_inventory.utils.dashboard.get_reorder_gap_ranked",
                callback: (r) => {
                    const data = r.message || { labels: [], datasets: [] };
                    if (!data.labels || !data.labels.length) {
                        $res.html(
                            `<div class="ti-nodata">No items have a Max Stock `
                            + `Quantity configured yet.</div>`
                        );
                        return;
                    }
                    $res.html(`<div id="ti-i-reorder_gap_chart"></div>`);
                    this._draw_chart("reorder_gap_chart", "bar", data,
                        ["#2980b9", "#dce8f5"], 340, true);
                }
            });
            return;
        }

        // ── Single-item view ──────────────────────────────────────
        frappe.call({
            method: "taal_inventory.utils.dashboard.get_reorder_gap_for_item",
            args:   { item: selection },
            callback: (r) => {
                const d = r.message || {};

                // No max_stock_qty → prompt + link to the item record
                if (!d.has_max) {
                    const link = `/app/pharmacy-item/${encodeURIComponent(d.item || "")}`;
                    $res.html(
                        `<div class="ti-reorder-prompt">
                            <div class="ti-reorder-prompt-msg">
                                Please input the Max Stock Quantity of this Pharmacy Item
                            </div>
                            <a href="${link}" target="_blank" class="ti-reorder-prompt-link">
                                ${d.item_name || d.item} → Open Record
                            </a>
                         </div>`
                    );
                    return;
                }

                // Has max → single-item gap chart
                const chartData = {
                    labels: [d.item_name],
                    datasets: [
                        { name: "Current Stock",  values: [d.current_stock] },
                        { name: "Reorder Needed", values: [d.gap] }
                    ]
                };
                $res.html(`<div id="ti-i-reorder_gap_chart"></div>`);
                this._draw_chart("reorder_gap_chart", "bar", chartData,
                    ["#2980b9", "#dce8f5"], 240, true);
            }
        });
    }

    // ── Draw single chart ─────────────────────────────────────────
    _draw_chart(id, type, frData, colors, height, hbar) {
        const $el = $(`#ti-i-${id}`);
        if (!$el.length) return;

        if (this._cjs[id]) {
            try { this._cjs[id].destroy(); } catch (e) {}
            delete this._cjs[id];
        }

        const labels = (frData && frData.labels) || [];
        if (!labels.length) {
            $el.html('<div class="ti-nodata">No data for this period</div>');
            return;
        }

        $el.html(
            `<div style="position:relative;height:${height}px">`
            + `<canvas id="ti-cv-${id}" role="img" aria-label="${id} chart"></canvas></div>`
        );

        const canvas = document.getElementById(`ti-cv-${id}`);
        if (!canvas) return;

        const surf = this._surface(canvas);
        const dark = surf.dark;
        const gc   = surf.grid;
        const lc   = surf.tick;
        const bdr  = surf.border;
        const raw  = (frData && frData.datasets) || [];

        let cjsData;

        if (type === "doughnut" || type === "pie") {
            const vals = raw.length > 0 ? (raw[0].values || []) : [];
            cjsData = {
                labels: labels,
                datasets: [{
                    data:            vals,
                    backgroundColor: colors,
                    borderWidth:     3,
                    borderColor:     bdr,
                    hoverOffset:     8
                }]
            };
        } else if (type === "line") {
            cjsData = {
                labels: labels,
                datasets: raw.map((ds, i) => ({
                    label:               ds.name || "",
                    data:                ds.values || [],
                    borderColor:         colors[i] || colors[0],
                    backgroundColor:     this._rgba(colors[i] || colors[0], dark ? 0.12 : 0.08),
                    borderWidth:         2,
                    pointBackgroundColor: colors[i] || colors[0],
                    pointBorderColor:    bdr,
                    pointBorderWidth:    2,
                    pointRadius:         3,
                    pointHoverRadius:    5,
                    tension:             0.4,
                    fill:                true
                }))
            };
        } else {
            cjsData = {
                labels: labels,
                datasets: raw.map((ds, i) => ({
                    label:           ds.name || "",
                    data:            ds.values || [],
                    backgroundColor: colors[i] || colors[0],
                    borderRadius:    hbar ? 4 : 6,
                    borderSkipped:   false
                }))
            };
        }

        const showLegend = (type === "doughnut" || type === "pie" || raw.length > 1);

        const opts = {
            responsive:          true,
            maintainAspectRatio: false,
            animation:           { duration: 800 },
            plugins: {
                legend: {
                    display:  showLegend,
                    position: "bottom",
                    labels:   { font: { size: 11 }, padding: 12, usePointStyle: true }
                },
                tooltip: {
                    callbacks: {
                        label: (ctx) => {
                            if (type === "doughnut" || type === "pie") {
                                const tot = ctx.dataset.data.reduce((a, b) => a + b, 0);
                                const pct = tot > 0 ? Math.round(ctx.parsed / tot * 100) : 0;
                                return ` ${ctx.label}: ${(ctx.raw || 0).toLocaleString("en-IN")} (${pct}%)`;
                            }
                            const v = ctx.raw !== undefined ? parseFloat(ctx.raw) : 0;
                            return ` ${ctx.dataset.label || ""}: ${v.toLocaleString("en-IN")}`;
                        }
                    }
                }
            }
        };

        if (type === "doughnut") {
            opts.cutout = "62%";
        } else {
            opts.scales = {
                x: {
                    ticks:  { color: lc, font: { size: 10 }, maxRotation: hbar ? 0 : 45 },
                    grid:   { color: hbar ? gc : "transparent" },
                    border: { display: false }
                },
                y: {
                    beginAtZero: true,
                    ticks:       { color: lc, font: { size: 10 } },
                    grid:        { color: hbar ? "transparent" : gc },
                    border:      { display: false }
                }
            };
            if (hbar) {
                opts.indexAxis = "y";
                // Names run down the side. A long name would take the whole
                // chart on a phone, so it is shortened to about 40% of the
                // chart width; the tooltip always shows the full name.
                opts.scales.y.ticks.callback = function (value) {
                    const label = String(this.getLabelForValue(value));
                    const max   = Math.max(10, Math.floor(this.chart.width / 15));
                    return label.length > max ? label.slice(0, max - 1) + "\u2026" : label;
                };
            }
        }

        try {
            this._cjs[id] = new Chart(canvas, { type, data: cjsData, options: opts });
        } catch (e) {
            $el.html('<div class="ti-nodata">Chart unavailable</div>');
        }
    }

    _rgba(hex, alpha) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return `rgba(${r},${g},${b},${alpha})`;
    }

    // ═══════════════════════════════════════════════════════════════
    //  HOVER POPUP
    // ═══════════════════════════════════════════════════════════════

    _show_popup(key, rect) {
        const $pop = $("#ti-popup");
        if (!$pop.length) return;

        const vw    = window.innerWidth;
        const vh    = window.innerHeight;
        const width = Math.min(280, vw - 16);

        let left = rect.left;
        if (left + width > vw - 8) left = vw - width - 8;
        if (left < 8) left = 8;

        // Below the tile when there is room, otherwise above it. On a short
        // screen (a phone in landscape is about 350 px tall) neither side has
        // room, so the list takes the full height under the navbar instead.
        // 58 = navbar height + a margin; 74 = list header + footer.
        const roomBelow = vh - rect.bottom - 26;
        const roomAbove = rect.top - 58;
        const above     = roomBelow < 190 && roomAbove > roomBelow;
        const room      = above ? roomAbove : roomBelow;
        const cramped   = room < 170;
        this._popup_body_h = Math.max(80, (cramped ? vh - 70 : room) - 74);

        $pop.css({
            left:   left + "px",
            width:  width + "px",
            top:    cramped ? "58px" : (above ? "auto" : (rect.bottom + 10) + "px"),
            bottom: (above && !cramped) ? (vh - rect.top + 10) + "px" : "auto"
        }).show();
        this._popup_open_key = key;
        this._popup_shown_at = Date.now();

        if (this._popup_cache[key]) {
            $pop.html(this._build_popup_html(key, this._popup_cache[key]));
            return;
        }

        $pop.html(
            `<div class="ti-pop-head" style="border-top-color:${this._popup_accent(key)}">`
            + `<span class="ti-pop-title">${this._popup_title(key)}</span></div>`
            + `<div class="ti-pop-loading">Loading…</div>`
        );

        frappe.call({
            method:  "taal_inventory.utils.dashboard.get_kpi_detail",
            args:    { key: key },
            callback: (r) => {
                const rows = r.message || [];
                this._popup_cache[key] = rows;
                if ($("#ti-popup").is(":visible")) {
                    $("#ti-popup").html(this._build_popup_html(key, rows));
                }
            }
        });
    }

    _hide_popup() {
        $("#ti-popup").hide().html("");
        this._popup_open_key = null;
    }

    _popup_title(key) {
        return {
            low_stock:   "Low Stock Items",
            critical:    "Critical — Below Min",
            exp_30:      "Expiring in 30 Days",
            exp_7:       "Expiring in 7 Days",
            overstock:   "Overstock Items",
            never_sold:  "Never Sold Items",
            slow_moving: "Slow Moving Items"
        }[key] || key;
    }

    _popup_accent(key) {
        return {
            low_stock:   "#e67e22",
            critical:    "#c0392b",
            exp_30:      "#e74c3c",
            exp_7:       "#c0392b",
            overstock:   "#8e44ad",
            never_sold:  "#7f8c8d",
            slow_moving: "#7f8c8d"
        }[key] || "#2980b9";
    }

    _build_popup_html(key, rows) {
        const accent   = this._popup_accent(key);
        const title    = this._popup_title(key);
        const subtitle = {
            low_stock:   "Sorted by largest deficit",
            critical:    "Sorted by largest deficit",
            exp_30:      "Sorted by earliest expiry",
            exp_7:       "Urgent — expiring very soon",
            overstock:   "Sorted by largest excess",
            never_sold:  "Zero sales since creation",
            slow_moving: "No sales in past 90 days"
        }[key] || "";

        const head =
            `<div class="ti-pop-head" style="border-top-color:${accent}">`
            + `<span class="ti-pop-title">${title}</span>`
            + (rows.length
                ? `<span class="ti-pop-count" style="background:${accent}22;color:${accent}">`
                  + rows.length + `</span>`
                : "")
            + `</div>`;

        if (!rows.length) {
            return head + `<div class="ti-pop-empty">No items found</div>`;
        }

        const items = rows.map(r => {
            const name = r.item_name || "—";
            return `<div class="ti-pop-item">`
                + `<div class="ti-pop-name">${name}</div>`
                + `<div class="ti-pop-meta">${this._popup_meta(key, r)}</div>`
                + `</div>`;
        }).join("");

        const bodyH = this._popup_body_h || 256;
        return head
            + `<div class="ti-pop-body" style="max-height:${bodyH}px">${items}</div>`
            + `<div class="ti-pop-foot">${subtitle || "Top " + rows.length + " shown"}</div>`;
    }

    _popup_meta(key, r) {
        const n = (v) => parseFloat(v || 0).toLocaleString("en-IN");
        if (key === "low_stock")
            return `Stock: <b>${n(r.current_stock)}</b>&nbsp;·&nbsp;Reorder at: <b>${n(r.target)}</b>`;
        if (key === "critical")
            return `Stock: <b>${n(r.current_stock)}</b>&nbsp;·&nbsp;Min: <b>${n(r.target)}</b>`;
        if (key === "exp_30" || key === "exp_7")
            return `Expires: <b>${r.expiry_date}</b>&nbsp;·&nbsp;Qty: <b>${n(r.remaining_qty)}</b>`;
        if (key === "overstock")
            return `Stock: <b>${n(r.current_stock)}</b>&nbsp;·&nbsp;Max: <b>${n(r.target)}</b>`;
        return `Stock: <b>${n(r.current_stock)}</b>`;
    }

    // ── Loading bar ───────────────────────────────────────────────
    _loading(show) {
        if (show) {
            if (!$("#ti-loadbar").length) {
                $(this.page.body).append(
                    '<div id="ti-loadbar" style="position:fixed;top:0;left:0;'
                    + 'width:100%;height:3px;'
                    + 'background:linear-gradient(90deg,#2980b9,#1e8449,#e74c3c,#2980b9);'
                    + 'background-size:200%;'
                    + 'animation:ti-loadanim 1.2s linear infinite;z-index:9999;"></div>'
                );
            }
        } else {
            $("#ti-loadbar").remove();
        }
    }

    // ── Styles ────────────────────────────────────────────────────
    _inject_styles() {
        if (document.getElementById("ti-dash-css")) return;
        const s = document.createElement("style");
        s.id    = "ti-dash-css";
        // Rules that switch on as the dashboard gets wider. Written once,
        // used twice: in a container query (the normal path) and in a
        // screen-width fallback for browsers without container queries.
        const W_KPI_2 = ".ti-kg{grid-template-columns:repeat(2,minmax(0,1fr))}";
        const W_KPI_3 = ".ti-kg{grid-template-columns:repeat(3,minmax(0,1fr))}";
        const W_KPI_6 = ".ti-kg{grid-template-columns:repeat(6,minmax(0,1fr))}";
        const W_ONE_LINE_LABELS = ".ti-kl{min-height:0}";
        // Two chart cards a row; an odd last card takes the full row
        const W_CARDS_2 = ".ti-g2,.ti-g3{grid-template-columns:repeat(2,minmax(0,1fr))}"
                        + ".ti-g3>:last-child:nth-child(odd){grid-column:1/-1}";
        const W_CARDS_3 = ".ti-g3{grid-template-columns:repeat(3,minmax(0,1fr))}"
                        + ".ti-g3>:last-child:nth-child(odd){grid-column:auto}";

        s.textContent = ""
            // The page is a size container: the layout follows its own width
            + "#ti-wrap{padding:16px 0 48px;max-width:1400px;"
            +   "container-type:inline-size;container-name:ti}"
            // On phones let the page title use the header space next to the menu button
            + "@media (max-width:767.98px){"
            +   "#page-inventory-dashboard .page-head .page-title{flex:1 1 0;max-width:none;min-width:0}"
            +   "#page-inventory-dashboard .page-head .page-actions{flex:0 0 auto;width:auto}"
            +   "#page-inventory-dashboard .page-head .title-text{max-width:calc(100vw - 112px)}"
            + "}"
            + ".ti-sechd{display:flex;align-items:center;gap:8px;margin:22px 0 10px}"
            + ".ti-seclbl{font-size:10px;font-weight:500;text-transform:uppercase;"
            +   "letter-spacing:.08em;color:#94a3b8;min-width:0;line-height:1.7}"
            + ".ti-secline{flex:1 1 16px;min-width:16px;height:0.5px;background:#e2e8f0}"
            // One column first; more as the page gets wider (rules at the end)
            + ".ti-kg{display:grid;grid-template-columns:minmax(0,1fr);"
            +   "gap:10px;margin-bottom:14px}"
            + ".ti-kpi{background:#fff;border:0.5px solid #e2e8f0;border-radius:12px;"
            +   "padding:14px 16px;position:relative;overflow:hidden;cursor:default;"
            +   "display:flex;flex-direction:column;min-width:0;"
            +   "transition:transform .18s ease,box-shadow .18s ease,border-color .2s ease;"
            +   "animation:ti-kpi-in .4s ease both}"
            + ".ti-kpi::before{content:'';position:absolute;top:0;left:0;right:0;"
            +   "height:3px;border-radius:12px 12px 0 0;background:var(--tc,#2980b9)}"
            + ".ti-kpi::after{content:'';position:absolute;top:-60%;left:-60%;"
            +   "width:55%;height:220%;"
            +   "background:linear-gradient(105deg,transparent 40%,"
            +   "rgba(255,255,255,.22) 50%,transparent 60%);"
            +   "transform:skewX(-20deg);transition:left .55s ease;pointer-events:none}"
            + ".ti-kpi-has-popup{cursor:pointer}"
            // The label may take two lines (it used to be cut with "...").
            // Room for two lines is kept, text sits on the lower one, so the
            // figures in a row stay level whether a label wraps or not.
            + ".ti-kl{font-size:10px;font-weight:500;color:#64748b;margin-bottom:4px;"
            +   "text-transform:uppercase;letter-spacing:.04em;line-height:1.35;"
            +   "display:flex;align-items:flex-end;min-height:2.7em;"
            +   "overflow-wrap:break-word}"
            // One line, never cut: _fit_numbers() shrinks a value that is too long
            + ".ti-kv{font-size:22px;font-weight:500;line-height:1.1;white-space:nowrap;"
            +   "font-variant-numeric:tabular-nums;color:var(--tc,#2980b9)}"
            + ".ti-kpi-hint{font-size:9px;color:#b6bcc6;margin-top:5px;"
            +   "transition:color .18s ease;letter-spacing:.02em}"
            + ".ti-g1,.ti-g2,.ti-g3{display:grid;grid-template-columns:minmax(0,1fr);"
            +   "gap:12px;margin-bottom:14px}"
            + ".ti-card{background:#fff;border:0.5px solid #e2e8f0;border-radius:12px;"
            +   "padding:16px 18px;min-width:0;transition:box-shadow .18s ease}"
            + ".ti-ct{font-size:13px;font-weight:500;color:#111;margin-bottom:12px;"
            +   "overflow-wrap:break-word}"
            + ".ti-nodata{display:flex;align-items:center;justify-content:center;"
            +   "height:180px;color:#94a3b8;font-size:12px;font-style:italic;text-align:center}"
            // ── Wider page: more columns ──────────────────────
            + "@container ti (min-width:280px){"  + W_KPI_2   + "}"
            + "@container ti (min-width:480px){"  + W_KPI_3   + "}"
            + "@container ti (min-width:700px){"  + W_CARDS_2 + "}"
            + "@container ti (min-width:980px){"  + W_KPI_6   + "}"
            + "@container ti (min-width:1020px){" + W_CARDS_3 + "}"
            + "@container ti (min-width:1180px){" + W_ONE_LINE_LABELS + "}"
            // ── Browsers without container queries: same rules by screen width ──
            + "@supports not (container-type:inline-size){"
            +   "@media (min-width:340px){"  + W_KPI_2   + "}"
            +   "@media (min-width:576px){"  + W_KPI_3   + "}"
            +   "@media (min-width:768px){"  + W_CARDS_2 + "}"
            +   "@media (min-width:1040px){" + W_KPI_6 + W_CARDS_3 + "}"
            +   "@media (min-width:1240px){" + W_ONE_LINE_LABELS + "}"
            + "}"
            // ── Hover effects only where there is a real pointer ──
            + "@media (hover:hover){"
            +   ".ti-kpi:hover{transform:translateY(-4px);"
            +     "box-shadow:0 8px 22px rgba(0,0,0,.09);border-color:#bbb}"
            +   ".ti-kpi:hover::after{left:150%}"
            +   ".ti-kpi:hover .ti-kpi-hint{color:var(--tc,#2980b9)}"
            +   ".ti-card:hover{box-shadow:0 4px 14px rgba(0,0,0,.07)}"
            + "}"
            + "@media (prefers-reduced-motion:reduce){.ti-kpi{animation:none}}"
            // ── Reorder gap selector + prompt (Point 6) ───────
            + ".ti-reorder-select{width:100%;max-width:380px;padding:8px 10px;"
            +   "border:1px solid #e2e8f0;border-radius:8px;font-size:13px;"
            +   "background:#fff;color:#111;cursor:pointer}"
            + ".ti-reorder-prompt{padding:22px 18px;border:1px dashed #e2e8f0;"
            +   "border-radius:10px;background:#fffbf0;text-align:center}"
            + ".ti-reorder-prompt-msg{font-size:13px;color:#e67e22;font-weight:600;"
            +   "margin-bottom:10px}"
            + ".ti-reorder-prompt-link{font-size:13px;color:#2980b9;font-weight:600;"
            +   "text-decoration:underline;cursor:pointer}"
            // ── Hover popup ───────────────────────────────────
            + "#ti-popup{position:fixed;width:280px;max-width:calc(100vw - 16px);background:#fff;"
            +   "border:0.5px solid #e2e8f0;border-radius:12px;"
            +   "box-shadow:0 8px 28px rgba(0,0,0,.13);"
            +   "z-index:99999;overflow:hidden;pointer-events:auto}"
            + ".ti-pop-head{display:flex;align-items:center;justify-content:space-between;"
            +   "padding:10px 14px 9px;border-top:3px solid #e67e22;"
            +   "border-bottom:0.5px solid #e2e8f0}"
            + ".ti-pop-title{font-size:10px;font-weight:500;text-transform:uppercase;"
            +   "letter-spacing:.06em;color:#64748b}"
            + ".ti-pop-count{font-size:11px;font-weight:500;padding:1px 8px;"
            +   "border-radius:999px;flex-shrink:0}"
            + ".ti-pop-body{overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}"
            + ".ti-pop-item{padding:8px 14px;border-bottom:0.5px solid #f1f5f9;"
            +   "transition:background .12s ease}"
            + ".ti-pop-item:last-child{border-bottom:none}"
            + "@media (hover:hover){.ti-pop-item:hover{background:#f8fafc}}"
            + ".ti-pop-name{font-size:12px;font-weight:500;color:#111;margin-bottom:2px;"
            +   "white-space:nowrap;overflow:hidden;text-overflow:ellipsis}"
            + ".ti-pop-meta{font-size:11px;color:#94a3b8}"
            + ".ti-pop-meta b{color:#64748b;font-weight:500}"
            + ".ti-pop-foot{padding:6px 14px;font-size:10px;color:#94a3b8;"
            +   "text-align:center;border-top:0.5px solid #e2e8f0;background:#f8fafc}"
            + ".ti-pop-empty{padding:20px 14px;font-size:12px;color:#94a3b8;"
            +   "text-align:center;font-style:italic}"
            + ".ti-pop-loading{padding:16px 14px;font-size:12px;color:#94a3b8;"
            +   "text-align:center}"
            // ── Animations ───────────────────────────────────
            + "@keyframes ti-kpi-in{"
            +   "from{opacity:0;transform:translateY(10px)}"
            +   "to{opacity:1;transform:translateY(0)}}"
            + "@keyframes ti-loadanim{"
            +   "0%{background-position:0% 50%}"
            +   "100%{background-position:200% 50%}}";

        document.head.appendChild(s);
    }
}