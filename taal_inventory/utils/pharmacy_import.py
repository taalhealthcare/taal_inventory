"""
Pharmacy history import
=======================

Imports the reviewed "Pharmacy History Import.xlsx" (built from the old Excel
register and the Google Sheet) into Pharmacy Entry.

Flow on a Pharmacy Import record (System Manager only):
  1. attach the workbook → "Test Run": reads everything, changes nothing,
     and reports what would happen and what must be fixed first;
  2. "Start Import" (only after a clean test run) → background job;
  3. "Undo This Import" removes the entries and archive rows it created.

Rules:
* Imported entries are marked is_imported = 1: read-only, no Sales
  Invoice, no stock movement, no accounting.
* Customers are linked only when the name matches AND the mobile number (or
  email) matches. With no match and a mobile number, a Customer is created;
  with no mobile number the name stays as text on the entry.
* Medicines follow the Medicines sheet: Link (existing Pharmacy Item),
  Create (new Pharmacy Item), Skip (line kept with its name as text).
* Re-running is safe: an entry whose import_row_ref already exists is skipped.
* Every row of every tab is also stored as-is in Pharmacy Register Archive.
"""

import collections
import datetime as dt
import json

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, now_datetime

from taal_inventory.utils.pharmacy_entry import (
    _create_customer,
    _customers_by_mobile,
    is_valid_mobile,
    normalize_mobile,
    normalize_name,
)

ENTRY = "Pharmacy Entry"
IMPORT = "Pharmacy Import"
ARCHIVE = "Pharmacy Register Archive"

REQUIRED_SHEETS = ("Medicines", "Doctors", "Sources", "Lines", "Totals", "Archive")
PAYMENT_MODES = {"Cash", "Online", "Card", "Credit", "Part Payment", "COD", "Prepaid", "Stock Return"}
PAID_IN_FULL = {"Cash", "Online", "Card", "Prepaid"}
RECEIVED_IN = {"ICICI", "HDFC", "Standard Chartered", "Razorpay", "Cashfree", "ShipRocket", "DTDC", "Other"}
PARTNERS = {"DTDC", "ShipRocket", "Porter", "Other"}


def _only_admin():
    if "System Manager" not in frappe.get_roles():
        frappe.throw(_("Only a System Manager can run the history import."), frappe.PermissionError)


# ─────────────────────────────────────────────────────────────────────────────
# Reading the workbook
# ─────────────────────────────────────────────────────────────────────────────

def _file_path(file_url):
    name = frappe.db.get_value("File", {"file_url": file_url}, "name")
    if not name:
        frappe.throw(_("The attached file could not be found. Please attach it again."))
    return frappe.get_doc("File", name).get_full_path()


def _rows(ws):
    it = ws.iter_rows(values_only=True)
    header = [str(h).strip() if h is not None else "" for h in next(it)]
    out = []
    for r in it:
        if r is None or all(v in (None, "") for v in r):
            continue
        out.append({header[i]: r[i] for i in range(min(len(header), len(r))) if header[i]})
    return out


def _s(v):
    return " ".join(str(v).split()) if v not in (None, "") else ""


def read_workbook(file_url):
    import openpyxl

    wb = openpyxl.load_workbook(_file_path(file_url), read_only=True, data_only=True)
    missing = [s for s in REQUIRED_SHEETS if s not in wb.sheetnames]
    if missing:
        frappe.throw(_("This is not the Pharmacy History Import workbook. Missing sheets: {0}").format(
            ", ".join(missing)))
    data = {name: _rows(wb[name]) for name in REQUIRED_SHEETS if name != "Archive"}
    data["Archive"] = wb["Archive"]  # read lazily: ~35,000 rows
    data["_wb"] = wb
    return data


