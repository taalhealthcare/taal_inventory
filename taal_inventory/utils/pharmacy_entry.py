"""
Pharmacy Entry — server logic
=============================

One Pharmacy Entry = one pharmacy visit (Walk-In) or one parcel (Courier).
The form is filled by a non-technical pharmacist, so the server:

* finds the patient from the mobile number (exact match on the 10 digits),
* fills address, doctor and source from the patient's profile / last visit,
* prices medicines from the nearest-expiry batch of the entry's company,
* computes totals, payment balance and the medicine count,
* creates the Customer, Contact and Address the first time a person is seen,
* applies the pharmacist's choice when a courier address was changed.

House rules kept here (see the custom-apps reference):
* Phone numbers are compared exactly on their last 10 digits. No LIKE.
* Customer matching never relies on the name alone.
* Nothing here moves stock or posts accounting entries.
"""

import re

import frappe
from frappe import _
from frappe.utils import cint, flt, nowtime

ENTRY = "Pharmacy Entry"
DEFAULT_COMPANY = "Taalplus CHC Private Limited"

# Fields that make up an address on Pharmacy Entry and on Address.
ADDRESS_FIELDS = ("address_line1", "address_line2", "city", "pincode", "state", "country")

# Payment modes where the full amount is settled at the time of entry.
PAID_IN_FULL = ("Cash", "Online", "Card", "Prepaid")


# ─────────────────────────────────────────────────────────────────────────────
# Small helpers
# ─────────────────────────────────────────────────────────────────────────────

def normalize_mobile(value):
    """Digits only; '+91 98230 12345', '098230 12345' → '9823012345'."""
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits


def is_valid_mobile(m10):
    return bool(re.fullmatch(r"[6-9]\d{9}", m10 or ""))


def normalize_name(value):
    """Case, dots and extra spaces ignored. Nothing fuzzy."""
    s = str(value or "").replace(".", " ").lower()
    return " ".join(s.split())


def _clean(value):
    return " ".join(str(value or "").split())


def _check_access():
    if not frappe.has_permission(ENTRY, "read"):
        frappe.throw(_("Not permitted"), frappe.PermissionError)


# ─────────────────────────────────────────────────────────────────────────────
# Patient lookup
# ─────────────────────────────────────────────────────────────────────────────

def _customers_by_mobile(m10):
    """Customers whose own mobile or any linked Contact phone ends in m10.

    Compared on the normalised last 10 digits with '=' (no LIKE)."""
    if not is_valid_mobile(m10):
        return []
    rows = frappe.db.sql(
        """
        SELECT c.name
        FROM `tabCustomer` c
        WHERE c.disabled = 0
          AND RIGHT(REGEXP_REPLACE(IFNULL(c.mobile_no, ''), '[^0-9]', ''), 10) = %(m)s
        UNION
        SELECT dl.link_name
        FROM `tabContact Phone` cp
        JOIN `tabDynamic Link` dl
          ON dl.parent = cp.parent
         AND dl.parenttype = 'Contact'
         AND dl.link_doctype = 'Customer'
        JOIN `tabCustomer` c2 ON c2.name = dl.link_name AND c2.disabled = 0
        WHERE RIGHT(REGEXP_REPLACE(IFNULL(cp.phone, ''), '[^0-9]', ''), 10) = %(m)s
        """,
        {"m": m10},
    )
    return [r[0] for r in rows]


def _primary_address(customer):
    """The customer's saved address: primary link, else preferred shipping,
    else preferred billing, else the newest enabled one."""
    if not customer:
        return None
    name = frappe.db.get_value("Customer", customer, "customer_primary_address")
    if name and not frappe.db.get_value("Address", name, "disabled"):
        return name
    rows = frappe.db.sql(
        """
        SELECT a.name
        FROM `tabAddress` a
        JOIN `tabDynamic Link` dl
          ON dl.parent = a.name AND dl.parenttype = 'Address'
         AND dl.link_doctype = 'Customer' AND dl.link_name = %s
        WHERE a.disabled = 0
        ORDER BY a.is_shipping_address DESC, a.is_primary_address DESC,
                 a.modified DESC
        LIMIT 1
        """,
        (customer,),
    )
    return rows[0][0] if rows else None


def _address_dict(address_name):
    if not address_name:
        return None
    a = frappe.db.get_value(
        "Address", address_name,
        ["name", "address_line1", "address_line2", "city", "pincode", "state", "country"],
        as_dict=True,
    )
    return a


