"""
Customer identity: one person, one Customer
===========================================

Every code path that creates or saves a Customer goes through the rules here.

Keys kept on every Customer (custom fields, filled automatically):
    custom_mobile_key   the person's own 10-digit mobile      (unique)
    custom_email_key    the person's own e-mail, lower case   (unique)
    custom_name_key     the name without case, dots, " - 1",
                        PEP / PrEP / Gov / Dr ... words       (indexed)

Rules
* Numbers and e-mails are compared exactly (normalised). Never LIKE.
* A number or e-mail listed in "Shared Contact Detail" (an agent's, a staff
  member's or the clinic's own) is never anybody's key.
* A person typed in at the desk whose mobile or e-mail already belongs to
  another Customer is stopped with a link to that Customer. A family member
  who really uses the same number is saved by ticking
  "Uses someone else's mobile".
* Integrations and imports never stop on this: they reuse the existing
  Customer through find_customer(), and when that is not possible the new
  Customer is saved without the key and marked "Identity to be checked".

The unique database index on the two keys is switched on by
customer_merge.start(mode="unique") once the existing duplicates are merged.
"""

import difflib
import re

import frappe
from frappe import _
from frappe.utils import cint

from taal_inventory.utils.pharmacy_entry import is_valid_mobile, normalize_mobile

MOBILE_KEY = "custom_mobile_key"
EMAIL_KEY = "custom_email_key"
NAME_KEY = "custom_name_key"
SHARES = "custom_shares_number"
SHARES_WITH = "custom_shares_number_with"
CHECK = "custom_identity_check"
AKA = "custom_also_known_as"

SHARED_DT = "Shared Contact Detail"

# Words that describe a patient's category or a title, not the name.
CATEGORY_WORDS = {"pep", "prep", "art", "gov", "govt", "afmc", "ycm", "new", "baby"}
TITLE_WORDS = {"mr", "mrs", "ms", "miss", "dr", "sir", "smt", "shri", "shree"}

_SUFFIX = re.compile(r"(\s+-\s+\d+)+\s*$")


# ─────────────────────────────────────────────────────────────────────────────
# Normalisation
# ─────────────────────────────────────────────────────────────────────────────

def mobile_key(value):
    """'+91 98230 12345' -> '9823012345'; None for anything that is not a
    valid Indian mobile or is a filler such as 9999999999."""
    m = normalize_mobile(value)
    if not is_valid_mobile(m) or len(set(m)) <= 2:
        return None
    return m


def email_key(value):
    e = str(value or "").strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", e):
        return None
    return e


def name_key(value):
    """'Dr. Asha  Example PEP - 1' -> 'asha example'. Nothing fuzzy."""
    s = str(value or "").lower()
    s = _SUFFIX.sub("", s)
    s = re.sub(r"\bage\s*\d+.*$", "", s)          # 'Age 30', 'Age 22 ...'
    s = re.sub(r"\b\d+\s*/\s*[mf]\b", "", s)      # '27/M'
    s = re.sub(r"\bhep\s*[abc]\b", "", s)         # 'HEP B'
    s = re.sub(r"[^a-z\s]", " ", s)
    words = [w for w in s.split() if w not in CATEGORY_WORDS and w not in TITLE_WORDS]
    out = []
    for w in words:                               # 'Example Example' -> 'example'
        if not out or out[-1] != w:
            out.append(w)
    return " ".join(out)


def clean_person_name(value):
    """Name to store on a new Customer: the typed name without trailing
    category words, ages or ' - 1'. Case is kept. 'Asha Example PEP' -> 'Asha Example'."""
    s = " ".join(str(value or "").split())
    s = _SUFFIX.sub("", s)
    s = re.sub(r"\s+age\s*\d+.*$", "", s, flags=re.I)
    s = re.sub(r"\s+hep\s*[abc]$", "", s, flags=re.I)
    words = s.split()
    while len(words) > 1 and words[-1].lower().strip(".") in CATEGORY_WORDS:
        words.pop()
    return " ".join(words) or " ".join(str(value or "").split())


