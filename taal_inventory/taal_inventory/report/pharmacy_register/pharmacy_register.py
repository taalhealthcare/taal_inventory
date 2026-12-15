# Copyright (c) 2026, TAAL+ Healthcare
"""
Pharmacy Register — every walk-in and courier entry, with totals.

View "Entries": one row per visit / parcel.
View "Medicines": one row per medicine line.
"""

import frappe
from frappe import _
from frappe.utils import flt, getdate


def execute(filters=None):
    f = frappe._dict(filters or {})
    if not f.from_date or not f.to_date:
        frappe.throw(_("Please choose From Date and To Date."))
    if getdate(f.from_date) > getdate(f.to_date):
        frappe.throw(_("From Date is after To Date."))

    conditions, values = _conditions(f)
    if f.view == "Medicines":
        columns, rows = _medicine_view(conditions, values)
    else:
        columns, rows = _entry_view(conditions, values)

    summary = _summary(conditions, values)
    chart = _chart(conditions, values)
    return columns, rows, None, chart, summary


def _conditions(f):
    c = ["e.entry_date BETWEEN %(from_date)s AND %(to_date)s"]
    v = {"from_date": f.from_date, "to_date": f.to_date}
    for field in ("company", "delivery_type", "courier_status", "payment_mode",
                  "referring_doctor", "patient_source", "courier_partner"):
        if f.get(field):
            c.append("e.{0} = %({0})s".format(field))
            v[field] = f.get(field)
    if f.patient:
        c.append("(e.patient_name LIKE %(patient)s OR e.mobile_no = %(mobile)s)")
        v["patient"] = "%" + f.patient.strip() + "%"
        v["mobile"] = "".join(ch for ch in f.patient if ch.isdigit())[-10:]
    if not int(f.include_imported or 0):
        c.append("IFNULL(e.is_imported, 0) = 0")
    if int(f.balance_only or 0):
        c.append("e.balance_amount > 0")
    return " AND ".join(c), v


def _entry_view(cond, values):
    columns = [
        {"label": _("Date"), "fieldname": "entry_date", "fieldtype": "Date", "width": 95},
        {"label": _("Entry"), "fieldname": "name", "fieldtype": "Link", "options": "Pharmacy Entry", "width": 125},
        {"label": _("Patient"), "fieldname": "patient_name", "fieldtype": "Data", "width": 170},
        {"label": _("Mobile"), "fieldname": "mobile_no", "fieldtype": "Data", "width": 105},
        {"label": _("Delivery"), "fieldname": "delivery_type", "fieldtype": "Data", "width": 80},
        {"label": _("Collected By"), "fieldname": "collected_by", "fieldtype": "Data", "width": 85},
        {"label": _("Medicines"), "fieldname": "medicines", "fieldtype": "Data", "width": 230},
        {"label": _("No. of Medicines"), "fieldname": "medicine_count", "fieldtype": "Int", "width": 80},
        {"label": _("Medicines Total"), "fieldname": "medicines_total", "fieldtype": "Currency", "width": 110},
        {"label": _("Shipping"), "fieldname": "shipping_charge", "fieldtype": "Currency", "width": 85},
        {"label": _("Total"), "fieldname": "grand_total", "fieldtype": "Currency", "width": 105},
        {"label": _("Payment Mode"), "fieldname": "payment_mode", "fieldtype": "Data", "width": 95},
        {"label": _("Received In"), "fieldname": "received_in", "fieldtype": "Data", "width": 105},
        {"label": _("Paid"), "fieldname": "amount_paid", "fieldtype": "Currency", "width": 100},
        {"label": _("Balance"), "fieldname": "balance_amount", "fieldtype": "Currency", "width": 100},
        {"label": _("Referring Doctor"), "fieldname": "referring_doctor", "fieldtype": "Link", "options": "Referring Doctor", "width": 140},
        {"label": _("Source"), "fieldname": "patient_source", "fieldtype": "Link", "options": "Patient Source", "width": 120},
        {"label": _("City"), "fieldname": "city", "fieldtype": "Data", "width": 100},
        {"label": _("State"), "fieldname": "state", "fieldtype": "Data", "width": 110},
        {"label": _("Courier"), "fieldname": "courier_partner", "fieldtype": "Data", "width": 85},
        {"label": _("AWB / Docket"), "fieldname": "awb_number", "fieldtype": "Data", "width": 120},
        {"label": _("Courier Status"), "fieldname": "courier_status", "fieldtype": "Data", "width": 105},
        {"label": _("Sales Invoice"), "fieldname": "sales_invoice", "fieldtype": "Link", "options": "Sales Invoice", "width": 120},
        {"label": _("Company"), "fieldname": "company", "fieldtype": "Link", "options": "Company", "width": 150},
        {"label": _("Imported"), "fieldname": "is_imported", "fieldtype": "Check", "width": 70},
    ]
    rows = frappe.db.sql(
        """
        SELECT e.entry_date, e.name, e.patient_name, e.mobile_no, e.delivery_type,
               IF(e.delivery_type = 'Walk-In', e.collected_by, '') AS collected_by,
               (SELECT GROUP_CONCAT(CONCAT(IFNULL(i.medicine_name, ''), ' × ',
                                           TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM i.qty)))
                                    ORDER BY i.idx SEPARATOR ', ')
                  FROM `tabPharmacy Entry Item` i
                 WHERE i.parent = e.name AND i.parenttype = 'Pharmacy Entry') AS medicines,
               e.medicine_count, e.medicines_total,
               IF(e.free_shipping = 1, 0, IFNULL(e.shipping_charge, 0)) AS shipping_charge,
               e.grand_total, e.payment_mode, e.received_in, e.amount_paid, e.balance_amount,
               e.referring_doctor, e.patient_source, e.city, e.state,
               IF(e.courier_partner = 'Other', IFNULL(e.courier_partner_other, 'Other'), e.courier_partner) AS courier_partner,
               e.awb_number, e.courier_status, e.sales_invoice, e.company, e.is_imported
        FROM `tabPharmacy Entry` e
        WHERE {cond}
        ORDER BY e.entry_date DESC, e.creation DESC
        """.format(cond=cond), values, as_dict=True)
    return columns, rows


