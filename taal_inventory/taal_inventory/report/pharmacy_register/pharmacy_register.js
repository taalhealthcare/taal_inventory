// Copyright (c) 2026, TAAL+ Healthcare

frappe.query_reports["Pharmacy Register"] = {
	filters: [
		{
			fieldname: "from_date",
			label: __("From Date"),
			fieldtype: "Date",
			default: frappe.datetime.month_start(),
			reqd: 1,
		},
		{
			fieldname: "to_date",
			label: __("To Date"),
			fieldtype: "Date",
			default: frappe.datetime.get_today(),
			reqd: 1,
		},
		{
			fieldname: "view",
			label: __("View"),
			fieldtype: "Select",
			options: "Entries\nMedicines",
			default: "Entries",
		},
		{
			fieldname: "company",
			label: __("Company"),
			fieldtype: "Link",
			options: "Company",
		},
		{
			fieldname: "delivery_type",
			label: __("Delivery"),
			fieldtype: "Select",
			options: "\nWalk-In\nCourier",
		},
		{
			fieldname: "courier_status",
			label: __("Courier Status"),
			fieldtype: "Select",
			options: "\nBooked\nLabel Printed\nDispatched",
		},
		{
			fieldname: "courier_partner",
			label: __("Courier"),
			fieldtype: "Select",
			options: "\nDTDC\nShipRocket\nPorter\nOther",
		},
		{
			fieldname: "payment_mode",
			label: __("Payment Mode"),
			fieldtype: "Select",
			options: "\nCash\nOnline\nCard\nCredit\nPart Payment\nCOD\nPrepaid\nStock Return",
		},
		{
			fieldname: "referring_doctor",
			label: __("Referring Doctor"),
			fieldtype: "Link",
			options: "Referring Doctor",
		},
		{
			fieldname: "patient_source",
			label: __("Source"),
			fieldtype: "Link",
			options: "Patient Source",
		},
		{
			fieldname: "patient",
			label: __("Patient Name or Mobile"),
			fieldtype: "Data",
		},
		{
			fieldname: "balance_only",
			label: __("Only Balance to Collect"),
			fieldtype: "Check",
			default: 0,
		},
		{
			fieldname: "include_imported",
			label: __("Include Old Register History"),
			fieldtype: "Check",
			default: 1,
		},
	],

	formatter(value, row, column, data, default_formatter) {
		value = default_formatter(value, row, column, data);
		if (!data) return value;
		if (column.fieldname === "balance_amount" && flt(data.balance_amount) > 0) {
			value = `<span style="color:var(--red-600);font-weight:600">${value}</span>`;
		}
		if (column.fieldname === "courier_status" && data.courier_status) {
			const c = { Booked: "orange", "Label Printed": "blue", Dispatched: "green" }[data.courier_status] || "gray";
			value = `<span class="indicator-pill ${c}">${value}</span>`;
		}
		return value;
	},
};
