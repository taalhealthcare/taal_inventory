// Copyright (c) 2026, TAAL+ Healthcare
//
// Pharmacy Entry form. Built for speed and for a non-technical user:
//   1. type the mobile number → the patient fills in by themselves
//   2. "Repeat Last Visit" copies last time's medicines at today's prices
//   3. Ctrl+S saves; if a saved courier address was changed, one clear
//      question is asked before saving.
// Server logic: taal_inventory/utils/pharmacy_entry.py

const PE_API = "taal_inventory.utils.pharmacy_entry.";
const PE_ADDR_FIELDS = ["address_line1", "address_line2", "city", "pincode", "state", "country"];

frappe.ui.form.on("Pharmacy Entry", {
	setup(frm) {
		frm.set_query("medicine", "items", () => ({ query: PE_API + "search_medicines" }));
		frm.set_query("referring_doctor", () => ({ filters: { disabled: 0 } }));
		frm.set_query("patient_source", () => ({ filters: { disabled: 0 } }));
		frm.set_query("customer", () => ({ filters: { disabled: 0 } }));
	},

	refresh(frm) {
		if (frm.doc.is_imported) {
			frm.disable_form();
			frm.set_intro(__("Imported from the old register. This entry cannot be changed."), "blue");
		}

		pe_bind_mobile_typing(frm);
		pe_render_last_visit(frm);

		if (frm.is_new()) {
			setTimeout(() => pe_focus(frm, "mobile_no"), 400);
		} else {
			frm.add_custom_button(__("New Entry"), () => frappe.new_doc("Pharmacy Entry"));
			pe_courier_buttons(frm);
			pe_invoice_button(frm);
			// Load the saved address and last visit for this patient once,
			// so an address edit on an old entry is also checked.
			if (!frm._pe_loaded && (frm.doc.customer || frm.doc.mobile_no) && !frm.doc.is_imported) {
				frm._pe_loaded = true;
				pe_load_context(frm, { only_snapshot: true });
			}
		}
	},

	after_save(frm) {
		frm._pe_address_decided = false;
		frm._pe_loaded = false;
	},

	// ── Patient ─────────────────────────────────────────────────────────────
	mobile_no(frm) {
		const m = pe_normalize_mobile(frm.doc.mobile_no);
		if (m && m !== frm.doc.mobile_no) {
			frm.set_value("mobile_no", m);
			return; // the change above re-runs this handler
		}
		if (m.length === 10) pe_lookup_mobile(frm, m);
	},

	customer(frm) {
		// Runs when the pharmacist picks a patient by name. Values set by
		// the form itself are skipped (set_value runs this asynchronously).
		if (frm.doc.customer && frm.doc.new_patient_confirmed) frm.set_value("new_patient_confirmed", 0);
		if (!frm.doc.customer || frm.doc.customer === frm._pe_customer_loaded) return;
		pe_load_context(frm, { customer: frm.doc.customer });
	},

	patient_name(frm) {
		// A NEW patient's name (nobody picked, the mobile matched nobody):
		// offer the patients already in ERPNext with this name.
		if (frm._pe_filling || frm.doc.is_imported || frm.doc.customer) return;
		if (frm.doc.new_patient_confirmed && frm._pe_confirmed_name !== frm.doc.patient_name) {
			frm.set_value("new_patient_confirmed", 0);
		}
		pe_check_name(frm);
	},

	repeat_last_visit(frm) {
		pe_repeat_last_visit(frm);
	},

	delivery_type(frm) {
		if (frm.doc.delivery_type === "Courier") {
			if (!frm.doc.country) frm.set_value("country", "India");
			if (!frm.doc.courier_partner) frm.set_value("courier_partner", "DTDC");
			if (!frm.doc.address_line1 && frm._pe_suggested_address) {
				pe_fill_address(frm, frm._pe_suggested_address);
			}
		} else if (frm.doc.payment_mode === "COD") {
			frm.set_value("payment_mode", "Cash");
		}
		pe_compute_totals(frm);
	},

	company(frm) {
		// Prices come from the batches of the chosen company.
		(frm.doc.items || []).forEach((row) => {
			if (row.medicine) pe_price_row(frm, row.doctype, row.name, false);
		});
	},

	// ── Courier ─────────────────────────────────────────────────────────────
	pincode(frm) {
		const pin = String(frm.doc.pincode || "").replace(/\D/g, "");
		if (pin.length !== 6 || frm.doc.country !== "India") return;
		frappe.call({
			method: PE_API + "pincode_details",
			args: { pincode: pin },
			callback(r) {
				const d = r.message || {};
				if (d.state && d.state !== frm.doc.state) frm.set_value("state", d.state);
				if (d.district && !frm.doc.city) frm.set_value("city", d.district);
				if (d.source === "prefix") {
					frappe.show_alert({ message: __("State filled from the pincode. Please check it."), indicator: "orange" }, 6);
				}
			},
		});
	},

	free_shipping(frm) {
		if (frm.doc.free_shipping) frm.set_value("shipping_charge", 0);
		pe_compute_totals(frm);
	},
	shipping_charge: pe_compute_totals,

	// ── Payment ─────────────────────────────────────────────────────────────
	payment_mode(frm) {
		if (frm.doc.payment_mode === "Part Payment") {
			frm.set_value("amount_paid", 0);
			setTimeout(() => pe_focus(frm, "amount_paid"), 200);
		}
		pe_compute_totals(frm);
	},
	amount_paid: pe_compute_totals,

	// ── Address check before saving ─────────────────────────────────────────
	validate(frm) {
		if (frm.doc.is_imported || frm.doc.delivery_type !== "Courier") return;
		const saved = frm._pe_profile; // the patient's saved address, if any
		if (!saved || frm._pe_address_decided) return;
		if (pe_same_address(saved, frm.doc)) return;
		frappe.validated = false;
		pe_address_dialog(frm, saved);
	},
});

