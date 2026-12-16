// Copyright (c) 2026, TAAL+ Healthcare
// ================================================================
//  Pharmacy Register — report script  (v2, 16 Dec 2026)
//  Same feature set and look as "TAAL+ Sales and GST Summary":
//    KPI panel (8 cards, count-up, auto-fit figures)
//    Download → Excel / PDF · Email Report · Quick Analytics (2 × 2)
//    Date Presets · Clear Filters · coloured pills in the table
//  Everything is prefixed _prg_ / prg- so it never collides with the
//  GST report's _sgt_ code when both reports are opened in one session.
// ================================================================

frappe.query_reports["Pharmacy Register"] = {
    filters: [
        { fieldname: "from_date", label: __("From Date"), fieldtype: "Date", reqd: 1,
          default: frappe.datetime.month_start() },
        { fieldname: "to_date", label: __("To Date"), fieldtype: "Date", reqd: 1,
          default: frappe.datetime.get_today() },
        { fieldname: "view", label: __("View"), fieldtype: "Select", options: "Entries\nMedicines",
          default: "Entries", description: __("Entries: one row per visit or parcel. Medicines: one row per medicine.") },
        { fieldname: "company", label: __("Company"), fieldtype: "Link", options: "Company" },
        { fieldname: "delivery_type", label: __("Delivery"), fieldtype: "Select", options: "\nWalk-In\nCourier" },
        { fieldname: "courier_status", label: __("Courier Status"), fieldtype: "Select",
          options: "\nBooked\nLabel Printed\nDispatched" },
        { fieldname: "courier_partner", label: __("Courier"), fieldtype: "Select", options: "\nDTDC\nShipRocket\nPorter\nOther" },
        { fieldname: "payment_mode", label: __("Payment Mode"), fieldtype: "Select",
          options: "\nCash\nOnline\nCard\nCredit\nPart Payment\nCOD\nPrepaid\nStock Return" },
        { fieldname: "referring_doctor", label: __("Referring Doctor"), fieldtype: "Link", options: "Referring Doctor" },
        { fieldname: "patient_source", label: __("Source"), fieldtype: "Link", options: "Patient Source" },
        { fieldname: "patient", label: __("Patient Name or Mobile"), fieldtype: "Data" },
        { fieldname: "balance_only", label: __("Only Balance to Collect"), fieldtype: "Check", default: 0 },
        { fieldname: "include_imported", label: __("Include Old Register History"), fieldtype: "Check", default: 1 }
    ],

    formatter: function (value, row, column, data, default_formatter) {
        try {
            value = default_formatter(value, row, column, data);
            if (!data) return value;
            var f = column.fieldname;
            if (f === "delivery_type" && data.delivery_type) {
                var DT = { "Walk-In": ["#ecfdf5", "#15803d", "#86efac"], "Courier": ["#eff6ff", "#1d4ed8", "#93c5fd"] };
                var dt = DT[data.delivery_type] || ["#f1f5f9", "#475569", "#cbd5e1"];
                return '<span style="background:' + dt[0] + ";color:" + dt[1] + ";border:1px solid " + dt[2]
                    + ';padding:2px 9px;border-radius:4px;font-weight:600;font-size:11px;">' + data.delivery_type + "</span>";
            }
            if (f === "courier_status" && data.courier_status) {
                var CS = { "Booked": ["#fef3c7", "#92400e"], "Label Printed": ["#dbeafe", "#1d4ed8"], "Dispatched": ["#dcfce7", "#15803d"] };
                var cs = CS[data.courier_status] || ["#f1f5f9", "#475569"];
                return '<span style="background:' + cs[0] + ";color:" + cs[1]
                    + ';padding:2px 10px;border-radius:20px;font-weight:700;font-size:11px;">' + data.courier_status + "</span>";
            }
            if (f === "payment_mode" && data.payment_mode) {
                var PM = { "Cash": ["#dcfce7", "#15803d"], "Online": ["#d1fae5", "#0d9488"], "Card": ["#e0e7ff", "#4338ca"],
                           "Credit": ["#fee2e2", "#b91c1c"], "Part Payment": ["#ffedd5", "#c2410c"], "COD": ["#fef9c3", "#854d0e"],
                           "Prepaid": ["#e0f2fe", "#0369a1"], "Stock Return": ["#f1f5f9", "#475569"] };
                var pm = PM[data.payment_mode] || ["#f1f5f9", "#475569"];
                return '<span style="background:' + pm[0] + ";color:" + pm[1]
                    + ';padding:2px 9px;border-radius:4px;font-weight:600;font-size:11px;">' + data.payment_mode + "</span>";
            }
            if (f === "balance_amount" && data.entry_date) {
                var bv = parseFloat(data.balance_amount) || 0;
                if (bv <= 0) return '<span style="color:#15803d;font-weight:600;">&#10003; Nil</span>';
                return '<span style="color:#b91c1c;font-weight:700;">' + _prg_inr_precise(bv) + "</span>";
            }
            if (f === "collected_by" && data.collected_by === "Proxy") {
                return '<span style="background:#f5f3ff;color:#6d28d9;padding:2px 9px;border-radius:4px;font-weight:600;font-size:11px;">Proxy</span>';
            }
            if (f === "is_imported" && data.entry_date) {
                return parseInt(data.is_imported)
                    ? '<span style="color:#64748b;font-size:11px;">Old register</span>'
                    : '<span style="color:#0d9488;font-size:11px;font-weight:600;">New</span>';
            }
            return value;
        } catch (e) {
            try { return default_formatter(value, row, column, data); } catch (e2) { return value; }
        }
    },

    onload: function (report) {
        _prg_inject_styles();
        var now = new Date(), fyY = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;

        report.page.add_inner_button("Excel", function () { _prg_download_excel(); }, "&#11015; Download");
        report.page.add_inner_button("PDF", function () { _prg_download_pdf(); }, "&#11015; Download");
        report.page.add_inner_button("&#9993; Email Report", function () { _prg_open_email_dialog(); });
        report.page.add_inner_button("&#128202; Quick Analytics", function () { _prg_open_analytics_dialog(); });

        var today = frappe.datetime.get_today();
        var fyStart = fyY + "-04-01", fyEnd = (fyY + 1) + "-03-31";
        var pStart = (fyY - 1) + "-04-01", pEnd = fyY + "-03-31";
        [{ label: "Today", from: today, to: today },
         { label: "This Month", from: frappe.datetime.month_start(), to: frappe.datetime.month_end() },
         { label: "Last Month",
           from: (function () { var d = frappe.datetime.add_months(today, -1); return frappe.datetime.month_start(d); })(),
           to: (function () { var d = frappe.datetime.add_months(today, -1); return frappe.datetime.month_end(d); })() },
         { label: "This Quarter",
           from: (function () { var q = Math.floor(now.getMonth() / 3); return now.getFullYear() + "-" + String(q * 3 + 1).padStart(2, "0") + "-01"; })(),
           to: today },
         { label: "This FY", from: fyStart, to: today },
         { label: "Full This FY", from: fyStart, to: fyEnd },
         { label: "Last FY", from: pStart, to: pEnd }
        ].forEach(function (p) {
            report.page.add_inner_button(p.label, function () {
                report.set_filter_value("from_date", p.from);
                report.set_filter_value("to_date", p.to);
                report.refresh();
            }, "&#128197; Date Presets");
        });

        report.page.add_inner_button("&#10005; Clear Filters", function () {
            ["company", "delivery_type", "courier_status", "courier_partner", "payment_mode",
             "referring_doctor", "patient_source", "patient"].forEach(function (f) { report.set_filter_value(f, ""); });
            report.set_filter_value("balance_only", 0);
            report.set_filter_value("include_imported", 1);
            report.set_filter_value("view", "Entries");
            report.set_filter_value("from_date", frappe.datetime.month_start());
            report.set_filter_value("to_date", frappe.datetime.get_today());
            report.refresh();
        });
        _prg_init_kpi_panel(report);
    },

    refresh: function (report) {
        var w = document.getElementById("prg-kpi-panel-wrap");
        if (w) w.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:13px;">&#8635; Loading…</div>';
        setTimeout(function () { _prg_draw_kpi_panel(report); }, 800);
        setTimeout(function () { _prg_draw_kpi_panel(report); }, 2500);
    },

    after_datatable_render: function () {
        _prg_draw_kpi_panel(frappe.query_report);
    }
};