def _maps(data):
    meds = {}
    for r in data["Medicines"]:
        raw = _s(r.get("Name in Register"))
        if raw:
            meds[raw] = {
                "action": _s(r.get("Action")).title(),
                "target": _s(r.get("Pharmacy Item")),
                "uom": _s(r.get("UOM (new)")) or "Bottles",
                "gst": flt(r.get("GST % (new)") if r.get("GST % (new)") not in (None, "") else 5),
                "hsn": _s(r.get("HSN (new)")) or "30049099",
                "type": _s(r.get("Type (new)")) or "Medicine",
            }
    doctors = {}
    for r in data["Doctors"]:
        raw = _s(r.get("Value in Register"))
        if raw:
            doctors[raw] = {"action": _s(r.get("Action")).title(), "target": _s(r.get("Referring Doctor"))}
    sources = {}
    for r in data["Sources"]:
        raw = _s(r.get("Value in Register"))
        if raw:
            sources[raw] = {"action": _s(r.get("Action")).title(), "target": _s(r.get("Patient Source"))}
    return meds, doctors, sources


def _pharmacy_item_by_name():
    out = {}
    for r in frappe.get_all("Pharmacy Item", fields=["name", "item_name"], limit_page_length=0):
        out[(r.item_name or "").strip().lower()] = r.name
        out[r.name.lower()] = r.name
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Checks shared by the test run and the import
# ─────────────────────────────────────────────────────────────────────────────

def analyse(data):
    meds, doctors, sources = _maps(data)
    items = _pharmacy_item_by_name()
    problems, notes = [], []

    for raw, m in meds.items():
        if m["action"] not in ("Link", "Create", "Skip"):
            problems.append("Medicines: '{0}' has Action '{1}'. Use Link, Create or Skip.".format(
                raw, m["action"] or "(empty)"))
        elif m["action"] == "Link" and m["target"].lower() not in items:
            problems.append("Medicines: '{0}' links to '{1}', which is not a Pharmacy Item.".format(
                raw, m["target"]))
        elif m["action"] == "Create" and not m["target"]:
            problems.append("Medicines: '{0}' has Action Create but no name.".format(raw))
        elif m["action"] == "Create" and not frappe.db.exists("UOM", m["uom"]):
            problems.append("Medicines: UOM '{0}' (for '{1}') does not exist.".format(m["uom"], raw))
    for raw, d in doctors.items():
        if d["action"] not in ("Link", "Create", "Ignore"):
            problems.append("Doctors: '{0}' has Action '{1}'. Use Link, Create or Ignore.".format(raw, d["action"]))
        elif d["action"] == "Link" and not frappe.db.exists("Referring Doctor", d["target"]):
            problems.append("Doctors: '{0}' links to '{1}', which does not exist (use Create).".format(
                raw, d["target"]))
    for raw, s in sources.items():
        if s["action"] not in ("Link", "Create", "Ignore"):
            problems.append("Sources: '{0}' has Action '{1}'. Use Link, Create or Ignore.".format(raw, s["action"]))
        elif s["action"] == "Link" and not frappe.db.exists("Patient Source", s["target"]):
            problems.append("Sources: '{0}' links to '{1}', which does not exist (use Create).".format(
                raw, s["target"]))

    lines = data["Lines"]
    entries = collections.OrderedDict()
    for l in lines:
        entries.setdefault(_s(l.get("entry_key")), []).append(l)
        raw = _s(l.get("medicine_raw"))
        if raw and raw not in meds:
            problems.append("Lines: medicine '{0}' ({1}) is not in the Medicines sheet.".format(
                raw, l.get("line_ref")))
        if not l.get("entry_date"):
            problems.append("Lines: {0} has no date.".format(l.get("line_ref")))

    existing = set()
    keys = list(entries)
    for i in range(0, len(keys), 500):
        existing.update(frappe.get_all(ENTRY, filters={"import_row_ref": ["in", keys[i:i + 500]]},
                                       pluck="import_row_ref", limit_page_length=0))

    # Customer matching preview (name AND mobile).
    people = {}
    for key, ls in entries.items():
        first = ls[0]
        m = normalize_mobile(first.get("mobile"))
        people.setdefault((normalize_name(first.get("patient_name")), m), first.get("patient_name"))
    link_n = create_n = text_n = 0
    for (nk, m), _name in people.items():
        if is_valid_mobile(m):
            same = [c for c in _customers_by_mobile(m)
                    if normalize_name(frappe.db.get_value("Customer", c, "customer_name")) == nk]
            if same:
                link_n += 1
            else:
                create_n += 1
        else:
            text_n += 1

    new_items = sorted({m["target"] for m in meds.values()
                        if m["action"] == "Create" and m["target"].lower() not in items})
    new_doctors = sorted({d["target"] for d in doctors.values()
                          if d["action"] == "Create" and d["target"]
                          and not frappe.db.exists("Referring Doctor", d["target"])})
    new_sources = sorted({s["target"] for s in sources.values()
                          if s["action"] == "Create" and s["target"]
                          and not frappe.db.exists("Patient Source", s["target"])})

    return {
        "problems": problems[:300], "problem_count": len(problems),
        "lines": len(lines), "entries": len(entries), "already_imported": len(existing),
        "people": len(people), "customers_link": link_n, "customers_create": create_n,
        "names_only": text_n, "new_items": new_items, "new_doctors": new_doctors,
        "new_sources": new_sources, "archive_rows": max(data["Archive"].max_row - 1, 0),
        "_entries": entries, "_meds": meds, "_doctors": doctors, "_sources": sources,
        "_existing": existing,
    }


