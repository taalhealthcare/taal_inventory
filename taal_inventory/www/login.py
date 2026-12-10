from urllib.parse import urlparse

import frappe

no_cache = 1


def _safe_redirect():
	"""Same-site path from ?redirect-to=, or None. Used by the Claude/OAuth sign-in."""
	target = frappe.form_dict.get("redirect-to")
	if not target:
		return None
	parsed = urlparse(target)
	if (parsed.scheme or parsed.netloc) and parsed.netloc != frappe.request.host:
		return None
	path = parsed.path or "/"
	if not path.startswith("/") or path.startswith("//"):
		return None
	return path + ("?" + parsed.query if parsed.query else "")


def get_context(context):
	# If the user is already signed in, send them where they were going (same site only),
	# otherwise straight to the desk.
	if frappe.session.user and frappe.session.user != "Guest":
		frappe.local.flags.redirect_location = _safe_redirect() or "/app"
		raise frappe.Redirect

	context.no_cache = 1
	return context