def names_match(a, b, fuzzy=True):
    """Same person by name: equal keys, the same words in another order,
    one name inside the other (2+ shared words), or - only with fuzzy - a
    spelling difference (similarity >= 0.88 with at least one shared word).
    Automatic linking uses fuzzy=False: 'Priya' and 'Priyanka' on one family
    number are two people."""
    ka, kb = name_key(a), name_key(b)
    if not ka or not kb:
        return False
    if ka == kb:
        return True
    ta, tb = ka.split(), kb.split()
    if sorted(ta) == sorted(tb):
        return True
    sa, sb = set(ta), set(tb)
    common = sa & sb
    if len(common) >= 2 and (sa <= sb or sb <= sa):
        return True
    if not fuzzy:
        return False
    ratio = difflib.SequenceMatcher(None, " ".join(sorted(ta)), " ".join(sorted(tb))).ratio()
    return ratio >= 0.88 and len(common) >= 1


# ─────────────────────────────────────────────────────────────────────────────
# Shared numbers and e-mails
# ─────────────────────────────────────────────────────────────────────────────

def _shared_set():
    cache = getattr(frappe.local, "taal_shared_contacts", None)
    if cache is None:
        cache = set()
        if frappe.db.table_exists(SHARED_DT):
            cache = {r.value for r in frappe.get_all(SHARED_DT, fields=["value"])}
        frappe.local.taal_shared_contacts = cache
    return cache


def is_shared(value):
    return bool(value) and value in _shared_set()


def own_mobile_key(value):
    m = mobile_key(value)
    return None if is_shared(m) else m


def own_email_key(value):
    e = email_key(value)
    return None if is_shared(e) else e


# ─────────────────────────────────────────────────────────────────────────────
# Finding the existing Customer
# ─────────────────────────────────────────────────────────────────────────────

def _has_keys():
    return frappe.get_meta("Customer").has_field(MOBILE_KEY)


def _by_key(field, value):
    if not value or not _has_keys():
        return None
    return frappe.db.get_value(
        "Customer", {field: value, "disabled": 0}, ["name", "customer_name"], as_dict=True
    )


def _by_linked_contact(m10):
    """Customers with this mobile in a linked Contact (records saved before
    the keys existed). Exact match on the last 10 digits."""
    from taal_inventory.utils.pharmacy_entry import _customers_by_mobile

    return _customers_by_mobile(m10)


def find_customer(full_name=None, mobile=None, email=None, allow_name_only=False):
    """The existing Customer for this person, or None.

    Order: own mobile (name must also match), own e-mail (name must also
    match), a Customer with this mobile in a linked Contact and a matching
    name, then - only with allow_name_only - exactly one Customer with the
    same name key that has no mobile or e-mail of its own."""
    m = own_mobile_key(mobile)
    e = own_email_key(email)

    for field, value in ((MOBILE_KEY, m), (EMAIL_KEY, e)):
        hit = _by_key(field, value)
        if hit and (not full_name or names_match(full_name, hit.customer_name, fuzzy=False)):
            return hit.name

    if m:
        for cust in _by_linked_contact(m):
            if not full_name or names_match(full_name, frappe.db.get_value("Customer", cust, "customer_name"), fuzzy=False):
                return cust

    if allow_name_only and full_name and _has_keys():
        nk = name_key(full_name)
        if len(nk.split()) >= 2:
            rows = frappe.get_all(
                "Customer",
                filters={NAME_KEY: nk, "disabled": 0},
                fields=["name", MOBILE_KEY, EMAIL_KEY],
                limit=3,
            )
            if len(rows) == 1 and not rows[0].get(MOBILE_KEY) and not rows[0].get(EMAIL_KEY):
                return rows[0].name
    return None


