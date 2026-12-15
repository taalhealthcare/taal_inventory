// Copyright (c) 2026, TAAL+ Healthcare

frappe.ui.form.on("Pharmacy Entry Settings", {
	refresh(frm) {
		frm.add_custom_button(__("Send Today's Summary Now (test)"), () =>
			frappe.call({
				method: "taal_inventory.utils.pharmacy_notifications.send_summary_now",
				freeze: true,
				callback: (r) => frappe.msgprint(__("Sent to: {0}", [((r.message || {}).sent_to || []).join(", ")])),
			})
		);
		frm.add_custom_button(__("Edit Email Designs"), () => frappe.set_route("List", "Email Template", { name: ["like", "Pharmacy%"] }));
		frm.add_custom_button(__("WhatsApp Template Text for Meta"), () =>
			frappe.msgprint({
				title: __("Submit this template in WhatsApp Manager"),
				message: `
					<p><b>Name:</b> parcel_dispatched &nbsp; <b>Category:</b> Utility &nbsp; <b>Language:</b> English (en)</p>
					<p><b>Body:</b></p>
					<pre style="white-space:pre-wrap">Hello {{1}}, your parcel from TAAL+ Healthcare has been dispatched via {{2}}. Tracking number: {{3}}. Track it here: {{4}}. For help, call {{5}}.</pre>
					<p><b>Sample values:</b> Rajesh · DTDC · D56850543 · https://www.dtdc.com · +91 90000 00000</p>
					<p class="text-muted">After Meta approves it, tick "WhatsApp" above. The message never names a medicine.</p>`,
			})
		);
	},
});
