# Session 5705 — Back in the week, on a Saturday

`e2e/back-to-your-place.spec.ts` "Week, and the week before opens at its top" made `main` red after #8357, which it has nothing to do with.

- The test centres the week's Saturday and clicks its heading. When Saturday is today it holds the seed's notes too and is taller than the view, so the heading stood under the week's sticky title. Playwright then scrolls the view before it clicks; where the app saw that scroll in time, Back rightly returned to the new place, 310 px from the one the test had read.
- It centres the heading now.
