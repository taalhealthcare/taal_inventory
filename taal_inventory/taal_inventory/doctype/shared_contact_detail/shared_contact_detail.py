# Copyright (c) 2026, TAAL+ Healthcare

import frappe
from frappe import _
from frappe.model.document import Document


class SharedContactDetail(Document):
    def validate(self):
        from taal_inventory.utils.customer_identity import email_key, mobile_key

        key = mobile_key(self.value) if self.kind == "Mobile" else email_key(self.value)
        if not key:
            frappe.throw(_("{0} is not a valid {1}.").format(self.value, self.kind))
        self.value = key

    def on_update(self):
        frappe.local.taal_shared_contacts = None

    def on_trash(self):
        frappe.local.taal_shared_contacts = None
