"""
Designed email templates for Pharmacy Entry.

Created once by pharmacy_entry_setup.after_migrate as ERPNext "Email
Template" records, so staff can edit wording and colours in ERPNext
(Email Template list) without a deploy. A template that already exists is
never overwritten.

Both are table-based with inline styles so they render the same in Gmail,
Outlook and phone mail apps. Neither ever names a medicine or condition.
"""

BRAND = "#0F5F73"     # header / buttons
ACCENT = "#E8F3F5"    # light panels
TEXT = "#1F2933"
MUTED = "#6B7780"

_WRAP_OPEN = """<div style="margin:0;padding:24px 0;background:#F4F6F8;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:%(text)s">
<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #E3E8EC">
<tr><td style="background:%(brand)s;padding:20px 28px;color:#ffffff">
  <div style="font-size:20px;font-weight:700;letter-spacing:.3px">{{ brand_name }}</div>
  <div style="font-size:13px;opacity:.85;margin-top:2px">%(subtitle)s</div>
</td></tr>
<tr><td style="padding:26px 28px">"""

_WRAP_CLOSE = """</td></tr>
<tr><td style="padding:16px 28px;background:#FAFBFC;border-top:1px solid #E3E8EC;font-size:12px;color:%(muted)s">
  %(footer)s
</td></tr>
</table></div>"""


def _wrap(subtitle, body, footer):
    return (_WRAP_OPEN % {"text": TEXT, "brand": BRAND, "subtitle": subtitle}
            + body + _WRAP_CLOSE % {"muted": MUTED, "footer": footer})


DAILY_SUMMARY = {
    "name": "Pharmacy Daily Summary",
    "subject": "Pharmacy day summary · {{ date }} · {{ entries }} entries · {{ sales }}",
    "html": _wrap(
        "Pharmacy day summary · {{ date }}",
        """
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td width="33%" style="padding:6px"><div style="background:""" + ACCENT + """;border-radius:10px;padding:14px">
        <div style="font-size:12px;color:""" + MUTED + """">Total sales</div>
        <div style="font-size:22px;font-weight:700">{{ sales }}</div></div></td>
      <td width="33%" style="padding:6px"><div style="background:""" + ACCENT + """;border-radius:10px;padding:14px">
        <div style="font-size:12px;color:""" + MUTED + """">Entries</div>
        <div style="font-size:22px;font-weight:700">{{ entries }}</div>
        <div style="font-size:12px;color:""" + MUTED + """">{{ walkins }} walk-in · {{ couriers }} courier</div></div></td>
      <td width="33%" style="padding:6px"><div style="background:""" + ACCENT + """;border-radius:10px;padding:14px">
        <div style="font-size:12px;color:""" + MUTED + """">To collect later</div>
        <div style="font-size:22px;font-weight:700;color:{% if has_balance %}#C62828{% else %}""" + TEXT + """{% endif %}">{{ balance }}</div></div></td>
    </tr>
  </table>
  <p style="margin:18px 0 6px;font-size:14px"><b>{{ patients }}</b> patients served{% if proxy %}, <b>{{ proxy }}</b> collected by someone on their behalf{% endif %}.</p>

  {% if payments %}
  <div style="font-weight:600;margin:20px 0 8px">Payments</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border-collapse:collapse">
    {% for p in payments %}
    <tr><td style="padding:7px 0;border-bottom:1px solid #EEF1F3">{{ p.mode }}</td>
        <td style="padding:7px 0;border-bottom:1px solid #EEF1F3;color:""" + MUTED + """">{{ p.n }} entr{{ 'y' if p.n == 1 else 'ies' }}</td>
        <td style="padding:7px 0;border-bottom:1px solid #EEF1F3;text-align:right;font-weight:600">{{ p.amount }}</td></tr>
    {% endfor %}
  </table>
  {% endif %}

  {% if parcels %}
  <div style="font-weight:600;margin:22px 0 8px">Courier parcels ({{ parcels|length }}){% if not_dispatched %} · <span style="color:#C62828">{{ not_dispatched }} not dispatched</span>{% endif %}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border-collapse:collapse">
    <tr style="color:""" + MUTED + """;text-align:left">
      <th style="padding:6px 4px;border-bottom:2px solid #E3E8EC">Patient</th>
      <th style="padding:6px 4px;border-bottom:2px solid #E3E8EC">Place</th>
      <th style="padding:6px 4px;border-bottom:2px solid #E3E8EC">Courier</th>
      <th style="padding:6px 4px;border-bottom:2px solid #E3E8EC">AWB</th>
      <th style="padding:6px 4px;border-bottom:2px solid #E3E8EC">Status</th></tr>
    {% for c in parcels %}
    <tr><td style="padding:6px 4px;border-bottom:1px solid #EEF1F3">{{ c.patient_name }}</td>
        <td style="padding:6px 4px;border-bottom:1px solid #EEF1F3">{{ c.city or '' }}{% if c.state %}, {{ c.state }}{% endif %}</td>
        <td style="padding:6px 4px;border-bottom:1px solid #EEF1F3">{{ c.courier_partner or '' }}</td>
        <td style="padding:6px 4px;border-bottom:1px solid #EEF1F3">{{ c.awb_number or '—' }}</td>
        <td style="padding:6px 4px;border-bottom:1px solid #EEF1F3;color:{% if c.courier_status == 'Dispatched' %}#2E7D32{% else %}#E65100{% endif %}">{{ c.courier_status }}</td></tr>
    {% endfor %}
  </table>
  {% endif %}

  <div style="margin-top:26px"><a href="{{ desk_url }}" style="background:""" + BRAND + """;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;display:inline-block">Open Pharmacy Desk</a></div>
""",
        "Sent automatically by ERPNext at the end of the day. Internal — contains patient names; please do not forward.",
    ),
}

