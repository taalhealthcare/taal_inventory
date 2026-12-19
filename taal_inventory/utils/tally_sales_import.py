"""
taal_inventory/utils/tally_sales_import.py

Tally Sales Register (Excel) -> ERPNext Sales Invoice importer, v2 (Dec 2026).
Replaces events/tally_import.py for new periods. First used for Sep-Nov 2026.

WHY A NEW IMPORTER
  * Tally does not export columns in a fixed order. Columns are found by
    their HEADER TEXT, never by position.
  * Tally prints Round Off without its sign. Round off is derived as
    Gross Total - (items + GST + courier + courier GST).
  * No guessing: customers, medicines and special vouchers come from a
    mapping workbook that a person has approved.

NO-DUPLICATE GUARANTEES
  1. Every invoice stores its Tally voucher in custom_tally_voucher_ref
     (e.g. "TPC/2026-27/1374"). The column has a UNIQUE index, so the
     database itself refuses a second invoice for the same voucher.
  2. A voucher that already has an invoice (draft, submitted or
     cancelled) is never created again. Reruns are safe.
  3. A voucher is skipped when ERPNext already has an invoice on the same
     date for the same amount with the same customer or the same medicines
     (an invoice keyed in by hand). It is listed in the report; it is only
     imported if the workbook says "Import anyway" for that voucher.
  4. A new Customer is created only when the workbook says "Create", and
     only if no customer with the same normalised name already exists.

CORRECTNESS CHECKS (every invoice, test and import)
  The invoice is really built and saved inside a savepoint, then compared
  with Tally: item total exact, rounded total = Tally Gross Total exactly,
  product GST per head within 0.01, courier base exact, courier GST within
  0.02, place of supply consistent with intra/inter-state. Any failure ->
  the invoice is rolled back and listed; nothing half-saved.

MODES (System Console, Type = Python; each call starts a background job
and writes a report to File List as a private .txt):

  frappe.call("taal_inventory.utils.tally_sales_import.start",
              register="<register file name>", mapping="<mapping file name>",
              mode="test")       # builds every invoice, compares, rolls back ALL
              mode="import")     # creates DRAFT invoices, commits one by one

  frappe.call("taal_inventory.utils.tally_sales_import.start",
              register=..., mapping=..., mode="verify")   # totals vs Tally

  frappe.call("taal_inventory.utils.tally_sales_import.start",
              register=..., mapping=..., mode="stock_check")  # FEFO simulation
  frappe.call("taal_inventory.utils.tally_sales_import.start",
              register=..., mapping=..., mode="submit", stock=1)  # or stock=0

DRAFTS DO NOT MOVE STOCK. Drafts are saved with flags.skip_pharmacy_stock,
so no batch is chosen and nothing is deducted. At submit, stock=1 lets the
normal pharmacy hooks pick FEFO batches, deduct and post COGS (same as the
Apr-Aug imports); stock=0 submits with no stock movement and no COGS.
Stock alerts (WhatsApp/email) are muted for the whole job.

Needs: Server Script SS_11 must honour doc.flags.tally_import (one-line
change, see runbook), and events/sales_invoice.py with skip_pharmacy_stock.
"""

import re
from collections import OrderedDict

import frappe
import openpyxl
from frappe.utils import cint, flt, getdate, now_datetime, today

COMPANY = "Taalplus CHC Private Limited"
COMPANY_TAG = "TPC"
SERIES = "SINV-.YY.-"
REF_FIELD = "custom_tally_voucher_ref"
COMPANY_STATE_CODE = "27"

ACC_SGST = "Output Tax SGST - TPC"
ACC_CGST = "Output Tax CGST - TPC"
ACC_IGST = "Output Tax IGST - TPC"
ACC_COURIER = "Courier Charges Recovery - TPC"
ACC_C_SGST = "Courier SGST Payable - TPC"
ACC_C_CGST = "Courier CGST Payable - TPC"
ACC_C_IGST = "Courier IGST Payable - TPC"

# Header text in the Tally export (lower case, single spaces) -> key.
HEADERS = {
    "date": "date",
    "particulars": "particulars",
    "voucher type": "vtype",
    "voucher no.": "vno",
    "voucher no": "vno",
    "quantity": "qty",
    "rate": "rate",
    "value": "value",
    "gross total": "gross",
    "sales intrastate 5 %": "intra",
    "sales intrastate 5%": "intra",
    "cgst 2.5%": "cgst",
    "sgst 2.5%": "sgst",
    "sales interstate 5 %": "inter",
    "sales interstate 5%": "inter",
    "igst 5%": "igst",
    "courier charges intrastate": "c_intra",
    "courier charges interstate": "c_inter",
    "cgst 9%": "c_cgst",
    "sgst 9%": "c_sgst",
    "igst 18%": "c_igst",
    "round off": "ro",
    "online sale": "online",
}
REQUIRED = ["date", "particulars", "vtype", "vno", "qty", "rate", "value", "gross"]
MONEY = ["gross", "intra", "cgst", "sgst", "inter", "igst", "c_intra", "c_inter",
         "c_cgst", "c_sgst", "c_igst", "ro", "online"]