def _customer_mobile(customer):
    m = frappe.db.get_value("Customer", customer, "mobile_no")
    if m:
        return normalize_mobile(m)
    rows = frappe.db.sql(
        """
        SELECT cp.phone
        FROM `tabContact Phone` cp
        JOIN `tabDynamic Link` dl
          ON dl.parent = cp.parent AND dl.parenttype = 'Contact'
         AND dl.link_doctype = 'Customer' AND dl.link_name = %s
        ORDER BY cp.is_primary_mobile_no DESC, cp.creation DESC
        LIMIT 1
        """,
        (customer,),
    )
    return normalize_mobile(rows[0][0]) if rows else ""


def _last_entry(customer=None, mobile=None, exclude=None):
    """Latest Pharmacy Entry for this customer, else for this mobile."""
    filters_list = []
    if customer:
        filters_list.append({"customer": customer})
    if mobile and is_valid_mobile(mobile):
        filters_list.append({"mobile_no": mobile})
    for flt_ in filters_list:
        if exclude:
            flt_["name"] = ["!=", exclude]
        rows = frappe.get_all(
            ENTRY, filters=flt_,
            fields=["name", "entry_date", "patient_name", "referring_doctor",
                    "patient_source", "delivery_type", "company"],
            order_by="entry_date desc, creation desc",
            limit_page_length=1,
        )
        if rows:
            row = rows[0]
            row["items"] = frappe.get_all(
                "Pharmacy Entry Item", filters={"parent": row.name, "parenttype": ENTRY},
                fields=["medicine", "medicine_name", "qty", "uom", "medicine_detail"],
                order_by="idx asc",
                limit_page_length=0,
            )
            return row
    return None


@frappe.whitelist()
def lookup_by_mobile(mobile, exclude=None):
    """Called when the pharmacist finishes typing the mobile number."""
    _check_access()
    m10 = normalize_mobile(mobile)
    out = {"mobile": m10, "valid": is_valid_mobile(m10), "matches": [], "history": None, "shared": False}
    if not out["valid"]:
        return out

    from taal_inventory.utils.customer_identity import is_shared

    if is_shared(m10):
        # An agent's / staff number used for many patients: it identifies nobody.
        out["shared"] = True
        return out

    for cust in _customers_by_mobile(m10):
        name = frappe.db.get_value("Customer", cust, "customer_name")
        addr = _address_dict(_primary_address(cust))
        last = _last_entry(customer=cust, exclude=exclude)
        out["matches"].append({
            "customer": cust,
            "patient_name": name,
            "city": (addr or {}).get("city") or "",
            "last_visit": str(last.entry_date) if last else "",
        })

    if not out["matches"]:
        # Seen before only in the register (for example imported history
        # with no Customer): offer the name from the last entry.
        last = _last_entry(mobile=m10, exclude=exclude)
        if last:
            out["history"] = {"patient_name": last.patient_name,
                              "last_visit": str(last.entry_date)}
    return out


@frappe.whitelist()
def get_patient_context(customer=None, mobile=None, exclude=None):
    """Everything the form fills once the patient is known."""
    _check_access()
    m10 = normalize_mobile(mobile)
    ctx = {"customer": customer or None, "patient_name": "", "mobile_no": m10,
           "address": None, "last_visit": None}

    if customer:
        ctx["patient_name"] = frappe.db.get_value("Customer", customer, "customer_name") or ""
        if not is_valid_mobile(m10):
            ctx["mobile_no"] = _customer_mobile(customer)
        ctx["address"] = _address_dict(_primary_address(customer))

    last = _last_entry(customer=customer, mobile=ctx["mobile_no"], exclude=exclude)
    if last:
        if not ctx["patient_name"]:
            ctx["patient_name"] = last.patient_name
        ctx["last_visit"] = {
            "name": last.name,
            "entry_date": str(last.entry_date),
            "delivery_type": last.delivery_type,
            "referring_doctor": last.referring_doctor,
            "patient_source": last.patient_source,
            "items": [
                {"medicine": i.medicine, "medicine_name": i.medicine_name,
                 "qty": i.qty, "uom": i.uom}
                for i in last["items"]
            ],
        }
        # A patient with no saved address yet may still have an address on
        # an earlier courier entry: offer that one.
        if not ctx["address"] and last.delivery_type == "Courier":
            a = frappe.db.get_value(ENTRY, last.name, list(ADDRESS_FIELDS), as_dict=True)
            if a and a.address_line1:
                a["name"] = None
                ctx["address"] = a
    return ctx


