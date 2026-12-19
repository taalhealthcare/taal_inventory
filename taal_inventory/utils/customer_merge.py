"""
Customer merge: bring every duplicate Customer onto one record
================================================================

Run from System Console (Python) as System Manager. Each call queues a
background job; its report appears in File List as customer_merge_<mode>_<time>.txt
(plan also writes customer_merge_plan_<time>.xlsx).

    frappe.call("taal_inventory.utils.customer_merge.start", mode="plan")
    frappe.call("taal_inventory.utils.customer_merge.start", mode="test",  workbook="Customer_Duplicates_Review.xlsx")
    frappe.call("taal_inventory.utils.customer_merge.start", mode="apply", workbook="Customer_Duplicates_Review.xlsx")
    frappe.call("taal_inventory.utils.customer_merge.start", mode="keys")
    frappe.call("taal_inventory.utils.customer_merge.start", mode="wc_names")
    frappe.call("taal_inventory.utils.customer_merge.start", mode="unique")

Read-only first: keys, wc_names and unique take dry_run=1. The job then does
the whole run, writes the same report and rolls everything back:

    frappe.call("taal_inventory.utils.customer_merge.start", mode="keys", dry_run=1)

plan    reads every Customer and writes the review workbook (nothing changes).
test    does every approved merge, checks it, then ROLLS EVERYTHING BACK.
apply   does every approved merge; each group is checked and committed on
        its own, a group that fails any check is rolled back and reported.
keys    lists agents' / staff numbers used by 5+ different people as Shared
        Contact Detail and fills the duplicate-control keys on every Customer.
wc_names  WooCommerce Customers named after the checkout's Company field
        ("Home", "Na", an address, an employer) and with no GSTIN: name set
        to the person on their Contact, type Individual, the Company text kept
        in Customer Details. IDs do not change.
unique  switches on the unique database index for mobile and e-mail keys
        (refuses while any key is still used twice).

How one merge works (nothing is deleted except the empty duplicate record):
1. counts every record that points at each Customer of the group, in every
   DocType (Link fields, Dynamic Links such as GL Entry party, Contact and
   Address links), and the receivable balance;
2. copies onto the kept record what only the duplicate has (WooCommerce
   account, refill settings, source, primary contact/address, party
   accounts) and records the duplicate's name under "Also known as";
3. frappe.rename_doc(merge=True): ERPNext moves every one of those records to
   the kept Customer, then removes the now-empty duplicate;
4. counts again: the kept Customer must now hold exactly the sum, the
   duplicate must be gone and the receivable balance unchanged, otherwise
   the group is rolled back;
5. writes a Customer Merge Log row (old ID -> kept ID, what moved).

The workbook (sheet "Merge Plan") has one row per Customer. Action column:
    Keep   the record that stays (exactly one per group)
    Merge  merge this record into the group's Keep record
    Leave  not the same person: leave it alone
A group with no Keep, more than one Keep, or a blank Action is skipped.
"""

import collections
import json
import re

import frappe
from frappe.model.rename_doc import rename_doc
from frappe.utils import cint, flt, now_datetime

from taal_inventory.utils import customer_identity as ci

MODES = ("plan", "test", "apply", "keys", "unique", "wc_names")
SHEET = "Merge Plan"
COLUMNS = [
    "Group", "Class", "Action", "Customer ID", "Customer Name", "Mobile", "E-mail",
    "Created", "Created By", "Source", "Sales Invoices", "Sales Orders", "Payments",
    "Pharmacy Entries", "Why grouped / what to check",
]
CLASS_TEXT = {
    "A": "A - Proven: same name and same own mobile/e-mail",
    "B": "B - Same name, only one record has any history",
    "C": "C - Same name, several records have history: confirm",
    "D": "D - Conflicting details: decide",
}
# Records that change on every save or are logs: moved by the merge, not
# used to prove it.
NOT_CHECKED = {
    "Comment", "Version", "Activity Log", "View Log", "Access Log", "Route History",
    "Energy Point Log", "Notification Log", "Document Follow", "Deleted Document",
    "Customer Merge Log", "Error Log", "Integration Request", "Submission Queue",
    "Document Share Key", "Communication Link", "Communication", "ToDo", "DocShare",
}
TEST_NAME = re.compile(r"\b(test|demo|websar|taal ?healthcare|taalplus|internal)\b", re.I)
SUFFIX = re.compile(r"\s+-\s+\d+$")
TAGGED = re.compile(r"\b(pep|prep|gov\.?|govt|art|afmc|ycm|client|age|new|order|baby)\b", re.I)


# ─────────────────────────────────────────────────────────────────────────────
# Entry point
# ─────────────────────────────────────────────────────────────────────────────

@frappe.whitelist(methods=["POST"])
def start(mode="plan", workbook=None, groups=None, limit=None, dry_run=0):
    """Queue a job. groups: optional list/comma text of Group IDs to process.
    dry_run=1 (keys, wc_names, unique): do everything, report, roll back."""
    frappe.only_for("System Manager")
    if mode not in MODES:
        frappe.throw("mode must be one of: " + ", ".join(MODES))
    if mode in ("test", "apply"):
        if not workbook:
            frappe.throw("test and apply need workbook=<file name in File List>")
        _file_path(workbook)
    if isinstance(groups, str):
        groups = [g.strip() for g in groups.split(",") if g.strip()]
    frappe.enqueue(
        "taal_inventory.utils.customer_merge.run_job",
        queue="long", timeout=14400,
        mode=mode, workbook=workbook, groups=groups, limit=cint(limit) or None,
        user=frappe.session.user, dry_run=cint(dry_run),
    )
    label = mode + ("_dryrun" if cint(dry_run) and mode in DRY_MODES else "")
    return "Queued {0}. The report will appear in File List as customer_merge_{0}_<time>.txt".format(label)