STATE_CODES = {
    "jammu and kashmir": "01", "himachal pradesh": "02", "punjab": "03",
    "chandigarh": "04", "uttarakhand": "05", "haryana": "06", "delhi": "07",
    "rajasthan": "08", "uttar pradesh": "09", "bihar": "10", "sikkim": "11",
    "arunachal pradesh": "12", "nagaland": "13", "manipur": "14", "mizoram": "15",
    "tripura": "16", "meghalaya": "17", "assam": "18", "west bengal": "19",
    "jharkhand": "20", "odisha": "21", "chhattisgarh": "22", "madhya pradesh": "23",
    "gujarat": "24", "dadra and nagar haveli and daman and diu": "26",
    "maharashtra": "27", "karnataka": "29", "goa": "30", "lakshadweep islands": "31",
    "kerala": "32", "tamil nadu": "33", "puducherry": "34",
    "andaman and nicobar islands": "35", "telangana": "36", "andhra pradesh": "37",
    "ladakh": "38", "other territory": "97",
}
STATE_ALIASES = {"orissa": "odisha", "pondicherry": "puducherry", "new delhi": "delhi",
                 "j&k": "jammu and kashmir", "tamilnadu": "tamil nadu",
                 "lakshadweep": "lakshadweep islands"}


# ---------------------------------------------------------------- helpers

def norm(text):
    return " ".join(str(text or "").lower().replace(".", " ").split())


def money(x):
    try:
        return flt(x, 2)
    except Exception:
        return 0.0


def fy_tag(date):
    d = getdate(date)
    start = d.year if d.month >= 4 else d.year - 1
    return "{}-{}".format(start, str(start + 1)[-2:])


def voucher_ref(inv):
    return "{}/{}/{}".format(COMPANY_TAG, fy_tag(inv["date"]), inv["vno"])


def file_path(name):
    """Full path of a File record given its file name, File ID or file URL."""
    fid = frappe.db.get_value("File", name, "name") or frappe.db.get_value(
        "File", {"file_name": name}, "name", order_by="creation desc"
    ) or frappe.db.get_value("File", {"file_url": name}, "name")
    if not fid:
        frappe.throw("File not found in File List: " + str(name))
    return frappe.get_doc("File", fid).get_full_path()


def pos_from_state(value):
    """'Karnataka' / 'karnataka' / '29-Karnataka' / '29' -> '29-Karnataka'."""
    v = str(value or "").strip()
    if not v:
        return ""
    m = re.match(r"^(\d{2})\s*-\s*(.+)$", v)
    if m:
        return m.group(1) + "-" + m.group(2).strip()
    key = STATE_ALIASES.get(v.lower(), v.lower())
    if key in STATE_CODES:
        return STATE_CODES[key] + "-" + " ".join(w.capitalize() if w != "and" else w
                                                  for w in key.split())
    if v.isdigit() and len(v) == 2:
        for k, c in STATE_CODES.items():
            if c == v:
                return pos_from_state(k)
    return ""


# ---------------------------------------------------------------- parsing

def parse_register(path):
    """Returns (invoices, grand_total_row, notes)."""
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb["Sales Register"] if "Sales Register" in wb.sheetnames else wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))

    col = None
    start = None
    for idx, r in enumerate(rows[:40]):
        labels = [" ".join(str(c or "").lower().split()) for c in r]
        if "particulars" in labels and ("voucher no." in labels or "voucher no" in labels):
            col = {}
            for j, lab in enumerate(labels):
                key = HEADERS.get(lab)
                if key and key not in col:
                    col[key] = j
            start = idx + 1
            break
    if col is None:
        frappe.throw("Header row with 'Particulars' and 'Voucher No.' not found.")
    missing = [k for k in REQUIRED if k not in col]
    if missing:
        frappe.throw("Register is missing columns: " + ", ".join(missing))

    def get(r, key):
        j = col.get(key)
        return r[j] if j is not None and j < len(r) else None

    invoices, grand, notes, cur = [], None, [], None
    for r in rows[start:]:
        part = get(r, "particulars")
        if part is not None and str(part).strip() == "Grand Total":
            grand = {k: money(get(r, k)) for k in MONEY + ["value"]}
            break
        d = get(r, "date")
        if d is not None and hasattr(d, "year"):
            cur = {
                "date": d.strftime("%Y-%m-%d"),
                "customer": " ".join(str(part or "").split()),
                "vtype": str(get(r, "vtype") or "").strip(),
                "vno": str(get(r, "vno") or "").strip(),
                "items": [],
            }
            for k in MONEY:
                cur[k] = money(get(r, k))
            invoices.append(cur)
        elif part is not None and str(part).strip() and cur is not None:
            cur["items"].append({
                "name": " ".join(str(part).split()),
                "qty": flt(get(r, "qty")),
                "rate": flt(get(r, "rate")),
                "value": money(get(r, "value")),
            })
        elif any(v is not None and str(v).strip() for v in r):
            notes.append("Row not understood, ignored: " + repr(r)[:150])

    for inv in invoices:
        derive(inv)
    return invoices, grand, notes


