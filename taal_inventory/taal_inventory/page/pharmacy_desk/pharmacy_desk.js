// ================================================================
//  Pharmacy Desk  -  All / Walk-In / Courier toggle + Period Labels
//  App  : taal_inventory
//  Page : pharmacy-desk
//  URL  : /app/pharmacy-desk
//
//  v2 (16 Dec 2026): rebuilt in the format of the Orders Dashboard
//  (/app/woocommerce-dashboard): same top bar, active-filter bar with
//  From / To, numbered sections, KPI tiles with trend vs the previous
//  period, doughnuts with side legends, ranked lists, recent feed,
//  courier pipeline, floating chart tooltips, container-query layout.
//
//  Everything here is prefixed pd / _pd_ (functions, element ids,
//  the stylesheet id), so this page and the Orders Dashboard can be
//  open in the same session without touching each other. The visual
//  classes (dw-*) and their rules are the Orders Dashboard's own,
//  copied unchanged so both pages look the same.
//
//  Backend: taal_inventory.utils.pharmacy_dashboard.get_dashboard
// ================================================================

frappe.pages["pharmacy-desk"].on_page_load = function (wrapper) {
    var page = frappe.ui.make_app_page({
        parent:        wrapper,
        title:         "Pharmacy Desk",
        single_column: true
    });

    var S = window._pd_state = {
        page:        page,
        mode:        "all",
        from_date:   null,
        to_date:     null,
        label:       "This Month",
        company:     "",
        history:     1,
        seq:         0,
        charts:      []
    };

    // ── Date helpers ──────────────────────────────────────────
    function pad(n) { return String(n).padStart(2, "0"); }
    function fmt(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
    function monthStart(s) { return s.slice(0, 7) + "-01"; }
    function monthEnd(s) {
        var p = s.split("-"); var last = new Date(parseInt(p[0]), parseInt(p[1]), 0).getDate();
        return p[0] + "-" + p[1] + "-" + pad(last);
    }
    function weekStart(s) {
        var d = new Date(s); var day = d.getDay(); d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
        return fmt(d);
    }
    function monthsAgo(s, n) {
        var p = s.split("-"); var y = parseInt(p[0]), m = parseInt(p[1]) - n;
        while (m <= 0) { m += 12; y -= 1; }
        return y + "-" + pad(m) + "-01";
    }
    function fyStart(s) {
        var p = s.split("-"); var y = parseInt(p[0]), m = parseInt(p[1]);
        return (m >= 4 ? y : y - 1) + "-04-01";
    }

    // ── Date chip beside the toolbar (wide screens only) ─────
    var $dateBar = $(
        '<div id="pd-datebar" style="display:inline-flex;align-items:center;gap:6px;'
        + 'background:#f8fafc;border:1.5px solid #e2e8f0;border-radius:8px;padding:5px 12px;'
        + 'font-size:12px;font-weight:500;color:#374151;margin-right:6px;white-space:nowrap;'
        + 'cursor:default;transition:border-color .2s,background .2s">'
        + '<svg width="13" height="13" viewBox="0 0 14 14" fill="none" style="flex-shrink:0">'
        + '<rect x="1" y="2" width="12" height="11" rx="2" stroke="#94a3b8" stroke-width="1.3"/>'
        + '<path d="M4 1v2M10 1v2M1 5h12" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round"/></svg>'
        + '<span id="pd-datebar-label" style="color:#64748b"></span>'
        + '<span id="pd-datebar-range" style="color:#374151;font-weight:600"></span></div>'
    );
    $(page.wrapper).find(".page-actions").prepend($dateBar);

    S.update_datebar = function () {
        if (!S.label || S.label === "All Time") {
            $("#pd-datebar-label").text("All Time");
            $("#pd-datebar-range").text("");
            $("#pd-datebar").css({ "border-color": "#e2e8f0", "background": "#f8fafc" });
        } else {
            $("#pd-datebar-label").text(S.label + ":  ");
            $("#pd-datebar-range").text(_pd_range(S.from_date, S.to_date));
            $("#pd-datebar").css({ "border-color": "#F59E0B", "background": "#FFFBEB" });
        }
    };

    S.set_period = function (label, fd, td) {
        S.label = label; S.from_date = fd; S.to_date = td;
        S.update_datebar();
        _pd_load();
    };

    // From / To boxes live in the Active filter bar (rebuilt on each load)
    $(page.main).on("change", "#pd-from-date, #pd-to-date", function () {
        var fd = $("#pd-from-date").val(), td = $("#pd-to-date").val();
        if (!fd || !td) return;
        if (fd > td) { frappe.msgprint("From Date cannot be later than To Date."); return; }
        S.set_period("Custom", fd, td);
    });
    $(page.main).on("change", "#pd-company", function () { S.company = $(this).val() || ""; _pd_load(); });
    $(page.main).on("change", "#pd-history", function () { S.history = this.checked ? 1 : 0; _pd_load(); });

    if (window.ResizeObserver) {
        var queued = false;
        new ResizeObserver(function () {
            if (queued) return;
            queued = true;
            window.requestAnimationFrame(function () { queued = false; _pd_fit_numbers(); });
        }).observe($(page.main).get(0));
    }
    window.addEventListener("scroll", _pd_hide_tooltip, { passive: true });

    // ── Toolbar ───────────────────────────────────────────────
    page.set_primary_action(__("New Entry"), function () { frappe.new_doc("Pharmacy Entry"); }, "add");
    page.add_inner_button(__("Refresh"), function () { _pd_load(); });
    page.add_inner_button(__("Pharmacy Register"), function () {
        frappe.set_route("query-report", "Pharmacy Register");
    });
    page.add_inner_button(__("All Entries"), function () { frappe.set_route("List", "Pharmacy Entry"); });

    [
        { label: "Today" }, { label: "This Week" }, { label: "This Month" },
        { label: "Last 3 Months" }, { label: "Last 6 Months" }, { label: "This Financial Year" }
    ].forEach(function (p) {
        page.add_inner_button(__(p.label), function () {
            var t = frappe.datetime.get_today(), fd = t, td = t;
            if (p.label === "This Week")                fd = weekStart(t);
            else if (p.label === "This Month")          { fd = monthStart(t); td = monthEnd(t); }
            else if (p.label === "Last 3 Months")       fd = monthsAgo(t, 3);
            else if (p.label === "Last 6 Months")       fd = monthsAgo(t, 6);
            else if (p.label === "This Financial Year") fd = fyStart(t);
            S.set_period(p.label, fd, td);
        }, __("Date Presets"));
    });
    page.add_inner_button(__("Clear (All Time)"), function () {
        S.set_period("All Time", null, null);
    }, __("Date Presets"));

    // ── Styles & first load: this month ───────────────────────
    _pd_styles();
    var t0 = frappe.datetime.get_today();
    S.set_period("This Month", monthStart(t0), monthEnd(t0));
};

frappe.pages["pharmacy-desk"].on_page_show = function () {
    // Coming back to the page shows fresh numbers (an entry may have been saved).
    if (window._pd_state && window._pd_state.loaded_once) _pd_load();
};


// ================================================================
//  TOGGLE & LOAD
// ================================================================
window._pd_switch = function (mode) {
    var S = window._pd_state;
    if (!S || mode === S.mode) return;
    S.mode = mode;
    _pd_load();
};

function _pd_destroy_charts() {
    var S = window._pd_state;
    (S.charts || []).forEach(function (c) { try { c.destroy(); } catch (e) { /* gone */ } });
    S.charts = [];
}

function _pd_load() {
    var S = window._pd_state;
    if (!S || !S.page) return;
    var seq = ++S.seq;
    _pd_hide_tooltip();
    _pd_destroy_charts();
    var $main = $(S.page.main);
    $main.find(".pdx,.dw-loading").remove();
    $main.append('<div class="dw-loading">Loading dashboard…</div>');

    frappe.call({
        method: "taal_inventory.utils.pharmacy_dashboard.get_dashboard",
        args: {
            from_date: S.from_date || "",
            to_date: S.to_date || "",
            company: S.company || "",
            include_imported: S.history,
            mode: S.mode
        },
        callback: function (r) {
            if (seq !== S.seq) return;
            $main.find(".dw-loading").remove();
            if (!r.message) { $main.append('<div class="dw-loading">No data found.</div>'); return; }
            S.loaded_once = true;
            _pd_cjs(function () {
                if (seq !== S.seq) return;
                _pd_build(r.message, seq);
            });
        },
        error: function () {
            if (seq !== S.seq) return;
            $main.find(".dw-loading").remove();
            $main.append('<div class="dw-loading">Failed to load. Please refresh.</div>');
        }
    });
}

function _pd_cjs(cb) {
    if (window.Chart && typeof window.Chart.register === "function") { cb(); return; }
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js";
    s.onload = cb;
    s.onerror = function () { cb(); };   // numbers still show without charts
    document.head.appendChild(s);
}

function _pd_build(d, seq) {
    var S = window._pd_state;
    var $main = $(S.page.main);
    $main.find(".pdx").remove();
    $main.append(_pd_html(d));
    _pd_fit_numbers();
    // Company list for the filter bar (loaded once)
    _pd_fill_companies();
    function current() { return seq === S.seq; }
    setTimeout(function () { if (current()) _pd_animate(d); }, 120);
    setTimeout(function () { if (current()) _pd_charts(d); }, 360);
    setTimeout(function () { if (current()) _pd_fill_bars(); }, 540);
}

function _pd_fill_companies() {
    var S = window._pd_state;
    var fill = function (list) {
        var $sel = $("#pd-company");
        if (!$sel.length) return;
        var html = '<option value="">All companies</option>';
        list.forEach(function (c) {
            html += '<option value="' + _pd_attr(c) + '"' + (c === S.company ? " selected" : "") + ">"
                  + _pd_esc(c) + "</option>";
        });
        $sel.html(html);
    };
    if (S.companies) { fill(S.companies); return; }
    frappe.db.get_list("Company", { fields: ["name"], limit: 50 }).then(function (rows) {
        S.companies = (rows || []).map(function (r) { return r.name; });
        fill(S.companies);
    });
}

function _pd_fit_numbers() {
    document.querySelectorAll(".pdx .dw-kv").forEach(function (el) {
        el.style.fontSize = "";
        var size = parseFloat(window.getComputedStyle(el).fontSize) || 26;
        while (size > 13 && el.scrollWidth > el.clientWidth + 1) { size -= 1; el.style.fontSize = size + "px"; }
    });
}


// ================================================================
//  SMALL HELPERS
// ================================================================
function _pd_inr(n) { return "₹ " + Math.round(n || 0).toLocaleString("en-IN"); }
function _pd_num(n) { return (Math.round(n || 0)).toLocaleString("en-IN"); }
function _pd_esc(s) {
    return String(s === undefined || s === null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function _pd_attr(s) { return _pd_esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }

function _pd_range(fd, td) {
    if (!fd || !td) return "";
    var m = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    var fp = fd.split("-"), tp = td.split("-");
    var a = m[parseInt(fp[1]) - 1] + " " + parseInt(fp[2]) + ", " + fp[0];
    var b = m[parseInt(tp[1]) - 1] + " " + parseInt(tp[2]) + ", " + tp[0];
    return fd === td ? a : a + " – " + b;
}

function _pd_ptag(label) {
    if (!label || label === "All Time") return "";
    return '<span class="dw-period-tag">' + _pd_esc(label) + "</span>";
}

function _pd_sechd(lbl, label) {
    var pt = (label && label !== "All Time") ? ' <span class="dw-sl-tag">' + _pd_esc(label) + "</span>" : "";
    return '<div class="dw-sh"><span class="dw-sl">' + lbl + pt + '</span><div class="dw-sl-line"></div></div>';
}

function _pd_pcs(base, label) {
    return (!label || label === "All Time") ? base : base + " · " + label;
}

function _pd_pair(left, right, extra) {
    return '<div class="dw-pair"' + (extra ? ' style="' + extra + '"' : "") + ">" + left + right + "</div>";
}

function _pd_trend(t, inverse) {
    if (!t || t.dir === "flat" || !t.pct) return '<div class="dw-ktr dw-t-fl">stable vs previous period</div>';
    var up = t.dir === "up";
    var cls = inverse ? (up ? "dw-t-inv-up" : "dw-t-inv-dn") : (up ? "dw-t-up" : "dw-t-dn");
    return '<div class="dw-ktr ' + cls + '">' + (up ? "↑" : "↓") + " " + t.pct + "% vs previous period</div>";
}

function _pd_kpi(cls, lbl, vid, val, trendHtml, note, sub, fc, fw) {
    return '<div class="dw-kpi ' + cls + '">'
        + '<div class="dw-kl">' + lbl + "</div>"
        + '<div class="dw-kv" id="' + vid + '">' + val + "</div>"
        + trendHtml
        + (note ? '<div class="dw-knote">' + note + "</div>" : "")
        + '<div class="dw-ks">' + sub + "</div>"
        + '<div class="dw-bar"><div class="dw-barf" style="background:' + fc + '" data-w="' + fw + '"></div></div>'
        + "</div>";
}

function _pd_snapshot(stlabel, stval, stsub, barColor, label) {
    return '<div class="dw-stc">'
        + '<div class="dw-stl">' + stlabel + _pd_ptag(label) + "</div>"
        + '<div class="dw-stv">' + stval + "</div>"
        + '<div class="dw-sts">' + stsub + "</div>"
        + '<div class="dw-bar"><div class="dw-barf" style="background:' + barColor + '" data-w="100"></div></div>'
        + "</div>";
}

function _pd_donut_block(id, aria, legend) {
    return '<div class="dw-donut"><div class="dw-donut-chart">'
        + '<canvas id="' + id + '" role="img" aria-label="' + aria + '">' + aria + "</canvas></div>"
        + '<div class="dw-donut-legend">' + legend + "</div></div>";
}

function _pd_legend(labels, values, colors, extra) {
    if (!labels.length) return '<div class="dw-empty">No data for this period</div>';
    var H = "";
    for (var i = 0; i < labels.length; i++) {
        H += '<div class="dw-leg-row"><span class="dw-leg-dot" style="background:' + colors[i % colors.length]
           + '"></span><span class="dw-leg-lbl">' + _pd_esc(labels[i]) + (extra ? extra(i) : "")
           + '</span><span class="dw-leg-val">' + values[i] + "</span></div>";
    }
    return H;
}

function _pd_ranked_head(nameLabel, countLabel, valLabel) {
    return '<div class="dw-srow-hd"><span class="dw-h-bar"></span>'
        + '<span class="dw-h-name">' + nameLabel + "</span>"
        + '<span class="dw-h-cnt">' + countLabel + "</span>"
        + '<span class="dw-h-val">' + (valLabel || "Amount") + "</span></div>";
}

function _pd_ranked(items, colors, countKey) {
    if (!items || !items.length) return '<div class="dw-empty">No data for this period</div>';
    var max = 0;
    items.forEach(function (x) { max = Math.max(max, parseFloat(x.rev) || 0); });
    var H = "";
    items.forEach(function (x, i) {
        var pct = max > 0 ? Math.round(((parseFloat(x.rev) || 0) / max) * 100) : 0;
        var cnt = countKey === "qty" ? (parseFloat(x.qty) || 0).toLocaleString("en-IN") : (x.cnt || 0);
        H += '<div class="dw-srow"><div class="dw-sbw"><div class="dw-sbf" style="background:'
           + colors[i % colors.length] + '" data-w="' + pct + '"></div></div>'
           + '<span class="dw-sn" title="' + _pd_attr(x.name || "") + '">' + _pd_esc(x.name || "—") + "</span>"
           + '<span class="dw-sc">' + cnt + "</span>"
           + '<span class="dw-sv">' + _pd_inr(x.rev) + "</span></div>";
    });
    return H;
}

function _pd_hbars(items, colors) {
    if (!items || !items.length) return '<div class="dw-empty">No data for this period</div>';
    var max = 0;
    items.forEach(function (x) { max = Math.max(max, x.cnt || 0); });
    var H = "";
    items.forEach(function (x, i) {
        var p = max ? Math.round(((x.cnt || 0) / max) * 100) : 0;
        H += '<div class="dw-hbar-row"><span class="dw-hbar-lbl" title="' + _pd_attr(x.name || "") + '">'
           + _pd_esc(x.name || "—") + '</span><div class="dw-hbar-track"><div class="dw-hbar-fill" style="background:'
           + colors[i % colors.length] + '" data-w="' + p + '">'
           + (p > 25 ? '<span style="font-size:9px;font-weight:500;color:#fff">' + (x.cnt || 0) + "</span>" : "")
           + "</div></div>" + (p <= 25 ? '<span class="dw-hbar-outer">' + (x.cnt || 0) + "</span>" : "") + "</div>";
    });
    return H;
}

function _pd_badge(row) {
    if (row.delivery_type === "Courier") {
        var s = row.courier_status || "Booked";
        var c = s === "Dispatched" ? "db-cp" : (s === "Label Printed" ? "db-pr" : "db-pe");
        return '<span class="dw-badge ' + c + '">' + _pd_esc(s) + "</span>";
    }
    var p = row.payment_mode || "";
    var cls = (p === "Credit" || p === "Part Payment") ? "db-pe" : "db-sh";
    return '<span class="dw-badge ' + cls + '">Walk-In · ' + _pd_esc(p) + "</span>";
}

function _pd_feed(feed) {
    if (!feed || !feed.length) return '<div class="dw-empty">No entries in this period</div>';
    var H = "";
    feed.forEach(function (f) {
        var date = f.entry_date ? frappe.datetime.str_to_user(f.entry_date) : "—";
        var href = "/app/pharmacy-entry/" + encodeURIComponent(f.name);
        H += '<div class="dw-frow">'
           + '<div class="dw-fline">'
           + '<div class="dw-oid"><a href="' + href + '" style="color:#0C447C">' + _pd_esc(f.name) + "</a></div>"
           + '<div class="dw-fdate">' + date + "</div>"
           + '<div class="dw-famt">' + _pd_inr(f.grand_total) + "</div>"
           + "</div>"
           + '<div class="dw-fline">'
           + '<div class="dw-fcust" title="' + _pd_attr(f.patient_name || "") + '">' + _pd_esc(f.patient_name || "—") + "</div>"
           + '<div class="dw-fdate dw-fdate-2" aria-hidden="true">' + date + "</div>"
           + '<div class="dw-fbadge">' + _pd_badge(f) + "</div>"
           + "</div></div>";
    });
    return H;
}

function _pd_pipe_stage(bg, tc, lc, id, val, lbl) {
    return '<div class="dw-ps"><div class="dw-pb" style="background:' + bg + '">'
        + '<div class="dw-pn" style="color:' + tc + '" id="' + id + '">' + val + "</div>"
        + '<div class="dw-pl" style="color:' + lc + '">' + lbl + "</div></div></div>";
}

function _pd_arrow() {
    return '<div class="dw-pa"><svg width="12" height="12" viewBox="0 0 12 12" fill="none">'
        + '<path d="M2 6h8M7 3l3 3-3 3" stroke="#cbd5e1" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'
        + "</svg></div>";
}

function _pd_fbar(lbl, pct, color, note) {
    return '<div class="dw-fbar"><div class="dw-fbar-hd"><span class="dw-fbar-lbl">' + lbl + "</span>"
        + '<span class="dw-fbar-pct" style="color:' + color + '">' + pct + "%</span></div>"
        + (note ? '<div style="font-size:9px;color:#94a3b8;margin-bottom:3px">' + note + "</div>" : "")
        + '<div class="dw-fbar-track"><div class="dw-fbar-fill" style="background:' + color
        + '" data-w="' + pct + '"></div></div></div>';
}

var _PD_DATE_STYLE = "border:none;background:transparent;box-shadow:none;outline:none;"
    + "padding:0;margin:0;height:auto;min-height:24px;width:100%;min-width:0;"
    + "font-size:13px;font-weight:600;color:#374151;font-family:inherit";

function _pd_period_bar(d) {
    var S = window._pd_state;
    var allTime = !S.label || S.label === "All Time";
    var rangeLine = allTime
        ? "Every entry is included" + (d.from_date ? " · since " + _pd_range(d.from_date, d.from_date) : "") + " · pick dates to filter"
        : _pd_range(d.from_date, d.to_date) + " · All sections filtered to this period";
    var modeNote = { all: "Walk-ins and courier parcels", walkin: "Walk-ins only", courier: "Courier parcels only" }[S.mode]
        + (S.history ? " · old register history included" : " · new entries only (history hidden)");
    return '<div class="dw-period-bar' + (allTime ? " dw-period-all" : "") + '">'
        + '<div class="dw-period-main">'
        + '<div class="dw-period-bar-lbl">📅 Active filter: ' + _pd_esc(allTime ? "All Time" : S.label) + "</div>"
        + '<div class="dw-period-bar-range">' + rangeLine + "</div>"
        + '<div class="dw-period-bar-note">' + modeNote + "</div>"
        + "</div>"
        + '<div class="dw-period-ctl" style="max-width:none;flex:2 1 420px;flex-wrap:wrap">'
        + '<div class="dw-df" style="flex:1 1 130px"><span>From</span><input type="date" id="pd-from-date" aria-label="From date" style="'
        + _PD_DATE_STYLE + '" value="' + _pd_attr(allTime ? "" : (S.from_date || "")) + '"></div>'
        + '<div class="dw-df" style="flex:1 1 130px"><span>To</span><input type="date" id="pd-to-date" aria-label="To date" style="'
        + _PD_DATE_STYLE + '" value="' + _pd_attr(allTime ? "" : (S.to_date || "")) + '"></div>'
        + '<div class="dw-df" style="flex:1.4 1 190px"><span>Company</span><select id="pd-company" aria-label="Company" style="'
        + _PD_DATE_STYLE + '"><option value="">All companies</option></select></div>'
        + '<label class="dw-df" style="flex:0 0 auto;flex-direction:row;align-items:center;gap:6px;cursor:pointer">'
        + '<input type="checkbox" id="pd-history"' + (S.history ? " checked" : "") + ' style="margin:0;width:15px;height:15px;accent-color:#BA7517">'
        + '<span style="font-size:10px;letter-spacing:.04em">Old register</span></label>'
        + "</div></div>";
}

function _pd_topbar(d) {
    var S = window._pd_state, k = d.kpis || {}, t = d.today || {};
    var chips = [
        ["#EAF3DE", "#27500A", "#639922", _pd_inr(k.sales) + " sales"],
        ["#E6F1FB", "#0C447C", "#378ADD", _pd_num(k.entries) + " entries"],
        ["#FAEEDA", "#633806", "#BA7517", (t.to_print + t.to_dispatch) + " parcels open today"]
    ];
    var chipHtml = chips.map(function (c) {
        return '<span class="dw-chip" style="background:' + c[0] + ";color:" + c[1] + ";border-color:" + c[2] + '">' + c[3] + "</span>";
    }).join("");
    function btn(mode, label, color) {
        var on = S.mode === mode;
        return '<button class="dw-tb" onclick="window._pd_switch(\'' + mode + '\')" style="background:'
            + (on ? color : "transparent") + ";color:" + (on ? "#fff" : "#64748b") + '">' + label + "</button>";
    }
    var title = { all: "Pharmacy Desk", walkin: "Pharmacy Desk · Walk-Ins", courier: "Pharmacy Desk · Courier Parcels" }[S.mode];
    return '<div class="dw-topbar"><div>'
        + '<div class="dw-ttl">' + title + "</div>"
        + '<div class="dw-sub">TAAL+ Pharmacy · Pharmacy Entry register · ' + (S.company ? _pd_esc(S.company) : "All companies") + "</div>"
        + '</div><div class="dw-topbar-r">'
        + '<div class="dw-toggle">' + btn("all", "All", "#7F77DD") + btn("walkin", "Walk-In", "#639922") + btn("courier", "Courier", "#378ADD") + "</div>"
        + '<div class="dw-chips">' + chipHtml + "</div>"
        + "</div></div>";
}


// ================================================================
//  PAGE HTML
// ================================================================
function _pd_html(d) {
    var S = window._pd_state, L = S.label;
    var k = d.kpis || {}, t = d.today || {}, tr = d.trends || {}, pt = d.patients || {}, pl = d.pipeline || {};
    var H = '<div class="dw pdx">';

    H += _pd_topbar(d);
    H += _pd_period_bar(d);
    H += '<div class="dw-notice dw-notice-b">Sales = Total to Pay (medicines + shipping) · Collected = amount paid at entry · '
       + "Balance = Credit / Part Payment still open · Patients counted by mobile number (else name)"
       + (L && L !== "All Time" ? " · Period: <strong>" + _pd_esc(L) + "</strong>" : "") + "</div>";

    // ── Section 1: Today ─────────────────────────────────────
    H += _pd_sechd("Section 1: Today at the pharmacy", "");
    H += '<div class="dw-g3 dw-snap">';
    H += _pd_snapshot("Today's sales", _pd_inr(t.sales),
        t.entries + " entries · " + t.walkins + " walk-in · " + t.couriers + " courier", "#639922", "");
    var todo = [];
    if (t.to_print) todo.push(t.to_print + " waiting for a label");
    if (t.to_dispatch) todo.push(t.to_dispatch + " to hand to the courier");
    H += _pd_snapshot("Parcels to finish today",
        todo.length ? todo.join(" · ") : "All done ✓",
        t.dispatched + " dispatched today · use Print Courier Labels / Dispatch Parcels on the list",
        todo.length ? "#BA7517" : "#1D9E75", "");
    H += _pd_snapshot("To collect later (today)", _pd_inr(t.balance),
        (t.no_invoice || 0) + " of today's entries have no Sales Invoice yet", t.balance ? "#D85A30" : "#378ADD", "");
    H += "</div>";

    // ── Section 2: KPIs ──────────────────────────────────────
    H += _pd_sechd("Section 2: Sales & patient KPIs", L);
    H += '<div class="dw-g3 dw-kpis">';
    H += _pd_kpi("kg", (L && L !== "All Time" ? L + " sales" : "Total sales"), "pd-k1", _pd_inr(k.sales),
        _pd_trend(tr.sales, false), "Medicines + shipping",
        "Medicines " + _pd_inr(k.medicines) + " · Shipping " + _pd_inr(k.shipping), "#639922", 100);
    H += _pd_kpi("kb", "Entries", "pd-k2", _pd_num(k.entries), _pd_trend(tr.entries, false),
        "Visits and parcels", k.walkins + " walk-in · " + k.couriers + " courier · " + _pd_num(k.medicine_lines) + " medicine lines",
        "#378ADD", k.entries ? Math.round(k.walkins / k.entries * 100) : 0);
    H += _pd_kpi("kt", "Patients served", "pd-k3", _pd_num(k.patients), _pd_trend(tr.patients, false),
        pt.new + " new · " + pt.returning + " returning",
        "Unique by mobile number · " + pt.per_patient + " entries per patient", "#1D9E75",
        k.patients ? Math.round(pt.new / k.patients * 100) : 0);
    H += _pd_kpi("kp", "Average bill", "pd-k4", _pd_inr(k.avg_bill), _pd_trend(tr.avg_bill, false),
        "Per entry", "Total sales divided by entries", "#7F77DD", 50);
    H += _pd_kpi("ka", "Collected", "pd-k5", _pd_inr(k.collected), _pd_trend({ dir: "flat", pct: 0 }, false),
        "Paid at entry", k.sales ? Math.round(k.collected / k.sales * 100) + "% of sales collected" : "—",
        "#BA7517", k.sales ? Math.round(k.collected / k.sales * 100) : 0);
    H += _pd_kpi("kc", "Balance to collect", "pd-k6", _pd_inr(k.balance), _pd_trend(tr.balance, true),
        "Credit / Part Payment", k.proxy + " walk-ins collected by proxy", "#D85A30",
        k.sales ? Math.round(k.balance / k.sales * 100) : 0);
    H += "</div>";

    // ── Section 3: Distribution doughnuts ────────────────────
    H += _pd_sechd("Section 3: Payment & delivery distribution", L);
    H += '<div class="dw-g2">';
    var pay = d.payment || [], payC = ["#639922", "#378ADD", "#7F77DD", "#D85A30", "#BA7517", "#1D9E75", "#D4537E", "#888780"];
    H += '<div class="dw-card"><div class="dw-ct">Payment mode ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Entries and amount by payment mode", L) + "</div>"
       + _pd_donut_block("pd-ch1", "Payment mode",
            _pd_legend(pay.map(function (p) { return p.label || "—"; }), pay.map(function (p) { return p.cnt; }), payC,
                function (i) { return ' <span style="color:#94a3b8">· ' + _pd_inr(pay[i].amount) + "</span>"; }))
       + "</div>";
    var mix = d.delivery_mix || [], mixC = { "Walk-In · Self": "#639922", "Walk-In · Proxy": "#1D9E75", "Courier": "#378ADD" };
    H += '<div class="dw-card"><div class="dw-ct">Delivery & collection ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Walk-in by the patient, walk-in by someone else, or courier", L) + "</div>"
       + _pd_donut_block("pd-ch2", "Delivery mix",
            _pd_legend(mix.map(function (m) { return m.label; }), mix.map(function (m) { return m.cnt; }),
                mix.map(function (m) { return mixC[m.label] || "#888780"; }),
                function (i) { return ' <span style="color:#94a3b8">· ' + _pd_inr(mix[i].amount) + "</span>"; }))
       + "</div>";
    H += "</div>";

    // ── Section 4: Trends ────────────────────────────────────
    H += _pd_sechd("Section 4: Sales & entry trends", L);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Sales trend ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Walk-in and courier sales by " + (d.trend_unit === "month" ? "month" : "day"), L) + "</div>"
       + '<div style="position:relative;height:220px"><canvas id="pd-ch3" role="img" aria-label="Sales trend">Sales</canvas></div></div>';
    H += '<div class="dw-card"><div class="dw-ct">Entry volume ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Walk-ins and parcels by " + (d.trend_unit === "month" ? "month" : "day"), L) + "</div>"
       + '<div style="position:relative;height:220px"><canvas id="pd-ch4" role="img" aria-label="Entry volume">Entries</canvas></div></div>';
    H += "</div>";

    // ── Section 5: Medicines & patients ──────────────────────
    var iC = ["#D85A30", "#378ADD", "#7F77DD", "#1D9E75", "#639922", "#BA7517", "#D4537E", "#888780"];
    var cC = ["#378ADD", "#1D9E75", "#D85A30", "#7F77DD", "#BA7517", "#639922", "#D4537E", "#888780"];
    H += _pd_sechd("Section 5: Top medicines & top patients", L);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Top medicines by amount ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Medicine lines · quantity and amount", L) + "</div>"
       + _pd_ranked_head("Medicine", "Qty") + _pd_ranked(d.top_medicines, iC, "qty") + "</div>";
    H += '<div class="dw-card"><div class="dw-ct">Top patients by amount ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Grouped by mobile number · entries and amount", L) + "</div>"
       + _pd_ranked_head("Patient", "Ent") + _pd_ranked(d.top_patients, cC, "cnt") + "</div>";
    H += "</div>";

    // ── Section 6: Doctors, sources, states ──────────────────
    var hC = ["#378ADD", "#1D9E75", "#7F77DD", "#D85A30", "#639922", "#BA7517", "#D4537E", "#888780"];
    H += _pd_sechd("Section 6: Referring doctors, patient sources & courier states", L);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Referring doctors ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Entries per referring doctor", L) + "</div>"
       + _pd_ranked_head("Doctor", "Ent") + _pd_ranked(d.top_doctors, hC, "cnt") + "</div>";
    H += '<div class="dw-card"><div class="dw-ct">Patient sources ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("How patients came to know TAAL+ · entries", L) + "</div>"
       + _pd_hbars(d.top_sources, hC)
       + '<div style="margin-top:16px;padding-top:12px;border-top:0.5px solid #e2e8f0">'
       + '<div class="dw-ct" style="font-size:12px;margin-bottom:8px">Courier parcels by state</div>'
       + _pd_hbars(d.top_states, cC) + "</div></div>";
    H += "</div>";

    // ── Section 7: Recent entries ────────────────────────────
    H += _pd_sechd("Section 7: Recent entries", L);
    H += '<div class="dw-card" style="margin-bottom:14px"><div class="dw-ct">Recent entries ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Last 8 entries · newest first · click an entry to open it", L) + "</div>"
       + '<div class="dw-feed-hd"><span>Entry</span><span>Patient</span><span>Date</span><span>Amount</span><span>Status</span></div>'
       + _pd_feed(d.feed) + "</div>";

    // ── Section 8: Courier pipeline & patient statistics ─────
    H += _pd_sechd("Section 8: Courier pipeline & patient statistics", L);
    H += '<div class="dw-g2">';
    H += '<div class="dw-card"><div class="dw-ct">Courier pipeline ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Courier entries · Booked → Label Printed → Dispatched", L) + "</div>"
       + '<div class="dw-pipe">'
       + _pd_pipe_stage("#FAEEDA", "#633806", "#854F0B", "pd-pp1", pl.booked || 0, "Booked") + _pd_arrow()
       + _pd_pipe_stage("#E6F1FB", "#0C447C", "#185FA5", "pd-pp2", pl.label_printed || 0, "Label Printed") + _pd_arrow()
       + _pd_pipe_stage("#EAF3DE", "#27500A", "#3B6D11", "pd-pp3", pl.dispatched || 0, "Dispatched")
       + "</div>"
       + _pd_fbar("Dispatched, out of all parcels", pl.dispatch_rate || 0, "#1D9E75", null)
       + _pd_fbar("Label printed or dispatched, out of all parcels", pl.labelled_rate || 0, "#378ADD", null)
       + _pd_pending(d.pending_parcels)
       + "</div>";
    H += '<div class="dw-card"><div class="dw-ct">Patient statistics ' + _pd_ptag(L) + "</div>"
       + '<div class="dw-cs">' + _pd_pcs("Patients counted by mobile number · new = first entry ever in this period", L) + "</div>"
       + '<div class="dw-csg">'
       + '<div class="dw-cst"><div class="dw-csv" style="color:#0C447C" id="pd-cs1">' + (pt.unique || 0) + '</div><div class="dw-csl">Unique</div></div>'
       + '<div class="dw-cst"><div class="dw-csv" style="color:#27500A" id="pd-cs2">' + (pt.new || 0) + '</div><div class="dw-csl">New</div></div>'
       + '<div class="dw-cst"><div class="dw-csv" style="color:#3C3489" id="pd-cs3">' + (pt.returning || 0) + '</div><div class="dw-csl">Returning</div></div>'
       + "</div>"
       + '<div style="border-top:0.5px solid #e2e8f0;padding-top:14px">'
       + '<div style="font-size:11px;font-weight:500;color:#64748b;margin-bottom:6px">' + (pt.repeat_rate || 0)
       + "% of patients had more than one entry in this period</div>"
       + '<div class="dw-fbar-track"><div class="dw-fbar-fill" style="background:#7F77DD" data-w="' + (pt.repeat_rate || 0) + '"></div></div>'
       + _pd_pair('<span style="font-size:11px;color:#64748b">Entries per patient</span>',
            '<span style="font-size:22px;font-weight:500;color:#0C447C">' + (pt.per_patient || 0) + "</span>",
            "margin-top:14px;padding-top:14px;border-top:0.5px solid #e2e8f0")
       + "</div>"
       + _pd_balances(d)
       + "</div>";
    H += "</div>";

    H += "</div>";
    return H;
}

function _pd_pending(rows) {
    var H = '<div style="margin-top:14px;padding-top:12px;border-top:0.5px solid #e2e8f0">'
        + '<div class="dw-ct" style="font-size:12px;margin-bottom:6px">Parcels not yet dispatched (all dates)</div>';
    if (!rows || !rows.length) return H + '<div class="dw-empty" style="padding:10px 0">None — every parcel is dispatched ✓</div></div>';
    rows.forEach(function (r) {
        var age = parseInt(r.age_days) || 0;
        H += _pd_pair('<span><a href="/app/pharmacy-entry/' + encodeURIComponent(r.name) + '" style="font-size:12px;color:#111">'
                + _pd_esc(r.patient_name) + '</a> <span style="font-size:10px;color:#94a3b8">· ' + _pd_esc(r.city || "") + "</span></span>",
            '<span style="font-size:11px;font-weight:500;color:' + (age > 1 ? "#A32D2D" : "#64748b") + '">'
                + _pd_esc(r.courier_status) + " · " + age + "d</span>",
            "padding:5px 0;border-bottom:0.5px solid #f1f5f9");
    });
    return H + "</div>";
}

function _pd_balances(d) {
    var rows = d.balances || [];
    var H = '<div style="margin-top:14px;padding-top:12px;border-top:0.5px solid #e2e8f0">'
        + _pd_pair('<div class="dw-ct" style="font-size:12px;margin:0">Balances to collect (all dates)</div>',
            '<span style="font-size:13px;font-weight:600;color:' + (d.balance_total ? "#A32D2D" : "#27500A") + '">'
            + _pd_inr(d.balance_total) + "</span>", "margin-bottom:6px");
    if (!rows.length) return H + '<div class="dw-empty" style="padding:10px 0">Nothing to collect ✓</div></div>';
    rows.forEach(function (r) {
        H += _pd_pair('<span><a href="/app/pharmacy-entry/' + encodeURIComponent(r.name) + '" style="font-size:12px;color:#111">'
                + _pd_esc(r.patient_name) + '</a> <span style="font-size:10px;color:#94a3b8">· '
                + frappe.datetime.str_to_user(r.entry_date) + " · " + _pd_esc(r.payment_mode) + "</span></span>",
            '<span style="font-size:12px;font-weight:500;color:#A32D2D">' + _pd_inr(r.balance_amount) + "</span>",
            "padding:5px 0;border-bottom:0.5px solid #f1f5f9");
    });
    return H + "</div>";
}


// ================================================================
//  ANIMATIONS
// ================================================================
function _pd_animate(d) {
    var pl = d.pipeline || {}, pt = d.patients || {};
    function cu(id, target) {
        var el = document.getElementById(id);
        if (!el) return;
        var s = 0, step = Math.max(1, Math.ceil(target / 25));
        var t = setInterval(function () {
            s += step;
            if (s >= target) { el.textContent = Math.round(target).toLocaleString("en-IN"); clearInterval(t); }
            else el.textContent = Math.round(s).toLocaleString("en-IN");
        }, 28);
    }
    cu("pd-pp1", pl.booked || 0);
    cu("pd-pp2", pl.label_printed || 0);
    cu("pd-pp3", pl.dispatched || 0);
    cu("pd-cs1", pt.unique || 0);
    cu("pd-cs2", pt.new || 0);
    cu("pd-cs3", pt.returning || 0);
}

function _pd_fill_bars() {
    document.querySelectorAll(".pdx [data-w]").forEach(function (el) {
        el.style.width = (el.getAttribute("data-w") || 0) + "%";
    });
}


// ================================================================
//  CHART TOOLTIP  (floating HTML, never clipped by a card)
// ================================================================
function _pd_surface(canvas) {
    var bg = "#ffffff", el = canvas;
    while (el && el !== document.documentElement) {
        var c = window.getComputedStyle(el).backgroundColor;
        if (c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)") { bg = c; break; }
        el = el.parentElement;
    }
    var m = bg.match(/\d+(\.\d+)?/g) || [255, 255, 255];
    var dark = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255 < 0.5;
    return { dark: dark, border: bg, grid: dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.06)",
             tick: dark ? "#a8b0bd" : "#888780" };
}

function _pd_tooltip_el() {
    var el = document.getElementById("pd-chart-tooltip");
    if (el) return el;
    el = document.createElement("div");
    el.id = "pd-chart-tooltip";
    el.style.cssText = "position:fixed;z-index:99999;pointer-events:none;opacity:0;"
        + "background:rgba(15,23,42,.96);color:#e2e8f0;border-radius:10px;padding:11px 14px;"
        + "max-width:min(340px,calc(100vw - 16px));font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;"
        + "font-size:11px;line-height:1.6;box-shadow:0 10px 28px rgba(0,0,0,.38);transition:opacity .12s ease;";
    document.body.appendChild(el);
    return el;
}

function _pd_hide_tooltip() {
    var el = document.getElementById("pd-chart-tooltip");
    if (el) el.style.opacity = 0;
}

function _pd_external_tooltip(context) {
    var tt = context.tooltip, el = _pd_tooltip_el();
    if (!tt || tt.opacity === 0 || ((tt.title || []).length === 0 && (tt.body || []).length === 0)) {
        el.style.opacity = 0; return;
    }
    var html = "";
    (tt.title || []).forEach(function (t) {
        html += '<div style="font-size:12px;font-weight:700;color:#fff;margin-bottom:6px;">' + _pd_esc(t) + "</div>";
    });
    var colors = tt.labelColors || [];
    (tt.body || []).forEach(function (b, i) {
        var sw = (colors[i] && colors[i].backgroundColor)
            ? '<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:'
              + colors[i].backgroundColor + ';margin-right:7px;"></span>' : "";
        (b.lines || []).forEach(function (line, li) {
            html += '<div style="font-weight:600;color:#f8fafc;">' + (li === 0 ? sw : "") + _pd_esc(String(line).trim()) + "</div>";
        });
        (b.after || []).forEach(function (line) {
            html += '<div style="color:#cbd5e1;">' + _pd_esc(String(line).trim()) + "</div>";
        });
    });
    (tt.afterBody || []).forEach(function (line) {
        html += String(line).trim() === ""
            ? '<div style="height:1px;background:rgba(255,255,255,.16);margin:7px 0;"></div>'
            : '<div style="color:#cbd5e1;">' + _pd_esc(line) + "</div>";
    });
    el.innerHTML = html;
    var rect = context.chart.canvas.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    var x = rect.left + tt.caretX + 14, y = rect.top + tt.caretY - h / 2;
    if (x + w > window.innerWidth - 8) x = rect.left + tt.caretX - w - 14;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    if (y + h > window.innerHeight - 8) y = window.innerHeight - h - 8;
    el.style.left = Math.round(x) + "px";
    el.style.top = Math.round(y) + "px";
    el.style.opacity = 1;
}


// ================================================================
//  CHARTS
// ================================================================
function _pd_charts(d) {
    _pd_hide_tooltip();
    if (!window.Chart) return;
    _pd_destroy_charts();
    var S = window._pd_state;
    var any = document.getElementById("pd-ch1") || document.getElementById("pd-ch3");
    var surf = any ? _pd_surface(any) : { dark: false, border: "#ffffff", grid: "rgba(0,0,0,0.06)", tick: "#888780" };
    var gc = surf.grid, lc = surf.tick, bdr = surf.border;

    function make(canvas, config) {
        var old = window.Chart.getChart ? window.Chart.getChart(canvas) : null;
        if (old) old.destroy();
        var c = new Chart(canvas, config);
        S.charts.push(c);
        return c;
    }

    var trend = d.trend || [];
    var byLabel = {};
    trend.forEach(function (r) { byLabel[r.label] = r; });
    function bucketLines(label) {
        var r = byLabel[label];
        if (!r) return [];
        return [
            "Entries: " + r.entries + "  ·  Walk-in: " + r.walkins + "  ·  Courier: " + r.couriers,
            "Patients: " + r.patients + "  ·  By proxy: " + r.proxy,
            "",
            "Walk-in sales: " + _pd_inr(r.walkin_sales),
            "Courier sales: " + _pd_inr(r.courier_sales),
            "Shipping charged: " + _pd_inr(r.shipping),
            "Collected: " + _pd_inr(r.collected) + "  ·  Balance: " + _pd_inr(r.balance)
        ];
    }

    function donutOpts(amounts, unit) {
        return {
            responsive: true, maintainAspectRatio: false, cutout: "62%", layout: { padding: 8 },
            animation: { animateRotate: true, duration: 800 },
            plugins: {
                legend: { display: false },
                tooltip: {
                    enabled: false, external: _pd_external_tooltip,
                    callbacks: {
                        label: function (ctx) {
                            var tot = ctx.dataset.data.reduce(function (a, b) { return a + b; }, 0);
                            var pct = tot > 0 ? Math.round(ctx.parsed / tot * 100) : 0;
                            return ctx.label + ": " + ctx.parsed + " " + unit + " (" + pct + "%)";
                        },
                        afterLabel: function (ctx) { return "Amount: " + _pd_inr(amounts[ctx.dataIndex] || 0); }
                    }
                }
            }
        };
    }

    var c1 = document.getElementById("pd-ch1"), pay = d.payment || [];
    if (c1 && pay.length) {
        var payC = ["#639922", "#378ADD", "#7F77DD", "#D85A30", "#BA7517", "#1D9E75", "#D4537E", "#888780"];
        make(c1, {
            type: "doughnut",
            data: { labels: pay.map(function (p) { return p.label || "—"; }),
                    datasets: [{ data: pay.map(function (p) { return p.cnt; }),
                                 backgroundColor: pay.map(function (_, i) { return payC[i % payC.length]; }),
                                 borderWidth: 3, borderColor: bdr, hoverOffset: 8, hoverBorderWidth: 3 }] },
            options: donutOpts(pay.map(function (p) { return p.amount; }), "entries")
        });
    }

    var c2 = document.getElementById("pd-ch2"), mix = d.delivery_mix || [];
    if (c2 && mix.length) {
        var mixC = { "Walk-In · Self": "#639922", "Walk-In · Proxy": "#1D9E75", "Courier": "#378ADD" };
        make(c2, {
            type: "doughnut",
            data: { labels: mix.map(function (m) { return m.label; }),
                    datasets: [{ data: mix.map(function (m) { return m.cnt; }),
                                 backgroundColor: mix.map(function (m) { return mixC[m.label] || "#888780"; }),
                                 borderWidth: 3, borderColor: bdr, hoverOffset: 8, hoverBorderWidth: 3 }] },
            options: donutOpts(mix.map(function (m) { return m.amount; }), "entries")
        });
    }

    var labels = trend.length ? trend.map(function (r) { return r.label; }) : ["No data"];
    var scalesMoney = {
        x: { stacked: true, ticks: { color: lc, font: { size: 11 }, autoSkip: true, autoSkipPadding: 8, maxRotation: 30 },
             grid: { color: gc }, border: { display: false } },
        y: { stacked: true, beginAtZero: true, grid: { color: gc }, border: { display: false },
             ticks: { color: lc, font: { size: 10 }, callback: function (v) {
                 return v >= 100000 ? "₹" + (v / 100000).toFixed(1) + "L" : (v >= 1000 ? "₹" + Math.round(v / 1000) + "K" : "₹" + v);
             } } }
    };

    var c3 = document.getElementById("pd-ch3");
    if (c3) {
        make(c3, {
            type: "line",
            data: { labels: labels, datasets: [
                { label: "Walk-in", data: trend.map(function (r) { return r.walkin_sales; }),
                  borderColor: "#639922", backgroundColor: "rgba(99,153,34,.10)", borderWidth: 2,
                  pointBackgroundColor: "#639922", pointBorderColor: bdr, pointBorderWidth: 2, pointRadius: 4,
                  pointHoverRadius: 7, tension: 0.4, fill: true },
                { label: "Courier", data: trend.map(function (r) { return r.courier_sales; }),
                  borderColor: "#378ADD", backgroundColor: "rgba(55,138,221,.10)", borderWidth: 2,
                  pointBackgroundColor: "#378ADD", pointBorderColor: bdr, pointBorderWidth: 2, pointRadius: 4,
                  pointHoverRadius: 7, tension: 0.4, fill: true }
            ] },
            options: {
                responsive: true, maintainAspectRatio: false, animation: { duration: 900 },
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: { display: true, position: "top", align: "end",
                              labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 }, color: lc } },
                    tooltip: { enabled: false, external: _pd_external_tooltip, callbacks: {
                        title: function (items) { return items[0].label; },
                        label: function (ctx) { return ctx.dataset.label + " sales: " + _pd_inr(ctx.parsed.y); },
                        afterBody: function (items) { return [""].concat(bucketLines(items[0].label)); }
                    } }
                },
                scales: { x: scalesMoney.x, y: { beginAtZero: true, grid: { color: gc }, border: { display: false },
                          ticks: scalesMoney.y.ticks } }
            }
        });
    }

    var c4 = document.getElementById("pd-ch4");
    if (c4) {
        make(c4, {
            type: "bar",
            data: { labels: labels, datasets: [
                { label: "Walk-in", data: trend.map(function (r) { return r.walkins; }),
                  backgroundColor: "#639922", hoverBackgroundColor: "#4d7c0f", borderRadius: 6, borderSkipped: false },
                { label: "Courier", data: trend.map(function (r) { return r.couriers; }),
                  backgroundColor: "#378ADD", hoverBackgroundColor: "#2563eb", borderRadius: 6, borderSkipped: false }
            ] },
            options: {
                responsive: true, maintainAspectRatio: false, animation: { duration: 900 },
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: { display: true, position: "top", align: "end",
                              labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 }, color: lc } },
                    tooltip: { enabled: false, external: _pd_external_tooltip, callbacks: {
                        title: function (items) { return items[0].label; },
                        label: function (ctx) { return ctx.dataset.label + ": " + ctx.parsed.y; },
                        afterBody: function (items) { return [""].concat(bucketLines(items[0].label)); }
                    } }
                },
                scales: {
                    x: scalesMoney.x,
                    y: { stacked: true, beginAtZero: true, grid: { color: gc }, border: { display: false },
                         ticks: { color: lc, font: { size: 11 }, precision: 0, maxTicksLimit: 8 } }
                }
            }
        });
    }
}


// ================================================================
//  STYLES  (the Orders Dashboard's rules, unchanged; page ids renamed)
// ================================================================
function _pd_styles() {
    if (document.getElementById("_pd_css")) return;
    var s = document.createElement("style");
    s.id  = "_pd_css";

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
        + "@media (max-width:1199.98px){#pd-datebar{display:none!important}}"
        // On phones Frappe gives the title 58% of the header and cuts it at a
        // quarter of the screen ("Orders ..."). Only the menu button shares
        // the row here, so the title may take the rest.
        + "@media (max-width:767.98px){"
        +   "#page-pharmacy-desk .page-head .page-title{flex:1 1 0;max-width:none;min-width:0}"
        +   "#page-pharmacy-desk .page-head .page-actions{flex:0 0 auto;width:auto}"
        +   "#page-pharmacy-desk .page-head .title-text{max-width:calc(100vw - 112px)}"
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

        + ".pdx .dw-df select{appearance:auto;-webkit-appearance:auto;cursor:pointer}"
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
