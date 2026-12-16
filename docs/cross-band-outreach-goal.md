# StoryBoard goal — cross-band outreach awareness

## Objective

Help an operator who owns multiple bands spot duplicate outreach before drafting. Keep each band's private records isolated and preserve the drafts-only workflow.

## Goal prompt

Inspect current networking, membership and booking protections. Implement an advisory on Network list and detail responses for exact normalized recipient matches in other bands owned by the signed-in operator. Return only a boolean, without sibling names, IDs, timestamps, messages or notes. Treat open outreach and recent recorded outreach as signals. Preserve existing same-band guards and role policy. Display an accessible, readable warning before drafting. Do not send, approve, schedule or modify production records.

Use Claude to independently review the diff for security and false positives. Use Bobserver for isolated validation when access permits. Run focused tests, type checks, lint and the repository's mobile visual check using disposable services. Fix material findings and record failures and limitations. Stop at a reviewable branch for Jeff.

## Plan and acceptance

1. Check existing guards and authorization. Limit cross-band queries to bands where the current operator is an owner, including the active band.
2. Match normalized addresses against pending approvals, recorded networking sends, campaign deliveries and first-pitch actions. Use a 14-day recent window for recorded activity. Open pitch actions remain visible regardless of age.
3. Return a boolean for only the current band's candidate addresses. Keep warning advisory and preserve existing send and approval controls.
4. Cover missing membership, owner boundaries, mixed campaign recipients and time-window query predicates with focused tests.
5. Review code with Claude, validate in an isolated environment and document the review branch. No deployment or production changes.

## Implementation notes

The booking action model has no dedicated sent timestamp, so recently sent first-pitch actions use their existing updatedAt convention. Editing one can extend the warning window. The warning is advisory and only covers the listed recorded sources. It cannot detect unrecorded email.

Claude identified a mixed-campaign false positive and an age limit on open pitches. Both were corrected. Bobserver SSH was denied by the tailnet policy. No access controls were changed.


## Validation

- API build, API lint and web typecheck passed.
- Networking and cross-band focused tests passed, 17 of 17.
- Repository mobile visual suite passed, 2 of 2. The Network screenshot was reviewed at 390px. It covers the general page, not a populated overlap warning.
- The first visual run lacked local Chromium libraries and test service configuration. The successful rerun used locally extracted Ubuntu libraries and disposable PostgreSQL and Redis.
- Node 22.23.3 was used. The repository specifies 22.22.x.
- No live deployment, messages or production data changes were made.

Final release review added a 14-day warning for executed draft-only approvals, which may still be sent manually. Executed send batches use per-recipient delivery records. Both outbound action types use the shared drafts[].message.to string schema.