def derive(inv):
    """Classify the invoice and derive round off; adds inv['problems']."""
    p = []
    inv["net"] = money(sum(it["value"] for it in inv["items"]))
    inv["courier_base"] = money(inv["c_intra"] + inv["c_inter"])
    inv["courier_gst"] = money(inv["c_cgst"] + inv["c_sgst"] + inv["c_igst"])
    inv["prod_gst"] = money(inv["cgst"] + inv["sgst"] + inv["igst"])
    inv["round_off"] = money(inv["gross"] - inv["net"] - inv["prod_gst"]
                             - inv["courier_base"] - inv["courier_gst"])

    if "credit" in inv["vtype"].lower() or "debit" in inv["vtype"].lower():
        p.append("Voucher type '" + inv["vtype"] + "' is not supported by this importer")
    if not inv["vno"]:
        p.append("No voucher number")
    if not inv["items"]:
        p.append("No item lines")
    for it in inv["items"]:
        if it["qty"] <= 0 or it["rate"] <= 0:
            p.append("Line '" + it["name"] + "' has no quantity or rate")
        elif abs(money(it["qty"] * it["rate"]) - it["value"]) > 0.02:
            p.append("Line '" + it["name"] + "' qty x rate != value")

    if inv["igst"] > 0 and (inv["cgst"] > 0 or inv["sgst"] > 0):
        p.append("Both IGST and CGST/SGST on products")
    elif inv["igst"] > 0:
        inv["state_type"] = "Inter-State"
    elif inv["cgst"] > 0 or inv["sgst"] > 0:
        inv["state_type"] = "Intra-State"
    else:
        p.append("No product GST")

    taxable = money(inv["intra"] + inv["inter"] + inv["online"])
    if abs(taxable - inv["net"]) > 0.05:
        p.append("Item total {} != taxable value {}".format(inv["net"], taxable))
    if abs(inv["round_off"]) >= 1:
        p.append("Round off {} is 1 rupee or more".format(inv["round_off"]))

    if inv["c_igst"] > 0 and (inv["c_cgst"] > 0 or inv["c_sgst"] > 0):
        p.append("Courier has both IGST and CGST/SGST")
    inv["courier_kind"] = "igst" if inv["c_igst"] > 0 else (
        "cgst" if (inv["c_cgst"] > 0 or inv["c_sgst"] > 0) else "none")
    if inv["courier_gst"] > 0 and inv["courier_base"] <= 0:
        p.append("Courier GST without courier charge")

    inv["online_offline"] = "Online" if inv["online"] > 0 else "Offline"
    inv["problems"] = p


# ---------------------------------------------------------------- mapping

def read_mapping(path):
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)

    def table(sheet, needed):
        if sheet not in wb.sheetnames:
            frappe.throw("Mapping workbook has no sheet '" + sheet + "'")
        rows = list(wb[sheet].iter_rows(values_only=True))
        head = [" ".join(str(c or "").split()) for c in rows[0]]
        idx = {}
        for n in needed:
            if n not in head:
                frappe.throw("Sheet '" + sheet + "' has no column '" + n + "'")
            idx[n] = head.index(n)
        out = []
        for r in rows[1:]:
            rec = {n: (r[i] if i < len(r) else None) for n, i in idx.items()}
            out.append({k: (str(v).strip() if v is not None else "") for k, v in rec.items()})
        return out

    customers = {}
    for r in table("Customers", ["Tally Name", "Action", "ERPNext Customer", "State"]):
        if r["Tally Name"]:
            customers[" ".join(r["Tally Name"].split())] = r
    items = {}
    for r in table("Medicines", ["Tally Name", "Item Code"]):
        if r["Tally Name"]:
            items[" ".join(r["Tally Name"].split())] = r["Item Code"]
    decisions = {}
    for r in table("Voucher Decisions", ["Voucher No", "Decision"]):
        if r["Voucher No"]:
            v = r["Voucher No"]
            if v.endswith(".0"):
                v = v[:-2]
            decisions[v] = r["Decision"].lower()
    return customers, items, decisions


# ---------------------------------------------------------------- resolve

def customer_index():
    idx = {}
    for c in frappe.get_all("Customer", fields=["name", "customer_name"]):
        for key in (norm(c.name), norm(c.customer_name)):
            idx.setdefault(key, [])
            if c.name not in idx[key]:
                idx[key].append(c.name)
    return idx


