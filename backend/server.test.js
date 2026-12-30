"use strict";

const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { randomBytes, scryptSync } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { test } = require("node:test");

const run = promisify(execFile);
const adminPassword = randomBytes(16).toString("hex");
const branchPassword = randomBytes(16).toString("hex");

function credential(password) {
    const salt = randomBytes(16).toString("hex");
    return { salt, hash: scryptSync(password, salt, 32).toString("hex") };
}

async function fixture(t, legacy = {}) {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "balaji-test-"));
    fs.writeFileSync(path.join(data, "db.json"), JSON.stringify({
        adminPassword: credential(adminPassword),
        branchPasswords: Object.fromEntries([
            "Ichalkaranji", "Sangli", "Belgavi (SBT)", "Belgavi (TBT)", "Athani", "Sangola", "Karad"
        ].map(branch => [branch, credential(branchPassword)])),
        ...legacy
    }));
    let child;
    let base;
    const env = { ...process.env, DATA_DIR: data, ADMIN_PASSWORD: adminPassword, SECURE_COOKIES: "" };

    async function stop() {
        if (child && child.exitCode === null && child.signalCode === null) {
            const exited = once(child, "exit");
            child.kill();
            await exited;
        }
    }

    t.after(async () => {
        await stop();
        fs.rmSync(data, { recursive: true, force: true });
    });

    async function start() {
        child = spawn(process.execPath, ["-e",
            "const app = require('./server'); app.listen(0, '127.0.0.1', () => console.log(app.address().port));"
        ], { cwd: __dirname, env, stdio: ["ignore", "pipe", "inherit"] });
        const port = await new Promise((resolve, reject) => {
            child.stdout.once("data", data => resolve(Number(data.toString().trim())));
            child.once("error", reject);
            child.once("exit", code => reject(new Error(`Test server stopped with code ${code}`)));
        });
        base = `http://127.0.0.1:${port}`;
    }

    async function request(url, { method = "GET", cookie, body, status = 200 } = {}) {
        const response = await fetch(base + url, {
            method,
            headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
            body: body && JSON.stringify(body)
        });
        const content = await response.text();
        assert.equal(response.status, status, `${method} ${url}: ${content}`);
        return {
            body: response.headers.get("Content-Type")?.startsWith("application/json")
                ? JSON.parse(content) : content,
            cookie: response.headers.get("Set-Cookie")?.split(";")[0],
            headers: response.headers
        };
    }

    await start();
    return {
        request,
        admin: (name, status = 200, cookie) => request("/api/login/admin", {
            method: "POST", body: { name, password: adminPassword }, status, cookie
        }),
        manager: (username, branch = "Sangli", status = 200) => request("/api/login/user", {
            method: "POST", body: { username, branch, password: branchPassword }, status
        }),
        logout: cookie => request("/api/logout", { method: "POST", cookie }),
        log: () => fs.readFileSync(path.join(data, "branch-logins.jsonl"), "utf8"),
        async restart() { await stop(); await start(); },
        async expireSessions() {
            await run(process.execPath, ["-e",
                "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); db.exec('UPDATE sessions SET expires_at = 0')",
                path.join(data, "balaji.sqlite")]);
        }
    };
}

test("five concurrent admin sessions total, with replacement, logout and expiry", async t => {
    const app = await fixture(t);
    await app.request("/api/me", { status: 401 });
    const admins = await Promise.all(Array.from({ length: 5 }, (_, i) => app.admin(`Admin ${i}`)));
    await app.admin("Sixth admin", 409);
    const replacement = await app.admin("Admin 0", 200, admins[0].cookie);
    await app.request("/api/me", { cookie: admins[0].cookie, status: 401 });
    await app.request("/api/admin/select-branch", {
        method: "POST", body: { branch: "Sangli" }, cookie: replacement.cookie
    });
    await app.admin("Still full", 409);
    await app.restart();
    assert.equal((await app.request("/api/me", { cookie: replacement.cookie })).body.branch, "Sangli");
    await app.logout(admins[1].cookie);
    await app.request("/api/me", { cookie: admins[1].cookie, status: 401 });
    await app.admin("New admin");
    await app.expireSessions();
    await app.admin("After expiry");
});

test("admin password change requires the current password, revokes admin sessions, and survives restart", async t => {
    const app = await fixture(t);
    const { cookie } = await app.admin("Admin");
    const otherAdmin = await app.admin("Second admin");
    const manager = await app.manager("Branch manager");
    const newPassword = randomBytes(16).toString("hex");
    const body = { currentPassword: adminPassword, newPassword };
    const change = (cookie, body, status = 200) =>
        app.request("/api/admin/password", { method: "POST", cookie, body, status });

    await change(undefined, body, 401);
    await change(manager.cookie, body, 403);
    await change(cookie, { ...body, currentPassword: newPassword }, 400);
    await change(cookie, { ...body, newPassword: "too short" }, 400);
    await change(cookie, { ...body, newPassword: adminPassword }, 400);
    const result = await change(cookie, body);
    assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
    await app.request("/api/me", { cookie, status: 401 });
    await app.request("/api/me", { cookie: otherAdmin.cookie, status: 401 });
    await app.request("/api/me", { cookie: manager.cookie });

    await app.restart();
    await app.admin("Admin", 401);
    await app.request("/api/login/admin", {
        method: "POST", body: { name: "Admin", password: newPassword }
    });
});

