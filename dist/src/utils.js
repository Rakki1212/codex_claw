import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
export function nowIso() {
    return new Date().toISOString();
}
export function ensureDir(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true });
}
export function readJson(filePath, fallback) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
    catch {
        return fallback;
    }
}
export function writeJson(filePath, value) {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(tmpPath, filePath);
}
export function makeId(prefix) {
    return `${prefix}_${crypto.randomUUID()}`;
}
export function safeSlug(input) {
    return input
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'workspace';
}
export function defaultConversationTitle(text) {
    return text.trim().slice(0, 48) || 'New Conversation';
}
export function decodeBase64(value) {
    return Buffer.from(value, 'base64').toString('utf8');
}
export function resolveInside(rootDir, child) {
    const resolved = path.resolve(rootDir, child);
    const root = path.resolve(rootDir);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
        throw new Error('Path escapes workspace root');
    }
    return resolved;
}