# Modes that change data and can first be run read-only (dry_run=1).
# plan only reads; test always rolls back.
DRY_MODES = ("keys", "wc_names", "unique")
_DRY = {"on": False}


def _commit():
    """Commit, except in a dry run (everything is rolled back at the end)."""
    if not _DRY["on"]:
        frappe.db.commit()


def run_job(mode, workbook=None, groups=None, limit=None, user=None, dry_run=0):
    dry = bool(cint(dry_run)) and mode in DRY_MODES
    _DRY["on"] = dry
    lines = ["Customer merge — mode {0}{1} — started {2}".format(
        mode, " (DRY RUN: nothing is saved)" if dry else "", now_datetime()), ""]
    try:
        if mode == "plan":
            lines += do_plan()
        elif mode in ("test", "apply"):
            lines += do_merge(workbook, mode, groups, limit)
        elif mode == "keys":
            lines += do_keys()
        elif mode == "unique":
            lines += do_unique()
        elif mode == "wc_names":
            lines += do_wc_names()
        if dry:
            frappe.db.rollback()
            frappe.local.taal_shared_contacts = None
            lines += ["", "DRY RUN: everything above was rolled back; nothing was saved."]
    except Exception:
        frappe.db.rollback()
        lines.append("JOB FAILED:\n" + frappe.get_traceback())
    finally:
        frappe.flags.in_customer_merge = False
        _DRY["on"] = False
    _save_text(mode + ("_dryrun" if dry else ""), lines, user)


# ─────────────────────────────────────────────────────────────────────────────
# Grouping (pure Python: the same code produced the first review workbook)
# ─────────────────────────────────────────────────────────────────────────────

def _risky(name):
    low = " {0} ".format((name or "").lower())
    return " client " in low or "&" in low


def _id_name_differ(row):
    """The record's ID and its displayed name are two different people
    (a WooCommerce order overwrote the name)."""
    if row.get("person_name"):
        return False  # ID made from the WooCommerce Company field, not a person
    kid, kname = ci.name_key(row["name"]), ci.name_key(row["customer_name"])
    if not kid or not kname or "|" in (row["customer_name"] or ""):
        return False
    return not ci.names_match(row["name"], row["customer_name"])


def _history(row):
    return (row.get("n_si", 0) + row.get("n_si_draft", 0) + row.get("n_so", 0)
            + row.get("n_pe", 0) + row.get("n_rx", 0)) > 0


def build_plan(rows, shared=(), hub_min_names=5):
    """rows: dicts with name, customer_name, mobile_no, email_id, creation,
    owner, source, woo_id, shares, n_si, n_si_draft, n_so, n_pe, n_rx.
    Returns (groups, hubs, idx, apart). Each group: dict(group, cls, keep,
    members, why). apart: same-name pairs left apart because their own mobiles
    differ (probably two people; listed for a check)."""
    rows = [r for r in rows if not r.get("disabled")]
    for r in rows:
        if r.get("person_name"):  # named after the WooCommerce Company field
            r.setdefault("company_text", r.get("customer_name"))
            r["customer_name"] = r["person_name"]
    idx = {r["name"]: r for r in rows}
    shared = set(shared)
    for r in rows:
        r["_m"] = None if r.get("shares") else ci.mobile_key(r.get("mobile_no"))
        r["_e"] = ci.email_key(r.get("email_id"))
        r["_k"] = ci.name_key(r.get("customer_name") or r["name"])
        r["_test"] = bool(TEST_NAME.search(r["name"]) or TEST_NAME.search(r.get("customer_name") or ""))

    # Numbers / e-mails used by many different people: never evidence.
    hubs = set(v for v in shared)
    for key in ("_m", "_e"):
        by = collections.defaultdict(list)
        for r in rows:
            if r[key]:
                by[r[key]].append(r)
        for value, recs in by.items():
            if len(recs) < hub_min_names:
                continue
            people = []
            for x in recs:
                if not any(ci.names_match(x["customer_name"], p["customer_name"]) for p in people):
                    people.append(x)
            if len(people) >= hub_min_names:
                hubs.add(value)

    def own(r, key):
        return r[key] if r[key] and r[key] not in hubs else None

    parent = {r["name"]: r["name"] for r in rows}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    proven = collections.defaultdict(set)
    for key in ("_m", "_e"):
        by = collections.defaultdict(list)
        for r in rows:
            if own(r, key):
                by[r[key]].append(r)
        for recs in by.values():
            for i in range(len(recs)):
                for j in range(i + 1, len(recs)):
                    a, b = recs[i]["customer_name"], recs[j]["customer_name"]
                    if ci.names_match(a, b, fuzzy=False):
                        union(recs[i]["name"], recs[j]["name"])
                        proven[recs[i]["name"]].add(recs[j]["name"])
                        proven[recs[j]["name"]].add(recs[i]["name"])
                    elif ci.names_match(a, b):
                        union(recs[i]["name"], recs[j]["name"])  # spelling only: grouped, not proven

    apart = []
    byk = collections.defaultdict(list)
    for r in rows:
        if len(r["_k"].split()) >= 2:
            byk[r["_k"]].append(r)
    for recs in byk.values():
        for i in range(len(recs)):
            for j in range(i + 1, len(recs)):
                a, b = recs[i], recs[j]
                ma, mb = own(a, "_m"), own(b, "_m")
                if ma and mb and ma != mb:
                    ea, eb = own(a, "_e"), own(b, "_e")
                    if not (ea and ea == eb):
                        apart.append((a["name"], b["name"]))
                        continue  # same name, two different numbers: two people
                union(a["name"], b["name"])

    clusters = collections.defaultdict(list)
    for r in rows:
        clusters[find(r["name"])].append(r)
    clusters = sorted((v for v in clusters.values() if len(v) > 1),
                      key=lambda v: min(x["name"].lower() for x in v))

    def clean_score(r):
        s = 0
        if SUFFIX.search(r["name"]):
            s -= 4
        if TAGGED.search(r["name"]):
            s -= 3
        if r["_test"]:
            s -= 10
        if r.get("company_text") and r["name"].lower().startswith(str(r["company_text"]).lower()[:6]):
            s -= 4  # ID made from the Company field
        return s

    def activity(r):
        return r.get("n_si", 0) + r.get("n_si_draft", 0) + r.get("n_so", 0) + r.get("n_pe", 0) + r.get("n_rx", 0)

    groups = []
    for n, recs in enumerate(clusters, 1):
        mobiles = {own(r, "_m") for r in recs if own(r, "_m")}
        emails = {own(r, "_e") for r in recs if own(r, "_e")}
        keys = {r["_k"] for r in recs}
        all_proven = all(proven[r["name"]] & {x["name"] for x in recs} for r in recs)
        why = []
        if any(r["_test"] for r in recs):
            why.append("test or internal record")
        if any(_risky(r["customer_name"]) for r in recs):
            why.append("a name has 'Client' or '&' (may be two people)")
        if any(_id_name_differ(r) for r in recs):
            why.append("a record's ID and its name are different people")
        if len(mobiles) > 1:
            why.append("{0} different mobiles".format(len(mobiles)))
        if len(emails) > 1:
            why.append("{0} different e-mails".format(len(emails)))
        if len(keys) > 1:
            why.append("spelling differs")

        conflict = (any(r["_test"] for r in recs) or any(_risky(r["customer_name"]) for r in recs)
                    or any(_id_name_differ(r) for r in recs) or len(mobiles) > 1)
        if conflict:
            cls = "D"
        elif all_proven:
            cls = "A"
            why = ["spelling differs, same mobile/e-mail"] if len(keys) > 1 else []
            if len(emails) > 1:
                why.append("same person, {0} e-mails".format(len(emails)))
        elif not all_proven and len(keys) == 1 and len(emails) <= 1:
            cls = "C" if sum(1 for r in recs if _history(r)) >= 2 else "B"
            why = ["same name; no clashing mobile or e-mail"]
            if any(r["_m"] and r["_m"] in hubs for r in recs):
                why[0] += " (a copy carries an agent's/shared number)"
            if cls == "C":
                why.append("several records have sales: confirm it is one person")
        else:
            cls = "D"
        keep = sorted(recs, key=lambda r: (-clean_score(r), -activity(r), 0 if own(r, "_m") else 1, r["creation"]))[0]
        groups.append({
            "group": "CM-{0:03d}".format(n), "cls": cls, "keep": keep["name"],
            "members": [r["name"] for r in sorted(recs, key=lambda r: r["name"] != keep["name"])],
            "why": "; ".join(why) or "same name and same mobile/e-mail",
        })
    return groups, hubs, idx, apart


