"""
Pharmacy Entry — alerts, emails and WhatsApp
============================================

Switched on/off in "Pharmacy Entry Settings".

In-ERP alerts (bell icon, and a browser push where the user allowed it):
  18:30  label_reminder     today's courier parcels still waiting for a label
  10:00  dispatch_reminder  parcels from earlier days not yet dispatched

Email:
  20:00  daily_summary      the day's numbers + parcel handover list
                            (Email Template "Pharmacy Daily Summary")
  on dispatch               "Parcel Dispatched" email to the patient, when
                            they have an email (Email Template
                            "Pharmacy Parcel Dispatched")

WhatsApp (Meta Cloud API, credentials from Pharmacy Settings):
  on dispatch               approved template, 5 values:
                            patient name, courier, AWB, tracking link, support phone

No message ever contains a medicine name or a condition.
"""

import frappe
from frappe.utils import cint, flt, formatdate, get_url, nowdate

ENTRY = "Pharmacy Entry"
SETTINGS = "Pharmacy Entry Settings"
TPL_SUMMARY = "Pharmacy Daily Summary"
TPL_DISPATCH = "Pharmacy Parcel Dispatched"


def _settings():
    return frappe.get_cached_doc(SETTINGS) if frappe.db.exists("DocType", SETTINGS) else frappe._dict()


def _alert_users(s):
    users = set(frappe.get_all(
        "Has Role", filters={"role": "Pharmacist", "parenttype": "User"}, pluck="parent",
        limit_page_length=0))
    for line in (s.get("alert_users") or "").replace(",", "\n").splitlines():
        if line.strip():
            users.add(line.strip())
    enabled = set(frappe.get_all("User", filters={"enabled": 1, "name": ["in", list(users) or [""]]},
                                 pluck="name", limit_page_length=0))
    return sorted(enabled - {"Administrator", "Guest"})


def _notify(users, subject, body, document_name=None):
    """Bell-icon notification (Notification Log) for each user."""
    if not users:
        return
    from frappe.desk.doctype.notification_log.notification_log import enqueue_create_notification

    enqueue_create_notification(users, {
        "type": "Alert",
        "subject": subject,
        "email_content": body,
        "document_type": ENTRY if document_name else None,
        "document_name": document_name,
        "from_user": "Administrator",
    })


def _recipients(text):
    out = []
    for part in (text or "").replace(",", "\n").splitlines():
        part = part.strip()
        if part and "@" in part:
            out.append(part)
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Scheduled alerts
# ─────────────────────────────────────────────────────────────────────────────

def label_reminder():
    s = _settings()
    if not cint(s.get("enable_label_reminder")):
        return
    n = frappe.db.count(ENTRY, {"delivery_type": "Courier", "courier_status": "Booked",
                                "entry_date": nowdate(), "is_imported": 0})
    if n:
        _notify(_alert_users(s),
                "{0} courier parcel(s) still need a label today".format(n),
                "Open Pharmacy Entry → Print Courier Labels before the courier pickup.")


def dispatch_reminder():
    s = _settings()
    if not cint(s.get("enable_dispatch_reminder")):
        return
    rows = frappe.get_all(ENTRY, filters={
        "delivery_type": "Courier", "courier_status": ["in", ["Booked", "Label Printed"]],
        "entry_date": ["<", nowdate()], "is_imported": 0},
        fields=["name", "patient_name", "entry_date"], order_by="entry_date asc", limit_page_length=0)
    if rows:
        lines = "<br>".join("{0} · {1}".format(formatdate(r.entry_date), frappe.utils.escape_html(r.patient_name))
                            for r in rows[:20])
        _notify(_alert_users(s),
                "{0} parcel(s) from earlier days are not dispatched yet".format(len(rows)),
                "Use Dispatch Parcels on the Pharmacy Entry list to enter the AWB numbers.<br><br>" + lines)


# ─────────────────────────────────────────────────────────────────────────────
# Daily summary email
# ─────────────────────────────────────────────────────────────────────────────

