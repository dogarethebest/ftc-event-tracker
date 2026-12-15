
const API = '/api';

const form = document.getElementById('team-form');
const teamInput = document.getElementById('team-number');
const $ = id => document.getElementById(id);

let currentTeam = null;
let currentEvent = null;
let teamEvents = [];

// -------------------------
// Date and formatting
// -------------------------

function parseDate(value) {
    if (!value) return null;

    const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(`${value}T00:00:00`)
        : new Date(value);

    return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
    const date = parseDate(value);

    if (!date) return 'Not available';

    return new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    }).format(date);
}

// -------------------------
// Event helpers
// -------------------------

function getEvents(data) {
    if (Array.isArray(data)) return data;
    return data?.events || [];
}

function getEventStart(event) {
    return parseDate(event.dateStart);
}

function getEventEnd(event) {
    return parseDate(event.dateEnd);
}

function getLocation(event) {
    return [
        event.venue,
        event.city,
        event.stateprov,
        event.country
    ].filter(Boolean).join(', ') || 'Location unavailable';
}

function getStream(event) {
    return event.liveStreamUrl || null;
}

function selectClosestEvent(events) {
    const now = Date.now();

    const validEvents = events
        .filter(event => getEventStart(event))
        .sort((a, b) => getEventStart(a) - getEventStart(b));

    const ongoing = validEvents.find(event => {
        const start = getEventStart(event).getTime();
        const end = getEventEnd(event)?.getTime() ?? start;

        return start <= now && now <= end;
    });

    if (ongoing) return ongoing;

    return validEvents.find(event =>
        getEventStart(event).getTime() > now
    ) || null;
}

// -------------------------
// YouTube
// -------------------------

function getYouTubeEmbedUrl(url) {
    if (!url) return null;

    try {
        const parsed = new URL(url);
        const host = parsed.hostname.replace(/^www\./, '');

        if (host === 'youtu.be') {
            const videoId = parsed.pathname.slice(1).split('/')[0];

            return videoId
                ? `https://www.youtube.com/embed/${videoId}`
                : null;
        }

        if (
            host === 'youtube.com' ||
            host === 'm.youtube.com' ||
            host === 'youtube-nocookie.com'
        ) {
            const videoId = parsed.searchParams.get('v');

            if (videoId) {
                return `https://www.youtube-nocookie.com/embed/${videoId}`;
            }

            const liveMatch = parsed.pathname.match(/^\/live\/([^/]+)/);

            if (liveMatch) {
                return `https://www.youtube-nocookie.com/embed/${liveMatch[1]}`;
            }

            const embedMatch = parsed.pathname.match(/^\/embed\/([^/]+)/);

            if (embedMatch) {
                return `https://www.youtube-nocookie.com/embed/${embedMatch[1]}`;
            }
        }

        return null;
    } catch {
        return null;
    }
}

function displayStream(event) {
    const player = $('stream-player');
    const link = $('stream-link');
    const message = $('stream-message');

    const stream = getStream(event);
    const embedUrl = getYouTubeEmbedUrl(stream);

    if (!player || !link || !message) return;

    player.src = '';
    player.classList.add('hidden');
    link.classList.add('hidden');

    if (embedUrl) {
        player.src = embedUrl;
        player.classList.remove('hidden');
        message.textContent = 'Event livestream';
        return;
    }

    if (stream) {
        link.href = stream;
        link.classList.remove('hidden');
        message.textContent =
            'This event provides a livestream link. Open it on YouTube.';
        return;
    }

    message.textContent =
        'No livestream URL is currently available for this event.';
}

// -------------------------
// API
// -------------------------

async function apiRequest(url) {
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`API returned HTTP ${response.status}`);
    }

    return response.json();
}

// -------------------------
// UI helpers
// -------------------------

function setLoading(value) {
    $('loading').classList.toggle('hidden', !value);
    $('content').classList.toggle('hidden', value);
    $('error').classList.add('hidden');
}

function showError(message) {
    $('loading').classList.add('hidden');
    $('content').classList.add('hidden');
    $('error').textContent = message;
    $('error').classList.remove('hidden');
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;

    return element;
}

// -------------------------
// Featured event
// -------------------------

function displayFeaturedEvent(event) {
    currentEvent = event;

    $('event-name').textContent = event.name || event.code;
    $('event-location').textContent = getLocation(event);

    $('event-start').textContent = formatDate(event.dateStart);
    $('event-end').textContent = formatDate(event.dateEnd);

    const now = Date.now();
    const start = getEventStart(event)?.getTime();
    const end = getEventEnd(event)?.getTime() ?? start;

    $('event-status').textContent =
        start <= now && now <= end
            ? 'EVENT CURRENTLY UNDERWAY'
            : 'NEXT UPCOMING EVENT';

    displayStream(event);
    loadSchedule();
    renderEvents();
}

// -------------------------
// All events
// -------------------------

