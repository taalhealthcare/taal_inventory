"""
Pharmacy Desk dashboard — backend for /app/pharmacy-desk  (v2)
==============================================================

One call returns everything the page draws, in the same shape of thinking
as the Orders Dashboard (utils/woocommerce_dashboard.py):

  kpis / previous   the chosen period and the period of equal length before it
  today             today's figures and the end-of-day to-do (labels, dispatch)
  trend             per day (≤ 62 days) or per month, with a full breakdown
                    for the chart tooltips
  payment           count and amount by payment mode
  delivery_mix      Walk-In (self) / Walk-In (proxy) / Courier
  top_medicines, top_doctors, top_sources, top_states, top_patients
  patients          unique, new, returning, repeat rate, entries per patient
  pipeline          courier Booked → Label Printed → Dispatched (period)
  feed              the 8 newest entries
  balances          credit / part-payment balances still open

mode: "all" | "walkin" | "courier"  (the toggle at the top of the page)
from_date / to_date empty → All Time.

SQL aliases avoid MariaDB reserved words (LINES, RETURNING, …).
"""

import frappe
from frappe.utils import add_days, date_diff, flt, getdate, nowdate

ENTRY = "Pharmacy Entry"
ALL_TIME_START = "2000-01-01"


def _where(company, include_imported, mode, alias="e"):
    c = ["{0}.entry_date BETWEEN %(from_date)s AND %(to_date)s".format(alias)]
    if company:
        c.append("{0}.company = %(company)s".format(alias))
    if not int(include_imported or 0):
        c.append("IFNULL({0}.is_imported, 0) = 0".format(alias))
    if mode == "walkin":
        c.append("{0}.delivery_type = 'Walk-In'".format(alias))
    elif mode == "courier":
        c.append("{0}.delivery_type = 'Courier'".format(alias))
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
               IFNULL(SUM(e.amount_paid), 0) AS collected,
               IFNULL(SUM(e.balance_amount), 0) AS balance,
               SUM(e.collected_by = 'Proxy' AND e.delivery_type = 'Walk-In') AS proxy,
               COUNT(DISTINCT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name)) AS patients,
               IFNULL(SUM(e.medicine_count), 0) AS medicine_lines
        FROM `tabPharmacy Entry` e WHERE {w}
        """.format(w=where), v, as_dict=True)[0]
    for k in ("entries", "walkins", "couriers", "proxy", "patients"):
        r[k] = int(r.get(k) or 0)
    for k in ("sales", "medicines", "shipping", "collected", "balance", "medicine_lines"):
        r[k] = flt(r.get(k))
    r["avg_bill"] = flt(r["sales"] / r["entries"], 2) if r["entries"] else 0
    return r


def _trend(cur, prev):
    cur, prev = flt(cur), flt(prev)
    if not prev:
        return {"dir": "flat", "pct": 0}
    pct = round((cur - prev) / prev * 100)
    return {"dir": "up" if pct > 0 else ("down" if pct < 0 else "flat"), "pct": abs(pct)}


@frappe.whitelist()
def get_dashboard(from_date=None, to_date=None, company=None, include_imported=1, mode="all"):
    if not frappe.has_permission(ENTRY, "read"):
        frappe.throw("Not permitted", frappe.PermissionError)

    mode = mode if mode in ("all", "walkin", "courier") else "all"
    all_time = not from_date and not to_date
    to_date = getdate(to_date or nowdate())
    from_date = getdate(from_date or ALL_TIME_START)
    if all_time:
        first = frappe.db.sql("SELECT MIN(entry_date) FROM `tabPharmacy Entry`")[0][0]
        if first:
            from_date = getdate(first)
    if from_date > to_date:
        frappe.throw("From Date is after To Date.")
    days = date_diff(to_date, from_date) + 1

    v = {"from_date": from_date, "to_date": to_date, "company": company or ""}
    where = _where(company, include_imported, mode)

    out = {"from_date": str(from_date), "to_date": str(to_date), "days": days,
           "all_time": all_time, "mode": mode}
    out["kpis"] = _kpis(v, where)

    if all_time:
        out["previous"] = None
        out["trends"] = {}
    else:
        pv = dict(v, from_date=add_days(from_date, -days), to_date=add_days(from_date, -1))
        prev = _kpis(pv, where)
        out["previous"] = prev
        k = out["kpis"]
        out["trends"] = {f: _trend(k[f], prev[f]) for f in
                         ("sales", "entries", "patients", "avg_bill", "balance", "couriers",
                          "walkins")}

    # ── Today (never filtered by the period) ─────────────────────────────────
    tv = {"from_date": getdate(nowdate()), "to_date": getdate(nowdate()), "company": company or ""}
    tw = _where(company, 0, mode)
    out["today"] = _kpis(tv, tw)
    extra = frappe.db.sql(
        """
        SELECT IFNULL(SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Booked'), 0) AS to_print,
               IFNULL(SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Label Printed'), 0) AS to_dispatch,
               IFNULL(SUM(e.delivery_type = 'Courier' AND e.courier_status = 'Dispatched'), 0) AS dispatched,
               IFNULL(SUM(IFNULL(e.sales_invoice, '') = '' AND e.payment_mode != 'Stock Return'), 0) AS no_invoice
        FROM `tabPharmacy Entry` e WHERE {w}
        """.format(w=tw), tv, as_dict=True)[0]
    for f in ("to_print", "to_dispatch", "dispatched", "no_invoice"):
        out["today"][f] = int(extra[f] or 0)

    # ── Trend with a full breakdown per bucket ───────────────────────────────
    monthly = days > 62
    bucket = "DATE_FORMAT(e.entry_date, '%%Y-%%m')" if monthly else "e.entry_date"
    out["trend_unit"] = "month" if monthly else "day"
    trend = frappe.db.sql(
        """
        SELECT {b} AS bucket,
               COUNT(*) AS entries,
               SUM(e.delivery_type = 'Walk-In') AS walkins,
               SUM(e.delivery_type = 'Courier') AS couriers,
               IFNULL(SUM(e.grand_total), 0) AS sales,
               IFNULL(SUM(IF(e.delivery_type = 'Walk-In', e.grand_total, 0)), 0) AS walkin_sales,
               IFNULL(SUM(IF(e.delivery_type = 'Courier', e.grand_total, 0)), 0) AS courier_sales,
               IFNULL(SUM(IF(e.free_shipping = 1, 0, e.shipping_charge)), 0) AS shipping,
               IFNULL(SUM(e.amount_paid), 0) AS collected,
               IFNULL(SUM(e.balance_amount), 0) AS balance,
               COUNT(DISTINCT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name)) AS patients,
               SUM(e.collected_by = 'Proxy' AND e.delivery_type = 'Walk-In') AS proxy
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY bucket ORDER BY bucket
        """.format(b=bucket, w=where), v, as_dict=True)
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    for r in trend:
        key = str(r["bucket"])
        if monthly:
            y, m = key.split("-")
            r["label"] = "{0} {1}".format(months[int(m) - 1], y)
        else:
            d = getdate(key)
            r["label"] = "{0} {1}".format(d.day, months[d.month - 1])
        r["bucket"] = key
        for f in ("entries", "walkins", "couriers", "patients", "proxy"):
            r[f] = int(r[f] or 0)
        for f in ("sales", "walkin_sales", "courier_sales", "shipping", "collected", "balance"):
            r[f] = flt(r[f])
    out["trend"] = trend

    # ── Distributions ────────────────────────────────────────────────────────
    out["payment"] = frappe.db.sql(
        """
        SELECT e.payment_mode AS label, COUNT(*) AS cnt, IFNULL(SUM(e.grand_total), 0) AS amount
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY e.payment_mode ORDER BY amount DESC
        """.format(w=where), v, as_dict=True)

    out["delivery_mix"] = frappe.db.sql(
        """
        SELECT CASE WHEN e.delivery_type = 'Courier' THEN 'Courier'
                    WHEN e.collected_by = 'Proxy' THEN 'Walk-In · Proxy'
                    ELSE 'Walk-In · Self' END AS label,
               COUNT(*) AS cnt, IFNULL(SUM(e.grand_total), 0) AS amount
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY label ORDER BY cnt DESC
        """.format(w=where), v, as_dict=True)

    out["top_medicines"] = frappe.db.sql(
        """
        SELECT IFNULL(NULLIF(i.medicine_name, ''), i.medicine) AS name,
               SUM(i.qty) AS qty, IFNULL(SUM(i.amount), 0) AS rev,
               COUNT(DISTINCT e.name) AS cnt
        FROM `tabPharmacy Entry` e
        JOIN `tabPharmacy Entry Item` i ON i.parent = e.name AND i.parenttype = 'Pharmacy Entry'
        WHERE {w}
        GROUP BY name ORDER BY rev DESC LIMIT 8
        """.format(w=where), v, as_dict=True)

    out["top_patients"] = frappe.db.sql(
        """
        SELECT MAX(e.patient_name) AS name, COUNT(*) AS cnt, IFNULL(SUM(e.grand_total), 0) AS rev
        FROM `tabPharmacy Entry` e WHERE {w}
        GROUP BY IFNULL(NULLIF(e.mobile_no, ''), e.patient_name)
        ORDER BY rev DESC LIMIT 8
        """.format(w=where), v, as_dict=True)

    for key, field in (("top_doctors", "referring_doctor"), ("top_sources", "patient_source")):
        out[key] = frappe.db.sql(
            """
            SELECT e.{f} AS name, COUNT(*) AS cnt, IFNULL(SUM(e.grand_total), 0) AS rev
            FROM `tabPharmacy Entry` e WHERE {w} AND IFNULL(e.{f}, '') != ''
            GROUP BY e.{f} ORDER BY cnt DESC LIMIT 8
            """.format(f=field, w=where), v, as_dict=True)

    out["top_states"] = frappe.db.sql(
        """
        SELECT e.state AS name, COUNT(*) AS cnt, IFNULL(SUM(e.grand_total), 0) AS rev
        FROM `tabPharmacy Entry` e
        WHERE {w} AND e.delivery_type = 'Courier' AND IFNULL(e.state, '') != ''
        GROUP BY e.state ORDER BY cnt DESC LIMIT 8
        """.format(w=where), v, as_dict=True)

    # ── Patients: new = first entry ever (history included) in the period ────
    pr = frappe.db.sql(
        """
        SELECT COUNT(*) AS unique_patients,
               IFNULL(SUM(f.first_seen >= %(from_date)s), 0) AS new_patients,
               IFNULL(SUM(f.first_seen < %(from_date)s), 0) AS returning_patients,
               IFNULL(SUM(p.visits > 1), 0) AS repeat_patients
        FROM (SELECT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name) AS pkey, COUNT(*) AS visits
              FROM `tabPharmacy Entry` e WHERE {w} GROUP BY pkey) p
        JOIN (SELECT IFNULL(NULLIF(a.mobile_no, ''), a.patient_name) AS pkey,
                     MIN(a.entry_date) AS first_seen
              FROM `tabPharmacy Entry` a GROUP BY pkey) f ON f.pkey = p.pkey
        """.format(w=where), v, as_dict=True)[0]
    unique_p = int(pr["unique_patients"] or 0)
    repeat_p = int(pr["repeat_patients"] or 0)
    out["patients"] = {
        "unique": unique_p,
        "new": int(pr["new_patients"] or 0),
        "returning": int(pr["returning_patients"] or 0),
        "repeat": repeat_p,
        "repeat_rate": round(repeat_p / unique_p * 100) if unique_p else 0,
        "per_patient": round(out["kpis"]["entries"] / unique_p, 1) if unique_p else 0,
    }

    # ── Courier pipeline in the period ───────────────────────────────────────
    pl = frappe.db.sql(
        """
        SELECT IFNULL(SUM(e.courier_status = 'Booked'), 0) AS booked,
               IFNULL(SUM(e.courier_status = 'Label Printed'), 0) AS label_printed,
               IFNULL(SUM(e.courier_status = 'Dispatched'), 0) AS dispatched,
               COUNT(*) AS total
        FROM `tabPharmacy Entry` e WHERE {w} AND e.delivery_type = 'Courier'
        """.format(w=where), v, as_dict=True)[0]
    total = int(pl["total"] or 0)
    booked, printed, sent = int(pl["booked"] or 0), int(pl["label_printed"] or 0), int(pl["dispatched"] or 0)
    out["pipeline"] = {
        "booked": booked, "label_printed": printed, "dispatched": sent, "total": total,
        "dispatch_rate": round(sent / total * 100) if total else 0,
        "labelled_rate": round((sent + printed) / total * 100) if total else 0,
    }

    # ── Recent entries, parcels waiting and balances ─────────────────────────
    out["feed"] = frappe.db.sql(
        """
        SELECT e.name, e.entry_date, e.patient_name, e.grand_total, e.delivery_type,
               e.courier_status, e.payment_mode, e.is_imported
        FROM `tabPharmacy Entry` e WHERE {w}
        ORDER BY e.entry_date DESC, e.creation DESC LIMIT 8
        """.format(w=where), v, as_dict=True)

    cond_company = "AND e.company = %(company)s" if company else ""
    out["pending_parcels"] = frappe.db.sql(
        """
        SELECT e.name, e.entry_date, e.patient_name, e.city, e.courier_status,
               DATEDIFF(CURDATE(), e.entry_date) AS age_days
        FROM `tabPharmacy Entry` e
        WHERE e.delivery_type = 'Courier' AND e.courier_status IN ('Booked', 'Label Printed')
          AND IFNULL(e.is_imported, 0) = 0 {c}
        ORDER BY e.entry_date ASC LIMIT 10
        """.format(c=cond_company), v, as_dict=True)

    out["balances"] = frappe.db.sql(
        """
        SELECT e.name, e.entry_date, e.patient_name, e.payment_mode, e.balance_amount
        FROM `tabPharmacy Entry` e
        WHERE e.balance_amount > 0 AND IFNULL(e.is_imported, 0) = 0
          AND e.payment_mode IN ('Credit', 'Part Payment') {c}
        ORDER BY e.entry_date ASC LIMIT 10
        """.format(c=cond_company), v, as_dict=True)
    out["balance_total"] = flt(frappe.db.sql(
        """
        SELECT SUM(e.balance_amount) FROM `tabPharmacy Entry` e
        WHERE e.balance_amount > 0 AND IFNULL(e.is_imported, 0) = 0
          AND e.payment_mode IN ('Credit', 'Part Payment') {c}
        """.format(c=cond_company), v)[0][0])
    return out
