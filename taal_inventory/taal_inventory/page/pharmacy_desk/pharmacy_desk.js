// ================================================================
//  Pharmacy Desk  —  /app/pharmacy-desk
//  Today's to-do for the pharmacy, then the chosen period:
//  sales, walk-in vs courier, payments, medicines, doctors,
//  sources, states, new vs returning patients, parcels still
//  to dispatch and balances still to collect.
//  Backend: taal_inventory.utils.pharmacy_dashboard.get_dashboard
// ================================================================

frappe.pages["pharmacy-desk"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: __("Pharmacy Desk"), single_column: true });
	const desk = new PharmacyDesk(page);
	wrapper.pharmacy_desk = desk;
	desk.load();
};

frappe.pages["pharmacy-desk"].on_page_show = function (wrapper) {
	if (wrapper.pharmacy_desk) wrapper.pharmacy_desk.load();
};

class PharmacyDesk {
	constructor(page) {
		this.page = page;
		this.preset = "Last 30 Days";
		this.make_filters();
		this.$body = $(`<div class="pd-wrap"></div>`).appendTo(page.main);
		this.add_style();
		page.set_primary_action(__("New Entry"), () => frappe.new_doc("Pharmacy Entry"), "add");
		page.add_inner_button(__("Pharmacy Register Report"), () => frappe.set_route("query-report", "Pharmacy Register"));
		page.add_inner_button(__("All Entries"), () => frappe.set_route("List", "Pharmacy Entry"));
	}

	make_filters() {
		const today = frappe.datetime.get_today();
		this.f_preset = this.page.add_field({
			fieldname: "preset", label: __("Period"), fieldtype: "Select",
			options: ["Today", "Last 7 Days", "Last 30 Days", "This Month", "Last Month", "This Financial Year", "Last 12 Months", "Custom"].join("\n"),
			default: this.preset,
			change: () => { this.apply_preset(); this.load(); },
		});
		this.f_from = this.page.add_field({ fieldname: "from_date", label: __("From"), fieldtype: "Date", change: () => this.custom_change() });
		this.f_to = this.page.add_field({ fieldname: "to_date", label: __("To"), fieldtype: "Date", default: today, change: () => this.custom_change() });
		this.f_company = this.page.add_field({ fieldname: "company", label: __("Company"), fieldtype: "Link", options: "Company", change: () => this.load() });
		this.f_hist = this.page.add_field({ fieldname: "include_imported", label: __("Include Old Register"), fieldtype: "Check", default: 1, change: () => this.load() });
		this.apply_preset();
	}

	apply_preset() {
		const p = this.f_preset.get_value();
		const t = frappe.datetime.get_today();
		const add = frappe.datetime.add_days, addm = frappe.datetime.add_months;
		let from = t, to = t;
		if (p === "Last 7 Days") from = add(t, -6);
		else if (p === "Last 30 Days") from = add(t, -29);
		else if (p === "This Month") from = moment(t).startOf("month").format("YYYY-MM-DD");
		else if (p === "Last Month") {
			from = moment(addm(t, -1)).startOf("month").format("YYYY-MM-DD");
			to = moment(addm(t, -1)).endOf("month").format("YYYY-MM-DD");
		}
		else if (p === "This Financial Year") {
			const d = frappe.datetime.str_to_obj(t);
			const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
			from = y + "-04-01";
		} else if (p === "Last 12 Months") from = add(addm(t, -12), 1);
		else if (p === "Custom") return;
		this._setting = true;
		this.f_from.set_value(from);
		this.f_to.set_value(to);
		this._setting = false;
	}

	custom_change() {
		if (this._setting) return;
		if (this.f_preset.get_value() !== "Custom") this.f_preset.set_value("Custom");
		this.load();
	}

	load() {
		if (this._loading) return;
		this._loading = true;
		frappe.call({
			method: "taal_inventory.utils.pharmacy_dashboard.get_dashboard",
			args: {
				from_date: this.f_from.get_value(),
				to_date: this.f_to.get_value(),
				company: this.f_company.get_value() || null,
				include_imported: this.f_hist.get_value() ? 1 : 0,
			},
			callback: (r) => { this.render(r.message || {}); },
			always: () => { this._loading = false; },
		});
	}