function renderEvents() {
    $('all-events').replaceChildren();

    for (const event of teamEvents) {
        const card = createElement('div', 'event-card');

        if (currentEvent && event.code === currentEvent.code) {
            card.classList.add('selected');
        }

        const title = createElement(
            'strong',
            '',
            event.name || event.code
        );

        const dates = createElement(
            'p',
            '',
            `${formatDate(event.dateStart)} — ${formatDate(event.dateEnd)}`
        );

        const location = createElement('p', '', getLocation(event));

        card.append(title, dates, location);

        card.addEventListener('click', () => {
            displayFeaturedEvent(event);
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });

        $('all-events').append(card);
    }
}

// -------------------------
// Alliance detection
// -------------------------

function analyzeMatch(match, teamNumber) {
    const teams = match.teams || [];

    const yourTeam = teams.find(
        team => Number(team.teamNumber) === Number(teamNumber)
    );

    if (!yourTeam) return null;

    const station = yourTeam.station || '';

    const alliance = station.startsWith('Red')
        ? 'Red'
        : station.startsWith('Blue')
            ? 'Blue'
            : 'Unknown';

    const allianceTeams = teams.filter(team =>
        team.station?.startsWith(alliance) && alliance !== 'Unknown'
    );

    const opponents = teams.filter(team =>
        alliance === 'Red'
            ? team.station?.startsWith('Blue')
            : alliance === 'Blue'
                ? team.station?.startsWith('Red')
                : false
    );

    return {
        alliance,
        station,
        yourTeam,
        partner: allianceTeams.find(
            team => Number(team.teamNumber) !== Number(teamNumber)
        ) || null,
        opponents,
        allianceTeams,
        teams
    };
}

// -------------------------
// Match notes
// -------------------------

function getMatchNoteKey(eventCode, teamNumber, match) {
    return [
        'ftc-notes',
        eventCode,
        teamNumber,
        match.tournamentLevel,
        match.matchNumber,
        match.series ?? 0,
        match.field
    ].join(':');
}

function getMatchNote(eventCode, teamNumber, match) {
    try {
        return localStorage.getItem(
            getMatchNoteKey(eventCode, teamNumber, match)
        ) || '';
    } catch (error) {
        console.error('Unable to read match notes:', error);
        return '';
    }
}

function saveMatchNote(eventCode, teamNumber, match, note) {
    try {
        localStorage.setItem(
            getMatchNoteKey(eventCode, teamNumber, match),
            note
        );

        return true;
    } catch (error) {
        console.error('Unable to save match notes:', error);
        return false;
    }
}

// -------------------------
// Match card rendering
// -------------------------

function renderTeam(team, isYourTeam = false) {
    const row = createElement('div', 'match-team');

    const station = createElement(
        'span',
        'team-station',
        team.station || 'Unknown'
    );

    const identity = createElement('div', 'team-identity');

    const number = createElement(
        'strong',
        '',
        team.displayTeamNumber || String(team.teamNumber)
    );

    const name = createElement(
        'span',
        'team-name',
        team.teamName || 'Team name unavailable'
    );

    identity.append(number, name);

    row.append(station, identity);

    if (isYourTeam) {
        row.append(createElement('span', 'you-label', 'YOUR TEAM'));
    }

    const flags = [];

    if (team.surrogate) flags.push('Surrogate');
    if (team.noShow) flags.push('No-show');

    if (flags.length) {
        row.append(createElement('span', 'team-flags', flags.join(' · ')));
    }

    return row;
}

function renderMatchCard(match, eventCode, teamNumber) {
    const analysis = analyzeMatch(match, teamNumber);

    if (!analysis) return null;

    const alliance = analysis.alliance.toLowerCase();

    const card = createElement(
        'article',
        `match-card alliance-${alliance}`
    );

    // Header
    const header = createElement('div', 'match-card-header');

    const title = createElement(
        'strong',
        'match-title',
        match.description || `Match ${match.matchNumber}`
    );

    const badge = createElement(
        'span',
        'alliance-badge',
        `${analysis.alliance} Alliance`
    );

    header.append(title, badge);

    // Match details
    const details = createElement('div', 'match-meta');

    details.append(
        createElement(
            'span',
            '',
            `${match.tournamentLevel || 'Match'}`
        ),
        createElement(
            'span',
            '',
            `Field ${match.field || 'N/A'}`
        ),
        createElement(
            'span',
            '',
            analysis.station
        )
    );

    const time = createElement(
        'p',
        'match-time',
        formatDate(match.startTime)
    );

    // Alliance teams
    const alliances = createElement('div', 'match-alliances');

    const yourAlliance = createElement('section', 'alliance-group your-alliance');

    yourAlliance.append(
        createElement('h4', '', 'YOUR ALLIANCE')
    );

    for (const team of analysis.allianceTeams) {
        yourAlliance.append(
            renderTeam(
                team,
                Number(team.teamNumber) === Number(teamNumber)
            )
        );
    }

    const opposingAlliance = createElement(
        'section',
        'alliance-group opposing-alliance'
    );

    opposingAlliance.append(
        createElement('h4', '', 'OPPOSING ALLIANCE')
    );

    for (const team of analysis.opponents) {
        opposingAlliance.append(renderTeam(team));
    }

    alliances.append(yourAlliance, opposingAlliance);

    // Notes
    const notesSection = createElement('section', 'match-notes');

    const notesLabel = createElement(
        'label',
        '',
        'MATCH NOTES'
    );

    const notes = createElement('textarea', 'match-notes-input');

    notes.placeholder =
        'Add strategy, reminders, observations, or anything else...';

    notes.rows = 3;
    notes.value = getMatchNote(eventCode, teamNumber, match);

    const saveStatus = createElement(
        'span',
        'notes-status',
        'Saved locally'
    );

    notes.addEventListener('input', () => {
        const saved = saveMatchNote(
            eventCode,
            teamNumber,
            match,
            notes.value
        );

        saveStatus.textContent = saved
            ? 'Saved locally'
            : 'Unable to save notes';

        saveStatus.classList.toggle('notes-error', !saved);
    });

    notesSection.append(notesLabel, notes, saveStatus);

    card.append(header, details, time, alliances, notesSection);

    return card;
}

