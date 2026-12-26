# Session 5315 — a task listed before its date

The last failure of the end-to-end pass with every backend answer up to 300 ms late, left over from [session 5313](session-5313-keys-and-jumps-that-lost-to-a-late-frame.md): `drag-task-dates.spec.ts`, "through the calendar". The Today tab took a task that is due today.

The app was right. The test creates a task and then gives it its dates, and the list could still show it as first read, under *No date*, from where Today does take it. The test now waits for the last thing it set up to be listed. It failed 5 of 60 runs before and none of 60 after.

Also from the review of #7898: the scroll restore and the jump that follows its target share one limit on how long they wait for content.
