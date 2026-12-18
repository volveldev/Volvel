---
"@volvel/sdk": minor
---

### For operators

- **An import checks who each identity record names.** Some records in a tenant export name a person: directory records, the members of pushed groups, the groups that a provider maps to, group memberships, memberships in groups of end users, and bindings. A tenant import now refuses the file when one of these names a person, a group or an identity provider that the file does not list. The refusal names the table. A file from a tenant export is not changed by this check.
- **Directory sync changes only the end users of its own tenant.** A directory can send a change over SCIM, such as a new email address. It can also turn a person off. Such a change now goes only to an end user of the tenant that owns the provider. This is also true for the groups that a directory pushes.
- **An import does not tie an existing account to single sign-on.** A member who already has an account on the instance keeps it, as before. The import now leaves out their single sign-on links and what a directory pushed about them over SCIM. After you prove the provider's domain on this instance, they are tied again at their next sign-in through it. A directory pushes them again. Links and pushed records still come with the file for the people that the import creates. The import's result and its entry in the tenant's audit log name these people and say what was left out.
