# Skimra

Skimra is a small programming language for people who build sign-ups and bookings and need to explain who can use the information people leave.

**Promise** — Read the reason and the roles in the same file as the form. See the compiler stop a change that puts a protected number on a public screen.

**English** — Who needs it, and why?
**Swedish** — Vem behöver uppgiften och varför?

## Voice

Start with a decision someone has to make. Name the person, the field and the screen. Show what happened in one example. Say where the check ends.

| Say | Avoid |
| --- | --- |
| Who can see the team leader’s phone number? | Who controls your data journey? |
| The compiler stops this change. | Your data can never leak. |
| You decide whether the purpose is lawful. | Compliance built in. |

## Mark

The logo and how to use it are in [logo](logo/README.md). Keep the pitch out of the mark so the next story can be about a booking or a class.

## Code

Code is shown with the colours in [code](code/README.md). It has pictures that are ready to use.

## The page

The rules are Aquilora's design system: Geist, one colour in a heading, no small capitals above it, no coloured edge on a card, radii of 6, 10 and 16 px, one primary button and links that are underlined before anyone points at them. The page is always light, apart from the top.

The colours are not Aquilora's. They come from the owner's own theme, Aurora Backdrop. The names are the variables in [style.css](style.css).

| Text | Background | Contrast |
| --- | --- | --- |
| `--ink` #141a26 | `--page` #ebeff5 | 15.10 |
| `--quiet` #3b4558 | `--page` #ebeff5 | 8.35 |
| `--link` #127680 | `--page` #ebeff5 | 4.63 |
| `--stop` #a33321 | white | 6.88 |
| `--night` #0d1220 | `--teal` #5ccbd4, the button | 9.74 |
| `--word` #b39af0 | #1b3a4a, the marked code | 5.02 |

The picture at the top is [shimmer.svg](shimmer.svg). Skimra is Swedish for shimmer, so it shows moonlight glittering on dark water, with the waterline of the logo as the surface. The glints light up once when the page opens, and not at all for those who have asked for less motion. They are visible without the animation too.

## Reviewing the page

Open [index.html](index.html) directly. It takes the font from `../runtime`, so copy the three Geist files and their licence along if the page is moved.

The answers on the page are real output. Run `skimra check` on [contacts.skim](contacts.skim). For P006, add the screen Seats from the page to a copy. The [screenshot](schedule.png) shows [work-day](../apps/work-day.skim) with a made-up day.

Check [status](../STATUS.md) and the [known limitations](../README.md#known-limitations) again before using the [launch copy](launch.md).
