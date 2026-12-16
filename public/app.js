const { DateTime, IANAZone } = luxon;

const API = '/api';

const form = document.getElementById('team-form');
const teamInput = document.getElementById('team-number');
const $ = id => document.getElementById(id);

let currentTeam = null;
let currentEvent = null;
let teamEvents = [];

let teamLoadId = 0;
let scheduleLoadId = 0;
let schedulePollTimer = null;

let turnstileEnabled = false;
let turnstileToken = null;
let turnstileWidgetId = null;
let turnstileSessionVerified = false;
let turnstileReady = false;
let submitting = false;

let initialUrlConfig = null;
let initialLoadStarted = false;

const MIN_LOADING_TIME = 300;

let browserTimezone = 'UTC';


function getValidTimezone(timezone) {
    if (typeof timezone !== 'string' || !timezone.trim()) {
        return null;
    }

    return IANAZone.isValidZone(timezone)
        ? timezone
        : null;
}

function convertToLocalTime(dateString, timezone = 'UTC') {
    if (dateString === null || dateString === undefined || dateString === '') {
        return null;
    }

    const sourceTimezone = getValidTimezone(timezone) || 'UTC';

    let source;

    if (dateString instanceof DateTime) {
        source = dateString;
    } else if (dateString instanceof Date) {
        source = DateTime.fromJSDate(dateString, {
            zone: sourceTimezone
        });
    } else if (typeof dateString === 'number') {
        source = DateTime.fromMillis(dateString, {
            zone: sourceTimezone
        });
    } else if (typeof dateString === 'string') {
        source = DateTime.fromISO(dateString, {
            zone: sourceTimezone,
            setZone: false
        });
    } else {
        return null;
    }

    if (!source.isValid) {
        console.warn('Invalid date:', dateString, source.invalidReason);
        return null;
    }

    return source.setZone(browserTimezone || 'UTC');
}

function generateQRCode(url) {
    const container = $('qrcode');

    container.replaceChildren();

    new QRCode(container, {
        text: url,
        width: 256,
        height: 256,
        colorDark: '#000000',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.H
    });
}

function setBrowserTimezone() {
    try {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

        browserTimezone = getValidTimezone(timezone) || 'UTC';
    } catch (error) {
        console.error('Unable to detect browser timezone:', error);
        browserTimezone = 'UTC';
    }
}


// -------------------------
// QR code sharing
// -------------------------

const qrModal = $('qr-modal');

$('qr-button').addEventListener('click', () => {
    if (typeof QRCode === 'undefined') {
        showError('QR code generator failed to load.');
        return;
    }

    generateQRCode(window.location.href);
    qrModal.classList.remove('hidden');
});

$('close-qr').addEventListener('click', () => {
    qrModal.classList.add('hidden');
});

qrModal.addEventListener('click', event => {
    if (event.target === qrModal) {
        qrModal.classList.add('hidden');
    }
});

document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        qrModal.classList.add('hidden');
    }
});

$('download-qr').addEventListener('click', () => {
    const container = $('qrcode');
    const canvas = container.querySelector('canvas');
    const image = container.querySelector('img');

    let imageUrl;

    if (canvas) {
        imageUrl = canvas.toDataURL('image/png');
    } else if (image?.src) {
        imageUrl = image.src;
    } else {
        return;
    }

    const link = document.createElement('a');
    link.download = 'ftc-event-tracker-qr.png';
    link.href = imageUrl;
    link.click();
});

document.querySelector('.shareButton').addEventListener('click', async () => {
    const shareData = {
        title: 'FTC Event Tracker',
        text: 'View our FTC team events and match schedule.',
        url: window.location.href
    };

    try {
        if (navigator.share) {
            await navigator.share(shareData);
        } else {
            await navigator.clipboard.writeText(window.location.href);
            alert('Link copied to clipboard!');
        }
    } catch (error) {
        if (error.name !== 'AbortError') {
            console.error('Unable to share:', error);
        }
    }
});

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
async function waitForMinimumLoadingTime(startedAt) {
    const elapsed = Date.now() - startedAt;
    const remaining = MIN_LOADING_TIME - elapsed;

    if (remaining > 0) {
        await delay(remaining);
    }
}

