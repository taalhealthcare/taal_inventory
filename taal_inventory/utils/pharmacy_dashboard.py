"""
Pharmacy Desk dashboard — backend for the page /app/pharmacy-desk.

One call returns everything the page draws:
  today      – today's counts and the end-of-day to-do (labels, dispatch)
  kpis       – the chosen period (with the previous period for comparison)
  trend      – daily (≤ 62 days) or monthly sales, walk-in vs courier
  payment    – amount by payment mode
  top_*      – medicines, doctors, sources, states
  patients   – new vs returning (by mobile, else name)
  pending    – parcels not yet dispatched; balances still to collect
"""

import frappe
from frappe.utils import add_days, date_diff, flt, getdate, nowdate

ENTRY = "Pharmacy Entry"


def _where(company, include_imported, alias="e"):
    c = ["{0}.entry_date BETWEEN %(from_date)s AND %(to_date)s".format(alias)]
    if company:
        c.append("{0}.company = %(company)s".format(alias))
    if not int(include_imported or 0):
        c.append("IFNULL({0}.is_imported, 0) = 0".format(alias))
    return " AND ".join(c)


def _kpis(v, where):
    r = frappe.db.sql(
        """
        SELECT COUNT(*) AS entries,
               SUM(e.delivery_type = 'Walk-In') AS walkins,
               SUM(e.delivery_type = 'Courier') AS couriers,
               IFNULL(SUM(e.grand_total), 0) AS sales,
               IFNULL(SUM(e.medicines_total), 0) AS medicines,
               IFNULL(SUM(IF(e.free_shipping = 1, 0, e.shipping_charge)), 0) AS shipping,
               IFNULL(SUM(e.balance_amount), 0) AS balance,
               SUM(e.collected_by = 'Proxy' AND e.delivery_type = 'Walk-In') AS proxy,
               COUNT(DISTINCT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name)) AS patients,
               IFNULL(SUM(e.medicine_count), 0) AS medicine_lines
        FROM `tabPharmacy Entry` e WHERE {w}
        """.format(w=where), v, as_dict=True)[0]
    entries = int(r.entries or 0)
    r["avg_bill"] = flt(r.sales) / entries if entries else 0
    return r


