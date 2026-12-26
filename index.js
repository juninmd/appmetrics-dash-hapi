'use strict';

const debug = require('debug')('appmetrics-dash');
const Inert = require('inert');
const path = require('path');
// Loaded before appmetrics on purpose: its Socket.IO probe patches later requires and breaks on Socket.IO 4
const socketIo = require('socket.io');
const nodeMetrics = require('./lib/node-metrics');

// Buffer 1 cpu, gc and memory event and aggregate other events
var latestCPUEvent;
var latestMemEvent;
var latestGCEvent;
var latestLoopEvent;
var aggregateHttpEvent;
var aggregateHttpOutboundEvent;
var aggregateHttpsEvent;
var aggregateHttpsOutboundEvent;
var aggregateProbeEvents = [];
// Used for top 5 response times
var httpURLData = new Map();
// Cap on distinct URLs kept in httpURLData: URLs with ids or query strings would otherwise grow it
// (and the payload emitted every interval) without bound
const MAX_TRACKED_URLS = 500;
// Interval between emitting data in milliseconds
var emitInterval = 2000;
// CPU summary data
let totalProcessCPULoad = 0.0;
let totalSystemCPULoad = 0.0;
let cpuLoadSamples = 0;
// GC summary data
let gcDurationTotal = 0.0;
let maxHeapUsed = 0;

var io;

var save = {
    http: {},
    https: {}
};

let profiling_enabled = false;
let nodereport;

// Rate limiting state for socket connections
const connectionAttempts = new Map();
const CONNECTION_RATE_LIMIT = 20;
const CONNECTION_WINDOW_MS = 60000;

// Periodically clean up expired rate limit records to prevent memory leaks
setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of connectionAttempts.entries()) {
        if (now - record.windowStart > CONNECTION_WINDOW_MS) {
            connectionAttempts.delete(ip);
        }
    }
}, CONNECTION_WINDOW_MS).unref();

// Known safe socket event names (allowlist)
const ALLOWED_SOCKET_EVENTS = new Set([
    'connected',
    'enableprofiling',
    'disableprofiling',
    'nodereport',
    'heapdump'
]);

function patch(listener) {
    listener.__dashboard_patched = true;
}

function sanitizeUrlPath(input) {
    if (typeof input !== 'string') return '/appmetrics-dash/{param*}';
    // Prevent path traversal and route injection
    if (/\.\./.test(input) || /[^a-zA-Z0-9\-_./{}*@:~]/.test(input)) {
        return '/appmetrics-dash/{param*}';
    }
    return input;
}

// The dashboard page looks for Socket.IO below its own path, not at the server root
function socketPath(routePath) {
    return `${routePath.replace(/\/\{[^/]*\}$/, '').replace(/\/$/, '')}/socket.io`;
}

function loadAppmetrics() {
    try {
        return require('appmetrics');
    } catch (err) {
        console.warn('appmetrics-dash-hapi: native appmetrics addon not available, using Node.js built-in metrics');
        debug('appmetrics not loaded: %s', sanitizeError(err));
        return nodeMetrics;
    }
}

function isRateLimited(ip) {
    const now = Date.now();
    const record = connectionAttempts.get(ip);
    if (!record) {
        connectionAttempts.set(ip, { count: 1, windowStart: now });
        return false;
    }
    if (now - record.windowStart > CONNECTION_WINDOW_MS) {
        record.count = 1;
        record.windowStart = now;
        return false;
    }
    record.count++;
    return record.count > CONNECTION_RATE_LIMIT;
}

function sanitizeError(err) {
    if (!err) return 'Unknown error';
    if (err instanceof Error) {
        return err.message || 'Internal error';
    }
    return String(err).substring(0, 200);
}

// Module resolution errors append the whole require stack
function firstLine(text) {
    return text.split('\n')[0];
}

function addSecurityHeaders(server) {
    if (!server || typeof server.ext !== 'function') return;
    // Hapi 17+ lifecycle: the second argument is the toolkit `h`, and continuing is `h.continue`
    server.ext('onPreResponse', function (request, h) {
        const response = request.response;
        if (response && response.isBoom) {
            Object.assign(response.output.headers, getSecurityHeaders());
        }
        if (response && response.headers) {
            Object.assign(response.headers, getSecurityHeaders());
        }
        return h.continue;
    });
}