/* ── DATA ROW HELPERS ──────────────────────────────────────────── */
function _prg_get_rows() {
    if (frappe.query_report && frappe.query_report.report_name === "Pharmacy Register"
        && Array.isArray(frappe.query_report.data)) return frappe.query_report.data;
    return [];
}
function _prg_get_data_rows() {
    /* Excludes Frappe's auto-added Total Row (it has no entry_date) */
    return _prg_get_rows().filter(function (r) { return r && r.entry_date; });
}
function _prg_view() {
    try { return frappe.query_report.get_filter_value("view") || "Entries"; } catch (e) { return "Entries"; }
}

/* ═══════════════════════════════════════════════════════════════
   AGGREGATE — shared by the KPI panel and Quick Analytics.
   Entries view: one row per entry.
   Medicines view: one row per medicine; entry-level figures repeat on
   every row, so they are counted once per entry (by entry name).
═══════════════════════════════════════════════════════════════ */
function _prg_entry_val(r, entryField, medField) {
    var v = r[entryField];
    if (v === undefined || v === null) v = r[medField];
    return parseFloat(v) || 0;
}

function _prg_aggregate(rows) {
    var seen = {}, patients = {};
    var a = { entries: 0, walkins: 0, couriers: 0, proxy: 0, sales: 0, collected: 0, balance: 0,
              shipping: 0, medicines_amount: 0 };
    rows.forEach(function (r) {
        if (!r) return;
        a.medicines_amount += parseFloat(r.amount !== undefined ? r.amount : r.medicines_total) || 0;
        if (!r.name || seen[r.name]) return;
        seen[r.name] = true;
        a.entries += 1;
        if (r.delivery_type === "Courier") a.couriers += 1; else a.walkins += 1;
        if (r.delivery_type !== "Courier" && r.collected_by === "Proxy") a.proxy += 1;
        a.sales += _prg_entry_val(r, "grand_total", "entry_grand_total");
        a.collected += _prg_entry_val(r, "amount_paid", "entry_paid");
        a.balance += _prg_entry_val(r, "balance_amount", "entry_balance");
        a.shipping += _prg_entry_val(r, "shipping_charge", "entry_shipping");
        patients[(r.mobile_no || "") || (r.patient_name || "")] = true;
    });
    a.patients = Object.keys(patients).filter(function (k) { return k; }).length;
    a.avg_bill = a.entries ? a.sales / a.entries : 0;
    return a;
}