def workbook_rows(groups, idx, hubs):
    out = []
    for g in groups:
        for m in g["members"]:
            r = idx[m]
            if g["cls"] in ("A", "B"):
                action = "Keep" if m == g["keep"] else "Merge"
            else:
                action = ""
            mob = r.get("mobile_no") or ""
            if r["_m"] and r["_m"] in hubs:
                mob += "  (shared number)"
            shown = r.get("customer_name") or ""
            if r.get("company_text"):
                shown += "  (Company field: {0})".format(r["company_text"])
            out.append([
                g["group"], CLASS_TEXT[g["cls"]], action, m, shown, mob,
                r.get("email_id") or "", str(r.get("creation") or "")[:10], r.get("owner") or "",
                r.get("source") or "", r.get("n_si", 0), r.get("n_so", 0), r.get("n_pe", 0),
                r.get("n_rx", 0), g["why"] if m == g["keep"] else "",
            ])
    return out


# ─────────────────────────────────────────────────────────────────────────────
# plan
# ─────────────────────────────────────────────────────────────────────────────

def _count_by(doctype, field, extra=""):
    return dict(frappe.db.sql(
        "SELECT `{f}`, COUNT(*) FROM `tab{d}` WHERE IFNULL(`{f}`, '') != '' {x} GROUP BY `{f}`".format(
            f=field, d=doctype, x=extra)))


def _live_rows():
    fields = ["name", "customer_name", "mobile_no", "email_id", "creation", "owner",
              "custom_customer_source as source", "woocommerce_identifier as woo_id", "disabled"]
    if frappe.get_meta("Customer").has_field(ci.SHARES):
        fields.append(ci.SHARES + " as shares")
    fields += ["customer_type", "tax_id", "customer_primary_contact"]
    rows = frappe.get_all("Customer", fields=fields, limit_page_length=0)
    for r in rows:
        if r.customer_type == "Company" and r.woo_id and not r.tax_id and r.customer_primary_contact:
            r["person_name"] = frappe.db.get_value("Contact", r.customer_primary_contact, "full_name") or None
    si = _count_by("Sales Invoice", "customer", "AND docstatus = 1")
    sid = _count_by("Sales Invoice", "customer", "AND docstatus = 0")
    so = _count_by("Sales Order", "customer", "AND docstatus < 2")
    pe = _count_by("Payment Entry", "party", "AND party_type = 'Customer' AND docstatus = 1")
    rx = _count_by("Pharmacy Entry", "customer") if frappe.db.table_exists("Pharmacy Entry") else {}
    for r in rows:
        r["n_si"], r["n_si_draft"], r["n_so"] = si.get(r.name, 0), sid.get(r.name, 0), so.get(r.name, 0)
        r["n_pe"], r["n_rx"] = pe.get(r.name, 0), rx.get(r.name, 0)
    return [dict(r) for r in rows]