def _report_html(a):
    esc = frappe.utils.escape_html
    ok = a["problem_count"] == 0
    head = ('<div class="alert alert-success">Test run OK. Nothing was changed. You can start the import.</div>'
            if ok else
            '<div class="alert alert-danger">{0} problem(s) must be fixed in the workbook first. '
            'Nothing was changed.</div>'.format(a["problem_count"]))
    rows = [
        ("Medicine lines", a["lines"]), ("Entries (visits / parcels)", a["entries"]),
        ("Already imported (will be skipped)", a["already_imported"]),
        ("Patients (name + mobile)", a["people"]),
        ("→ linked to an existing Customer (name AND mobile match)", a["customers_link"]),
        ("→ new Customer (mobile, no match)", a["customers_create"]),
        ("→ name kept as text (no mobile)", a["names_only"]),
        ("New Pharmacy Items", len(a["new_items"])), ("New Referring Doctors", len(a["new_doctors"])),
        ("New Patient Sources", len(a["new_sources"])), ("Rows to archive", a["archive_rows"]),
    ]
    table = "".join("<tr><td>{0}</td><td style='text-align:right'><b>{1}</b></td></tr>".format(
        esc(k), v) for k, v in rows)
    parts = [head, "<table class='table table-bordered' style='max-width:640px'>%s</table>" % table]
    if a["new_items"]:
        parts.append("<p><b>New Pharmacy Items:</b> %s</p>" % esc(", ".join(a["new_items"])))
    if a["new_doctors"]:
        parts.append("<p><b>New Referring Doctors:</b> %s</p>" % esc(", ".join(a["new_doctors"])))
    if a["new_sources"]:
        parts.append("<p><b>New Patient Sources:</b> %s</p>" % esc(", ".join(a["new_sources"])))
    if a["problems"]:
        parts.append("<p><b>Problems</b> (first %d):</p><ol>%s</ol>" % (
            len(a["problems"]), "".join("<li>%s</li>" % esc(p) for p in a["problems"])))
    return "".join(parts)


@frappe.whitelist(methods=["POST"])
def run_test(import_name):
    _only_admin()
    doc = frappe.get_doc(IMPORT, import_name)
    data = read_workbook(doc.import_file)
    a = analyse(data)
    html = _report_html(a)
    doc.db_set({"test_report_html": html,
                "status": "Test Run OK" if a["problem_count"] == 0 else "Test Run Has Problems"})
    return {"ok": a["problem_count"] == 0, "html": html}


# ─────────────────────────────────────────────────────────────────────────────
# The import (background job)
# ─────────────────────────────────────────────────────────────────────────────

@frappe.whitelist(methods=["POST"])
def start_import(import_name):
    _only_admin()
    doc = frappe.get_doc(IMPORT, import_name)
    if doc.status != "Test Run OK":
        frappe.throw(_("Please run a clean Test Run first."))
    doc.db_set("status", "Queued")
    frappe.enqueue("taal_inventory.utils.pharmacy_import.do_import", queue="long",
                   timeout=4 * 3600, import_name=import_name, job_id="pharmacy_import_" + import_name,
                   deduplicate=True)
    return {"queued": 1}


def _log(doc, msg):
    line = "{0}  {1}".format(now_datetime().strftime("%H:%M:%S"), msg)
    doc.db_set("import_log", ((doc.import_log or "") + "\n" + line).strip(), update_modified=False)
    frappe.publish_realtime("pharmacy_import_progress", {"import": doc.name, "message": line},
                            doctype=IMPORT, docname=doc.name)