function updateTeamTitle(teamNumber, teamName = null) {
    const title = $('team-title');

    title.textContent = teamName
        ? `${teamName} — Team ${teamNumber}`
        : `Team ${teamNumber}`;
}

function resetTurnstile() {
    turnstileToken = null;

    if (window.turnstile && turnstileWidgetId !== null) {
        window.turnstile.reset(turnstileWidgetId);
    }
}

async function initializeTurnstile() {
    const config = await apiRequest(`${API}/Turnstile`);

    turnstileEnabled = config.enabled;

    const container = $('turnstile-container');

    if (!turnstileEnabled) {
        turnstileReady = true;
        container.classList.add('hidden');
        return;
    }

    if (!config.siteKey) {
        throw new Error('Turnstile site key is missing.');
    }

    container.classList.remove('hidden');

    await new Promise((resolve, reject) => {
        let attempts = 0;

        const renderWidget = () => {
            if (window.turnstile) {
                try {
                    turnstileWidgetId = window.turnstile.render(
                        container,
                        {
                            sitekey: config.siteKey,

                            callback: async token => {
                                turnstileToken = token;
                                $('error').classList.add('hidden');

                                try {
                                    await verifyTurnstile();

                                    // CAPTCHA is verified; remove it.
                                    container.classList.add('hidden');

                                    // Continue the initial URL-based load.
                                    if (
                                        initialUrlConfig?.team &&
                                        !initialLoadStarted
                                    ) {
                                        initialLoadStarted = true;

                                        await loadTeam(
                                            initialUrlConfig.team,
                                            initialUrlConfig.event,
                                            false
                                        );
                                    }
                                } catch (error) {
                                    showError(error.message);
                                    console.error(error);
                                }
                            },

                            'expired-callback': () => {
                                turnstileToken = null;
                            },

                            'error-callback': () => {
                                turnstileToken = null;

                                showError(
                                    'Turnstile encountered an error. Please try again.'
                                );
                            }
                        }
                    );

                    turnstileReady = true;
                    resolve();

                } catch (error) {
                    reject(error);
                }

                return;
            }

            attempts++;

            if (attempts >= 100) {
                reject(
                    new Error('Cloudflare Turnstile failed to load.')
                );
                return;
            }

            setTimeout(renderWidget, 100);
        };

        renderWidget();
    });
}

async function verifyTurnstile() {
    if (!turnstileEnabled) return true;
    if (turnstileSessionVerified) return true;

    if (!turnstileToken) {
        throw new Error(
            'Please complete the security verification first.'
        );
    }

    const token = turnstileToken;
    turnstileToken = null;

    try {
        const response = await fetch(`${API}/Turnstile/verify`, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ token })
        });

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(
                result.error || 'Security verification failed.'
            );
        }

        turnstileSessionVerified = true;

        // Do not reset the widget after successful verification.
        return true;

    } catch (error) {
        turnstileSessionVerified = false;
        resetTurnstile();
        throw error;
    }
}

// -------------------------
// URL configuration
// -------------------------

function readUrlConfig() {
    const params = new URLSearchParams(window.location.search);

    return {
        team: params.get('team') || teamInput.value || '',
        event: params.get('event'),
        view: params.get('view') || 'schedule',
        filters: params.getAll('filter'),
        sort: params.get('sort') || 'time',
        order: params.get('order') || 'asc',
        collapsed: params.getAll('collapsed'),
        expanded: params.getAll('expanded')
    };
}

function updateUrlConfig(config, push = false) {
    const params = new URLSearchParams();

    if (config.team) params.set('team', config.team);
    if (config.event) params.set('event', config.event);
    if (config.view) params.set('view', config.view);

    if (config.sort) params.set('sort', config.sort);
    if (config.order) params.set('order', config.order);

    for (const filter of config.filters || []) {
        params.append('filter', filter);
    }

    for (const match of config.collapsed || []) {
        params.append('collapsed', match);
    }

    for (const match of config.expanded || []) {
        params.append('expanded', match);
    }

    const query = params.toString();

    const url = query
        ? `${window.location.pathname}?${query}${window.location.hash}`
        : window.location.pathname + window.location.hash;

    if (push) {
        history.pushState({}, '', url);
    } else {
        history.replaceState({}, '', url);
    }
}

function updateUrlSetting(key, value) {
    const config = readUrlConfig();
    config[key] = value;
    updateUrlConfig(config, true);
}

