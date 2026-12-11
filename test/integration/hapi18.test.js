'use strict';

// Runs the adapter against a real Hapi 18 server. The mock-based suites cannot catch
// Hapi-version drift (register() signature, onPreResponse toolkit), so this one does.
const EventEmitter = require('events');
const Hapi = require('hapi');
const { expect } = require('chai');
const { monitor } = require('../../index');

describe('Monitor against a real Hapi 18 server', function () {
    let server;

    function fakeAppmetrics() {
        const monitoring = Object.assign(new EventEmitter(), {
            getEnvironment: () => ({}),
            enable: () => {},
            disable: () => {}
        });
        return { monitor: () => monitoring, writeSnapshot: () => {} };
    }

    beforeEach(async function () {
        server = Hapi.server({ port: 0 });
        await monitor({ server, appmetrics: fakeAppmetrics() });
        await server.initialize();
    });

    afterEach(async function () {
        await server.stop();
    });

    it('should serve the dashboard index from the public directory', async function () {
        const res = await server.inject({ method: 'GET', url: '/appmetrics-dash/index.html' });
        expect(res.statusCode).to.equal(200);
        expect(res.headers['x-frame-options']).to.equal('DENY');
    });

    it('should apply security headers to error responses too', async function () {
        const res = await server.inject({ method: 'GET', url: '/no-such-route' });
        expect(res.statusCode).to.equal(404);
        expect(res.headers['x-content-type-options']).to.equal('nosniff');
    });

    it('should resolve register() without a callback, as Hapi 18 requires', async function () {
        const fresh = Hapi.server({ port: 0 });
        const result = monitor({ server: fresh, appmetrics: fakeAppmetrics() });
        expect(result).to.be.an.instanceOf(Promise);
        await result;
        await fresh.stop();
    });
});
