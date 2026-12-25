'use strict';

const http = require('http');
const { expect } = require('chai');
const { monitor } = require('../../lib/node-metrics');

describe('Node.js built-in metrics', function () {
    it('should report garbage collection with the heap that was left', async function () {
        const monitoring = monitor();
        const event = new Promise(resolve => monitoring.once('gc', resolve));
        let garbage = [];
        const churn = setInterval(() => {
            garbage = Array.from({ length: 200000 }, (_, i) => ({ i }));
        }, 5);
        const gc = await event;
        clearInterval(churn);
        expect(garbage).to.not.equal(null);
        expect(gc.type).to.be.oneOf(['M', 'S']);
        expect(gc.used).to.be.within(1, gc.size);
        expect(gc.duration).to.be.at.least(0);
    });

    it('should time requests in both directions and drop their query strings', async function () {
        const monitoring = monitor();
        const server = http.createServer((req, res) => setTimeout(() => res.end('ok'), 30));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const events = Promise.all(['http', 'http-outbound'].map(name => new Promise(resolve => monitoring.once(name, resolve))));
        http.get({ host: '127.0.0.1', port, path: '/slow?key=secret', agent: false }, res => res.resume());
        const [inbound, outbound] = await events;
        server.close();
        expect(inbound).to.include({ method: 'GET', url: '/slow' });
        expect(inbound.duration).to.be.at.least(25);
        expect(outbound.url).to.equal(`http://127.0.0.1:${port}/slow`);
    });

    it('should describe the environment without the arguments of the process', function () {
        const env = monitor().getEnvironment();
        expect(env['command.line']).to.equal(process.argv.slice(0, 2).join(' '));
        expect(env['number.of.processors']).to.be.above(0);
    });
});