/* ── KPI PANEL ─────────────────────────────────────────────────── */
function _prg_init_kpi_panel(report) {
    _prg_ensure_kpi_wrapper(report);
    var attempts = 0;
    var poll = setInterval(function () {
        attempts++;
        if (_prg_get_data_rows().length > 0 || attempts > 30) { clearInterval(poll); _prg_draw_kpi_panel(report); }
    }, 200);
}
function _prg_ensure_kpi_wrapper(report) {
    _prg_inject_styles();
    var el = document.getElementById("prg-kpi-panel-wrap");
    if (el) return el;
    el = document.createElement("div"); el.id = "prg-kpi-panel-wrap"; el.className = "prg-kpi-panel-wrap";
    if (window.ResizeObserver) {
        var queued = false, lastW = 0;
        new ResizeObserver(function (entries) {
            var w = Math.round(entries[0].contentRect.width);
            if (w === lastW || queued) return;
            lastW = w; queued = true;
            requestAnimationFrame(function () { queued = false; _prg_fit_vals(el); });
        }).observe(el);
    }
    try {
        var fe = report.page.main.find(".frappe-form")[0];
        if (fe) fe.parentNode.insertBefore(el, fe.nextSibling);
        else { var m = report.page.main[0]; if (m) m.insertBefore(el, m.firstChild); }
    } catch (e) { document.body.appendChild(el); }
    return el;
}
function _prg_draw_kpi_panel(report) {
    _prg_inject_styles();
    var wrapper = document.getElementById("prg-kpi-panel-wrap");
    if (!wrapper) wrapper = _prg_ensure_kpi_wrapper(report || frappe.query_report);
    if (!wrapper) return;

    var a = _prg_aggregate(_prg_get_data_rows());
    var cards = [
        { icon: "&#128203;", lbl: "Total Entries", accent: "#2563eb", val: _prg_num(a.entries), is_count: true, raw: a.entries,
          tip: "Visits and parcels (each entry counted once)" },
        { icon: "&#128181;", lbl: "Total Sales", accent: "#0891b2", val: _prg_inr_precise(a.sales),
          tip: "Total to Pay: medicines " + _prg_inr_precise(a.sales - a.shipping) + " + shipping " + _prg_inr_precise(a.shipping) },
        { icon: "&#127978;", lbl: "Walk-Ins", accent: "#16a34a", val: _prg_num(a.walkins), is_count: true, raw: a.walkins,
          tip: a.proxy + " collected by someone on the patient's behalf" },
        { icon: "&#128666;", lbl: "Courier Parcels", accent: "#7c3aed", val: _prg_num(a.couriers), is_count: true, raw: a.couriers,
          tip: "Shipping charged: " + _prg_inr_precise(a.shipping) },
        { icon: "&#128101;", lbl: "Patients", accent: "#0d9488", val: _prg_num(a.patients), is_count: true, raw: a.patients,
          tip: "Unique by mobile number (else name)" },
        { icon: "&#9989;", lbl: "Collected", accent: "#15803d", val: _prg_inr_precise(a.collected),
          tip: "Amount paid at the time of entry" },
        { icon: "&#9888;", lbl: "Balance to Collect", accent: "#dc2626", val: _prg_inr_precise(a.balance),
          tip: "Credit and Part Payment still open" },
        { icon: "&#128200;", lbl: "Average Bill", accent: "#d97706", val: _prg_inr_precise(a.avg_bill),
          tip: "Total Sales divided by entries" }
    ];

    var html = '<div class="prg-kpi-grid">';
    cards.forEach(function (c) {
        html += '<div class="prg-kpi-card" style="--card-accent:' + c.accent + ';"' + (c.tip ? ' title="' + _prg_escape(c.tip) + '"' : "") + " >"
            + '<div class="prg-kpi-icon">' + c.icon + "</div>"
            + '<div class="prg-kpi-val" style="color:' + c.accent + ';">' + c.val + "</div>"
            + '<div class="prg-kpi-lbl">' + c.lbl + "</div></div>";
    });
    html += "</div>";
    wrapper.innerHTML = html;
    _prg_fit_vals(wrapper);

    var vel = wrapper.querySelectorAll(".prg-kpi-val");
    cards.forEach(function (c, i) { if (c.is_count && c.raw > 0 && vel[i]) _prg_count_up(vel[i], c.raw, c.accent); });
}

