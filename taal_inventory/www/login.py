import frappe

no_cache = 1


def get_context(context):
	# If the user is already signed in, send them straight to the desk.
	if frappe.session.user and frappe.session.user != "Guest":
		frappe.local.flags.redirect_location = "/app"
		raise frappe.Redirect

	context.no_cache = 1
	return context