// -------------------------
// Date and formatting
// -------------------------

// -------------------------
// Date and formatting
// -------------------------

function parseDate(value, timezone = 'UTC') {
    if (value === null || value === undefined || value === '') {
        return null;
    }

    const converted = convertToLocalTime(value, timezone);

    return converted?.isValid ? converted : null;
}

function formatDate(value, timezone = 'UTC') {
    const date = parseDate(value, timezone);

    if (!date) return 'Not available';

    return date.toLocaleString({
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    });
}

// -------------------------
// Event helpers
// -------------------------

function getEvents(data) {
    if (Array.isArray(data)) return data;
    return data?.events || [];
}

function getEventStart(event) {
    if (!event?.dateStart) return null;

    return parseDate(
        event.dateStart,
        event.timezone || 'UTC'
    );
}

function getEventEnd(event) {
    if (!event?.dateEnd) return null;

    const timezone = event.timezone || 'UTC';

    if (
        typeof event.dateEnd === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(event.dateEnd)
    ) {
        const end = DateTime.fromISO(event.dateEnd, {
            zone: getValidTimezone(timezone) || 'UTC'
        }).endOf('day');

        return end.isValid
            ? end.setZone(browserTimezone)
            : null;
    }

    return parseDate(event.dateEnd, timezone);
}

function getLocation(event) {
    return [
        event.venue,
        event.city,
        event.stateprov,
        event.country
    ].filter(Boolean).join(', ') || 'Location unavailable';
}

function getMapsLinks(event) {
    const destination = [
        event.venue,
        event.address,
        event.city,
        event.stateprov,
        event.country
    ].filter(Boolean).join(', ');

    if (!destination) return null;

    const encoded = encodeURIComponent(destination);

    const apple = `https://maps.apple.com/?daddr=${encoded}`;
    const google = `https://www.google.com/maps/dir/?api=1&destination=${encoded}`;

    const isApple = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    return {
        preferred: isApple ? apple : google,
        preferredName: isApple ? 'Apple Maps' : 'Google Maps',
        alternative: isApple ? google : apple,
        alternativeName: isApple ? 'Google Maps' : 'Apple Maps'
    };
}

function displayDirections(event) {
    const container = $('directions-links');
    container.replaceChildren();

    const links = getMapsLinks(event);

    if (!links) return;

    const primary = createElement(
        'a',
        'directions-button',
        `Get Directions · ${links.preferredName}`
    );

    primary.href = links.preferred;
    primary.target = '_blank';
    primary.rel = 'noopener noreferrer';

    const alternative = createElement(
        'a',
        'directions-alternative',
        `Open in ${links.alternativeName}`
    );

    alternative.href = links.alternative;
    alternative.target = '_blank';
    alternative.rel = 'noopener noreferrer';

    container.append(primary, alternative);
}

function getStream(event) {
    return event.liveStreamUrl || null;
}