/* ═══════════════════════════════════════════════════════════════
   QUICK ANALYTICS — four charts, two per row (one per row on phones)
═══════════════════════════════════════════════════════════════ */
var _prg_chart_n = 0;

function _prg_open_analytics_dialog() {
    var rows = _prg_get_data_rows();
    if (!rows || !rows.length) {
        frappe.msgprint({ title: "No Data", message: "Run the report first.", indicator: "orange" });
        return;
    }
    _prg_chart_n++;
    var uid = _prg_chart_n;
    var id_mix = "prg-c-mix-" + uid, id_month = "prg-c-month-" + uid,
        id_pay = "prg-c-pay-" + uid, id_cour = "prg-c-cour-" + uid;
    var a = _prg_aggregate(rows);

    /* Per-month and per-entry figures, each entry counted once */
    var mo = {}, seen = {}, mix = {}, pay = {}, cour = {};
    rows.forEach(function (r) {
        if (!r || !r.name || seen[r.name]) return;
        seen[r.name] = true;
        var key = String(r.entry_date).slice(0, 7);
        if (!mo[key]) mo[key] = { walkin: 0, courier: 0, entries: 0, shipping: 0, collected: 0, balance: 0, patients: {} };
        var total = _prg_entry_val(r, "grand_total", "entry_grand_total");
        var isCourier = r.delivery_type === "Courier";
        mo[key][isCourier ? "courier" : "walkin"] += total;
        mo[key].entries += 1;
        mo[key].shipping += _prg_entry_val(r, "shipping_charge", "entry_shipping");
        mo[key].collected += _prg_entry_val(r, "amount_paid", "entry_paid");
        mo[key].balance += _prg_entry_val(r, "balance_amount", "entry_balance");
        mo[key].patients[(r.mobile_no || "") || (r.patient_name || "")] = 1;

        var mk = isCourier ? "Courier" : (r.collected_by === "Proxy" ? "Walk-In · Proxy" : "Walk-In · Self");
        mix[mk] = (mix[mk] || 0) + 1;

        var pm = r.payment_mode || "Unknown";
        if (!pay[pm]) pay[pm] = { walkin: 0, courier: 0 };
        pay[pm][isCourier ? "courier" : "walkin"] += total;

        if (isCourier) {
            var partner = r.courier_partner || "Other", st = r.courier_status || "Booked";
            if (!cour[partner]) cour[partner] = {};
            cour[partner][st] = (cour[partner][st] || 0) + 1;
        }
    });

    function pill(icon, text, g1, g2) {
        return '<span style="display:inline-flex;align-items:center;gap:6px;background:linear-gradient(135deg,' + g1 + "," + g2
            + ');color:#fff;padding:7px 16px;border-radius:30px;font-size:12px;font-weight:700;box-shadow:0 3px 10px rgba(0,0,0,.2);margin:3px;">'
            + icon + " " + text + "</span>";
    }
    function cp(id, title) {
        return '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;min-width:0;">'
            + '<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.6px;color:#64748b;margin-bottom:10px;text-align:center;">' + title + "</div>"
            + '<div style="position:relative;height:240px;"><canvas id="' + id + '"></canvas></div></div>';
    }

    var dlg_html =
        '<style>.prg-qa-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;}'
        + "@media (max-width:767px){.prg-qa-grid{grid-template-columns:minmax(0,1fr);}}</style>"
        + '<div style="padding:6px 2px 0;">'
        + '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:18px;justify-content:center;">'
        + pill("&#128203;", _prg_num(a.entries) + " Entries", "#1e3a5f", "#2563eb")
        + pill("&#128181;", _prg_inr_precise(a.sales) + " Sales", "#164e63", "#0891b2")
        + pill("&#128101;", _prg_num(a.patients) + " Patients", "#134e4a", "#0d9488")
        + pill("&#9989;", _prg_inr_precise(a.collected) + " Coll", "#14532d", "#16a34a")
        + pill("&#9888;", _prg_inr_precise(a.balance) + " Due", "#7f1d1d", "#dc2626")
        + "</div>"
        + '<div class="prg-qa-grid">'
        + cp(id_mix, "Delivery & Collection")
        + cp(id_month, "Monthly Sales — Walk-In vs Courier (INR)")
        + cp(id_pay, "Payment Mode — Walk-In vs Courier (INR)")
        + cp(id_cour, "Courier Parcels — Status by Courier")
        + "</div></div>";

    var dlg = new frappe.ui.Dialog({
        title: "&#128202; Pharmacy Register Quick Analytics",
        size: "extra-large",
        fields: [{ fieldname: "charts_html", fieldtype: "HTML", options: dlg_html }]
    });
    dlg.show();

    _prg_load_chartjs(function () {
        setTimeout(function () {
            function dest(c) {
                if (c && window.Chart && typeof Chart.getChart === "function") { var ex = Chart.getChart(c); if (ex) ex.destroy(); }
            }
            var common = { responsive: true, maintainAspectRatio: false, animation: { duration: 700 } };

            /* ── Chart 1 : Delivery & collection doughnut ───────── */
            var c1 = document.getElementById(id_mix);
            if (c1) {
                dest(c1);
                var order = ["Walk-In · Self", "Walk-In · Proxy", "Courier"];
                var labels = order.filter(function (k) { return mix[k]; });
                var clr = { "Walk-In · Self": "#16a34a", "Walk-In · Proxy": "#7c3aed", "Courier": "#2563eb" };
                new Chart(c1, {
                    type: "doughnut",
                    data: { labels: labels, datasets: [{ data: labels.map(function (k) { return mix[k]; }),
                        backgroundColor: labels.map(function (k) { return clr[k]; }),
                        borderWidth: 3, borderColor: "#fff", hoverOffset: 8 }] },
                    options: Object.assign({}, common, { cutout: "60%", animation: { animateRotate: true, duration: 700 },
                        plugins: { legend: { position: "bottom", labels: { font: { size: 11 }, padding: 10, usePointStyle: true } },
                            tooltip: { callbacks: { label: function (ctx) {
                                var pct = a.entries > 0 ? " (" + Math.round((ctx.parsed / a.entries) * 100) + "%)" : "";
                                return " " + ctx.label + ": " + ctx.parsed + " entries" + pct;
                            } } } } })
                });
            }

            /* ── Chart 2 : Monthly sales, stacked Walk-In / Courier ── */
            var c2 = document.getElementById(id_month);
            if (c2) {
                dest(c2);
                var MN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                var keys = Object.keys(mo).sort();
                var lbl = keys.map(function (k) { return MN[parseInt(k.slice(5, 7)) - 1] + " " + k.slice(0, 4); });
                new Chart(c2, {
                    type: "bar",
                    data: { labels: lbl, datasets: [
                        { label: "Walk-In", data: keys.map(function (k) { return mo[k].walkin; }), backgroundColor: "#16a34a", borderRadius: 0, borderSkipped: false },
                        { label: "Courier", data: keys.map(function (k) { return mo[k].courier; }), backgroundColor: "#2563eb", borderRadius: 7, borderSkipped: false }
                    ] },
                    options: Object.assign({}, common, {
                        interaction: { mode: "index", intersect: false },
                        plugins: { legend: { position: "top", labels: { font: { size: 11 }, usePointStyle: true } },
                            tooltip: { callbacks: {
                                label: function (ctx) { return " " + ctx.dataset.label + ": " + _prg_inr_precise(ctx.parsed.y); },
                                footer: function (items) {
                                    var k = keys[items[0].dataIndex], m = mo[k];
                                    return ["Total: " + _prg_inr_precise(m.walkin + m.courier),
                                            "Entries: " + m.entries + " · Patients: " + Object.keys(m.patients).length,
                                            "Shipping: " + _prg_inr_precise(m.shipping),
                                            "Collected: " + _prg_inr_precise(m.collected) + " · Balance: " + _prg_inr_precise(m.balance)];
                                } } } },
                        scales: {
                            x: { stacked: true, grid: { display: false }, ticks: { font: { size: 11 } } },
                            y: { stacked: true, beginAtZero: true, ticks: { font: { size: 10 }, callback: function (v) { return _prg_inr(v); } },
                                 grid: { color: "rgba(0,0,0,0.05)" } }
                        }
                    })
                });
            }

            /* ── Chart 3 : Payment mode, stacked Walk-In / Courier ─── */
            var c3 = document.getElementById(id_pay);
            if (c3) {
                dest(c3);
                var pms = Object.keys(pay).sort(function (x, y) {
                    return (pay[y].walkin + pay[y].courier) - (pay[x].walkin + pay[x].courier);
                });
                new Chart(c3, {
                    type: "bar",
                    data: { labels: pms, datasets: [
                        { label: "Walk-In", data: pms.map(function (k) { return pay[k].walkin; }), backgroundColor: "#0891b2", borderRadius: 0, borderSkipped: false },
                        { label: "Courier", data: pms.map(function (k) { return pay[k].courier; }), backgroundColor: "#7c3aed", borderRadius: 7, borderSkipped: false }
                    ] },
                    options: Object.assign({}, common, {
                        interaction: { mode: "index", intersect: false },
                        plugins: { legend: { position: "top", labels: { font: { size: 11 }, usePointStyle: true } },
                            tooltip: { callbacks: {
                                label: function (ctx) { return " " + ctx.dataset.label + ": " + _prg_inr_precise(ctx.parsed.y); },
                                footer: function (items) {
                                    var t = items.reduce(function (s, i) { return s + i.parsed.y; }, 0);
                                    return "Total: " + _prg_inr_precise(t);
                                } } } },
                        scales: {
                            x: { stacked: true, grid: { display: false }, ticks: { font: { size: 11 } } },
                            y: { stacked: true, beginAtZero: true, ticks: { font: { size: 10 }, callback: function (v) { return _prg_inr(v); } },
                                 grid: { color: "rgba(0,0,0,0.05)" } }
                        }
                    })
                });
            }

            /* ── Chart 4 : Courier status, grouped by courier ──────── */
            var c4 = document.getElementById(id_cour);
            if (c4) {
                dest(c4);
                var partners = Object.keys(cour);
                if (!partners.length) {
                    c4.parentNode.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:13px;">No courier parcels in this selection</div>';
                } else {
                    var sts = ["Booked", "Label Printed", "Dispatched"];
                    var sc = { "Booked": "#d97706", "Label Printed": "#2563eb", "Dispatched": "#16a34a" };
                    new Chart(c4, {
                        type: "bar",
                        data: { labels: partners, datasets: sts.map(function (st) {
                            return { label: st, data: partners.map(function (p) { return cour[p][st] || 0; }),
                                     backgroundColor: sc[st], borderRadius: 5, borderSkipped: false };
                        }) },
                        options: Object.assign({}, common, {
                            interaction: { mode: "index", intersect: false },
                            plugins: { legend: { position: "bottom", labels: { font: { size: 11 }, usePointStyle: true } },
                                tooltip: { callbacks: {
                                    label: function (ctx) { return " " + ctx.dataset.label + ": " + ctx.parsed.y + " parcels"; },
                                    footer: function (items) {
                                        var t = items.reduce(function (s, i) { return s + (i.parsed.y || 0); }, 0);
                                        return "Total: " + t + " parcels";
                                    } } } },
                            scales: {
                                x: { grid: { display: false }, ticks: { font: { size: 12 } } },
                                y: { beginAtZero: true, ticks: { precision: 0, font: { size: 11 } }, grid: { color: "rgba(0,0,0,0.05)" } }
                            }
                        })
                    });
                }
            }
        }, 400);
    });
}

