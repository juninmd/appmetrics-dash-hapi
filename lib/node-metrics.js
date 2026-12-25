'use strict';

// Metrics taken from Node.js itself, for when the native `appmetrics` addon cannot be loaded.
// Same surface and event shapes as `require('appmetrics')`, limited to what the dashboard reads.
const EventEmitter = require('events');
const channel = require('diagnostics_channel');
const os = require('os');
const { monitorEventLoopDelay, performance, PerformanceObserver, constants } = require('perf_hooks');
const v8 = require('v8');

const SAMPLE_INTERVAL_MS = 2000;
const LOOP_RESOLUTION_MS = 10;

function cpuTimes() {
    let busy = 0;
    let total = 0;
    for (const { times } of os.cpus()) {
        const all = times.user + times.nice + times.sys + times.idle + times.irq;
        total += all;
        busy += all - times.idle;
    }
    return { busy, total, own: process.cpuUsage(), at: performance.now() };
}

function cpuBetween(before, after) {
    const ownMs = (after.own.user + after.own.system - before.own.user - before.own.system) / 1000;
    const total = after.total - before.total;
    return {
        time: Date.now(),
        process: ownMs / ((after.at - before.at) * os.cpus().length),
        system: total > 0 ? (after.busy - before.busy) / total : 0
    };
}

function memory() {
    const total = os.totalmem();
    const free = os.freemem();
    return {
        time: Date.now(),
        physical_total: total,
        physical_free: free,
        physical_used: total - free,
        physical: process.memoryUsage.rss()
    };
}

function collect(entry) {
    const heap = v8.getHeapStatistics();
    const type = entry.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR ? 'M' : 'S';
    return {
        time: Date.now(),
        type,
        size: heap.total_heap_size,
        used: heap.used_heap_size,
        duration: entry.duration
    };
}

// The histogram measures a timer that fires every LOOP_RESOLUTION_MS: only the excess is latency.
function latency(histogram) {
    const ms = nanoseconds => Math.max(0, nanoseconds / 1e6 - LOOP_RESOLUTION_MS);
    return {
        count: histogram.count,
        minimum: ms(histogram.min),
        maximum: ms(histogram.max),
        average: ms(histogram.mean)
    };
}

// Query strings can carry tokens, and every viewer of the dashboard would see them.
const withoutQuery = url => url.split('?')[0];

function watchHttp(monitoring) {
    const started = new WeakMap();
    const start = ({ request }) => started.set(request, performance.now());
    const finish = describe => message => {
        const from = started.get(message.request);
        if (from === undefined) return;
        started.delete(message.request);
        const { event, url } = describe(message.request);
        monitoring.emit(event, {
            time: Date.now(),
            method: message.request.method,
            url,
            duration: performance.now() - from
        });
    };

    channel.subscribe('http.server.request.start', start);
    channel.subscribe(
        'http.server.response.finish',
        finish(request => ({ event: request.socket.encrypted ? 'https' : 'http', url: withoutQuery(request.url) }))
    );
    channel.subscribe('http.client.request.start', start);
    channel.subscribe(
        'http.client.response.finish',
        finish(request => ({
            event: request.protocol === 'https:' ? 'https-outbound' : 'http-outbound',
            url: `${request.protocol}//${request.getHeader('host') || request.host}${withoutQuery(request.path)}`
        }))
    );
}

function monitor() {
    const monitoring = new EventEmitter();
    monitoring.getEnvironment = () => ({
        'command.line': process.argv.slice(0, 2).join(' '),
        'environment.HOSTNAME': os.hostname(),
        'os.arch': os.arch(),
        'number.of.processors': os.cpus().length
    });
    // Profiling needs the native addon
    monitoring.enable = () => {};
    monitoring.disable = () => {};

    const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    loop.enable();
    let lastCpu = cpuTimes();
    setInterval(() => {
        const cpu = cpuTimes();
        monitoring.emit('cpu', cpuBetween(lastCpu, cpu));
        lastCpu = cpu;
        monitoring.emit('memory', memory());
        if (loop.count > 0) monitoring.emit('loop', latency(loop));
        loop.reset();
    }, SAMPLE_INTERVAL_MS).unref();

    new PerformanceObserver(list => {
        for (const entry of list.getEntries()) monitoring.emit('gc', collect(entry));
    }).observe({ entryTypes: ['gc'] });

    watchHttp(monitoring);
    return monitoring;
}

function writeSnapshot(callback) {
    callback(new Error('Heap dumps need the native appmetrics addon'));
}

module.exports = { monitor, writeSnapshot, SAMPLE_INTERVAL_MS };
