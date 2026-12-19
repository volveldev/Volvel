---
"@volvel/sdk": minor
---

### For operators

- **An import now refuses a file whose identity records name someone that the file does not list.**
  These records are directory records, the members of pushed groups, the groups that a provider maps
  to, group memberships, memberships in end-user groups, and bindings. If one of them names a
  person, a group or an identity provider that is not in the file, the import refuses the file. The
  refusal names the table.
- **A file that a tenant export made passes this check.**
- **Directory sync now changes only the end users of its own tenant.** Over SCIM, a directory can
  send a change, such as a new email address, or turn a person off. Such a change now goes only to
  an end user of the tenant that owns the provider. The same is true for the groups that a directory
  pushes.
- **An import no longer ties an existing account to single sign-on.** A member who already has an
  account on the instance keeps it, as before. The import leaves out their single sign-on links, and
  what a directory pushed about them over SCIM. The import's result and its entry in the tenant's
  audit log name these people and say what was left out.
- **These members are tied again at their next sign-in through the provider.** First, prove the
  domain of the provider on this instance. The directory then pushes them again.
- **For the people that an import creates, the file still brings their links and pushed records.**