def do_plan():
    rows = _live_rows()
    shared = frappe.get_all(ci.SHARED_DT, pluck="value") if frappe.db.table_exists(ci.SHARED_DT) else []
    groups, hubs, idx, apart = build_plan(rows, shared)
    name = write_workbook(groups, idx, hubs, apart)
    c = collections.Counter(g["cls"] for g in groups)
    lines = ["Customers: {0}".format(len(rows)),
             "Duplicate groups: {0} ({1} records, {2} copies)".format(
                 len(groups), sum(len(g["members"]) for g in groups),
                 sum(len(g["members"]) - 1 for g in groups))]
    for k in "ABCD":
        lines.append("  {0}: {1} groups".format(CLASS_TEXT[k], c.get(k, 0)))
    lines.append("Shared numbers / e-mails (5+ different people): {0}".format(len(hubs)))
    lines.append("Workbook: " + name)
    return lines


def write_workbook(groups, idx, hubs, apart=(), path=None):
    """Writes the review workbook. With path: to disk (used offline);
    otherwise as a private File. Returns the file name."""
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.worksheet.datavalidation import DataValidation

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = SHEET
    ws.append(COLUMNS)
    for row in workbook_rows(groups, idx, hubs):
        ws.append(row)
    head = PatternFill("solid", fgColor="1F3A5F")
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = head
        c.alignment = Alignment(wrap_text=True, vertical="center")
    fills = {"A": "E8F5E9", "B": "F1F8E9", "C": "FFF8E1", "D": "FDECEA"}
    for row in ws.iter_rows(min_row=2):
        cls = (row[1].value or " ")[0]
        for c in row:
            c.fill = PatternFill("solid", fgColor=fills.get(cls, "FFFFFF"))
    widths = [9, 34, 9, 30, 30, 22, 28, 11, 22, 12, 8, 8, 8, 9, 60]
    for i, w in enumerate(widths):
        ws.column_dimensions[openpyxl.utils.get_column_letter(i + 1)].width = w
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = ws.dimensions
    dv = DataValidation(type="list", formula1='"Keep,Merge,Leave"', allow_blank=True)
    ws.add_data_validation(dv)
    dv.add("C2:C{0}".format(ws.max_row))

    rd = wb.create_sheet("Read Me")
    for line in READ_ME:
        rd.append([line])
    rd.column_dimensions["A"].width = 120
    if hubs:
        sh = wb.create_sheet("Shared numbers")
        sh.append(["Mobile or e-mail", "Customers using it"])
        counts = collections.Counter()
        for r in idx.values():
            for k in ("_m", "_e"):
                if r.get(k) in hubs:
                    counts[r[k]] += 1
        for v, n in counts.most_common():
            sh.append([v, n])
        sh.column_dimensions["A"].width = 36

    differ = [r for r in idx.values() if _id_name_differ(r)]
    if differ:
        sh = wb.create_sheet("ID and name differ")
        sh.append(["Customer ID", "Name shown now", "Mobile", "Created", "What to do"])
        for r in sorted(differ, key=lambda x: x["name"].lower()):
            sh.append([r["name"], r.get("customer_name"), r.get("mobile_no"), str(r.get("creation") or "")[:10],
                       "One record, two people: open its orders/invoices, decide whose record it is, "
                       "correct the name, and move the other person's documents to their own record."])
        for col, w in zip("ABCDE", (30, 30, 16, 11, 90)):
            sh.column_dimensions[col].width = w
    if apart:
        sh = wb.create_sheet("Same name, other number")
        sh.append(["Customer ID", "Customer ID", "Why left apart"])
        for a, b in sorted(apart):
            sh.append([a, b, "Same name, different own mobiles: treated as two people. Merge by hand only if you know it is one."])
        for col, w in zip("ABC", (32, 32, 90)):
            sh.column_dimensions[col].width = w

    if path:
        wb.save(path)
        return path
    import io

    buf = io.BytesIO()
    wb.save(buf)
    fname = "customer_merge_plan_{0}.xlsx".format(now_datetime().strftime("%Y%m%d_%H%M%S"))
    f = frappe.get_doc({"doctype": "File", "file_name": fname, "is_private": 1, "content": buf.getvalue()})
    f.flags.ignore_permissions = True
    f.insert()
    frappe.db.commit()
    return fname


READ_ME = [
    "Customer duplicates — review workbook",
    "",
    "One row per Customer. Rows with the same Group are records that look like one person.",
    "Action:  Keep = the record that stays (one per group).  Merge = merge into the Keep record.  Leave = a different person, do not touch.",
    "Classes A and B are filled in (Keep/Merge). Classes C and D are blank: decide each one before running test/apply.",
    "A group with a blank Action, no Keep or two Keeps is skipped, so nothing is merged until somebody has decided it.",
    "To keep another record, move 'Keep' to that row and set the old Keep row to 'Merge'.",
    "To split a group, set Leave on the rows that are a different person.",
    "",
    "A - Proven: same name and the same own mobile or e-mail.",
    "B - Same name, no clashing number, and only one record has any sales, orders, payments or pharmacy entries (the copies are empty).",
    "C - Same name, no clashing number, but several records have history: confirm they are one person.",
    "D - Conflicting details (two numbers, 'Client'/'&' names, ID and name are different people, spelling-only match, test records): decide.",
    "",
    "Shared numbers: a mobile or e-mail used by 5 or more different people (an agent's or staff WooCommerce account).",
    "They are never treated as proof that two records are one person. See sheet 'Shared numbers'.",
    "",
    "Sheet 'ID and name differ': one Customer record whose ID is one person and whose name is another (a WooCommerce order overwrote the name). Not merged automatically.",
    "Sheet 'Same name, other number': same name but different own mobiles, so treated as two people and left alone.",
    "",
    "Merging never deletes data: every invoice, order, payment, GL entry, pharmacy entry, contact and address moves to the Keep record.",
    "Never DELETE a duplicate Customer instead: ERPNext deletes the Contacts and Addresses that belong only to it.",
]


# ─────────────────────────────────────────────────────────────────────────────
# test / apply
# ─────────────────────────────────────────────────────────────────────────────

