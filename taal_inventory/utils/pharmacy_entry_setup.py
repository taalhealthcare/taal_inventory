"""
Pharmacy Entry — setup run on every migrate (safe to repeat)
============================================================

before_migrate: makes sure the "Pharmacist" role exists before the new
                DocTypes (whose permissions name it) are synced.
after_migrate:  gives Pharmacist read access to the records the form looks
                up, and seeds the Patient Source and Referring Doctor lists.
"""

import frappe

ROLE = "Pharmacist"

# Read access the Pharmacist needs for the form's search boxes.
READ_ONLY_DOCTYPES = ("Customer", "Pharmacy Item", "Company", "Address", "Country")

PATIENT_SOURCES = (
    "Walk-In (Direct)",
    "Online Website",
    "Online Interakt",
    "Online WhatsApp",
    "Doctor Referral",
    "Government Programme",
    "NCD Camp",
    "Friend or Family",
    "Other",
)

REFERRING_DOCTORS = ("Gov", "NCD Camp")


def before_migrate():
    try:
        if not frappe.db.exists("Role", ROLE):
            frappe.get_doc({
                "doctype": "Role",
                "role_name": ROLE,
                "desk_access": 1,
            }).insert(ignore_permissions=True)
            frappe.db.commit()
    except Exception:
        # The Role table may not exist yet on a brand-new site; the DocType
        # sync still works, and after_migrate creates the role.
        frappe.db.rollback()


def after_migrate():
    # Never let this setup break a deploy: log and carry on.
    try:
        before_migrate()
        _grant_read_access()
        _seed("Patient Source", "source_name", PATIENT_SOURCES)
        _seed("Referring Doctor", "doctor_name", REFERRING_DOCTORS)
        _seed_email_templates()
        frappe.db.commit()
    except Exception:
        frappe.db.rollback()
        frappe.log_error(frappe.get_traceback(), "Pharmacy Entry setup failed")


def _grant_read_access():
    from frappe.permissions import add_permission

    for dt in READ_ONLY_DOCTYPES:
        if not frappe.db.exists("DocType", dt):
            continue
        try:
            # Adds a level-0 permission row for the role if it has none;
            # existing permissions of other roles are left as they are.
            add_permission(dt, ROLE, 0)
        except Exception:
            frappe.log_error(frappe.get_traceback(),
                             "Pharmacy Entry setup: permission for " + dt)


def _seed(doctype, fieldname, values):
    if not frappe.db.exists("DocType", doctype):
        return
    for v in values:
        if not frappe.db.exists(doctype, v):
            frappe.get_doc({"doctype": doctype, fieldname: v}).insert(
                ignore_permissions=True)


def _seed_email_templates():
    """Creates the designed Email Templates once; edits made in ERPNext are kept."""
    from taal_inventory.utils.pharmacy_email_templates import TEMPLATES

    for t in TEMPLATES:
        if frappe.db.exists("Email Template", t["name"]):
            continue
        doc = frappe.get_doc({
            "doctype": "Email Template",
            "__newname": t["name"],
            "subject": t["subject"],
            "use_html": 1,
            "response_html": t["html"],
        })
        doc.name = t["name"]
        doc.insert(ignore_permissions=True)