def do_import(import_name):
    doc = frappe.get_doc(IMPORT, import_name)
    doc.db_set({"status": "Importing", "import_log": ""})
    frappe.db.commit()
    try:
        _import(doc)
        doc.db_set("status", "Completed")
        frappe.db.commit()
    except Exception:
        frappe.db.rollback()
        doc.db_set("status", "Failed")
        _log(doc, "FAILED: " + frappe.get_traceback()[-1500:])
        frappe.db.commit()
        frappe.log_error(frappe.get_traceback(), "Pharmacy history import failed")


def _import(doc):
    frappe.flags.in_import = True
    data = read_workbook(doc.import_file)
    a = analyse(data)
    if a["problem_count"]:
        raise frappe.ValidationError("The workbook has problems; run the Test Run again.")
    meds, doctors, sources = a["_meds"], a["_doctors"], a["_sources"]

    # 1. Masters
    items_created = _create_items(meds)
    for d in doctors.values():
        if d["action"] == "Create" and d["target"] and not frappe.db.exists("Referring Doctor", d["target"]):
            frappe.get_doc({"doctype": "Referring Doctor", "doctor_name": d["target"]}).insert(ignore_permissions=True)
    for s in sources.values():
        if s["action"] == "Create" and s["target"] and not frappe.db.exists("Patient Source", s["target"]):
            frappe.get_doc({"doctype": "Patient Source", "source_name": s["target"]}).insert(ignore_permissions=True)
    frappe.db.commit()
    doc.db_set("items_created", items_created)
    _log(doc, "Masters ready: {0} new Pharmacy Items.".format(items_created))

    item_by_name = _pharmacy_item_by_name()
    med_target = {}
    for raw, m in meds.items():
        if m["action"] in ("Link", "Create"):
            med_target[raw] = item_by_name.get(m["target"].lower())

    # 2. Entries
    customer_cache, created_customers = {}, []
    linked = created = done = skipped = 0
    entries = a["_entries"]
    total = len(entries)
    for key, ls in entries.items():
        if key in a["_existing"]:
            skipped += 1
            continue
        first = ls[0]
        mobile = normalize_mobile(first.get("mobile"))
        mobile = mobile if is_valid_mobile(mobile) else ""
        name = _s(first.get("patient_name")) or "Unknown"
        ckey = (normalize_name(name), mobile)
        if ckey not in customer_cache:
            customer_cache[ckey] = None
            if mobile:
                same = [c for c in _customers_by_mobile(mobile)
                        if normalize_name(frappe.db.get_value("Customer", c, "customer_name")) == ckey[0]]
                if same:
                    customer_cache[ckey] = sorted(same)[0]
                    linked += 1
                else:
                    try:
                        frappe.db.savepoint("pi_customer")
                        cust = _create_customer(name, mobile)
                        customer_cache[ckey] = cust
                        created_customers.append(cust)
                        created += 1
                    except Exception:
                        frappe.db.rollback(save_point="pi_customer")
                        frappe.log_error(frappe.get_traceback(), "Pharmacy import: customer " + name)
        entry = _build_entry(doc, key, ls, name, mobile, customer_cache[ckey], med_target,
                             doctors, sources)
        entry.insert(ignore_permissions=True)
        done += 1
        if done % 250 == 0:
            frappe.db.commit()
            _log(doc, "{0} of {1} entries imported…".format(done + skipped, total))

    frappe.db.commit()
    doc.db_set({"entries_created": done, "customers_linked": linked, "customers_created": created,
                "created_customers": "\n".join(created_customers)})
    _log(doc, "Entries: {0} created, {1} already there. Customers: {2} linked, {3} created.".format(
        done, skipped, linked, created))

    # 3. Archive
    n = _archive(doc, data["Archive"])
    doc.db_set("archive_rows", n)
    frappe.db.commit()
    _log(doc, "Archived {0} rows exactly as they were.".format(n))

    # 4. Totals check
    _log(doc, _totals_check(doc, data["Totals"]))
    frappe.flags.in_import = False


