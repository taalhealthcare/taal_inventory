"""
Pharmacy Entry → draft Sales Invoice
====================================

"Create Sales Invoice" on a saved Pharmacy Entry builds a DRAFT invoice that
follows the house layout of TAAL+ invoices:

* items at the GST-exclusive rate (register prices include 5% GST, so
  rate = price ÷ 1.05 and the invoice total equals the entry total);
  the batch is left empty so taal_inventory's Sales Invoice validate picks
  the nearest-expiry batch of the entry's company;
* tax template "Output GST In-state / Out-state - <abbr>" by place of supply;
* courier charge (GST-inclusive in the register) as the house rows:
  Actual on "Courier Charges Recovery", then 9% + 9% (intra-state) or 18%
  IGST (inter-state) "On Previous Row Amount", plus the Courier Charge
  Entry row;
* Online/Offline, State Type, Location, payment mode and proxy fields.

Nothing is submitted: a person reviews and submits the draft. After the
draft is saved its grand total is compared with the entry; a difference of
more than ₹1 is written as a comment on the invoice and shown to the user.
"""

import frappe
from frappe import _
from frappe.utils import cint, flt, nowtime

ENTRY = "Pharmacy Entry"
COURIER_GST = 18.0

GST_STATE_CODES = {
    "Jammu and Kashmir": "01", "Himachal Pradesh": "02", "Punjab": "03",
    "Chandigarh": "04", "Uttarakhand": "05", "Haryana": "06", "Delhi": "07",
    "Rajasthan": "08", "Uttar Pradesh": "09", "Bihar": "10", "Sikkim": "11",
    "Arunachal Pradesh": "12", "Nagaland": "13", "Manipur": "14", "Mizoram": "15",
    "Tripura": "16", "Meghalaya": "17", "Assam": "18", "West Bengal": "19",
    "Jharkhand": "20", "Odisha": "21", "Chhattisgarh": "22", "Madhya Pradesh": "23",
    "Gujarat": "24", "Dadra and Nagar Haveli and Daman and Diu": "26",
    "Maharashtra": "27", "Karnataka": "29", "Goa": "30", "Lakshadweep Islands": "31",
    "Kerala": "32", "Tamil Nadu": "33", "Puducherry": "34",
    "Andaman and Nicobar Islands": "35", "Telangana": "36", "Andhra Pradesh": "37",
    "Ladakh": "38", "Other Territory": "97",
}

PAYMENT_MODE_MAP = {
    "Cash": "Cash", "Online": "Online", "Card": "Credit / Debit Card",
    "Credit": "Credit", "Part Payment": "Part Payment", "Prepaid": "Online",
}

RELATION_MAP = {"Spouse / Partner": "Spouse", "Caregiver": "Caretaker"}


def _company_state(company):
    rows = frappe.db.sql(
        """
        SELECT a.gst_state, a.state
        FROM `tabAddress` a
        JOIN `tabDynamic Link` dl ON dl.parent = a.name AND dl.parenttype = 'Address'
         AND dl.link_doctype = 'Company' AND dl.link_name = %s
        WHERE a.disabled = 0 AND a.is_your_company_address = 1
        ORDER BY a.is_primary_address DESC, a.creation ASC
        LIMIT 1
        """,
        (company,), as_dict=True,
    )
    if rows:
        return rows[0].gst_state or rows[0].state or "Maharashtra"
    return "Maharashtra"


def _supply(entry, company_state):
    """(state name, state type, location) for the invoice."""
    if entry.delivery_type != "Courier":
        return company_state, "Intra-State", "Pune"
    if entry.country and entry.country != "India":
        return None, "International", "International"
    state = entry.state or company_state
    if state != company_state:
        return state, "Inter-State", "OutSide Maharashtra"
    city = (entry.city or "").lower()
    return state, "Intra-State", ("Pune" if "pune" in city else "OutSide Pune")


