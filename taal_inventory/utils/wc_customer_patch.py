"""
WooCommerce order sync: stop it from making duplicate Customers
================================================================

woocommerce_fusion (version-15, Aug 2026 or later) finds the Customer of an
order only by e-mail. On this site that caused:

* a second Customer ("Name - 1") when a known patient ordered with another
  e-mail or as a guest;
* an agent's or staff member's Contact (found by phone) set as the primary
  contact of every patient they ordered for;
* the Customer's name overwritten by the billing name of each new order, so
  one record ended up carrying two different people.

This patch, applied on every request and job like wc_status_patch:

1. before the sync looks for the Customer, finds the existing one with
   customer_identity.find_customer (mobile + name, e-mail + name); the sync
   then attaches the order to it and leaves its details alone;
2. never reuses a Contact whose name does not match the billing name;
3. runs the Customer save in "soft" mode, and keeps an existing Customer's
   name when an order arrives in someone else's name (a comment records it);
4. a NEW Customer is made under the person's name even when the checkout's
   Company field is filled (patients type "Home", "Na", their address or
   their employer there); only an order with a GSTIN stays a Company.

If woocommerce_fusion changes these functions, the patch logs one error and
does nothing, so the order sync behaves exactly as it does without it.
"""

import json

import frappe

from taal_inventory.utils import customer_identity as ci

_FLAG = "_taal_identity_patched"


def apply():
    try:
        from woocommerce_fusion.tasks import sync_sales_orders as ss
    except Exception:
        return

    cls = getattr(ss, "SynchroniseSalesOrder", None)
    if cls is None or getattr(cls, _FLAG, False):
        return

    orig_method = getattr(cls, "create_or_link_customer_and_address", None)
    orig_find_customer = getattr(ss, "find_existing_customer", None)
    orig_find_contact = getattr(ss, "find_existing_contact", None)
    if not (orig_method and orig_find_customer and orig_find_contact):
        setattr(cls, _FLAG, True)
        frappe.log_error(
            title="TAAL WC Customer Patch — not applied",
            message="woocommerce_fusion no longer has create_or_link_customer_and_address / "
            "find_existing_customer / find_existing_contact. Duplicate protection for "
            "WooCommerce orders is OFF until taal_inventory/utils/wc_customer_patch.py is updated.",
        )
        return

    def find_existing_customer(email, wc_server):
        found = frappe.flags.get("taal_wc_customer")
        if found and frappe.db.exists("Customer", found):
            return found
        return orig_find_customer(email, wc_server)

    def find_existing_contact(email, phone):
        hit = orig_find_contact(email, phone)
        billing_name = frappe.flags.get("taal_wc_billing_name")
        if hit and billing_name:
            full = frappe.db.get_value("Contact", hit.name, "full_name")
            if not ci.names_match(full, billing_name, fuzzy=False):
                return None  # someone else's Contact: the sync makes this person's own
        return hit

    def create_or_link_customer_and_address(self, wc_order):
        try:
            billing = json.loads(wc_order.billing or "{}")
        except Exception:
            billing = {}
        name = " ".join(
            x for x in ((billing.get("first_name") or "").strip(), (billing.get("last_name") or "").strip()) if x
        )
        frappe.flags.identity_soft = True
        frappe.flags.taal_wc_billing_name = name or None
        frappe.flags.taal_wc_customer = None
        try:
            try:
                frappe.flags.taal_wc_customer = ci.find_customer(name, billing.get("phone"), billing.get("email"))
            except Exception:
                frappe.log_error(frappe.get_traceback(), "TAAL WC Customer Patch — lookup failed")
            return orig_method(self, wc_order)
        finally:
            frappe.flags.identity_soft = False
            frappe.flags.taal_wc_billing_name = None
            frappe.flags.taal_wc_customer = None

    ss.find_existing_customer = find_existing_customer
    ss.find_existing_contact = find_existing_contact
    cls.create_or_link_customer_and_address = create_or_link_customer_and_address
    setattr(cls, _FLAG, True)


def keep_customer_name(doc):
    """Called from customer_validate during a WooCommerce sync: an existing
    Customer keeps its name when an order arrives in another person's name."""
    billing_name = frappe.flags.get("taal_wc_billing_name")
    if not billing_name or doc.is_new():
        return
    before = doc.get_doc_before_save()
    old = before.customer_name if before else None
    if old and doc.customer_name != old and not ci.names_match(old, doc.customer_name):
        doc.customer_name = old
        doc.add_comment(
            "Info",
            "WooCommerce order placed in the name of {0}; the customer name was kept as {1}.".format(
                frappe.bold(billing_name), frappe.bold(old)
            ),
        )


def new_customer_rules(doc):
    """Customer before_insert during a WooCommerce sync (runs before the ID is
    made from the name): the Company field never becomes the patient's name."""
    billing_name = frappe.flags.get("taal_wc_billing_name")
    if not billing_name or doc.customer_type != "Company" or doc.get("tax_id") or doc.get("gstin"):
        return
    company = doc.customer_name
    doc.customer_type = "Individual"
    doc.customer_name = billing_name
    if company and company != billing_name and doc.meta.has_field("customer_details"):
        note = "WooCommerce Company field: {0}".format(company)
        doc.customer_details = "\n".join(x for x in (doc.customer_details, note) if x)