def resolve_customer(name, cmap, cindex, created):
    """Returns (customer, problem, is_new). A new customer is inserted inside
    the caller's savepoint; the caller caches it only after its invoice is
    committed, so a rolled-back invoice never leaves a phantom customer."""
    row = cmap.get(name)
    if not row:
        return None, "Customer '" + name + "' is not in the Customers sheet", False
    action = row["Action"].lower()
    if action == "link":
        target = row["ERPNext Customer"]
        if target and not frappe.db.exists("Customer", target) and frappe.db.table_exists("Customer Merge Log"):
            # merged into another record by customer_merge: follow it
            target = frappe.db.get_value("Customer Merge Log", {"old_customer": target}, "survivor") or target
        if not target or not frappe.db.exists("Customer", target):
            return None, "Customer '" + str(target) + "' (for '" + name + "') does not exist", False
        if cint(frappe.db.get_value("Customer", target, "disabled")):
            return None, "Customer '" + target + "' is disabled", False
        return target, None, False
    if action == "create":
        if name in created:
            return created[name], None, False
        clash = cindex.get(norm(name))
        if clash:
            return None, ("'" + name + "' is marked Create but customer(s) "
                          + ", ".join(clash) + " already exist - mark it Link"), False
        c = frappe.new_doc("Customer")
        c.customer_name = name
        c.customer_type = "Individual"
        c.customer_group = (frappe.db.get_single_value("Selling Settings", "customer_group")
                            or "Individual")
        c.territory = frappe.db.get_single_value("Selling Settings", "territory") or "India"
        if c.meta.has_field("gst_category"):
            c.gst_category = "Unregistered"
        c.flags.ignore_permissions = True
        c.insert()
        return c.name, None, True
    return None, "Customer '" + name + "': Action must be Link or Create", False


def resolve_pos(inv, customer, cmap):
    if inv["state_type"] == "Intra-State":
        return COMPANY_STATE_CODE + "-Maharashtra", None
    a = frappe.db.sql("""
        select a.gst_state, a.gst_state_number, a.state from `tabAddress` a
        join `tabDynamic Link` dl on dl.parent = a.name and dl.parenttype = 'Address'
        where dl.link_doctype = 'Customer' and dl.link_name = %s and a.disabled = 0
        order by a.is_primary_address desc, a.modified desc limit 1""", (customer,), as_dict=True)
    pos = ""
    source = ""
    if a:
        if a[0].gst_state_number and a[0].gst_state:
            pos = a[0].gst_state_number + "-" + a[0].gst_state
        else:
            pos = pos_from_state(a[0].gst_state or a[0].state)
        source = "address"
    if not pos:
        pos = pos_from_state((cmap.get(inv["customer"]) or {}).get("State"))
        source = "workbook"
    if not pos:
        return None, "Inter-State invoice: customer has no address state; fill State in the Customers sheet"
    if pos.startswith(COMPANY_STATE_CODE + "-"):
        return None, ("Tally charged IGST but the customer's " + source
                      + " state is Maharashtra - fix the address or put the real state in the sheet")
    return pos, None


def find_existing(inv, customer, item_codes):
    """Invoice already in ERPNext for this voucher (by ref) or a hand-keyed twin."""
    by_ref = frappe.db.get_value("Sales Invoice", {REF_FIELD: voucher_ref(inv)},
                                 ["name", "docstatus"], as_dict=True)
    if by_ref:
        return "ref", by_ref.name
    cands = frappe.db.sql("""
        select name, customer from `tabSales Invoice`
        where company = %s and posting_date = %s and docstatus < 2 and is_return = 0
          and abs(ifnull(nullif(rounded_total, 0), grand_total) - %s) < 1
          and ifnull({f}, '') = ''""".format(f=REF_FIELD),
        (COMPANY, inv["date"], inv["gross"]), as_dict=True)
    want = sorted(item_codes)
    for c in cands:
        codes = sorted(frappe.get_all("Sales Invoice Item", filters={"parent": c.name},
                                      pluck="item_code"))
        if c.customer == customer or codes == want:
            return "twin", c.name
    return None, None


# ---------------------------------------------------------------- build

def build_invoice(inv, customer, pos, item_codes):
    si = frappe.new_doc("Sales Invoice")
    si.naming_series = SERIES
    si.company = COMPANY
    si.customer = customer
    si.posting_date = inv["date"]
    si.set_posting_time = 1
    si.due_date = inv["date"]
    si.currency = "INR"
    si.conversion_rate = 1
    si.selling_price_list = "Standard Selling"
    si.plc_conversion_rate = 1
    si.ignore_pricing_rule = 1
    si.update_stock = 0
    si.disable_rounded_total = 0
    si.place_of_supply = pos
    si.custom_state_type = inv["state_type"]
    si.custom_online__offline = inv["online_offline"]
    if inv["state_type"] == "Intra-State":
        si.custom_location = "Pune"
    si.custom_purchased_by = "Self"
    si.custom_courier_charges_required = "Yes" if inv["courier_base"] > 0 else "No"
    si.custom_courier_manually_edited = 1
    si.set(REF_FIELD, voucher_ref(inv))
    si.remarks = "Imported from Tally Sales Register, voucher " + inv["vno"]

    for it, code in zip(inv["items"], item_codes):
        si.append("items", {"item_code": code, "qty": it["qty"], "rate": it["rate"]})

    if inv["state_type"] == "Intra-State":
        si.append("taxes", {"charge_type": "On Net Total", "account_head": ACC_SGST,
                            "description": "SGST on Products", "rate": 2.5})
        si.append("taxes", {"charge_type": "On Net Total", "account_head": ACC_CGST,
                            "description": "CGST on Products", "rate": 2.5})
    else:
        si.append("taxes", {"charge_type": "On Net Total", "account_head": ACC_IGST,
                            "description": "IGST on Products", "rate": 5})

    si.append("taxes", {"charge_type": "Actual", "account_head": ACC_COURIER,
                        "description": "Courier Charges", "rate": 0,
                        "tax_amount": inv["courier_base"]})
    row_id = str(len(si.taxes))
    if inv["courier_base"] > 0 and inv["courier_kind"] == "cgst":
        si.append("taxes", {"charge_type": "On Previous Row Amount", "row_id": row_id,
                            "account_head": ACC_C_SGST, "description": "Courier SGST Payable",
                            "rate": 9})
        si.append("taxes", {"charge_type": "On Previous Row Amount", "row_id": row_id,
                            "account_head": ACC_C_CGST, "description": "Courier CGST Payable",
                            "rate": 9})
    elif inv["courier_base"] > 0 and inv["courier_kind"] == "igst":
        si.append("taxes", {"charge_type": "On Previous Row Amount", "row_id": row_id,
                            "account_head": ACC_C_IGST, "description": "Courier IGST Payable",
                            "rate": 18})

    si.append("custom_courier_charges", {
        "courier_charges": money(inv["courier_base"] + inv["courier_gst"]),
        "sgst": inv["c_sgst"], "cgst": inv["c_cgst"], "igst": inv["c_igst"],
        "location": "",
    })

    si.flags.tally_import = True
    si.flags.skip_pharmacy_stock = True
    si.flags.ignore_permissions = True
    si.insert()
    return si