function selectClosestEvent(events) {
    const now = Date.now();

    const validEvents = events
        .filter(event => getEventStart(event))
        .sort((a, b) =>
            getEventStart(a).toMillis() -
            getEventStart(b).toMillis()
        );

    const ongoing = validEvents.find(event => {
        const start = getEventStart(event).toMillis();
        const end = getEventEnd(event)?.toMillis() ?? start;

        return start <= now && now <= end;
    });

    if (ongoing) return ongoing;

    return validEvents.find(event =>
        getEventStart(event).toMillis() > now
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
// Match schedule polling
// -------------------------

const DEFAULT_EVENT_START_HOUR = 8;

function getScheduleStart(event) {
    const value = event?.startTime || event?.dateStart;

    if (!value) return null;

    const timezone = getValidTimezone(event.timezone) || 'UTC';

    if (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        const start = DateTime.fromISO(
            `${value}T${String(DEFAULT_EVENT_START_HOUR).padStart(2, '0')}:00:00`,
            { zone: timezone }
        );

        return start.isValid
            ? start.setZone(browserTimezone || 'UTC')
            : null;
    }

    return parseDate(value, timezone);
}

function getScheduleEnd(event) {
    const value = event?.dateEnd;

    if (!value) return null;

    const timezone = getValidTimezone(event.timezone) || 'UTC';

    if (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        const end = DateTime.fromISO(value, {
            zone: timezone
        }).endOf('day');

        return end.isValid
            ? end.setZone(browserTimezone || 'UTC')
            : null;
    }

    return parseDate(value, timezone);
}

function getSchedulePollInterval(event) {
    const start = getScheduleStart(event);

    if (!start) return 30 * 60 * 1000;

    const difference = start.toMillis() - Date.now();

    if (difference > 60 * 60 * 1000) {
        return 30 * 60 * 1000;
    }

    if (difference > 0) {
        return 10 * 60 * 1000;
    }

    if (Date.now() - start.toMillis() < 60 * 60 * 1000) {
        return 5 * 60 * 1000;
    }

    return 2 * 60 * 1000;
}

function stopSchedulePolling() {
    if (schedulePollTimer !== null) {
        clearTimeout(schedulePollTimer);
        schedulePollTimer = null;
    }
}

function renderScheduleLoading(title, description) {
    const container = $('match-schedule');

    const panel = createElement('div', 'schedule-wait-state');
    const heading = createElement('strong', 'schedule-wait-title', title);

    const detail = createElement(
        'p',
        'muted schedule-wait-description',
        description
    );

    const loaderContainer = createElement(
        'div',
        'schedule-wait-visual'
    );

    const loader = document.createElement('div');

    loader.className = 'wheel-and-hamster';
    loader.setAttribute('role', 'img');
    loader.setAttribute(
        'aria-label',
        'Hamster running in a wheel while checking the match schedule'
    );

    loader.innerHTML = `
        <div class="wheel"></div>
        <div class="hamster">
            <div class="hamster__body">
                <div class="hamster__head">
                    <div class="hamster__ear"></div>
                    <div class="hamster__eye"></div>
                    <div class="hamster__nose"></div>
                </div>
                <div class="hamster__limb hamster__limb--fr"></div>
                <div class="hamster__limb hamster__limb--fl"></div>
                <div class="hamster__limb hamster__limb--br"></div>
                <div class="hamster__limb hamster__limb--bl"></div>
                <div class="hamster__tail"></div>
            </div>
        </div>
        <div class="spoke"></div>
    `;

    loaderContainer.append(loader);

    const progress = createElement(
        'div',
        'schedule-loading-bar'
    );

    const progressFill = createElement(
        'div',
        'schedule-loading-bar-fill'
    );

    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', 'Checking match schedule');

    progress.append(progressFill);

    panel.append(
        heading,
        detail,
        loaderContainer,
        progress
    );

    container.replaceChildren(panel);
}

function queueScheduleCheck(eventCode, event) {
    stopSchedulePolling();

    if (!event || currentEvent?.code !== eventCode) return;

    const end = getScheduleEnd(event);

    if (end && Date.now() > end.toMillis()) {
        $('match-schedule').replaceChildren(
            createElement(
                'p',
                'muted',
                'The event has ended. No match schedule was published.'
            )
        );

        return;
    }

    const interval = getSchedulePollInterval(event);
    const minutes = Math.round(interval / 60000);

    renderScheduleLoading(
        'Match schedules not posted yet',
        `Automatically checking FIRST again in ${minutes} minutes.`
    );

    schedulePollTimer = setTimeout(() => {
        if (currentEvent?.code === eventCode) {
            loadSchedule();
        }
    }, interval);
}

// -------------------------
// API
// -------------------------

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        credentials: 'include',
        ...options
    });

    let data;

    try {
        data = await response.json();
    } catch {
        data = {};
    }

    if (!response.ok) {
        if (data.code === 'TURNSTILE_REQUIRED') {
            turnstileSessionVerified = false;
            resetTurnstile();

            throw new Error(
                'Your security session expired. Please complete Turnstile verification again.'
            );
        }

        throw new Error(
            data.error || `API returned HTTP ${response.status}`
        );
    }

    return data;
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

