"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { openStorage, transaction } = require("./storage");

const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || "127.0.0.1";
const FRONTEND_DIR = path.resolve(__dirname, "..", "BT Tiles");
const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(__dirname, "data");
const LOGIN_LOG = path.join(DATA_DIR, "branch-logins.jsonl");

const BRANCHES = [
    "Ichalkaranji",
    "Sangli",
    "Belgavi (SBT)",
    "Belgavi (TBT)",
    "Athani",
    "Sangola",
    "Karad"
];
const OCCUPATIONS = ["Contractor", "Engineer", "Mistri"];
const SESSION_SECONDS = 8 * 60 * 60;
const ADMIN_SESSION_LIMIT = 5;
const MANAGER_SESSION_LIMIT = 4;
const COOKIE_NAME = "bt_session";

/* ---------- Storage ---------- */

const dataRelativeToFrontend = path.relative(FRONTEND_DIR, DATA_DIR);
if (!dataRelativeToFrontend || (!dataRelativeToFrontend.startsWith(".." + path.sep) &&
    dataRelativeToFrontend !== ".." && !path.isAbsolute(dataRelativeToFrontend))) {
    throw new Error("DATA_DIR must be outside the public frontend directory.");
}
const db = openStorage(DATA_DIR);
const getCredential = db.prepare("SELECT salt, hash FROM credentials WHERE scope = ?");
const setCredential = db.prepare("INSERT OR REPLACE INTO credentials (scope, salt, hash) VALUES (?, ?, ?)");
const insertMember = db.prepare("INSERT INTO members (id, branch, phone, record) VALUES (?, ?, ?, ?)");
const insertBill = db.prepare("INSERT INTO bills (id, branch, member_id, record) VALUES (?, ?, ?, ?)");
const auditFields = "timestamp, branch, name";
const allLogins = db.prepare(`SELECT ${auditFields} FROM login_history ORDER BY id`);

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(password, salt, 32).toString("hex");
    return { salt, hash };
}

function verifyPassword(password, record) {
    if (!record || typeof password !== "string") return false;
    const expected = Buffer.from(record.hash, "hex");
    const actual = crypto.scryptSync(password, record.salt, 32);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function readLegacyDb() {
    let raw;
    try {
        raw = fs.readFileSync(path.join(DATA_DIR, "db.json"), "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
    const legacy = JSON.parse(raw);
    if (!legacy || Array.isArray(legacy) || typeof legacy !== "object") {
        throw new Error("Invalid legacy database.");
    }
    return legacy;
}

function initialCredential(key, existing) {
    if (existing) return existing;
    const password = process.env[key];
    if (!password || password.trim().length < 12 || password.length > 100) {
        throw new Error(`Set ${key} to a password between 12 and 100 characters before first startup.`);
    }
    return hashPassword(password);
}

transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'legacy_imported'").get()) {
        const legacy = readLegacyDb();
        const admin = initialCredential("ADMIN_PASSWORD", legacy.adminPassword);
        setCredential.run("admin", admin.salt, admin.hash);
        for (const branch of BRANCHES) {
            const key = "BRANCH_PASSWORD_" + branch.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/_$/, "");
            const credential = initialCredential(key, legacy.branchPasswords?.[branch]);
            setCredential.run(branch, credential.salt, credential.hash);
        }
        for (const member of legacy.members ?? []) {
            insertMember.run(member.id, member.branch, member.phone, JSON.stringify(member));
        }
        // Legacy bills were stored newest first; keep that order when reading SQLite.
        for (const bill of (legacy.bills ?? []).slice().reverse()) {
            insertBill.run(bill.id, bill.branch, bill.memberId, JSON.stringify(bill));
        }
        db.exec("INSERT INTO settings VALUES ('legacy_imported', '1')");
    }
});

function loginLogLine(entry) {
    return JSON.stringify(entry) + "\n";
}

function rebuildLoginLog() {
    const tmp = LOGIN_LOG + ".tmp";
    fs.writeFileSync(tmp, allLogins.all().map(loginLogLine).join(""), { mode: 0o600 });
    fs.renameSync(tmp, LOGIN_LOG);
}

