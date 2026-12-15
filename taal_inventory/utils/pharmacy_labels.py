"""
Pharmacy Entry — courier address labels and dispatch
====================================================

End of day, from the Pharmacy Entry list:

1. "Print Courier Labels": today's Booked courier entries (any date can be
   chosen) → one A4 PDF, 2 × 3 = 6 labels per page with cut lines, the same
   layout as TAAL+'s Word file: "To," / name / address / "Contact +91 …",
   bold 14 pt, no From line. Marathi prints with the bundled Noto Sans
   Devanagari font. After the pharmacist confirms the print, the entries
   become "Label Printed".
2. "Dispatch Parcels": one box listing the day's parcels with an AWB /
   Docket box for each; saving marks them "Dispatched".

The PDF is produced in a GET request and changes nothing; status changes
happen only in the separate POST calls below.
"""

import base64
import json
import os

import frappe
from frappe import _
from frappe.utils import cint, escape_html, getdate, now_datetime, nowdate

ENTRY = "Pharmacy Entry"
LABELS_PER_PAGE = 6

# A4 = 210 × 297 mm. 8 mm page margin → 194 × 281 mm for a 2 × 3 grid.
PAGE_W_MM, PAGE_H_MM = 194, 281
LABEL_W_MM, LABEL_H_MM = 97, 93.6


# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

def _check(ptype="read"):
    if not frappe.has_permission(ENTRY, ptype):
        frappe.throw(_("Not permitted"), frappe.PermissionError)


def _names_arg(names):
    if not names:
        return []
    if isinstance(names, str):
        try:
            names = json.loads(names)
        except ValueError:
            names = [names]
    return [n for n in names if n]


def _clean(v):
    return " ".join(str(v or "").split())


def _format_mobile(m):
    m = "".join(ch for ch in str(m or "") if ch.isdigit())[-10:]
    if len(m) != 10:
        return ""
    return "+91 {0} {1}".format(m[:5], m[5:])


def _entries(names=None, date=None, include_printed=0):
    fields = ["name", "patient_name", "mobile_no", "address_line1", "address_line2",
              "city", "state", "pincode", "country", "courier_status", "awb_number",
              "courier_partner", "courier_partner_other", "entry_date"]
    filters = {"delivery_type": "Courier", "is_imported": 0}
    if names:
        filters["name"] = ["in", names]
    else:
        filters["entry_date"] = getdate(date or nowdate())
        filters["courier_status"] = (["in", ["Booked", "Label Printed"]]
                                     if cint(include_printed) else "Booked")
    return frappe.get_all(ENTRY, filters=filters, fields=fields,
                          order_by="creation asc", limit_page_length=0)


# ─────────────────────────────────────────────────────────────────────────────
# Label PDF
# ─────────────────────────────────────────────────────────────────────────────

def _font_face():
    path = frappe.get_app_path("taal_inventory", "public", "fonts",
                               "NotoSansDevanagari-Bold.ttf")
    if not os.path.exists(path):
        return ""
    with open(path, "rb") as fh:
        data = base64.b64encode(fh.read()).decode("ascii")
    return ("@font-face { font-family: 'TaalLabel'; font-weight: bold; "
            "src: url(data:font/truetype;charset=utf-8;base64,%s) format('truetype'); }" % data)


def _label_lines(e):
    """The lines printed on one label, in order."""
    place = _clean(e.city)
    state_pin = " ".join(x for x in (_clean(e.state), _clean(e.pincode)) if x)
    city_line = ", ".join(x for x in (place, state_pin) if x)
    lines = [_clean(e.address_line1), _clean(e.address_line2), city_line]
    if e.country and e.country != "India":
        lines.append(_clean(e.country))
    return [l for l in lines if l]


def _font_size(e, lines):
    """14 pt like the Word file; long addresses step down so 6 still fit."""
    size = len(_clean(e.patient_name)) + sum(len(l) for l in lines)
    if size <= 150:
        return 14
    if size <= 210:
        return 13
    if size <= 270:
        return 12
    return 11


def _label_html(e):
    lines = _label_lines(e)
    contact = _format_mobile(e.mobile_no)
    parts = ['<div class="to">To,</div>',
             '<div class="name">%s</div>' % escape_html(_clean(e.patient_name))]
    parts += ['<div>%s</div>' % escape_html(l) for l in lines]
    if contact:
        parts.append('<div class="contact">Contact %s</div>' % escape_html(contact))
    return '<div class="label" style="font-size:%dpt">%s</div>' % (
        _font_size(e, lines), "".join(parts))


