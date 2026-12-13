// Copyright (c) 2026, TAAL+ Healthcare
// Pharmacy Entry list: opens on today's entries; colour shows the delivery
// type and, for parcels, where the parcel is.

frappe.listview_settings["Pharmacy Entry"] = {
	add_fields: ["delivery_type", "courier_status", "is_imported", "grand_total", "payment_mode"],
	filters: [["entry_date", "=", frappe.datetime.get_today()]],
	hide_name_column: true,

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
