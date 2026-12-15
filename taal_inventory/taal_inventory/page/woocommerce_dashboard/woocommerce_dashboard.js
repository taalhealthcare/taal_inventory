// ================================================================
//  Orders Dashboard  -  Online / Offline toggle + Period Labels
//  App  : taal_inventory
//  Page : woocommerce-dashboard
//  URL  : /app/woocommerce-dashboard
//
//  v4 changes (aligned to the "Basic Report"):
//    - Active statuses: Shipped, Processing, Processing LP,
//      Delivered, Picked up (drafts included on the backend)
//    - Pending now means "Pending Payment"
//    - Online pipeline has 7 stages incl. Delivered
//    - Status colours and badges cover every real status
//    - Fulfilled rate = Shipped + Delivered + Picked up
//
//  v7 changes (responsive layout, 15 Dec 2026):
//    - The page now sizes itself from the width of the dashboard
//      itself (CSS container queries), not from the screen width.
//      Frappe gives a 752 px wide phone in landscape only 470 px of
//      content, so screen-width rules chose the wrong layout.
//    - Mobile first: one column by default, more columns as the
//      dashboard gets wider. Every grid track is minmax(0, 1fr).
//    - Doughnut + legend wrap instead of crushing the legend
//      (this was the one-letter-per-line text on phones).
//    - Recent orders, ranked lists, pipeline and tax totals each
//      have a narrow and a wide form, chosen by their own card.
//    - From / To moved from Frappe's fixed-height page header into
//      the "Active filter" bar. The header date chip shows only on
//      screens 1200 px and wider.
//    - Chart colours follow the card they sit on, not the phone's
//      dark-mode setting (this was the black ring on the doughnuts).
//    - Charts are destroyed before a re-render; a slow first load
//      followed by a quick toggle no longer leaves a dead canvas.
// ================================================================

frappe.pages["woocommerce-dashboard"].on_page_load = function (wrapper) {
    var page = frappe.ui.make_app_page({
        parent:        wrapper,
        title:         "Orders Dashboard",
        single_column: true
    });

    window._woo_page_ref     = page;
    window._woo_mode         = "online";
    window._woo_from_date    = null;
    window._woo_to_date      = null;
    window._woo_period_label = "All Time";
    window._woo_period_range = "";

    // ── Pure-JS date helpers ──────────────────────────────────
    function _pad(n) { return String(n).padStart(2, "0"); }

    function _fmt(d) {
        return d.getFullYear() + "-" + _pad(d.getMonth() + 1) + "-" + _pad(d.getDate());
    }

    function _monthStart(dateStr) {
        return dateStr.slice(0, 7) + "-01";
    }

    function _monthEnd(dateStr) {
        var p    = dateStr.split("-");
        var last = new Date(parseInt(p[0]), parseInt(p[1]), 0).getDate();
        return p[0] + "-" + p[1] + "-" + _pad(last);
    }

    function _weekStart(dateStr) {
        var d   = new Date(dateStr);
        var day = d.getDay();
        var diff = (day === 0) ? -6 : 1 - day;
        d.setDate(d.getDate() + diff);
        return _fmt(d);
    }

    // Returns 1st of the month N months before dateStr's month
    function _monthsAgo(dateStr, n) {
        var p = dateStr.split("-");
        var y = parseInt(p[0]), m = parseInt(p[1]) - n;
        while (m <= 0) { m += 12; y -= 1; }
        return y + "-" + _pad(m) + "-01";
    }

    function _rangeDisplay(fd, td) {
        if (!fd || !td) return "";
        var months = ["Jan","Feb","Mar","Apr","May","Jun",
                      "Jul","Aug","Sep","Oct","Nov","Dec"];
        var fp = fd.split("-"), tp = td.split("-");
        var fdStr = months[parseInt(fp[1])-1] + " " + parseInt(fp[2]) + ", " + fp[0];
        var tdStr = months[parseInt(tp[1])-1] + " " + parseInt(tp[2]) + ", " + tp[0];
        return fd === td ? fdStr : fdStr + " – " + tdStr;
    }

    // ── Date bar injected beside toolbar ─────────────────────
    // Shown on screens 1200 px and wider only (rule in _dash_styles).
    // Below that Frappe's header has no room for it, and the same
    // information is in the "Active filter" bar inside the page.
    var $dateBar = $(
        '<div id="dw-datebar" style="'
        + 'display:inline-flex;align-items:center;gap:6px;'
        + 'background:#f8fafc;border:1.5px solid #e2e8f0;'
        + 'border-radius:8px;padding:5px 12px;'
        + 'font-size:12px;font-weight:500;color:#374151;'
        + 'margin-right:6px;white-space:nowrap;cursor:default;'
        + 'transition:border-color .2s,background .2s'
        + '">'
        + '<svg width="13" height="13" viewBox="0 0 14 14" fill="none" style="flex-shrink:0">'
        + '<rect x="1" y="2" width="12" height="11" rx="2" stroke="#94a3b8" stroke-width="1.3"/>'
        + '<path d="M4 1v2M10 1v2M1 5h12" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round"/>'
        + '</svg>'
        + '<span id="dw-datebar-label" style="color:#64748b"></span>'
        + '<span id="dw-datebar-range" style="color:#374151;font-weight:600"></span>'
        + '</div>'
    );
    $(page.wrapper).find('.page-actions').prepend($dateBar);

    window._update_datebar = function (label, fd, td) {
        var rangeStr = _rangeDisplay(fd, td);
        if (!label || label === "All Time") {
            $('#dw-datebar-label').text("All Time");
            $('#dw-datebar-range').text("");
            $('#dw-datebar').css({ 'border-color': '#e2e8f0', 'background': '#f8fafc' });
        } else {
            $('#dw-datebar-label').text(label + ":  ");
            $('#dw-datebar-range').text(rangeStr);
            $('#dw-datebar').css({ 'border-color': '#F59E0B', 'background': '#FFFBEB' });
        }
    };

    // ── Custom date range ────────────────────────────────────
    // The From / To boxes are drawn inside the "Active filter" bar
    // (see _period_bar), because Frappe's page header is a single
    // fixed-height row and they pushed it off the screen on anything
    // narrower than a wide desktop. They keep the same ids, so the
    // two functions below work exactly as before.
    window._woo_sync_range_inputs = function (fd, td) {
        $('#dw-from-date').val(fd || '');
        $('#dw-to-date').val(td || '');
    };

    window._woo_apply_custom_range = function () {
        var fd = $('#dw-from-date').val();
        var td = $('#dw-to-date').val();

        if (!fd || !td) return;

        if (fd > td) {
            frappe.msgprint("From Date cannot be later than To Date.");
            return;
        }

        window._woo_from_date    = fd;
        window._woo_to_date      = td;
        window._woo_period_label = "Custom";
        window._woo_period_range = _rangeDisplay(fd, td);

        window._update_datebar("Custom", fd, td);
        window._woo_sync_range_inputs(fd, td);
        _dash_load(window._woo_mode, fd, td, "Custom");
    };

    // The dashboard is rebuilt on every load, so the listener sits on the
    // page section (which is never rebuilt) and catches both date boxes.
    $(page.main).on('change', '#dw-from-date, #dw-to-date', function () {
        window._woo_apply_custom_range();
    });

    // Re-fit the big numbers when the dashboard changes width
    // (phone rotated, window resized, sidebar opened).
    if (window.ResizeObserver) {
        var _fitQueued = false;
        new ResizeObserver(function () {
            if (_fitQueued) return;
            _fitQueued = true;
            window.requestAnimationFrame(function () {
                _fitQueued = false;
                _dw_fit_numbers();
            });
        }).observe($(page.main).get(0));
    }

    // A chart tooltip is fixed to the screen; drop it when the page scrolls.
    window.addEventListener("scroll", _dw_hide_tooltip, { passive: true });

    // ── Refresh button ────────────────────────────────────────
    page.add_inner_button(__("Refresh"), function () {
        _dash_load(window._woo_mode, window._woo_from_date,
                   window._woo_to_date, window._woo_period_label);
    });

    // ── Date preset buttons ───────────────────────────────────
    var presets = [
        { label: "Today"         },
        { label: "This Week"     },
        { label: "This Month"    },
        { label: "Last 3 Months" },
        { label: "Last 6 Months" }
    ];

    presets.forEach(function (preset) {
        page.add_inner_button(__(preset.label), function () {
            var today = frappe.datetime.get_today();
            var fd, td;

            if      (preset.label === "Today")         { fd = today;                  td = today; }
            else if (preset.label === "This Week")     { fd = _weekStart(today);      td = today; }
            else if (preset.label === "This Month")    { fd = _monthStart(today);     td = _monthEnd(today); }
            else if (preset.label === "Last 3 Months") { fd = _monthsAgo(today, 3);  td = today; }
            else if (preset.label === "Last 6 Months") { fd = _monthsAgo(today, 6);  td = today; }

            if (!fd || !td) {
                frappe.msgprint("Could not compute date range. Please try again.");
                return;
            }

            window._woo_from_date    = fd;
            window._woo_to_date      = td;
            window._woo_period_label = preset.label;
            window._woo_period_range = _rangeDisplay(fd, td);

            window._update_datebar(preset.label, fd, td);
            window._woo_sync_range_inputs(fd, td);
            _dash_load(window._woo_mode, fd, td, preset.label);
        }, __("Date Presets"));
    });

    page.add_inner_button(__("Clear (All Time)"), function () {
        window._woo_from_date    = null;
        window._woo_to_date      = null;
        window._woo_period_label = "All Time";
        window._woo_period_range = "";
        window._update_datebar("All Time", null, null);
        window._woo_sync_range_inputs(null, null);
        _dash_load(window._woo_mode, null, null, "All Time");
    }, __("Date Presets"));

    // ── Styles & default load: Current Month ─────────────────
    _dash_styles();

    var _today       = frappe.datetime.get_today();
    var _defaultFd   = _monthStart(_today);
    var _defaultTd   = _today;
    var _defaultLbl  = "This Month";

    window._woo_from_date    = _defaultFd;
    window._woo_to_date      = _defaultTd;
    window._woo_period_label = _defaultLbl;
    window._woo_period_range = _rangeDisplay(_defaultFd, _defaultTd);

    window._update_datebar(_defaultLbl, _defaultFd, _defaultTd);
    window._woo_sync_range_inputs(_defaultFd, _defaultTd);
    _dash_load("online", _defaultFd, _defaultTd, _defaultLbl);
};


// ================================================================
//  GLOBAL TOGGLE
// ================================================================
window._dash_switch = function (mode) {
    if (mode === window._woo_mode) return;
    window._woo_mode = mode;
    if (window._update_datebar) {
        window._update_datebar(
            window._woo_period_label,
            window._woo_from_date,
            window._woo_to_date
        );
    }
    _dash_load(mode, window._woo_from_date, window._woo_to_date, window._woo_period_label);
};


// ================================================================
//  LOAD
// ================================================================
// Every load gets a number. A reply or a timer that belongs to an older
// load checks the number and stops, so a quick second tap (Online/Offline,
// a preset, Refresh) can never draw old charts onto the new page.
window._woo_render_seq = 0;
window._woo_charts     = [];

function _dw_destroy_charts() {
    (window._woo_charts || []).forEach(function (c) {
        try { c.destroy(); } catch (e) { /* already gone */ }
    });
    window._woo_charts = [];
}

function _dash_load(mode, fd, td, periodLabel) {
    var page = window._woo_page_ref;
    if (!page) return;
    var seq = ++window._woo_render_seq;
    _dw_hide_tooltip();
    _dw_destroy_charts();
    $(page.main).find(".dw,.dw-loading").remove();
    $(page.main).append('<div class="dw-loading">Loading dashboard…</div>');

    frappe.call({
        method: "taal_inventory.utils.woocommerce_dashboard.get_woocommerce_dashboard_data",
        args: {
            mode:         mode,
            from_date:    fd  || "",
            to_date:      td  || "",
            period_label: periodLabel || "All Time"
        },
        freeze: false,
        callback: function (r) {
            if (seq !== window._woo_render_seq) return;   // a newer load has started
            $(page.main).find(".dw-loading").remove();
            if (r.message) {
                _dash_cjs(function () {
                    if (seq !== window._woo_render_seq) return;
                    _dash_build(r.message, mode, fd, td, periodLabel || "All Time", seq);
                });
            } else {
                $(page.main).append('<div class="dw-loading">No data found.</div>');
            }
        },
        error: function () {
            if (seq !== window._woo_render_seq) return;
            $(page.main).find(".dw-loading").remove();
            $(page.main).append('<div class="dw-loading">Failed to load. Please refresh.</div>');
        }
    });
}

function _dash_cjs(cb) {
    if (window.Chart && typeof window.Chart.register === "function") { cb(); return; }
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js";
    s.onload = cb;
    // On a weak mobile connection the chart library may not arrive. Show the
    // numbers anyway; _dash_charts() simply skips drawing.
    s.onerror = function () { cb(); };
    document.head.appendChild(s);
}

