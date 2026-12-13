# Copyright (c) 2026, TAAL+ Healthcare
#
# Pharmacy Entry: one record per pharmacy visit (Walk-In) or parcel (Courier).
# All logic lives in taal_inventory/utils/pharmacy_entry.py so it sits in a
# package that is known to load on Frappe Cloud; this controller only
# hands over to it.

from frappe.model.document import Document

from taal_inventory.utils import pharmacy_entry as logic


class PharmacyEntry(Document):
    def validate(self):
        logic.validate_entry(self)

    def before_save(self):
        logic.before_save_entry(self)
