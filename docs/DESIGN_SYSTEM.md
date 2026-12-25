# Design system

## Visual direction
A measuring instrument, not a dashboard template. Two surfaces, one meaning each:

- **Graphite**: what the system did and measured.
- **Light sheet** (`.sheet`): anything that asks a person to decide or write: approvals, dialogs, the mission form, sign-in.

The memorable element is the evidence scale on Mission Control: every hypothesis on one logarithmic
speedup axis, with its gates, its interval, parity and the target. Everything around it stays quiet.

Rules: sections are ruled, not boxed. No stat cards, pills, gradients or shadows. Violet belongs to
the candidate under test and is never used for buttons. Status is a shape plus a word plus a colour.

## Layout
Persistent navigation on the left, with the current mission at its centre. Mission Control reads top to bottom:
decision waiting for you, state and result, evidence, runs and budget, log. On phones the navigation opens as a
menu and each row of the evidence scale stacks.

## Palette
| Role | Graphite | Sheet |
|---|---|---|
| Background | `#1A1C20` | `#E7EAED` |
| Rule | `#3A3F46` | `#BCC3CB` |
| Text | `#EDEFF1` | `#1A1C20` |
| Secondary text | `#A3A9B2` | `#535B66` |
| Candidate | `#B4A5FF` | `#5640CF` |
| Accepted before | `#7CC3D4` | `#1F6F82` |
| Passed / attention / failed | `#82D0A2` `#E9B968` `#F28F8A` | `#17693F` `#7D5200` `#A92B2A` |

Tokens live in `apps/web/app/globals.css`.

## Typography
Mona Sans for everything, using its width axis: expanded for titles and large figures, normal for
text, slightly condensed in tables. JetBrains Mono only for code, commits, commands and hashes.
Tabular numerals throughout.

## Trust cues
Say whether a value was measured, inferred, set as a target or stated by a person. Show intervals next to ratios.
Link every verdict to its runs. Never present scripted output as the work of a model.

## Quality floor
Every control works from the keyboard. Every view has loading, empty and error states. No page scrolls sideways at
390 pixels. Reduced motion is respected.
