# 0008 Demo opening and judge dashboard access

Date: 2026-12-29
Approver: project owner (Victor Amega)

## Decisions

1. **Demo video opening.** The video starts on a live call. The spoken training notice and consent question (about 30 seconds) are shortened with a visible, captioned cut. The product keeps the full, non-interruptible notice (`CR_WELCOME_GREETING_INTERRUPTIBLE=none`); the cut is a video edit only.
2. **Judges get live dashboard access.** Judges receive a dashboard token so they can see their own calls (transcript, handoffs, score, feedback) after calling the judge number.

## Alternatives considered

- Let a key press skip the greeting (`CR_WELCOME_GREETING_INTERRUPTIBLE=dtmf`). Rejected: the notice is a safety control.
- Show the dashboard only in the video. Rejected by the owner in favor of live access.
- Give judges a Tenant Admin token. Not recommended: it allows trainee deletion and audit log access.

## Consequences

- The caption must say what was cut, for example "Training notice and consent question shortened for the video. Caller pressed 1."
- Judges get a **Trainer** token, not a Tenant Admin token: Tenant Admins can delete trainees and read the audit log.
- A Trainer sees only trainees in their cohort. Judge calls get into the judges' cohort through **automatic enrollment** (owner chose option B over manual enrollment): the optional setting `AUTO_ENROLL_COHORT_ID` adds every caller's trainee to that cohort, with an audit entry. It requires `TRAINEE_KEY_SECRET` and is off by default. Use it only during judging.
- While it is on, every caller is visible to that cohort's trainers. All judges with the shared token can see every call's consented, redacted transcript.