@frappe.whitelist()
def lookup_by_name(patient_name, mobile=None, exclude=None):
    """Called when a NEW patient's name is typed (the mobile matched nobody):
    patients already in ERPNext with the same name, so the pharmacist can
    pick the existing one instead of creating a copy."""
    _check_access()
    out = []
    for c in _same_name_patients(patient_name):
        addr = _address_dict(_primary_address(c["customer"]))
        last = _last_entry(customer=c["customer"], exclude=exclude)
        last_bill = frappe.db.get_value(
            "Sales Invoice", {"customer": c["customer"], "docstatus": 1}, "posting_date",
            order_by="posting_date desc")
        out.append({
            "customer": c["customer"],
            "patient_name": c["patient_name"],
            "has_own_mobile": bool(c["own_mobile"]),
            "mobile_end": (c["own_mobile"] or "")[-4:],
            "city": (addr or {}).get("city") or "",
            "last_visit": str(last.entry_date) if last else "",
            "last_bill": str(last_bill) if last_bill else "",
        })
    return out


def _same_name_patients(patient_name):
    """Enabled Customers whose name is the same person-name as the typed one:
    case, dots, extra spaces, ' - 1' and PEP / PrEP / Gov / Dr words ignored.
    Exact comparison only (no LIKE)."""
    from taal_inventory.utils import customer_identity as ci

    nk = ci.name_key(patient_name)
    if len(nk.split()) < 2:
        return []
    names = set()
    if frappe.get_meta("Customer").has_field(ci.NAME_KEY):
        names.update(frappe.get_all("Customer", filters={ci.NAME_KEY: nk, "disabled": 0}, pluck="name"))
    # Records not yet keyed: the typed name, and the same name without the category words
    for typed in {(patient_name or "").strip(), ci.clean_person_name(patient_name)}:
        if typed:
            names.update(frappe.get_all("Customer", filters={"customer_name": typed, "disabled": 0}, pluck="name"))
    out = []
    for c in sorted(names):
        cname = frappe.db.get_value("Customer", c, "customer_name")
        if ci.name_key(cname) != nk:
            continue
        out.append({"customer": c, "patient_name": cname,
                    "own_mobile": ci.own_mobile_key(_customer_mobile(c))})
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Medicines and prices
# ─────────────────────────────────────────────────────────────────────────────

def _rate_for(medicine, company):
    """Selling price of the nearest-expiry sellable batch for the company;
    falls back to the Standard Selling Item Price when there is no stock."""
    item_code, is_service = frappe.db.get_value(
        "Pharmacy Item", medicine, ["item_code", "is_service_item"]) or (None, 0)
    if not item_code:
        return {"rate": 0, "in_stock": False, "available": 0}

    from taal_inventory.events.sales_invoice import get_fifo_rate

    res = get_fifo_rate(item_code, company or DEFAULT_COMPANY) or {}
    rate = flt(res.get("rate"))
    in_stock = not res.get("blocked") and flt(res.get("remaining_qty")) > 0
    if not rate:
        rate = flt(frappe.db.get_value(
            "Item Price",
            {"item_code": item_code, "selling": 1, "price_list": "Standard Selling"},
            "price_list_rate",
        ))
    if cint(is_service):
        in_stock = True
    return {"rate": rate, "in_stock": bool(in_stock),
            "available": flt(res.get("remaining_qty"))}


@frappe.whitelist()
def get_item_rate(medicine, company=None):
    _check_access()
    return _rate_for(medicine, company)


@frappe.whitelist()
def get_last_visit_items(customer=None, mobile=None, company=None, exclude=None):
    """Medicines of the last visit, priced again for today."""
    _check_access()
    last = _last_entry(customer=customer, mobile=normalize_mobile(mobile), exclude=exclude)
    if not last:
        return []
    out = []
    for i in last["items"]:
        if not i.medicine or not frappe.db.exists("Pharmacy Item", i.medicine):
            continue
        r = _rate_for(i.medicine, company)
        qty = flt(i.qty) or 1
        out.append({
            "medicine": i.medicine,
            "medicine_name": i.medicine_name,
            "qty": qty,
            "uom": i.uom,
            "medicine_detail": i.medicine_detail,
            "rate": r["rate"],
            "amount": flt(qty * r["rate"], 2),
            "in_stock": r["in_stock"],
        })
    return out