def _create_items(meds):
    existing = _pharmacy_item_by_name()
    made, failed = 0, []
    for target, m in {m["target"]: m for m in meds.values() if m["action"] == "Create"}.items():
        if not target or target.lower() in existing:
            continue
        item = frappe.get_doc({
            "doctype": "Pharmacy Item",
            "item_name": target,
            "uom": m["uom"],
            "product_type": m["type"],
            "hsn_sac_code": m["hsn"],
            "gst_pct": m["gst"],
            "is_active": 1,
        })
        try:
            frappe.db.savepoint("pi_item")
            item.insert(ignore_permissions=True)
        except Exception as e:
            frappe.db.rollback(save_point="pi_item")
            failed.append("{0}: {1}".format(target, str(e)[:200]))
            continue
        existing[target.lower()] = item.name
        made += 1
    if failed:
        raise frappe.ValidationError("These Pharmacy Items could not be created:\n" + "\n".join(failed))
    return made


def _choice(value, allowed, default=None):
    return value if value in allowed else default


def _build_entry(doc, key, ls, name, mobile, customer, med_target, doctors, sources):
    first = ls[0]
    delivery = "Courier" if _s(first.get("delivery_type")) == "Courier" else "Walk-In"
    pay = _choice(_s(first.get("payment_mode")), PAYMENT_MODES, "Cash")
    remarks, items = [], []
    if _s(first.get("uhid")):
        remarks.append("UHID: " + _s(first.get("uhid")))

    for l in ls:
        raw = _s(l.get("medicine_raw"))
        target = med_target.get(raw)
        detail = _s(l.get("medicine_detail"))
        if raw and not target:
            detail = (detail + "; " if detail else "") + "Register: " + raw
        qty = flt(l.get("qty")) or 1
        amount = flt(l.get("amount"))
        items.append({
            "medicine": target,
            "medicine_name": None if target else (raw or "(medicine not recorded)"),
            "qty": qty, "rate": flt(amount / qty, 2) if qty else amount, "amount": amount,
            "days_left": cint(l.get("days_left")), "medicine_detail": detail[:140] or None,
            "uom": _s(l.get("unit")) or None,
        })
        if _s(l.get("remarks")):
            remarks.append(_s(l.get("remarks")))
        if _s(l.get("flags")):
            remarks.append("Import note: " + _s(l.get("flags")))

    doctor = None
    for l in ls:
        d = doctors.get(_s(l.get("doctor_raw")))
        if d and d["action"] in ("Link", "Create") and d["target"]:
            doctor = d["target"]
            break
        if _s(l.get("doctor_raw")) and not d:
            remarks.append("Doctor: " + _s(l.get("doctor_raw")))
    source = None
    src_raw = _s(first.get("source_raw"))
    if src_raw:
        s = sources.get(src_raw)
        if s and s["action"] in ("Link", "Create") and s["target"]:
            source = s["target"]
        else:
            remarks.append(src_raw)

    medicines_total = flt(sum(i["amount"] for i in items), 2)
    shipping = max(flt(l.get("shipping_charge")) for l in ls) if delivery == "Courier" else 0
    free_ship = 1 if any(cint(l.get("free_shipping")) for l in ls) else 0
    if free_ship:
        shipping = 0
    grand = flt(medicines_total + shipping, 2)
    paid = grand if pay in PAID_IN_FULL else 0

    entry_date = first.get("entry_date")
    if isinstance(entry_date, dt.datetime):
        entry_date = entry_date.date()

    entry = frappe.get_doc({
        "doctype": ENTRY,
        "is_imported": 1,
        "pharmacy_import": doc.name,
        "import_source": _s(first.get("source_tab")),
        "import_row_ref": key,
        "tally_entry_done": 1 if any(cint(l.get("tally_done")) for l in ls) else 0,
        "entry_date": getdate(entry_date),
        "mobile_no": mobile or None,
        "patient_name": name,
        "customer": customer,
        "delivery_type": delivery,
        "collected_by": "Proxy" if (delivery == "Walk-In" and _s(first.get("collected_by")) == "Proxy") else "Self",
        "company": _s(first.get("company")) or "Taalplus CHC Private Limited",
        "items": items,
        "medicine_count": len(items),
        "medicines_total": medicines_total,
        "grand_total": grand,
        "payment_mode": pay,
        "received_in": _choice(_s(first.get("received_in")), RECEIVED_IN),
        "amount_paid": paid,
        "balance_amount": 0 if pay == "Stock Return" else flt(grand - paid, 2),
        "referring_doctor": doctor,
        "patient_source": source,
        "remarks": "\n".join(dict.fromkeys(remarks))[:4000] or None,
        "entered_by": "Administrator",
    })
    if delivery == "Courier":
        country = _s(first.get("country"))
        entry.update({
            "city": _s(first.get("city")) or None,
            "state": _s(first.get("state")) or None,
            "pincode": _s(first.get("pincode")) or None,
            "country": None if country == "Other" else "India",
            "courier_partner": _choice(_s(first.get("courier_partner")), PARTNERS, "Other"),
            "shipping_charge": shipping,
            "free_shipping": free_ship,
            "courier_status": "Dispatched",
        })
    return entry


