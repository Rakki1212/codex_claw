import { execFileSync } from 'child_process';
import path from 'path';
import { ensureDir } from './utils.js';
const SQLITE_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
function sqlValue(value) {
    if (value === null || value === undefined)
        return 'NULL';
    if (typeof value === 'number')
        return Number.isFinite(value) ? String(value) : 'NULL';
    if (typeof value === 'boolean')
        return value ? '1' : '0';
    return `'${String(value).replaceAll("'", "''")}'`;
}
export class SQLiteDatabase {
    dbFile;
    constructor(dbFile) {
        this.dbFile = dbFile;
        ensureDir(path.dirname(dbFile));
        this.exec('PRAGMA journal_mode = WAL');
        this.exec('PRAGMA foreign_keys = ON');
        this.execBatch([
            `CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        model TEXT NOT NULL,
        sandbox TEXT NOT NULL,
        approval_policy TEXT NOT NULL,
        developer_instructions TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        thread_id TEXT,
        current_turn_id TEXT,
        status TEXT NOT NULL,
        draft_assistant_text TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS im_channels (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT NOT NULL,
        status TEXT NOT NULL,
        last_error TEXT,
        cursor TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS im_bindings (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES im_channels(id) ON DELETE CASCADE,
        external_chat_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        last_incoming_update_id INTEGER,
        last_outgoing_message_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(channel_id, external_chat_id)
      )`,
            `CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        cron TEXT NOT NULL,
        timezone TEXT NOT NULL,
        status TEXT NOT NULL,
        missed_run_policy TEXT NOT NULL DEFAULT 'run_once',
        last_run_at TEXT,
        next_run_at TEXT,
        last_error TEXT,
        active_run_id TEXT,
        locked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
            `CREATE TABLE IF NOT EXISTS scheduled_task_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        source_message_id TEXT,
        turn_id TEXT,
        trigger_source TEXT NOT NULL,
        scheduled_for TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        detail TEXT,
        error TEXT,
        conversation_status TEXT,
        conversation_completed_at TEXT,
        conversation_error TEXT
      )`,
            `CREATE TABLE IF NOT EXISTS queued_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
        ]);
        this.ensureColumn('scheduled_tasks', 'missed_run_policy', "TEXT NOT NULL DEFAULT 'run_once'");
        this.ensureColumn('scheduled_tasks', 'active_run_id', 'TEXT');
        this.ensureColumn('scheduled_tasks', 'locked_at', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'conversation_id', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'source_message_id', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'turn_id', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'conversation_status', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'conversation_completed_at', 'TEXT');
        this.ensureColumn('scheduled_task_runs', 'conversation_error', 'TEXT');
    }
    exec(sql) {
        execFileSync('sqlite3', ['-cmd', 'PRAGMA foreign_keys = ON', this.dbFile], {
            encoding: 'utf8',
            input: `${sql}\n`,
            maxBuffer: SQLITE_MAX_BUFFER_BYTES,
        });
    }
    execBatch(statements) {
        this.exec(`BEGIN;\n${statements.join(';\n')};\nCOMMIT;`);
    }
    query(sql) {
        const output = execFileSync('sqlite3', ['-cmd', 'PRAGMA foreign_keys = ON', '-json', this.dbFile], {
            encoding: 'utf8',
            input: `${sql}\n`,
            maxBuffer: SQLITE_MAX_BUFFER_BYTES,
        }).trim();
        return output ? JSON.parse(output) : [];
    }
    scalar(sql) {
        const rows = this.query(sql);
        const first = rows[0];
        if (!first)
            return null;
        return Object.values(first)[0] ?? null;
    }
    value(input) {
        return sqlValue(input);
    }
    hasColumn(tableName, columnName) {
        return this.query(`PRAGMA table_info(${tableName})`).some((row) => row.name === columnName);
    }
    ensureColumn(tableName, columnName, definition) {
        if (this.hasColumn(tableName, columnName)) {
            return;
        }
        this.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    }
}