function _dash_build(data, mode, fd, td, periodLabel, seq) {
    var html = mode === "offline"
        ? _offline_html(data, fd, td, periodLabel)
        : _online_html(data, fd, td, periodLabel);
    var page = window._woo_page_ref;
    $(page.main).find(".dw").remove();
    $(page.main).append(html);
    _dw_fit_numbers();

    function current() { return seq === undefined || seq === window._woo_render_seq; }
    setTimeout(function () { if (current()) _dash_animate(data, mode); }, 120);
    setTimeout(function () { if (current()) _fill_bars();              }, 540);
    setTimeout(function () { if (current()) _dash_charts(data, mode);  }, 360);
}

// Big numbers stay on one line. If one is too long for its tile (a crore
// figure on a small phone), step its font size down until it fits, so a
// number is never cut off and never wraps in the middle.
function _dw_fit_numbers() {
    document.querySelectorAll(".dw .dw-kv").forEach(function (el) {
        el.style.fontSize = "";
        var size = parseFloat(window.getComputedStyle(el).fontSize) || 26;
        while (size > 13 && el.scrollWidth > el.clientWidth + 1) {
            size -= 1;
            el.style.fontSize = size + "px";
        }
    });
}


// ================================================================
//  STYLES
// ================================================================
function _dash_styles() {
    if (document.getElementById("_dash_css")) return;
    var s = document.createElement("style");
    s.id  = "_dash_css";

    // ── Rules that switch on as there is more room ─────────────
    // Each block is written once and used twice: in a container query
    // (the normal path) and in a screen-width fallback for browsers
    // that do not have container queries (before 2023).
    var W_KPI_2 = ".dw-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}";
    var W_3UP   = ".dw-kpis,.dw-snap{grid-template-columns:repeat(3,minmax(0,1fr))}";
    var W_PAIRS = ".dw-g2{grid-template-columns:repeat(2,minmax(0,1fr))}";

    // Inside a card, chosen by the width of that card
    var C_TAX4  = ".dw-tax-tot{grid-template-columns:repeat(4,minmax(0,1fr))}";
    var C_RANK  = ".dw-srow,.dw-srow-hd{grid-template-columns:minmax(32px,1fr) minmax(0,1fr) auto auto;"
                +   "grid-template-areas:'bar name cnt val';gap:8px;padding:7px 0}"
                + ".dw-srow-hd{padding:5px 0}"
                + ".dw-srow-hd .dw-h-bar{display:block}"
                + ".dw-sn{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}";
    var C_PIPE  = ".dw-pipe{display:flex;align-items:stretch;gap:0}"
                + ".dw-ps{flex:1 1 0;min-width:0}"
                + ".dw-pa{display:flex}"
                + ".dw-pl{font-size:8px}";
    var C_FEED  = ".dw-feed-hd{display:grid}"
                + ".dw-feed-hd,.dw-frow{grid-template-columns:minmax(0,1.4fr) minmax(0,1.6fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.2fr);"
                +   "gap:8px;align-items:center}"
                + ".dw-frow{display:grid;grid-template-areas:'id cust date amt badge';padding:7px 0}"
                + ".dw-fline{display:contents}"
                + ".dw-fline .dw-fdate-2{display:none}"
                + ".dw-famt,.dw-fbadge{text-align:left;min-width:0}";

    s.textContent = ""
        // ── Page ──────────────────────────────────────────────
        + ".dw{padding:14px 20px 56px;max-width:1400px;margin:0 auto;"
        +   "container-type:inline-size;container-name:dw}"
        // Frappe's own container already has side padding on small screens
        + "@media (max-width:767.98px){.dw{padding-left:0;padding-right:0}}"
        // The header date chip only fits Frappe's one-row header on wide screens
        + "@media (max-width:1199.98px){#dw-datebar{display:none!important}}"
        // On phones Frappe gives the title 58% of the header and cuts it at a
        // quarter of the screen ("Orders ..."). Only the menu button shares
        // the row here, so the title may take the rest.
        + "@media (max-width:767.98px){"
        +   "#page-woocommerce-dashboard .page-head .page-title{flex:1 1 0;max-width:none;min-width:0}"
        +   "#page-woocommerce-dashboard .page-head .page-actions{flex:0 0 auto;width:auto}"
        +   "#page-woocommerce-dashboard .page-head .title-text{max-width:calc(100vw - 112px)}"
        + "}"

        // ── Top bar ───────────────────────────────────────────
        + ".dw-topbar{display:flex;align-items:center;justify-content:space-between;"
        +   "padding:14px 18px;background:#fff;border:0.5px solid #e2e8f0;"
        +   "border-radius:12px;margin-bottom:12px;flex-wrap:wrap;gap:12px}"
        + ".dw-topbar>div{min-width:0}"
        + ".dw-ttl{font-size:16px;font-weight:500;color:#111;margin-bottom:2px}"
        + ".dw-sub{font-size:11px;color:#94a3b8;overflow-wrap:break-word}"
        + ".dw-topbar-r{display:flex;align-items:center;gap:10px;flex-wrap:wrap}"
        + ".dw-chips{display:flex;gap:8px;flex-wrap:wrap}"
        + ".dw-chip{font-size:11px;font-weight:500;padding:3px 10px;border-radius:999px;"
        +   "border:0.5px solid;white-space:nowrap}"
        + ".dw-period-badge{display:inline-flex;align-items:center;gap:6px;"
        +   "background:#FAEEDA;color:#633806;border:1.5px solid #BA7517;"
        +   "border-radius:8px;padding:5px 12px;font-size:12px;font-weight:600;"
        +   "white-space:nowrap}"
        + ".dw-period-tag{display:inline-block;background:#EAF3DE;color:#27500A;"
        +   "border:0.5px solid #639922;border-radius:4px;padding:1px 7px;"
        +   "font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;"
        +   "margin-left:6px;vertical-align:middle;white-space:nowrap}"
        + ".dw-toggle{display:flex;background:#f1f5f9;border-radius:10px;padding:4px;gap:0}"
        + ".dw-tb{padding:8px 22px;border-radius:8px;border:none;cursor:pointer;"
        +   "font-size:13px;font-weight:500;transition:all .2s ease;outline:none}"
        + ".dw-tb:focus-visible{box-shadow:0 0 0 2px #fff,0 0 0 4px #378ADD}"
        + ".dw-notice{border-radius:8px;padding:7px 14px;margin-bottom:14px;"
        +   "font-size:11px;font-weight:500;overflow-wrap:break-word}"
        + ".dw-notice-g{background:#EAF3DE;border:0.5px solid #639922;color:#27500A}"
        + ".dw-notice-b{background:#E6F1FB;border:0.5px solid #378ADD;color:#0C447C}"

        // ── Active filter bar (holds the From / To boxes) ─────
        + ".dw-period-bar{background:#FFF7ED;border:1.5px solid #F59E0B;"
        +   "border-radius:10px;padding:10px 16px;margin-bottom:16px;"
        +   "display:flex;align-items:center;justify-content:space-between;"
        +   "flex-wrap:wrap;gap:10px 18px}"
        + ".dw-period-bar.dw-period-all{background:#f8fafc;border-color:#e2e8f0}"
        + ".dw-period-main{flex:1 1 240px;min-width:0}"
        + ".dw-period-bar-lbl{font-size:13px;font-weight:600;color:#633806}"
        + ".dw-period-bar-range{font-size:11px;color:#92400e;overflow-wrap:break-word}"
        + ".dw-period-bar-note{font-size:11px;color:#92400e;font-weight:500;margin-top:2px}"
        + ".dw-period-all .dw-period-bar-lbl{color:#374151}"
        + ".dw-period-all .dw-period-bar-range,.dw-period-all .dw-period-bar-note{color:#64748b}"
        + ".dw-period-ctl{display:flex;gap:8px;flex:1 1 264px;max-width:340px;min-width:0}"
        + ".dw-df{display:flex;flex-direction:column;flex:1 1 0;min-width:0;margin:0;"
        +   "background:#fff;border:1px solid #e2e8f0;border-radius:8px;"
        +   "padding:3px 10px 4px;cursor:text;"
        +   "transition:border-color .15s,box-shadow .15s}"
        + ".dw-df:focus-within{border-color:#F59E0B;box-shadow:0 0 0 3px rgba(245,158,11,.22)}"
        + ".dw-df span{font-size:9px;font-weight:600;text-transform:uppercase;"
        +   "letter-spacing:.06em;color:#94a3b8;line-height:1.5}"
        + ".dw-df input{border:none;background:transparent;font-size:13px;font-weight:600;"
        +   "color:#374151;outline:none;font-family:inherit;padding:0;margin:0;"
        +   "width:100%;min-width:0;min-height:24px}"

        // ── Section heading ───────────────────────────────────
        + ".dw-sh{display:flex;align-items:center;gap:8px;margin:22px 0 10px}"
        + ".dw-sl{font-size:10px;font-weight:500;text-transform:uppercase;"
        +   "letter-spacing:.08em;color:#94a3b8;min-width:0;line-height:1.7}"
        + ".dw-sl-tag{display:inline-block;font-size:9px;font-weight:600;text-transform:uppercase;"
        +   "letter-spacing:.06em;color:#639922;background:#EAF3DE;border-radius:4px;"
        +   "padding:1px 6px;margin-left:4px;white-space:nowrap;line-height:1.5}"
        + ".dw-sl-line{flex:1 1 16px;min-width:16px;height:0.5px;background:#e2e8f0}"

        // ── Grids: one column first, more as the page gets wider ──
        + ".dw-g3{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin-bottom:14px}"
        + ".dw-g2{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-bottom:14px}"
        + ".dw-g2>*,.dw-g3>*{min-width:0}"

        // ── KPI tile ──────────────────────────────────────────
        + ".dw-kpi{background:#fff;border:0.5px solid #e2e8f0;border-radius:12px;"
        +   "padding:15px 17px;position:relative;cursor:default;"
        +   "display:flex;flex-direction:column;"
        +   "transition:transform .18s,box-shadow .18s,border-color .2s}"
        + ".dw-kpi::before{content:'';position:absolute;top:0;left:0;right:0;"
        +   "height:3px;border-radius:12px 12px 0 0}"
        + ".dw-kpi.kg::before{background:#639922}.dw-kpi.kg .dw-kv{color:#27500A}"
        + ".dw-kpi.kb::before{background:#378ADD}.dw-kpi.kb .dw-kv{color:#0C447C}"
        + ".dw-kpi.kt::before{background:#1D9E75}.dw-kpi.kt .dw-kv{color:#085041}"
        + ".dw-kpi.ka::before{background:#BA7517}.dw-kpi.ka .dw-kv{color:#633806}"
        + ".dw-kpi.kp::before{background:#7F77DD}.dw-kpi.kp .dw-kv{color:#3C3489}"
        + ".dw-kpi.kc::before{background:#D85A30}.dw-kpi.kc .dw-kv{color:#712B13}"
        + ".dw-kl{font-size:11px;font-weight:500;color:#64748b;margin-bottom:4px;"
        +   "overflow-wrap:break-word}"
        // One line, never cut: _dw_fit_numbers() shrinks a value that is too long
        + ".dw-kv{font-size:26px;font-weight:500;line-height:1.1;white-space:nowrap;"
        +   "font-variant-numeric:tabular-nums;margin-bottom:4px}"
        + ".dw-ktr{font-size:10px;font-weight:500;margin-bottom:4px}"
        + ".dw-t-up{color:#27500A}.dw-t-dn{color:#791F1F}.dw-t-fl{color:#94a3b8}"
        + ".dw-t-inv-up{color:#791F1F}.dw-t-inv-dn{color:#27500A}"
        + ".dw-knote{font-size:9px;font-weight:500;color:#BA7517;background:#FAEEDA;"
        +   "border-radius:4px;padding:1px 6px;align-self:flex-start;max-width:100%;"
        +   "overflow-wrap:break-word;margin-bottom:5px}"
        + ".dw-ks{font-size:10px;color:#94a3b8;margin-bottom:8px;line-height:1.45;"
        +   "overflow-wrap:break-word}"
        + ".dw-bar{height:3px;border-radius:999px;background:#e2e8f0}"
        + ".dw-kpi>.dw-bar{margin-top:auto}"      // bars line up along the bottom of a row
        + ".dw-barf{height:100%;border-radius:999px;transition:width 1.1s ease;width:0}"

        // ── Card. A size container: its contents follow its own width ──
        + ".dw-card{background:#fff;border:0.5px solid #e2e8f0;border-radius:12px;"
        +   "padding:16px 18px;container-type:inline-size;container-name:dwc;"
        +   "transition:box-shadow .18s}"
        + ".dw-ct{font-size:13px;font-weight:500;color:#111;margin-bottom:2px}"
        + ".dw-cs{font-size:11px;color:#94a3b8;margin-bottom:12px;overflow-wrap:break-word}"
        + ".dw-stc{background:#f8fafc;border:0.5px solid #e2e8f0;border-radius:10px;"
        +   "padding:12px 14px;transition:transform .15s}"
        + ".dw-stl{font-size:10px;font-weight:500;text-transform:uppercase;"
        +   "letter-spacing:.05em;color:#94a3b8;margin-bottom:5px;line-height:1.7}"
        + ".dw-stv{font-size:13px;font-weight:500;color:#111;margin-bottom:2px;"
        +   "overflow-wrap:break-word}"
        + ".dw-sts{font-size:10px;color:#94a3b8;margin-bottom:6px}"
        + ".dw-pair{display:flex;justify-content:space-between;align-items:center;gap:10px}"
        + ".dw-pair>:first-child{min-width:0}"
        + ".dw-pair>:last-child{flex-shrink:0;white-space:nowrap}"

        // ── Tax blocks (offline) ──────────────────────────────
        + ".dw-tax-row{display:flex;justify-content:space-between;align-items:center;gap:10px;"
        +   "padding:6px 0;border-bottom:0.5px solid #e2e8f0}"
        + ".dw-tax-row:last-of-type{border-bottom:none}"
        + ".dw-tax-lbl{display:flex;align-items:center;gap:7px;font-size:11px;color:#64748b}"
        + ".dw-tax-dot{width:9px;height:9px;border-radius:2px;flex-shrink:0}"
        + ".dw-tax-val{font-size:12px;font-weight:500;white-space:nowrap}"
        + ".dw-tds-row{display:flex;justify-content:space-between;align-items:center;gap:10px;"
        +   "background:#FCEBEB;border-radius:6px;padding:6px 10px;margin:6px 0}"
        + ".dw-net-row{display:flex;justify-content:space-between;align-items:center;gap:10px;"
        +   "background:#EAF3DE;border-radius:6px;padding:8px 10px;margin-top:8px}"
        + ".dw-tax-tot{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));"
        +   "gap:12px 8px;margin-top:12px;padding-top:12px;border-top:0.5px solid #e2e8f0}"
        + ".dw-tax-tot>div{text-align:center;min-width:0}"

        // ── Doughnut + legend. The legend keeps a readable width; when the
        //    card cannot give it that, it moves under the doughnut. ──────
        + ".dw-donut{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;"
        +   "gap:14px 18px}"
        + ".dw-donut-chart{width:140px;height:140px;flex:0 0 140px;position:relative}"
        + ".dw-donut-legend{flex:1 1 170px;min-width:min(100%,170px)}"
        + ".dw-leg-row{display:flex;align-items:flex-start;gap:8px;margin-bottom:6px}"
        + ".dw-leg-row:last-child{margin-bottom:0}"
        + ".dw-leg-dot{width:9px;height:9px;border-radius:2px;flex-shrink:0;margin-top:3px}"
        + ".dw-leg-lbl{font-size:11px;color:#64748b;flex:1 1 auto;min-width:0;"
        +   "overflow-wrap:break-word;line-height:1.35}"
        + ".dw-leg-val{font-size:11px;font-weight:500;color:#111;flex-shrink:0;"
        +   "font-variant-numeric:tabular-nums}"

        // ── Order value buckets and state bars ────────────────
        + ".dw-bkt{margin-bottom:10px}"
        + ".dw-bkt-track{height:8px;border-radius:4px;background:#e2e8f0}"
        + ".dw-bkt-fill{height:100%;border-radius:4px;width:0;transition:width 1.1s ease}"
        + ".dw-hbar-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}"
        + ".dw-hbar-lbl{font-size:10px;color:#94a3b8;width:clamp(76px,30%,120px);flex-shrink:0;"
        +   "text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"
        + ".dw-hbar-track{flex:1;min-width:0;height:16px;border-radius:4px;background:#f1f5f9;overflow:hidden}"
        + ".dw-hbar-fill{height:100%;border-radius:4px;transition:width 1s ease;width:0;"
        +   "display:flex;align-items:center;justify-content:flex-end;padding-right:5px}"
        + ".dw-hbar-outer{font-size:10px;font-weight:500;color:#555;min-width:20px}"

        // ── Ranked list. Narrow card: name on its own line, bar and
        //    figures under it. Wide card: one line (C_RANK). ──────────
        + ".dw-srow,.dw-srow-hd{display:grid;grid-template-columns:minmax(0,1fr) auto auto;"
        +   "gap:4px 10px;align-items:center}"
        + ".dw-srow{grid-template-areas:'name name name' 'bar cnt val';padding:8px 0;"
        +   "border-bottom:0.5px solid #e2e8f0}"
        + ".dw-srow:last-child{border-bottom:none}"
        + ".dw-srow-hd{grid-template-areas:'name cnt val';padding:5px 0;"
        +   "border-bottom:0.5px solid #e2e8f0;margin-bottom:2px}"
        + ".dw-srow-hd span{font-size:10px;font-weight:500;color:#94a3b8}"
        + ".dw-srow-hd .dw-h-bar{grid-area:bar;display:none}"
        + ".dw-srow-hd .dw-h-name{grid-area:name}"
        + ".dw-srow-hd .dw-h-cnt{grid-area:cnt;min-width:22px;text-align:right}"
        + ".dw-srow-hd .dw-h-val{grid-area:val;min-width:66px;text-align:right}"
        + ".dw-sn{grid-area:name;font-size:12px;color:#111;min-width:0;line-height:1.35;"
        +   "overflow-wrap:break-word}"
        + ".dw-sc{grid-area:cnt;font-size:10px;font-weight:500;color:#555;min-width:22px;text-align:right}"
        + ".dw-sv{grid-area:val;font-size:11px;color:#27500A;min-width:66px;text-align:right;white-space:nowrap}"
        + ".dw-sbw{grid-area:bar;min-width:32px;height:4px;border-radius:999px;background:#e2e8f0}"
        + ".dw-sbf{height:100%;border-radius:999px;transition:width 1.1s ease;width:0}"

        // ── Recent orders. Narrow card: two lines per order.
        //    Wide card: the five-column table (C_FEED). ───────────────
        + ".dw-feed-hd{display:none;padding:6px 0;border-bottom:0.5px solid #e2e8f0;margin-bottom:4px}"
        + ".dw-feed-hd span{font-size:10px;font-weight:500;color:#94a3b8;"
        +   "text-transform:uppercase;letter-spacing:.04em}"
        + ".dw-frow{padding:9px 0;border-bottom:0.5px solid #e2e8f0;"
        +   "transition:background .12s;border-radius:4px}"
        + ".dw-frow:last-child{border-bottom:none}"
        + ".dw-fline{display:flex;align-items:center;gap:12px}"
        + ".dw-fline+.dw-fline{margin-top:4px}"
        + ".dw-oid{grid-area:id;font-size:12px;font-weight:500;overflow:hidden;"
        +   "text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}"
        + ".dw-fcust{grid-area:cust;font-size:12px;color:#111;overflow:hidden;"
        +   "text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}"
        + ".dw-fdate{grid-area:date;font-size:11px;color:#94a3b8;white-space:nowrap;flex-shrink:0}"
        + ".dw-fdate-2{display:none}"
        // Very small phone: three lines. Order number and amount, then the
        // customer on a line of their own, then date and status.
        + "@container dwc (max-width:269.98px){"
        +   ".dw-fline{flex-wrap:wrap;row-gap:3px}"
        +   ".dw-fline .dw-fdate{display:none}"
        +   ".dw-fline .dw-fcust{flex:1 1 100%}"
        +   ".dw-fline .dw-fdate-2{display:block;margin-right:auto}"
        + "}"
        + ".dw-famt{grid-area:amt;font-size:12px;font-weight:500;color:#27500A;"
        +   "white-space:nowrap;flex-shrink:0;min-width:58px;text-align:right}"
        + ".dw-fbadge{grid-area:badge;flex-shrink:0;text-align:right}"
        + ".dw-badge{font-size:10px;font-weight:500;padding:1px 7px;border-radius:999px;"
        +   "display:inline-block;white-space:nowrap}"
        + ".db-sh{background:#E1F5EE;color:#085041}"
        + ".db-pr{background:#E6F1FB;color:#0C447C}"
        + ".db-pe{background:#FAEEDA;color:#633806}"
        + ".db-oh{background:#F1EFE8;color:#444441}"
        + ".db-rf{background:#EEEDFE;color:#3C3489}"
        + ".db-cn{background:#FCEBEB;color:#791F1F}"
        + ".db-cp{background:#EAF3DE;color:#27500A}"
        + ".db-tb{background:#E6F1FB;color:#0C447C}"
        + ".db-td{background:#FAEEDA;color:#633806}"

        // ── Pipeline. Narrow card: stages wrap into rows, arrows hidden.
        //    Wide card: one row with arrows (C_PIPE). ────────────────
        + ".dw-pipe{display:grid;grid-template-columns:repeat(auto-fit,minmax(74px,1fr));"
        +   "gap:6px;margin:12px 0 14px}"
        + ".dw-ps{text-align:center;min-width:0}"
        + ".dw-pb{border-radius:10px;padding:11px 4px;height:100%;"
        +   "transition:transform .15s,box-shadow .15s;cursor:default}"
        + ".dw-pn{font-size:20px;font-weight:500;line-height:1;margin-bottom:3px;"
        +   "font-variant-numeric:tabular-nums}"
        + ".dw-pl{font-size:9px;font-weight:500;text-transform:uppercase;letter-spacing:.04em;"
        +   "overflow-wrap:break-word}"
        + ".dw-pa{display:none;width:14px;flex-shrink:0;align-items:center;justify-content:center}"
        + ".dw-fbar{background:#f8fafc;border-radius:8px;padding:10px 14px;margin-bottom:8px}"
        + ".dw-fbar:last-child{margin-bottom:0}"
        + ".dw-fbar-hd{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:4px}"
        + ".dw-fbar-lbl{font-size:11px;font-weight:500;color:#64748b;min-width:0;overflow-wrap:break-word}"
        + ".dw-fbar-pct{font-size:13px;font-weight:500;flex-shrink:0;white-space:nowrap}"
        + ".dw-fbar-track{height:6px;border-radius:999px;background:#e2e8f0}"
        + ".dw-fbar-fill{height:100%;border-radius:999px;transition:width 1.2s ease;width:0}"

        // ── Customer statistics ───────────────────────────────
        + ".dw-csg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:14px}"
        + ".dw-cst{background:#f8fafc;border-radius:10px;padding:12px 6px;"
        +   "text-align:center;min-width:0;transition:transform .15s}"
        + ".dw-csv{font-size:22px;font-weight:500;margin-bottom:3px;font-variant-numeric:tabular-nums}"
        + ".dw-csl{font-size:10px;font-weight:500;color:#94a3b8;"
        +   "text-transform:uppercase;letter-spacing:.04em;line-height:1.7}"
        + ".dw-csl .dw-period-tag{display:block;width:fit-content;margin:3px auto 0}"

        // ── Monthly tax rows (offline) ────────────────────────
        + ".dw-tax-mo-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}"
        + ".dw-tax-mo-lbl{font-size:10px;color:#94a3b8;width:44px;flex-shrink:0}"
        + ".dw-tax-seg-wrap{flex:1;min-width:0;height:14px;border-radius:4px;background:#f1f5f9;overflow:hidden;display:flex}"
        + ".dw-tds-pill{height:14px;border-radius:4px;background:#FCEBEB;border:0.5px solid #F09595;"
        +   "display:flex;align-items:center;justify-content:center;flex-shrink:0;min-width:24px;max-width:30%}"
        + ".dw-tds-inner{font-size:8px;font-weight:500;color:#791F1F;white-space:nowrap}"
        + ".dw-tax-mo-val{font-size:10px;color:#94a3b8;width:58px;text-align:right;flex-shrink:0;white-space:nowrap}"
        + ".dw-tax-key{display:flex;gap:6px 14px;flex-wrap:wrap;margin-top:10px}"
        + ".dw-tax-key span{display:flex;align-items:center;gap:4px;font-size:10px;color:#64748b}"
        + ".dw-tax-key i{width:10px;height:10px;border-radius:2px;display:inline-block}"

        + ".dw-loading{text-align:center;padding:80px 20px;font-size:14px;color:#94a3b8}"
        + ".dw-empty{text-align:center;padding:24px 0;font-size:13px;color:#94a3b8;font-style:italic}"

        // ── Wider page: more columns ──────────────────────────
        + "@container dw (min-width:420px){" + W_KPI_2 + "}"
        + "@container dw (min-width:720px){" + W_3UP   + "}"
        + "@container dw (min-width:760px){" + W_PAIRS + "}"
        // ── Wider card: the one-line / table forms ────────────
        + "@container dwc (min-width:400px){" + C_TAX4 + "}"
        + "@container dwc (min-width:440px){" + C_RANK + "}"
        + "@container dwc (min-width:520px){" + C_PIPE + "}"
        + "@container dwc (min-width:560px){" + C_FEED + "}"
        // ── Browsers without container queries: same rules by screen width ──
        + "@supports not (container-type:inline-size){"
        +   "@media (min-width:576px){" + W_KPI_2 + "}"
        +   "@media (min-width:992px){" + W_3UP + W_PAIRS + "}"
        +   "@media (min-width:1200px){" + C_TAX4 + C_RANK + C_PIPE + C_FEED + "}"
        + "}"

        // ── Lift-on-hover only where there is a real pointer ──
        + "@media (hover:hover){"
        +   ".dw-kpi:hover{transform:translateY(-4px);"
        +     "box-shadow:0 8px 22px rgba(0,0,0,.09);border-color:#bbb}"
        +   ".dw-card:hover{box-shadow:0 4px 14px rgba(0,0,0,.07)}"
        +   ".dw-stc:hover{transform:translateY(-2px)}"
        +   ".dw-cst:hover{transform:translateY(-2px)}"
        +   ".dw-frow:hover{background:#f8fafc}"
        +   ".dw-pb:hover{transform:translateY(-3px);box-shadow:0 5px 14px rgba(0,0,0,.09)}"
        + "}"

        + "@keyframes _dwIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}"
        + ".dw-kpi:nth-child(1){animation:_dwIn .4s .04s ease both}"
        + ".dw-kpi:nth-child(2){animation:_dwIn .4s .08s ease both}"
        + ".dw-kpi:nth-child(3){animation:_dwIn .4s .12s ease both}"
        + ".dw-kpi:nth-child(4){animation:_dwIn .4s .16s ease both}"
        + ".dw-kpi:nth-child(5){animation:_dwIn .4s .20s ease both}"
        + ".dw-kpi:nth-child(6){animation:_dwIn .4s .24s ease both}"
        + ".dw-card,.dw-stc{animation:_dwIn .4s .28s ease both}"
        + "@media (prefers-reduced-motion:reduce){"
        +   ".dw-kpi,.dw-card,.dw-stc{animation:none!important}"
        +   ".dw-barf,.dw-sbf,.dw-hbar-fill,.dw-fbar-fill,.dw-bkt-fill{transition:none}"
        + "}";
    document.head.appendChild(s);
}


