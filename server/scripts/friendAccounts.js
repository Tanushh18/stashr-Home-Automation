/* Makes the two logins of /jobs/apply once. Passwords come from the environment, never from the code:
 *   FRIEND_USER=.. FRIEND_PASS=.. ADMIN_USER=.. ADMIN_PASS=.. node scripts/friendAccounts.js            */
require("dotenv").config({ path: require("path").join(__dirname, "..", "config.env"), quiet: true });
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const Account = require("../models/friendAccount");

(async () => {
    await mongoose.connect(process.env.MONGO_URL);
    for (const [user, pass, role] of [[process.env.FRIEND_USER, process.env.FRIEND_PASS, "friend"], [process.env.ADMIN_USER, process.env.ADMIN_PASS, "admin"]]) {
        if (!user || !pass) continue;
        const r = await Account.updateOne({ username: user }, { $setOnInsert: { username: user, passHash: await bcrypt.hash(pass, 10), role, mustChange: role === "friend" } }, { upsert: true });
        console.log(role, user, r.upsertedCount ? "made" : "already there (password unchanged)");
    }
    await mongoose.disconnect();
})();
