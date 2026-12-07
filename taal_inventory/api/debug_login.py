import frappe

@frappe.whitelist(allow_guest=True)
def login_trace():
    frappe.set_user("Guest")
    from frappe.website.path_resolver import PathResolver
    try:
        endpoint, renderer = PathResolver("login", 200).resolve()
        renderer.render()
        return {"result": "rendered OK, no error", "renderer": renderer.__class__.__name__}
    except Exception:
        return {"traceback": frappe.get_traceback()}