frappe.ui.form.on("Pharmacy Entry Item", {
	medicine(frm, cdt, cdn) {
		pe_price_row(frm, cdt, cdn, true);
	},
	qty(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		frappe.model.set_value(cdt, cdn, "amount", flt(flt(row.qty) * flt(row.rate), 2));
	},
	rate(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		frappe.model.set_value(cdt, cdn, "amount", flt(flt(row.qty) * flt(row.rate), 2));
	},
	amount: pe_compute_totals,
	items_remove: pe_compute_totals,
});

// ─────────────────────────────────────────────────────────────────────────────
// Patient lookup
// ─────────────────────────────────────────────────────────────────────────────

function pe_normalize_mobile(value) {
	let d = String(value || "").replace(/\D/g, "");
	if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
	else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
	return d;
}

function pe_bind_mobile_typing(frm) {
	// Look the patient up as soon as the 10th digit is typed, without
	// waiting for the user to leave the field.
	const field = frm.fields_dict.mobile_no;
	if (!field || !field.$input) return;
	field.$input.off("input.pe").on(
		"input.pe",
		frappe.utils.debounce(() => {
			const m = pe_normalize_mobile(field.$input.val());
			if (m.length === 10 && m !== frm._pe_looked_up) {
				frm.set_value("mobile_no", m);
			}
		}, 250)
	);
}