// ================================================================
//  SHARED HELPERS
// ================================================================
var _INR = function (n) { return "₹ " + Math.round(n || 0).toLocaleString("en-IN"); };

// One colour map for every real WooCommerce status (lowercase keys)
var _WOO_COLORS = {
    "shipped":           "#27ae60",
    "delivered":         "#15803d",
    "picked up":         "#0d9488",
    "processing":        "#f39c12",
    "processing lp":     "#fb923c",
    "pending payment":   "#BA7517",
    "pending":           "#BA7517",
    "on hold":           "#888780",
    "on-hold":           "#888780",
    "cancelled":         "#e74c3c",
    "failed":            "#b91c1c",
    "trash":             "#57534e",
    "refunded":          "#8e44ad",
    "draft":             "#94a3b8",
    "quote sent":        "#7c3aed",
    "ready for pickup":  "#0ea5e9",
    "partially shipped": "#06b6d4",
    "not synced":        "#64748b"
};
function _woo_color(s) {
    return _WOO_COLORS[(s || "").toLowerCase().trim()] || "#888780";
}

function _ptag(label) {
    if (!label || label === "All Time") return "";
    return '<span class="dw-period-tag">' + label + "</span>";
}

function _sechd(lbl, periodLabel) {
    var pt = (periodLabel && periodLabel !== "All Time")
        ? ' <span class="dw-sl-tag">' + periodLabel + "</span>"
        : "";
    return '<div class="dw-sh"><span class="dw-sl">' + lbl + pt
         + '</span><div class="dw-sl-line"></div></div>';
}