PARCEL_DISPATCHED = {
    "name": "Pharmacy Parcel Dispatched",
    "subject": "Your parcel from {{ brand_name }} is on its way",
    "html": _wrap(
        "Parcel update",
        """
  <p style="font-size:16px;margin:0 0 14px">Hello {{ patient_name }},</p>
  <p style="font-size:15px;line-height:1.55;margin:0 0 18px">Your parcel has been handed to the courier and is on its way{% if city %} to {{ city }}{% endif %}.</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:""" + ACCENT + """;border-radius:10px">
    <tr><td style="padding:16px 18px;font-size:14px;line-height:1.9">
      <div><span style="color:""" + MUTED + """">Courier:</span> <b>{{ courier }}</b></div>
      <div><span style="color:""" + MUTED + """">Tracking number:</span> <b style="font-size:16px;letter-spacing:.5px">{{ awb }}</b></div>
    </td></tr>
  </table>
  {% if tracking_link %}
  <div style="margin:22px 0 6px"><a href="{{ tracking_link }}" style="background:""" + BRAND + """;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">Track my parcel</a></div>
  <p style="font-size:12px;color:""" + MUTED + """;margin:6px 0 0">If the button does not open, visit the courier's website and enter the tracking number above.</p>
  {% endif %}
  <p style="font-size:14px;line-height:1.55;margin:22px 0 0">Tracking may take a few hours to show the first update.{% if support_phone %} For any help, call us on <b>{{ support_phone }}</b>.{% endif %}</p>
  <p style="font-size:14px;margin:18px 0 0">Warm regards,<br><b>{{ brand_name }}</b></p>
""",
        "You are receiving this because a parcel was sent to you by {{ brand_name }}. This message does not contain details of its contents.",
    ),
}

TEMPLATES = (DAILY_SUMMARY, PARCEL_DISPATCHED)

# Text to submit to Meta (WhatsApp Manager → Message templates → Create).
WHATSAPP_TEMPLATE = {
    "name": "parcel_dispatched",
    "category": "UTILITY",
    "language": "English (en)",
    "body": ("Hello {{1}}, your parcel from TAAL+ Healthcare has been dispatched via {{2}}. "
             "Tracking number: {{3}}. Track it here: {{4}}. For help, call {{5}}."),
    "sample": ["Rajesh", "DTDC", "D56850543", "https://www.dtdc.com", "+91 90000 00000"],
}