function _prg_load_chartjs(cb) {
    if (window.Chart && typeof window.Chart.register === "function") { cb(); return; }
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js";
    s.onload = function () { cb(); };
    s.onerror = function () { frappe.msgprint({ title: "Error", message: "Failed to load Chart.js.", indicator: "red" }); };
    document.head.appendChild(s);
}

/* ── DOWNLOAD EXCEL ──────────────────────────────────────────── */
function _prg_download_excel() {
    if (!_prg_get_data_rows().length) { frappe.msgprint({ title: "No Data", message: "Run the report first.", indicator: "orange" }); return; }
    frappe.show_alert({ message: "Preparing Excel…", indicator: "blue" }, 2);
    _prg_load_sheetjs(function () {
        var wb = _prg_build_wb(); if (!wb) return;
        var fname = "TAAL_Pharmacy_Register_" + _prg_view() + "_" + frappe.datetime.nowdate() + ".xlsx";
        XLSX.writeFile(wb, fname);
        frappe.show_alert({ message: "Downloaded: " + fname, indicator: "green" }, 4);
    });
}
function _prg_build_wb() {
    var rows = _prg_get_data_rows(), cols = frappe.query_report.columns || [];
    if (!rows.length) return null;
    var ws_data = [cols.map(function (c) { return c.label || c.fieldname; })];
    rows.forEach(function (r) {
        ws_data.push(cols.map(function (c) {
            var val = r[c.fieldname]; if (val === undefined || val === null) return "";
            var ft = (c.fieldtype || "").toLowerCase();
            if (ft === "currency" || ft === "float") return parseFloat(val) || 0;
            if (ft === "int" || ft === "check") return parseInt(val) || 0;
            return String(val).replace(/<[^>]*>/g, "").trim();
        }));
    });
    var wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(ws_data);
    ws["!cols"] = ws_data[0].map(function (_, ci) {
        var mx = ws_data.reduce(function (acc, row) { return Math.max(acc, String(row[ci] || "").length); }, 10);
        return { wch: Math.min(40, mx + 2) };
    });
    XLSX.utils.book_append_sheet(wb, ws, "Pharmacy Register");
    return wb;
}
function _prg_load_sheetjs(cb) {
    if (window.XLSX) { cb(); return; }
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    s.onload = function () { cb(); };
    s.onerror = function () { frappe.msgprint({ title: "Error", message: "Failed to load SheetJS.", indicator: "red" }); };
    document.head.appendChild(s);
}

