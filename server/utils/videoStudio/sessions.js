const path = require("path");
const fs = require("fs");
const files = require("./files");

const DEFAULTS = {
    aspect: "9:16", animation: "ken_burns", duration: "30", resolution: 1080, fps: 30, quality: "balanced",
    start: 0, end: 0, volume: 100, loop: true, normalize: true, fadeIn: true, fadeOut: true, grade: false, vignette: false
};

/** The inputs of one not-yet-submitted video of one user. */
function createSessions({ store, dirs }) {
    const dirOf = (userId, s) => path.join(dirs.uploads, `s-${userId}-${s.id}`);
    return {
        get(userId) {
            const u = store.user(userId);
            if (!u.session) u.session = { id: files.id(), images: [], audio: null, youtube: null, settings: { ...DEFAULTS, ...u.defaults }, awaiting: null, wizard: 0 };
            u.session.touchedAt = Date.now();
            return u.session;
        },
        dir(userId) { const d = dirOf(userId, this.get(userId)); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; },
        async reset(userId) {
            const u = store.user(userId);
            if (u.session) await files.remove(dirOf(userId, u.session));
            u.session = null; store.save();
        }
    };
}

module.exports = { createSessions, DEFAULTS };