rebuildLoginLog();

/* ---------- Sessions ---------- */

const getSession = db.prepare(
    "SELECT token_hash, role, name, branch FROM sessions WHERE token_hash = ? AND expires_at > ?"
);
const deleteSession = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
const countSessions = db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE scope = ?");
const deleteExpired = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
const insertSession = db.prepare(
    "INSERT INTO sessions (token_hash, scope, role, name, branch, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
);
const insertLogin = db.prepare("INSERT INTO login_history (timestamp, branch, name) VALUES (?, ?, ?)");

function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function readSession(token) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token || "")) return null;
    return getSession.get(hashToken(token), Date.now()) || null;
}

function startSession(ctx, role, name, branch) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    const isAdmin = role === "admin";
    const scope = isAdmin ? "admin" : JSON.stringify([branch, name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()]);
    const logEntry = isAdmin ? null : { timestamp: new Date(now).toISOString(), branch, name };

    transaction(db, () => {
        deleteExpired.run(now);
        // Signing in again in the same browser replaces its current session.
        if (ctx.session) deleteSession.run(ctx.session.token_hash);
        if (countSessions.get(scope).count >= (isAdmin ? ADMIN_SESSION_LIMIT : MANAGER_SESSION_LIMIT)) {
            throw new HttpError(409, isAdmin
                ? "All five admin sessions are in use. Log out on another device or wait for a session to expire."
                : "This manager name already has four active sessions for this branch. Log out on another device or wait for a session to expire.");
        }
        insertSession.run(hashToken(token), scope, role, name, branch, now + SESSION_SECONDS * 1000);
        if (logEntry) insertLogin.run(logEntry.timestamp, logEntry.branch, logEntry.name);
    });
    if (logEntry) {
        try {
            fs.appendFileSync(LOGIN_LOG, loginLogLine(logEntry), { mode: 0o600 });
        } catch (error) {
            console.error("Could not append branch login log; the entry is saved in SQLite.", error);
        }
    }
    return {
        body: { role, name, branch },
        headers: { "Set-Cookie": sessionCookie(token, SESSION_SECONDS) }
    };
}

function record(row) {
    return JSON.parse(row.record);
}

function getMember(branch, id) {
    return db.prepare("SELECT record FROM members WHERE branch = ? AND id = ?").get(branch, id);
}

function sessionCookie(token, maxAge) {
    const secure = process.env.SECURE_COOKIES === "1" ? "; Secure" : "";
    return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

function parseCookies(header) {
    const cookies = Object.create(null);
    String(header || "").split(";").forEach(part => {
        const index = part.indexOf("=");
        if (index > 0) cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    });
    return cookies;
}

/* ---------- Helpers ---------- */

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function sendJson(res, status, data, headers = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...headers
    });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", chunk => {
            size += chunk.length;
            if (size > 100 * 1024) {
                reject(new HttpError(413, "Request body too large."));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (chunks.length === 0) return resolve({});
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                resolve(parsed && typeof parsed === "object" ? parsed : {});
            } catch (error) {
                reject(new HttpError(400, "Invalid JSON body."));
            }
        });
        req.on("error", reject);
    });
}