	// ── helpers ────────────────────────────────────────────────────────────
	money(v) { return format_currency(flt(v), "INR", 0); }
	esc(v) { return frappe.utils.escape_html(v == null ? "" : String(v)); }
	change(cur, prev) {
		cur = flt(cur); prev = flt(prev);
		if (!prev) return "";
		const pct = ((cur - prev) / prev) * 100;
		const up = pct >= 0;
		return `<span class="pd-delta ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}%</span>`;
	}
	tile(label, value, sub, cls) {
		return `<div class="pd-tile ${cls || ""}"><div class="pd-tile-label">${label}</div><div class="pd-tile-value">${value}</div><div class="pd-tile-sub">${sub || ""}</div></div>`;
	}
	list_table(rows, cols) {
		if (!rows || !rows.length) return `<div class="pd-empty">${__("Nothing in this period")}</div>`;
		return `<table class="pd-table"><thead><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("")}</tr></thead>
			<tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${c.fmt ? c.fmt(r) : this.esc(r[c.key])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
	}

	render(d) {
		const k = d.kpis || {}, p = d.previous || {}, t = d.today || {};
		const go_list = (filters) => `frappe.set_route('List','Pharmacy Entry',${JSON.stringify(filters).replace(/"/g, "&quot;")})`;

		const todo = [];
		if (cint(t.to_print)) todo.push(`<a class="pd-todo warn" onclick="${go_list({ courier_status: "Booked" })}"><b>${cint(t.to_print)}</b> ${__("parcel(s) waiting for a label")}</a>`);
		if (cint(t.to_dispatch)) todo.push(`<a class="pd-todo info" onclick="${go_list({ courier_status: "Label Printed" })}"><b>${cint(t.to_dispatch)}</b> ${__("parcel(s) to hand to the courier")}</a>`);
		if (!todo.length) todo.push(`<div class="pd-todo ok">${__("All of today's parcels are done.")}</div>`);

		this.$body.html(`
			<div class="pd-section-title">${__("Today")} · ${frappe.datetime.str_to_user(frappe.datetime.get_today())}</div>
			<div class="pd-tiles">
				${this.tile(__("Entries"), cint(t.entries), `${cint(t.walkins)} ${__("walk-in")} · ${cint(t.couriers)} ${__("courier")}`)}
				${this.tile(__("Sales"), this.money(t.sales), `${cint(t.patients)} ${__("patients")}`, "green")}
				${this.tile(__("Collected Later"), this.money(t.balance), __("credit / part payment"), flt(t.balance) ? "red" : "")}
				${this.tile(__("Parcels Dispatched"), cint(t.dispatched), `${cint(t.to_print) + cint(t.to_dispatch)} ${__("still open")}`, "orange")}
			</div>
			<div class="pd-todos">${todo.join("")}</div>

			<div class="pd-section-title">${__("Period")} · ${frappe.datetime.str_to_user(d.from_date)} – ${frappe.datetime.str_to_user(d.to_date)} <span class="text-muted">(${__("compared with the {0} days before", [d.days])})</span></div>
			<div class="pd-tiles">
				${this.tile(__("Total Sales"), this.money(k.sales), this.change(k.sales, p.sales), "green")}
				${this.tile(__("Entries"), cint(k.entries), this.change(k.entries, p.entries))}
				${this.tile(__("Walk-Ins"), cint(k.walkins), this.change(k.walkins, p.walkins))}
				${this.tile(__("Couriers"), cint(k.couriers), this.change(k.couriers, p.couriers), "orange")}
				${this.tile(__("Patients"), cint(k.patients), `${cint((d.patients || {}).new)} ${__("new")} · ${cint((d.patients || {}).returning)} ${__("returning")}`)}
				${this.tile(__("Average Bill"), this.money(k.avg_bill), this.change(k.avg_bill, p.avg_bill))}
				${this.tile(__("Shipping Charged"), this.money(k.shipping), "")}
				${this.tile(__("Collected by Proxy"), cint(k.proxy), __("walk-ins"))}
			</div>

			<div class="pd-grid">
				<div class="pd-card wide"><div class="pd-card-title">${__("Sales by {0}", [d.trend_unit === "month" ? __("month") : __("day")])}</div><div class="pd-chart-trend"></div></div>
				<div class="pd-card"><div class="pd-card-title">${__("Payment Modes")}</div><div class="pd-chart-pay"></div></div>
				<div class="pd-card"><div class="pd-card-title">${__("Top Medicines")}</div>
					${this.list_table(d.top_medicines, [
						{ label: __("Medicine"), key: "label" },
						{ label: __("Qty"), num: 1, fmt: (r) => flt(r.qty) },
						{ label: __("Amount"), num: 1, fmt: (r) => this.money(r.amount) },
					])}</div>
				<div class="pd-card"><div class="pd-card-title">${__("Referring Doctors")}</div>
					${this.list_table(d.top_doctors, [
						{ label: __("Doctor"), key: "label" },
						{ label: __("Entries"), num: 1, key: "entries" },
						{ label: __("Amount"), num: 1, fmt: (r) => this.money(r.amount) },
					])}</div>
				<div class="pd-card"><div class="pd-card-title">${__("Patient Sources")}</div>
					${this.list_table(d.top_sources, [
						{ label: __("Source"), key: "label" },
						{ label: __("Entries"), num: 1, key: "entries" },
						{ label: __("Amount"), num: 1, fmt: (r) => this.money(r.amount) },
					])}</div>
				<div class="pd-card"><div class="pd-card-title">${__("Courier States")}</div>
					${this.list_table(d.top_states, [
						{ label: __("State"), key: "label" },
						{ label: __("Parcels"), num: 1, key: "entries" },
						{ label: __("Amount"), num: 1, fmt: (r) => this.money(r.amount) },
					])}</div>
				<div class="pd-card"><div class="pd-card-title">${__("Parcels Not Yet Dispatched")}</div>
					${this.list_table(d.pending_parcels, [
						{ label: __("Patient"), fmt: (r) => `<a href="/app/pharmacy-entry/${encodeURIComponent(r.name)}">${this.esc(r.patient_name)}</a>` },
						{ label: __("City"), key: "city" },
						{ label: __("Status"), key: "courier_status" },
						{ label: __("Days"), num: 1, fmt: (r) => (cint(r.age) > 1 ? `<b style="color:var(--red-600)">${cint(r.age)}</b>` : cint(r.age)) },
					])}</div>
				<div class="pd-card"><div class="pd-card-title">${__("Balances to Collect")} · ${this.money(d.balance_total)}</div>
					${this.list_table(d.balances, [
						{ label: __("Patient"), fmt: (r) => `<a href="/app/pharmacy-entry/${encodeURIComponent(r.name)}">${this.esc(r.patient_name)}</a>` },
						{ label: __("Date"), fmt: (r) => frappe.datetime.str_to_user(r.entry_date) },
						{ label: __("Mode"), key: "payment_mode" },
						{ label: __("Balance"), num: 1, fmt: (r) => this.money(r.balance_amount) },
					])}</div>
			</div>`);

		const trend = d.trend || [];
		if (trend.length) {
			new frappe.Chart(this.$body.find(".pd-chart-trend")[0], {
				type: "bar", height: 260, barOptions: { stacked: 1, spaceRatio: 0.4 },
				colors: ["#2E7D32", "#EF6C00"],
				data: {
					labels: trend.map((r) => (d.trend_unit === "month" ? r.label : frappe.datetime.str_to_user(r.label))),
					datasets: [
						{ name: __("Walk-In"), values: trend.map((r) => flt(r.walkin)) },
						{ name: __("Courier"), values: trend.map((r) => flt(r.courier)) },
					],
				},
				tooltipOptions: { formatTooltipY: (v) => this.money(v) },
			});
		} else {
			this.$body.find(".pd-chart-trend").html(`<div class="pd-empty">${__("Nothing in this period")}</div>`);
		}
		const pay = d.payment || [];
		if (pay.length) {
			new frappe.Chart(this.$body.find(".pd-chart-pay")[0], {
				type: "donut", height: 260,
				data: { labels: pay.map((r) => r.label), datasets: [{ values: pay.map((r) => flt(r.amount)) }] },
				tooltipOptions: { formatTooltipY: (v) => this.money(v) },
			});
		} else {
			this.$body.find(".pd-chart-pay").html(`<div class="pd-empty">${__("Nothing in this period")}</div>`);
		}
	}

	add_style() {
		if (document.getElementById("pharmacy-desk-style")) return;
		$(`<style id="pharmacy-desk-style">
			.pd-wrap { padding: 4px 0 40px; }
			.pd-section-title { font-weight: 600; font-size: 15px; margin: 18px 2px 10px; }
			.pd-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
			.pd-tile { background: var(--card-bg); border: 1px solid var(--border-color); border-left: 4px solid var(--blue-500); border-radius: 10px; padding: 12px 14px; }
			.pd-tile.green { border-left-color: var(--green-500); } .pd-tile.orange { border-left-color: var(--orange-500); } .pd-tile.red { border-left-color: var(--red-500); }
			.pd-tile-label { color: var(--text-muted); font-size: 12px; }
			.pd-tile-value { font-size: 22px; font-weight: 700; margin-top: 2px; }
			.pd-tile-sub { font-size: 12px; color: var(--text-muted); min-height: 16px; }
			.pd-delta.up { color: var(--green-600); font-weight: 600; } .pd-delta.down { color: var(--red-600); font-weight: 600; }
			.pd-todos { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
			.pd-todo { padding: 8px 14px; border-radius: 8px; cursor: pointer; text-decoration: none !important; }
			.pd-todo.warn { background: var(--orange-50, #fff3e0); color: var(--orange-700, #e65100); }
			.pd-todo.info { background: var(--blue-50, #e3f2fd); color: var(--blue-700, #1565c0); }
			.pd-todo.ok { background: var(--green-50, #e8f5e9); color: var(--green-700, #2e7d32); cursor: default; }
			.pd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; margin-top: 16px; }
			.pd-card { background: var(--card-bg); border: 1px solid var(--border-color); border-radius: 10px; padding: 12px 14px; overflow: hidden; }
			.pd-card.wide { grid-column: span 2; } @media (max-width: 900px) { .pd-card.wide { grid-column: span 1; } }
			.pd-card-title { font-weight: 600; margin-bottom: 8px; }
			.pd-table { width: 100%; font-size: 13px; } .pd-table th { color: var(--text-muted); font-weight: 500; border-bottom: 1px solid var(--border-color); padding: 4px 6px; }
			.pd-table td { padding: 5px 6px; border-bottom: 1px solid var(--subtle-fg); } .pd-table .num { text-align: right; white-space: nowrap; }
			.pd-empty { color: var(--text-muted); padding: 18px 0; text-align: center; }
		</style>`).appendTo("head");
	}
}