def summary_context(day=None):
    day = day or nowdate()
    base = {"entry_date": day, "is_imported": 0}
    k = frappe.db.sql(
        """
        SELECT COUNT(*) AS entries, SUM(delivery_type = 'Walk-In') AS walkins,
               SUM(delivery_type = 'Courier') AS couriers, IFNULL(SUM(grand_total), 0) AS sales,
               IFNULL(SUM(balance_amount), 0) AS balance,
               COUNT(DISTINCT IFNULL(NULLIF(mobile_no, ''), patient_name)) AS patients,
               SUM(collected_by = 'Proxy' AND delivery_type = 'Walk-In') AS proxy
        FROM `tabPharmacy Entry` WHERE entry_date = %s AND IFNULL(is_imported, 0) = 0
        """, (day,), as_dict=True)[0]
    pay = frappe.db.sql(
        """
        SELECT payment_mode AS mode, COUNT(*) AS n, SUM(grand_total) AS amount
        FROM `tabPharmacy Entry` WHERE entry_date = %s AND IFNULL(is_imported, 0) = 0
        GROUP BY payment_mode ORDER BY amount DESC
        """, (day,), as_dict=True)
    parcels = frappe.get_all(ENTRY, filters=dict(base, delivery_type="Courier"),
                             fields=["patient_name", "city", "state", "courier_partner",
                                     "awb_number", "courier_status"],
                             order_by="creation asc", limit_page_length=0)
    s = _settings()
    return {
        "date": formatdate(day), "brand_name": s.get("brand_name") or "TAAL+ Healthcare",
        "entries": int(k.entries or 0), "walkins": int(k.walkins or 0),
        "couriers": int(k.couriers or 0), "patients": int(k.patients or 0),
        "proxy": int(k.proxy or 0),
        "sales": frappe.format_value(flt(k.sales), {"fieldtype": "Currency"}),
        "balance": frappe.format_value(flt(k.balance), {"fieldtype": "Currency"}),
        "has_balance": flt(k.balance) > 0,
        "payments": [{"mode": p.mode, "n": p.n,
                      "amount": frappe.format_value(flt(p.amount), {"fieldtype": "Currency"})} for p in pay],
        "parcels": parcels,
        "not_dispatched": len([p for p in parcels if p.courier_status != "Dispatched"]),
        "desk_url": get_url("/app/pharmacy-desk"),
    }


def daily_summary():
    s = _settings()
    if not cint(s.get("enable_daily_summary")):
        return
    to = _recipients(s.get("summary_recipients"))
    if not to:
        to = _recipients(frappe.db.get_single_value("Pharmacy Settings", "admin_email") or "") \
            if frappe.db.exists("DocType", "Pharmacy Settings") else []
    if not to or not frappe.db.exists("Email Template", TPL_SUMMARY):
        return
    ctx = summary_context()
    if not ctx["entries"]:
        return
    tpl = frappe.get_doc("Email Template", TPL_SUMMARY)
    frappe.sendmail(recipients=to, subject=frappe.render_template(tpl.subject, ctx),
                    message=frappe.render_template(tpl.response_html or tpl.response, ctx),
                    reference_doctype=SETTINGS, reference_name=SETTINGS)


@frappe.whitelist(methods=["POST"])
def send_summary_now():
    """Settings button: send today's summary to the recipients now (test)."""
    frappe.only_for("System Manager")
    s = _settings()
    to = _recipients(s.get("summary_recipients")) or [frappe.session.user]
    tpl = frappe.get_doc("Email Template", TPL_SUMMARY)
    ctx = summary_context()
    frappe.sendmail(recipients=to, subject=frappe.render_template(tpl.subject, ctx),
                    message=frappe.render_template(tpl.response_html or tpl.response, ctx), now=True)
    return {"sent_to": to}


# ─────────────────────────────────────────────────────────────────────────────
# Parcel dispatched → patient
# ─────────────────────────────────────────────────────────────────────────────

def _tracking_link(s, partner, awb):
    url = {"DTDC": s.get("dtdc_tracking_url"), "ShipRocket": s.get("shiprocket_tracking_url"),
           "Porter": s.get("porter_tracking_url")}.get(partner) or s.get("other_tracking_url") or ""
    return url.replace("{awb}", awb or "") if url else ""