def _template_taxes(template):
    """Product GST rows of the template; any courier rows are left out
    because they are rebuilt below from the entry's shipping charge."""
    rows = []
    included = False
    for t in frappe.get_doc("Sales Taxes and Charges Template", template).taxes:
        if "courier" in (t.account_head or "").lower():
            continue
        included = included or cint(t.included_in_print_rate)
        rows.append({
            "charge_type": t.charge_type, "account_head": t.account_head,
            "description": t.description, "rate": t.rate,
            "cost_center": t.cost_center, "included_in_print_rate": t.included_in_print_rate,
            "row_id": t.row_id,
        })
    return rows, included


def _courier_rows(abbr, shipping, inter_state, start_idx):
    base = flt(shipping / (1 + COURIER_GST / 100.0), 2)
    actual_idx = start_idx + 1
    rows = [{
        "charge_type": "Actual",
        "account_head": "Courier Charges Recovery - " + abbr,
        "description": "Courier Charges",
        "tax_amount": base,
    }]
    if inter_state:
        rows.append({"charge_type": "On Previous Row Amount", "row_id": str(actual_idx),
                     "account_head": "Courier IGST Payable - " + abbr,
                     "description": "Courier IGST Payable", "rate": COURIER_GST})
        gst = {"igst": flt(shipping - base, 2), "sgst": 0, "cgst": 0}
    else:
        half = COURIER_GST / 2
        rows.append({"charge_type": "On Previous Row Amount", "row_id": str(actual_idx),
                     "account_head": "Courier SGST Payable - " + abbr,
                     "description": "Courier SGST Payable", "rate": half})
        rows.append({"charge_type": "On Previous Row Amount", "row_id": str(actual_idx),
                     "account_head": "Courier CGST Payable - " + abbr,
                     "description": "Courier CGST Payable", "rate": half})
        each = flt((shipping - base) / 2, 2)
        gst = {"igst": 0, "sgst": each, "cgst": each}
    return rows, gst


