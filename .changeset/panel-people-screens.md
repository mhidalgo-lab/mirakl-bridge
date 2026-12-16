---
'mirakl-bridge': minor
---

Team server web panel: the Users and Tokens screens (list and search users by email prefix, roles, disable and enable,
erase, end a person's sessions, device tokens). New `POST /admin/api/v1/users/<id>/unbind` and
`mirakl-bridge admin user unbind --user EMAIL` remove a person's sign-in identity and end their sessions; for admins and
owners it needs an owner.