/* ── DOWNLOAD PDF ────────────────────────────────────────────── */
function _prg_download_pdf() {
    var rows = _prg_get_data_rows(), cols = frappe.query_report.columns || [];
    if (!rows.length) { frappe.msgprint({ title: "No Data", message: "Run the report first.", indicator: "orange" }); return; }
    var fa = [];
    try { var fv = frappe.query_report.get_filter_values(); Object.keys(fv).forEach(function (k) { if (fv[k]) fa.push(k.replace(/_/g, " ") + ": " + fv[k]); }); } catch (e) { /* none */ }
    var a = _prg_aggregate(rows);
    var html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>TAAL+ Pharmacy Register</title>'
        + "<style>body{font-family:Arial,sans-serif;font-size:9.5px;margin:18px 22px;color:#1e293b;}"
        + ".rpt-title{font-size:15px;font-weight:700;color:#1e3a5f;margin-bottom:3px;}"
        + ".rpt-meta{font-size:9px;color:#64748b;margin-bottom:4px;}.rpt-filters{font-size:9px;color:#475569;margin-bottom:8px;font-style:italic;}"
        + ".rpt-kpi{font-size:9.5px;color:#1e3a5f;margin-bottom:12px;font-weight:700;}"
        + "table{width:100%;border-collapse:collapse;}thead tr th{background:#1e3a5f;color:#fff;padding:6px 7px;font-size:9px;font-weight:700;text-align:left;white-space:nowrap;border:1px solid #2563eb;}"
        + "tbody tr td{padding:4px 7px;font-size:9px;border:1px solid #e2e8f0;vertical-align:top;}tbody tr:nth-child(even) td{background:#f8fafc;}"
        + ".rpt-footer{margin-top:12px;font-size:8.5px;color:#94a3b8;text-align:right;}"
        + "@page{size:A4 landscape;margin:12mm 10mm;}@media print{body{margin:0;}thead{display:table-header-group;}tr{page-break-inside:avoid;}}"
        + "</style></head><body>"
        + '<div class="rpt-title">TAAL+ Pharmacy Register</div>'
        + '<div class="rpt-meta">Generated: ' + frappe.datetime.now_datetime() + " &nbsp;|&nbsp; Rows: " + rows.length + " &nbsp;|&nbsp; View: " + _prg_view() + "</div>"
        + (fa.length ? '<div class="rpt-filters">Filters: ' + _prg_escape(fa.join(" | ")) + "</div>" : "")
        + '<div class="rpt-kpi">Entries ' + a.entries + " &nbsp;·&nbsp; Sales " + _prg_inr_precise(a.sales)
        + " &nbsp;·&nbsp; Collected " + _prg_inr_precise(a.collected) + " &nbsp;·&nbsp; Balance " + _prg_inr_precise(a.balance) + "</div>"
        + "<table><thead><tr>";
    cols.forEach(function (c) { html += "<th>" + _prg_escape(c.label || c.fieldname) + "</th>"; });
    html += "</tr></thead><tbody>";
    rows.forEach(function (r) {
        html += "<tr>";
        cols.forEach(function (c) {
            var val = (r[c.fieldname] !== undefined && r[c.fieldname] !== null) ? r[c.fieldname] : "";
            html += "<td>" + _prg_escape(String(val).replace(/<[^>]*>/g, "").trim()) + "</td>";
        });
        html += "</tr>";
    });
    html += '</tbody></table><div class="rpt-footer">TAAL+ Healthcare ERPNext &nbsp;&#x2022;&nbsp; Confidential — contains patient information</div>'
        + '<script>window.onload=function(){document.title="TAAL_Pharmacy_Register_' + frappe.datetime.nowdate() + '";setTimeout(function(){window.print();},400);};<\/script></body></html>';
    var win = window.open("", "_blank");
    if (!win) { frappe.msgprint({ title: "Popup Blocked", message: "Allow popups, then click PDF again.", indicator: "orange" }); return; }
    win.document.open(); win.document.write(html); win.document.close();
}

