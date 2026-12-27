# BandDuder usage check · December 27, 2026, 12:30 PM Central

**Stopping point unknown.** No production PostHog counts were available for
this check. The number of people who signed in and the last action they took
are both unverified. There is no evidence yet to prioritize a particular screen.

## Counts needed for the decision

This read-only query covers retained BandDuder events before the cutoff.
It was checked with synthetic events in SQLite and has yet to run in PostHog.
It counts non-demo accounts from their first recorded Google sign-in. Only
catalog event labels and counts leave the aggregation. A repeat sign-in
doesn't hide an earlier action. On the sign-in row, `last_action` counts
accounts with no other recorded action. Tied last actions count on each
matching row, so don't sum that column.

```sql
WITH activity AS (
    SELECT event, distinct_id, timestamp,
           min(CASE WHEN event = 'sign_in_succeeded' THEN timestamp END)
               OVER (PARTITION BY distinct_id) AS signed_in_at
    FROM events
    WHERE timestamp < toDateTime('2026-12-27 18:30:00', 'UTC')
      AND properties.is_demo = false
      AND (event != 'sign_in_succeeded' OR properties.method = 'google')
      AND event IN (
          'sign_in_succeeded', 'band_created', 'band_joined', 'today_opened',
          'setup_completed', 'first_social_draft', 'first_campaign_plan',
          'first_booking_draft', 'band_switched', 'role_change_outcome',
          'booking_draft_created', 'pitch_drafted', 'pitch_approved',
          'approval_card_started', 'approval_card_outcome', 'reply_classified',
          'booking_request_started', 'booking_request_outcome',
          'booking_answer_started', 'booking_answer_outcome',
          'festival_search_started', 'festival_search_outcome',
          'routine_compile_started', 'routine_compile_outcome',
          'routine_trial_started', 'routine_trial_outcome',
          'offer_evaluated', 'hold_created', 'hold_released', 'hold_confirmed',
          'show_created', 'booking_confirmed', 'show_settled', 'money_page_viewed',
          'invoice_draft_viewed', 'manager_suggestion_feedback',
          'calendar_ics_copied', 'setlist_edited', 'stage_mode_opened',
          'grokbot_handoff_created', 'grokbot_handoff_approved',
          'grokbot_handoff_retried', 'grokbot_handoff_copied'
      )
), ranked AS (
    SELECT event, distinct_id,
           dense_rank() OVER (
               PARTITION BY distinct_id
               ORDER BY (event = 'sign_in_succeeded') ASC, timestamp DESC
           ) AS action_rank
    FROM activity
    WHERE signed_in_at IS NOT NULL AND timestamp >= signed_in_at
)
SELECT event, count(*) AS occurrences, count(DISTINCT distinct_id) AS accounts,
       count(DISTINCT CASE WHEN action_rank = 1 THEN distinct_id END) AS last_action
FROM ranked
GROUP BY event
ORDER BY event
```

If sign-in is the only event, check the create-or-join path. If activity ends
on Today, inspect how people find their first task. Confirm capture was live
on both web and API before drawing either conclusion. With so few accounts,
the last recorded action can only suggest where to look.

[Setup and first drafts](developer-runbook.md#analytics-posthog) fire once
per band. Another member or a scheduled job can get there first. The
[migration](../prisma/migrations/20261226233800_band_progress_events/migration.sql)
also marked existing work without emitting events. Missing milestones alone
cannot establish that a person stopped during setup.