@frappe.whitelist()
def search_medicines(doctype, txt, searchfield, start, page_len, filters):
    """Medicine dropdown: active, non-service Pharmacy Items, by name or code."""
    return frappe.db.sql(
        """
        SELECT name, item_name, item_code
        FROM `tabPharmacy Item`
        WHERE is_active = 1
          AND IFNULL(is_service_item, 0) = 0
          AND (item_name LIKE %(txt)s OR item_code LIKE %(txt)s OR name LIKE %(txt)s)
        ORDER BY
          CASE WHEN item_name LIKE %(start_txt)s THEN 0 ELSE 1 END,
          item_name ASC
        LIMIT %(page_len)s OFFSET %(start)s
        """,
        {"txt": "%" + (txt or "") + "%", "start_txt": (txt or "") + "%",
         "start": cint(start), "page_len": cint(page_len) or 20},
    )


# ─────────────────────────────────────────────────────────────────────────────
# Pincode → State / City
# ─────────────────────────────────────────────────────────────────────────────

# India Post names → names used by ERPNext / India Compliance.
_STATE_ALIASES = {
    "lakshadweep": "Lakshadweep Islands",
    "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
    "dadra & nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "andaman & nicobar islands": "Andaman and Nicobar Islands",
    "jammu & kashmir": "Jammu and Kashmir",
    "pondicherry": "Puducherry",
    "orissa": "Odisha",
    "chattisgarh": "Chhattisgarh",
    "new delhi": "Delhi",
}

# Offline fallback by the first 2 digits (used only if India Post is not
# reachable). The pharmacist can always correct the State.
_PIN_PREFIX = {
    "11": "Delhi", "12": "Haryana", "13": "Haryana", "14": "Punjab",
    "15": "Punjab", "16": "Punjab", "17": "Himachal Pradesh",
    "18": "Jammu and Kashmir", "19": "Jammu and Kashmir",
    "20": "Uttar Pradesh", "21": "Uttar Pradesh", "22": "Uttar Pradesh",
    "23": "Uttar Pradesh", "24": "Uttar Pradesh", "25": "Uttar Pradesh",
    "26": "Uttar Pradesh", "27": "Uttar Pradesh", "28": "Uttar Pradesh",
    "30": "Rajasthan", "31": "Rajasthan", "32": "Rajasthan", "33": "Rajasthan",
    "34": "Rajasthan", "36": "Gujarat", "37": "Gujarat", "38": "Gujarat",
    "39": "Gujarat", "40": "Maharashtra", "41": "Maharashtra",
    "42": "Maharashtra", "43": "Maharashtra", "44": "Maharashtra",
    "45": "Madhya Pradesh", "46": "Madhya Pradesh", "47": "Madhya Pradesh",
    "48": "Madhya Pradesh", "49": "Chhattisgarh", "50": "Telangana",
    "51": "Andhra Pradesh", "52": "Andhra Pradesh", "53": "Andhra Pradesh",
    "56": "Karnataka", "57": "Karnataka", "58": "Karnataka", "59": "Karnataka",
    "60": "Tamil Nadu", "61": "Tamil Nadu", "62": "Tamil Nadu",
    "63": "Tamil Nadu", "64": "Tamil Nadu", "67": "Kerala", "68": "Kerala",
    "69": "Kerala", "70": "West Bengal", "71": "West Bengal",
    "72": "West Bengal", "73": "West Bengal", "74": "West Bengal",
    "75": "Odisha", "76": "Odisha", "77": "Odisha", "78": "Assam",
    "80": "Bihar", "81": "Bihar", "82": "Jharkhand", "83": "Jharkhand",
    "84": "Bihar", "85": "Bihar",
}
_PIN_PREFIX3 = {
    "160": "Chandigarh", "194": "Ladakh", "403": "Goa", "605": "Puducherry",
    "737": "Sikkim", "744": "Andaman and Nicobar Islands",
    "246": "Uttarakhand", "248": "Uttarakhand", "249": "Uttarakhand",
    "263": "Uttarakhand", "790": "Arunachal Pradesh", "791": "Arunachal Pradesh",
    "792": "Arunachal Pradesh", "793": "Meghalaya", "794": "Meghalaya",
    "795": "Manipur", "796": "Mizoram", "797": "Nagaland", "798": "Nagaland",
    "799": "Tripura", "396": "Gujarat", "682": "Kerala",
}


INDIAN_STATES = (
    "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh",
    "Assam", "Bihar", "Chandigarh", "Chhattisgarh",
    "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat",
    "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand",
    "Karnataka", "Kerala", "Ladakh", "Lakshadweep Islands", "Madhya Pradesh",
    "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha",
    "Other Territory", "Puducherry", "Punjab", "Rajasthan", "Sikkim",
    "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand",
    "West Bengal",
)
_STATE_BY_LOWER = {s.lower(): s for s in INDIAN_STATES}


