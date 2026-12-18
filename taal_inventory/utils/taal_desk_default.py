# Copyright (c) 2026, TAAL+ Healthcare
"""
Keeps "TAAL Desk" as the default workspace for everyone, also after
Frappe Cloud updates.

Where Frappe decides what a user lands on (v15), and what this file does
about each one:

1. Login  -> User.default_workspace (frappe/auth.py).
   ensure_taal_desk_default() fills it with TAAL Desk for every enabled
   System User whose value is empty or "Home"; set_default_workspace()
   (User validate) fills it for new users.
2. /app with no workspace -> the same User.default_workspace, then the
   "home" workspace (frappe/router.js). Covered by 1.
3. Logo, app switcher and the /apps screen -> get_default_path():
   User.default_app, else System Settings.default_app, else /apps.
   ERPNext's tile points at /app/home, so a user (or the site) with
   default app "erpnext" lands on Home. hooks.py adds a "TAAL+ Desk"
   tile (route /app/taal-desk); this file makes it the site default and
   clears "erpnext" from users who picked it.
4. Sidebar order -> Workspace.sequence_id. TAAL Desk is moved to the top
   if a re-synced standard workspace (Home) has gone above it.

ensure_taal_desk_default() runs after every `bench migrate`, which is
what a Frappe Cloud update runs, and after install. It only changes
what is wrong, so running it again changes nothing.
"""

import frappe

WORKSPACE = "TAAL Desk"
APP = "taal_inventory"
WORKSPACE_ROUTE = "/app/taal-desk"


def after_migrate():
	ensure_taal_desk_default()


def after_install():
	ensure_taal_desk_default()


def ensure_taal_desk_default():
	"""Make TAAL Desk the default workspace everywhere. Never raises: a
	problem here must not fail a Frappe Cloud update."""
	try:
		changed = _ensure()
		if changed:
			frappe.db.commit()
			frappe.clear_cache()
			print("TAAL Desk default workspace: " + "; ".join(changed))
	except Exception:
		frappe.db.rollback()
		frappe.log_error(title="TAAL Desk default workspace", message=frappe.get_traceback())


def _ensure():
	changed = []
	if not frappe.db.exists("Workspace", WORKSPACE):
		frappe.log_error(
			title="TAAL Desk default workspace",
			message="Workspace 'TAAL Desk' does not exist, so it could not be made the default.",
		)
		return changed

	# Public and visible
	ws = frappe.db.get_value("Workspace", WORKSPACE, ["public", "is_hidden", "sequence_id"], as_dict=True)
	if not ws.public or ws.is_hidden:
		frappe.db.set_value("Workspace", WORKSPACE, {"public": 1, "is_hidden": 0}, update_modified=False)
		changed.append("made public and visible")

	# First in the sidebar
	lowest = frappe.db.sql(
		"select min(sequence_id) from `tabWorkspace` where public = 1 and name != %s", WORKSPACE
	)[0][0]
	if lowest is not None and (ws.sequence_id is None or ws.sequence_id >= lowest):
		frappe.db.set_value("Workspace", WORKSPACE, "sequence_id", lowest - 1, update_modified=False)
		changed.append("moved to the top of the sidebar")

	# Every desk user lands on it after login
	users = frappe.db.sql_list(
		"""select name from `tabUser`
		where user_type = 'System User' and enabled = 1
		and name not in ('Administrator', 'Guest')
		and ifnull(default_workspace, '') in ('', 'Home')"""
	)
	if users:
		frappe.db.sql(
			"update `tabUser` set default_workspace = %s where name in %s", (WORKSPACE, tuple(users))
		)
		changed.append(f"default workspace set for {len(users)} user(s)")
	if (frappe.db.get_value("User", "Administrator", "default_workspace") or "") in ("", "Home"):
		frappe.db.set_value("User", "Administrator", "default_workspace", WORKSPACE, update_modified=False)
		changed.append("default workspace set for Administrator")

	# Logo / app switcher / apps screen
	erp_users = frappe.db.sql_list("select name from `tabUser` where default_app = 'erpnext'")
	if erp_users:
		frappe.db.sql("update `tabUser` set default_app = '' where name in %s", (tuple(erp_users),))
		changed.append(f"default app 'erpnext' cleared for {len(erp_users)} user(s)")
	if (frappe.db.get_single_value("System Settings", "default_app") or "") in ("", "erpnext"):
		frappe.db.set_single_value("System Settings", "default_app", APP)
		changed.append("site default app set to TAAL+ Desk")

	return changed


def set_default_workspace(doc, method=None):
	"""User validate: a new or edited desk user with no default workspace
	gets TAAL Desk."""
	if doc.default_workspace or doc.name == "Guest":
		return
	if doc.user_type and doc.user_type != "System User":
		return
	if frappe.db.exists("Workspace", WORKSPACE):
		doc.default_workspace = WORKSPACE


def has_app_permission():
	"""Who sees the TAAL+ Desk tile on the apps screen: every desk user."""
	if frappe.session.user == "Guest":
		return False
	return frappe.db.get_value("User", frappe.session.user, "user_type") == "System User"
