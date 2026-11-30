# Never replace DOM under a finger

**What happened.** A control card was rebuilt with `replaceChildren` whenever a live value changed. To avoid rebuilding during a slider drag, the card held its repaint while any pointer was down inside it and caught up on pointerup with a 0 ms timer. On a phone every button in the card then showed its pressed/hover style and did nothing: a touch tap's click is produced by the gesture recogniser a task or more after pointerup, the timer ran first, and the button under the finger had been replaced. A mouse click is dispatched in the same task as mouseup, and `el.click()` sends no pointer events at all, so every desktop and DOM-emulator test stayed green.

**Lesson.** Build a control once per selection and patch it in place (`set`, `update`); rebuild only from a click handler, after the click has landed. A live value for a control that is being dragged waits for the release instead of moving the thumb under the finger. A card-wide "pointer is down" hold is a band-aid around replacement, not a fix.

**Smell or Check.** `replaceChildren`/`innerHTML` on a container that holds buttons, driven by a live feed. Check: run the fuzz in both input modes; the touch pass arms a capture-phase recorder per pressed control and fails with "tap lost: control replaced between pointerdown and click" when the pointerdown reached a control and its click did not.

Fed: P33. See `lib/testing/tap-fuzz.mjs` and `bin/tap-fuzz.mjs`.