def _canonical_state(name):
    """'maharashtra', 'Lakshadweep' → the exact name ERPNext expects."""
    s = _clean(name)
    key = s.lower()
    return _STATE_ALIASES.get(key) or _STATE_BY_LOWER.get(key) or s


@frappe.whitelist()
def pincode_details(pincode):
    """{'state', 'district', 'source'} for a 6-digit Indian pincode."""
    _check_access()
    pin = re.sub(r"\D", "", str(pincode or ""))
    if not re.fullmatch(r"[1-9]\d{5}", pin):
        return {}
    key = "taal_pincode:" + pin
    cached = frappe.cache().get_value(key)
    if cached:
        return cached

    result = {}
    try:
        import requests

        r = requests.get("https://api.postalpincode.in/pincode/" + pin, timeout=4)
        data = r.json() if r.ok else None
        if data and data[0].get("Status") == "Success" and data[0].get("PostOffice"):
            po = data[0]["PostOffice"][0]
            result = {"state": _canonical_state(po.get("State")),
                      "district": _clean(po.get("District")),
                      "source": "India Post"}
    except Exception:
        result = {}

    if not result:
        state = _PIN_PREFIX3.get(pin[:3]) or _PIN_PREFIX.get(pin[:2])
        if state:
            result = {"state": state, "district": "", "source": "prefix"}

    if result:
        frappe.cache().set_value(key, result, expires_in_sec=30 * 24 * 3600)
    return result


# ─────────────────────────────────────────────────────────────────────────────
# Validation (runs on every save)
# ─────────────────────────────────────────────────────────────────────────────

def validate_entry(doc):
    if cint(doc.is_imported):
        _validate_imported(doc)
        return

    doc.patient_name = _clean(doc.patient_name)
    if doc.is_new():
        # The moment of saving, not the moment the form was opened.
        doc.entry_time = nowtime()
    if not doc.entered_by:
        doc.entered_by = frappe.session.user
    if not doc.company:
        doc.company = DEFAULT_COMPANY

    # Mobile
    doc.mobile_no = normalize_mobile(doc.mobile_no)
    if not is_valid_mobile(doc.mobile_no):
        frappe.throw(_("Please enter a correct 10-digit mobile number for the patient."),
                     title=_("Mobile Number"))

    # Proxy
    if doc.delivery_type != "Walk-In":
        doc.collected_by = "Self"
    if doc.collected_by == "Proxy":
        doc.proxy_mobile = normalize_mobile(doc.proxy_mobile)
        missing = []
        if not _clean(doc.proxy_name):
            missing.append(_("Name of Person Collecting"))
        if not doc.proxy_relation:
            missing.append(_("Relation with Patient"))
        if not is_valid_mobile(doc.proxy_mobile):
            missing.append(_("Their 10-digit Mobile Number"))
        if missing:
            frappe.throw(_("Someone else is collecting the medicine. Please fill: {0}").format(
                ", ".join(missing)), title=_("Proxy Details"))
    else:
        doc.proxy_name = doc.proxy_relation = doc.proxy_mobile = None

    # Medicines
    if not doc.items:
        frappe.throw(_("Please add at least one medicine."), title=_("Medicines"))
    for row in doc.items:
        if not row.medicine:
            frappe.throw(_("Row {0}: please choose the medicine.").format(row.idx),
                         title=_("Medicines"))
        if flt(row.qty) <= 0:
            frappe.throw(_("Row {0}: quantity must be more than 0.").format(row.idx),
                         title=_("Medicines"))
        # Imported history may hold returns (negative amounts); new entries may not.
        if flt(row.rate) < 0 or flt(row.amount) < 0:
            frappe.throw(_("Row {0}: rate and amount cannot be negative.").format(row.idx),
                         title=_("Medicines"))
        if not flt(row.amount) and flt(row.rate):
            row.amount = flt(flt(row.qty) * flt(row.rate), 2)

    # Courier
    if doc.delivery_type == "Courier":
        _validate_courier(doc)
    else:
        for fn in ADDRESS_FIELDS + ("awb_number", "courier_partner_other"):
            doc.set(fn, None)
        doc.shipping_charge = 0
        doc.free_shipping = 0
        doc.courier_status = None
        if doc.payment_mode == "COD":
            frappe.throw(_("COD (cash on delivery) is only for courier parcels."),
                         title=_("Payment Mode"))

    _compute_totals(doc)
    _warn_same_day_duplicate(doc)