@frappe.whitelist()
def get_dashboard(from_date=None, to_date=None, company=None, include_imported=0):
    if not frappe.has_permission(ENTRY, "read"):
        frappe.throw("Not permitted", frappe.PermissionError)

    to_date = getdate(to_date or nowdate())
    from_date = getdate(from_date or add_days(to_date, -29))
    days = date_diff(to_date, from_date) + 1
    v = {"from_date": from_date, "to_date": to_date, "company": company}
    where = _where(company, include_imported)

    # Previous period of the same length, for comparison.
    pv = dict(v, from_date=add_days(from_date, -days), to_date=add_days(from_date, -1))

    out = {
        "from_date": str(from_date), "to_date": str(to_date), "days": days,
        "kpis": _kpis(v, where), "previous": _kpis(pv, where),
    }

    # Today, always unfiltered by the period.
    tv = {"from_date": nowdate(), "to_date": nowdate(), "company": company}
    tw = _where(company, 0)
    out["today"] = _kpis(tv, tw)
    out["today"].update(frappe.db.sql(
        """
        SELECT SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Booked') AS to_print,
               SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Label Printed') AS to_dispatch,
               SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Dispatched') AS dispatched,
               SUM(e.sales_invoice IS NULL AND e.payment_mode != 'Stock Return') AS no_invoice
        FROM `tabPharmacy Entry` e WHERE {w}
        """.format(w=tw), tv, as_dict=True)[0])

    monthly = days > 62
    bucket = "DATE_FORMAT(e.entry_date, '%%Y-%%m')" if monthly else "e.entry_date"
    out["trend_unit"] = "month" if monthly else "day"
    out["trend"] = frappe.db.sql(
        """
        SELECT {b} AS label,
               SUM(IF(e.delivery_type = 'Walk-In', e.grand_total, 0)) AS walkin,
               SUM(IF(e.delivery_type = 'Courier', e.grand_total, 0)) AS courier,
               COUNT(*) AS entries
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY label ORDER BY label
        """.format(b=bucket, w=where), v, as_dict=True)
    for r in out["trend"]:
        r["label"] = str(r["label"])

    out["payment"] = frappe.db.sql(
        """
        SELECT e.payment_mode AS label, COUNT(*) AS entries, SUM(e.grand_total) AS amount
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY e.payment_mode ORDER BY amount DESC
        """.format(w=where), v, as_dict=True)

    out["top_medicines"] = frappe.db.sql(
        """
        SELECT IFNULL(i.medicine_name, i.medicine) AS label, SUM(i.qty) AS qty,
               SUM(i.amount) AS amount, COUNT(DISTINCT e.name) AS entries
        FROM `tabPharmacy Entry` e
        JOIN `tabPharmacy Entry Item` i ON i.parent = e.name AND i.parenttype = 'Pharmacy Entry'
        WHERE {w}
        GROUP BY label ORDER BY amount DESC LIMIT 10
        """.format(w=where), v, as_dict=True)

    for key, field in (("top_doctors", "referring_doctor"), ("top_sources", "patient_source")):
        out[key] = frappe.db.sql(
            """
            SELECT e.{f} AS label, COUNT(*) AS entries, SUM(e.grand_total) AS amount
            FROM `tabPharmacy Entry` e WHERE {w} AND IFNULL(e.{f}, '') != ''
            GROUP BY e.{f} ORDER BY entries DESC LIMIT 8
            """.format(f=field, w=where), v, as_dict=True)

    out["top_states"] = frappe.db.sql(
        """
        SELECT e.state AS label, COUNT(*) AS entries, SUM(e.grand_total) AS amount
        FROM `tabPharmacy Entry` e
        WHERE {w} AND e.delivery_type = 'Courier' AND IFNULL(e.state, '') != ''
        GROUP BY e.state ORDER BY entries DESC LIMIT 8
        """.format(w=where), v, as_dict=True)

    # New vs returning: a patient is "new" if their first entry ever
    # (history included) falls inside the period.
    pr = frappe.db.sql(
        """
        SELECT SUM(first_seen >= %(from_date)s) AS new_patients,
               SUM(first_seen < %(from_date)s) AS returning_patients
        FROM (
            SELECT f.first_seen
            FROM (SELECT IFNULL(NULLIF(a.mobile_no, ''), a.patient_name) AS pkey,
                         MIN(a.entry_date) AS first_seen
                  FROM `tabPharmacy Entry` a GROUP BY pkey) f
            JOIN (SELECT DISTINCT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name) AS pkey
                  FROM `tabPharmacy Entry` e WHERE {w}) p ON p.pkey = f.pkey
        ) t
        """.format(w=where), v, as_dict=True)[0]
    out["patients"] = {"new": int(pr.new_patients or 0), "returning": int(pr.returning_patients or 0)}

    out["pending_parcels"] = frappe.db.sql(
        """
        SELECT e.name, e.entry_date, e.patient_name, e.city, e.courier_status, e.courier_partner,
               DATEDIFF(CURDATE(), e.entry_date) AS age
        FROM `tabPharmacy Entry` e
        WHERE e.delivery_type = 'Courier' AND e.courier_status IN ('Booked', 'Label Printed')
          AND IFNULL(e.is_imported, 0) = 0 {c}
        ORDER BY e.entry_date ASC LIMIT 15
        """.format(c="AND e.company = %(company)s" if company else ""), v, as_dict=True)

    out["balances"] = frappe.db.sql(
        """
        SELECT e.name, e.entry_date, e.patient_name, e.mobile_no, e.payment_mode, e.balance_amount
        FROM `tabPharmacy Entry` e
        WHERE e.balance_amount > 0 AND IFNULL(e.is_imported, 0) = 0
          AND e.payment_mode IN ('Credit', 'Part Payment') {c}
        ORDER BY e.entry_date ASC LIMIT 15
        """.format(c="AND e.company = %(company)s" if company else ""), v, as_dict=True)
    out["balance_total"] = flt(frappe.db.sql(
        """
        SELECT SUM(e.balance_amount) FROM `tabPharmacy Entry` e
        WHERE e.balance_amount > 0 AND IFNULL(e.is_imported, 0) = 0
          AND e.payment_mode IN ('Credit', 'Part Payment') {c}
        """.format(c="AND e.company = %(company)s" if company else ""), v)[0][0])
    return out