function displayFeaturedEvent(event, updateUrl = true) {
    currentEvent = event;


    if (updateUrl) {
        const config = readUrlConfig();

        config.team = currentTeam;
        config.event = event.code;

        updateUrlConfig(config, true);
    }

    $('event-name').textContent = event.name || event.code;
    $('event-location').textContent = getLocation(event);
    displayDirections(event);
    $('event-start').textContent = formatDate(event.dateStart, event.timezone);
    $('event-end').textContent = formatDate(event.dateEnd, event.timezone);
    $('event-timezone').textContent = `Event Timezone: ${event.timezone || 'N/A'}`;

    const now = Date.now();
    const start = getEventStart(event)?.toMillis();
    const end = getEventEnd(event)?.toMillis() ?? start;

    let status = 'EVENT DATE UNAVAILABLE';

    if (start !== undefined && start !== null) {
        if (start > now) {
            status = 'NEXT UPCOMING EVENT';
        } else if (end !== undefined && end !== null && now <= end) {
            status = 'EVENT CURRENTLY UNDERWAY';
        } else {
            status = 'COMPLETED EVENT';
        }
    }

    $('event-status').textContent = status;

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
            `${formatDate(event.dateStart, event.timezone)} — ${formatDate(event.dateEnd, event.timezone)}`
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

    const details = createElement('div', 'match-meta');

    details.append(
        createElement('span', '', `${match.tournamentLevel || 'Match'}`),
        createElement('span', '', `Field ${match.field || 'N/A'}`),
        createElement('span', '', analysis.station)
    );

    const time = createElement(
        'p',
        'match-time in ',
        formatDate(match.startTime, currentEvent?.timezone || 'UTC')
    );

    const alliances = createElement('div', 'match-alliances');

    const yourAlliance = createElement(
        'section',
        'alliance-group your-alliance'
    );

    yourAlliance.append(createElement('h4', '', 'YOUR ALLIANCE'));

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

    const notesSection = createElement('section', 'match-notes');

    const notesLabel = createElement('label', '', 'MATCH NOTES');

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

    stopSchedulePolling();

    const loadId = ++scheduleLoadId;
    const event = currentEvent;
    const eventCode = event.code;
    const teamNumber = currentTeam;
    const container = $('match-schedule');

    renderScheduleLoading(
        'Checking FIRST for match schedules...',
        'Looking for published qualification and playoff match times.'
    );

    try {
        const params = new URLSearchParams({
            eventCode,
            teamNumber
        });

        // Always bypass browser caching for schedule checks.
        const [qualResult, playoffResult] = await Promise.allSettled([
            apiRequest(`${API}/schedule/qual?${params}`, {
                cache: 'no-store'
            }),
            apiRequest(`${API}/schedule/playoff?${params}`, {
                cache: 'no-store'
            })
        ]);

        // Ignore responses belonging to an old event or team.
        if (
            loadId !== scheduleLoadId ||
            currentEvent?.code !== eventCode ||
            String(currentTeam) !== String(teamNumber)
        ) return;

        const matches = [];

        for (const result of [qualResult, playoffResult]) {
            if (result.status === 'fulfilled') {
                matches.push(...(result.value.schedule || []));
            }
        }

        const rejected = [qualResult, playoffResult].find(
            result => result.status === 'rejected'
        );

        if (
            rejected?.reason?.message?.toLowerCase().includes(
                'security session expired'
            )
        ) {
            stopSchedulePolling();

            container.replaceChildren(
                createElement('p', 'muted', rejected.reason.message)
            );

            return;
        }

        const uniqueMatches = [
            ...new Map(
                matches.map(match => [
                    `${match.field}-${match.tournamentLevel}-${match.matchNumber}-${match.series}`,
                    match
                ])
            ).values()
        ].sort((a, b) => {
            const timezone = event.timezone || 'UTC';

            const aTime = parseDate(a.startTime, timezone)?.toMillis() ?? 0;
            const bTime = parseDate(b.startTime, timezone)?.toMillis() ?? 0;

            return aTime - bTime;
        });

        // No published matches yet: schedule another check.
        if (!uniqueMatches.length) {
            queueScheduleCheck(eventCode, event);
            return;
        }

        // Schedule is available. Stop polling and display it.
        stopSchedulePolling();
        container.replaceChildren();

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
        if (loadId !== scheduleLoadId) return;

        if (
            error.message?.toLowerCase().includes(
                'security session expired'
            )
        ) {
            stopSchedulePolling();

            container.replaceChildren(
                createElement('p', 'muted', error.message)
            );

            return;
        }

        console.error('Unable to load match schedule:', error);

        queueScheduleCheck(eventCode, event);
    }
}

// -------------------------
// Load team
// -------------------------

