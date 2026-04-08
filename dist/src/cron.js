const FIELD_LIMITS = [
    { min: 0, max: 59 },
    { min: 0, max: 23 },
    { min: 1, max: 31 },
    { min: 1, max: 12 },
    { min: 0, max: 6 },
];
function expandPart(part, min, max) {
    const trimmed = String(part || '').trim();
    if (!trimmed) {
        throw new Error('Empty cron segment');
    }
    if (trimmed === '*') {
        const values = [];
        for (let value = min; value <= max; value += 1) {
            values.push(value);
        }
        return values;
    }
    const stepMatch = trimmed.match(/^\*\/(\d+)$/);
    if (stepMatch) {
        const step = Number(stepMatch[1]);
        if (!Number.isInteger(step) || step <= 0) {
            throw new Error(`Invalid cron step: ${trimmed}`);
        }
        const values = [];
        for (let value = min; value <= max; value += step) {
            values.push(value);
        }
        return values;
    }
    const rangeStepMatch = trimmed.match(/^(\d+)-(\d+)\/(\d+)$/);
    if (rangeStepMatch) {
        const rangeStart = Number(rangeStepMatch[1]);
        const rangeEnd = Number(rangeStepMatch[2]);
        const step = Number(rangeStepMatch[3]);
        if (!Number.isInteger(rangeStart) ||
            !Number.isInteger(rangeEnd) ||
            !Number.isInteger(step) ||
            step <= 0 ||
            rangeStart > rangeEnd ||
            rangeStart < min ||
            rangeEnd > max) {
            throw new Error(`Invalid cron segment: ${trimmed}`);
        }
        const values = [];
        for (let value = rangeStart; value <= rangeEnd; value += step) {
            values.push(value);
        }
        return values;
    }
    const rangeMatch = trimmed.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
        const rangeStart = Number(rangeMatch[1]);
        const rangeEnd = Number(rangeMatch[2]);
        if (!Number.isInteger(rangeStart) ||
            !Number.isInteger(rangeEnd) ||
            rangeStart > rangeEnd ||
            rangeStart < min ||
            rangeEnd > max) {
            throw new Error(`Invalid cron segment: ${trimmed}`);
        }
        const values = [];
        for (let value = rangeStart; value <= rangeEnd; value += 1) {
            values.push(value);
        }
        return values;
    }
    const exact = Number(trimmed);
    if (!Number.isInteger(exact) || exact < min || exact > max) {
        throw new Error(`Invalid cron value: ${trimmed}`);
    }
    return [exact];
}
function parseField(field, min, max) {
    const values = new Set();
    for (const part of String(field || '').split(',')) {
        for (const value of expandPart(part, min, max)) {
            values.add(value);
        }
    }
    return values;
}
export function validateCronExpression(expression) {
    const parts = String(expression || '').trim().split(/\s+/);
    if (parts.length !== 5) {
        throw new Error('Cron expression must contain 5 fields');
    }
    parts.forEach((field, index) => {
        const limits = FIELD_LIMITS[index];
        parseField(field, limits.min, limits.max);
    });
    return true;
}
function matchesDate(expression, date) {
    const parts = String(expression || '').trim().split(/\s+/);
    if (parts.length !== 5) {
        return false;
    }
    const minutes = parseField(parts[0], 0, 59);
    const hours = parseField(parts[1], 0, 23);
    const days = parseField(parts[2], 1, 31);
    const months = parseField(parts[3], 1, 12);
    const weekdays = parseField(parts[4], 0, 6);
    return (minutes.has(date.getMinutes()) &&
        hours.has(date.getHours()) &&
        days.has(date.getDate()) &&
        months.has(date.getMonth() + 1) &&
        weekdays.has(date.getDay()));
}
export function computeNextRunAt(expression, fromDate = new Date()) {
    validateCronExpression(expression);
    const cursor = new Date(fromDate.getTime());
    cursor.setSeconds(0, 0);
    cursor.setMinutes(cursor.getMinutes() + 1);
    for (let attempt = 0; attempt < 366 * 24 * 60; attempt += 1) {
        if (matchesDate(expression, cursor)) {
            return new Date(cursor.getTime());
        }
        cursor.setMinutes(cursor.getMinutes() + 1);
    }
    throw new Error(`Unable to resolve next run time for cron: ${expression}`);
}