test("four sign-ins per branch and manager, with an admin-only persistent audit", async t => {
    const app = await fixture(t);
    const first = await app.manager("Test Manager");
    await Promise.all(["TEST MANAGER", "test manager", "Test  Manager"].map(name => app.manager(name)));
    await app.manager("test manager", "Sangli", 409);
    await app.manager("Test Manager", "Karad");
    await app.manager("Other Manager");
    await app.request("/api/login/user", {
        method: "POST", body: { username: "Failed Manager", branch: "Sangli", password: "Incorrect" }, status: 401
    });
    const history = "/api/admin/login-history";
    await app.request(history, { status: 401 });
    await app.request(history, { cookie: first.cookie, status: 403 });
    await app.request(history + "/download", { cookie: first.cookie, status: 403 });
    await app.logout(first.cookie);
    await app.manager("Test Manager");
    const { cookie } = await app.admin("Auditor");
    await app.restart();
    const { body: entries } = await app.request(history, { cookie });
    assert.equal(entries.length, 7);
    assert.deepEqual(entries.at(0), { timestamp: entries.at(0).timestamp, branch: "Sangli", name: "Test Manager" });
    assert.ok(Number.isFinite(Date.parse(entries.at(0).timestamp)));
    assert.equal(entries.filter(entry => entry.branch === "Karad").length, 1);
    const download = await app.request(history + "/download", { cookie });
    assert.match(download.headers.get("Content-Disposition"), /attachment.*branch-logins\.jsonl/);
    assert.equal(app.log(), download.body);
    assert.deepEqual(download.body.trim().split("\n").map(JSON.parse), entries.slice().reverse());
});

test("confirmed admin reset clears member and bill records in every branch and keeps logins", async t => {
    const members = ["Sangli", "Karad"].map((branch, index) => ({
        id: `member-${index}`, branch, phone: "9876543210"
    }));
    const bills = members.map(({ id, branch }) => ({
        id: `bill-${id}`, memberId: id, branch, amount: 1000
    }));
    const app = await fixture(t, { members, bills });
    const sangli = await app.manager("Manager", "Sangli");
    const karad = await app.manager("Manager", "Karad");
    const admin = await app.admin("Admin");
    const reset = (cookie, body, status) =>
        app.request("/api/admin/reset", { method: "POST", cookie, body, status });
    const confirm = { confirmReset: true };
    await reset(sangli.cookie, confirm, 403);
    await reset(admin.cookie, {}, 400);
    assert.deepEqual((await app.request("/api/members", { cookie: sangli.cookie })).body, [members[0]]);
    assert.deepEqual((await app.request("/api/bills", { cookie: karad.cookie })).body, [bills[1]]);

    await reset(admin.cookie, confirm, 200);
    await app.restart();
    for (const { cookie } of [sangli, karad]) {
        assert.deepEqual((await app.request("/api/members", { cookie })).body, []);
        assert.deepEqual((await app.request("/api/bills", { cookie })).body, []);
    }
    const history = await app.request("/api/admin/login-history", { cookie: admin.cookie });
    assert.equal(history.body.length, 2);
    await app.admin("Admin");
    await app.manager("Manager", "Sangli");
});

test("legacy members and bills migrate once and remain branch-scoped", async t => {
    const member = { id: "legacy-m", branch: "Sangli", phone: "9876543210", name: "Legacy Member" };
    const bill = { id: "legacy-b", memberId: member.id, branch: member.branch, amount: 1000 };
    const app = await fixture(t, { members: [member], bills: [bill] });
    const { cookie } = await app.manager("Sangli manager");
    const other = await app.manager("Karad manager", "Karad");
    assert.deepEqual((await app.request("/api/members", { cookie })).body, [member]);
    assert.deepEqual((await app.request("/api/bills", { cookie })).body, [bill]);
    await app.request(`/api/members/${member.id}`, { cookie: other.cookie, status: 404 });
    await app.request("/api/members", {
        method: "POST", cookie, status: 409,
        body: { name: "Duplicate", phone: member.phone, address: "Test", occupation: "Contractor" }
    });

    const deleted = await app.request(`/api/members/${member.id}`, { method: "DELETE", cookie });
    assert.equal(deleted.body.deletedBills, 1);
    await app.restart();
    assert.deepEqual((await app.request("/api/members", { cookie })).body, []);
    assert.deepEqual((await app.request("/api/bills", { cookie })).body, []);
});

test("editing a bill updates only its purchase details and persists across restart", async t => {
    const app = await fixture(t);
    const { cookie } = await app.manager("Sangli manager");
    const other = await app.manager("Karad manager", "Karad");
    const { body: member } = await app.request("/api/members", {
        method: "POST", cookie, status: 201,
        body: { name: "Bill Member", phone: "9876543210", address: "Test", occupation: "Contractor" }
    });
    const original = { date: "2026-12-01", site: "Original site", amount: 1000 };
    const { body: bill } = await app.request("/api/bills", {
        method: "POST", cookie, status: 201, body: { memberId: member.id, ...original }
    });
    const { body: secondBill } = await app.request("/api/bills", {
        method: "POST", cookie, status: 201, body: { memberId: member.id, ...original, site: "Second site" }
    });
    const billPath = `/api/bills/${bill.id}`;
    const changes = { date: "2026-12-12", site: "Updated site", amount: 1234.56 };
    await app.request(billPath, { method: "PUT", status: 401, body: changes });
    await app.request(billPath, { method: "PUT", cookie: other.cookie, status: 404, body: changes });
    await app.request(billPath, { method: "PUT", cookie, status: 400, body: { ...changes, date: "2026-02-30" } });
    const { body: updated } = await app.request(billPath, {
        method: "PUT", cookie, body: { ...changes, memberId: "not-editable" }
    });
    assert.deepEqual(updated, { ...bill, ...changes });
    await app.restart();
    assert.deepEqual((await app.request("/api/bills", { cookie })).body, [secondBill, updated]);
});