def _validate_courier(doc):
    for fn in ADDRESS_FIELDS:
        doc.set(fn, _clean(doc.get(fn)) or None)
    if not doc.country:
        doc.country = "India"
    if not doc.address_line1 or not doc.city:
        frappe.throw(_("For a courier, please fill Address Line 1 and City."),
                     title=_("Courier Address"))
    if doc.country == "India":
        pin = re.sub(r"\D", "", doc.pincode or "")
        if not re.fullmatch(r"[1-9]\d{5}", pin):
            frappe.throw(_("Please enter the correct 6-digit pincode."),
                         title=_("Courier Address"))
        doc.pincode = pin
        if not doc.state:
            frappe.throw(_("Please choose the State."), title=_("Courier Address"))
        doc.state = _canonical_state(doc.state)
    if not doc.courier_partner:
        doc.courier_partner = "DTDC"
    if doc.courier_partner != "Other":
        doc.courier_partner_other = None
    elif not _clean(doc.courier_partner_other):
        frappe.throw(_("Please type the name of the other courier."), title=_("Courier"))
    doc.awb_number = _clean(doc.awb_number).upper() or None
    if not doc.courier_status:
        doc.courier_status = "Booked"
    if doc.courier_status == "Dispatched" and not doc.awb_number:
        frappe.throw(_("Please enter the AWB / Docket Number before the parcel is marked Dispatched."),
                     title=_("Courier"))


def _compute_totals(doc):
    doc.medicine_count = len([r for r in doc.items if r.medicine])
    doc.medicines_total = flt(sum(flt(r.amount) for r in doc.items), 2)
    shipping = 0
    if doc.delivery_type == "Courier" and not cint(doc.free_shipping):
        shipping = flt(doc.shipping_charge)
    else:
        doc.shipping_charge = 0
    doc.grand_total = flt(doc.medicines_total + shipping, 2)

    mode = doc.payment_mode
    if mode in PAID_IN_FULL:
        doc.amount_paid = doc.grand_total
    elif mode == "Part Payment":
        paid = flt(doc.amount_paid)
        if paid <= 0 or paid >= doc.grand_total:
            frappe.throw(_("Part Payment: 'Amount Paid Now' must be more than 0 and less than "
                           "the Total to Pay ({0}).").format(
                frappe.format_value(doc.grand_total, {"fieldtype": "Currency"})),
                title=_("Payment"))
    else:  # Credit, COD, Stock Return
        doc.amount_paid = 0
    doc.balance_amount = 0 if mode == "Stock Return" else flt(doc.grand_total - flt(doc.amount_paid), 2)
    if mode not in ("Online", "Card", "Prepaid", "COD", "Part Payment"):
        doc.received_in = None


def _warn_same_day_duplicate(doc):
    """Warning only: the same patient already got the same medicine today."""
    meds = [r.medicine for r in doc.items if r.medicine]
    if not meds:
        return
    rows = frappe.db.sql(
        """
        SELECT DISTINCT e.name, i.medicine_name
        FROM `tabPharmacy Entry` e
        JOIN `tabPharmacy Entry Item` i ON i.parent = e.name AND i.parenttype = 'Pharmacy Entry'
        WHERE e.entry_date = %(d)s AND e.name != %(n)s AND e.mobile_no = %(m)s
          AND IFNULL(e.is_imported, 0) = 0 AND i.medicine IN %(meds)s
        """,
        {"d": doc.entry_date, "n": doc.name or "", "m": doc.mobile_no, "meds": tuple(meds)},
        as_dict=True,
    )
    if rows:
        lines = ", ".join(sorted({"{0} ({1})".format(r.medicine_name, r.name) for r in rows}))
        frappe.msgprint(
            _("Please check: this patient was already given {0} today. "
              "If this is a genuine second entry, nothing more is needed.").format(lines),
            title=_("Possible Double Entry"), indicator="orange",
        )


def _validate_imported(doc):
    """Imported history is read-only for everyone except System Manager."""
    if doc.is_new():
        return
    if "System Manager" not in frappe.get_roles():
        frappe.throw(_("Entries imported from the old register cannot be changed."),
                     title=_("Imported Entry"))


# ─────────────────────────────────────────────────────────────────────────────
# Before save: Customer, Contact, Address
# ─────────────────────────────────────────────────────────────────────────────