var _DW_DATE_STYLE = "border:none;background:transparent;box-shadow:none;outline:none;"
    + "padding:0;margin:0;height:auto;min-height:24px;width:100%;min-width:0;"
    + "font-size:13px;font-weight:600;color:#374151;font-family:inherit";

// Active filter bar: period on the left, From / To boxes on the right.
// Always drawn (also for All Time) because it holds the date boxes.
function _period_bar(periodLabel, fd, td, mode) {
    var allTime = (!periodLabel || periodLabel === "All Time");
    var months = ["Jan","Feb","Mar","Apr","May","Jun",
                  "Jul","Aug","Sep","Oct","Nov","Dec"];
    var rangeStr = "";
    if (fd && td) {
        var fp = fd.split("-"), tp = td.split("-");
        var fStr = months[parseInt(fp[1])-1] + " " + parseInt(fp[2]) + ", " + fp[0];
        var tStr = months[parseInt(tp[1])-1] + " " + parseInt(tp[2]) + ", " + tp[0];
        rangeStr = fd === td ? fStr : fStr + " – " + tStr;
    }
    var modeNote = (mode === "offline")
        ? "ERPNext native status · drafts included"
        : "Active orders only · drafts included";
    var rangeLine = allTime
        ? "Every order is included · pick dates to filter"
        : (rangeStr ? rangeStr + " · All sections filtered to this period" : "");
    return '<div class="dw-period-bar' + (allTime ? " dw-period-all" : "") + '">'
        + '<div class="dw-period-main">'
        + '<div class="dw-period-bar-lbl">📅 Active filter: ' + (allTime ? "All Time" : periodLabel) + "</div>"
        + (rangeLine ? '<div class="dw-period-bar-range">' + rangeLine + "</div>" : "")
        + '<div class="dw-period-bar-note">' + modeNote + "</div>"
        + "</div>"
        // The look of the two boxes is set inline, as it was when they lived
        // in the header, so a desk theme that restyles every <input> or
        // <label> on the site cannot change them.
        + '<div class="dw-period-ctl">'
        + '<div class="dw-df"><span>From</span>'
        + '<input type="date" id="dw-from-date" aria-label="From date" style="' + _DW_DATE_STYLE
        + '" value="' + _dw_attr(fd || "") + '"></div>'
        + '<div class="dw-df"><span>To</span>'
        + '<input type="date" id="dw-to-date" aria-label="To date" style="' + _DW_DATE_STYLE
        + '" value="' + _dw_attr(td || "") + '"></div>'
        + "</div>"
        + "</div>";
}

// Heading row of a ranked list (same columns as _ranked_rows)
function _dw_ranked_head(nameLabel, countLabel) {
    return '<div class="dw-srow-hd">'
        + '<span class="dw-h-bar"></span>'
        + '<span class="dw-h-name">' + nameLabel + "</span>"
        + '<span class="dw-h-cnt">' + countLabel + "</span>"
        + '<span class="dw-h-val">Revenue</span>'
        + "</div>";
}

// Label on the left, figure on the right; the figure never wraps or shrinks
function _dw_pair(left, right, extraStyle) {
    return '<div class="dw-pair"' + (extraStyle ? ' style="' + extraStyle + '"' : "") + ">"
        + left + right + "</div>";
}

// Doughnut with its legend beside it, or under it when the card is narrow
function _dw_donut_block(canvasId, ariaLabel, fallbackText, legendHtml) {
    return '<div class="dw-donut">'
        + '<div class="dw-donut-chart">'
        + '<canvas id="' + canvasId + '" role="img" aria-label="' + ariaLabel + '">' + fallbackText + "</canvas></div>"
        + '<div class="dw-donut-legend">' + legendHtml + "</div></div>";
}

// One "order value" bucket row
function _dw_bucket_row(label, count, pct, color) {
    return '<div class="dw-bkt">'
        + _dw_pair('<span style="font-size:11px;color:#64748b">' + label + "</span>",
                '<span style="font-size:11px;font-weight:500;color:#111">' + (count || 0) + " orders</span>",
                "margin-bottom:3px")
        + '<div class="dw-bkt-track"><div class="dw-bkt-fill" style="background:' + color
        + '" data-w="' + pct + '"></div></div></div>';
}

function _kpi(cls, lbl, vid, val, trendHtml, note, sub, fid, fc, fw) {
    return '<div class="dw-kpi ' + cls + '">'
        + '<div class="dw-kl">' + lbl + "</div>"
        + '<div class="dw-kv" id="' + vid + '">' + val + "</div>"
        + trendHtml
        + (note ? '<div class="dw-knote">' + note + "</div>" : "")
        + '<div class="dw-ks">' + sub + "</div>"
        + '<div class="dw-bar"><div class="dw-barf" id="' + fid
        + '" style="background:' + fc + '" data-w="' + fw + '"></div></div>'
        + "</div>";
}

function _trend_html(t, inv) {
    if (!t || t.dir === "flat" || t.pct === 0)
        return '<div class="dw-ktr dw-t-fl">stable</div>';
    var up  = t.dir === "up";
    var arr = up ? "↑" : "↓";
    var cls = inv ? (up ? "dw-t-inv-up" : "dw-t-inv-dn") : (up ? "dw-t-up" : "dw-t-dn");
    return '<div class="dw-ktr ' + cls + '">' + arr + " " + t.pct + "% vs prev period</div>";
}

function _badge_online(s) {
    var k = (s || "").toLowerCase().trim();
    var c = "db-oh";
    if      (k === "shipped" || k === "partially shipped")                        c = "db-sh";
    else if (k.indexOf("processing") === 0)                                       c = "db-pr";
    else if (k.indexOf("pending") === 0)                                          c = "db-pe";
    else if (k === "on hold" || k === "on-hold" || k === "draft"
          || k === "quote sent")                                                  c = "db-oh";
    else if (k === "refunded")                                                    c = "db-rf";
    else if (k === "delivered" || k === "picked up" || k === "ready for pickup")  c = "db-cp";
    else if (k === "cancelled" || k === "failed" || k === "trash")                c = "db-cn";
    return '<span class="dw-badge ' + c + '">' + (s || "—") + "</span>";
}

function _badge_offline(s) {
    var k = (s || "").toLowerCase();
    var c = k === "completed"           ? "db-cp"
          : k === "to deliver and bill" ? "db-td"
          : k === "to bill"             ? "db-tb"
          : k === "cancelled"           ? "db-cn" : "db-oh";
    return '<span class="dw-badge ' + c + '">' + (s || "—") + "</span>";
}

function _pipe_stage(bg, tc, lc, id, val, lbl) {
    return '<div class="dw-ps"><div class="dw-pb" style="background:' + bg + '">'
        + '<div class="dw-pn" style="color:' + tc + '" id="' + id + '">' + val + "</div>"
        + '<div class="dw-pl" style="color:' + lc + '">' + lbl + "</div>"
        + "</div></div>";
}

function _arrow(down) {
    return '<div class="dw-pa"><svg width="12" height="12" viewBox="0 0 12 12" fill="none">'
        + (down
           ? '<path d="M6 2v8M3 7l3 3 3-3" stroke="#E24B4A" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'
           : '<path d="M2 6h8M7 3l3 3-3 3" stroke="#cbd5e1" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>')
        + "</svg></div>";
}

function _fbar_block(lbl, pct, color, fid, note) {
    return '<div class="dw-fbar">'
        + '<div class="dw-fbar-hd"><span class="dw-fbar-lbl">' + lbl + "</span>"
        + '<span class="dw-fbar-pct" style="color:' + color + '">' + pct + "%</span></div>"
        + (note ? '<div style="font-size:9px;color:#94a3b8;margin-bottom:3px">' + note + "</div>" : "")
        + '<div class="dw-fbar-track"><div class="dw-fbar-fill" id="' + fid
        + '" style="background:' + color + '" data-w="' + pct + '"></div></div>'
        + "</div>";
}

function _ranked_rows(items, colors, maxRev) {
    if (!items || !items.length) return '<div class="dw-empty">No data for this period</div>';
    var H = "";
    for (var i = 0; i < items.length; i++) {
        var itm = items[i];
        var pct = maxRev > 0 ? Math.round((itm.rev / maxRev) * 100) : (itm.pct || 0);
        H += '<div class="dw-srow">'
           + '<div class="dw-sbw"><div class="dw-sbf" style="background:'
           + colors[i % colors.length] + '" data-w="' + pct + '"></div></div>'
           + '<span class="dw-sn" title="' + _dw_attr(itm.name || "") + '">' + (itm.name || "—") + "</span>"
           + '<span class="dw-sc">' + (itm.qty || itm.cnt || 0) + "</span>"
           + '<span class="dw-sv">' + _INR(itm.rev || 0) + "</span>"
           + "</div>";
    }
    return H;
}