function text(value, max) {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// Throttle repeated failed logins per client IP.
const failedLogins = new Map();
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

function checkThrottle(ip) {
    const entry = failedLogins.get(ip);
    if (entry && Date.now() - entry.start < FAILURE_WINDOW_MS && entry.count >= MAX_FAILURES) {
        throw new HttpError(429, "Too many failed login attempts. Please try again later.");
    }
}

function recordFailure(ip) {
    const entry = failedLogins.get(ip);
    if (!entry || Date.now() - entry.start >= FAILURE_WINDOW_MS) {
        failedLogins.set(ip, { start: Date.now(), count: 1 });
    } else {
        entry.count += 1;
    }
}

function requireSession(ctx, role) {
    if (!ctx.session) throw new HttpError(401, "Please log in to continue.");
    if (role && ctx.session.role !== role) throw new HttpError(403, "Access denied.");
    return ctx.session;
}

function requireBranch(ctx) {
    const session = requireSession(ctx);
    if (!session.branch) throw new HttpError(400, "No branch selected.");
    return session.branch;
}

/* ---------- API routes ---------- */

const routes = [];

function route(method, pattern, handler) {
    routes.push({ method, pattern: new RegExp("^" + pattern + "$"), handler });
}

route("POST", "/api/login/admin", async ctx => {
    checkThrottle(ctx.ip);
    const name = text(ctx.body.name, 60);
    const password = typeof ctx.body.password === "string" ? ctx.body.password : "";

    if (!name || !password) throw new HttpError(400, "Please enter your admin name and password.");
    if (!verifyPassword(password, getCredential.get("admin"))) {
        recordFailure(ctx.ip);
        throw new HttpError(401, "Incorrect admin password. Please try again.");
    }

    return startSession(ctx, "admin", name, null);
});

route("POST", "/api/login/user", async ctx => {
    checkThrottle(ctx.ip);
    const username = text(ctx.body.username, 60);
    const branch = text(ctx.body.branch, 60);
    const password = typeof ctx.body.password === "string" ? ctx.body.password : "";

    if (!username || !password) throw new HttpError(400, "Please enter your username and password.");
    if (!BRANCHES.includes(branch)) throw new HttpError(400, "Please select a valid branch.");
    if (!verifyPassword(password, getCredential.get(branch))) {
        recordFailure(ctx.ip);
        throw new HttpError(401, "Incorrect password. Please check your password and try again.");
    }

    return startSession(ctx, "user", username, branch);
});

route("POST", "/api/logout", async ctx => {
    if (ctx.session) deleteSession.run(ctx.session.token_hash);
    return {
        body: { ok: true },
        headers: { "Set-Cookie": sessionCookie("", 0) }
    };
});

route("GET", "/api/me", async ctx => {
    const session = requireSession(ctx);
    return { role: session.role, name: session.name, branch: session.branch };
});

route("GET", "/api/branches", async ctx => {
    requireSession(ctx);
    return BRANCHES;
});

route("POST", "/api/admin/select-branch", async ctx => {
    const session = requireSession(ctx, "admin");
    const branch = text(ctx.body.branch, 60);
    if (!BRANCHES.includes(branch)) throw new HttpError(400, "Invalid branch selected.");

    db.prepare("UPDATE sessions SET branch = ? WHERE token_hash = ?").run(branch, session.token_hash);
    return { role: "admin", name: session.name, branch };
});

route("GET", "/api/admin/login-history", async ctx => {
    requireSession(ctx, "admin");
    return db.prepare(`SELECT ${auditFields} FROM login_history ORDER BY id DESC LIMIT 100`).all();
});

route("GET", "/api/admin/login-history/download", async ctx => {
    requireSession(ctx, "admin");
    return { download: allLogins.all().map(loginLogLine).join("") };
});

route("POST", "/api/admin/password", async ctx => {
    requireSession(ctx, "admin");
    checkThrottle(ctx.ip);
    const current = typeof ctx.body.currentPassword === "string" ? ctx.body.currentPassword : "";
    const next = typeof ctx.body.newPassword === "string" ? ctx.body.newPassword : "";

    if (!current) throw new HttpError(400, "Enter your current password.");
    if (next.trim().length < 12 || next.length > 100) {
        throw new HttpError(400, "New password must contain 12 to 100 characters.");
    }
    if (next === current) throw new HttpError(400, "New password must be different from current password.");

    transaction(db, () => {
        if (!verifyPassword(current, getCredential.get("admin"))) {
            recordFailure(ctx.ip);
            throw new HttpError(400, "Current password is incorrect.");
        }
        const credential = hashPassword(next);
        setCredential.run("admin", credential.salt, credential.hash);
        db.exec("DELETE FROM sessions WHERE role = 'admin'");
    });

    return {
        body: { ok: true },
        headers: { "Set-Cookie": sessionCookie("", 0) }
    };
});

route("POST", "/api/admin/branch-password", async ctx => {
    requireSession(ctx, "admin");
    const branch = text(ctx.body.branch, 60);
    const current = typeof ctx.body.currentPassword === "string" ? ctx.body.currentPassword : "";
    const next = typeof ctx.body.newPassword === "string" ? ctx.body.newPassword : "";

    if (!BRANCHES.includes(branch)) throw new HttpError(400, "Invalid branch selected.");
    if (!current || !next) throw new HttpError(400, "Please fill in all password fields.");
    if (!verifyPassword(current, getCredential.get(branch))) {
        throw new HttpError(400, "Current password is incorrect.");
    }
    if (next.length < 6) throw new HttpError(400, "New password must contain at least 6 characters.");
    if (next.length > 100) throw new HttpError(400, "New password is too long.");
    if (next === current) throw new HttpError(400, "New password must be different from current password.");

    const credential = hashPassword(next);
    setCredential.run(branch, credential.salt, credential.hash);
    return { ok: true };
});

route("POST", "/api/admin/reset", async ctx => {
    requireSession(ctx, "admin");
    if (ctx.body.confirmReset !== true) throw new HttpError(400, "Confirm the database reset before proceeding.");
    db.exec("DELETE FROM members");
    return { ok: true };
});

route("GET", "/api/members", async ctx => {
    const branch = requireBranch(ctx);
    return db.prepare("SELECT record FROM members WHERE branch = ? ORDER BY rowid").all(branch).map(record);
});

route("GET", "/api/members/([^/]+)", async ctx => {
    const branch = requireBranch(ctx);
    const member = getMember(branch, ctx.params[0]);
    if (!member) throw new HttpError(404, "Member not found.");
    return record(member);
});

route("POST", "/api/members", async ctx => {
    const branch = requireBranch(ctx);
    const session = ctx.session;

    const name = text(ctx.body.name, 100);
    const phone = text(ctx.body.phone, 10);
    const address = text(ctx.body.address, 500);
    const occupation = text(ctx.body.occupation, 20);

    if (!name || !address) throw new HttpError(400, "Name and address are required.");
    if (!/^[6-9][0-9]{9}$/.test(phone)) {
        throw new HttpError(400, "Enter a valid 10-digit mobile number.");
    }
    if (!OCCUPATIONS.includes(occupation)) throw new HttpError(400, "Please select a valid occupation.");
    const member = {
        id: "MEM-" + crypto.randomUUID(),
        name,
        phone,
        address,
        occupation,
        branch,
        registeredBy: session.name,
        registrationDate: new Date().toISOString()
    };

    const result = db.prepare(
        "INSERT INTO members (id, branch, phone, record) VALUES (?, ?, ?, ?) ON CONFLICT(branch, phone) DO NOTHING"
    ).run(member.id, branch, phone, JSON.stringify(member));
    if (!result.changes) throw new HttpError(409, "A member with this phone number is already registered.");
    return { status: 201, body: member };
});

route("DELETE", "/api/members/([^/]+)", async ctx => {
    const branch = requireBranch(ctx);
    const id = ctx.params[0];
    return transaction(db, () => {
        const { count } = db.prepare("SELECT COUNT(*) AS count FROM bills WHERE member_id = ?").get(id);
        const result = db.prepare("DELETE FROM members WHERE id = ? AND branch = ?").run(id, branch);
        if (!result.changes) throw new HttpError(404, "Member not found.");
        return { ok: true, deletedBills: count };
    });
});

route("GET", "/api/bills", async ctx => {
    const branch = requireBranch(ctx);
    return db.prepare("SELECT record FROM bills WHERE branch = ? ORDER BY rowid DESC").all(branch).map(record);
});

function billDetails(body) {
    const date = typeof body.date === "string" ? body.date.trim() : "";
    const site = text(body.site, 100);
    const amount = Math.round(Number(body.amount) * 100) / 100;
    const parsed = new Date(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== date) {
        throw new HttpError(400, "Please enter a valid date.");
    }
    if (!site) throw new HttpError(400, "Please enter the site name.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) {
        throw new HttpError(400, "Please enter a valid amount.");
    }
    return { date, site, amount };
}

route("POST", "/api/bills", async ctx => {
    const branch = requireBranch(ctx);
    const memberId = text(ctx.body.memberId, 80);
    const row = getMember(branch, memberId);
    if (!row) throw new HttpError(404, "Member not found.");
    const member = record(row);

    const bill = {
        id: "BILL-" + crypto.randomUUID(),
        memberId: member.id,
        name: member.name,
        phone: member.phone,
        ...billDetails(ctx.body),
        branch,
        createdBy: ctx.session.name,
        createdAt: new Date().toISOString()
    };

    insertBill.run(bill.id, branch, memberId, JSON.stringify(bill));
    return { status: 201, body: bill };
});

route("PUT", "/api/bills/([^/]+)", async ctx => {
    const branch = requireBranch(ctx);
    const id = ctx.params[0];
    return transaction(db, () => {
        const row = db.prepare("SELECT record FROM bills WHERE id = ? AND branch = ?").get(id, branch);
        if (!row) throw new HttpError(404, "Bill not found.");
        const bill = { ...record(row), ...billDetails(ctx.body) };
        db.prepare("UPDATE bills SET record = ? WHERE id = ? AND branch = ?")
            .run(JSON.stringify(bill), id, branch);
        return bill;
    });
});

async function handleApi(req, res, pathname) {
    const method = req.method;

    if (method !== "GET" && method !== "HEAD") {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) {
            throw new HttpError(403, "Cross-origin request blocked.");
        }
    }

    for (const entry of routes) {
        if (entry.method !== method) continue;
        const match = entry.pattern.exec(pathname);
        if (!match) continue;

        const body = method === "POST" || method === "PUT" ? await readBody(req) : {};
        const cookies = parseCookies(req.headers.cookie);
        const ctx = {
            ip: req.socket.remoteAddress || "unknown",
            session: readSession(cookies[COOKIE_NAME]),
            params: match.slice(1).map(decodeURIComponent),
            body
        };

        const result = await entry.handler(ctx);
        if (result && result.download !== undefined) {
            res.writeHead(200, {
                "Content-Type": "application/x-ndjson; charset=utf-8",
                "Content-Disposition": 'attachment; filename="branch-logins.jsonl"',
                "Cache-Control": "no-store"
            });
            return res.end(result.download);
        }
        if (result && result.body !== undefined) {
            return sendJson(res, result.status || 200, result.body, result.headers);
        }
        return sendJson(res, 200, result);
    }

    throw new HttpError(404, "API endpoint not found.");
}