def compare(si, inv):
    """Differences between the saved invoice and Tally. Returns (fatal, minor)."""
    fatal, minor = [], []
    heads = {}
    for t in si.taxes:
        heads[t.account_head] = money(heads.get(t.account_head, 0) + flt(t.tax_amount))

    if abs(flt(si.net_total) - inv["net"]) > 0.005:
        fatal.append("item total {} vs Tally {}".format(si.net_total, inv["net"]))
    total = flt(si.rounded_total) or flt(si.grand_total)
    if abs(total - inv["gross"]) > 0.005:
        fatal.append("bill total {} vs Tally {}".format(total, inv["gross"]))
    if abs(heads.get(ACC_COURIER, 0) - inv["courier_base"]) > 0.005:
        fatal.append("courier {} vs Tally {}".format(heads.get(ACC_COURIER, 0), inv["courier_base"]))

    pairs = [(ACC_SGST, inv["sgst"]), (ACC_CGST, inv["cgst"]), (ACC_IGST, inv["igst"])]
    for acc, tally in pairs:
        d = money(heads.get(acc, 0) - tally)
        if abs(d) > 0.011:
            fatal.append("{} {} vs Tally {}".format(acc, heads.get(acc, 0), tally))
        elif d:
            minor.append("{} {:+.2f}".format(acc.split(" - ")[0].replace("Output Tax ", ""), d))
    cg = money(heads.get(ACC_C_SGST, 0) + heads.get(ACC_C_CGST, 0) + heads.get(ACC_C_IGST, 0))
    d = money(cg - inv["courier_gst"])
    if abs(d) > 0.021:
        fatal.append("courier GST {} vs Tally {}".format(cg, inv["courier_gst"]))
    elif d:
        minor.append("courier GST {:+.2f}".format(d))

    intra = (si.place_of_supply or "").startswith(COMPANY_STATE_CODE + "-")
    if intra != (inv["state_type"] == "Intra-State"):
        fatal.append("place of supply {} does not fit {}".format(si.place_of_supply,
                                                               inv["state_type"]))
    if str(si.posting_date) != inv["date"]:
        fatal.append("posting date {} vs {}".format(si.posting_date, inv["date"]))
    return fatal, minor


# ---------------------------------------------------------------- jobs

@frappe.whitelist()
def start(register, mapping, mode="test", stock=None, limit=None):
    """Queue a job. Returns the job id; the report lands in File List."""
    frappe.only_for("System Manager")
    if mode not in ("test", "import", "verify", "stock_check", "submit"):
        frappe.throw("mode must be test, import, verify, stock_check or submit")
    if mode == "submit" and stock is None:
        frappe.throw("submit needs stock=1 (deduct pharmacy stock + COGS) or stock=0")
    file_path(register)
    file_path(mapping)
    frappe.enqueue(
        "taal_inventory.utils.tally_sales_import.run_job",
        queue="long", timeout=7200,
        register=register, mapping=mapping, mode=mode,
        stock=None if stock is None else cint(stock),
        limit=cint(limit) or None, user=frappe.session.user,
    )
    return "Queued " + mode + ". The report will appear in File List as tally_import_" + mode + "_<time>.txt"


def run_job(register, mapping, mode, stock=None, limit=None, user=None):
    frappe.flags.in_tally_import = True
    lines = []
    try:
        if mode in ("test", "import"):
            lines = do_import(register, mapping, mode, limit)
        elif mode == "verify":
            lines = do_verify(register)
        elif mode == "stock_check":
            lines = do_stock_check()
        elif mode == "submit":
            lines = do_submit(stock, limit)
    except Exception:
        frappe.db.rollback()
        lines.append("JOB FAILED:\n" + frappe.get_traceback())
    finally:
        frappe.flags.in_tally_import = False
    save_report(mode, lines, user)