function _feed_rows(feed, badgeFn, idColor) {
    if (!feed || !feed.length) return '<div class="dw-empty">No orders in this period</div>';
    var H = "";
    for (var i = 0; i < feed.length; i++) {
        var f = feed[i];
        // Two groups: on a narrow card each group is one line; on a wide
        // card the groups dissolve (display:contents) and the five cells
        // sit in the table columns named in the stylesheet.
        H += '<div class="dw-frow">'
           + '<div class="dw-fline">'
           + '<div class="dw-oid" style="color:' + idColor + '" title="' + _dw_attr(f.name || "") + '">' + (f.name || "—") + "</div>"
           + '<div class="dw-fdate">' + (f.transaction_date || "—") + "</div>"
           + '<div class="dw-famt">'  + _INR(f.grand_total || 0) + "</div>"
           + "</div>"
           + '<div class="dw-fline">'
           + '<div class="dw-fcust" title="' + _dw_attr(f.customer || "") + '">' + (f.customer || "—") + "</div>"
           // Second copy of the date, shown only on a very small phone,
           // where the first line is kept for the order number and amount.
           + '<div class="dw-fdate dw-fdate-2" aria-hidden="true">' + (f.transaction_date || "—") + "</div>"
           + '<div class="dw-fbadge">' + badgeFn(f.status) + "</div>"
           + "</div>"
           + "</div>";
    }
    return H;
}

function _snapshot_top(stlabel, stval, stsub, barColor, periodLabel) {
    return '<div class="dw-stc">'
        + '<div class="dw-stl">' + stlabel + _ptag(periodLabel) + "</div>"
        + '<div class="dw-stv">' + stval   + "</div>"
        + '<div class="dw-sts">' + stsub   + "</div>"
        + '<div class="dw-bar"><div class="dw-barf" style="background:' + barColor + '" data-w="100"></div></div>'
        + "</div>";
}

function _customer_stats_html(sn, rateColor, periodLabel) {
    var H = '<div class="dw-csg">'
        + '<div class="dw-cst"><div class="dw-csv" style="color:#0C447C" id="dw-cs1">' + (sn.unique_customers || 0) + '</div><div class="dw-csl">Unique' + _ptag(periodLabel) + "</div></div>"
        + '<div class="dw-cst"><div class="dw-csv" style="color:#0C447C" id="dw-cs2">' + (sn.repeat_customers || 0) + '</div><div class="dw-csl">Returning' + _ptag(periodLabel) + "</div></div>"
        + '<div class="dw-cst"><div class="dw-csv" style="color:#3C3489" id="dw-cs3">' + (sn.repeat_rate || 0) + '%</div><div class="dw-csl">Repeat rate</div></div>'
        + "</div>"
        + '<div style="border-top:0.5px solid #e2e8f0;padding-top:14px">'
        + '<div style="font-size:11px;font-weight:500;color:#64748b;margin-bottom:6px">'
        + (sn.repeat_rate || 0) + "% of customers placed more than one order"
        + "</div>"
        + '<div class="dw-fbar-track"><div class="dw-fbar-fill" id="dw-rr-bar" style="background:#7F77DD" data-w="' + (sn.repeat_rate || 0) + '"></div></div>'
        + '<div style="display:flex;justify-content:space-between;margin-top:3px">'
        + '<span style="font-size:10px;color:#94a3b8">0%</span>'
        + '<span style="font-size:13px;font-weight:500;color:#3C3489">' + (sn.repeat_rate || 0) + "%</span>"
        + '<span style="font-size:10px;color:#94a3b8">100%</span>'
        + "</div>"
        + _dw_pair('<span style="font-size:11px;color:#64748b">Avg orders per customer</span>',
                '<span style="font-size:22px;font-weight:500;color:' + rateColor + '">' + (sn.avg_per_customer || 0) + "</span>",
                "margin-top:14px;padding-top:14px;border-top:0.5px solid #e2e8f0")
        + "</div>";
    return H;
}

function _pcs(base, periodLabel) {
    if (!periodLabel || periodLabel === "All Time") return base;
    return base + " · " + periodLabel;
}

function _dash_topbar(mode, kp, fd, td, periodLabel) {
    var isOnline = mode === "online";
    var chips = isOnline
        ? [["#EAF3DE","#27500A","#639922", _INR(kp.total_revenue||0)+" revenue"],
           ["#E6F1FB","#0C447C","#378ADD", (kp.ship_proc_count||0)+" active orders"],
           ["#FAEEDA","#633806","#BA7517", (kp.pending||0)+" pending payment"]]
        : [["#EAF3DE","#27500A","#639922", _INR(kp.total_revenue||0)+" revenue"],
           ["#FAEEDA","#633806","#BA7517", (kp.total_orders||0)+" orders"],
           ["#E6F1FB","#0C447C","#378ADD", (kp.pending||0)+" pending"]];

    var chipHtml = "";
    for (var i = 0; i < chips.length; i++) {
        chipHtml += '<span class="dw-chip" style="background:' + chips[i][0]
            + ';color:' + chips[i][1] + ';border-color:' + chips[i][2] + '">'
            + chips[i][3] + "</span>";
    }

    return '<div class="dw-topbar">'
        + '<div>'
        + '<div class="dw-ttl">' + (isOnline ? "WooCommerce Orders Dashboard" : "In-Clinic Orders Dashboard") + "</div>"
        + '<div class="dw-sub">' + (isOnline
            ? "TAALPLUS CHC Private Limited · taalhealthcare.com · Online orders only"
            : "TAALPLUS CHC Private Limited · In-clinic · Offline orders only") + "</div>"
        + "</div>"
        + '<div class="dw-topbar-r">'
        + '<div class="dw-toggle">'
        + '<button class="dw-tb" onclick="window._dash_switch(\'online\')"'
        + ' style="background:' + (isOnline ? "#378ADD" : "transparent")
        + ';color:'             + (isOnline ? "#fff"    : "#64748b") + '">Online</button>'
        + '<button class="dw-tb" onclick="window._dash_switch(\'offline\')"'
        + ' style="background:' + (!isOnline ? "#639922"     : "transparent")
        + ';color:'             + (!isOnline ? "#fff"         : "#64748b") + '">Offline</button>'
        + "</div>"
        + '<div class="dw-chips">' + chipHtml + "</div>"
        + "</div></div>";
}