function pe_lookup_mobile(frm, mobile) {
	if (frm._pe_looked_up === mobile || frm.doc.is_imported) return;
	frm._pe_looked_up = mobile;
	frappe.call({
		method: PE_API + "lookup_by_mobile",
		args: { mobile, exclude: frm.is_new() ? null : frm.doc.name },
		callback(r) {
			const res = r.message || {};
			if (!res.valid) {
				frappe.show_alert({ message: __("This does not look like a 10-digit mobile number."), indicator: "orange" }, 5);
				return;
			}
			if (res.shared) {
				// An agent's / staff number used for many patients: it identifies nobody.
				frappe.show_alert({
					message: __("{0} is used for many patients (an agent's or staff number). Pick the patient in 'Search Patient by Name'.", [mobile]),
					indicator: "orange",
				}, 8);
				setTimeout(() => pe_focus(frm, frm.doc.customer ? last_focus_target(frm) : "customer"), 200);
				return;
			}
			const matches = res.matches || [];
			const picked = frm.doc.customer;
			if (picked && (!matches.length || matches.some((m) => m.customer === picked))) {
				// The patient was already picked by name: keep them. On save the
				// mobile is added to their profile if they have none of their own.
				frappe.show_alert({ message: __("Patient kept: {0}.", [frm.doc.patient_name || picked]), indicator: "green" }, 4);
				return;
			}
			if (matches.length === 1 && !picked) {
				pe_load_context(frm, { customer: matches[0].customer, mobile });
			} else if (matches.length) {
				pe_choose_patient(frm, matches, mobile);
			} else {
				pe_new_patient(frm, mobile, res.history);
			}
		},
	});
}

function pe_choose_patient(frm, matches, mobile) {
	// Several patients share this number (for example family members).
	const d = new frappe.ui.Dialog({
		title: __("Who is the patient?"),
		fields: [{ fieldtype: "HTML", fieldname: "list" }],
	});
	const rows = matches
		.map(
			(m, i) => `
		<button class="btn btn-default btn-block text-left pe-pick" data-i="${i}" style="margin-bottom:8px;padding:10px 14px">
			<b>${frappe.utils.escape_html(m.patient_name || "")}</b>
			<span class="text-muted">${m.city ? " · " + frappe.utils.escape_html(m.city) : ""}
			${m.last_visit ? " · " + __("last visit") + " " + frappe.datetime.str_to_user(m.last_visit) : ""}</span>
		</button>`
		)
		.join("");
	d.fields_dict.list.$wrapper.html(`
		<p class="text-muted">${__("This mobile number belongs to more than one patient. Click the right one.")}</p>
		${rows}
		<button class="btn btn-primary-light btn-block pe-new" style="padding:10px 14px">
			${__("Someone else (new patient with this number)")}
		</button>`);
	d.fields_dict.list.$wrapper.find(".pe-pick").on("click", function () {
		const m = matches[cint($(this).attr("data-i"))];
		d.hide();
		pe_load_context(frm, { customer: m.customer, mobile });
	});
	d.fields_dict.list.$wrapper.find(".pe-new").on("click", () => {
		d.hide();
		pe_new_patient(frm, mobile, null);
	});
	d.show();
}

function pe_check_name(frm) {
	const name = (frm.doc.patient_name || "").trim();
	if (name.split(/\s+/).length < 2 || frm._pe_name_checked === name) return;
	frm._pe_name_checked = name;
	frappe.call({
		method: PE_API + "lookup_by_name",
		args: { patient_name: name, mobile: frm.doc.mobile_no || null, exclude: frm.is_new() ? null : frm.doc.name },
		callback(r) {
			const found = r.message || [];
			if (!found.length || frm.doc.customer || (frm.doc.patient_name || "").trim() !== name) return;
			pe_existing_by_name(frm, found, name);
		},
	});
}

function pe_existing_by_name(frm, found, name) {
	const d = new frappe.ui.Dialog({
		title: __("Already a patient?"),
		fields: [{ fieldtype: "HTML", fieldname: "list" }],
	});
	const rows = found
		.map((m, i) => {
			const bits = [
				m.has_own_mobile ? __("mobile ending {0}", [m.mobile_end]) : __("no mobile on file"),
				m.city || "",
				m.last_visit ? __("last visit") + " " + frappe.datetime.str_to_user(m.last_visit) : "",
				m.last_bill ? __("last bill") + " " + frappe.datetime.str_to_user(m.last_bill) : "",
			].filter(Boolean).join(" · ");
			return `
			<button class="btn btn-default btn-block text-left pe-pick" data-i="${i}" style="margin-bottom:8px;padding:10px 14px">
				<b>${frappe.utils.escape_html(m.patient_name || "")}</b>
				<span class="text-muted"> · ${frappe.utils.escape_html(bits)}</span>
			</button>`;
		})
		.join("");
	d.fields_dict.list.$wrapper.html(`
		<p class="text-muted">${__("A patient named {0} is already in ERPNext. If this is the same person, click them: the mobile is saved to their profile and no second record is made.", [frappe.utils.escape_html(name)])}</p>
		${rows}
		<button class="btn btn-primary-light btn-block pe-new" style="padding:10px 14px">
			${__("A different person (new patient)")}
		</button>`);
	d.fields_dict.list.$wrapper.find(".pe-pick").on("click", function () {
		const m = found[cint($(this).attr("data-i"))];
		d.hide();
		pe_load_context(frm, { customer: m.customer, mobile: frm.doc.mobile_no || null });
	});
	d.fields_dict.list.$wrapper.find(".pe-new").on("click", () => {
		d.hide();
		frm._pe_confirmed_name = frm.doc.patient_name;
		frm.set_value("new_patient_confirmed", 1);
	});
	d.show();
}