@frappe.whitelist()
def similar_customers(customer_name=None, mobile=None, email=None, exclude=None):
    """For the Customer form: who already exists with this mobile, e-mail
    or name. Read only; used to warn before saving."""
    if not frappe.has_permission("Customer", "read"):
        frappe.throw(_("Not permitted"), frappe.PermissionError)
    out, seen = [], {exclude} if exclude else set()

    def add(name, why):
        if name and name not in seen:
            seen.add(name)
            row = frappe.db.get_value("Customer", name, ["name", "customer_name", "mobile_no", "disabled"], as_dict=True)
            if row and not row.disabled:
                row["why"] = why
                out.append(row)

    m, e = own_mobile_key(mobile), own_email_key(email)
    if m:
        hit = _by_key(MOBILE_KEY, m)
        add(hit and hit.name, _("same mobile"))
        for c in _by_linked_contact(m):
            add(c, _("same mobile"))
    if e:
        hit = _by_key(EMAIL_KEY, e)
        add(hit and hit.name, _("same e-mail"))
    nk = name_key(customer_name)
    if nk and _has_keys():
        for r in frappe.get_all("Customer", filters={NAME_KEY: nk, "disabled": 0}, pluck="name", limit=10):
            add(r, _("same name"))
    return out


# ─────────────────────────────────────────────────────────────────────────────
# doc_events
# ─────────────────────────────────────────────────────────────────────────────

def _soft(doc):
    """Only a NEW Customer typed in by a person is stopped. Edits of existing
    records, integrations, imports and background jobs never stop: they
    save, and the record is marked 'Identity to be checked' instead."""
    f = frappe.flags
    return bool(
        not doc.is_new() or doc.flags.identity_soft or f.identity_soft or f.in_import
        or f.in_install or f.in_migrate or f.in_patch or f.in_tally_import
        or not getattr(frappe.local, "request", None)
    )


def customer_before_insert(doc, method=None):
    """Customer → before_insert (before ERPNext makes the ID from the name)."""
    if frappe.flags.get("taal_wc_billing_name"):
        from taal_inventory.utils.wc_customer_patch import new_customer_rules

        new_customer_rules(doc)


def customer_validate(doc, method=None):
    """Customer → validate. Keeps the three keys and stops desk duplicates."""
    if frappe.flags.in_customer_merge or not doc.meta.has_field(MOBILE_KEY):
        return
    if frappe.flags.get("taal_wc_billing_name"):
        from taal_inventory.utils.wc_customer_patch import keep_customer_name

        keep_customer_name(doc)
    soft = _soft(doc)
    doc.set(NAME_KEY, name_key(doc.customer_name) or None)

    if cint(doc.get(SHARES)):
        doc.set(MOBILE_KEY, None)
    else:
        _apply_key(doc, MOBILE_KEY, own_mobile_key(doc.mobile_no), _("mobile number"), soft)
    _apply_key(doc, EMAIL_KEY, own_email_key(doc.email_id), _("e-mail"), soft)


def _apply_key(doc, field, value, label, soft):
    current = doc.get(field)
    if not value or value == current:
        return  # a record keeps its key when its contact is cleared or shared

    other = frappe.db.get_value(
        "Customer", {field: value, "name": ("!=", doc.name or "")}, ["name", "customer_name"], as_dict=True
    )
    if not other:
        doc.set(field, value)  # nobody else has it: first key, or a real change of number
        return

    if soft:
        # Saved, but without the key; a person checks it from the list.
        doc.set(CHECK, 1)
        if field == MOBILE_KEY and doc.is_new() and not doc.get(SHARES_WITH):
            doc.set(SHARES_WITH, other.name)
        return

    link = frappe.utils.get_link_to_form("Customer", other.name, other.customer_name)
    if names_match(doc.customer_name, other.customer_name):
        frappe.throw(
            _("This patient already exists: {0} has the same {1}. Please open and use that record "
              "instead of creating a second one.").format(link, label),
            title=_("Patient Already Exists"),
        )
    if field == MOBILE_KEY:
        frappe.throw(
            _("The mobile number {0} already belongs to {1}.<br><br>"
              "• Same person? Open {1} and use it.<br>"
              "• A different person (for example a family member) who uses this number? "
              "Tick <b>Uses someone else's mobile</b>, choose {1}, and save again.").format(value, link),
            title=_("Mobile Number Already Used"),
        )
    frappe.throw(
        _("The e-mail {0} already belongs to {1}. Use that record, or remove the e-mail from this one.").format(value, link),
        title=_("E-mail Already Used"),
    )