// ================================================================
//  ONLINE HTML
// ================================================================
function _online_html(d, fd, td, periodLabel) {
    var kp = d.kpis     || {};
    var sn = d.snapshot || {};
    var ch = d.charts   || {};
    var t5 = d.top5     || {};
    var feed = d.feed   || [];
    var pl = d.pipeline || {};
    var pl_active = (periodLabel && periodLabel !== "All Time");
    var iColors = ["#D85A30","#378ADD","#7F77DD","#1D9E75","#639922","#BA7517"];
    var cColors = ["#378ADD","#1D9E75","#D85A30","#7F77DD","#BA7517"];
    var H = '<div class="dw">';

    H += _dash_topbar("online", kp, fd, td, periodLabel);
    H += _period_bar(periodLabel, fd, td, "online");

    H += '<div class="dw-notice dw-notice-b">All metrics: Online · drafts included (docstatus 0 and 1) · WooCommerce server set · '
       + 'Active = Shipped, Processing, Processing LP, Delivered, Picked up · Pending = Pending Payment'
       + (pl_active ? " · Period: <strong>" + periodLabel + "</strong>" : "")
       + "</div>";

    // S1: KPIs
    H += _sechd("Section 1: Revenue & order KPIs", periodLabel);
    H += '<div class="dw-g3 dw-kpis">';

    var revLabel = pl_active ? periodLabel + " revenue (Online)" : "Total revenue (Online)";
    H += _kpi("kg", revLabel, "dw-k1", _INR(kp.total_revenue||0),
        _trend_html(kp.month_rev_trend, false),
        "Active orders only",
        _pcs("Online · item amounts · Shipped / Processing / Processing LP / Delivered / Picked up", periodLabel),
        "dw-kf1","#639922",100);

    var card2Label = pl_active ? periodLabel + " revenue" : "This month's revenue";
    H += _kpi("kb", card2Label, "dw-k2", _INR(kp.month_revenue||0),
        _trend_html(kp.month_rev_trend, false),
        "Active orders only",
        _pcs("Active orders · " + (pl_active ? periodLabel : "current month"), periodLabel),
        "dw-kf2","#378ADD",
        kp.total_revenue>0?Math.round(kp.month_revenue/kp.total_revenue*100):0);

    H += _kpi("kt","Average order value","dw-k3",_INR(kp.avg_order_value||0),
        _trend_html({dir:"flat",pct:0},false),
        "Active orders only",
        _pcs("SUM(item amounts) ÷ active order count", periodLabel),
        "dw-kf3","#1D9E75",45);

    H += _kpi("ka","Pending delivery","dw-k4",String(kp.pending||0),
        _trend_html({dir:"flat",pct:0},true),
        "woocommerce_status = Pending Payment",
        _pcs("Online · Pending Payment", periodLabel),
        "dw-kf4","#BA7517",
        kp.total_orders>0?Math.round((kp.pending||0)/kp.total_orders*100):0);

    var todayLabel = pl_active ? "Orders in period" : "Orders today";
    H += _kpi("kp", todayLabel, "dw-k5",
        String(pl_active ? (kp.ship_proc_count||0) : (kp.today_orders||0)),
        _trend_html(pl_active?{dir:"flat",pct:0}:kp.today_trend, false),
        pl_active ? "Active orders · " + periodLabel : "Active orders only",
        pl_active
            ? "All active orders in selected period"
            : "transaction_date = " + frappe.datetime.get_today() + " · Online · Active",
        "dw-kf5","#7F77DD",2);

    H += _kpi("kc","Cancelled orders","dw-k6",String(kp.cancelled||0),
        _trend_html({dir:"flat",pct:0},true),
        "Online orders only",
        _pcs("woocommerce_status = Cancelled · Online", periodLabel),
        "dw-kf6","#D85A30",
        kp.total_orders>0?Math.round((kp.cancelled||0)/kp.total_orders*100):0);

    H += "</div>";

    // S2: Snapshot
    H += _sechd("Section 2: Snapshot summary", periodLabel);
    H += '<div class="dw-g3 dw-snap">';

    var tcSub = (sn.top_cust_cnt||0) + " orders · " + _INR(sn.top_cust_rev||0);
    if ((sn.top_customer||"").indexOf(" & ") !== -1) {
        tcSub = "Tied · " + tcSub;
    }
    H += _snapshot_top("Top customer", (sn.top_customer||"—"), tcSub, "#378ADD", periodLabel);

    H += _snapshot_top("Top item by revenue",
        (sn.top_item||"—"),
        (sn.top_item_qty||0)+" units · "+_INR(sn.top_item_rev||0),
        "#1D9E75", periodLabel);

    var fs  = kp.fulfil_shipped||0, fsp = kp.fulfil_ship_proc||0;
    H += '<div class="dw-stc"><div class="dw-stl">Fulfillment rates ' + _ptag(periodLabel) + "</div>"
       + '<div style="margin-bottom:10px">'
       + _dw_pair('<span style="font-size:10px;color:#64748b">Shipped + Delivered</span>',
               '<span style="font-size:12px;font-weight:500;color:#085041">' + fs + "%</span>",
               "margin-bottom:4px")
       + '<div class="dw-bar"><div class="dw-barf" style="background:#1D9E75" data-w="' + fs + '"></div></div></div>'
       + '<div>'
       + _dw_pair('<span style="font-size:10px;color:#64748b">All active (+ Processing)</span>',
               '<span style="font-size:12px;font-weight:500;color:#0C447C">' + fsp + "%</span>",
               "margin-bottom:4px")
       + '<div class="dw-bar"><div class="dw-barf" style="background:#378ADD" data-w="' + fsp + '"></div></div></div>'
       + ((fs===fsp&&fsp>0)?'<div style="font-size:9px;color:#94a3b8;margin-top:6px;font-style:italic">Equal: no Processing orders in this period</div>':"")
       + "</div>";
    H += "</div>";

    // S3: Doughnuts
    H += _sechd("Section 3: Status & payment distribution", periodLabel);
    H += '<div class="dw-g2">';
    var ws=ch.woo_status||{},wsl=ws.labels||[],wsv=(ws.datasets&&ws.datasets[0]&&ws.datasets[0].values)||[];
    var stLeg="";for(var i=0;i<wsl.length;i++){stLeg+='<div class="dw-leg-row"><span class="dw-leg-dot" style="background:'+_woo_color(wsl[i])+'"></span><span class="dw-leg-lbl">'+wsl[i]+'</span><span class="dw-leg-val">'+(wsv[i]||0)+'</span></div>';}
    H += '<div class="dw-card"><div class="dw-ct">WooCommerce order status ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online orders · all statuses · woocommerce_status", periodLabel) + "</div>"
       + _dw_donut_block("dw-ch1", "Status doughnut", "Status", stLeg) + "</div>";
    var pm=ch.payment||{},pml=pm.labels||[],pmv=(pm.datasets&&pm.datasets[0]&&pm.datasets[0].values)||[];
    var pmC=["#378ADD","#7F77DD","#D85A30","#888780","#639922","#D4537E"];
    var pmLeg="";for(var j=0;j<pml.length;j++){pmLeg+='<div class="dw-leg-row"><span class="dw-leg-dot" style="background:'+pmC[j%pmC.length]+'"></span><span class="dw-leg-lbl">'+pml[j]+'</span><span class="dw-leg-val">'+(pmv[j]||0)+'</span></div>';}
    H += '<div class="dw-card"><div class="dw-ct">Payment method ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · woocommerce_payment_method", periodLabel) + "</div>"
       + _dw_donut_block("dw-ch2", "Payment doughnut", "Payment", pmLeg) + "</div>";
    H += "</div>";

    // S4: Order value + Top states
    H += _sechd("Section 4: Order value distribution & top states", periodLabel);
    H += '<div class="dw-g2">';
    var ob=ch.order_buckets||{},obl=ob.labels||[],obv=(ob.datasets&&ob.datasets[0]&&ob.datasets[0].values)||[],obr=ob.revenue||[];
    var obMax=Math.max.apply(null,obv)||1;var obC=["#D4537E","#378ADD","#639922","#7F77DD","#D85A30"];
    var bktH="";for(var bi=0;bi<obl.length;bi++){var bp=Math.round((obv[bi]/obMax)*100);bktH+=_dw_bucket_row(obl[bi],obv[bi],bp,obC[bi%obC.length]);}
    var mbIdx=obv.indexOf(Math.max.apply(null,obv));
    H += '<div class="dw-card"><div class="dw-ct">Order value distribution ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · base_net_total buckets", periodLabel) + "</div>"
       + bktH
       + _dw_pair('<span style="font-size:10px;color:#94a3b8">Most orders in</span>',
               '<span style="font-size:12px;font-weight:500;color:#639922">'+(obl[mbIdx]||"")+'</span>',
               "margin-top:10px;padding-top:10px;border-top:0.5px solid #e2e8f0") + "</div>";
    var ts=ch.top_states||{},tsl=ts.labels||[],tsv=(ts.datasets&&ts.datasets[0]&&ts.datasets[0].values)||[],tsr=ts.revenue||[];
    var tsMax=Math.max.apply(null,tsv)||1;var tsC=["#378ADD","#1D9E75","#7F77DD","#D85A30","#639922","#BA7517","#D4537E","#888780"];
    var stateH="";for(var si=0;si<tsl.length;si++){var sp=Math.round((tsv[si]/tsMax)*100);stateH+='<div class="dw-hbar-row"><span class="dw-hbar-lbl" title="'+_dw_attr(tsl[si]||"")+'">'+tsl[si]+'</span><div class="dw-hbar-track"><div class="dw-hbar-fill" style="background:'+tsC[si%tsC.length]+'" data-w="'+sp+'">'+(sp>25?'<span style="font-size:9px;font-weight:500;color:#fff">'+(tsv[si]||0)+'</span>':'')+'</div></div>'+(sp<=25?'<span class="dw-hbar-outer">'+(tsv[si]||0)+'</span>':'')+'</div>';}
    if(!stateH)stateH='<div class="dw-empty">No state data for this period</div>';
    H += '<div class="dw-card"><div class="dw-ct">Top states by order count ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · Address state", periodLabel) + "</div>"
       + stateH+'</div>';
    H += "</div>";

    // S5: Trends
    H += _sechd("Section 5: Revenue & order volume trends", periodLabel);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Revenue trend ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · item amounts by period", periodLabel) + "</div>"
       + '<div style="position:relative;height:200px"><canvas id="dw-ch3" role="img" aria-label="Revenue trend">Revenue</canvas></div></div>';
    H += '<div class="dw-card"><div class="dw-ct">Order volume ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · grouped by period", periodLabel) + "</div>"
       + '<div style="position:relative;height:200px"><canvas id="dw-ch4" role="img" aria-label="Order volume">Orders</canvas></div></div>';
    H += "</div>";

    // S6: Top items + customers
    H += _sechd("Section 6: Top items & top customers", periodLabel);
    H += '<div class="dw-g2">';
    var items=t5.items||[],im=items.length>0?(items[0].rev||1):1;
    H += '<div class="dw-card"><div class="dw-ct">Top items by revenue ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · item amounts", periodLabel) + "</div>"
       + _dw_ranked_head("Item", "Qty")
       + _ranked_rows(items, iColors, im) + "</div>";
    var custs=t5.customers||[],cm=custs.length>0?(custs[0].rev||1):1;
    H += '<div class="dw-card"><div class="dw-ct">Top customers by revenue ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders · item amounts", periodLabel) + "</div>"
       + _dw_ranked_head("Customer", "Ord")
       + _ranked_rows(custs, cColors, cm) + "</div>";
    H += "</div>";

    // S7: Recent orders
    H += _sechd("Section 7: Recent orders", periodLabel);
    H += '<div class="dw-card" style="margin-bottom:14px">'
       + '<div class="dw-ct">Recent orders ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Last 8 Online Sales Orders · all statuses · newest first", periodLabel) + "</div>"
       + '<div class="dw-feed-hd"><span>Order ID</span><span>Customer</span><span>Date</span><span>Amount</span><span>Status</span></div>'
       + _feed_rows(feed, _badge_online, "#0C447C") + "</div>";

    // S8: Pipeline + customer stats
    H += _sechd("Section 8: Order pipeline & customer statistics", periodLabel);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">WooCommerce order pipeline ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · woocommerce_status stages · Cancelled includes Trash · Refunded includes Failed", periodLabel) + "</div>"
       + '<div class="dw-pipe">'
       + _pipe_stage("#FAEEDA","#633806","#854F0B","dw-pp1",pl.pending||0,"Pending") + _arrow(false)
       + _pipe_stage("#F1EFE8","#444441","#5F5E5A","dw-pp2",pl.on_hold||0,"On Hold") + _arrow(false)
       + _pipe_stage("#E6F1FB","#0C447C","#185FA5","dw-pp3",pl.processing||0,"Processing") + _arrow(false)
       + _pipe_stage("#E1F5EE","#085041","#0F6E56","dw-pp4",pl.shipped||0,"Shipped") + _arrow(false)
       + _pipe_stage("#EAF3DE","#27500A","#3B6D11","dw-pp5",pl.delivered||0,"Delivered") + _arrow(true)
       + _pipe_stage("#EEEDFE","#3C3489","#534AB7","dw-pp6",pl.refunded||0,"Refunded") + _arrow(true)
       + _pipe_stage("#FCEBEB","#791F1F","#A32D2D","dw-pp7",pl.cancelled||0,"Cancelled")
       + "</div>"
       + _fbar_block("Fulfilled rate: Shipped + Delivered ÷ Total" + (pl_active?" · "+periodLabel:""), pl.fulfil_shipped||0, "#1D9E75","dw-fb1",null)
       + _fbar_block("Active rate: Fulfilled + Processing ÷ Total" + (pl_active?" · "+periodLabel:""), pl.fulfil_ship_proc||0, "#378ADD","dw-fb2",
           (pl.fulfil_shipped===pl.fulfil_ship_proc&&pl.fulfil_shipped>0)
               ? "Equal: no Processing orders in this period" : null)
       + "</div>";
    H += '<div class="dw-card"><div class="dw-ct">Customer statistics ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Online · Active orders", periodLabel) + "</div>"
       + _customer_stats_html(sn, "#0C447C", periodLabel) + "</div>";
    H += "</div>";
    H += "</div>";
    return H;
}