def before_save_entry(doc):
    if cint(doc.is_imported):
        return

    if not doc.customer or not frappe.db.exists("Customer", doc.customer):
        doc.customer = _find_or_create_customer(doc)
    if doc.customer:
        # A chosen or found patient with no own mobile on file gets this one.
        _ensure_mobile_on_customer(doc.customer, doc.patient_name, doc.mobile_no)

    if doc.delivery_type == "Courier" and doc.customer:
        _apply_address(doc)
    doc.address_action = None


def _find_or_create_customer(doc):
    """The existing Customer of this person, else a new one.

    1. same mobile AND the same name (case, dots, ' - 1' and PEP / PrEP / Gov
       / Dr words ignored; no spelling guesses);
    2. unless the pharmacist ticked 'New patient': exactly one patient with
       this name and no own mobile on file -> that patient (the mobile is
       added to their profile); several, or one with another mobile -> the
       save stops and asks the pharmacist to choose;
    3. otherwise a new Customer. A failure here never blocks the entry."""
    from taal_inventory.utils.customer_identity import find_customer

    found = find_customer(doc.patient_name, doc.mobile_no)
    if found:
        return found

    if not cint(doc.get("new_patient_confirmed")):
        same = _same_name_patients(doc.patient_name)
        if len(same) == 1 and not same[0]["own_mobile"]:
            # The patient exists but had no mobile on file (for example a
            # record made by the Tally import): use it, do not make "Name - 1".
            frappe.msgprint(
                _("Linked to the existing patient {0}; the mobile {1} is saved to their profile.").format(
                    frappe.utils.get_link_to_form("Customer", same[0]["customer"]), doc.mobile_no),
                indicator="green", alert=True)
            return same[0]["customer"]
        if same:
            frappe.throw(
                _("{0} is already a patient: {1}.<br><br>"
                  "• Same person? Choose them in <b>Search Patient by Name</b> and save again.<br>"
                  "• A different person with the same name? Tick <b>New patient (not one of the "
                  "existing ones)</b> and save again.").format(
                    frappe.bold(doc.patient_name),
                    ", ".join(frappe.utils.get_link_to_form("Customer", c["customer"]) for c in same)),
                title=_("Patient Already Exists"))

    frappe.db.savepoint("pharmacy_entry_customer")
    try:
        others = _customers_by_mobile(doc.mobile_no)
        cust = _create_customer(doc.patient_name, doc.mobile_no, shares_with=others[0] if others else None)
        if others:
            frappe.msgprint(
                _("Saved as a new patient. The number {0} is also used by {1}. "
                  "If this is the same person, open the entry, choose them in "
                  "'Search Patient by Name' and save again.").format(
                    doc.mobile_no, ", ".join(
                        frappe.utils.get_link_to_form("Customer", c) for c in others[:3])),
                title=_("Number Already Used"), indicator="orange",
            )
        return cust
    except Exception as e:
        frappe.db.rollback(save_point="pharmacy_entry_customer")
        _clear_last_message()
        frappe.log_error(frappe.get_traceback(), "Pharmacy Entry: customer creation failed")
        frappe.msgprint(
            _("The entry is saved, but a patient profile could not be created ({0}). "
              "Please tell the ERP administrator.").format(str(e)[:200]),
            title=_("Patient Profile"), indicator="orange",
        )
        return None


def _selling_default(field, preferred, root):
    """Selling Settings default, else `preferred`, else the tree root."""
    dt = "Customer Group" if field == "customer_group" else "Territory"
    for value in (frappe.db.get_single_value("Selling Settings", field), preferred, root):
        if value and frappe.db.exists(dt, value):
            return value
    return root


def _clear_last_message():
    # A failed insert can leave its error queued for the browser; the entry
    # itself still saves, so drop that message and show our own instead.
    if hasattr(frappe, "clear_last_message"):
        frappe.clear_last_message()


def _create_customer(patient_name, mobile, shares_with=None):
    from taal_inventory.utils import customer_identity as ci

    cust = frappe.get_doc({
        "doctype": "Customer",
        # 'Asha Example PEP' is stored as 'Asha Example': the category stays on
        # the entry, not in the patient's name (it prints on bills and labels).
        "customer_name": ci.clean_person_name(patient_name),
        "customer_type": "Individual",
        "customer_group": _selling_default("customer_group", "Individual", "All Customer Groups"),
        "territory": _selling_default("territory", "India", "All Territories"),
        "gst_category": "Unregistered",
        "custom_customer_source": "Direct ERP",
    })
    if shares_with and cust.meta.has_field(ci.SHARES):
        cust.set(ci.SHARES, 1)
        cust.set(ci.SHARES_WITH, shares_with)
    cust.flags.identity_soft = True
    cust.insert(ignore_permissions=True)
    _create_contact(cust.name, patient_name, mobile)
    return cust.name