def dispatch_context(entry):
    s = _settings()
    partner = entry.courier_partner_other if entry.courier_partner == "Other" else entry.courier_partner
    return {
        "patient_name": entry.patient_name,
        "courier": partner or "Courier",
        "awb": entry.awb_number or "",
        "tracking_link": _tracking_link(s, entry.courier_partner, entry.awb_number),
        "support_phone": s.get("support_phone") or "",
        "brand_name": s.get("brand_name") or "TAAL+ Healthcare",
        "city": entry.city or "",
    }


def queue_dispatch_messages(names):
    """Called after parcels are marked Dispatched; sends after the commit."""
    s = _settings()
    if not (cint(s.get("enable_dispatch_email")) or cint(s.get("enable_dispatch_whatsapp"))):
        return
    for name in names:
        frappe.enqueue("taal_inventory.utils.pharmacy_notifications.send_dispatch_messages",
                       queue="short", entry_name=name, enqueue_after_commit=True)


def send_dispatch_messages(entry_name):
    entry = frappe.get_doc(ENTRY, entry_name)
    if cint(entry.is_imported) or not cint(entry.notify_patient) or entry.courier_status != "Dispatched":
        return
    s = _settings()
    ctx = dispatch_context(entry)
    sent = []
    if cint(s.get("enable_dispatch_email")):
        email = _patient_email(entry)
        if email and frappe.db.exists("Email Template", TPL_DISPATCH):
            tpl = frappe.get_doc("Email Template", TPL_DISPATCH)
            frappe.sendmail(recipients=[email], subject=frappe.render_template(tpl.subject, ctx),
                            message=frappe.render_template(tpl.response_html or tpl.response, ctx),
                            reference_doctype=ENTRY, reference_name=entry.name)
            sent.append("email")
    if cint(s.get("enable_dispatch_whatsapp")) and entry.mobile_no:
        ok, info = _send_whatsapp(s, entry.mobile_no, ctx)
        sent.append("WhatsApp" if ok else "WhatsApp failed: " + info)
    if sent:
        entry.add_comment("Info", "Dispatch message: " + ", ".join(sent))


def _patient_email(entry):
    if not entry.customer:
        return None
    email = frappe.db.get_value("Customer", entry.customer, "email_id")
    return email if email and "@" in email else None


def _whatsapp_credentials():
    if not frappe.db.exists("DocType", "Pharmacy Settings"):
        return None, None
    ps = frappe.get_single("Pharmacy Settings")
    token = None
    try:
        token = ps.get_password("meta_whatsapp_token", raise_exception=False)
    except Exception:
        token = None
    token = token or ps.get("meta_whatsapp_token")
    return token, ps.get("meta_phone_number_id")


def _send_whatsapp(s, mobile, ctx):
    import requests

    token, phone_id = _whatsapp_credentials()
    if not token or not phone_id:
        return False, "WhatsApp is not set up in Pharmacy Settings"
    to = "".join(ch for ch in str(mobile) if ch.isdigit())[-10:]
    if len(to) != 10:
        return False, "no valid mobile"
    values = [ctx["patient_name"], ctx["courier"], ctx["awb"] or "-",
              ctx["tracking_link"] or "-", ctx["support_phone"] or "-"]
    payload = {
        "messaging_product": "whatsapp",
        "to": "91" + to,
        "type": "template",
        "template": {
            "name": s.get("whatsapp_template_name") or "parcel_dispatched",
            "language": {"code": s.get("whatsapp_template_language") or "en"},
            "components": [{"type": "body", "parameters": [
                {"type": "text", "text": " ".join(str(v).split()) or "-"} for v in values]}],
        },
    }
    try:
        r = requests.post("https://graph.facebook.com/v22.0/{0}/messages".format(phone_id),
                          json=payload, headers={"Authorization": "Bearer " + token}, timeout=15)
        if r.ok:
            return True, ""
        frappe.log_error(r.text[:2000], "Pharmacy dispatch WhatsApp failed")
        return False, "Meta returned {0}".format(r.status_code)
    except Exception as e:
        frappe.log_error(frappe.get_traceback(), "Pharmacy dispatch WhatsApp failed")
        return False, str(e)[:120]