def _medicine_view(cond, values):
    columns = [
        {"label": _("Date"), "fieldname": "entry_date", "fieldtype": "Date", "width": 95},
        {"label": _("Entry"), "fieldname": "name", "fieldtype": "Link", "options": "Pharmacy Entry", "width": 125},
        {"label": _("Patient"), "fieldname": "patient_name", "fieldtype": "Data", "width": 170},
        {"label": _("Mobile"), "fieldname": "mobile_no", "fieldtype": "Data", "width": 105},
        {"label": _("Delivery"), "fieldname": "delivery_type", "fieldtype": "Data", "width": 80},
        {"label": _("Medicine"), "fieldname": "medicine", "fieldtype": "Link", "options": "Pharmacy Item", "width": 150},
        {"label": _("Medicine Name"), "fieldname": "medicine_name", "fieldtype": "Data", "width": 170},
        {"label": _("Detail"), "fieldname": "medicine_detail", "fieldtype": "Data", "width": 130},
        {"label": _("Qty"), "fieldname": "qty", "fieldtype": "Float", "width": 60},
        {"label": _("Unit"), "fieldname": "uom", "fieldtype": "Data", "width": 70},
        {"label": _("Days Left"), "fieldname": "days_left", "fieldtype": "Int", "width": 75},
        {"label": _("Rate"), "fieldname": "rate", "fieldtype": "Currency", "width": 95},
        {"label": _("Amount"), "fieldname": "amount", "fieldtype": "Currency", "width": 105},
        {"label": _("Payment Mode"), "fieldname": "payment_mode", "fieldtype": "Data", "width": 95},
        {"label": _("Referring Doctor"), "fieldname": "referring_doctor", "fieldtype": "Data", "width": 140},
        {"label": _("Company"), "fieldname": "company", "fieldtype": "Link", "options": "Company", "width": 150},
    ]
    rows = frappe.db.sql(
        """
        SELECT e.entry_date, e.name, e.patient_name, e.mobile_no, e.delivery_type,
               i.medicine, i.medicine_name, i.medicine_detail, i.qty, i.uom, i.days_left,
               i.rate, i.amount, e.payment_mode, e.referring_doctor, e.company
        FROM `tabPharmacy Entry` e
        JOIN `tabPharmacy Entry Item` i ON i.parent = e.name AND i.parenttype = 'Pharmacy Entry'
        WHERE {cond}
        ORDER BY e.entry_date DESC, e.creation DESC, i.idx ASC
        """.format(cond=cond), values, as_dict=True)
    return columns, rows


def _summary(cond, values):
    s = frappe.db.sql(
        """
        SELECT COUNT(*) AS entries,
               SUM(e.delivery_type = 'Walk-In') AS walkins,
               SUM(e.delivery_type = 'Courier') AS couriers,
               SUM(e.grand_total) AS total,
               SUM(e.balance_amount) AS balance,
               COUNT(DISTINCT IFNULL(NULLIF(e.mobile_no, ''), e.patient_name)) AS patients
        FROM `tabPharmacy Entry` e WHERE {cond}
        """.format(cond=cond), values, as_dict=True)[0]
    return [
        {"label": _("Entries"), "value": int(s.entries or 0), "datatype": "Int", "indicator": "Blue"},
        {"label": _("Walk-Ins"), "value": int(s.walkins or 0), "datatype": "Int", "indicator": "Green"},
        {"label": _("Couriers"), "value": int(s.couriers or 0), "datatype": "Int", "indicator": "Orange"},
        {"label": _("Patients"), "value": int(s.patients or 0), "datatype": "Int", "indicator": "Blue"},
        {"label": _("Total Sales"), "value": flt(s.total), "datatype": "Currency", "currency": "INR", "indicator": "Green"},
        {"label": _("Balance to Collect"), "value": flt(s.balance), "datatype": "Currency", "currency": "INR",
         "indicator": "Red" if flt(s.balance) else "Green"},
    ]


def _chart(cond, values):
    rows = frappe.db.sql(
        """
        SELECT {bucket} AS b,
               SUM(IF(e.delivery_type = 'Walk-In', e.grand_total, 0)) AS walkin,
               SUM(IF(e.delivery_type = 'Courier', e.grand_total, 0)) AS courier
        FROM `tabPharmacy Entry` e WHERE {cond}
        GROUP BY b ORDER BY b
        """.format(
            cond=cond,
            bucket=("DATE_FORMAT(e.entry_date, '%%Y-%%m')"
                    if (getdate(values["to_date"]) - getdate(values["from_date"])).days > 62
                    else "e.entry_date")),
        values, as_dict=True)
    if not rows:
        return None
    return {
        "data": {
            "labels": [str(r.b) for r in rows],
            "datasets": [
                {"name": _("Walk-In"), "values": [flt(r.walkin) for r in rows]},
                {"name": _("Courier"), "values": [flt(r.courier) for r in rows]},
            ],
        },
        "type": "bar",
        "barOptions": {"stacked": 1},
        "colors": ["#2E7D32", "#EF6C00"],
        "fieldtype": "Currency",
    }
