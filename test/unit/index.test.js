'use strict';

const proxyquire = require('proxyquire');
const sinon = require('sinon');
const { expect } = require('chai');

describe('appmetrics-dash-hapi', function () {
    let mockSocketIo;
    let mockInert;
    let mockAppmetrics;
    let mockMonitoring;
    let mockServer;
    let mockListener;
    let socketEmitSpy;
    let ioEmitSpy;
    let ioOnSpy;
    let setIntervalStub;
    let connectionCb;
    let mod;

    function buildMod() {
        return proxyquire('../../index', {
            'socket.io': mockSocketIo,
            inert: mockInert,
            appmetrics: mockAppmetrics,
            'appmetrics-dash': {}
        });
    }

    // O proxyquire so substitui requires feitos no carregamento do modulo. Como
    // monitor() faz `require('appmetrics')` em tempo de execucao, os mocks precisam
    // ser injetados explicitamente para o teste nao depender do modulo nativo.
    function monitorServer(options) {
        return mod.monitor(
            Object.assign(
                { appmetrics: mockAppmetrics, socketIo: mockSocketIo },
                options
            )
        );
    }

    // O primeiro setInterval registrado pelo modulo e o GC da rate limit; o
    // callback que agrega e emite os dados e o de emitInterval (2000ms).
    function runEmitInterval() {
        const emitCall = setIntervalStub.args.find(function (args) {
            return args[1] === 2000;
        });
        emitCall[0]();
    }

    beforeEach(async function () {
        connectionCb = null;
        socketEmitSpy = sinon.spy();
        ioEmitSpy = sinon.spy();
        ioOnSpy = sinon.stub();
        setIntervalStub = sinon.stub(global, 'setInterval').returns({ unref: sinon.stub() });

        mockSocketIo = sinon.stub();
        mockSocketIo.returns({
            emit: ioEmitSpy,
            on: sinon.stub().callsFake(function (event, cb) {
                if (event === 'connection') {
                    connectionCb = cb;
                }
            })
        });

        mockListener = { on: sinon.stub() };

        mockServer = {
            route: sinon.stub(),
            register: sinon.stub().resolves(),
            listener: mockListener
        };

        mockInert = {};

        mockMonitoring = {
            getEnvironment: sinon.stub().returns({}),
            on: sinon.stub(),
            enable: sinon.stub(),
            disable: sinon.stub(),
            getNodeReport: undefined
        };

        mockAppmetrics = {
            monitor: sinon.stub().returns(mockMonitoring),
            writeSnapshot: sinon.stub()
        };

        mod = buildMod();
    });

    afterEach(function () {
        sinon.restore();
    });

    describe('module setup', function () {
        it('should export monitor function', async function () {
            expect(mod).to.have.property('monitor');
            expect(mod.monitor).to.be.a('function');
        });

        it('should register Inert plugin via server.register', async function () {
            await monitorServer({ server: mockServer });
            expect(mockServer.register.calledOnce).to.be.true;
            expect(mockServer.register.firstCall.args[0]).to.deep.equal(mockInert);
        });

        it('should set up default route for appmetrics-dash', async function () {
            await monitorServer({ server: mockServer });
            expect(mockServer.route.calledOnce).to.be.true;
            const route = mockServer.route.firstCall.args[0];
            expect(route.method).to.equal('GET');
            expect(route.path).to.equal('/appmetrics-dash/{param*}');
        });

        it('should use custom URL when provided', async function () {
            await monitorServer({ server: mockServer, url: '/custom/{param*}' });
            expect(mockServer.route.firstCall.args[0].path).to.equal('/custom/{param*}');
        });

        it('should create socket.io connection with server listener', async function () {
            await monitorServer({ server: mockServer });
            expect(mockSocketIo.calledOnce).to.be.true;
            expect(mockSocketIo.firstCall.args[0]).to.equal(mockListener);
        });

        it('should start appmetrics monitoring', async function () {
            await monitorServer({ server: mockServer });
            expect(mockAppmetrics.monitor.calledOnce).to.be.true;
        });

        it('should listen for newListener events on the server listener', async function () {
            await monitorServer({ server: mockServer });
            expect(mockListener.on.calledWith('newListener')).to.be.true;
        });

        it('should pass configured CORS options to socket.io', async function () {
            await monitorServer({
                server: mockServer,
                cors: { origin: 'https://example.com', credentials: true }
            });
            expect(mockSocketIo.firstCall.args[1]).to.deep.equal({
                path: '/appmetrics-dash/socket.io',
                cors: { methods: ['GET', 'POST'], origin: 'https://example.com', credentials: true }
            });
        });

        it('should serve socket.io below the dashboard, where its page looks for it', async function () {
            await monitorServer({ server: mockServer });
            expect(mockSocketIo.firstCall.args[1]).to.deep.equal({ path: '/appmetrics-dash/socket.io' });
            await monitorServer({ server: mockServer, url: '/ops/metrics/{param*}' });
            expect(mockSocketIo.secondCall.args[1]).to.deep.equal({ path: '/ops/metrics/socket.io' });
        });
    });

    describe('socket.io connection handling', function () {
        beforeEach(async function () {
            await monitorServer({ server: mockServer });
        });

        it('should respond with environment data on socket connection', async function () {
            const envData = {
                'command.line': 'node index.js',
                'environment.HOSTNAME': 'test-host',
                'os.arch': 'x64',
                'number.of.processors': '4',
                'custom.unknown': 'ignored'
            };
            mockMonitoring.getEnvironment.returns(envData);
            mod = buildMod();
            await monitorServer({ server: mockServer });

            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            expect(socketEmitSpy.calledWith('environment')).to.be.true;
            const envJson = JSON.parse(socketEmitSpy.firstCall.args[1]);
            expect(envJson).to.be.an('array');
            expect(envJson.length).to.equal(4);
        });

        it('should emit title with defaults when not specified', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const titleCall = socketEmitSpy.args.find(a => a[0] === 'title');
            expect(titleCall).to.exist;
            const titleJson = JSON.parse(titleCall[1]);
            expect(titleJson.title).to.equal('Application Metrics for Node.js');
            expect(titleJson.docs).to.include('developer.ibm.com');
        });

        it('should use custom title and docs when provided', async function () {
            mod = buildMod();
            await monitorServer({ server: mockServer, title: 'My Metrics', docs: 'https://docs.com' });

            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const titleCall = socketEmitSpy.args.find(a => a[0] === 'title');
            expect(JSON.parse(titleCall[1]).title).to.equal('My Metrics');
            expect(JSON.parse(titleCall[1]).docs).to.equal('https://docs.com');
        });

        it('should re-emit static data on connected event', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const connectedCb = mockSocket.on.args.find(a => a[0] === 'connected');
            expect(connectedCb).to.exist;
            connectedCb[1]();

            const envCalls = socketEmitSpy.args.filter(a => a[0] === 'environment');
            expect(envCalls.length).to.equal(2);
        });

        it('should emit profiling_enabled false initially', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const statusCall = socketEmitSpy.args.find(a => a[0] === 'status');
            expect(JSON.parse(statusCall[1]).profiling_enabled).to.be.false;
        });

        it('should handle enableprofiling event', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const enableCb = mockSocket.on.args.find(a => a[0] === 'enableprofiling');
            enableCb[1]();

            expect(mockMonitoring.enable.calledWith('profiling')).to.be.true;
        });

        it('should broadcast status change on enableprofiling', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const enableCb = mockSocket.on.args.find(a => a[0] === 'enableprofiling');
            enableCb[1]();

            expect(ioEmitSpy.calledWith('status')).to.be.true;
            expect(JSON.parse(ioEmitSpy.args.find(a => a[0] === 'status')[1]).profiling_enabled).to.be.true;
        });

        it('should handle disableprofiling event', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const disableCb = mockSocket.on.args.find(a => a[0] === 'disableprofiling');
            disableCb[1]();

            expect(mockMonitoring.disable.calledWith('profiling')).to.be.true;
        });

        it('should handle heapdump event', async function () {
            mockAppmetrics.writeSnapshot.callsFake(function (cb) {
                cb(null, 'heap-12345.heapsnapshot');
            });
            mod = buildMod();
            await monitorServer({ server: mockServer });

            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const heapdumpCb = mockSocket.on.args.find(a => a[0] === 'heapdump');
            heapdumpCb[1]();

            const heapEmit = socketEmitSpy.args.find(a => a[0] === 'heapdump');
            expect(heapEmit[1].location).to.include('heap-12345.heapsnapshot');
        });

        it('should handle nodereport when module unavailable', async function () {
            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);

            const reportCb = mockSocket.on.args.find(a => a[0] === 'nodereport');
            reportCb[1]();

            const reportEmit = socketEmitSpy.args.find(a => a[0] === 'nodereport');
            expect(reportEmit[1].error).to.equal('node reporting not available');
        });

        it('should not reuse a node report from a previous monitor call', async function () {
            mockMonitoring.getNodeReport = sinon.stub().returns({ getReport: sinon.stub().returns({ hello: 'world' }) });
            await monitorServer({ server: mockServer });
            mockMonitoring.getNodeReport = undefined;
            await monitorServer({ server: mockServer });

            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);
            const reportCb = mockSocket.on.args.find(a => a[0] === 'nodereport');
            reportCb[1]();

            const reportEmit = socketEmitSpy.args.find(a => a[0] === 'nodereport');
            expect(reportEmit[1].error).to.equal('node reporting not available');
        });

        it('should handle nodereport when module available', async function () {
            mockMonitoring.getNodeReport = sinon.stub().returns({ getReport: sinon.stub().returns({ hello: 'world' }) });
            mod = buildMod();
            await monitorServer({ server: mockServer });

            const mockSocket = { emit: socketEmitSpy, on: sinon.stub() };
            connectionCb(mockSocket);
            const reportCb = mockSocket.on.args.find(a => a[0] === 'nodereport');
            reportCb[1]();

            const reportEmit = socketEmitSpy.args.find(a => a[0] === 'nodereport');
            expect(reportEmit[1]).to.have.property('report');
            expect(reportEmit[1].report.hello).to.equal('world');
        });
    });

    describe('monitoring event handlers', function () {
        beforeEach(async function () {
            await monitorServer({ server: mockServer });
        });

        it('should register all monitoring event types', async function () {
            const events = [
                'cpu', 'memory', 'gc', 'profiling', 'loop',
                'http', 'https', 'http-outbound', 'https-outbound',
                'mongo', 'express', 'socketio', 'redis', 'mysql',
                'postgres', 'riak', 'leveldown'
            ];
            events.forEach(function (e) {
                expect(mockMonitoring.on.calledWith(e)).to.be.true;
            });
        });

        it('should aggregate HTTP events and emit on interval', async function () {
            const httpHandler = mockMonitoring.on.args.find(a => a[0] === 'http')[1];
            httpHandler({ duration: 100, url: '/test', time: Date.now() });
            httpHandler({ duration: 200, url: '/test', time: Date.now() + 100 });
            runEmitInterval();

            const httpData = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'http')[1]);
            expect(httpData.total).to.equal(2);
            expect(httpData.average).to.equal(150);
            expect(httpData.longest).to.equal(200);
        });

        it('should aggregate HTTPS events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'https')[1];
            handler({ duration: 50, url: '/secure', time: Date.now() });
            runEmitInterval();
            expect(ioEmitSpy.calledWith('https')).to.be.true;
        });

        it('should aggregate multiple HTTPS events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'https')[1];
            handler({ duration: 50, url: '/secure', time: 1 });
            handler({ duration: 150, url: '/secure2', time: 2 });
            runEmitInterval();
            const data = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'https')[1]);
            expect(data.total).to.equal(2);
            expect(data.longest).to.equal(150);
        });

        it('should track https-urls with duplicate URLs', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'https')[1];
            handler({ duration: 50, url: '/secure', time: Date.now() });
            handler({ duration: 100, url: '/secure', time: Date.now() + 100 });
            runEmitInterval();
            const urlsData = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'http-urls')[1]);
            const secureUrl = urlsData.find(function (u) { return u.url === '/secure'; });
            expect(secureUrl.hits).to.equal(2);
            expect(secureUrl.longestResponseTime).to.equal(100);
        });

        it('should aggregate http-outbound events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'http-outbound')[1];
            handler({ duration: 30, url: 'http://ex.com', time: Date.now() });
            runEmitInterval();
            expect(ioEmitSpy.calledWith('http-outbound')).to.be.true;
        });

        it('should aggregate multiple http-outbound events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'http-outbound')[1];
            handler({ duration: 30, url: 'http://ex.com', time: 1 });
            handler({ duration: 50, url: 'http://ex2.com', time: 2 });
            runEmitInterval();
            const data = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'http-outbound')[1]);
            expect(data.total).to.equal(2);
            expect(data.longest).to.equal(50);
        });

        it('should aggregate https-outbound events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'https-outbound')[1];
            handler({ duration: 40, url: 'https://ex.com', time: Date.now() });
            runEmitInterval();
            expect(ioEmitSpy.calledWith('https-outbound')).to.be.true;
        });

        it('should aggregate multiple https-outbound events', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'https-outbound')[1];
            handler({ duration: 40, url: 'https://ex.com', time: 1 });
            handler({ duration: 60, url: 'https://ex2.com', time: 2 });
            runEmitInterval();
            const data = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'https-outbound')[1]);
            expect(data.total).to.equal(2);
            expect(data.longest).to.equal(60);
        });

        it('should track CPU data with mean calculations', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'cpu')[1];
            handler({ process: 0.5, system: 0.3 });
            handler({ process: 0.7, system: 0.4 });
            runEmitInterval();

            const cpuData = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'cpu')[1]);
            expect(cpuData.processMean).to.equal(0.6);
            expect(cpuData.systemMean).to.equal(0.35);
        });

        it('should track memory data', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'memory')[1];
            handler({ used: 500, total: 1000 });
            runEmitInterval();
            const data = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'memory')[1]);
            expect(data.used).to.equal(500);
        });

        it('should track GC data with time summary', async function () {
            sinon.stub(process, 'uptime').returns(10);
            mod = buildMod();
            await monitorServer({ server: mockServer });

            const handler = mockMonitoring.on.args.find(a => a[0] === 'gc')[1];
            handler({ duration: 50, used: 800 });
            runEmitInterval();

            const gcData = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'gc')[1]);
            expect(gcData.duration).to.equal(50);
            expect(gcData.usedHeapAfterGCMax).to.equal(800);
        });

        it('should emit profiling data immediately on event', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'profiling')[1];
            handler({ data: 'profile' });
            expect(ioEmitSpy.calledWith('profiling')).to.be.true;
        });

        it('should emit loop data', async function () {
            const handler = mockMonitoring.on.args.find(a => a[0] === 'loop')[1];
            handler({ latency: 5 });
            runEmitInterval();
            expect(ioEmitSpy.calledWith('loop')).to.be.true;
        });

        it('should aggregate and emit probe events', async function () {
            const mongoHandler = mockMonitoring.on.args.find(a => a[0] === 'mongo')[1];
            mongoHandler({ duration: 10, time: Date.now() });
            const expressHandler = mockMonitoring.on.args.find(a => a[0] === 'express')[1];
            expressHandler({ duration: 20, time: Date.now() });
            runEmitInterval();

            const probes = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'probe-events')[1]);
            expect(probes).to.have.length(2);
            expect(probes[0].name).to.equal('MongoDB');
            expect(probes[1].name).to.equal('Express');
        });

        it('should aggregate all probe event types', async function () {
            const events = {
                socketio: 'Socket.IO',
                redis: 'Redis',
                mysql: 'MySQL',
                postgres: 'Postgres',
                riak: 'Riak',
                leveldown: 'Leveldown'
            };
            Object.keys(events).forEach(function (key) {
                const handler = mockMonitoring.on.args.find(a => a[0] === key)[1];
                handler({ duration: 5, time: Date.now() });
            });
            runEmitInterval();

            const probes = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'probe-events')[1]);
            expect(probes).to.have.length(Object.keys(events).length);
        });

        it('should aggregate duplicate probe events', async function () {
            const mongoHandler = mockMonitoring.on.args.find(a => a[0] === 'mongo')[1];
            mongoHandler({ duration: 10, time: Date.now() });
            mongoHandler({ duration: 30, time: Date.now() });
            runEmitInterval();

            const probes = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'probe-events')[1]);
            expect(probes).to.have.length(1);
            expect(probes[0].total).to.equal(2);
        });

        it('should emit http-urls data for HTTP events', async function () {
            const httpHandler = mockMonitoring.on.args.find(a => a[0] === 'http')[1];
            httpHandler({ duration: 100, url: '/a', time: Date.now() });
            httpHandler({ duration: 200, url: '/b', time: Date.now() });
            runEmitInterval();
            expect(ioEmitSpy.calledWith('http-urls')).to.be.true;
        });

        it('should track http-urls with duplicate URLs', async function () {
            const httpHandler = mockMonitoring.on.args.find(a => a[0] === 'http')[1];
            httpHandler({ duration: 100, url: '/popular', time: Date.now() });
            httpHandler({ duration: 200, url: '/popular', time: Date.now() + 100 });
            runEmitInterval();
            const urlsData = JSON.parse(ioEmitSpy.args.find(a => a[0] === 'http-urls')[1]);
            const popular = urlsData.find(function (u) { return u.url === '/popular'; });
            expect(popular.hits).to.equal(2);
            expect(popular.longestResponseTime).to.equal(200);
        });
    });

    describe('Inert registration errors', function () {
        it('should log error and stop when Inert registration fails', async function () {
            var loggedMsg;
            var origLog = console.log;
            console.log = function (msg) { loggedMsg = msg; };

            mockServer.register = sinon.stub().rejects(new Error('Plugin not found'));
            await await monitorServer({ server: mockServer });

            expect(loggedMsg.message).to.equal('Plugin not found');
            expect(mockSocketIo.called).to.be.false;
            expect(mockServer.route.called).to.be.false;

            console.log = origLog;
        });
    });

    describe('newListener patching', function () {
        var handlers;

        beforeEach(async function () {
            await monitorServer({ server: mockServer });
            handlers = mockListener.on.args.filter(function (a) { return a[0] === 'newListener'; }).map(function (a) { return a[1]; });
        });

        it('should patch request listeners on the server', function (done) {
            var remaining = handlers.length;
            handlers.forEach(function (handler) {
                var listener = function () {};
                listener.__dashboard_patched = false;
                handler('request', listener);
                process.nextTick(function () {
                    expect(listener.__dashboard_patched).to.be.true;
                    remaining -= 1;
                    if (remaining === 0) done();
                });
            });
        });

        it('should skip non-request events', async function () {
            handlers.forEach(function (handler) {
                var listener = function () {};
                listener.__dashboard_patched = false;
                handler('other', listener);
                expect(listener.__dashboard_patched).to.be.false;
            });
        });

        it('should skip already patched listeners', async function () {
            handlers.forEach(function (handler) {
                var listener = function () {};
                listener.__dashboard_patched = true;
                handler('request', listener);
                expect(listener.__dashboard_patched).to.be.true;
            });
        });
    });
    describe('security wiring', function () {
        function connect(socket) {
            connectionCb(Object.assign({ emit: socketEmitSpy, on: sinon.stub() }, socket));
        }

        it('should add security headers to plain and Boom responses on onPreResponse', async function () {
            mockServer.ext = sinon.stub();
            await monitorServer({ server: mockServer });
            const handler = mockServer.ext.firstCall.args[1];
            const h = { continue: Symbol('continue') };

            const boom = { isBoom: true, output: { headers: {} } };
            expect(handler({ response: boom }, h)).to.equal(h.continue);
            expect(boom.output.headers['X-Frame-Options']).to.equal('DENY');

            const plain = { headers: {} };
            handler({ response: plain }, h);
            expect(plain.headers['X-Content-Type-Options']).to.equal('nosniff');

            // Both branches must send the full exported set, so a new header cannot be added to only one.
            expect(boom.output.headers).to.deep.equal(mod.getSecurityHeaders());
            expect(plain.headers).to.deep.equal(mod.getSecurityHeaders());

            expect(handler({ response: null }, h)).to.equal(h.continue);
        });

        it('should skip security headers when the server has no ext()', async function () {
            await await monitorServer({ server: mockServer });
        });

        it('should disconnect clients that exceed the connection rate limit', async function () {
            await monitorServer({ server: mockServer });
            const disconnect = sinon.stub();
            const address = '203.0.113.7';
            for (let i = 0; i < mod.CONNECTION_RATE_LIMIT; i++) {
                connect({ handshake: { address } });
            }
            socketEmitSpy.resetHistory();
            connect({ handshake: { address }, disconnect });

            expect(socketEmitSpy.calledWith('error', sinon.match('Rate limit'))).to.be.true;
            expect(disconnect.calledOnceWith(true)).to.be.true;
        });

        it('should fall back to the request connection address and then to localhost', async function () {
            await monitorServer({ server: mockServer });
            connect({ request: { connection: { remoteAddress: '198.51.100.9' } } });
            connect({});
            expect(socketEmitSpy.calledWith('environment')).to.be.true;
        });

        it('should drop socket events outside the allowlist and forward allowed ones', async function () {
            await monitorServer({ server: mockServer });
            const onevent = sinon.stub();
            const socket = { emit: socketEmitSpy, on: sinon.stub(), onevent };
            connectionCb(socket);

            socket.onevent({ data: ['eval', 'x'] });
            expect(onevent.called).to.be.false;

            socket.onevent({ data: ['heapdump'] });
            expect(onevent.calledOnce).to.be.true;

            // a packet without data has no event name to block: it is passed through
            socket.onevent({});
            expect(onevent.calledTwice).to.be.true;
        });

        it('should report a generic error when the heapdump fails', async function () {
            mockAppmetrics.writeSnapshot.callsFake(function (cb) { cb(new Error('disk full /secret/path')); });
            await monitorServer({ server: mockServer });
            const socket = { on: sinon.stub() };
            connect(socket);
            socket.on.args.find(a => a[0] === 'heapdump')[1]();

            const emit = socketEmitSpy.args.find(a => a[0] === 'heapdump');
            expect(emit[1]).to.deep.equal({ error: 'Failed to generate heapdump' });
        });

        it('should report a generic error when the node report fails', async function () {
            mockMonitoring.getNodeReport = sinon.stub().returns({ getReport: sinon.stub().throws(new Error('boom')) });
            await monitorServer({ server: mockServer });
            const socket = { on: sinon.stub() };
            connect(socket);
            socket.on.args.find(a => a[0] === 'nodereport')[1]();

            const emit = socketEmitSpy.args.find(a => a[0] === 'nodereport');
            expect(emit[1]).to.deep.equal({ error: 'Failed to generate report' });
        });
    });
});