/* ---------- Static files ---------- */

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon"
};

// Page links mix cases (home.html / Home.html), so match file names case-insensitively.
function resolveStaticFile(pathname) {
    const relative = pathname === "/" ? "/login.html" : pathname;
    const target = path.resolve(FRONTEND_DIR, "." + relative);

    if (target !== FRONTEND_DIR && !target.startsWith(FRONTEND_DIR + path.sep)) return null;
    if (path.basename(target).startsWith(".")) return null;

    const directory = path.dirname(target);
    try {
        const wanted = path.basename(target).toLowerCase();
        const found = fs.readdirSync(directory, { withFileTypes: true })
            .find(entry => entry.isFile() && entry.name.toLowerCase() === wanted);
        return found ? path.join(directory, found.name) : null;
    } catch (error) {
        return null;
    }
}

function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" });
        return res.end();
    }

    const file = resolveStaticFile(pathname);
    if (!file) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Not found");
    }

    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "no-cache"
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
}

/* ---------- Server ---------- */

const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");

    try {
        const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);

        if (pathname.startsWith("/api/")) {
            await handleApi(req, res, pathname);
        } else {
            serveStatic(req, res, pathname);
        }
    } catch (error) {
        if (res.headersSent) return res.end();
        if (error instanceof HttpError) {
            return sendJson(res, error.status, { error: error.message });
        }
        console.error(error);
        sendJson(res, 500, { error: "Internal server error." });
    }
});

if (require.main === module) {
    server.listen(PORT, HOST, () => {
        console.log(`Balaji Group server running on ${HOST}:${PORT}`);
    });
}

module.exports = server;
