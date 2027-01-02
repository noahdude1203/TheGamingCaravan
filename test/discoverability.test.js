process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://test:test@127.0.0.1:3306/test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-at-least-32-bytes-long';
process.env.ACCOUNT_ENCRYPTION_KEY = process.env.ACCOUNT_ENCRYPTION_KEY || 'ab'.repeat(32);

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('../db');
const { app } = require('../server');

test('public pages expose agent-readable metadata and discovery resources', async () => {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve) => server.once('listening', resolve));
        const origin = `http://127.0.0.1:${server.address().port}`;

        const homepage = await fetch(`${origin}/`);
        assert.equal(homepage.status, 200);
        const html = await homepage.text();
        assert.match(html, /<meta name="description" content="The Gaming Caravan brings board game experiences/);
        assert.match(html, /<link rel="canonical" href="https:\/\/thegamingcaravan\.com\/">/);
        assert.match(homepage.headers.get('link'), /\/llms\.txt.*rel="describedby"/);
        assert.match(homepage.headers.get('link'), /\/index\.md.*rel="alternate".*text\/markdown/);
        const structuredData = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
        assert.ok(structuredData);
        const graph = JSON.parse(structuredData[1])['@graph'];
        assert.deepEqual(graph.map((node) => node['@type']), ['Organization', 'WebSite', 'WebPage']);
        assert.equal(graph[0].email, 'master-noah@thegamingcaravan.com');
        assert.match(html, /href="\/about"/);
        assert.match(html, /href="\/contact"/);
        assert.match(html, /href="\/privacy"/);
        assert.match(html, /href="\/terms"/);

        const markdown = await fetch(`${origin}/`, { headers: { accept: 'text/markdown' } });
        assert.equal(markdown.headers.get('content-type').split(';')[0], 'text/markdown');
        assert.match(await markdown.text(), /# The Gaming Caravan/);

        const robots = await fetch(`${origin}/robots.txt`);
        const robotsText = await robots.text();
        assert.equal(robots.status, 200);
        assert.match(robotsText, /Content-Signal: search=yes, ai-train=no/);
        assert.match(robotsText, /Sitemap: https:\/\/thegamingcaravan\.com\/sitemap\.xml/);

        const sitemap = await fetch(`${origin}/sitemap.xml`);
        const sitemapText = await sitemap.text();
        assert.equal(sitemap.status, 200);
        for (const page of ['/','/about','/gallery','/contact','/book','/community-events','/privacy','/terms']) {
            assert.ok(sitemapText.includes(`https://thegamingcaravan.com${page}`), `sitemap includes ${page}`);
        }

        const cardResponse = await fetch(`${origin}/.well-known/mcp/server-card.json`);
        const card = await cardResponse.json();
        assert.equal(cardResponse.status, 200);
        assert.equal(card.transport.endpoint, 'https://thegamingcaravan.com/mcp');
        assert.deepEqual(card.capabilities, { resources: {} });

        const initialized = await fetch(`${origin}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
        });
        assert.equal(initialized.status, 200);
        assert.equal((await initialized.json()).result.serverInfo.name, 'the-gaming-caravan');

        const resources = await fetch(`${origin}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' })
        });
        const listedResources = (await resources.json()).result.resources;
        assert.equal(listedResources.length, 2);

        const resource = await fetch(`${origin}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 3,
                method: 'resources/read',
                params: { uri: 'https://thegamingcaravan.com/index.md' }
            })
        });
        assert.match((await resource.json()).result.contents[0].text, /# The Gaming Caravan/);

        const privacy = await fetch(`${origin}/privacy`);
        assert.equal(privacy.status, 200);
        assert.match(await privacy.text(), /href="mailto:master-noah@thegamingcaravan\.com"/);
    } finally {
        const closed = new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
        server.closeAllConnections();
        await closed;
        await database.pool.end();
    }
});