def refresh_keys(customer, soft=True):
    """Re-reads a Customer and stores its keys without a full save. For code
    that adds the Contact after inserting the Customer (Pharmacy Entry)."""
    if not customer or not _has_keys():
        return
    doc = frappe.get_doc("Customer", customer)
    doc.flags.identity_soft = soft
    before = {f: doc.get(f) for f in (MOBILE_KEY, EMAIL_KEY, NAME_KEY, CHECK, SHARES_WITH)}
    customer_validate(doc)
    changed = {f: doc.get(f) for f in before if doc.get(f) != before[f]}
    if changed:
        frappe.db.set_value("Customer", customer, changed, update_modified=False)


def patient_before_validate(doc, method=None):
    """Patient → before_validate. Links a new Patient to the existing
    Customer of the same person, so Healthcare does not create another
    (Healthcare Settings: 'Link Customer to Patient' is on)."""
    if not doc.is_new() or doc.get("customer"):
        return
    full = doc.get("patient_name") or " ".join(
        x for x in (doc.get("first_name"), doc.get("middle_name"), doc.get("last_name")) if x
    )
    try:
        found = find_customer(full, doc.get("mobile"), doc.get("email"))
    except Exception:
        frappe.log_error(frappe.get_traceback(), "Customer identity: patient lookup failed")
        return
    if found:
        doc.customer = found


# ─────────────────────────────────────────────────────────────────────────────
# Setup (after_migrate) — custom fields and the shared list
# ─────────────────────────────────────────────────────────────────────────────

def custom_fields(unique=False):
    u = 1 if unique else 0
    return {
        "Customer": [
            {"fieldname": "custom_identity_section", "fieldtype": "Section Break",
             "label": "Duplicate Control", "insert_after": "email_id", "collapsible": 1},
            {"fieldname": MOBILE_KEY, "fieldtype": "Data", "label": "Own Mobile (key)",
             "insert_after": "custom_identity_section", "read_only": 1, "unique": u,
             "search_index": 0 if u else 1, "no_copy": 1,
             "description": "Filled automatically. One Customer per mobile number."},
            {"fieldname": EMAIL_KEY, "fieldtype": "Data", "label": "Own E-mail (key)",
             "insert_after": MOBILE_KEY, "read_only": 1, "unique": u,
             "search_index": 0 if u else 1, "no_copy": 1},
            {"fieldname": NAME_KEY, "fieldtype": "Data", "label": "Name Key",
             "insert_after": EMAIL_KEY, "read_only": 1, "hidden": 1, "search_index": 1, "no_copy": 1},
            {"fieldname": "custom_identity_cb", "fieldtype": "Column Break", "insert_after": NAME_KEY},
            {"fieldname": SHARES, "fieldtype": "Check", "label": "Uses someone else's mobile",
             "insert_after": "custom_identity_cb", "no_copy": 1,
             "description": "Tick for a family member or a patient whose orders come from an agent's number."},
            {"fieldname": SHARES_WITH, "fieldtype": "Link", "options": "Customer",
             "label": "Number belongs to", "insert_after": SHARES, "depends_on": "eval:doc." + SHARES,
             "no_copy": 1},
            {"fieldname": CHECK, "fieldtype": "Check", "label": "Identity to be checked",
             "insert_after": SHARES_WITH, "no_copy": 1, "in_standard_filter": 1,
             "description": "Set when an import or integration could not confirm this person."},
            {"fieldname": AKA, "fieldtype": "Small Text", "label": "Also known as",
             "insert_after": CHECK, "read_only": 1, "no_copy": 1,
             "description": "Names of the duplicate records merged into this one."},
        ]
    }


def after_migrate():
    """Creates the fields (never the unique index: see customer_merge mode 'unique')."""
    try:
        from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

        unique_on = frappe.db.get_value("Custom Field", {"dt": "Customer", "fieldname": MOBILE_KEY}, "unique")
        create_custom_fields(custom_fields(unique=bool(cint(unique_on))), update=True)
        frappe.db.commit()
    except Exception:
        frappe.db.rollback()
        frappe.log_error(frappe.get_traceback(), "Customer identity setup failed")
