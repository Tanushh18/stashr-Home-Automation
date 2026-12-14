"use strict";

/** Separate scheduled lead follow-ups from ordinary reminders, including records created before purpose was stored. */
function reminderTypeOf(reminder) {
    if (reminder && reminder.purpose === "lead-follow-up") return "follow-up";
    const legacyFollowUp = reminder && reminder.via === "leads-app" && reminder.contact === "shineone" && (
        !!reminder.digestMonth || (reminder.kind === "task" && !!reminder.leadId && /^follow up:/i.test(String(reminder.title || "")))
    );
    return legacyFollowUp ? "follow-up" : "reminder";
}

module.exports = { reminderTypeOf };
