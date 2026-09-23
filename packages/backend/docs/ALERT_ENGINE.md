# Alert engine

`app/intelligence/alerts.py` (rules),
`app/api/v1/endpoints/field_reports.py` (lifecycle transitions),
`app/services/ml/forecast.py` (ML-predicted escalation) and
`app/services/notifications/` (delivery).

## The hard problem

Not detecting a bad value — **not crying wolf**. A three-month drought must
produce one alert, not ninety, or operators stop reading them.

Four mechanisms, each answering a specific failure:

| Mechanism | Prevents |
|---|---|
| **persistence** — level must hold N cycles | one noisy composite escalating a district |
| **hysteresis** — de-escalating needs a bigger move | a score on a threshold flapping nightly |
| **cooldown** — 3 days after a resolve | immediate re-raise of the same thing |
| **deduplication** — `dedupe_key` | a new alert every night for an ongoing hazard |

Plus a **confidence floor** (0.35): a score built on thin evidence is reported
but never alerted on. Alerting from a two-component score on a three-year
baseline is noise wearing the costume of a warning.

## Severity

Hazard level maps to alert severity through an explicit table, so a change to
hazard bands cannot silently shift what severity a district alerts at.

| Hazard level | Alert severity |
|---|---|
| WATCH | WATCH |
| MODERATE | ADVISORY |
| SEVERE | WARNING |
| EXTREME / CRITICAL | CRITICAL |
| NORMAL | *(no alert; closes an open one)* |

**Flood has its own table.** `intelligence/flood.py` grades NONE < MINOR <
MODERATE < MAJOR < SEVERE, and two of those bands do not exist in the scale
above. While they shared one table, MINOR and MAJOR were unmapped — and an
unmapped level reads as "below the alerting floor", so a **MAJOR flood raised no
alert at all** and closed any open one as "returned to normal".

| Flood level | Alert severity |
|---|---|
| MINOR | WATCH |
| MODERATE | ADVISORY |
| MAJOR | WARNING |
| SEVERE | CRITICAL |
| NONE | *(no alert; closes an open one)* |

Separate tables rather than merged entries, because the two vocabularies disagree
about SEVERE: it is the worst flood band there is, but only the second-worst
drought band. Merging would have to pick one and would silently change every
drought, heat and crop alert.

## Predicted escalation

`services/ml/forecast.py` runs the existing drought model over every district
the model was trained on and asks the rule in `alerts.evaluate_forecast`. It
consumes the prediction only — no retraining, no re-weighting, no second model.

An alert is raised only when the forecast is an **escalation over the present
state**: predicting SEVERE for a district already SEVERE confirms the existing
alert rather than adding information, and a second alert saying the same thing is
the noise the rest of this module exists to prevent.

Two gates are stricter than for current-state alerts, because the cost of being
wrong differs:

| Gate | Value | Why |
|---|---|---|
| confidence floor | 0.55 | a model's own class probability, not data coverage; a near coin-flip is not a warning |
| severity floor | ADVISORY | a predicted NORMAL→WATCH step is inside the model's error bars |
| persistence | 1 cycle | lead time is the whole value of a forecast; a confirmation cycle spends a day of it |

Forecast alerts carry the hazard key `drought_forecast`, **not** `drought`. A
district can be MODERATE now and predicted SEVERE in two weeks, and an operator
needs both at once; one shared dedupe key would have each overwrite the other
every cycle.

With no trained model artifact the stage reports `partial` with the reason, as
`/ml/model/info` does. It is not a failure — most deployments have never trained
one.

## Delivery

The engine decides *what* is an alert; `services/notifications/` decides *who is
told*. Email goes through SendGrid's v3 API and push through FCM HTTP v1, both as
plain `httpx` calls — no vendor SDK, because each would add a dependency for one
POST on a serverless deployment where cold-start size is the cost that matters.

**A second layer of deduplication is necessary.** `dedupe_key` stops an ongoing
hazard becoming a new alert every night, but the row is still *touched* every
night. Delivering on every touch would mail an operator ninety times about one
drought — the same failure, reintroduced one layer down. Delivery identity is
therefore `(alert, severity band, channel, recipient)`, held by a unique
constraint on `gv_alert_notifications`: an ongoing WARNING is delivered once, and
an escalation to CRITICAL is delivered again because the band changed.

**Subscriptions are opt-in.** A user with no `gv_alert_subscriptions` row
receives nothing. Mailing every account the moment a district crosses WATCH is
how a sender ends up filtered, and then the alerts that matter are the ones
nobody sees.

**Unconfigured is a reported state, never a silent success.** With no SendGrid
key the delivery is recorded as `skipped` with the missing variable named, the
stage reports `partial`, and the subscription panel says so beside the checkbox.
Nothing can make an undelivered alert look delivered.

**A failed channel never destroys the alert.** Network and API errors are caught
per recipient and stored on the ledger row; the alert itself is already committed
by an earlier stage. Failures are retried in place up to
`NOTIFICATION_MAX_ATTEMPTS`, and an FCM `UNREGISTERED` token is retired rather
than retried nightly forever.

There is no Firestore. Alerts and their history live in `gv_alerts` and
`gv_alert_history`, which already existed; adding a second alert store would give
two records that can disagree.

## Lifecycle

```
OPEN ──► ACKNOWLEDGED ──► INVESTIGATING ──► CONFIRMED ──► RESOLVED
  │            │                 │
  └────────────┴─────────────────┴──────────► DISMISSED
```

Transitions are constrained by a state machine (`ALERT_TRANSITIONS`), not
free-form status writes. A dismissed alert cannot be reopened as
"investigating", and an audit trail is only meaningful if the moves were legal.

`RESOLVED` and `DISMISSED` are terminal.

Every transition writes to **both** `gv_alert_history` (the alert's biography,
rendered in the UI) and `gv_audit_logs` (the security record). Keeping them
apart means the audit log stays a security artifact rather than a UI data
source.

Automated moves are recorded too — a raise, an escalation and a self-resolve each
write a history row with `actor: "system"`. Previously only operator transitions
did, so an alert's biography opened at whatever state a human first found it in,
and one that raised and resolved itself left no trace of either event. A refresh
at an unchanged severity is deliberately **not** recorded: a three-month drought
would add ninety identical rows and bury the transitions that matter.

## Alerts explain themselves

Every alert carries `reason`, `rule_id` and `evidence` — the contributors,
their values and the persistence count. Not "Flood detected", but:

> Larkana — flood extent increased 37% over 3 days; surface water covers 32%
> of the district against an 8% seasonal baseline, +12 SD from normal,
> approximately 456 km². Data quality 91%.

## Not official warnings

Every alert carries `is_official_warning: false` and the envelope carries:

> Satellite-derived analytical indicator produced by this system. Not an
> official disaster warning and carries no authority from NDMA, PDMA or any
> government body.

This system has no authority to issue a warning. An academic prototype claiming
otherwise would be worse than useless.

## Field verification

`gv_field_reports` closes the loop. Any signed-in user may submit a ground
observation — a field officer is not an operator, and requiring elevated
privilege to report what you can see would defeat the purpose. Reviewing is
operator-gated.

A **REJECTED** report is the most valuable row in the table: it is the only
mechanism by which the system can learn that a detection rule is wrong. An
automated pipeline with no path for "you got this wrong" cannot be corrected.