function pe_new_patient(frm, mobile, history) {
	frm._pe_customer_loaded = null;
	if (frm.doc.customer) frm.set_value("customer", null);
	frm._pe_profile = null;
	frm._pe_suggested_address = null;
	frm._pe_last_visit = null;

	if (history && history.patient_name) {
		// Known from the register only: take the name and the last visit.
		if (!frm.doc.patient_name) frm.set_value("patient_name", history.patient_name);
		pe_load_context(frm, { mobile });
		frappe.show_alert({ message: __("Found in the register as {0}.", [history.patient_name]), indicator: "blue" }, 5);
	} else {
		pe_render_last_visit(frm);
		frappe.show_alert({ message: __("New patient. Please type the name."), indicator: "green" }, 5);
		setTimeout(() => pe_focus(frm, "patient_name"), 200);
	}
}

function pe_load_context(frm, opts) {
	frappe.call({
		method: PE_API + "get_patient_context",
		args: {
			customer: opts.customer || frm.doc.customer || null,
			mobile: opts.mobile || frm.doc.mobile_no || null,
			exclude: frm.is_new() ? null : frm.doc.name,
		},
		callback(r) {
			const ctx = r.message || {};
			// The saved address is what the "address changed?" check compares to.
			frm._pe_profile = ctx.address && ctx.address.name ? ctx.address : null;
			frm._pe_suggested_address = ctx.address || null;
			frm._pe_last_visit = ctx.last_visit || null;

			if (!opts.only_snapshot) pe_fill_patient(frm, ctx);
			pe_render_last_visit(frm);
		},
	});
}

function pe_fill_patient(frm, ctx) {
	frm._pe_customer_loaded = ctx.customer || null;
	frm._pe_filling = true;
	try {
		if (ctx.customer && frm.doc.customer !== ctx.customer) frm.set_value("customer", ctx.customer);
		if (ctx.patient_name) frm.set_value("patient_name", ctx.patient_name);
		if (ctx.mobile_no && !frm.doc.mobile_no) {
			frm._pe_looked_up = ctx.mobile_no;
			frm.set_value("mobile_no", ctx.mobile_no);
		}
		const last = ctx.last_visit;
		if (last) {
			if (last.referring_doctor && !frm.doc.referring_doctor) frm.set_value("referring_doctor", last.referring_doctor);
			if (last.patient_source && !frm.doc.patient_source) frm.set_value("patient_source", last.patient_source);
		}
		// A newly chosen patient brings their own address.
		if (frm.doc.delivery_type === "Courier") pe_fill_address(frm, ctx.address || {});
	} finally {
		frm._pe_filling = false;
	}
	const name = ctx.patient_name || frm.doc.patient_name;
	if (name) frappe.show_alert({ message: __("Patient: {0}", [name]), indicator: "green" }, 3);
	setTimeout(() => pe_focus(frm, last_focus_target(frm)), 300);
}

function last_focus_target(frm) {
	// Next useful field: the Repeat button when there is a last visit,
	// otherwise the medicines table.
	return frm._pe_last_visit ? "repeat_last_visit" : "items";
}

