// Copyright (c) 2026, TAAL+ Healthcare
// Pharmacy Entry list: opens on today's entries; colour shows the delivery
// type and, for parcels, where the parcel is.
// End-of-day buttons: "Print Courier Labels" and "Dispatch Parcels".

const PE_LABELS = "taal_inventory.utils.pharmacy_labels.";

frappe.listview_settings["Pharmacy Entry"] = {
	add_fields: ["delivery_type", "courier_status", "is_imported", "grand_total", "payment_mode"],
	filters: [["entry_date", "=", frappe.datetime.get_today()]],
	hide_name_column: true,

	onload(listview) {
		listview.page.add_inner_button(__("Print Courier Labels"), () => pe_print_labels_dialog(listview));
		listview.page.add_inner_button(__("Dispatch Parcels"), () => pe_dispatch_dialog({ listview }));
	},

	get_indicator(doc) {
		if (doc.is_imported) return [__("Imported"), "gray", "is_imported,=,1"];
		if (doc.delivery_type === "Courier") {
			if (doc.courier_status === "Dispatched") return [__("Dispatched"), "green", "courier_status,=,Dispatched"];
			if (doc.courier_status === "Label Printed") return [__("Label Printed"), "blue", "courier_status,=,Label Printed"];
			return [__("Courier: Booked"), "orange", "courier_status,=,Booked"];
		}
		return [__("Walk-In"), "green", "delivery_type,=,Walk-In"];
	},
};

// ─────────────────────────────────────────────────────────────────────────────
// Print Courier Labels
// ─────────────────────────────────────────────────────────────────────────────

function pe_print_labels_dialog(listview) {
	const d = new frappe.ui.Dialog({
		title: __("Print Courier Labels"),
		fields: [
			{ fieldtype: "Date", fieldname: "date", label: __("Date"), default: frappe.datetime.get_today(), reqd: 1 },
			{
				fieldtype: "Check",
				fieldname: "include_printed",
				label: __("Also reprint labels already printed"),
				default: 0,
			},
			{ fieldtype: "HTML", fieldname: "preview" },
		],
		primary_action_label: __("Open Labels PDF"),
		primary_action(values) {
			const names = (d._rows || []).map((r) => r.name);
			if (!names.length) {
				frappe.msgprint(__("There are no courier parcels to print for this date."));
				return;
			}
			pe_open_labels_pdf(names);
			d.hide();
			pe_confirm_printed(names, () => listview && listview.refresh());
		},
	});

	const load = () => {
		const v = d.get_values(true) || {};
		frappe.call({
			method: PE_LABELS + "preview_labels",
			args: { date: v.date, include_printed: v.include_printed ? 1 : 0 },
			callback(r) {
				d._rows = r.message || [];
				const esc = frappe.utils.escape_html;
				const html = d._rows.length
					? `<p><b>${__("{0} label(s), {1} page(s)", [d._rows.length, Math.ceil(d._rows.length / 6)])}</b></p>
					   <ol style="max-height:260px;overflow:auto;padding-left:20px">${d._rows
							.map((x) => `<li>${esc(x.patient_name || "")} <span class="text-muted">· ${esc(x.city || "")} ${esc(x.pincode || "")}${x.courier_status === "Label Printed" ? " · " + __("printed before") : ""}</span></li>`)
							.join("")}</ol>`
					: `<p class="text-muted">${__("No courier parcels waiting for a label on this date.")}</p>`;
				d.fields_dict.preview.$wrapper.html(html);
			},
		});
	};
	d.fields_dict.date.df.onchange = load;
	d.fields_dict.include_printed.df.onchange = load;
	d.show();
	load();
}

function pe_open_labels_pdf(names) {
	const url =
		"/api/method/" + PE_LABELS + "download_labels?names=" + encodeURIComponent(JSON.stringify(names));
	window.open(url, "_blank");
}