def save_report(mode, lines, user):
    name = "tally_import_{}_{}.txt".format(mode, now_datetime().strftime("%Y%m%d_%H%M%S"))
    f = frappe.get_doc({"doctype": "File", "file_name": name, "is_private": 1,
                        "content": "\n".join(str(x) for x in lines)})
    f.flags.ignore_permissions = True
    f.insert()
    frappe.db.commit()
    if user:
        try:
            frappe.publish_realtime("msgprint", "Tally import report ready: " + name, user=user)
        except Exception:
            pass


def do_import(register, mapping, mode, limit=None):
    if not frappe.get_meta("Sales Invoice").has_field(REF_FIELD):
        ensure_ref_field()
    invoices, grand, notes = parse_register(file_path(register))
    cmap, imap, decisions = read_mapping(file_path(mapping))
    cindex = customer_index()
    created = {}        # import mode: Tally name -> committed new customer
    would_create = OrderedDict()   # test mode: Tally name -> 1
    out = ["TALLY IMPORT - " + mode.upper() + " - " + str(now_datetime()), ""]
    out += notes

    # ---- file-level checks
    total_gross = money(sum(i["gross"] for i in invoices))
    out.append("Vouchers in register: {}   Gross total: {}".format(len(invoices), total_gross))
    if grand:
        ok = abs(total_gross - grand["gross"]) < 0.01
        out.append("Register Grand Total: {}  -> {}".format(grand["gross"], "MATCH" if ok else "MISMATCH"))
        if not ok:
            out.append("STOPPED: the vouchers do not add up to the Grand Total row.")
            return out
    seen = {}
    for inv in invoices:
        if inv["vno"] in seen:
            out.append("STOPPED: voucher {} appears twice in the register.".format(inv["vno"]))
            return out
        seen[inv["vno"]] = 1
    twins = {}
    for inv in invoices:
        k = (inv["customer"], inv["date"], inv["gross"],
             tuple(sorted(i["name"] for i in inv["items"])))
        twins.setdefault(k, []).append(inv["vno"])
    for k, v in twins.items():
        if len(v) > 1:
            out.append("NOTE: vouchers {} are identical in Tally (same customer, date, amount, "
                       "items). Both are imported as separate sales.".format(", ".join(v)))
    out.append("")

    res = OrderedDict([("created", []), ("already", []), ("twin", []), ("skipped", []),
                       ("failed", [])])
    paisa = []
    month = {}
    n = 0
    for inv in invoices:
        if limit and n >= limit:
            break
        tag = "{} {} {} {}".format(inv["vno"], inv["date"], inv["customer"], inv["gross"])

        dec = decisions.get(inv["vno"], "")
        if dec == "skip":
            res["skipped"].append(tag + " | Voucher Decisions sheet says Skip")
            continue
        if inv["problems"]:
            res["failed"].append(tag + " | " + "; ".join(inv["problems"]))
            continue

        codes, bad = [], []
        for it in inv["items"]:
            code = imap.get(it["name"])
            if not code:
                bad.append("medicine '" + it["name"] + "' not in Medicines sheet")
            elif not frappe.db.exists("Item", code):
                bad.append("Item " + code + " does not exist")
            elif cint(frappe.db.get_value("Item", code, "disabled")):
                bad.append("Item " + code + " is disabled")
            codes.append(code)
        if bad:
            res["failed"].append(tag + " | " + "; ".join(bad))
            continue

        sp = "tally_" + re.sub(r"\W", "_", inv["vno"])
        frappe.db.savepoint(sp)
        try:
            cust, prob, is_new = resolve_customer(inv["customer"], cmap, cindex, created)
            if prob:
                raise ValueError(prob)

            kind, existing = find_existing(inv, cust, codes)
            if kind == "ref":
                frappe.db.rollback(save_point=sp)
                res["already"].append(tag + " | already imported as " + existing)
                continue
            if kind == "twin" and dec != "import anyway":
                frappe.db.rollback(save_point=sp)
                res["twin"].append(tag + " | ERPNext already has " + existing
                                   + " (same date and amount). Not imported. Put 'Import anyway' "
                                   "in Voucher Decisions only if it is a different sale.")
                continue

            pos, prob = resolve_pos(inv, cust, cmap)
            if prob:
                raise ValueError(prob)

            si = build_invoice(inv, cust, pos, codes)
            fatal, minor = compare(si, inv)
            if fatal:
                raise ValueError("does not match Tally: " + "; ".join(fatal))

            line = tag + " -> " + si.name + " | " + cust + " | " + si.place_of_supply
            if minor:
                line += " | paisa: " + ", ".join(minor)
                paisa.append(inv["vno"])
            res["created"].append(line)
            m = inv["date"][:7]
            month.setdefault(m, [0, 0.0])
            month[m][0] += 1
            month[m][1] = money(month[m][1] + inv["gross"])
            n += 1

            if mode == "import":
                frappe.db.commit()
                if is_new:
                    created[inv["customer"]] = cust
                    cindex.setdefault(norm(inv["customer"]), []).append(cust)
            else:
                frappe.db.rollback(save_point=sp)
                if is_new:
                    would_create[inv["customer"]] = cust
        except Exception as e:
            frappe.db.rollback(save_point=sp)
            msg = str(e).replace("\n", " ")
            msg = re.sub(r"<[^>]+>", "", msg)[:400]
            res["failed"].append(tag + " | " + msg)

    if mode == "test":
        frappe.db.rollback()

    verb = "would be created" if mode == "test" else "created as DRAFT"
    out.append("SUMMARY")
    out.append("  Invoices {}: {}".format(verb, len(res["created"])))
    out.append("  Already imported earlier (skipped): {}".format(len(res["already"])))
    out.append("  Already in ERPNext, keyed by hand (skipped): {}".format(len(res["twin"])))
    out.append("  Skipped by Voucher Decisions: {}".format(len(res["skipped"])))
    out.append("  FAILED - need attention: {}".format(len(res["failed"])))
    newc = created if mode == "import" else would_create
    out.append("  New customers {}: {}".format("that would be created" if mode == "test" else "created",
                                              len(newc)))
    out.append("  Invoices with a 1-2 paisa GST difference vs Tally (bill total still exact): {}".format(
        len(paisa)))
    out.append("")
    out.append("BY MONTH ({})".format(verb))
    for m in sorted(month):
        out.append("  {} : {} invoices, {}".format(m, month[m][0], month[m][1]))
    out.append("")
    for key, title in [("failed", "FAILED"), ("twin", "ALREADY IN ERPNEXT (hand-keyed)"),
                       ("already", "ALREADY IMPORTED"), ("skipped", "SKIPPED BY DECISION")]:
        out.append("==== " + title + " ====")
        out += ["  " + x for x in res[key]] or ["  (none)"]
        out.append("")
    out.append("==== NEW CUSTOMERS ====")
    out += ["  " + k + " -> " + v for k, v in newc.items()] or ["  (none)"]
    out.append("")
    out.append("==== " + verb.upper() + " ====")
    out += ["  " + x for x in res["created"]]
    return out