function pe_fill_address(frm, addr) {
	PE_ADDR_FIELDS.forEach((fn) => {
		let v = addr[fn] || "";
		if (fn === "country" && !v) v = "India";
		if ((frm.doc[fn] || "") !== v) frm.set_value(fn, v);
	});
}

function pe_render_last_visit(frm) {
	const wrapper = frm.fields_dict.last_visit_html && frm.fields_dict.last_visit_html.$wrapper;
	const last = frm._pe_last_visit;
	frm.toggle_display("repeat_last_visit", !!last && !frm.doc.is_imported);
	if (!wrapper) return;
	if (!last) {
		wrapper.html("");
		return;
	}
	const meds = (last.items || [])
		.map((i) => `${frappe.utils.escape_html(i.medicine_name || i.medicine)} × ${flt(i.qty)}`)
		.join(", ");
	wrapper.html(`
		<div style="background:var(--subtle-fg);border-radius:8px;padding:10px 12px;margin:4px 0 8px">
			<div class="text-muted small">${__("Last visit")}: <b>${frappe.datetime.str_to_user(last.entry_date)}</b> · ${__(last.delivery_type || "")}</div>
			<div style="margin-top:2px">${meds || __("No medicines recorded")}</div>
		</div>`);
}

function pe_repeat_last_visit(frm) {
	if (!frm._pe_last_visit) {
		frappe.msgprint(__("There is no earlier visit for this patient."));
		return;
	}
	const go = () =>
		frappe.call({
			method: PE_API + "get_last_visit_items",
			args: {
				customer: frm.doc.customer || null,
				mobile: frm.doc.mobile_no || null,
				company: frm.doc.company,
				exclude: frm.is_new() ? null : frm.doc.name,
			},
			freeze: true,
			callback(r) {
				const items = r.message || [];
				if (!items.length) {
					frappe.msgprint(__("The medicines of the last visit could not be found."));
					return;
				}
				frm.clear_table("items");
				const no_stock = [];
				items.forEach((i) => {
					frm.add_child("items", {
						medicine: i.medicine,
						medicine_name: i.medicine_name,
						qty: i.qty,
						uom: i.uom,
						rate: i.rate,
						amount: i.amount,
						medicine_detail: i.medicine_detail,
					});
					if (!i.in_stock) no_stock.push(i.medicine_name);
				});
				frm.refresh_field("items");
				pe_compute_totals(frm);
				pe_warn_no_stock(frm, no_stock);
				frappe.show_alert({ message: __("Last visit's medicines added. Change quantities if needed."), indicator: "green" }, 4);
			},
		});
	const has_rows = (frm.doc.items || []).some((r) => r.medicine);
	if (has_rows) {
		frappe.confirm(__("Replace the medicines already in the table with the last visit's medicines?"), go);
	} else {
		go();
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Medicines, totals, payment
// ─────────────────────────────────────────────────────────────────────────────

function pe_price_row(frm, cdt, cdn, warn) {
	const row = locals[cdt][cdn];
	if (!row || !row.medicine) return;
	frappe.call({
		method: PE_API + "get_item_rate",
		args: { medicine: row.medicine, company: frm.doc.company },
		callback(r) {
			const d = r.message || {};
			frappe.model.set_value(cdt, cdn, "rate", flt(d.rate));
			if (!flt(row.qty)) frappe.model.set_value(cdt, cdn, "qty", 1);
			frappe.model.set_value(cdt, cdn, "amount", flt(flt(row.qty || 1) * flt(d.rate), 2));
			if (warn && !d.in_stock) pe_warn_no_stock(frm, [row.medicine_name || row.medicine]);
		},
	});
}

function pe_warn_no_stock(frm, names) {
	if (!names || !names.length) return;
	frappe.show_alert(
		{
			message: __("No stock in {0} for: {1}. Please check the price.", [frm.doc.company, names.join(", ")]),
			indicator: "orange",
		},
		7
	);
}

function pe_set_if_changed(frm, field, value) {
	if (flt(frm.doc[field]) !== flt(value)) frm.set_value(field, value);
}

function pe_compute_totals(frm) {
	const items = frm.doc.items || [];
	const medicines_total = flt(items.reduce((s, r) => s + flt(r.amount), 0), 2);
	let shipping = 0;
	if (frm.doc.delivery_type === "Courier" && !frm.doc.free_shipping) shipping = flt(frm.doc.shipping_charge);
	const grand_total = flt(medicines_total + shipping, 2);

	pe_set_if_changed(frm, "medicine_count", items.filter((r) => r.medicine).length);
	pe_set_if_changed(frm, "medicines_total", medicines_total);
	pe_set_if_changed(frm, "grand_total", grand_total);

	const mode = frm.doc.payment_mode;
	let paid = flt(frm.doc.amount_paid);
	if (["Cash", "Online", "Card", "Prepaid"].includes(mode)) paid = grand_total;
	else if (mode !== "Part Payment") paid = 0;
	pe_set_if_changed(frm, "amount_paid", paid);
	pe_set_if_changed(frm, "balance_amount", mode === "Stock Return" ? 0 : flt(grand_total - paid, 2));
}

// ─────────────────────────────────────────────────────────────────────────────
// "Address changed?" question
// ─────────────────────────────────────────────────────────────────────────────

function pe_norm(v) {
	return String(v || "").replace(/\./g, " ").toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function pe_same_address(saved, doc) {
	return PE_ADDR_FIELDS.every((fn) => pe_norm(saved[fn] || (fn === "country" ? "India" : "")) === pe_norm(doc[fn] || (fn === "country" ? "India" : "")));
}

function pe_address_text(a) {
	const esc = frappe.utils.escape_html;
	const line3 = [a.city, a.state, a.pincode].filter(Boolean).join(", ");
	return [a.address_line1, a.address_line2, line3].filter(Boolean).map(esc).join("<br>");
}

function pe_address_dialog(frm, saved) {
	const d = new frappe.ui.Dialog({
		title: __("Address changed for {0}", [frm.doc.patient_name || ""]),
		fields: [{ fieldtype: "HTML", fieldname: "body" }],
	});
	const box = "border:1px solid var(--border-color);border-radius:8px;padding:10px 12px;min-height:70px";
	const btn = "display:block;width:100%;text-align:left;padding:12px 14px;margin-top:8px;white-space:normal";
	d.fields_dict.body.$wrapper.html(`
		<div class="row" style="margin-bottom:6px">
			<div class="col-sm-6"><div class="text-muted small">${__("Saved address")}</div><div style="${box}">${pe_address_text(saved)}</div></div>
			<div class="col-sm-6"><div class="text-muted small">${__("New address in this entry")}</div><div style="${box};border-color:var(--orange-500)">${pe_address_text(frm.doc)}</div></div>
		</div>
		<button class="btn btn-primary pe-a-profile" style="${btn}">
			<b>${__("Save to profile")}</b><br><span class="small">${__("The new address becomes the patient's address for all future parcels.")}</span>
		</button>
		<button class="btn btn-default pe-a-once" style="${btn}">
			<b>${__("Use for this parcel only")}</b><br><span class="small text-muted">${__("This parcel goes to the new address. The saved address stays the same.")}</span>
		</button>
		<button class="btn btn-default pe-a-undo" style="${btn}">
			<b>${__("Undo my change")}</b><br><span class="small text-muted">${__("Go back to the saved address and save the entry with it.")}</span>
		</button>
		<p class="text-muted small" style="margin-top:10px">${__("Close this box to go back without saving.")}</p>`);

	const save_with = (action) => {
		frm.doc.address_action = action;
		frm._pe_address_decided = true;
		d.hide();
		frm.save();
	};
	d.fields_dict.body.$wrapper.find(".pe-a-profile").on("click", () => save_with("Save to profile"));
	d.fields_dict.body.$wrapper.find(".pe-a-once").on("click", () => save_with("This entry only"));
	d.fields_dict.body.$wrapper.find(".pe-a-undo").on("click", () => {
		pe_fill_address(frm, saved);
		save_with("");
	});
	d.show();
}

function pe_focus(frm, fieldname) {
	const f = frm.fields_dict[fieldname];
	if (!f) return;
	if (fieldname === "items" && f.grid) {
		const rows = f.grid.grid_rows || [];
		if (!rows.length) f.grid.add_new_row(null, null, true);
		return;
	}
	if (f.$input) f.$input.focus();
}

// ─────────────────────────────────────────────────────────────────────────────
// Courier buttons on a saved parcel: print its label, mark it dispatched
// ─────────────────────────────────────────────────────────────────────────────

const PE_LABELS_API = "taal_inventory.utils.pharmacy_labels.";

function pe_courier_buttons(frm) {
	if (frm.doc.is_imported || frm.doc.delivery_type !== "Courier" || frm.is_dirty()) return;
	const group = __("Courier");

	frm.add_custom_button(__("Print Label"), () => {
		const url = "/api/method/" + PE_LABELS_API + "download_labels?names=" +
			encodeURIComponent(JSON.stringify([frm.doc.name]));
		window.open(url, "_blank");
		if (frm.doc.courier_status !== "Booked") return;
		setTimeout(() => {
			frappe.confirm(__("Did the label print correctly? Click Yes to mark this parcel as 'Label Printed'."), () =>
				frappe.call({
					method: PE_LABELS_API + "mark_labels_printed",
					args: { names: [frm.doc.name] },
					callback: () => frm.reload_doc(),
				})
			);
		}, 800);
	}, group);

	if (frm.doc.courier_status !== "Dispatched") {
		frm.add_custom_button(__("Mark Dispatched"), () => {
			frappe.prompt(
				[{ fieldtype: "Data", fieldname: "awb_number", label: __("AWB / Docket Number"), reqd: 1, default: frm.doc.awb_number || "" }],
				(v) =>
					frappe.call({
						method: PE_LABELS_API + "save_awb_and_dispatch",
						args: { rows: [{ name: frm.doc.name, awb_number: v.awb_number }] },
						callback: () => {
							frappe.show_alert({ message: __("Parcel marked Dispatched."), indicator: "green" }, 3);
							frm.reload_doc();
						},
					}),
				__("Mark Dispatched"),
				__("Save")
			);
		}, group);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales Invoice (draft) from this entry
// ─────────────────────────────────────────────────────────────────────────────

function pe_invoice_button(frm) {
	if (frm.doc.is_imported || frm.is_dirty() || frm.doc.payment_mode === "Stock Return") return;
	if (frm.doc.sales_invoice) {
		if (frappe.model.can_read("Sales Invoice")) {
			frm.add_custom_button(__("Open Sales Invoice"), () => frappe.set_route("Form", "Sales Invoice", frm.doc.sales_invoice));
		}
		return;
	}
	const btn = frm.add_custom_button(__("Create Sales Invoice"), () => {
		frappe.confirm(__("Create a draft Sales Invoice for {0} ({1})?", [frm.doc.patient_name, format_currency(frm.doc.grand_total, "INR")]), () =>
			frappe.call({
				method: "taal_inventory.utils.pharmacy_invoice.create_sales_invoice",
				args: { entry_name: frm.doc.name },
				freeze: true,
				freeze_message: __("Creating draft Sales Invoice..."),
				callback(r) {
					const res = r.message || {};
					if (!res.sales_invoice) return;
					const can_open = frappe.model.can_read("Sales Invoice");
					const open = () => (can_open ? frappe.set_route("Form", "Sales Invoice", res.sales_invoice) : frm.reload_doc());
					if (res.warning) {
						frappe.msgprint({ title: __("Please check the invoice"), message: res.warning, indicator: "orange", primary_action: { label: __("Open Sales Invoice"), action: open } });
					} else {
						frappe.show_alert({ message: __("Draft Sales Invoice {0} created.", [res.sales_invoice]), indicator: "green" }, 5);
						open();
					}
				},
			})
		);
	});
	btn && btn.addClass("btn-primary");
}