function pe_confirm_printed(names, done) {
	// Status changes only after the pharmacist says the print came out well.
	setTimeout(() => {
		frappe.confirm(
			__("Did the labels print correctly? Click Yes to mark these parcels as 'Label Printed'."),
			() =>
				frappe.call({
					method: PE_LABELS + "mark_labels_printed",
					args: { names },
					callback(r) {
						frappe.show_alert({ message: __("{0} parcel(s) marked Label Printed.", [(r.message || {}).updated || 0]), indicator: "green" }, 4);
						done && done();
					},
				})
		);
	}, 800);
}

// ─────────────────────────────────────────────────────────────────────────────
// Dispatch Parcels: type the AWB / Docket numbers, mark Dispatched
// ─────────────────────────────────────────────────────────────────────────────

function pe_dispatch_dialog(opts) {
	const d = new frappe.ui.Dialog({
		title: __("Dispatch Parcels"),
		size: "large",
		fields: [
			{ fieldtype: "Date", fieldname: "date", label: __("Date"), default: frappe.datetime.get_today(), reqd: 1 },
			{ fieldtype: "HTML", fieldname: "list" },
		],
		primary_action_label: __("Save and Mark Dispatched"),
		primary_action() {
			const rows = [];
			d.fields_dict.list.$wrapper.find("input.pe-awb").each(function () {
				rows.push({ name: $(this).attr("data-name"), awb_number: $(this).val() });
			});
			if (!rows.length) {
				d.hide();
				return;
			}
			frappe.call({
				method: PE_LABELS + "save_awb_and_dispatch",
				args: { rows },
				freeze: true,
				callback(r) {
					const res = r.message || {};
					const n = (res.dispatched || []).length;
					const missing = (res.missing_awb || []).length;
					d.hide();
					if (missing) {
						frappe.msgprint(__("{0} parcel(s) marked Dispatched. {1} parcel(s) still need an AWB / Docket number and were left as they were.", [n, missing]));
					} else {
						frappe.show_alert({ message: __("{0} parcel(s) marked Dispatched.", [n]), indicator: "green" }, 4);
					}
					opts.listview && opts.listview.refresh();
					opts.frm && opts.frm.reload_doc();
				},
			});
		},
	});

	const load = () => {
		const v = d.get_values(true) || {};
		frappe.call({
			method: PE_LABELS + "dispatch_list",
			args: opts.names ? { names: opts.names } : { date: v.date },
			callback(r) {
				const rows = r.message || [];
				const esc = frappe.utils.escape_html;
				const html = rows.length
					? `<p class="text-muted">${__("Type the AWB / Docket number for each parcel handed to the courier. Parcels left blank are not marked.")}</p>
					   <table class="table table-bordered" style="margin:0">
						<thead><tr><th>${__("Patient")}</th><th>${__("City")}</th><th>${__("Courier")}</th><th style="width:38%">${__("AWB / Docket Number")}</th></tr></thead>
						<tbody>${rows
							.map(
								(x) => `<tr>
							<td>${esc(x.patient_name || "")}</td><td>${esc(x.city || "")}</td><td>${esc(x.courier_partner || "")}</td>
							<td><input class="form-control pe-awb" data-name="${esc(x.name)}" value="${esc(x.awb_number || "")}" autocomplete="off"></td></tr>`
							)
							.join("")}</tbody></table>`
					: `<p class="text-muted">${__("No parcels waiting to be dispatched on this date.")}</p>`;
				d.fields_dict.list.$wrapper.html(html);
				// Enter moves to the next AWB box, so a scanner or fast typing works.
				const inputs = d.fields_dict.list.$wrapper.find("input.pe-awb");
				inputs.on("keydown", function (e) {
					if (e.key === "Enter") {
						e.preventDefault();
						const i = inputs.index(this);
						if (i < inputs.length - 1) inputs.eq(i + 1).focus();
					}
				});
				setTimeout(() => inputs.first().focus(), 200);
			},
		});
	};
	if (opts.names) d.set_df_property("date", "hidden", 1);
	d.fields_dict.date.df.onchange = load;
	d.show();
	load();
}