async function loadTeam(
    teamNumber,
    preferredEventCode = null,
    updateUrl = true
) {
    const loadId = ++teamLoadId;
    const loadingStartedAt = Date.now();

    stopSchedulePolling();

    currentTeam = teamNumber;
    currentEvent = null;

    teamInput.value = teamNumber;

    scheduleLoadId++;
    setLoading(true);

    try {
        const params = new URLSearchParams({ teamNumber });

        const data = await apiRequest(`${API}/events?${params}`);

        if (loadId !== teamLoadId) return;

        teamEvents = getEvents(data);

        let teamName = null;

        try {
            const teamData = await apiRequest(
                `${API}/team?teamNumber=${encodeURIComponent(teamNumber)}`
            );

            teamName = teamData.nameFull || teamData.nameShort || null;

        } catch (error) {
            console.warn('Unable to retrieve team information:', error);
        }

        if (loadId !== teamLoadId) return;

        updateTeamTitle(teamNumber, teamName);
        $('event-count').textContent = `${teamEvents.length} events found`;

        const selected =
            teamEvents.find(event => event.code === preferredEventCode) ||
            selectClosestEvent(teamEvents);

        $('last-updated').textContent =
            `Last updated: ${new Date().toLocaleTimeString()}`;

        if (!selected) {
            currentEvent = null;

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
            $('directions-links').replaceChildren();

            renderEvents();

            if (updateUrl) {
                const config = readUrlConfig();
                config.team = teamNumber;
                config.event = null;
                updateUrlConfig(config);
            }

            await waitForMinimumLoadingTime(loadingStartedAt);

            if (loadId !== teamLoadId) return;

            $('loading').classList.add('hidden');
            $('content').classList.remove('hidden');

            return;
        }

        displayFeaturedEvent(selected, false);

        if (updateUrl) {
            const config = readUrlConfig();
            config.team = teamNumber;
            config.event = selected.code;
            updateUrlConfig(config);
        }

        await waitForMinimumLoadingTime(loadingStartedAt);

        if (loadId !== teamLoadId) return;

        $('loading').classList.add('hidden');
        $('content').classList.remove('hidden');

    } catch (error) {
        if (loadId !== teamLoadId) return;

        await waitForMinimumLoadingTime(loadingStartedAt);

        if (loadId !== teamLoadId) return;

        showError(error.message);
        console.error(error);
    }
}

// -------------------------
// Event listeners
// -------------------------

form.addEventListener('submit', async event => {
    event.preventDefault();

    if (submitting) return;

    const teamNumber = teamInput.value.trim();

    if (!/^\d+$/.test(teamNumber) || Number(teamNumber) <= 0) {
        showError('Enter a valid team number.');
        return;
    }

    submitting = true;

    const submitButton = form.querySelector('button[type="submit"]');

    if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Loading...';
    }

    try {
        if (turnstileEnabled) {
            await verifyTurnstile();
        }

        await loadTeam(teamNumber);

    } catch (error) {
        showError(error.message);
    } finally {
        submitting = false;

        if (submitButton) {
            submitButton.disabled = false;
            submitButton.textContent = 'Load team';
        }
    }
});

$('refresh-schedule').addEventListener('click', loadSchedule);

window.addEventListener('popstate', () => {
    const config = readUrlConfig();

    if (turnstileEnabled && !turnstileSessionVerified) {
        teamInput.value = config.team;
        return;
    }

    loadTeam(config.team, config.event, false);
});

// -------------------------
// Initial load
// -------------------------

async function initializeApp() {
    setBrowserTimezone();
    try {
        // Read the URL before initializing CAPTCHA.
        initialUrlConfig = readUrlConfig();

        teamInput.value = initialUrlConfig.team;

        // Prevent application data requests until CAPTCHA is ready.
        $('loading').classList.add('hidden');
        $('content').classList.add('hidden');

        await initializeTurnstile();

        // Turnstile enabled: its callback continues the initial load.
        if (turnstileEnabled) {
            return;
        }

        // Turnstile disabled: load directly from URL.
        if (initialUrlConfig.team) {
            initialLoadStarted = true;

            await loadTeam(
                initialUrlConfig.team,
                initialUrlConfig.event,
                false
            );
        }

    } catch (error) {
        showError(
            `Unable to initialize the application: ${error.message}`
        );

        console.error(error);
    }
}

initializeApp();