@frappe.whitelist(methods=["POST"])
def create_sales_invoice(entry_name):
    if not frappe.has_permission(ENTRY, "write", doc=entry_name):
        frappe.throw(_("Not permitted"), frappe.PermissionError)

    entry = frappe.get_doc(ENTRY, entry_name)
    if cint(entry.is_imported):
        frappe.throw(_("Imported history entries do not get a Sales Invoice."))
    if entry.payment_mode == "Stock Return":
        frappe.throw(_("A 'Stock Return' entry does not need a Sales Invoice."))
    if entry.sales_invoice and frappe.db.get_value("Sales Invoice", entry.sales_invoice, "docstatus") in (0, 1):
        return {"sales_invoice": entry.sales_invoice, "existing": 1}
    if not entry.customer:
        frappe.throw(_("This entry has no patient profile (Customer) yet. "
                       "Please save the entry again, or choose the patient, then try again."))

    company = entry.company
    abbr = frappe.get_cached_value("Company", company, "abbr")
    company_state = _company_state(company)
    state, state_type, location = _supply(entry, company_state)
    inter_state = state_type in ("Inter-State", "International")

    template = "Output GST {0} - {1}".format("Out-state" if inter_state else "In-state", abbr)
    if not frappe.db.exists("Sales Taxes and Charges Template", template):
        frappe.throw(_("Tax template {0} was not found.").format(template))
    product_taxes, price_includes_tax = _template_taxes(template)

    si = frappe.new_doc("Sales Invoice")
    si.update({
        "customer": entry.customer,
        "company": company,
        "set_posting_time": 1,
        "posting_date": entry.entry_date,
        "posting_time": nowtime(),
        "due_date": entry.entry_date,
        "cost_center": "Main - " + abbr,
        "ignore_pricing_rule": 1,
        "taxes_and_charges": template,
        "tax_category": "Out-State" if inter_state else "In-State",
        "custom_online__offline": "Online" if entry.delivery_type == "Courier" else "Offline",
        "custom_state_type": state_type,
        "custom_location": location,
        "custom_buyer_name": entry.patient_name,
        "custom_buyer_mobile": entry.mobile_no,
        "custom_purchased_by": "Proxy" if entry.collected_by == "Proxy" else "Self",
        "remarks": "From Pharmacy Entry {0}".format(entry.name),
    })
    if state and state in GST_STATE_CODES:
        si.place_of_supply = "{0}-{1}".format(GST_STATE_CODES[state], state)
    if entry.collected_by == "Proxy":
        si.custom_proxy_name = entry.proxy_name
        si.custom_proxy_mobile = entry.proxy_mobile
        si.custom_proxy_relation = RELATION_MAP.get(entry.proxy_relation, entry.proxy_relation)
    if entry.payment_mode == "COD":
        si.custom_online_payment_mode = "Cash on delivery"
    elif entry.payment_mode in PAYMENT_MODE_MAP:
        si.custom_payment_mode = PAYMENT_MODE_MAP[entry.payment_mode]
    if entry.delivery_type == "Courier" and entry.profile_address:
        si.shipping_address_name = entry.profile_address
        si.customer_address = entry.profile_address

    for row in entry.items:
        item_code, gst_pct = frappe.db.get_value(
            "Pharmacy Item", row.medicine, ["item_code", "gst_pct"]) or (None, 0)
        if not item_code:
            frappe.throw(_("Row {0}: medicine {1} has no Item code.").format(row.idx, row.medicine_name))
        qty = flt(row.qty) or 1
        price = flt(row.amount) / qty if flt(row.amount) else flt(row.rate)
        gst = flt(gst_pct) if gst_pct is not None else 5.0
        rate = price if price_includes_tax else flt(price / (1 + gst / 100.0), 2)
        si.append("items", {"item_code": item_code, "qty": qty, "rate": rate,
                            "description": row.medicine_detail or None})

    for t in product_taxes:
        si.append("taxes", t)

    shipping = flt(entry.shipping_charge) if (entry.delivery_type == "Courier" and not cint(entry.free_shipping)) else 0
    if shipping > 0:
        if not frappe.db.exists("Account", "Courier Charges Recovery - " + abbr):
            frappe.throw(_("Courier accounts are not set up for {0}.").format(company))
        rows, gst = _courier_rows(abbr, shipping, inter_state, len(product_taxes))
        for t in rows:
            si.append("taxes", t)
        si.custom_courier_charges_required = "Yes"
        si.custom_courier_manually_edited = 1
        si.append("custom_courier_charges", dict(courier_charges=shipping, location=location, **gst))
    else:
        si.custom_courier_charges_required = "No"

    # The pharmacist may not have Sales Invoice rights: the draft is made on
    # their behalf (as billing.py does) and submitted by the accounts team.
    si.flags.ignore_permissions = True
    si.insert()

    frappe.db.set_value(ENTRY, entry.name, "sales_invoice", si.name, update_modified=False)

    total = flt(si.rounded_total or si.grand_total)
    diff = flt(total - flt(entry.grand_total), 2)
    warning = None
    if abs(diff) > 1:
        warning = _("The invoice total ({0}) differs from the entry total ({1}). "
                    "Please check rates and taxes before submitting.").format(
            frappe.format_value(total, {"fieldtype": "Currency"}),
            frappe.format_value(entry.grand_total, {"fieldtype": "Currency"}))
        si.add_comment("Comment", warning)
    return {"sales_invoice": si.name, "existing": 0, "warning": warning}


def unlink_sales_invoice(doc, method=None):
    """Sales Invoice on_cancel / on_trash: free the entry for a new invoice."""
    try:
        frappe.db.sql(
            "UPDATE `tabPharmacy Entry` SET sales_invoice = NULL WHERE sales_invoice = %s",
            (doc.name,),
        )
    except Exception:
        frappe.log_error(frappe.get_traceback(), "Pharmacy Entry: unlink Sales Invoice")