def ensure_ref_field():
    """Creates Sales Invoice.custom_tally_voucher_ref (unique) once."""
    if frappe.db.exists("Custom Field", {"dt": "Sales Invoice", "fieldname": REF_FIELD}):
        return
    cf = frappe.get_doc({
        "doctype": "Custom Field",
        "dt": "Sales Invoice",
        "fieldname": REF_FIELD,
        "label": "Tally Voucher Ref",
        "fieldtype": "Data",
        "insert_after": "remarks",
        "unique": 1,
        "read_only": 1,
        "no_copy": 1,
        "search_index": 1,
        "in_standard_filter": 1,
        "description": "Company/FY/Voucher No. of the Tally sales voucher this invoice was imported from.",
    })
    cf.flags.ignore_permissions = True
    cf.insert()
    frappe.db.commit()


def imported_drafts(limit=None):
    q = """select name from `tabSales Invoice`
           where docstatus = 0 and company = %s and ifnull({f}, '') != ''
           order by posting_date, {f}""".format(f=REF_FIELD)
    names = [r[0] for r in frappe.db.sql(q, (COMPANY,))]
    return names[:limit] if limit else names


def do_stock_check():
    """Simulates the FEFO pick of events/sales_invoice.validate for every
    imported draft, in posting-date order, without changing anything."""
    out = ["STOCK CHECK (no changes) - " + str(now_datetime()), ""]
    drafts = imported_drafts()
    out.append("Imported drafts: {}".format(len(drafts)))
    pi_of = {}
    for r in frappe.get_all("Pharmacy Item", fields=["name", "item_code", "is_service_item"]):
        pi_of[r.item_code] = r
    batches = {}
    for b in frappe.db.sql("""select name, batch_id, item, remaining_qty, expiry_date
                              from `tabPharmacy Batch`
                              where company = %s and status = 'Active' and remaining_qty > 0
                                and expiry_date > %s
                              order by expiry_date, creation""", (COMPANY, today()), as_dict=True):
        batches.setdefault(b.item, []).append([b.name, b.batch_id, flt(b.remaining_qty)])
    fails = []
    need = {}
    for name in drafts:
        for row in frappe.get_all("Sales Invoice Item", filters={"parent": name},
                                  fields=["idx", "item_code", "qty"], order_by="idx"):
            pi = pi_of.get(row.item_code)
            if not pi or cint(pi.is_service_item):
                continue
            need[row.item_code] = need.get(row.item_code, 0) + flt(row.qty)
            lst = [b for b in batches.get(pi.name, []) if b[2] > 0]
            if not lst:
                fails.append("{} row {}: {} - no stock left".format(name, row.idx, row.item_code))
                continue
            b = lst[0]
            if b[2] < flt(row.qty):
                fails.append("{} row {}: {} needs {} but nearest batch {} has {}".format(
                    name, row.idx, row.item_code, row.qty, b[1], b[2]))
                continue
            b[2] = b[2] - flt(row.qty)
    out.append("Rows that would FAIL at submit with stock=1: {}".format(len(fails)))
    out += ["  " + x for x in fails]
    out.append("")
    out.append("Units needed per item vs sellable stock now ({}):".format(COMPANY))
    for code in sorted(need):
        pi = pi_of.get(code)
        have = 0
        for b in frappe.db.sql("""select remaining_qty from `tabPharmacy Batch`
                                  where item=%s and company=%s and status='Active'
                                    and remaining_qty>0 and expiry_date>%s""",
                               (pi.name, COMPANY, today())):
            have += flt(b[0])
        out.append("  {:10} need {:>6}  have {:>6}  {}".format(code, need[code], have,
                                                           "SHORT" if have < need[code] else ""))
    return out