def _file_path(name):
    fid = frappe.db.get_value("File", name, "name") or frappe.db.get_value(
        "File", {"file_name": name}, "name", order_by="creation desc"
    ) or frappe.db.get_value("File", {"file_url": name}, "name")
    if not fid:
        frappe.throw("File not found in File List: " + str(name))
    return frappe.get_doc("File", fid).get_full_path()


def read_workbook(workbook):
    import openpyxl

    wb = openpyxl.load_workbook(_file_path(workbook), data_only=True, read_only=True)
    if SHEET not in wb.sheetnames:
        frappe.throw("Workbook has no sheet '{0}'".format(SHEET))
    rows = list(wb[SHEET].iter_rows(values_only=True))
    head = [" ".join(str(c or "").split()) for c in rows[0]]
    for col in ("Group", "Action", "Customer ID"):
        if col not in head:
            frappe.throw("Sheet '{0}' has no column '{1}'".format(SHEET, col))
    gi, ai, ci_ = head.index("Group"), head.index("Action"), head.index("Customer ID")
    cl = head.index("Class") if "Class" in head else None
    groups = collections.OrderedDict()
    for r in rows[1:]:
        g = str(r[gi] or "").strip()
        cust = str(r[ci_] or "").strip()
        if not g or not cust:
            continue
        grp = groups.setdefault(g, {"cls": "", "rows": []})
        if cl is not None and r[cl] and not grp["cls"]:
            grp["cls"] = str(r[cl]).strip()
        grp["rows"].append((cust, str(r[ai] or "").strip().lower()))
    return groups


def link_fields():
    """Every place a Customer ID can be stored: (doctype, field, type_field).
    type_field is None for Link fields, else the Dynamic Link's type field."""
    out = []
    for src, dtf in (("DocField", "parent"), ("Custom Field", "dt")):
        for f in frappe.get_all(src, filters={"fieldtype": "Link", "options": "Customer"},
                                fields=[dtf + " as dt", "fieldname"]):
            out.append((f.dt, f.fieldname, None))
        for f in frappe.get_all(src, filters={"fieldtype": "Dynamic Link"},
                                fields=[dtf + " as dt", "fieldname", "options"]):
            out.append((f.dt, f.fieldname, f.options))
    good = []
    for dt, field, tf in sorted(set(out)):
        meta = frappe.get_meta(dt)
        if meta.issingle or getattr(meta, "is_virtual", 0) or not frappe.db.table_exists(dt):
            continue
        if tf and not meta.get_field(tf) and tf not in ("parenttype",):
            continue
        good.append((dt, field, tf))
    return good


def count_links(customer, fields):
    out = {}
    for dt, field, tf in fields:
        filters = {field: customer}
        if tf:
            filters[tf] = "Customer"
        try:
            n = frappe.db.count(dt, filters)
        except Exception:
            continue  # a field with no column in the database holds nothing
        if n:
            out["{0}.{1}".format(dt, field)] = n
    return out


def receivable(customer):
    return flt(frappe.db.sql(
        """SELECT SUM(debit - credit) FROM `tabGL Entry`
           WHERE party_type = 'Customer' AND party = %s AND is_cancelled = 0""", customer)[0][0], 2)


COPY_IF_EMPTY = ("custom_customer_source", "custom_next_refill_date", "custom_last_refill_order",
                 "custom_last_reminder_date", "custom_reminder_status", "customer_primary_contact",
                 "customer_primary_address", "gstin", "pan", "tax_id", "default_price_list")
COPY_MAX = ("custom_whatsapp_consent", "custom_active_for_refill")


# Fields that are bookkeeping, or handled on their own, when listing what
# the kept record did not take over.
NOT_LISTED = {"name", "customer_name", "naming_series", "lead_name", "opportunity_name",
              "prospect_name", "image", "__onload", "doctype", ci.NAME_KEY, ci.MOBILE_KEY,
              ci.EMAIL_KEY, ci.AKA, ci.CHECK, "customer_pos_id"}


def _empty(v):
    return v is None or v == "" or v == [] or (isinstance(v, (int, float)) and not isinstance(v, bool) and v == 0)


def _snapshot(name):
    """Every filled-in field and table row of a Customer (no system fields)."""
    d = frappe.get_doc("Customer", name).as_dict(no_default_fields=True)
    return {k: v for k, v in d.items() if k not in NOT_LISTED and not _empty(v)}


def _not_carried(snap, keep):
    """What the duplicate held that the kept record now shows differently:
    nothing is thrown away unseen - it goes into the Customer Merge Log."""
    kept = _snapshot(keep)
    out = {}
    for k, v in snap.items():
        if isinstance(v, list):
            out[k] = v  # table rows (credit limits, sales team, companies...)
        elif str(kept.get(k)) != str(v):
            out[k] = {"duplicate": v, "kept": kept.get(k)}
    return out


