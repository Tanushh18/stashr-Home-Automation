/*
 * "Papa is not out today": a day that differs from a person's usual routine at a place (utils/placeRoutine.js). A day is unusual when
 * the arrival or the leave is far from the usual time: more than 90 minutes, or further than three times the usual spread. Only a
 * routine that is firm enough (REST_MIN_DAYS) counts, so a new routine never causes a false alarm. Pure: tests/routineDeviation.test.js.
 */
const { REST_MIN_DAYS } = require("./placeRoutine");
const FLOOR_MIN = 90;

/**
 * routine: the place's routine for this phone. day: { weekend, arriveMin, leaveMin } (minutes after midnight, leave may pass 1440).
 * -> [{ what: "arrive" | "leave", usual, actual, diffMin }] (empty when the day is as usual or the routine is not firm).
 */
function deviations(routine, day) {
    if (!routine || !day) return [];
    const part = day.weekend ? routine.weekend : routine.weekday;
    if (!part || part.days < REST_MIN_DAYS) return [];
    const out = [];
    const check = (what, usualObj, actual) => {
        if (!usualObj || !Number.isFinite(actual)) return;
        const diff = Math.round(actual - usualObj.at);
        const limit = Math.max(FLOOR_MIN, 3 * (usualObj.spread || 0));
        if (Math.abs(diff) > limit) out.push({ what, usual: usualObj.at, actual: Math.round(actual), diffMin: diff });
    };
    check("arrive", part.arrive, day.arriveMin);
    check("leave", part.leave, day.leaveMin);
    return out;
}

/** "arrived 2 h later than usual" in words. */
function sentence(d) {
    const h = Math.floor(Math.abs(d.diffMin) / 60), m = Math.abs(d.diffMin) % 60;
    const by = h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
    const when = d.what === "arrive" ? "arrived" : "left";
    return `${when} ${by} ${d.diffMin > 0 ? "later" : "earlier"} than usual`;
}

module.exports = { deviations, sentence, FLOOR_MIN };
