import fs from 'fs';
import path from 'path';
import util from 'util';
import { ensureDir, nowIso } from './utils.js';
const MAX_LOG_SIZE_BYTES = 2 * 1024 * 1024;
const MAX_LOG_FILES = 5;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
function formatArg(value) {
    if (typeof value === 'string') {
        return value;
    }
    return util.inspect(value, {
        depth: 6,
        breakLength: 120,
        compact: true,
    });
}
export class AppLogger {
    rootDir;
    logDir;
    logFile;
    scope;
    cleanupTimer;
    constructor(rootDir, scope = 'app') {
        this.rootDir = rootDir;
        this.logDir = path.join(rootDir, 'data', 'logs');
        this.logFile = path.join(this.logDir, 'app.log');
        this.scope = scope;
        this.cleanupTimer = null;
        ensureDir(this.logDir);
    }
    child(scope) {
        const next = new AppLogger(this.rootDir, scope);
        next.logDir = this.logDir;
        next.logFile = this.logFile;
        return next;
    }
    startCleanupLoop() {
        if (this.cleanupTimer) {
            return;
        }
        this.cleanup();
        this.cleanupTimer = setInterval(() => {
            this.cleanup();
        }, CLEANUP_INTERVAL_MS);
        this.cleanupTimer.unref();
    }
    line(level, args) {
        const text = args.map((item) => formatArg(item)).join(' ');
        return `${nowIso()} [${level}] [${this.scope}] ${text}\n`;
    }
    write(level, args) {
        const line = this.line(level, args);
        if (level === 'ERROR') {
            process.stderr.write(line);
        }
        else {
            process.stdout.write(line);
        }
        this.rotateIfNeeded();
        fs.appendFileSync(this.logFile, line, 'utf8');
    }
    info(...args) {
        this.write('INFO', args);
    }
    error(...args) {
        this.write('ERROR', args);
    }
    rotateIfNeeded() {
        if (!fs.existsSync(this.logFile)) {
            return;
        }
        const stat = fs.statSync(this.logFile);
        if (stat.size < MAX_LOG_SIZE_BYTES) {
            return;
        }
        for (let index = MAX_LOG_FILES - 1; index >= 1; index -= 1) {
            const older = `${this.logFile}.${index}`;
            const newer = `${this.logFile}.${index + 1}`;
            if (fs.existsSync(older)) {
                if (index === MAX_LOG_FILES - 1) {
                    fs.rmSync(older, { force: true });
                }
                else {
                    fs.renameSync(older, newer);
                }
            }
        }
        fs.renameSync(this.logFile, `${this.logFile}.1`);
    }
    cleanup() {
        ensureDir(this.logDir);
        const files = fs.readdirSync(this.logDir)
            .filter((name) => name === 'app.log' || /^app\.log\.\d+$/.test(name))
            .sort();
        const rotated = files
            .filter((name) => name !== 'app.log')
            .sort((a, b) => Number(a.split('.').pop()) - Number(b.split('.').pop()));
        while (rotated.length > MAX_LOG_FILES) {
            const oldest = rotated.shift();
            if (oldest) {
                fs.rmSync(path.join(this.logDir, oldest), { force: true });
            }
        }
    }
}
export function createAppLogger(rootDir) {
    const logger = new AppLogger(rootDir);
    logger.startCleanupLoop();
    return logger;
}
