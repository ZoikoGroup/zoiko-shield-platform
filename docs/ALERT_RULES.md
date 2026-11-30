# Alert rules: setting your own alert conditions

A workspace administrator can define the conditions that raise an alert, without
a deployment. Open **Customer panel → Detection & Response → My alert rules**.

## What a rule is

> When a newly received event matches **all** of these conditions, raise an alert
> of this severity.

A condition is *field* + *operator* + *value*:

| Field examples | Operators |
| --- | --- |
| Activity (`GIT_PUSH`), Resource (the repository), Actor, Actor email, Outcome, Event class, Source IP … | is · is not · contains · is one of (comma separated) · does not contain · is not one of |

Matching ignores upper/lower case. Up to 10 conditions per rule, all of which
must hold.

**Only alert when it happens several times** (optional): "alert after 5 matching
events within 10 minutes". When it fires, the rule stays quiet for the rest of
that window, so a burst raises one alert, not one per event.

## Keeping a rule quiet

- **Except when…** adds exclusions to a rule, for example *Activity is `GIT_PUSH`*
  except *Resource contains `test`*. Exclusions use the "is not", "does not
  contain" and "is not one of" operators. Like "is not", they need the event to
  actually carry that field: an event with no value for it does not match.
- **Don't alert again for N minutes** (single-event rules): after the rule fires,
  it stays quiet for N minutes, so one busy repository doesn't create an alert
  and an incident for every push. Rules that count events over time already do
  this for the rest of their window, so the two can't be combined.
- **Templates** on a new rule fill in common starting points.
- Editing a rule can also **remove** its threshold or cooldown.

Running a rule on past events isn't affected by the cooldown.

## Try before you save

**Test against recent events** shows how many of your last events the rule
*would have* matched, with a few examples. It records nothing and raises no
alert. Use it to catch a rule that matches nothing (a typo) or everything (too
broad).

## Run a rule on events that already happened

A new rule only sees events received **after** it exists. To apply it to earlier
events, click **Run on past events** on the rule:

1. Choose how many recent events to look at (100 / 500 / 1000) and a time range.
2. **Check (changes nothing)** reports how many of those events match, with
   examples and the date span covered.
3. If you want alerts for them, click **Raise alerts for N of these**. This
   creates alerts for the **newest 25** matches at most, and never a second alert
   for an event that already has one, so running it again is safe.

Only single-event rules can be run on past events. Rules that count events over
time ("5 times in 10 minutes") cannot yet. Running over history needs tenant
**write** access because it can create alerts.

## Example

Alert whenever someone pushes to the payments repository:

- Activity **is** `GIT_PUSH`
- Resource **is** `acme/payments`
- Severity: High

## Limits worth knowing

- Live matching applies to events received **after** the rule is created or
  turned on. Use **Run on past events** to apply it to earlier ones.
- A rule fires on a match. It cannot yet express "an event did **not** happen",
  or conditions on a specific Git branch (the branch is not a field of the
  normalized event).
- Your rules are yours: they apply only to your workspace's events. Shared
  platform rules are not shown or editable here.
- At most 100 rules per workspace; the first 50 active ones (oldest first) are
  checked against each event.
- A problem evaluating a rule never loses the event. It is stored and processed
  as normal either way.
- Creating, changing, or turning rules on or off needs tenant **write** access;
  viewing and testing needs **read** access.

## API

All under `/api/v1/alert-rules` (documented in `docs/swagger.yaml`):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/` | List your rules |
| POST | `/` | Create |
| PATCH | `/{id}` | Edit name, severity, conditions, threshold |
| POST | `/{id}/enabled` | `{ "enabled": true \| false }` |
| POST | `/preview` | Test conditions against recent events |
| POST | `/{id}/run-history` | Run a rule over past events; `{ limit, sinceHours, raiseAlerts }` (reports only unless `raiseAlerts` is true) |

The tenant always comes from the signed-in session; a tenant id in a request
body is ignored.
