// -------------------------
// Event date helpers
// -------------------------

function parseEventDate(value, timezone = 'UTC') {
    if (!value || typeof value !== 'string') {
        return null;
    }

    // Dates containing an explicit timezone can be parsed directly.
    if (/[zZ]|[+-]\d{2}:\d{2}$/.test(value)) {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    const match = value.match(
        /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/
    );

    if (!match) {
        return null;
    }

    const [
        ,
        year,
        month,
        day,
        hour = '0',
        minute = '0',
        second = '0'
    ] = match;

    const parts = {
        year: Number(year),
        month: Number(month),
        day: Number(day),
        hour: Number(hour),
        minute: Number(minute),
        second: Number(second)
    };

    const utcGuess = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second
    );

    try {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23'
        });

        const formatted = formatter.formatToParts(new Date(utcGuess));

        const localParts = {};

        for (const part of formatted) {
            if (part.type !== 'literal') {
                localParts[part.type] = Number(part.value);
            }
        }

        const representedAsUTC = Date.UTC(
            localParts.year,
            localParts.month - 1,
            localParts.day,
            localParts.hour,
            localParts.minute,
            localParts.second
        );

        const offset = representedAsUTC - utcGuess;

        return new Date(utcGuess - offset);

    } catch {
        return null;
    }
}

function getEventStart(event) {
    return parseEventDate(
        event.dateStart,
        event.timezone || 'UTC'
    );
}

function getEventEnd(event) {
    const end = parseEventDate(
        event.dateEnd,
        event.timezone || 'UTC'
    );

    if (!end) {
        return null;
    }

    // FIRST commonly represents all-day event dates as midnight.
    // Treat midnight end dates as inclusive through that calendar day.
    if (
        typeof event.dateEnd === 'string' &&
        /T00:00:00(?:\.000)?$/.test(event.dateEnd)
    ) {
        end.setTime(end.getTime() + 86400000 - 1);
    }

    return end;
}

export default {
    parseEventDate,
    getEventStart,
    getEventEnd
};