def _create_contact(customer, patient_name, mobile):
    contact = frappe.get_doc({
        "doctype": "Contact",
        "first_name": patient_name,
        "is_primary_contact": 1,
        "phone_nos": [{"phone": mobile, "is_primary_mobile_no": 1}],
        "links": [{"link_doctype": "Customer", "link_name": customer}],
    })
    contact.insert(ignore_permissions=True)
    frappe.db.set_value("Customer", customer, {
        "customer_primary_contact": contact.name,
        "mobile_no": mobile,
    }, update_modified=False)
    from taal_inventory.utils.customer_identity import refresh_keys

    refresh_keys(customer)
    return contact.name


def _ensure_mobile_on_customer(customer, patient_name, mobile):
    """A chosen customer with no own mobile on file gets this one. A number
    listed in Shared Contact Detail (an agent's or staff number) is not the
    patient's own, so it is replaced as the primary contact."""
    from taal_inventory.utils.customer_identity import is_shared, own_mobile_key

    if not is_valid_mobile(mobile) or is_shared(normalize_mobile(mobile)):
        return
    if own_mobile_key(_customer_mobile(customer)):
        return
    frappe.db.savepoint("pharmacy_entry_contact")
    try:
        _create_contact(customer, patient_name, mobile)
    except Exception:
        frappe.db.rollback(save_point="pharmacy_entry_contact")
        frappe.log_error(frappe.get_traceback(), "Pharmacy Entry: contact creation failed")


def _entry_address(doc):
    return {fn: _clean(doc.get(fn)) for fn in ADDRESS_FIELDS}


def _same_address(entry_addr, profile):
    if not profile:
        return False
    for fn in ADDRESS_FIELDS:
        if normalize_name(entry_addr.get(fn)) != normalize_name(profile.get(fn)):
            return False
    return True


def _apply_address(doc):
    """Keep the customer's saved address in step with the pharmacist's choice.

    address_action (sent by the form's dialog):
      'Save to profile' → new Address becomes the saved one (old one kept,
                          no longer preferred, so history stays readable)
      anything else     → the profile is not touched
    A customer with no saved address gets this one saved automatically."""
    entry_addr = _entry_address(doc)
    profile_name = _primary_address(doc.customer)
    profile = _address_dict(profile_name)

    if not profile:
        doc.profile_address = _create_address(doc, make_preferred=True)
        doc.address_choice = "Saved to profile"
        return

    if _same_address(entry_addr, profile):
        doc.profile_address = profile_name
        return

    if (doc.address_action or "") == "Save to profile":
        new_name = _create_address(doc, make_preferred=True, previous=profile_name)
        doc.profile_address = new_name
        doc.address_choice = "Saved to profile"
    else:
        # Default and 'This entry only': never overwrite the profile silently.
        doc.profile_address = profile_name
        doc.address_choice = "This entry only"


def _create_address(doc, make_preferred=True, previous=None):
    frappe.db.savepoint("pharmacy_entry_address")
    try:
        addr = frappe.get_doc({
            "doctype": "Address",
            "address_title": doc.patient_name,
            "address_type": "Shipping",
            "address_line1": doc.address_line1,
            "address_line2": doc.address_line2,
            "city": doc.city,
            "pincode": doc.pincode,
            "state": doc.state,
            "country": doc.country or "India",
            "phone": doc.mobile_no,
            "gst_category": "Unregistered",
            "is_shipping_address": 1 if make_preferred else 0,
            "is_primary_address": 1 if make_preferred else 0,
            "links": [{"link_doctype": "Customer", "link_name": doc.customer}],
        })
        addr.insert(ignore_permissions=True)
        if make_preferred:
            if previous:
                frappe.db.set_value("Address", previous, {
                    "is_shipping_address": 0, "is_primary_address": 0,
                }, update_modified=False)
            frappe.db.set_value("Customer", doc.customer,
                                "customer_primary_address", addr.name,
                                update_modified=False)
        return addr.name
    except Exception as e:
        frappe.db.rollback(save_point="pharmacy_entry_address")
        _clear_last_message()
        frappe.log_error(frappe.get_traceback(), "Pharmacy Entry: address save failed")
        frappe.msgprint(
            _("The entry is saved with this address, but it could not be saved to the "
              "patient's profile ({0}).").format(str(e)[:200]),
            title=_("Patient Address"), indicator="orange",
        )
        return previous
