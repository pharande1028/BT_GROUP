"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function openStorage(directory) {
    fs.mkdirSync(directory, { recursive: true });
    const db = new DatabaseSync(path.join(directory, "balaji.sqlite"));
    db.exec(`
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY, value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS credentials (
            scope TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS members (
            id TEXT PRIMARY KEY, branch TEXT NOT NULL, phone TEXT NOT NULL, record TEXT NOT NULL,
            UNIQUE (branch, phone)
        );
        CREATE TABLE IF NOT EXISTS bills (
            id TEXT PRIMARY KEY, branch TEXT NOT NULL, member_id TEXT NOT NULL
                REFERENCES members(id) ON DELETE CASCADE, record TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS bills_branch ON bills(branch);
        CREATE INDEX IF NOT EXISTS bills_member ON bills(member_id);
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, scope TEXT NOT NULL,
            role TEXT NOT NULL, name TEXT NOT NULL, branch TEXT, expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_scope ON sessions(scope, expires_at);
        CREATE TABLE IF NOT EXISTS login_history (
            id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL
        );
    `);
    return db;
}

function transaction(db, action) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = action();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

module.exports = { openStorage, transaction };