def _enrich(keep, old, notes):
    """Copy onto the kept record what only the duplicate has. Values are
    written directly (no save), so no other rule runs."""
    meta = frappe.get_meta("Customer")
    k = frappe.db.get_value("Customer", keep, "*", as_dict=True)
    o = frappe.db.get_value("Customer", old, "*", as_dict=True)
    upd = {}
    for f in COPY_IF_EMPTY:
        if meta.has_field(f) and not k.get(f) and o.get(f):
            upd[f] = o.get(f)
    for f in COPY_MAX:
        if meta.has_field(f) and cint(o.get(f)) > cint(k.get(f)):
            upd[f] = 1
    # The kept record shows an agent's/shared number and the copy has the
    # patient's own: the copy's contact becomes the primary one.
    if (o.get("customer_primary_contact") and ci.own_mobile_key(o.get("mobile_no"))
            and not ci.own_mobile_key(k.get("mobile_no"))):
        upd["customer_primary_contact"] = o.get("customer_primary_contact")
    if "customer_primary_contact" in upd:   # the fields ERPNext shows from it
        upd["mobile_no"], upd["email_id"] = o.get("mobile_no"), o.get("email_id")
    if "customer_primary_address" in upd and meta.has_field("primary_address"):
        upd["primary_address"] = o.get("primary_address")

    kw, ow = k.get("woocommerce_identifier") or "", o.get("woocommerce_identifier") or ""
    if ow and not ow.startswith("Guest-"):
        if not kw or kw.startswith("Guest-"):
            frappe.db.set_value("Customer", old, "woocommerce_identifier", None, update_modified=False)
            upd["woocommerce_identifier"] = ow
            if meta.has_field("woocommerce_server") and o.get("woocommerce_server") and not k.get("woocommerce_server"):
                upd["woocommerce_server"] = o.get("woocommerce_server")
        elif kw != ow:
            notes.append("second WooCommerce account {0} (orders from it are matched by mobile/e-mail)".format(ow))

    for f in (ci.MOBILE_KEY, ci.EMAIL_KEY):
        if meta.has_field(f) and o.get(f) and not k.get(f):
            frappe.db.set_value("Customer", old, f, None, update_modified=False)
            upd[f] = o.get(f)

    if meta.has_field(ci.AKA):
        names = [x for x in (k.get(ci.AKA) or "").split("\n") if x.strip()]
        for x in (o.get("customer_name"), old):
            if x and x not in names and x != k.get("customer_name"):
                names.append(x)
        upd[ci.AKA] = "\n".join(names)

    if upd:
        frappe.db.set_value("Customer", keep, upd, update_modified=False)

    pa_fields = [f for f in ("company", "account", "advance_account")
                 if frappe.get_meta("Party Account").has_field(f)]
    have = {a.company for a in frappe.get_all("Party Account", filters={"parenttype": "Customer", "parent": keep},
                                               fields=["company"])}
    extra = [a for a in frappe.get_all("Party Account", filters={"parenttype": "Customer", "parent": old},
                                       fields=pa_fields) if a.company not in have]
    if extra:
        doc = frappe.get_doc("Customer", keep)
        for a in extra:
            doc.append("accounts", {f: a.get(f) for f in pa_fields})
        doc.flags.ignore_permissions = True
        doc.flags.ignore_mandatory = True
        doc.save()
        notes.append("party account copied for " + ", ".join(a.company for a in extra))


def _dedupe_links(keep):
    """A Contact or Address linked to both records now has two identical
    link rows: keep one."""
    rows = frappe.get_all("Dynamic Link", filters={"link_doctype": "Customer", "link_name": keep},
                          fields=["name", "parent", "parenttype"], order_by="idx asc")
    seen, extra = set(), []
    for r in rows:
        k = (r.parenttype, r.parent)
        if k in seen:
            extra.append(r.name)
        seen.add(k)
    if extra:
        frappe.db.delete("Dynamic Link", {"name": ["in", extra]})
    return len(extra)


class NeedsReview(Exception):
    pass


# Where a Customer's history lives. Used to stop an unconfirmed class-B merge
# when, at run time, more than one record turns out to have history.
HISTORY = ("Sales Invoice.customer", "Sales Order.customer", "Payment Entry.party",
           "Pharmacy Entry.customer", "GL Entry.party", "Delivery Note.customer",
           "Consultation Lead.customer", "Patient.customer", "Patient Appointment.customer")


def merge_group(gid, keep, olds, fields, cls=""):
    """One group. Raises on any failed check; the caller rolls back."""
    notes = []
    if not frappe.db.exists("Customer", keep):
        raise Exception("Keep record {0} does not exist".format(keep))
    todo = []
    for old in olds:
        if old == keep:
            continue
        if frappe.db.exists("Customer", old):
            todo.append(old)
        elif frappe.db.exists("Customer Merge Log", {"old_customer": old}):
            notes.append("{0} already merged earlier".format(old))
        else:
            raise Exception("{0} does not exist".format(old))
    if not todo:
        return notes, {}

    before = {c: count_links(c, fields) for c in [keep] + todo}
    if cls.upper().startswith("B"):
        with_history = [c for c in [keep] + todo if any(before[c].get(k) for k in HISTORY)]
        if len(with_history) >= 2:
            raise NeedsReview("several records have history ({0}); confirm it is one person, "
                              "then change this group's Class to C".format(", ".join(with_history)))
    bal_before = sum(receivable(c) for c in [keep] + todo)
    keep_name = frappe.db.get_value("Customer", keep, "customer_name")
    old_names = {c: frappe.db.get_value("Customer", c, "customer_name") for c in todo}

    frappe.flags.in_customer_merge = True
    not_carried = {}
    for old in todo:
        snap = _snapshot(old)
        _enrich(keep, old, notes)
        not_carried[old] = _not_carried(snap, keep)
        # frappe.model.rename_doc.rename_doc: the frappe.rename_doc wrapper in
        # v15 does not accept ignore_permissions.
        rename_doc(doctype="Customer", old=old, new=keep, merge=True, ignore_permissions=True,
                   show_alert=False, rebuild_search=False)
    frappe.flags.in_customer_merge = False
    # ERPNext renames the kept record's display name to its ID after a merge.
    frappe.db.set_value("Customer", keep, "customer_name", keep_name, update_modified=False)

    after = count_links(keep, fields)
    expected = collections.Counter()
    for c in before.values():
        expected.update(c)
    problems = []
    for key in set(expected) | set(after):
        if key.split(".")[0] in NOT_CHECKED or key.startswith("Customer."):
            continue
        if expected.get(key, 0) != after.get(key, 0):
            problems.append("{0}: expected {1}, found {2}".format(key, expected.get(key, 0), after.get(key, 0)))
    for old in todo:
        if frappe.db.exists("Customer", old):
            problems.append(old + " still exists")
        left = count_links(old, fields)
        left = {k: v for k, v in left.items() if k.split(".")[0] not in NOT_CHECKED}
        if left:
            problems.append("{0} still referenced: {1}".format(old, left))
    bal_after = receivable(keep)
    if abs(bal_after - bal_before) > 0.01:
        problems.append("receivable balance {0} -> {1}".format(bal_before, bal_after))
    if problems:
        raise Exception("Checks failed: " + "; ".join(problems))

    removed = _dedupe_links(keep)
    if removed:
        notes.append("{0} duplicate contact/address link row(s) removed".format(removed))
    for old in todo:
        moved = {k: v for k, v in before[old].items() if k.split(".")[0] not in NOT_CHECKED}
        log = frappe.get_doc({
            "doctype": "Customer Merge Log", "old_customer": old, "old_customer_name": old_names[old],
            "survivor": keep, "group_ref": gid, "merged_on": now_datetime(),
            "merged_by": frappe.session.user, "links_moved": json.dumps(moved, indent=1, sort_keys=True),
            "values_not_carried": frappe.as_json(not_carried.get(old) or {}, indent=1),
            "notes": "; ".join(notes)[:1000],
        })
        log.flags.ignore_permissions = True
        log.insert()
    moved_total = collections.Counter()
    for old in todo:
        moved_total.update({k: v for k, v in before[old].items() if k.split(".")[0] not in NOT_CHECKED})
    return notes, dict(moved_total)