def _archive(doc, ws):
    frappe.db.delete(ARCHIVE, {"pharmacy_import": doc.name})
    now = now_datetime()
    user = frappe.session.user
    fields = ["name", "creation", "modified", "owner", "modified_by", "docstatus",
              "tab_name", "row_number", "pharmacy_import", "row_data"]
    batch, n = [], 0
    it = ws.iter_rows(values_only=True)
    next(it)  # header
    for r in it:
        if not r or r[0] in (None, ""):
            continue
        batch.append((frappe.generate_hash(length=12), now, now, user, user, 0,
                      str(r[0])[:140], cint(r[1]), doc.name, r[2] or "{}"))
        if len(batch) >= 2000:
            frappe.db.bulk_insert(ARCHIVE, fields, batch)
            n += len(batch)
            batch = []
    if batch:
        frappe.db.bulk_insert(ARCHIVE, fields, batch)
        n += len(batch)
    return n


def _totals_check(doc, totals_rows):
    expected = collections.defaultdict(float)
    for r in totals_rows:
        expected[(str(r.get("month")), _s(r.get("company")))] += flt(r.get("amount"))
    got = collections.defaultdict(float)
    rows = frappe.db.sql(
        """
        SELECT DATE_FORMAT(e.entry_date, '%%Y-%%m') AS m, e.company, SUM(i.amount) AS amt
        FROM `tabPharmacy Entry` e
        JOIN `tabPharmacy Entry Item` i ON i.parent = e.name AND i.parenttype = 'Pharmacy Entry'
        WHERE e.is_imported = 1
        GROUP BY m, e.company
        """, as_dict=True)
    for r in rows:
        got[(r.m, r.company)] = flt(r.amt)
    diffs = []
    for k in sorted(set(expected) | set(got)):
        if abs(flt(expected.get(k)) - flt(got.get(k))) > 0.5:
            diffs.append("{0} {1}: sheet {2:,.2f} vs ERPNext {3:,.2f}".format(
                k[0], k[1], expected.get(k, 0), got.get(k, 0)))
    if not diffs:
        return "Totals check passed: every month and company matches the sheets."
    return "Totals check — differences found:\n" + "\n".join(diffs[:100])


# ─────────────────────────────────────────────────────────────────────────────
# Undo
# ─────────────────────────────────────────────────────────────────────────────

@frappe.whitelist(methods=["POST"])
def undo_import(import_name):
    """Deletes the entries and archive rows of this import. Customers and
    Pharmacy Items it created are kept (they may already be in use); their
    names are listed on the import record."""
    _only_admin()
    doc = frappe.get_doc(IMPORT, import_name)
    if doc.status in ("Queued", "Importing"):
        frappe.throw(_("The import is still running."))
    names = frappe.get_all(ENTRY, filters={"pharmacy_import": import_name, "is_imported": 1},
                           pluck="name", limit_page_length=0)
    for i in range(0, len(names), 500):
        chunk = names[i:i + 500]
        frappe.db.delete("Pharmacy Entry Item", {"parenttype": ENTRY, "parent": ["in", chunk]})
        frappe.db.delete(ENTRY, {"name": ["in", chunk]})
    frappe.db.delete(ARCHIVE, {"pharmacy_import": import_name})
    doc.db_set("status", "Undone")
    _log(doc, "Undone: {0} entries and the archive rows removed.".format(len(names)))
    return {"deleted": len(names)}