// -------------------------
// Match schedule
// -------------------------

async function loadSchedule() {
    if (!currentEvent || !currentTeam) return;

    const container = $('match-schedule');
    const eventCode = currentEvent.code;
    const teamNumber = currentTeam;

    container.replaceChildren(
        createElement('p', 'muted', 'Loading match schedule...')
    );

    try {
        const params = new URLSearchParams({
            eventCode,
            teamNumber
        });

        const [qualResult, playoffResult] = await Promise.allSettled([
            apiRequest(`${API}/schedule/qual?${params}`),
            apiRequest(`${API}/schedule/playoff?${params}`)
        ]);

        // Ignore results if the user has selected another event/team.
        if (
            currentEvent?.code !== eventCode ||
            String(currentTeam) !== String(teamNumber)
        ) return;

        container.replaceChildren();

        const matches = [];

        for (const result of [qualResult, playoffResult]) {
            if (result.status !== 'fulfilled') continue;

            const schedule = result.value.schedule || [];
            matches.push(...schedule);
        }

        const uniqueMatches = [
            ...new Map(
                matches.map(match => [
                    `${match.field}-${match.tournamentLevel}-${match.matchNumber}-${match.series}`,
                    match
                ])
            ).values()
        ].sort((a, b) =>
            new Date(a.startTime) - new Date(b.startTime)
        );

        if (!uniqueMatches.length) {
            container.append(
                createElement(
                    'p',
                    'muted',
                    'No match schedule is currently available.'
                )
            );
            return;
        }

        for (const match of uniqueMatches) {
            const card = renderMatchCard(
                match,
                eventCode,
                teamNumber
            );

            if (card) container.append(card);
        }

        if (!container.children.length) {
            container.append(
                createElement(
                    'p',
                    'muted',
                    'No matches involving this team were found.'
                )
            );
        }

    } catch (error) {
        container.replaceChildren();

        container.append(
            createElement(
                'p',
                'muted',
                `Unable to load schedule: ${error.message}`
            )
        );
    }
}

// -------------------------
// Load team
// -------------------------

async function loadTeam(teamNumber) {
    currentTeam = teamNumber;
    currentEvent = null;

    setLoading(true);

    try {
        const params = new URLSearchParams({ teamNumber });

        const data = await apiRequest(
            `${API}/events?${params}`
        );

        teamEvents = getEvents(data);

        $('team-title').textContent = `Team ${teamNumber}`;
        $('event-count').textContent =
            `${teamEvents.length} events found`;

        const selected = selectClosestEvent(teamEvents);

        $('last-updated').textContent =
            `Last updated: ${new Date().toLocaleTimeString()}`;

        if (!selected) {
            $('loading').classList.add('hidden');
            $('content').classList.remove('hidden');

            $('event-name').textContent = 'No upcoming events';
            $('event-location').textContent =
                'No future or ongoing competitions found.';
            $('event-start').textContent = '--';
            $('event-end').textContent = '--';
            $('event-status').textContent = 'NO UPCOMING EVENT';

            $('stream-player').src = '';
            $('stream-player').classList.add('hidden');
            $('stream-link').classList.add('hidden');
            $('stream-message').textContent = '';

            $('match-schedule').replaceChildren();
            renderEvents();
            return;
        }

        displayFeaturedEvent(selected);

        $('loading').classList.add('hidden');
        $('content').classList.remove('hidden');

    } catch (error) {
        showError(error.message);
        console.error(error);
    }
}

// -------------------------
// Event listeners
// -------------------------

form.addEventListener('submit', event => {
    event.preventDefault();

    const teamNumber = teamInput.value.trim();

    if (!teamNumber || Number(teamNumber) <= 0) {
        showError('Enter a valid team number.');
        return;
    }

    loadTeam(teamNumber);
});

$('refresh-schedule').addEventListener('click', loadSchedule);

// Initial load
loadTeam(teamInput.value);