// ================================================================
//  OFFLINE HTML
// ================================================================
function _offline_html(d, fd, td, periodLabel) {
    var kp = d.kpis     || {};
    var sn = d.snapshot || {};
    var ch = d.charts   || {};
    var t5 = d.top5     || {};
    var feed = d.feed   || [];
    var pl = d.pipeline || {};
    var pl_active = (periodLabel && periodLabel !== "All Time");
    var iColors = ["#D85A30","#378ADD","#7F77DD","#1D9E75","#639922","#BA7517"];
    var cColors = ["#639922","#378ADD","#D85A30","#7F77DD","#BA7517"];
    var H = '<div class="dw">';

    H += _dash_topbar("offline", kp, fd, td, periodLabel);
    H += _period_bar(periodLabel, fd, td, "offline");
    H += '<div class="dw-notice dw-notice-g">All metrics: Offline · drafts included (docstatus 0 and 1) · ERPNext native status · Tax from tabSales Taxes and Charges'
       + (pl_active ? " · Period: <strong>" + periodLabel + "</strong>" : "") + "</div>";

    H += _sechd("Section 1: Revenue & order KPIs", periodLabel);
    H += '<div class="dw-g3 dw-kpis">';
    var revLbl2 = pl_active ? periodLabel + " revenue (Offline)" : "Total revenue (Offline)";
    H += _kpi("kg",revLbl2,"dw-k1",_INR(kp.total_revenue||0),_trend_html(kp.month_rev_trend,false),null,_pcs("SUM(base_net_total) · Offline Sales Orders",periodLabel),"dw-kf1","#639922",100);
    var c2lbl2 = pl_active ? periodLabel + " revenue" : "This month's revenue";
    H += _kpi("kb",c2lbl2,"dw-k2",_INR(kp.month_revenue||0),_trend_html(kp.month_rev_trend,false),null,_pcs("Offline orders · "+(pl_active?periodLabel:"current month"),periodLabel),"dw-kf2","#378ADD",kp.total_revenue>0?Math.round(kp.month_revenue/kp.total_revenue*100):0);
    H += _kpi("kt","Average order value","dw-k3",_INR(kp.avg_order_value||0),_trend_html({dir:"flat",pct:0},false),null,_pcs("base_net_total ÷ total Offline orders",periodLabel),"dw-kf3","#1D9E75",55);
    H += _kpi("ka","Pending delivery","dw-k4",String(kp.pending||0),_trend_html({dir:"flat",pct:0},true),null,_pcs("status = To Deliver and Bill · Offline",periodLabel),"dw-kf4","#BA7517",kp.total_orders>0?Math.round((kp.pending||0)/kp.total_orders*100):0);
    var kp5lbl2 = pl_active ? "Orders in period" : "Orders today";
    H += _kpi("kp",kp5lbl2,"dw-k5",String(pl_active?(kp.total_orders||0):(kp.today_orders||0)),_trend_html(pl_active?{dir:"flat",pct:0}:kp.today_trend,false),null,_pcs(pl_active?"All Offline orders in period":"transaction_date = "+frappe.datetime.get_today(),periodLabel),"dw-kf5","#7F77DD",5);
    H += _kpi("kc","Cancelled orders","dw-k6",String(kp.cancelled||0),_trend_html({dir:"flat",pct:0},true),null,_pcs("status = Cancelled · Offline",periodLabel),"dw-kf6","#D85A30",kp.total_orders>0?Math.round((kp.cancelled||0)/kp.total_orders*100):0);
    H += "</div>";

    H += _sechd("Section 2: Snapshot summary", periodLabel);
    H += '<div class="dw-g3 dw-snap">';

    var tcSub2 = (sn.top_cust_cnt||0) + " Offline orders · " + _INR(sn.top_cust_rev||0);
    if ((sn.top_customer||"").indexOf(" & ") !== -1) {
        tcSub2 = "Tied · " + tcSub2;
    }
    H += _snapshot_top("Top customer", (sn.top_customer||"—"), tcSub2, "#639922", periodLabel);

    H += _snapshot_top("Top item by revenue",(sn.top_item||"—"),(sn.top_item_qty||0)+" units · "+_INR(sn.top_item_rev||0),"#D85A30",periodLabel);
    var sg=sn.tax_sgst||0,cg=sn.tax_cgst||0,ig=sn.tax_igst||0,tds=sn.tax_tds||0,gross=sn.tax_gross||0,net=sn.tax_net||0;
    var hasAnyTax=(sg+cg+ig)>0;
    var taxBody="";
    taxBody+='<div class="dw-tax-row"><span class="dw-tax-lbl"><span class="dw-tax-dot" style="background:#1D9E75"></span>SGST</span><span class="dw-tax-val" style="color:#085041">'+_INR(sg)+"</span></div>";
    taxBody+='<div class="dw-tax-row"><span class="dw-tax-lbl"><span class="dw-tax-dot" style="background:#378ADD"></span>CGST</span><span class="dw-tax-val" style="color:#0C447C">'+_INR(cg)+"</span></div>";
    taxBody+='<div class="dw-tax-row"><span class="dw-tax-lbl"><span class="dw-tax-dot" style="background:#7F77DD"></span>IGST</span><span class="dw-tax-val" style="color:#3C3489">'+_INR(ig)+"</span></div>";
    taxBody+='<div class="dw-tds-row"><span style="display:flex;align-items:center;gap:7px;font-size:11px;color:#791F1F"><span style="width:9px;height:9px;border-radius:2px;background:#E24B4A;flex-shrink:0"></span>TDS deducted</span><span style="font-size:12px;font-weight:500;color:#791F1F;white-space:nowrap">- '+_INR(tds)+"</span></div>";
    if(!hasAnyTax)taxBody+='<div style="font-size:9px;color:#BA7517;background:#FAEEDA;border-radius:4px;padding:2px 7px;margin:4px 0;display:inline-block">GST exempt · HSN 30049099</div>';
    taxBody+=_dw_pair('<span style="font-size:10px;color:#64748b">Gross tax collected</span>','<span style="font-size:11px;font-weight:500;color:#111">'+_INR(gross)+"</span>","padding:5px 0;border-top:0.5px solid #e2e8f0;margin-top:4px");
    taxBody+='<div class="dw-net-row"><span style="font-size:11px;font-weight:500;color:#27500A">Net tax retained</span><span style="font-size:14px;font-weight:500;color:#27500A;white-space:nowrap">'+_INR(net)+"</span></div>";
    H += '<div class="dw-stc"><div class="dw-stl">Tax collected ' + _ptag(periodLabel) + "</div>" + taxBody + "</div>";
    H += "</div>";

    H += _sechd("Section 3: Order status & tax breakdown", periodLabel);
    H += '<div class="dw-g2">';
    var st=ch.status||{},stl=st.labels||[],stv=(st.datasets&&st.datasets[0]&&st.datasets[0].values)||[];
    var offStC={"Completed":"#27ae60","To Deliver and Bill":"#f39c12","To Bill":"#2490ef","Cancelled":"#e74c3c","Draft":"#888780"};
    var stLeg2="";for(var k=0;k<stl.length;k++){stLeg2+='<div class="dw-leg-row"><span class="dw-leg-dot" style="background:'+(offStC[stl[k]]||"#888")+'"></span><span class="dw-leg-lbl">'+stl[k]+'</span><span class="dw-leg-val">'+(stv[k]||0)+'</span></div>';}
    H += '<div class="dw-card"><div class="dw-ct">Order status distribution ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline orders · ERPNext status field", periodLabel) + "</div>"
       + _dw_donut_block("dw-ch1", "Status doughnut", "Status", stLeg2) + "</div>";
    var taxMonths=ch.tax_monthly||[];var taxMax=0;
    for(var tm=0;tm<taxMonths.length;tm++){var tg=(taxMonths[tm].sgst||0)+(taxMonths[tm].cgst||0)+(taxMonths[tm].igst||0);if(tg>taxMax)taxMax=tg;}
    var taxRows="";
    for(var ti2=0;ti2<taxMonths.length;ti2++){
        var m=taxMonths[ti2];var mg=(m.sgst||0)+(m.cgst||0)+(m.igst||0);
        var sw2=taxMax>0?Math.round((m.sgst||0)/taxMax*100):0;
        var cw2=taxMax>0?Math.round((m.cgst||0)/taxMax*100):0;
        var iw2=taxMax>0?Math.round((m.igst||0)/taxMax*100):0;
        var dw2=taxMax>0?Math.round((m.tds||0)/taxMax*40):0;
        taxRows+='<div class="dw-tax-mo-row"><span class="dw-tax-mo-lbl">'+m.mo+'</span>'
            +'<div class="dw-tax-seg-wrap">'
            +'<div style="height:100%;background:#1D9E75;width:0;transition:width 1s ease" data-w="'+sw2+'"></div>'
            +'<div style="height:100%;background:#378ADD;width:0;transition:width 1s ease" data-w="'+cw2+'"></div>'
            +'<div style="height:100%;background:#7F77DD;width:0;transition:width 1s ease" data-w="'+iw2+'"></div>'
            +'</div><div class="dw-tds-pill" style="width:'+Math.max(dw2*2,24)+'px"><span class="dw-tds-inner">-'+Math.round((m.tds||0)/1000*10)/10+'K</span></div>'
            +'<span class="dw-tax-mo-val">'+_INR(mg)+'</span></div>';
    }
    if(!taxRows)taxRows='<div class="dw-empty">No tax data · Orders may be GST exempt</div>';
    var totSg=0,totCg=0,totIg=0,totTds=0;
    for(var tx=0;tx<taxMonths.length;tx++){totSg+=taxMonths[tx].sgst||0;totCg+=taxMonths[tx].cgst||0;totIg+=taxMonths[tx].igst||0;totTds+=taxMonths[tx].tds||0;}
    H += '<div class="dw-card"><div class="dw-ct">Tax breakdown ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("SGST + CGST + IGST stacked · TDS as deduction", periodLabel) + "</div>"
       + taxRows
       + '<div class="dw-tax-key">'
       + '<span><i style="background:#1D9E75"></i>SGST</span>'
       + '<span><i style="background:#378ADD"></i>CGST</span>'
       + '<span><i style="background:#7F77DD"></i>IGST</span>'
       + '<span><i style="background:#E24B4A"></i>TDS deducted</span></div>'
       + '<div class="dw-tax-tot">'
       + '<div><div style="font-size:12px;font-weight:500;color:#085041;white-space:nowrap">'+_INR(totSg)+'</div><div style="font-size:9px;color:#94a3b8;margin-top:2px">Total SGST</div></div>'
       + '<div><div style="font-size:12px;font-weight:500;color:#0C447C;white-space:nowrap">'+_INR(totCg)+'</div><div style="font-size:9px;color:#94a3b8;margin-top:2px">Total CGST</div></div>'
       + '<div><div style="font-size:12px;font-weight:500;color:#3C3489;white-space:nowrap">'+_INR(totIg)+'</div><div style="font-size:9px;color:#94a3b8;margin-top:2px">Total IGST</div></div>'
       + '<div><div style="font-size:12px;font-weight:500;color:#791F1F;white-space:nowrap">- '+_INR(totTds)+'</div><div style="font-size:9px;color:#94a3b8;margin-top:2px">Total TDS</div></div>'
       + "</div></div>";
    H += "</div>";

    H += _sechd("Section 4: Order value distribution & top items", periodLabel);
    H += '<div class="dw-g2">';
    var ob2=ch.order_buckets||{},obl2=ob2.labels||[],obv2=(ob2.datasets&&ob2.datasets[0]&&ob2.datasets[0].values)||[];
    var obMax2=Math.max.apply(null,obv2)||1;var obC2=["#D4537E","#378ADD","#639922","#7F77DD","#D85A30"];
    var bktH2="";for(var bi2=0;bi2<obl2.length;bi2++){var bp2=Math.round((obv2[bi2]/obMax2)*100);bktH2+=_dw_bucket_row(obl2[bi2],obv2[bi2],bp2,obC2[bi2%obC2.length]);}
    var mbIdx2=obv2.indexOf(Math.max.apply(null,obv2));
    H += '<div class="dw-card"><div class="dw-ct">Order value distribution ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline orders grouped by base_net_total", periodLabel) + "</div>"
       + bktH2
       + _dw_pair('<span style="font-size:10px;color:#94a3b8">Most orders in</span>',
               '<span style="font-size:12px;font-weight:500;color:#639922">'+(obl2[mbIdx2]||"")+'</span>',
               "margin-top:10px;padding-top:10px;border-top:0.5px solid #e2e8f0") + "</div>";
    var items2=t5.items||[],im2=items2.length>0?(items2[0].rev||1):1;
    H += '<div class="dw-card"><div class="dw-ct">Top items by revenue ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline Sales Order Items · top 6", periodLabel) + "</div>"
       + _dw_ranked_head("Item", "Qty")
       + _ranked_rows(items2, iColors, im2) + "</div>";
    H += "</div>";

    H += _sechd("Section 5: Revenue & order volume trends", periodLabel);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Revenue trend ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline orders · grouped by period", periodLabel) + "</div>"
       + '<div style="position:relative;height:200px"><canvas id="dw-ch3" role="img" aria-label="Revenue">Revenue</canvas></div></div>';
    H += '<div class="dw-card"><div class="dw-ct">Order volume ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline orders · grouped by period", periodLabel) + "</div>"
       + '<div style="position:relative;height:200px"><canvas id="dw-ch4" role="img" aria-label="Orders">Orders</canvas></div></div>';
    H += "</div>";

    H += _sechd("Section 6: Top customers", periodLabel);
    var custs2=t5.customers||[],cm2=custs2.length>0?(custs2[0].rev||1):1;
    H += '<div class="dw-card" style="margin-bottom:14px"><div class="dw-ct">Top customers by revenue ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline orders only · top 5", periodLabel) + "</div>"
       + _dw_ranked_head("Customer", "Ord")
       + _ranked_rows(custs2, cColors, cm2) + "</div>";

    H += _sechd("Section 7: Recent orders", periodLabel);
    H += '<div class="dw-card" style="margin-bottom:14px"><div class="dw-ct">Recent orders ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Last 8 Offline Sales Orders · newest first", periodLabel) + "</div>"
       + '<div class="dw-feed-hd"><span>Order ID</span><span>Customer</span><span>Date</span><span>Amount</span><span>Status</span></div>'
       + _feed_rows(feed, _badge_offline, "#27500A") + "</div>";

    H += _sechd("Section 8: Order pipeline & customer statistics", periodLabel);
    H += '<div class="dw-g2">';
    var cr=pl.completion_rate||0;
    H += '<div class="dw-card"><div class="dw-ct">Offline order pipeline ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("ERPNext status stages", periodLabel) + "</div>"
       + '<div class="dw-pipe">'
       + _pipe_stage("#F1EFE8","#444441","#5F5E5A","dw-pp1",pl.draft||0,"Draft") + _arrow(false)
       + _pipe_stage("#FAEEDA","#633806","#854F0B","dw-pp2",pl.to_deliver_bill||0,"To Deliver") + _arrow(false)
       + _pipe_stage("#E6F1FB","#0C447C","#185FA5","dw-pp3",pl.to_bill||0,"To Bill") + _arrow(false)
       + _pipe_stage("#EAF3DE","#27500A","#3B6D11","dw-pp4",pl.completed||0,"Completed") + _arrow(true)
       + _pipe_stage("#FCEBEB","#791F1F","#A32D2D","dw-pp5",pl.cancelled||0,"Cancelled")
       + "</div>"
       + _fbar_block("Completion rate: Completed ÷ Total" + (pl_active?" · "+periodLabel:""), cr,"#639922","dw-fb1",null)
       + "</div>";
    H += '<div class="dw-card"><div class="dw-ct">Customer statistics ' + _ptag(periodLabel) + "</div>"
       + '<div class="dw-cs">' + _pcs("Offline order behaviour", periodLabel) + "</div>"
       + _customer_stats_html(sn, "#27500A", periodLabel) + "</div>";
    H += "</div>";
    H += "</div>";
    return H;
}


// ================================================================
//  ANIMATIONS
// ================================================================
function _dash_animate(d, mode) {
    var pl = d.pipeline || {};
    var sn = d.snapshot || {};

    function cu(id, target) {
        var el = document.getElementById(id);
        if (!el) return;
        var s = 0, step = Math.max(1, Math.ceil(target / 25));
        var t = setInterval(function () {
            s += step;
            if (s >= target) { el.textContent = Math.round(target).toLocaleString("en-IN"); clearInterval(t); }
            else               el.textContent = Math.round(s).toLocaleString("en-IN");
        }, 28);
    }

    if (mode === "online") {
        cu("dw-pp1", pl.pending    || 0);
        cu("dw-pp2", pl.on_hold    || 0);
        cu("dw-pp3", pl.processing || 0);
        cu("dw-pp4", pl.shipped    || 0);
        cu("dw-pp5", pl.delivered  || 0);
        cu("dw-pp6", pl.refunded   || 0);
        cu("dw-pp7", pl.cancelled  || 0);
    } else {
        cu("dw-pp1", pl.draft           || 0);
        cu("dw-pp2", pl.to_deliver_bill || 0);
        cu("dw-pp3", pl.to_bill         || 0);
        cu("dw-pp4", pl.completed       || 0);
        cu("dw-pp5", pl.cancelled       || 0);
    }
    cu("dw-cs1", sn.unique_customers || 0);
    cu("dw-cs2", sn.repeat_customers || 0);
    cu("dw-cs3", sn.repeat_rate      || 0);
}

function _fill_bars() {
    document.querySelectorAll("[data-w]").forEach(function (el) {
        el.style.width = (el.getAttribute("data-w") || 0) + "%";
    });
}

// ================================================================
//  CHARTS  (v6: floating HTML tooltips, never clipped)
//
//  Chart.js normally draws its tooltip inside the chart canvas.
//  The doughnuts live in fixed 140 x 140 boxes, so wide tooltips
//  were cut off. Tooltips now render as one floating HTML element
//  on the page body: it follows the hover point, flips near the
//  screen edges, and is never clipped by any card or canvas.
// ================================================================