function monitor(options) {
    if (!options || typeof options !== 'object') {
        throw new Error('Options object is required');
    }
    if (!options.server) {
        throw new Error('Server instance is required');
    }

    const directory = path.join(path.dirname(require.resolve('appmetrics-dash/package.json')), 'public');

    var url = sanitizeUrlPath(options.url || '/appmetrics-dash/{param*}');

    options.server.route({
        method: 'GET',
        path: url,
        handler: {
            directory: {
                path: directory,
                listing: false
            }
        }
    });

    var title = options.title || 'Application Metrics for Node.js';
    var docs = options.docs || 'https://developer.ibm.com/node/application-metrics-node-js/';

    let server = options.server;

    var appmetrics = options.appmetrics || loadAppmetrics();
    var monitoring = appmetrics.monitor();

    nodereport = monitoring.getNodeReport ? monitoring.getNodeReport() : null;

    var socketOptions = { path: socketPath(url) };
    if (options.cors) socketOptions.cors = buildCorsOptions(options.cors);
    io = (options.socketIo || socketIo)(server.listener, socketOptions);

    addSecurityHeaders(server);

    server.listener.on('newListener', function (eventName, listener) {
        if (eventName !== 'request') return;
        if (listener.__dashboard_patched) return;
        process.nextTick(function () { patch(listener); });
    });

    io.on('connection', function (socket) {
        // Rate limit check
        const clientIp = (socket.handshake && socket.handshake.address) || (socket.request && socket.request.connection && socket.request.connection.remoteAddress) || '127.0.0.1';
        if (isRateLimited(clientIp)) {
            debug('Rate limit exceeded for %s', clientIp);
            socket.emit('error', 'Rate limit exceeded. Please try again later.');
            if (typeof socket.disconnect === 'function') socket.disconnect(true);
            return;
        }

        var env = monitoring.getEnvironment();
        var envData = [];
        var json;
        for (var entry in env) {
            switch (entry) {
                case 'command.line':
                    json = {};
                    json['Parameter'] = 'Command Line';
                    json['Value'] = env[entry];
                    envData.push(json);
                    break;
                case 'environment.HOSTNAME':
                    json = {};
                    json['Parameter'] = 'Hostname';
                    json['Value'] = env[entry];
                    envData.push(json);
                    break;
                case 'os.arch':
                    json = {};
                    json['Parameter'] = 'OS Architecture';
                    json['Value'] = env[entry];
                    envData.push(json);
                    break;
                case 'number.of.processors':
                    json = {};
                    json['Parameter'] = 'Number of Processors';
                    json['Value'] = env[entry];
                    envData.push(json);
                    break;
                default:
                    break;
            }
        }
        // Send static data ASAP but re-send below in case the client isn't ready.
        socket.emit('environment', JSON.stringify(envData));
        socket.emit('title', JSON.stringify({ title: title, docs: docs }));
        socket.emit('status', JSON.stringify({ profiling_enabled: profiling_enabled }));

        // When the client confirms it's connected and has listeners ready,
        // re-send the static data.
        socket.on('connected', function () {
            socket.emit('environment', JSON.stringify(envData));
            socket.emit('title', JSON.stringify({ title: title, docs: docs }));
            socket.emit('status', JSON.stringify({ profiling_enabled: profiling_enabled }));
        });

        /*
         * Support enabling/disabling profiling data
         */
        socket.on('enableprofiling', function () {
            profiling_enabled = true;
            monitoring.enable('profiling');
            // Braodcast the profiling change to keep all clients updated.
            io.emit('status', JSON.stringify({ profiling_enabled: profiling_enabled }));
        });

        socket.on('disableprofiling', function () {
            monitoring.disable('profiling');
            profiling_enabled = false;
            // Braodcast the profiling change to keep all clients updated.
            io.emit('status', JSON.stringify({ profiling_enabled: profiling_enabled }));
            // TODO - Emit an event to say profiling is on or off!
        });

        // Trigger a NodeReport then emit it via the socket that requested it
        socket.on('nodereport', function () {
            debug('on nodereport: possible? %j', !!nodereport);
            if (nodereport) {
                try {
                    socket.emit('nodereport', { report: nodereport.getReport() });
                } catch (err) {
                    debug('nodereport error: %s', sanitizeError(err));
                    socket.emit('nodereport', { error: 'Failed to generate report' });
                }
            } else {
                socket.emit('nodereport', { error: 'node reporting not available' });
            }
        });

        // Trigger a heapdump then pass the location of the file generated back to the socket that requested it
        socket.on('heapdump', function () {
            appmetrics.writeSnapshot(function (err, filename) {
                if (err) {
                    debug('heapdump error: %s', sanitizeError(err));
                    socket.emit('heapdump', { error: 'Failed to generate heapdump' });
                    return;
                }
                var fullFileName = path.join(process.cwd(), filename);
                socket.emit('heapdump', { location: fullFileName, error: null });
            });
        });

        // Validate unknown events from clients
        const originalOnevent = socket.onevent;
        if (typeof originalOnevent === 'function') {
            socket.onevent = function (packet) {
                const args = packet.data || [];
                if (args.length > 0 && !ALLOWED_SOCKET_EVENTS.has(args[0])) {
                    debug('Blocked unknown socket event: %s', args[0]);
                    return;
                }
                originalOnevent.call(this, packet);
            };
        }
    });

    /*
     * Broadcast monitoring data to connected clients when it arrives
     */
    monitoring.on('cpu', function (data) {
        latestCPUEvent = data;
        totalProcessCPULoad += data.process;
        totalSystemCPULoad += data.system;
        cpuLoadSamples++;
        latestCPUEvent.processMean = (totalProcessCPULoad / cpuLoadSamples);
        latestCPUEvent.systemMean = (totalSystemCPULoad / cpuLoadSamples);
    });

    monitoring.on('memory', function (data) {
        latestMemEvent = data;
    });

    monitoring.on('gc', function (data) {
        latestGCEvent = data;
        gcDurationTotal += data.duration;
        maxHeapUsed = Math.max(maxHeapUsed, data.used);
        latestGCEvent.timeSummary = (gcDurationTotal / (process.uptime() * 1000));
        latestGCEvent.usedHeapAfterGCMax = maxHeapUsed;
    });

    monitoring.on('profiling', function (data) {
        io.emit('profiling', JSON.stringify(data));
    });

    monitoring.on('loop', function (data) {
        latestLoopEvent = data;
    });

    monitoring.on('http', function (data) {
        aggregateHttpEvent = aggregateRequest(aggregateHttpEvent, data);
        trackUrl(data);
    });

    monitoring.on('https', function (data) {
        aggregateHttpsEvent = aggregateRequest(aggregateHttpsEvent, data);
        trackUrl(data);
    });

    monitoring.on('http-outbound', function (data) {
        aggregateHttpOutboundEvent = aggregateRequest(aggregateHttpOutboundEvent, data);
    });

    monitoring.on('https-outbound', function (data) {
        aggregateHttpsOutboundEvent = aggregateRequest(aggregateHttpsOutboundEvent, data);
    });

    monitoring.on('mongo', function (data) {
        addProbeEvent('MongoDB', data);
    });

    monitoring.on('express', function (data) {
        addProbeEvent('Express', data);
    });

    monitoring.on('socketio', function (data) {
        addProbeEvent('Socket.IO', data);
    });

    monitoring.on('redis', function (data) {
        addProbeEvent('Redis', data);
    });

    monitoring.on('mysql', function (data) {
        addProbeEvent('MySQL', data);
    });

    monitoring.on('postgres', function (data) {
        addProbeEvent('Postgres', data);
    });

    monitoring.on('riak', function (data) {
        addProbeEvent('Riak', data);
    });

    monitoring.on('leveldown', function (data) {
        addProbeEvent('Leveldown', data);
    });

    setInterval(emitData, emitInterval).unref();
    return server;
}