def do_merge(workbook, mode, only=None, limit=None):
    groups = read_workbook(workbook)
    fields = link_fields()
    lines = ["Workbook: {0}".format(workbook),
             "Places checked for Customer references: {0}".format(len(fields)), ""]
    done = failed = skipped = merged_records = 0
    totals = collections.Counter()
    reviews = 0
    for gid, grp in groups.items():
        rows = grp["rows"]
        if only and gid not in only:
            continue
        keeps = [c for c, a in rows if a == "keep"]
        merges = [c for c, a in rows if a == "merge"]
        undecided = [c for c, a in rows if a not in ("keep", "merge", "leave")]
        if undecided or len(keeps) != 1 or not merges:
            skipped += 1
            why = ("not decided: " + ", ".join(undecided)) if undecided else (
                "no Keep" if not keeps else ("more than one Keep" if len(keeps) > 1 else "nothing to merge"))
            lines.append("SKIP  {0}: {1}".format(gid, why))
            continue
        if limit and done + failed + reviews >= limit:
            break
        # Each group is its own transaction: committed (apply) or rolled back
        # (test, or any failure) before the next one starts, so row locks are
        # held for seconds, never for the whole run.
        frappe.db.rollback()
        try:
            notes, moved = merge_group(gid, keeps[0], merges, fields, grp["cls"])
            totals.update(moved)
            done += 1
            merged_records += len(merges)
            lines.append("OK    {0}: {1} <- {2}{3}".format(
                gid, keeps[0], ", ".join(merges),
                ("  [" + "; ".join(notes) + "]") if notes else ""))
            if mode == "apply":
                frappe.db.commit()
            else:
                frappe.db.rollback()
        except NeedsReview as e:
            frappe.db.rollback()
            frappe.flags.in_customer_merge = False
            reviews += 1
            lines.append("CHECK {0}: {1}".format(gid, e))
        except Exception as e:
            frappe.db.rollback()
            frappe.flags.in_customer_merge = False
            failed += 1
            lines.append("FAIL  {0}: {1}".format(gid, str(e)[:900]))
    if mode == "test":
        frappe.db.rollback()
    elif done:
        try:
            frappe.enqueue("frappe.utils.global_search.rebuild_for_doctype", doctype="Customer", queue="long")
        except Exception:
            pass
    lines += ["", "Groups merged: {0}   failed: {1}   to confirm (CHECK): {2}   skipped: {3}   "
              "records merged away: {4}".format(done, failed, reviews, skipped, merged_records)]
    lines.append("Records moved to kept Customers:")
    for k, v in sorted(totals.items()):
        lines.append("  {0}: {1}".format(k, v))
    lines.append("")
    lines.append("TEST ONLY: everything above was rolled back." if mode == "test"
                 else "APPLIED: each OK group is committed; FAIL groups were rolled back.")
    return lines


# ─────────────────────────────────────────────────────────────────────────────
# keys / unique
# ─────────────────────────────────────────────────────────────────────────────