function _dw_esc(s) {
    return String(s === undefined || s === null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Same, and safe inside a quoted HTML attribute (title="...", value="...")
function _dw_attr(s) {
    return _dw_esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Colours for a chart, read from the card the chart sits on. The old code
// asked the phone whether it was in dark mode; the cards are white either
// way, so a phone in dark mode drew black rings and dark grid lines on white.
function _dw_surface(canvas) {
    var bg = "#ffffff";
    var el = canvas;
    while (el && el !== document.documentElement) {
        var c = window.getComputedStyle(el).backgroundColor;
        if (c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)") { bg = c; break; }
        el = el.parentElement;
    }
    var m = bg.match(/\d+(\.\d+)?/g) || [255, 255, 255];
    var lum = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255;
    var dark = lum < 0.5;
    return {
        dark:   dark,
        border: bg,
        grid:   dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.06)",
        tick:   dark ? "#a8b0bd" : "#888780"
    };
}

function _dw_tooltip_el() {
    var el = document.getElementById("dw-chart-tooltip");
    if (el) return el;
    el = document.createElement("div");
    el.id = "dw-chart-tooltip";
    el.style.cssText =
        "position:fixed;z-index:99999;pointer-events:none;opacity:0;" +
        "background:rgba(15,23,42,.96);color:#e2e8f0;border-radius:10px;" +
        "padding:11px 14px;max-width:min(340px,calc(100vw - 16px));" +
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;" +
        "font-size:11px;line-height:1.6;" +
        "box-shadow:0 10px 28px rgba(0,0,0,.38);" +
        "transition:opacity .12s ease;";
    document.body.appendChild(el);
    return el;
}

function _dw_hide_tooltip() {
    var el = document.getElementById("dw-chart-tooltip");
    if (el) el.style.opacity = 0;
}

function _dw_external_tooltip(context) {
    var tt = context.tooltip;
    var el = _dw_tooltip_el();

    if (!tt || tt.opacity === 0 ||
        ((tt.title || []).length === 0 && (tt.body || []).length === 0)) {
        el.style.opacity = 0;
        return;
    }

    var html = "";

    (tt.title || []).forEach(function (t) {
        html += '<div style="font-size:12px;font-weight:700;color:#fff;margin-bottom:6px;">'
              + _dw_esc(t) + "</div>";
    });

    var colors = tt.labelColors || [];
    (tt.body || []).forEach(function (b, i) {
        var sw = "";
        if (colors[i] && colors[i].backgroundColor) {
            sw = '<span style="display:inline-block;width:9px;height:9px;border-radius:2px;'
               + 'background:' + colors[i].backgroundColor + ';margin-right:7px;"></span>';
        }
        (b.lines || []).forEach(function (line, li) {
            html += '<div style="font-weight:600;color:#f8fafc;">'
                  + (li === 0 ? sw : "") + _dw_esc(String(line).trim()) + "</div>";
        });
        (b.after || []).forEach(function (line) {
            html += '<div style="color:#cbd5e1;">' + _dw_esc(String(line).trim()) + "</div>";
        });
    });

    (tt.afterBody || []).forEach(function (line) {
        if (String(line).trim() === "") {
            html += '<div style="height:1px;background:rgba(255,255,255,.16);margin:7px 0;"></div>';
        } else {
            html += '<div style="color:#cbd5e1;">' + _dw_esc(line) + "</div>";
        }
    });

    el.innerHTML = html;

    var rect = context.chart.canvas.getBoundingClientRect();
    var w = el.offsetWidth, h = el.offsetHeight;
    var x = rect.left + tt.caretX + 14;
    var y = rect.top  + tt.caretY - (h / 2);

    if (x + w > window.innerWidth - 8) x = rect.left + tt.caretX - w - 14;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    if (y + h > window.innerHeight - 8) y = window.innerHeight - h - 8;

    el.style.left = Math.round(x) + "px";
    el.style.top  = Math.round(y) + "px";
    el.style.opacity = 1;
}

function _dash_charts(d, mode) {
    _dw_hide_tooltip();
    if (!window.Chart) return;          // chart library did not load; numbers still show
    _dw_destroy_charts();

    var ch   = d.charts || {};
    var md   = ch.monthly_detail || {};
    var any  = document.getElementById("dw-ch1") || document.getElementById("dw-ch3");
    var surf = any ? _dw_surface(any) : { dark: false, border: "#ffffff",
                                          grid: "rgba(0,0,0,0.06)", tick: "#888780" };
    var dark = surf.dark;
    var gc   = surf.grid;
    var lc   = surf.tick;
    var bdr  = surf.border;

    // Make a chart and remember it, so the next load can remove it cleanly
    function make(canvas, config) {
        var old = window.Chart.getChart ? window.Chart.getChart(canvas) : null;
        if (old) old.destroy();
        var c = new Chart(canvas, config);
        window._woo_charts.push(c);
        return c;
    }

    function qn(v){
        var n = parseFloat(v) || 0;
        return n % 1 === 0 ? n.toLocaleString("en-IN")
                           : n.toLocaleString("en-IN", {maximumFractionDigits:1});
    }

    // Full month breakdown, shown under the main tooltip line
    function monthLines(label){
        var m = md[label];
        if (!m) return [];
        if (mode === "online") {
            return [
                "Active orders: " + qn(m.orders) + "  \u00B7  All statuses: " + qn(m.all_orders),
                "Qty sold: " + qn(m.qty) + " units  \u00B7  Avg/Order: " + _INR(m.aov),
                "Grand Total: " + _INR(m.grand),
                "Rounded Total: " + _INR(m.rounded),
                "Taxes / Courier: " + _INR(m.courier),
                "",
                "Shipped: " + qn(m.shipped) + "  \u00B7  Delivered / Picked up: " + qn(m.delivered),
                "Processing: " + qn(m.processing) + "  \u00B7  Pending Payment: " + qn(m.pending),
                "Cancelled: " + qn(m.cancelled) + "  \u00B7  Trash: " + qn(m.trash) + "  \u00B7  Failed/Refunded: " + qn(m.failed_refunded)
            ];
        }
        return [
            "Orders: " + qn(m.orders),
            "Qty sold: " + qn(m.qty) + " units  \u00B7  Avg/Order: " + _INR(m.aov),
            "Grand Total: " + _INR(m.grand),
            "Rounded Total: " + _INR(m.rounded),
            "Total Tax (GST): " + _INR(m.tax) + "  \u00B7  TDS: " + _INR(m.tds),
            "",
            "Completed: " + qn(m.completed) + "  \u00B7  To Deliver: " + qn(m.to_deliver) + "  \u00B7  To Bill: " + qn(m.to_bill),
            "Cancelled: " + qn(m.cancelled) + "  \u00B7  Draft: " + qn(m.draft)
        ];
    }

    function donutOpts(revArr){
        return {
            responsive: true, maintainAspectRatio: false, cutout: "62%",
            layout: { padding: 8 },
            animation: { animateRotate: true, duration: 800 },
            plugins: {
                legend: { display: false },
                tooltip: {
                    enabled: false,
                    external: _dw_external_tooltip,
                    callbacks: {
                        label: function (ctx) {
                            var tot = ctx.dataset.data.reduce(function (a, b) { return a + b; }, 0);
                            var pct = tot > 0 ? Math.round(ctx.parsed / tot * 100) : 0;
                            return ctx.label + ": " + ctx.parsed + " orders (" + pct + "%)";
                        },
                        afterLabel: function (ctx) {
                            if (!revArr || revArr[ctx.dataIndex] === undefined) return "";
                            return "Revenue: " + _INR(revArr[ctx.dataIndex]);
                        }
                    }
                }
            }
        };
    }

    var c1 = document.getElementById("dw-ch1");
    if (c1) {
        var offStColors = {"Completed":"#27ae60","To Deliver and Bill":"#f39c12",
                           "To Bill":"#2490ef","Cancelled":"#e74c3c","Draft":"#888780"};
        var stData = mode === "online" ? (ch.woo_status||{}) : (ch.status||{});
        var stL    = stData.labels || [];
        make(c1, {
            type: "doughnut",
            data: {
                labels:   stL,
                datasets: [{
                    data:            (stData.datasets&&stData.datasets[0]&&stData.datasets[0].values)||[],
                    backgroundColor: stL.map(function (s) {
                        return mode === "online" ? _woo_color(s) : (offStColors[s] || "#888780");
                    }),
                    borderWidth: 3, borderColor: bdr,
                    hoverOffset: 8, hoverBorderWidth: 3
                }]
            },
            options: donutOpts(stData.revenue || [])
        });
    }

    var c2 = document.getElementById("dw-ch2");
    if (c2 && mode === "online") {
        var pm  = ch.payment || {};
        var pml = pm.labels  || [];
        var pmC = ["#378ADD","#7F77DD","#D85A30","#888780","#639922","#D4537E"];
        make(c2, {
            type: "doughnut",
            data: {
                labels:   pml,
                datasets: [{
                    data:            (pm.datasets&&pm.datasets[0]&&pm.datasets[0].values)||[],
                    backgroundColor: pml.map(function (_, i) { return pmC[i % pmC.length]; }),
                    borderWidth: 3, borderColor: bdr,
                    hoverOffset: 8, hoverBorderWidth: 3
                }]
            },
            options: donutOpts(pm.revenue || [])
        });
    }

    var c3 = document.getElementById("dw-ch3");
    if (c3) {
        var mr       = ch.monthly_rev || {};
        var revColor = mode === "online" ? "#639922" : "#D85A30";
        make(c3, {
            type: "line",
            data: {
                labels:   (mr.labels&&mr.labels.length) ? mr.labels : ["No data"],
                datasets: [{
                    label: "Revenue",
                    data:  (mr.datasets&&mr.datasets[0]&&mr.datasets[0].values)||[0],
                    borderColor: revColor,
                    backgroundColor: dark?"rgba(99,153,34,.12)":"rgba(99,153,34,.08)",
                    borderWidth:2, pointBackgroundColor:revColor, pointBorderColor:bdr,
                    pointBorderWidth:2, pointRadius:5,
                    pointHoverRadius:8, pointHoverBorderWidth:3,
                    tension:0.4, fill:true
                }]
            },
            options: {
                responsive:true, maintainAspectRatio:false, animation:{duration:900},
                interaction:{ mode:"index", intersect:false },
                plugins:{
                    legend:{display:false},
                    tooltip:{
                        enabled: false,
                        external: _dw_external_tooltip,
                        callbacks:{
                            title: function(items){ return items[0].label; },
                            label: function(ctx){ return "Revenue: \u20B9 " + (ctx.parsed.y||0).toLocaleString("en-IN"); },
                            afterBody: function(items){ return monthLines(items[0].label); }
                        }
                    }
                },
                scales:{
                    x:{ticks:{color:lc,font:{size:11},autoSkip:true,autoSkipPadding:8,maxRotation:30},grid:{color:gc},border:{display:false}},
                    y:{beginAtZero:true,ticks:{color:lc,font:{size:10},callback:function(v){
                        return v>=1000?"\u20B9"+Math.round(v/1000)+"K":"\u20B9"+v;
                    }},grid:{color:gc},border:{display:false}}
                }
            }
        });
    }

    var c4 = document.getElementById("dw-ch4");
    if (c4) {
        var mo       = ch.monthly_ord || {};
        var barColor = mode === "online" ? "#378ADD" : "#639922";
        var hovColor = mode === "online" ? "#2563eb" : "#4d7c0f";
        make(c4, {
            type: "bar",
            data: {
                labels:   (mo.labels&&mo.labels.length) ? mo.labels : ["No data"],
                datasets: [{
                    label:"Orders",
                    data:(mo.datasets&&mo.datasets[0]&&mo.datasets[0].values)||[0],
                    backgroundColor:barColor, hoverBackgroundColor:hovColor,
                    borderRadius:6, borderSkipped:false
                }]
            },
            options: {
                responsive:true, maintainAspectRatio:false, animation:{duration:900},
                interaction:{ mode:"index", intersect:false },
                plugins:{
                    legend:{display:false},
                    tooltip:{
                        enabled: false,
                        external: _dw_external_tooltip,
                        callbacks:{
                            title: function(items){ return items[0].label; },
                            label: function(ctx){
                                return (mode === "online" ? "Active orders: " : "Orders: ") + ctx.parsed.y;
                            },
                            afterBody: function(items){ return monthLines(items[0].label); }
                        }
                    }
                },
                scales:{
                    x:{ticks:{color:lc,font:{size:11},autoSkip:true,autoSkipPadding:8,maxRotation:30},grid:{color:gc},border:{display:false}},
                    y:{beginAtZero:true,ticks:{color:lc,font:{size:11},precision:0,maxTicksLimit:8},grid:{color:gc},border:{display:false}}
                }
            }
        });
    }
}