/* ── EMAIL DIALOG ────────────────────────────────────────────── */
function _prg_open_email_dialog() {
    var dlg = new frappe.ui.Dialog({
        title: "&#9993; Email Report — Pharmacy Register",
        fields: [
            { fieldname: "recipient", fieldtype: "Data", label: "Recipient Email", options: "Email", reqd: 1 },
            { fieldname: "subject", fieldtype: "Data", label: "Subject", default: "TAAL+ Pharmacy Register — " + frappe.datetime.nowdate() },
            { fieldname: "note", fieldtype: "Small Text", label: "Additional Note (optional)" },
            { fieldname: "privacy", fieldtype: "HTML",
              options: '<div style="font-size:11px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;">This report contains patient names, mobile numbers and medicines. Send it only to people who are allowed to see patient information.</div>' }
        ],
        primary_action_label: "Send Email",
        primary_action: function (vals) {
            if (!vals.recipient) { frappe.msgprint({ title: "Required", message: "Please enter a recipient email.", indicator: "orange" }); return; }
            var cols = frappe.query_report.columns || [], data = _prg_get_data_rows();
            var a = _prg_aggregate(data);
            var tbl = '<div style="font-family:Arial,sans-serif;font-size:12px;">';
            if (vals.note) tbl += '<p style="margin:0 0 12px;">' + frappe.utils.escape_html(vals.note) + "</p>";
            tbl += '<p style="margin:0 0 6px;font-weight:700;color:#1e3a5f;">Entries ' + a.entries + " · Sales " + _prg_inr_precise(a.sales)
                + " · Collected " + _prg_inr_precise(a.collected) + " · Balance " + _prg_inr_precise(a.balance) + "</p>";
            tbl += '<p style="color:#9ca3af;font-size:11px;margin:0 0 10px;">Generated on ' + frappe.datetime.nowdate()
                + " from TAAL+ Healthcare ERPNext. Total rows: " + data.length + "</p>";
            tbl += '<table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr style="background:#1e3a5f;">';
            cols.forEach(function (c) { tbl += '<th style="padding:8px 10px;color:#fff;font-size:11px;font-weight:600;border:1px solid #2563eb;white-space:nowrap;">' + frappe.utils.escape_html(c.label || c.fieldname) + "</th>"; });
            tbl += "</tr>";
            data.forEach(function (r, i) {
                tbl += '<tr style="background:' + (i % 2 === 0 ? "#f8fafc" : "#fff") + ';">';
                cols.forEach(function (c) {
                    var val = (r[c.fieldname] !== undefined && r[c.fieldname] !== null) ? r[c.fieldname] : "";
                    val = String(val).replace(/<[^>]*>/g, "").trim();
                    tbl += '<td style="padding:6px 10px;border:1px solid #e2e8f0;font-size:11px;color:#1e293b;">' + frappe.utils.escape_html(val) + "</td>";
                });
                tbl += "</tr>";
            });
            tbl += "</table></div>";
            var btn = dlg.get_primary_btn(); btn.prop("disabled", true).text("Sending…");
            frappe.call({
                method: "frappe.core.doctype.communication.email.make",
                args: { recipients: vals.recipient, subject: vals.subject || "TAAL+ Pharmacy Register", content: tbl, send_email: 1 },
                callback: function () { dlg.hide(); frappe.show_alert({ message: "Email sent to " + vals.recipient, indicator: "green" }, 5); },
                error: function () { btn.prop("disabled", false).text("Send Email"); frappe.show_alert({ message: "Failed to send.", indicator: "red" }, 5); }
            });
        }
    });
    dlg.show();
}

