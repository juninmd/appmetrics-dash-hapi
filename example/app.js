'use strict';

const Hapi = require('@hapi/hapi');
const { monitor } = require('../index');

const server = Hapi.server({ port: 3000 });

server.route({
    method: 'GET',
    path: '/batata',
    handler: function () {
        return 'Hello!';
    }
});

(async () => {
    await monitor({ server });
    await server.start();
    console.log(`Server running at: ${server.info.uri}`);
    console.log(`Dashboard: ${server.info.uri}/appmetrics-dash/`);
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