// Running count, mean and slowest request (with its URL) for one emit interval.
function aggregateRequest(aggregate, data) {
    if (!aggregate) {
        return { total: 1, average: data.duration, longest: data.duration, time: data.time, url: data.url };
    }
    aggregate.total += 1;
    aggregate.average = (aggregate.average * (aggregate.total - 1) + data.duration) / aggregate.total;
    if (data.duration > aggregate.longest) {
        aggregate.longest = data.duration;
        aggregate.url = data.url;
    }
    return aggregate;
}

function trackUrl(data) {
    var urlData = httpURLData.get(data.url);
    if (urlData) {
        // Recalculate the average
        urlData.duration = (urlData.duration * urlData.hits + data.duration) / (urlData.hits + 1);
        urlData.hits = urlData.hits + 1;
        if (data.duration > urlData.longest) {
            urlData.longest = data.duration;
        }
        return;
    }
    if (httpURLData.size >= MAX_TRACKED_URLS) {
        // Evict the least-hit URL so busy endpoints survive a flood of one-off URLs.
        // hits is never below 1, so the first single-hit URL ends the scan early.
        var coldest;
        var coldestHits = Infinity;
        for (var [url, entry] of httpURLData) {
            if (entry.hits < coldestHits) {
                coldest = url;
                coldestHits = entry.hits;
                if (coldestHits === 1) break;
            }
        }
        httpURLData.delete(coldest);
    }
    httpURLData.set(data.url, { duration: data.duration, hits: 1, longest: data.duration });
}