/* ── STYLES (same design as the GST report's panel) ──────────── */
function _prg_inject_styles() {
    if (document.getElementById("prg-styles")) return;
    var s = document.createElement("style"); s.id = "prg-styles";
    s.textContent =
        ".prg-kpi-panel-wrap{padding:6px 0 6px;border-bottom:1px solid #e9ecef;margin-bottom:10px;"
        + "  container-type:inline-size;container-name:prgkpi;}"
        + ".prg-kpi-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:14px 2px 8px;}"
        + "@container prgkpi (min-width:560px){.prg-kpi-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;}}"
        + "@supports not (container-type:inline-size){"
        + "  @media (min-width:768px){.prg-kpi-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;}}}"
        + ".prg-kpi-card{background:#ffffff;border:1px solid #d1d8dd;border-radius:12px;min-width:0;"
        + "  padding:16px 10px 14px;text-align:center;cursor:default;position:relative;"
        + "  overflow:hidden;transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease;"
        + "  box-shadow:0 1px 4px rgba(0,0,0,.06);}"
        + ".prg-kpi-card::before{content:'';display:block;position:absolute;"
        + "  top:0;left:0;right:0;height:4px;background:var(--card-accent,#2490ef);border-radius:12px 12px 0 0;}"
        + "@media (hover:hover){.prg-kpi-card:hover{transform:translateY(-3px);"
        + "  box-shadow:0 6px 18px rgba(0,0,0,.12);border-color:#b0bec5;}}"
        + ".prg-kpi-icon{font-size:18px;line-height:1;margin-bottom:6px;margin-top:2px;}"
        + ".prg-kpi-val{font-size:19px;font-weight:700;line-height:1.2;margin-bottom:6px;letter-spacing:-.2px;"
        + "  white-space:nowrap;font-variant-numeric:tabular-nums;}"
        + ".prg-kpi-lbl{font-size:10px;font-weight:600;color:#6c757d;text-transform:uppercase;"
        + "  letter-spacing:.5px;line-height:1.35;overflow-wrap:break-word;}"
        + "@media (prefers-reduced-motion:reduce){.prg-kpi-card{transition:none;}}";
    document.head.appendChild(s);
}

/* Each figure stays on one line; a figure too long for its card is shrunk. */
function _prg_fit_vals(root) {
    if (!root) return;
    root.querySelectorAll(".prg-kpi-val").forEach(function (el) {
        el.style.fontSize = "";
        var size = parseFloat(window.getComputedStyle(el).fontSize) || 19;
        while (size > 11 && el.scrollWidth > el.clientWidth + 1) { size -= 1; el.style.fontSize = size + "px"; }
    });
}

/* ── UTILITIES ───────────────────────────────────────────────── */
function _prg_count_up(el, target, accent) {
    var cur = 0, step = Math.max(1, Math.ceil(target / 40));
    el.textContent = "0"; if (accent) el.style.color = accent;
    var t = setInterval(function () {
        cur += step;
        if (cur >= target) { el.textContent = _prg_num(target); clearInterval(t); }
        else { el.textContent = _prg_num(cur); }
    }, 30);
}
function _prg_num(v) { return (parseInt(v) || 0).toLocaleString("en-IN"); }
function _prg_inr(v) {
    var n = parseFloat(v) || 0;
    if (n >= 10000000) return "₹" + (n / 10000000).toFixed(2) + " Cr";
    if (n >= 100000) return "₹" + (n / 100000).toFixed(2) + " L";
    return "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}
function _prg_inr_precise(v) {
    var n = parseFloat(v) || 0;
    if (n >= 10000000) return "₹" + (n / 10000000).toFixed(2) + " Cr";
    return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function _prg_escape(str) {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