def do_keys(hub_min_names=5):
    if not frappe.get_meta("Customer").has_field(ci.MOBILE_KEY):
        frappe.throw("Custom fields are missing: run bench migrate (deploy) first.")
    rows = frappe.get_all("Customer", filters={"disabled": 0},
                          fields=["name", "customer_name", "mobile_no", "email_id", "creation",
                                  "customer_primary_contact", ci.SHARES, ci.MOBILE_KEY, ci.EMAIL_KEY],
                          limit_page_length=0,
                          order_by="creation asc")
    lines = []
    # 1. Agents' / staff numbers and e-mails used by many different people.
    added = 0
    for kind, getter in (("Mobile", lambda r: ci.mobile_key(r.mobile_no)), ("E-mail", lambda r: ci.email_key(r.email_id))):
        by = collections.defaultdict(list)
        for r in rows:
            v = getter(r)
            if v:
                by[v].append(r)
        for v, recs in by.items():
            people = []
            for x in recs:
                if not any(ci.names_match(x.customer_name, p.customer_name) for p in people):
                    people.append(x)
            if len(people) >= hub_min_names and not frappe.db.exists(ci.SHARED_DT, v):
                frappe.get_doc({"doctype": ci.SHARED_DT, "value": v, "kind": kind,
                                "belongs_to": "Found by duplicate clean-up",
                                "customers_using": len(recs)}).insert(ignore_permissions=True)
                added += 1
                lines.append("Shared {0}: {1} ({2} customers, {3} different names)".format(kind, v, len(recs), len(people)))
    frappe.local.taal_shared_contacts = None
    lines.append("Shared numbers/e-mails added: {0}".format(added))

    # 2. Keys. One owner per value; other people on that number are marked.
    upd = collections.defaultdict(dict)
    for field, getter in ((ci.MOBILE_KEY, lambda r: None if cint(r.get(ci.SHARES)) else ci.own_mobile_key(r.mobile_no)),
                          (ci.EMAIL_KEY, lambda r: ci.own_email_key(r.email_id))):
        by = collections.defaultdict(list)
        for r in rows:
            v = getter(r)
            if v:
                by[v].append(r)
        for v, recs in by.items():
            owner = _owner(recs)
            recs = [owner] + [x for x in recs if x.name != owner.name]
            if r_val(owner, field) != v:
                upd[owner.name][field] = v
            for x in recs[1:]:
                if r_val(x, field):
                    upd[x.name][field] = None
                if ci.names_match(x.customer_name, owner.customer_name):
                    upd[x.name][ci.CHECK] = 1
                    lines.append("Not merged yet ({0} {1}): {2} and {3}".format(
                        "mobile" if field == ci.MOBILE_KEY else "e-mail", v, owner.name, x.name))
                elif field == ci.MOBILE_KEY:
                    upd[x.name][ci.SHARES] = 1
                    upd[x.name][ci.SHARES_WITH] = owner.name
    for r in rows:
        nk = ci.name_key(r.customer_name) or None
        upd[r.name][ci.NAME_KEY] = nk
    # clear first, then set, so a key never exists twice mid-way
    for name, values in upd.items():
        cleared = {k: v for k, v in values.items() if k in (ci.MOBILE_KEY, ci.EMAIL_KEY) and v is None}
        if cleared:
            frappe.db.set_value("Customer", name, cleared, update_modified=False)
    n = 0
    for name, values in upd.items():
        rest = {k: v for k, v in values.items() if not (k in (ci.MOBILE_KEY, ci.EMAIL_KEY) and v is None)}
        if rest:
            frappe.db.set_value("Customer", name, rest, update_modified=False)
            n += 1
    _commit()
    lines.append("Customers updated: {0}".format(n))
    return lines


def r_val(r, field):
    return r.get(field)


def _owner(recs):
    """Whose number is it: the record whose name matches the name on its
    primary Contact, else the one that already has the key, else the oldest."""
    for r in recs:
        full = r.customer_primary_contact and frappe.db.get_value("Contact", r.customer_primary_contact, "full_name")
        if full and ci.names_match(full, r.customer_name):
            return r
    for r in recs:
        if r.get(ci.MOBILE_KEY) or r.get(ci.EMAIL_KEY):
            return r
    return recs[0]


def do_unique():
    lines = []
    for field in (ci.MOBILE_KEY, ci.EMAIL_KEY):
        dup = frappe.db.sql(
            "SELECT `{0}`, COUNT(*) FROM `tabCustomer` WHERE IFNULL(`{0}`, '') != '' "
            "GROUP BY `{0}` HAVING COUNT(*) > 1".format(field))
        if dup:
            lines.append("{0}: {1} values still used twice, for example {2}".format(field, len(dup), dup[:5]))
    if lines:
        lines.append("Unique index NOT switched on. Merge or fix these, run mode='keys', then 'unique' again.")
        return lines
    if _DRY["on"]:
        # Switching on an index is a schema change, which MariaDB commits at
        # once: a dry run only checks.
        return ["No key is used twice: the unique index can be switched on (dry run: not switched on)."]
    from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

    create_custom_fields(ci.custom_fields(unique=True), update=True)
    frappe.db.commit()
    return ["Unique index switched on for {0} and {1}.".format(ci.MOBILE_KEY, ci.EMAIL_KEY)]


def do_wc_names():
    """WooCommerce Customers named after the checkout's Company field."""
    rows = frappe.get_all(
        "Customer",
        filters={"customer_type": "Company", "woocommerce_identifier": ("is", "set")},
        fields=["name", "customer_name", "tax_id", "customer_primary_contact", "customer_details"],
        limit_page_length=0,
    )
    meta = frappe.get_meta("Customer")
    lines, n = [], 0
    for r in rows:
        if r.tax_id or (meta.has_field("gstin") and frappe.db.get_value("Customer", r.name, "gstin")):
            lines.append("KEPT  {0}: has a GSTIN, stays a Company".format(r.name))
            continue
        person = r.customer_primary_contact and frappe.db.get_value("Contact", r.customer_primary_contact, "full_name")
        if not person:
            lines.append("SKIP  {0}: no contact person to take the name from".format(r.name))
            continue
        note = "WooCommerce Company field: {0}".format(r.customer_name)
        details = "\n".join(x for x in (r.customer_details, note) if x)
        frappe.db.set_value("Customer", r.name, {
            "customer_type": "Individual", "customer_name": person, "customer_details": details,
            ci.NAME_KEY: ci.name_key(person) or None,
        })
        n += 1
        lines.append("OK    {0}: '{1}' -> '{2}'".format(r.name, r.customer_name, person))
    _commit()
    lines.append("")
    lines.append("Renamed: {0}. IDs are unchanged; run mode='plan' to see any that now match an existing patient.".format(n))
    return lines


def _save_text(mode, lines, user):
    name = "customer_merge_{0}_{1}.txt".format(mode, now_datetime().strftime("%Y%m%d_%H%M%S"))
    f = frappe.get_doc({"doctype": "File", "file_name": name, "is_private": 1,
                        "content": "\n".join(str(x) for x in lines)})
    f.flags.ignore_permissions = True
    f.insert()
    frappe.db.commit()
    if user:
        try:
            frappe.publish_realtime("msgprint", "Customer merge report ready: " + name, user=user)
        except Exception:
            pass
