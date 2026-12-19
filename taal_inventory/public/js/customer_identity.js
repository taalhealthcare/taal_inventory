// Customer form: warn before a second record of the same person is made.
// The server (utils/customer_identity.py) blocks a new Customer whose mobile
// or e-mail already belongs to someone; this only shows who already exists.

frappe.ui.form.on("Customer", {
	refresh(frm) {
		if (!frm.is_new() && frm.doc.custom_identity_check) {
			frm.dashboard.set_headline_alert(
				__("Identity to be checked: an import or the website could not confirm this person. " +
					"Compare with existing patients of the same name or mobile, then untick 'Identity to be checked'."),
				"orange"
			);
		}
		taal_show_similar(frm);
	},
	customer_name: taal_show_similar,
	mobile_no: taal_show_similar,
	email_id: taal_show_similar,
});

function taal_show_similar(frm) {
	if (!frm.is_new() || !(frm.doc.customer_name || frm.doc.mobile_no || frm.doc.email_id)) return;
	frappe.call({
		method: "taal_inventory.utils.customer_identity.similar_customers",
		args: {
			customer_name: frm.doc.customer_name,
			mobile: frm.doc.mobile_no,
			email: frm.doc.email_id,
		},
		callback(r) {
			const rows = r.message || [];
			frm.dashboard.clear_headline();
			if (!rows.length) return;
			const links = rows
				.map((x) => `<a href="/app/customer/${encodeURIComponent(x.name)}">${frappe.utils.escape_html(x.customer_name || x.name)}</a> (${x.why})`)
				.join(", ");
			frm.dashboard.set_headline_alert(
				__("Already in ERPNext: {0}. Open that record instead of creating a new one.", [links]),
				"red"
			);
		},
	});
}
