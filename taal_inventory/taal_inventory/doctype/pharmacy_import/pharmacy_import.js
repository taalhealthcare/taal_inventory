// Copyright (c) 2026, TAAL+ Healthcare
// Pharmacy Import: attach the reviewed workbook → Test Run → Start Import.

const PI_API = "taal_inventory.utils.pharmacy_import.";

frappe.ui.form.on("Pharmacy Import", {
	refresh(frm) {
		frm.fields_dict.test_report.$wrapper.html(frm.doc.test_report_html || "");
		if (frm.is_new()) {
			frm.set_intro(__("Attach the reviewed 'Pharmacy History Import.xlsx', save, then click Test Run."), "blue");
			return;
		}
		const st = frm.doc.status;

		if (["Draft", "Test Run OK", "Test Run Has Problems", "Failed", "Undone"].includes(st)) {
			frm.add_custom_button(__("Test Run (changes nothing)"), () =>
				frappe.call({
					method: PI_API + "run_test",
					args: { import_name: frm.doc.name },
					freeze: true,
					freeze_message: __("Reading the workbook and checking everything..."),
					callback: () => frm.reload_doc(),
				})
			);
		}
		if (st === "Test Run OK") {
			frm.add_custom_button(__("Start Import"), () =>
				frappe.confirm(__("Start the import now? It runs in the background and may take 20–40 minutes."), () =>
					frappe.call({
						method: PI_API + "start_import",
						args: { import_name: frm.doc.name },
						callback: () => frm.reload_doc(),
					})
				)
			).addClass("btn-primary");
		}
		if (["Completed", "Failed"].includes(st)) {
			frm.add_custom_button(__("Undo This Import"), () =>
				frappe.confirm(
					__("Delete every entry and archive row created by this import? Customers and Pharmacy Items it created are kept."),
					() =>
						frappe.call({
							method: PI_API + "undo_import",
							args: { import_name: frm.doc.name },
							freeze: true,
							callback: () => frm.reload_doc(),
						})
				)
			);
		}
		if (["Queued", "Importing"].includes(st)) {
			frm.set_intro(__("Import running. This page updates by itself."), "orange");
			frappe.realtime.off("pharmacy_import_progress");
			frappe.realtime.on("pharmacy_import_progress", (d) => {
				if (d.import === frm.doc.name) frm.reload_doc();
			});
		}
	},
});