def do_submit(stock, limit=None):
    out = ["SUBMIT - stock={} - {}".format(stock, now_datetime()), ""]
    ok, bad = [], []
    for name in imported_drafts(limit):
        try:
            si = frappe.get_doc("Sales Invoice", name)
            si.flags.tally_import = True
            if not cint(stock):
                si.flags.skip_pharmacy_stock = True
            si.flags.ignore_permissions = True
            si.submit()
            frappe.db.commit()
            ok.append(name + " " + str(si.posting_date) + " " + si.get(REF_FIELD))
        except Exception as e:
            frappe.db.rollback()
            msg = re.sub(r"<[^>]+>", "", str(e).replace("\n", " "))[:400]
            bad.append(name + " | " + msg)
    out.append("Submitted: {}   Failed: {}".format(len(ok), len(bad)))
    out.append("")
    out.append("==== FAILED ====")
    out += ["  " + x for x in bad] or ["  (none)"]
    out.append("")
    out.append("==== SUBMITTED ====")
    out += ["  " + x for x in ok]
    return out


def do_verify(register):
    """Totals of imported invoices vs the Tally register, plus uniqueness."""
    invoices, grand, notes = parse_register(file_path(register))
    out = ["VERIFY - " + str(now_datetime()), ""]
    refs = {voucher_ref(i): i for i in invoices}
    rows = frappe.db.sql("""select name, docstatus, posting_date, customer, {f} ref,
                                   ifnull(nullif(rounded_total, 0), grand_total) total, net_total,
                                   total_taxes_and_charges
                            from `tabSales Invoice` where ifnull({f}, '') != ''
                              and company = %s""".format(f=REF_FIELD), (COMPANY,), as_dict=True)
    in_erp = {}
    dup = []
    for r in rows:
        if r.ref in refs:
            if r.ref in in_erp and r.docstatus != 2 and in_erp[r.ref].docstatus != 2:
                dup.append(r.ref)
            if r.docstatus != 2:
                in_erp[r.ref] = r
    out.append("Vouchers in register: {}   with a live invoice in ERPNext: {}".format(
        len(invoices), len(in_erp)))
    out.append("Vouchers with more than one live invoice: {}  {}".format(len(dup), dup))
    by = {}
    for ref, i in refs.items():
        m = i["date"][:7]
        by.setdefault(m, [0, 0.0, 0, 0.0, 0.0, 0.0])
        by[m][0] += 1
        by[m][1] = money(by[m][1] + i["gross"])
        r = in_erp.get(ref)
        if r:
            by[m][2] += 1
            by[m][3] = money(by[m][3] + flt(r.total))
            by[m][4] = money(by[m][4] + flt(r.net_total))
        by[m][5] = money(by[m][5] + i["net"])
    out.append("")
    out.append("Month    | Tally vouchers | Tally total   | ERPNext invoices | ERPNext total | items Tally | items ERPNext")
    for m in sorted(by):
        b = by[m]
        out.append("{} | {:>14} | {:>13} | {:>16} | {:>13} | {:>11} | {:>13}".format(
            m, b[0], b[1], b[2], b[3], b[5], b[4]))
    missing = [ref for ref in refs if ref not in in_erp]
    out.append("")
    out.append("Vouchers with no live invoice ({}):".format(len(missing)))
    out += ["  " + x + "  " + refs[x]["customer"] + "  " + str(refs[x]["gross"]) for x in missing]
    wrong = []
    for ref, r in in_erp.items():
        if abs(flt(r.total) - refs[ref]["gross"]) > 0.005:
            wrong.append("{} {} total {} vs Tally {}".format(ref, r.name, r.total, refs[ref]["gross"]))
    out.append("")
    out.append("Invoices whose total differs from Tally ({}):".format(len(wrong)))
    out += ["  " + x for x in wrong]
    st = frappe.db.sql("""select docstatus, count(*) from `tabSales Invoice`
                          where ifnull({f},'') != '' and company=%s group by docstatus""".format(
        f=REF_FIELD), (COMPANY,))
    out.append("")
    out.append("Imported invoices by status (0 draft, 1 submitted, 2 cancelled): " + str(st))
    return out
