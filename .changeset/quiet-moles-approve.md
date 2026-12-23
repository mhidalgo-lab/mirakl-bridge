---
'mirakl-bridge': patch
---

Write approvals:

- `update_order_tracking` shows the whole `carrier_url`, never shortened. The address must be printable ASCII `https`
  with its host written as the parser reads it (other scripts as punycode, no IP address), and a `carrier_name` with leading, trailing
  or repeated spaces is refused.
- `decide_order_lines` shows the quantity and state of each line before the title, so a long title cannot cut them off.
- Every write refuses text the approval cannot show as sent, ids and tracking numbers included: look-alikes of the
  untrusted-data marker, private-use, unassigned and format characters.