function addProbeEvent(probename, data) {
    var found = false;
    for (var i = 0; i < aggregateProbeEvents.length; i++) {
        if (aggregateProbeEvents[i].name === probename) {
            found = true;
            var total = aggregateProbeEvents[i].total + 1;
            aggregateProbeEvents[i].total = total;
            aggregateProbeEvents[i].duration = (aggregateProbeEvents[i].duration * (total - 1) + data.duration) / total;
        }
    }
    if (!found) {
        aggregateProbeEvents.push({ name: probename, total: 1, duration: data.duration, time: data.time });
    }
}

function emitData() {
    if (latestCPUEvent) {
        io.emit('cpu', JSON.stringify(latestCPUEvent));
        latestCPUEvent = null;
    }
    if (latestMemEvent) {
        io.emit('memory', JSON.stringify(latestMemEvent));
        latestMemEvent = null;
    }
    if (latestLoopEvent) {
        io.emit('loop', JSON.stringify(latestLoopEvent));
        latestLoopEvent = null;
    }
    if (aggregateHttpEvent) {
        io.emit('http', JSON.stringify(aggregateHttpEvent));
        aggregateHttpEvent = null;
    }
    if (aggregateHttpsEvent) {
        io.emit('https', JSON.stringify(aggregateHttpsEvent));
        aggregateHttpsEvent = null;
    }
    if (latestGCEvent) {
        io.emit('gc', JSON.stringify(latestGCEvent));
        latestGCEvent = null;
    }
    if (aggregateHttpOutboundEvent) {
        io.emit('http-outbound', JSON.stringify(aggregateHttpOutboundEvent));
        aggregateHttpOutboundEvent = null;
    }
    if (aggregateHttpsOutboundEvent) {
        io.emit('https-outbound', JSON.stringify(aggregateHttpsOutboundEvent));
        aggregateHttpsOutboundEvent = null;
    }
    if (aggregateProbeEvents.length > 0) {
        io.emit('probe-events', JSON.stringify(aggregateProbeEvents));
        aggregateProbeEvents = [];
    }

    if (httpURLData.size > 0) {
        var result = [];
        for (var [url, urlData] of httpURLData) {
            result.push({
                url: url,
                averageResponseTime: urlData.duration,
                hits: urlData.hits,
                longestResponseTime: urlData.longest
            });
        }
        io.emit('http-urls', JSON.stringify(result));
    }
}

module.exports.monitor = function (options) {
    if (!options || !options.server) {
        throw new Error('A valid options object with a server property is required');
    }
    // Hapi 17+ register() returns a promise; the dashboard route needs Inert's handler decorator first
    return options.server.register(Inert).then(
        function () {
            try {
                monitor(options);
            } catch (err) {
                // The app keeps running without the dashboard, but never silently: the usual cause is the
                // native appmetrics addon missing for this Node version, invisible without DEBUG set.
                console.error('appmetrics-dash-hapi: dashboard not started: %s', firstLine(sanitizeError(err)));
                debug('Failed to initialize monitor: %s', (err && err.stack) || err);
            }
        },
        function (error) {
            console.log(error);
        }
    );
};

module.exports.MAX_TRACKED_URLS = MAX_TRACKED_URLS;
module.exports.sanitizeUrlPath = sanitizeUrlPath;
module.exports.socketPath = socketPath;
module.exports.sanitizeError = sanitizeError;
module.exports.isRateLimited = isRateLimited;
module.exports.ALLOWED_SOCKET_EVENTS = ALLOWED_SOCKET_EVENTS;
module.exports.CONNECTION_RATE_LIMIT = CONNECTION_RATE_LIMIT;
module.exports.CONNECTION_WINDOW_MS = CONNECTION_WINDOW_MS;

function buildCorsOptions(userCors) {
    var defaults = {
        origin: '*',
        methods: ['GET', 'POST']
    };
    if (!userCors || typeof userCors !== 'object') return defaults;
    var result = {};
    result.methods = defaults.methods;
    if (userCors.origin && userCors.origin !== '*') {
        result.origin = userCors.origin;
    } else if (userCors.origin === '*') {
        // Wildcard origin with credentials is insecure
        if (userCors.credentials) {
            result.origin = false;
        } else {
            result.origin = '*';
        }
    } else {
        // No origin given: wildcard is only safe without credentials
        result.origin = userCors.credentials ? false : '*';
    }
    if (userCors.methods && Array.isArray(userCors.methods)) {
        result.methods = userCors.methods;
    }
    if (userCors.credentials) {
        result.credentials = true;
    }
    return result;
}

module.exports.buildCorsOptions = buildCorsOptions;

function getSecurityHeaders() {
    return {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-XSS-Protection': '1; mode=block'
    };
}

module.exports.getSecurityHeaders = getSecurityHeaders;