def build_labels_html(entries):
    pages = []
    for i in range(0, len(entries), LABELS_PER_PAGE):
        chunk = entries[i:i + LABELS_PER_PAGE]
        cells = [_label_html(e) for e in chunk]
        # Empty boxes keep the grid and cut lines in place on the last page.
        cells += ['<div class="label empty"></div>'] * (LABELS_PER_PAGE - len(chunk))
        pages.append('<div class="page">%s</div>' % "".join(cells))

    css = """
    %(font)s
    @page { size: A4; }
    html, body { margin: 0; padding: 0; }
    body { font-family: 'TaalLabel', 'Noto Sans Devanagari', 'Nirmala UI', Arial, sans-serif;
           font-weight: bold; color: #000; }
    .page { width: %(pw)smm; height: %(ph)smm; overflow: hidden;
            page-break-after: always; }
    .page:last-child { page-break-after: auto; }
    .label { float: left; width: %(lw)smm; height: %(lh)smm; box-sizing: border-box;
             border: 0.3mm dashed #777; padding: 7mm 7mm 5mm 8mm; overflow: hidden;
             line-height: 1.32; word-wrap: break-word; overflow-wrap: break-word; }
    .label .to { margin-bottom: 1.5mm; }
    .label .name { margin-bottom: 0.8mm; }
    .label .contact { margin-top: 1.5mm; }
    """ % {"font": _font_face(), "pw": PAGE_W_MM, "ph": PAGE_H_MM,
           "lw": LABEL_W_MM, "lh": LABEL_H_MM}

    return ('<!DOCTYPE html><html><head><meta charset="utf-8"><style>%s</style></head>'
            '<body>%s</body></html>') % (css, "".join(pages))


@frappe.whitelist()
def preview_labels(date=None, include_printed=0):
    """Rows for the print dialog: who will get a label."""
    _check("read")
    rows = _entries(date=date, include_printed=include_printed)
    return [{
        "name": r.name, "patient_name": r.patient_name, "city": r.city,
        "pincode": r.pincode, "courier_status": r.courier_status,
        "complete": bool(r.address_line1 and r.city),
    } for r in rows]


@frappe.whitelist()
def download_labels(names=None, date=None, include_printed=0):
    """A4 label PDF. Read-only: it does not change any status."""
    _check("read")
    names = _names_arg(names)
    entries = _entries(names=names, date=date, include_printed=include_printed)
    if not entries:
        frappe.throw(_("There are no courier parcels to print."))

    from frappe.utils.pdf import get_pdf

    html = build_labels_html(entries)
    pdf = get_pdf(html, options={
        "page-size": "A4",
        "margin-top": "8mm", "margin-bottom": "8mm",
        "margin-left": "8mm", "margin-right": "8mm",
        "disable-smart-shrinking": "",
        "encoding": "UTF-8",
    })
    day = getdate(entries[0].entry_date).strftime("%d-%m-%Y")
    frappe.local.response.filename = "Courier Labels {0}.pdf".format(day)
    frappe.local.response.filecontent = pdf
    frappe.local.response.type = "pdf"


# ─────────────────────────────────────────────────────────────────────────────
# Status changes (POST only)
# ─────────────────────────────────────────────────────────────────────────────

@frappe.whitelist(methods=["POST"])
def mark_labels_printed(names):
    """Booked → Label Printed, after the pharmacist confirms the print."""
    _check("write")
    done = 0
    for name in _names_arg(names):
        status = frappe.db.get_value(ENTRY, {"name": name, "delivery_type": "Courier",
                                             "is_imported": 0}, "courier_status")
        if status == "Booked":
            frappe.db.set_value(ENTRY, name, {
                "courier_status": "Label Printed",
                "label_printed_on": now_datetime(),
            })
            done += 1
    return {"updated": done}


@frappe.whitelist()
def dispatch_list(date=None, names=None):
    """Parcels for the dispatch box: not yet Dispatched."""
    _check("read")
    names = _names_arg(names)
    filters = {"delivery_type": "Courier", "is_imported": 0,
               "courier_status": ["in", ["Booked", "Label Printed"]]}
    if names:
        filters["name"] = ["in", names]
    else:
        filters["entry_date"] = getdate(date or nowdate())
    return frappe.get_all(
        ENTRY, filters=filters,
        fields=["name", "patient_name", "city", "courier_partner", "awb_number",
                "courier_status"],
        order_by="creation asc", limit_page_length=0)


@frappe.whitelist(methods=["POST"])
def save_awb_and_dispatch(rows):
    """rows: [{name, awb_number}]. Saves every AWB typed; marks Dispatched
    each parcel that has one. Parcels left without an AWB stay as they are."""
    _check("write")
    if isinstance(rows, str):
        rows = json.loads(rows)
    dispatched, missing = [], []
    for row in rows or []:
        name = row.get("name")
        if not name or not frappe.db.exists(ENTRY, name):
            continue
        if not frappe.has_permission(ENTRY, "write", doc=name):
            continue
        current = frappe.db.get_value(
            ENTRY, name, ["courier_status", "is_imported", "delivery_type", "awb_number"],
            as_dict=True)
        if current.is_imported or current.delivery_type != "Courier" \
                or current.courier_status == "Dispatched":
            continue
        awb = _clean(row.get("awb_number")).upper() or _clean(current.awb_number).upper()
        if not awb:
            missing.append(name)
            continue
        frappe.db.set_value(ENTRY, name, {
            "awb_number": awb,
            "courier_status": "Dispatched",
            "dispatched_on": now_datetime(),
        })
        dispatched.append(name)
    if dispatched:
        # Patient messages (if switched on in Pharmacy Entry Settings) are
        # sent by a background job after this transaction commits.
        from taal_inventory.utils.pharmacy_notifications import queue_dispatch_messages

        queue_dispatch_messages(dispatched)
    return {"dispatched": dispatched, "missing_awb": missing}
